// Brute-force cosine search over the stored vectors, held in memory.
//
//   const index = loadVectorIndex(db, { model, dim, recipe });   // recipe defaults to DEFAULT_RECIPE; reads chunk_vectors + job_chunks (joined to jobs for the title) once
//   index.search(queryVector, { k: 10, filter, keys, rowids, where, params })
//        -> [{hojin_bango, final_url, title, rowid, score, chunk: {index, start, end, hash}}], best first (rowid: the rowid of the job in the table jobs)
//   index.holds(rowid)   // is the job with this rowid of jobs in the index (can a search return it at all)?
//   index.vectorOf(rowids)   // the vector of "jobs like these": the unit mean of the vectors of the jobs with those rowids, to search with
//   index.chunksOf(rowid)     // [{index, start, end, hash}] the chunks held for a job (null if it is not held): to check that they are of the text read now
//   const served = await openVectorIndex(file, { model, dim, recipe });   // the same over a READ-ONLY handle: {...index, db, close()}; what a server should use
//
// A job is scored by its best chunk and appears once. chunk.start / chunk.end index jobs.text (UTF-16, jobs.text.slice(start, end) is the passage) and chunk.hash
// is the hash of the chunk that was embedded: compare it with chunkHash(title, jobs.text.slice(start, end)) to see whether the text changed since.
// Vectors are unit length, so cosine similarity is a dot product. Memory is about 3 KB per unique vector at 768 dimensions (60,000 -> 184 MB).
// The index is a snapshot: jobs added or changed after it was loaded are not in it (load it again).
//
// A job is in the index only if EVERY chunk of its map has a vector. A job whose last chunk is still being embedded, was refused, or lost its run to a kill would
// otherwise match through the part that is embedded while the rest of its text is missing. index.size.incompleteJobs counts the jobs left out for that reason (they
// are in the file with a map but without all their vectors: also the jobs a build skipped on purpose, such as those of sites that bar AI crawlers); the build reports
// the same jobs as "incomplete". Only the vectors of the jobs in the index are held in memory.
//
// Restricting the jobs, BEFORE ranking (an answer of k jobs is always the k best of the allowed ones):
//   filter  the safe way, for anything that takes its input from a user or a model (the MCP layer): an object of fixed fields, turned into SQL from fixed fragments
//           with bound values, and anything it does not know is a TypeError. Fields: aiRestricted, companyIds, sources, pageTypes (arrays of at most 1,000 strings
//           each; an empty array allows nothing) and excludeCompanyIds (the same kind of array: the jobs of those companies are left out; an empty array leaves nothing
//           out). They are read as OWN properties of the object only, never through its prototype.
//           aiRestricted is false unless the filter says true, and EVERY search applies it, with no filter at all as well as with only keys or where: the jobs of sites
//           that bar AI crawlers (ai_restricted = 1) are served only to a caller that asks for them, and so are rows that have no verdict (NULL). A server that lets a
//           model fill in the filter must set aiRestricted itself.
//   keys    [{hojin_bango, final_url}], exact lookups, no SQL.
//   rowids  [rowid of jobs] (an array or a Set of whole numbers), exact lookups, no SQL: the jobs with those rowids and no others (the hits of another search, the matches of a keyword
//           search). A rowid that is no job of the index allows nothing and is no error.
//   where / params  RAW SQL on the columns of jobs ('source = ? AND page_type = ?', values in params). TRUSTED INPUT ONLY, for the command line and for code that
//           writes the condition itself: it is spliced into the SQL as written, so text from a user or a model can read every table of the file (a sub-select
//           through any other table), undo any other condition it is joined to (OR 1), and stall the process (an endless recursive query: node:sqlite has no
//           statement timeout). It cannot write (the driver compiles one statement) but open the handle read-only anyway (openVectorIndex).
// All restrictions must hold. k is read as a whole number and at most MAX_K; anything below 1 or not a number gives no hits.
// The WHERE, filter and rowids forms (and vectorOf) identify jobs by rowid, so they assume the rowids of jobs do not change while the index is in use (they do under VACUUM; so does the
// Layer 3 search index jobs_fts). They read the jobs table at the time of the search, so a row that became restricted after the index was loaded is not served.
import { hasVectorTables, requireCurrentSchema } from './db.mjs';
import { DEFAULT_RECIPE } from './recipe.mjs';
import { unit } from './vec.mjs';

export const MAX_K = 200;
const MAX_FILTER_VALUES = 1000;
const FILTER_COLUMNS = { companyIds: 'hojin_bango', sources: 'source', pageTypes: 'page_type' }; // field -> column: fixed here, never taken from the caller
const FILTER_FIELDS = ['aiRestricted', ...Object.keys(FILTER_COLUMNS), 'excludeCompanyIds'];

// A filter object -> {sql, params, excludeCompanies}. The column names come from the table above; the values only ever travel as bound parameters. excludeCompanyIds (the jobs of those
// companies are left out; an empty list leaves nothing out) is not SQL at all: the index knows the company of each of its jobs, and a NOT IN would have the file read its whole table of
// postings (46 ms warm and 1.2 s cold on the full file, against about 1 ms in memory). It comes back as a Set for the search to apply.
function filterToSql(filter) {
  if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) throw new TypeError('filter must be an object such as {aiRestricted: false, companyIds: [...], sources: [...], pageTypes: [...], excludeCompanyIds: [...]}');
  for (const field of Object.keys(filter)) {
    if (!FILTER_FIELDS.includes(field)) throw new TypeError(`unknown filter field ${JSON.stringify(field)}; the fields are ${FILTER_FIELDS.join(', ')}`);
  }
  const own = (field) => (Object.hasOwn(filter, field) ? filter[field] : undefined); // never through the prototype: {"__proto__": {"aiRestricted": true}} must not switch the flag on
  const aiRestricted = own('aiRestricted');
  if (aiRestricted !== undefined && typeof aiRestricted !== 'boolean') throw new TypeError('filter.aiRestricted must be true or false');
  const listOf = (field) => {
    const values = own(field);
    if (values !== undefined && (!Array.isArray(values) || values.length > MAX_FILTER_VALUES || values.some((v) => typeof v !== 'string'))) throw new TypeError(`filter.${field} must be an array of at most ${MAX_FILTER_VALUES} strings`);
    return values;
  };
  const clauses = [], params = [];
  if (aiRestricted !== true) clauses.push('ai_restricted = 0');
  for (const [field, column] of Object.entries(FILTER_COLUMNS)) {
    const values = listOf(field);
    if (values === undefined) continue;
    clauses.push(values.length ? `${column} IN (${values.map(() => '?').join(', ')})` : '0');
    params.push(...values);
  }
  const excluded = listOf('excludeCompanyIds');
  return { sql: clauses.join(' AND '), params, excludeCompanies: excluded?.length ? new Set(excluded) : null };
}

export function loadVectorIndex(db, { model, dim, recipe = DEFAULT_RECIPE }) {
  requireCurrentSchema(db);
  const present = hasVectorTables(db);
  // 1. which hashes have a vector of this model, dimension and recipe (not the vectors yet)
  const stored = new Set(present ? db.prepare('SELECT hash FROM chunk_vectors WHERE model = ? AND dim = ? AND recipe = ? AND length(vec) = ?').all(model, dim, recipe, dim * 4).map((r) => r.hash) : []);

  // 2. the jobs that are whole: every row of their map has a vector. The rows of a job follow each other (ORDER BY job, chunk).
  const jobs = []; // {hojin_bango, final_url, title} of each job in the index, numbered in the order of appearance
  const jobIds = []; // the rowid in jobs of each of them (for the WHERE filter: a rowid comes out of an index without reading the rows)
  const jobOfJobId = new Map();
  const wanted = []; // {job, index, start, end, hash} of the chunks of those jobs
  let incompleteJobs = 0;
  if (present) {
    let cur = null;
    const finish = () => {
      if (!cur) return;
      if (cur.whole) {
        const job = jobs.length;
        jobOfJobId.set(cur.jid, job); jobIds.push(cur.jid); jobs.push(cur.job);
        for (const row of cur.rows) wanted.push({ job, ...row });
      } else incompleteJobs++;
      cur = null;
    };
    const rows = db.prepare(`SELECT j.rowid AS jid, c.hojin_bango, c.final_url, c.chunk_idx, c.start_char, c.end_char, c.hash, j.title
      FROM job_chunks c JOIN jobs j ON j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url WHERE c.recipe = ? ORDER BY c.hojin_bango, c.final_url, c.chunk_idx`);
    for (const r of rows.iterate(recipe)) {
      if (!cur || cur.jid !== r.jid) { finish(); cur = { jid: r.jid, whole: true, job: { hojin_bango: r.hojin_bango, final_url: r.final_url, title: r.title }, rows: [] }; }
      if (!stored.has(r.hash)) cur.whole = false;
      cur.rows.push({ index: r.chunk_idx, start: r.start_char, end: r.end_char, hash: r.hash });
    }
    finish();
  }

  // 3. the vectors of those chunks only
  const needed = new Set(wanted.map((w) => w.hash));
  const vecs = new Float32Array(needed.size * dim);
  const slotOf = new Map();
  let slots = 0;
  if (needed.size) {
    for (const r of db.prepare('SELECT hash, vec FROM chunk_vectors WHERE model = ? AND dim = ? AND recipe = ?').iterate(model, dim, recipe)) {
      if (!needed.has(r.hash) || r.vec.byteLength !== dim * 4 || slots >= needed.size) continue;
      new Uint8Array(vecs.buffer, slots * dim * 4, dim * 4).set(r.vec);
      slotOf.set(r.hash, slots++);
    }
  }
  const cJob = [], cSlot = [], cIndex = [], cStart = [], cEnd = [], cHash = [];
  for (const w of wanted) {
    const slot = slotOf.get(w.hash);
    if (slot === undefined) continue; // the vector went away between the two reads
    cJob.push(w.job); cSlot.push(slot); cIndex.push(w.index); cStart.push(w.start); cEnd.push(w.end); cHash.push(w.hash);
  }
  const chunks = cJob.length;
  // the chunks of a job follow each other (they were listed job by job): where they start, and how many there are
  const firstChunk = new Int32Array(jobs.length).fill(-1), chunkCount = new Int32Array(jobs.length);
  for (let c = 0; c < chunks; c++) if (chunkCount[cJob[c]]++ === 0) firstChunk[cJob[c]] = c;
  // rowid -> job number for the WHERE and filter forms: a plain array when the rowids are dense, a Map otherwise
  const maxId = jobIds.reduce((m, id) => Math.max(m, id), 0);
  const jobAtId = maxId <= 4_000_000 ? new Int32Array(maxId + 1).fill(-1) : null;
  if (jobAtId) jobIds.forEach((id, job) => { jobAtId[id] = job; });
  let jobOfKey = null; // "hojin_bango NUL final_url" -> job number, made when a keys restriction first needs it

  // the number of the job with this rowid of jobs, or -1: a rowid that is no job of the index (a job added after the index was loaded, one that is not whole, a number beyond the array)
  const jobOfRowid = (rowid) => (jobAtId ? jobAtId[rowid] ?? -1 : jobOfJobId.get(rowid) ?? -1);
  // rowids as a caller gives them (an array or a Set of whole numbers) -> an array; anything else is a TypeError
  const rowidList = (rowids) => {
    const list = Array.isArray(rowids) || rowids instanceof Set ? Array.from(rowids) : null;
    if (list === null || !list.every(Number.isSafeInteger)) throw new TypeError('rowids must be an array (or a Set) of whole numbers: rowids of the table jobs');
    return list;
  };

  // 1 per job that satisfies SQL `where` (bound `params`)
  function maskOfSql(where, params) {
    const mask = new Uint8Array(jobs.length);
    for (const { jid } of db.prepare(`SELECT rowid AS jid FROM jobs WHERE (${where})`).all(...params)) {
      const job = jobOfRowid(jid);
      if (job >= 0) mask[job] = 1;
    }
    return mask;
  }

  // The jobs a search may return: 1 per allowed job. The filter always applies, so does its default (restricted jobs out), whatever else is given.
  function allowedJobs({ keys, rowids, where, params, filter }) {
    const allowed = new Uint8Array(jobs.length).fill(1);
    const restrict = (mask) => { for (let i = 0; i < allowed.length; i++) allowed[i] &= mask[i]; };
    const f = filterToSql(filter);
    restrict(maskOfSql(f.sql || '1', f.params));
    if (f.excludeCompanies) restrict(Uint8Array.from(jobs, (job) => (f.excludeCompanies.has(job.hojin_bango) ? 0 : 1)));
    if (keys !== undefined) {
      jobOfKey ??= new Map(jobs.map((job, n) => [`${job.hojin_bango}\u0000${job.final_url}`, n]));
      const mask = new Uint8Array(jobs.length);
      for (const key of keys) { const job = jobOfKey.get(`${key.hojin_bango}\u0000${key.final_url}`); if (job !== undefined) mask[job] = 1; }
      restrict(mask);
    }
    if (rowids !== undefined) {
      const mask = new Uint8Array(jobs.length);
      for (const rowid of rowidList(rowids)) { const job = jobOfRowid(rowid); if (job >= 0) mask[job] = 1; }
      restrict(mask);
    }
    if (where) restrict(maskOfSql(where, params));
    return allowed;
  }

  function search(query, { k = 10, keys, rowids, where, params = [], filter = {} } = {}) {
    if (query.length !== dim) throw new Error(`the query has ${query.length} dimensions, the index ${dim}`);
    const q = unit(query);
    const allowed = allowedJobs({ keys, rowids, where, params, filter }); // checks the restrictions even when k says there is nothing to return
    k = Math.min(Math.floor(Number(k)), MAX_K);
    if (!(k >= 1)) return [];
    const bestScore = new Float32Array(jobs.length).fill(-Infinity);
    const bestChunk = new Int32Array(jobs.length).fill(-1);
    for (let c = 0; c < chunks; c++) {
      if (!allowed[cJob[c]]) continue;
      const off = cSlot[c] * dim;
      let s = 0;
      for (let i = 0; i < dim; i++) s += q[i] * vecs[off + i];
      const job = cJob[c];
      if (s > bestScore[job]) { bestScore[job] = s; bestChunk[job] = c; }
    }
    const top = []; // job numbers, best first, at most k
    for (let job = 0; job < jobs.length; job++) {
      if (bestChunk[job] < 0 || (top.length === k && bestScore[job] <= bestScore[top[k - 1]])) continue;
      let at = top.length;
      while (at > 0 && bestScore[top[at - 1]] < bestScore[job]) at--;
      top.splice(at, 0, job);
      if (top.length > k) top.pop();
    }
    return top.map((job) => {
      const c = bestChunk[job];
      return { ...jobs[job], rowid: jobIds[job], score: bestScore[job], chunk: { index: cIndex[c], start: cStart[c], end: cEnd[c], hash: cHash[c] } };
    });
  }

  // The vector to search with for "postings like these": the unit mean of the vectors of the jobs with these rowids (an array or a Set; a job named twice counts once), where the vector
  // of a job is the unit mean of its own chunks. Every job counts once, whatever the length of its text; a mean over the chunks of all the jobs would let the longest posting decide.
  // The jobs have to be in the index (holds()): a job that is not whole would be a start from a part of its text, so it is an error that names the rowids. A search by the vector
  // scores every job by its best chunk as always, so the jobs it was made of are not special in the answer (a job of one chunk is at cosine 1, one of two is not): a caller that
  // does not want them in it leaves them out (the `rowids` restriction allows jobs; leaving some out is for the caller).
  function vectorOf(rowids) {
    const wanted = [...new Set(rowidList(rowids))];
    if (!wanted.length) throw new RangeError('vectorOf needs the rowid of at least one job');
    const lacking = wanted.filter((rowid) => jobOfRowid(rowid) < 0 || chunkCount[jobOfRowid(rowid)] === 0);
    if (lacking.length) throw new RangeError(`the index does not hold the job${lacking.length > 1 ? 's' : ''} with rowid ${lacking.join(', ')} (holds() says which jobs it has)`);
    const sum = new Float64Array(dim), mine = new Float64Array(dim);
    for (const rowid of wanted) {
      const job = jobOfRowid(rowid);
      mine.fill(0);
      for (let c = firstChunk[job]; c < firstChunk[job] + chunkCount[job]; c++) {
        const off = cSlot[c] * dim;
        for (let i = 0; i < dim; i++) mine[i] += vecs[off + i];
      }
      const norm = Math.hypot(...mine) || 1;
      for (let i = 0; i < dim; i++) sum[i] += mine[i] / norm;
    }
    return unit(sum);
  }

  // The chunks the index holds for the job with this rowid of jobs: [{index, start, end, hash}] as they were when the index was loaded, or null when the index does not hold the job (holds()).
  // A caller that starts from a job (vectorOf) reads the text of the job NOW and compares chunkHash(title, text.slice(start, end)) with each hash: the vectors are of the text they were made
  // from, and a posting loaded again since, or a rowid that another posting has been given, is not that text. A copy: nothing the caller does to it changes the index.
  const chunksOf = (rowid) => {
    const job = Number.isSafeInteger(rowid) ? jobOfRowid(rowid) : -1;
    if (job < 0 || chunkCount[job] === 0) return null;
    const out = [];
    for (let c = firstChunk[job]; c < firstChunk[job] + chunkCount[job]; c++) out.push({ index: cIndex[c], start: cStart[c], end: cEnd[c], hash: cHash[c] });
    return out;
  };

  // Is the job with this rowid of jobs in the index, that is, can a search rank it (every chunk of its map has a vector)? For a caller that has a list of postings and needs to tell
  // which of them a search can never return: the jobs that are not in the index, whatever the filters say.
  const holds = (rowid) => jobOfRowid(rowid) >= 0;

  return { model, dim, recipe, size: { jobs: jobs.length, chunks, vectors: slots, incompleteJobs }, search, holds, vectorOf, chunksOf };
}

// For a server: opens the file read-only (nothing that a query or a filter does can write), loads the index, and returns it with the handle and a close().
export async function openVectorIndex(file, key) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 30_000 });
  try {
    return { ...loadVectorIndex(db, key), db, close: () => db.close() };
  } catch (e) {
    db.close();
    throw e;
  }
}
