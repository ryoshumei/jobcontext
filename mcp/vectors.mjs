// The link of the tools that rank by meaning (match_resume, similar_jobs) to the vector layer (vectors/search.mjs and its neighbours). The rules that layer sets for a server that takes its input from a model are
// kept here and nowhere else:
//   - the safe `filter` object is used (aiRestricted, companyIds, excludeCompanyIds, sources), with bound values, and aiRestricted comes from the operator's setting, never from an argument;
//   - `where` and `params` are used for one thing: the conditions on job_fields (fields.mjs whereOf), which are fixed text of ours with every value (an employment type from a
//     fixed list) bound by position, never text of the model's (the postings they allow are kept in a temporary table of the vector connection, see MAX_MASKS);
//     `chunkChars`, `keys` and anything else of the layer are not used;
//   - k is a whole number from 1 to maxResults (the vector layer clamps it too);
//   - index.size.incompleteJobs says nothing about health (jobs a build skipped on purpose are in it); an index is usable when it holds jobs.
//   - a served posting that is not in the index can never be returned (a restricted posting that nobody paid to embed, one whose chunks are not all embedded, one with no text): the
//     matcher keeps the list of them from the load (a temporary table of the index's connection), says how many at start, and tells each call how many of them its scope holds, so that an
//     answer that is empty or short for that reason is never silent about it.
// What a tool asks of the matcher, in the order a call goes:
//   embedQuery(text, {tool})            a text -> its query vector (the text embedded as a query: the one paid call), remembered for a while if it is a request of search_by_meaning (see the memory below)
//   searchVector(vector, {tool, ...})   a vector -> the closest postings of a scope: {hits, notMatchable}
//   match(profile, {...})               embedQuery and searchVector for match_resume (the vector of a profile is not remembered)
//   similar(seeds, {...})               postings like these: the vectors the index holds for the seeds, then searchVector (no embedding, no cost)
// `tool` is the name of the tool that asks: what a failure says names it, so that the model retries the tool it called and is not told about another.
// The index (every vector in memory, about 3 KB each) loads on the first call, not at start, so that the other tools are up at once and a server that is never asked to
// match costs nothing. It is a snapshot: postings embedded after it loaded appear after a restart.
import { createHash } from 'node:crypto';
import { ToolError } from './errors.mjs';
import { foldedHas, whereOf } from './fields.mjs';
import { chunkHash } from '../vectors/chunk.mjs';
import { vectorSets } from '../vectors/db.mjs';
import { FAKE_PREFIX } from '../vectors/fake.mjs';
import { queryVector } from '../vectors/match.mjs';
import { DEFAULT_RECIPE } from '../vectors/recipe.mjs';
import { MAX_K, openVectorIndex } from '../vectors/search.mjs';

// How many hits one match_resume call asks the vector search for, whatever `limit` is: some of the best hits are folded away (the same posting under several companies, a
// company that has its share already), the list is filled from the ones behind them, and the search costs the same for 10 hits as for 200 (it scores every vector either way).
export const MATCH_CANDIDATES = MAX_K;

// What the model is told when the embedding service fails: one fixed message per kind of failure, naming the tool that was called. The far end's own words can quote the access token,
// name the Google Cloud project or be a proxy's web page, and the model should have none of that; the operator reads the details in the log (scrubbed).
const WHAT = { match_resume: 'profile', search_by_meaning: 'request' }; // what the text of a tool is called in its messages
const what = (tool) => WHAT[tool] ?? 'text';
const EMBEDDING_TEXT = {
  auth: (tool) => `The embedding service refused the server's Google Cloud credentials, so ${tool} cannot work until the operator signs in again (gcloud auth login) or fixes access to the Vertex AI project. Trying again will not help; search_jobs and get_job still work.`,
  rate: (tool) => `The embedding service is limiting how often this server may call it. Wait a minute, then try ${tool} again.`,
  unavailable: (tool) => `The embedding service did not answer (a network problem or an outage). Try ${tool} again in a moment; search_jobs and get_job still work.`,
  rejected: (tool) => `The embedding service refused this ${what(tool)} text. Shorten it or remove unusual characters, then try again.`,
  other: (tool) => `The ${what(tool)} could not be embedded. Try once more; if it fails again, tell the operator.`,
};
export const embeddingMessage = (kind, tool) => EMBEDDING_TEXT[kind](tool);
// ... as match_resume says them
export const EMBEDDING_MESSAGES = Object.freeze(Object.fromEntries(Object.keys(EMBEDDING_TEXT).map((kind) => [kind, embeddingMessage(kind, 'match_resume')])));

// ... and when the vector index cannot be used at all (no embedding model, tables of an older version, a journal left by a killed build, no vectors of the model): the detail is for the
// operator. `who` is the tool that asked, or "the vector search" in the log at start.
const NOT_THERE = {
  noEmbedder: (who) => `${who} is not set up on this server: it has no embedding model. The operator has to start the server with one.`,
  cannotOpen: (who) => `${who} is not available: the vector index of this database cannot be opened. Tell the operator (the reason is in the server log); search_jobs and get_job still work.`,
  noVectors: (who, embedder, have) => `${who} is not available: this database has no vectors of ${embedder.model} (${embedder.dim} dimensions, recipe ${DEFAULT_RECIPE}); it has ${have}. The operator has to run vectors/build.mjs, or start the server with the embedding model the vectors were made with.`,
};
export const INDEX_UNAVAILABLE = NOT_THERE.cannotOpen('match_resume');

// The index could not be loaded: say(who) is the message for the tool (or the log) that is asking, which the load itself does not know
class IndexProblem extends Error {
  constructor(say) { super('the vector index cannot be used'); this.say = say; }
}

// The scopes of similar_jobs: which companies the postings like the seeds may be of. other_companies: not the seeds' own (the same kind of work elsewhere); same_company: only the seeds' own;
// any: all of them.
export const SIMILAR_SCOPES = Object.freeze(['other_companies', 'any', 'same_company']);

// Are the vectors of a posting still of the text it has? Each chunk must hash as it did when it was embedded (the title is part of what is embedded), and the chunks must account for all of
// the text: what lies outside them, before the first, between two and after the last, may only be blank (chunk.mjs cuts a text into lines and sentences and loses nothing else). A text that has
// had a paragraph added since keeps every chunk it had, and is not the text the mean of its chunks stands for.
function vectorsFit(chunks, { title, text }) {
  if (typeof text !== 'string') return false;
  let at = 0;
  for (const chunk of [...chunks].sort((a, b) => a.start - b.start)) {
    if (chunk.start < at || chunk.end > text.length || text.slice(at, chunk.start).trim() !== '' || chunkHash(title, text.slice(chunk.start, chunk.end)) !== chunk.hash) return false;
    at = chunk.end;
  }
  return text.slice(at).trim() === '';
}

// What the model is told when a posting it started from has no vectors it can start from, and why: it has none yet, or they are of other text than the posting has now
const NOT_EMBEDDED_WHY = { missing: 'it has no complete vectors yet', changed: 'its text changed since it was embedded' };
const notEmbedded = (problems) => `similar_jobs cannot start from ${problems.map(({ id, why }) => `${id} (${NOT_EMBEDDED_WHY[why]})`).join(', ')}, so there is nothing to compare ${problems.length === 1 ? 'it' : 'them'} with. Vectors are made when the operator builds them, and again after a text changes. Start from other postings; search_jobs and filter_jobs still find ${problems.length === 1 ? 'it' : 'them'}.`;

class EmbeddingFailed extends Error {
  constructor(kind, detail) { super(`the embedding service failed (${kind})`); this.kind = kind; this.detail = detail; }
}

// The kind of failure from what the vector layer's client threw (ApiError: status 0 is "no answer at all") or what gcloud said.
function kindOf(e) {
  const message = String(e?.message ?? '');
  if (/gcloud|access token|metadata server token request failed: HTTP (401|403|404)/i.test(message)) return 'auth';
  const status = e?.status;
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate';
  if (status === 0 || status >= 500) return 'unavailable';
  if (status === 400 || status === 422) return 'rejected';
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|network|timed? ?out/i.test(message)) return 'unavailable';
  return 'other';
}

// A line for the operator's log from the far end's words: the token and the project are gone, markup is stripped, and it is short.
function scrubbed(text, secrets) {
  let out = String(text ?? '');
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[redacted]');
  return out
    .replace(/Bearer\s+[\w.~+\/=-]+/gi, 'Bearer [token]')
    .replace(/\bya29\.[\w.~+\/=-]+/g, '[token]')
    .replace(/projects\/[^\/\s'"]+/g, 'projects/[project]')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

const describeSets = (sets) => (sets.length ? sets.map((s) => `${s.model}, ${s.dim} dimensions (${s.vectors} vectors)`).join('; ') : 'no vectors at all');

// The postings that a set of conditions (fields.mjs) allows are taken from job_fields once for each kind of call, into a temporary table of the vector index's own connection (the
// file is not written), and kept as long as the vector index is: asking the table for every one of 113,000 postings costs 35 to 55 ms, looking each up in a list of the ones
// that pass costs 17. Like the vectors, this is a snapshot taken when it is first needed: a change of the table is seen after a restart, and a posting that fails a condition
// by now is tested again when its row is read (tools.mjs), so that nothing that does not pass is ever shown. At most MAX_MASKS sets are kept (a matcher takes the number as an option); a kind of call beyond them asks the
// table every time. More than there were: every tool that ranks by meaning has its own conditions (employment types, a filter), and they all share the room.
export const MAX_MASKS = 16;

// The memory of the vectors of the requests that were embedded lately. A model that asks about the same request again, with another condition or to widen the search, should neither wait
// for the embedding service nor cost another paid call. It is kept in memory only (never written, never logged, gone when the matcher is closed), for QUERY_CACHE_MS from the call that
// made the vector, and holds at most QUERY_CACHE_ENTRIES vectors (the one used longest ago leaves first). A vector that has had its time is dropped the next time the memory is used, not
// when enough newer ones push it out: at most 500 are held, so looking through them costs nothing. The key is a hash of the model, the dimension and the text trimmed and in NFKC (full-width
// and half-width forms are one text), so the text itself is no key; case is not folded: Go and go, IT and it, Swift and swift are not the same request. A hit can therefore give the vector
// of the same words in another width than the one asked: a model embeds that a hair differently, never as another meaning. Only a vector is kept, never a failure.
//
// Only the tools named in REMEMBERED use it. The text of match_resume is a person's profile, and the project tells its users that the server keeps no resume content: a vector made from a
// profile is as much of it as an embedding is, so it is embedded at every call and gone when the call is (it is neither read from the memory nor put into it). The requests of
// search_by_meaning are a sentence that a guard has checked for the look of a resume and for contact details. A tool that is not named here is not remembered: new tools start private.
const REMEMBERED = new Set(['search_by_meaning']);
export const QUERY_CACHE_ENTRIES = 500;
export const QUERY_CACHE_MS = 30 * 60 * 1000;

function createQueryCache({ now, max = QUERY_CACHE_ENTRIES, ttlMs = QUERY_CACHE_MS }) {
  const entries = new Map(); // key -> {vector, at}; a Map keeps the order its keys were added in: the first is the one used longest ago
  const sweep = () => { const t = now(); for (const [key, entry] of entries) if (t - entry.at >= ttlMs) entries.delete(key); };
  return {
    get(key) {
      sweep();
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key);
      entries.set(key, entry); // used now: it goes to the end
      return entry.vector;
    },
    set(key, vector) {
      sweep();
      entries.delete(key);
      entries.set(key, { vector, at: now() });
      while (entries.size > max) entries.delete(entries.keys().next().value);
    },
    clear() { entries.clear(); },
    size: () => entries.size,
  };
}

// served: {sql, jobs, excluded}: the condition (' AND ...' on jobs under the name j) that says which postings are served, how many they are, and the rowids of the postings of job_exclusions (store.mjs)
// now: the clock of the memory of vectors, maxMasks: how many kinds of conditions are kept as a list of postings (the tests set them)
export function createMatcher({ config, embedder, db, log = () => {}, served = { sql: '', jobs: 0 }, now = Date.now, maxMasks = MAX_MASKS }) {
  let index = null, loading = null;
  let unmatchable = 0; // how many served postings are not in the index; their rowids are in the temporary table `unmatchable` of the index's connection
  const masks = new Map(); // the `where` of a kind of call (its text and values) -> the temporary table of the rowids it allows
  const cache = createQueryCache({ now });

  // The postings of job_exclusions are in no answer (exclusions.mjs), so they take no place in the window of the closest 200 either: they are left out BEFORE the ranking, as the conditions of a call are.
  // A serving file does not hold them, so its window is filled with postings that are served; a main file that ranked them first and dropped them after showed fewer than 200 where the serving file
  // showed 200 (a total of 109 to 199, and a last page that was short). With 8 postings excluded nobody saw it; the oracle found it on the real data once 2,399 list pages were excluded,
  // because a list page names every kind of work and is close to almost every request. The rowids go into a temporary table of the index's own connection, once, when the index is loaded (a change of
  // job_exclusions is seen after a restart, as everywhere else), and every `where` of a search carries the condition that names it.
  let hasExcluded = false;
  const NOT_EXCLUDED = 'jobs.rowid NOT IN (SELECT rid FROM temp.excluded)';
  // -> {sql, params} for the `where` of the vector search: the list of allowed rowids if there is one (made now if there is room), else the conditions themselves
  function allowed(where) {
    const key = JSON.stringify([where.sql, where.params]);
    let table = masks.get(key);
    if (!table && masks.size < maxMasks) {
      table = `allowed_${masks.size}`; // our own name, never text of the model's
      index.db.exec(`CREATE TEMP TABLE ${table} (rid INTEGER PRIMARY KEY)`);
      index.db.prepare(`INSERT INTO temp.${table} SELECT rowid FROM jobs WHERE (${where.sql})`).run(...where.params);
      masks.set(key, table);
    }
    return table ? { sql: `EXISTS (SELECT 1 FROM temp.${table} allowed WHERE allowed.rid = jobs.rowid)`, params: [] } : where;
  }

  async function load() {
    if (!embedder) throw new IndexProblem(NOT_THERE.noEmbedder);
    let opened;
    try {
      opened = await openVectorIndex(config.db, { model: embedder.model, dim: embedder.dim, recipe: DEFAULT_RECIPE });
    } catch (e) {
      log(`cannot open the vector index: ${e.message}`);
      throw new IndexProblem(NOT_THERE.cannotOpen);
    }
    if (!opened.size.jobs) {
      opened.close();
      let have = 'unknown';
      try { have = describeSets(vectorSets(db)); } catch { /* an old or missing vector schema: the message below is enough */ }
      throw new IndexProblem((who) => NOT_THERE.noVectors(who, embedder, have));
    }
    opened.db.function('folded_has', { deterministic: true }, foldedHas); // the location condition of fields.mjs runs in this connection too
    if (served.excluded?.length) {
      opened.db.exec('CREATE TEMP TABLE excluded (rid INTEGER PRIMARY KEY)');
      const put = opened.db.prepare('INSERT INTO temp.excluded (rid) VALUES (?)');
      opened.db.exec('BEGIN');
      for (const rid of served.excluded) put.run(rid);
      opened.db.exec('COMMIT');
      hasExcluded = true;
    }
    log(`vector index loaded: ${opened.size.jobs} postings, ${opened.size.chunks} chunks (${embedder.model}, ${embedder.dim} dimensions)`);
    // The served postings that the index does not hold cannot be returned by any call. They are listed once, now, as the index is (a snapshot, like the masks below): a call counts the ones
    // in its scope from this list, which costs nothing when there are none (the default file has none) and a few milliseconds when there are some (a file made with --keep-restricted).
    const lacking = [];
    for (const row of opened.db.prepare(`SELECT j.rowid AS rid FROM jobs j WHERE 1 = 1${served.sql}`).iterate()) if (!opened.holds(row.rid)) lacking.push(row.rid);
    if (lacking.length) {
      opened.db.exec('CREATE TEMP TABLE unmatchable (rid INTEGER PRIMARY KEY)');
      const put = opened.db.prepare('INSERT INTO temp.unmatchable (rid) VALUES (?)');
      opened.db.exec('BEGIN');
      for (const rid of lacking) put.run(rid);
      opened.db.exec('COMMIT');
      log(`vector index: ${lacking.length} of the ${served.jobs} postings served have no complete vectors, so the tools that rank by meaning (${['search_by_meaning', 'similar_jobs', ...(config.matchResume === 'off' ? [] : ['match_resume'])].join(', ')}) cannot rank them (search_jobs, filter_jobs and get_job find them; vectors/build.mjs embeds them, the restricted ones with --include-ai-restricted)`);
    }
    unmatchable = lacking.length;
    return opened;
  }

  // The index, loaded at the first call (and again at the next if that failed). A tool that asks for it gets the reason in its own name.
  const loaded = async () => (index ??= await (loading ??= load().finally(() => { loading = null; })));
  async function ensureIndex(tool) {
    if (typeof tool !== 'string' || tool === '') throw new TypeError('the matcher needs the name of the tool that asks: the messages of a failure name it');
    try {
      return await loaded();
    } catch (e) {
      if (e instanceof IndexProblem) throw new ToolError(e.say(tool), 'unavailable');
      throw e;
    }
  }

  // How many of the served postings that the index cannot rank are in the scope of a call (its company, sources and conditions): 0 where there are none to look at.
  function notMatchable({ companyIds, excludeCompanyIds, sources, asked, rowids }) {
    if (!unmatchable) return 0;
    const clauses = [], params = [];
    if (rowids) { clauses.push('jobs.rowid IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify([...rowids])); } // the postings the call is limited to (the keyword matches of search_by_meaning)
    if (companyIds) { clauses.push(`jobs.hojin_bango IN (${companyIds.map(() => '?').join(', ')})`); params.push(...companyIds); }
    if (excludeCompanyIds?.length) { clauses.push(`jobs.hojin_bango NOT IN (${excludeCompanyIds.map(() => '?').join(', ')})`); params.push(...excludeCompanyIds); }
    if (sources) { clauses.push(`jobs.source IN (${sources.map(() => '?').join(', ')})`); params.push(...sources); }
    if (asked) { clauses.push(`(${asked.sql})`); params.push(...asked.params); }
    return index.db.prepare(`SELECT COUNT(*) AS n FROM temp.unmatchable u JOIN jobs ON jobs.rowid = u.rid${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}`).get(...params).n;
  }

  // The embedder as queryVector sees it, with its failures told apart from our own bugs: a dead network or an expired gcloud login is something the model can report.
  const guardedEmbedder = embedder && {
    model: embedder.model,
    dim: embedder.dim,
    embed: async (...args) => {
      try { return await embedder.embed(...args); } catch (cause) { throw new EmbeddingFailed(kindOf(cause), `${cause?.status !== undefined ? `${cause.status} ` : ''}${cause?.message ?? cause}`); }
    },
  };

  // text -> its query vector (a unit-length Float32Array). The index is looked at first: a text that nothing could search with (no vectors of this model, no index) is not worth a paid call.
  // The vector is remembered for a while if the tool is one of REMEMBERED (see the memory above), else it is made at every call.
  async function embedQuery(text, { tool }) {
    await ensureIndex(tool);
    const wanted = typeof text === 'string' ? text.trim() : text; // what the embedder is sent: the text as it was written, without the blanks around it
    const key = REMEMBERED.has(tool) && typeof wanted === 'string' ? createHash('sha256').update(`${embedder.model}\u0000${embedder.dim}\u0000${wanted.normalize('NFKC')}`).digest('base64') : null;
    const known = key === null ? undefined : cache.get(key);
    if (known !== undefined) return known;
    try {
      const vector = await queryVector(wanted, { embedder: guardedEmbedder });
      if (key !== null) cache.set(key, vector);
      return vector;
    } catch (e) {
      if (e instanceof EmbeddingFailed) {
        log(`embedding failed (${e.kind}): ${scrubbed(e.detail, embedder.secrets?.() ?? [])}`);
        throw new ToolError(embeddingMessage(e.kind, tool), 'embedding_failed');
      }
      if (e instanceof RangeError || /nothing to match/.test(e.message)) throw new ToolError(`The ${what(tool)} cannot be used: ${e.message}.`);
      throw e;
    }
  }

  // vector -> {hits: [{hojin_bango, final_url, title, rowid, score, chunk: {index, start, end, hash}}] best first, notMatchable}; notMatchable: how many served postings in the scope of the
  // call have no complete vectors and so are in no list of hits (with rowids: of those postings)
  // The scope: companyIds (only these companies), excludeCompanyIds (not these), sources, rowids (only the postings with these rowids of jobs), and conditions: fields.mjs conditions (part-time
  // only left out, employment types asked for), applied before the ranking like the filter. Whatever else, postings of sites that bar AI crawlers follow the operator's setting.
  async function searchVector(vector, { tool, companyIds, excludeCompanyIds, sources, conditions = [], rowids, k }) {
    await ensureIndex(tool);
    const filter = { aiRestricted: config.servesRestricted };
    if (companyIds) filter.companyIds = companyIds;
    if (excludeCompanyIds) filter.excludeCompanyIds = excludeCompanyIds;
    if (sources) filter.sources = sources;
    const asked = whereOf(conditions);
    const scope = hasExcluded ? { sql: `(${asked?.sql ?? '1'}) AND ${NOT_EXCLUDED}`, params: asked?.params ?? [] } : asked; // the excluded postings are left out before the ranking (see NOT_EXCLUDED)
    const where = scope && allowed(scope);
    const hits = index.search(vector, { k, filter, ...(rowids ? { rowids } : {}), ...(where ? { where: where.sql, params: where.params } : {}) });
    return { hits, notMatchable: notMatchable({ companyIds, excludeCompanyIds, sources, asked, rowids }) };
  }

  return {
    // Is the embedder the offline stand-in (a model whose name starts with fake-: vectors/fake.mjs)? It embeds on this machine, sends nothing anywhere and compares characters, not
    // meaning; the tools say so where they would name the service that embeds (tools.mjs). false for Vertex AI, and for a matcher with no embedder.
    offline: Boolean(embedder) && String(embedder.model ?? '').startsWith(FAKE_PREFIX),
    embedQuery,
    searchVector,
    // -> as searchVector, for a profile (the text of a person's resume): embedded as a query and searched
    async match(profile, { companyIds, sources, conditions = [], k }) {
      const vector = await embedQuery(profile, { tool: 'match_resume' });
      return searchVector(vector, { tool: 'match_resume', companyIds, sources, conditions, k });
    },
    // -> as searchVector, for postings like the seeds: [{id, rowid, hojin_bango, title, text}] (id: how the model names the posting; rowid: its rowid of jobs; title and text: the posting as it is
    // read now), at least one. The vector is the mean of the vectors the index holds for them (index.vectorOf): nothing is embedded and nothing is sent anywhere. scope (SIMILAR_SCOPES): the
    // companies of the seeds are left out (other_companies), the only ones (same_company), or not looked at (any). The seeds are among the hits, as every posting is the most like itself: the
    // caller leaves them out. A seed is started from only if the index holds all of its chunks AND each chunk is of the text it has now (the vectors are of the text they were made from: after
    // the postings were loaded again without the vectors, or when another posting has been given the rowid, they are not): else not_embedded, naming it and why, and nothing is searched.
    async similar(seeds, { scope = 'other_companies', sources, conditions = [], k }) {
      const tool = 'similar_jobs';
      if (!SIMILAR_SCOPES.includes(scope)) throw new RangeError(`scope is one of ${SIMILAR_SCOPES.join(', ')}`);
      const idx = await ensureIndex(tool);
      const problems = [];
      for (const seed of seeds) {
        const chunks = idx.chunksOf(seed.rowid);
        if (chunks === null) problems.push({ id: seed.id, why: 'missing' });
        else if (!vectorsFit(chunks, seed)) problems.push({ id: seed.id, why: 'changed' });
      }
      if (problems.length) throw new ToolError(notEmbedded(problems), 'not_embedded');
      const companies = [...new Set(seeds.map((seed) => seed.hojin_bango))];
      return searchVector(idx.vectorOf(seeds.map((seed) => seed.rowid)), { tool, sources, conditions, k, ...(scope === 'same_company' ? { companyIds: companies } : scope === 'other_companies' ? { excludeCompanyIds: companies } : {}) });
    },
    // How many vectors the memory holds: a number, never what they were made from (the tests check that a profile leaves nothing in it)
    remembered: () => cache.size(),
    // How many kinds of conditions are kept as a list of allowed postings (at most maxMasks): a number, for the tests of the fallback beyond them
    masks: () => masks.size,
    // Loads the vector index now instead of at the first call (the HTTP mode does, at start: the first call of a person should not wait for it). It never throws:
    // where it cannot be loaded the tools say so when they are asked, as they always did.
    async preload() {
      try {
        await loaded();
        return true;
      } catch (e) {
        log(`vector index: not loaded at start (${e instanceof IndexProblem ? e.say('the vector search') : e?.name ?? 'Error'})`);
        return false;
      }
    },
    close() { index?.close(); index = null; unmatchable = 0; masks.clear(); cache.clear(); },
  };
}
