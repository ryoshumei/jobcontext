// The label of an embedding recipe. A stored vector stands for (chunk text, title, model, dimension) and ALSO for how the chunk was made and sent; two vector sets
// that differ in any of that must not be mixed, and must be able to sit in one file side by side (an A/B of a chunk size, of the title, of a model). The label is part
// of the key of both vector tables (chunk_vectors and job_chunks) and of the arguments of loadVectorIndex / matchJobs.
//
//   c3000-title-doc-v1   chunk size 3000 characters | the JD title sent with each chunk | task type RETRIEVAL_DOCUMENT | version 1
//
// RECIPE_VERSION: raise it whenever chunk.mjs cuts or hashes differently (the golden test in recipe.test.mjs fails when it does) or the way a chunk is sent changes.
import { CHUNK_CHARS, MIN_CHUNK_CHARS } from './chunk.mjs';

export const RECIPE_VERSION = 1;
const TASKS = { RETRIEVAL_DOCUMENT: 'doc' }; // the only task type documents are embedded with; queries are embedded as RETRIEVAL_QUERY and never stored

export function recipeLabel({ chunkChars = CHUNK_CHARS, title = true, task = 'RETRIEVAL_DOCUMENT', version = RECIPE_VERSION } = {}) {
  if (!TASKS[task]) throw new Error(`unsupported task type ${task} (documents are embedded as RETRIEVAL_DOCUMENT)`);
  if (!(chunkChars >= MIN_CHUNK_CHARS)) throw new RangeError(`the chunk size must be at least ${MIN_CHUNK_CHARS} characters, not ${chunkChars}`);
  return `c${chunkChars}-${title ? 'title' : 'notitle'}-${TASKS[task]}-v${version}`;
}

export const DEFAULT_RECIPE = recipeLabel();

// A label -> {chunkChars, title, task, version}, or null when it is not a label.
export function parseRecipe(label) {
  const m = /^c(\d+)-(title|notitle)-(doc)-v(\d+)$/.exec(String(label ?? ''));
  return m ? { chunkChars: Number(m[1]), title: m[2] === 'title', task: 'RETRIEVAL_DOCUMENT', version: Number(m[4]) } : null;
}
