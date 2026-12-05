// Resume (or profile) text -> the closest jobs.
//
//   const index = await openVectorIndex(file, { model, dim, recipe });        // read-only (search.mjs)
//   const hits = await matchJobs(resumeText, { index, embedder, k: 50, filter: { sources: ['hrmos'] } });
//
// The text may be Japanese, Chinese or English, up to MAX_QUERY_CHARS characters (longer is refused before anything is sent: every 3,000 characters are one paid
// text). It is embedded as a RETRIEVAL_QUERY (no title); a text longer than one chunk is cut the way a JD is and the unit-length mean of its pieces' vectors is the
// query. Hits are those of index.search (best chunk per job, with its range and hash); filter / keys / where / params restrict the jobs before ranking, and k is
// clamped, as described in search.mjs: a caller that passes what a user or a model said must use `filter`, never `where`.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CHUNK_CHARS, chunkText } from './chunk.mjs';
import { EMBEDDER_OPTIONS, EMBEDDER_USAGE, makeEmbedder, positive } from './config.mjs';
import { vectorSets } from './db.mjs';
import { DEFAULT_RECIPE, parseRecipe } from './recipe.mjs';
import { MAX_K, loadVectorIndex } from './search.mjs';
import { meanUnit, unit } from './vec.mjs';

export const MAX_QUERY_CHARS = 20_000;

// The query vector of a text: the text embedded as a RETRIEVAL_QUERY (no title) and made unit length; a text longer than one chunk is cut as a JD is and the unit mean of its pieces'
// vectors is the query. The limits are checked before anything is sent. For a caller that searches with the vector itself, and keeps it (the MCP server caches the vectors of the requests it
// has seen); matchJobs is this and the search.
export async function queryVector(queryText, { embedder, chunkChars = CHUNK_CHARS }) {
  if (typeof queryText !== 'string') throw new TypeError('the text to match must be a string');
  if (queryText.length > MAX_QUERY_CHARS) throw new RangeError(`the text is ${queryText.length} characters; at most ${MAX_QUERY_CHARS} are accepted`);
  const pieces = chunkText(queryText, { maxChars: chunkChars });
  if (!pieces.length) throw new Error('nothing to match: the text is empty');
  const results = await embedder.embed(pieces.map((p) => ({ text: p.text })), { task: 'RETRIEVAL_QUERY' });
  return results.length === 1 ? unit(results[0].vector) : meanUnit(results.map((r) => r.vector));
}

export async function matchJobs(queryText, { index, embedder, k = 50, where, params, keys, filter, chunkChars = CHUNK_CHARS }) {
  if (index.model !== embedder.model || index.dim !== embedder.dim) {
    throw new Error(`the index holds ${index.model} at ${index.dim} dimensions, the embedder is ${embedder.model} at ${embedder.dim}: vectors of different models cannot be compared`);
  }
  return index.search(await queryVector(queryText, { embedder, chunkChars }), { k, where, params, keys, filter });
}

const USAGE = `Usage: node vectors/match.mjs --db <file> --text-file <path> [--k 50] [--recipe <label>] [--where "<SQL on jobs>"]
Finds the jobs closest to a resume or profile text (Japanese, Chinese or English): the vectors of <file> (see build.mjs) are searched by cosine similarity,
the best chunk of each job counts, and the passage of that chunk is shown.
  --db <file>        the SQLite file that build.mjs filled
  --text-file <path> the text to match, or
  --text "<text>"    the text on the command line (exactly one of the two)
  --k N              how many jobs (default 50, at most ${MAX_K})
  --recipe <label>   which vector set to search: how the chunks were made (default ${DEFAULT_RECIPE}); build.mjs prints the recipe it used
  --include-ai-restricted   also serve the jobs of sites that bar AI crawlers (ai_restricted = 1); without it they are left out of every match, --where included
  --where "<SQL>"    a condition on the columns of jobs that a job must satisfy, applied before ranking, e.g. "ai_restricted = 0 AND source = 'hrmos'".
                     It is raw SQL for you at the terminal; a server must use the filter object of search.mjs instead
${EMBEDDER_USAGE}`;

const oneLine = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s).replace(/\s*\n\s*/g, ' / ');

export async function main(argv, overrides = {}) {
  const log = overrides.log ?? console.log, err = overrides.err ?? console.error;
  let values, text, k, recipe;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { db: { type: 'string' }, text: { type: 'string' }, 'text-file': { type: 'string' }, k: { type: 'string' }, recipe: { type: 'string' }, where: { type: 'string' }, 'include-ai-restricted': { type: 'boolean' }, help: { type: 'boolean' }, ...EMBEDDER_OPTIONS } }));
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required');
    if (!existsSync(values.db)) throw new Error(`${values.db} does not exist (the loader of the main database makes it, vectors/build.mjs fills it with vectors)`);
    if (values.text === undefined === (values['text-file'] === undefined)) throw new Error('give the text to match with exactly one of --text <text> or --text-file <path>');
    text = values.text ?? readFileSync(values['text-file'], 'utf8');
    k = positive('--k', values.k) ?? 50;
    recipe = values.recipe ?? DEFAULT_RECIPE;
    if (!parseRecipe(recipe)) throw new Error(`--recipe ${recipe} is not a recipe label such as ${DEFAULT_RECIPE}`);
  } catch (e) {
    err(e.message);
    err(USAGE);
    return 2;
  }
  try {
    const embedder = overrides.embedder ?? makeEmbedder(values);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(values.db, { readOnly: true, timeout: 30_000 });
    try {
      const t0 = performance.now();
      const index = loadVectorIndex(db, { model: embedder.model, dim: embedder.dim, recipe });
      if (!index.size.jobs) {
        const sets = vectorSets(db);
        throw new Error(`${values.db} has no vectors of ${embedder.model} at ${embedder.dim} dimensions with recipe ${recipe}; ${sets.length
          ? `this file has: ${sets.map((x) => `${x.model}, ${x.dim} dimensions, recipe ${x.recipe} (${x.vectors} vectors)`).join('; ')}`
          : `run node vectors/build.mjs --db ${values.db} first`}`);
      }
      const loaded = performance.now();
      if (k > MAX_K) log(`k is limited to ${MAX_K}`);
      const hits = await matchJobs(text, { index, embedder, k, where: values.where, filter: { aiRestricted: Boolean(values['include-ai-restricted']) } });
      log(`index: ${index.size.jobs} jobs, ${index.size.chunks} chunks (${embedder.model}, ${embedder.dim} dimensions, recipe ${recipe}), loaded in ${Math.round(loaded - t0)} ms; matched in ${Math.round(performance.now() - loaded)} ms`);
      const passage = db.prepare('SELECT text FROM jobs WHERE hojin_bango = ? AND final_url = ?');
      hits.forEach((h, n) => {
        log(`${n + 1}. ${h.score.toFixed(4)}  ${h.title ?? '(no title)'}`);
        log(`     ${h.hojin_bango}  ${h.final_url}  chars ${h.chunk.start}-${h.chunk.end} of the text (chunk ${h.chunk.index})`);
        log(`     ${oneLine((passage.get(h.hojin_bango, h.final_url)?.text ?? '').slice(h.chunk.start, h.chunk.end), 140)}`);
      });
      if (!hits.length) log('no job matches');
    } finally { db.close(); }
    return 0;
  } catch (e) {
    err(e.message);
    return 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
