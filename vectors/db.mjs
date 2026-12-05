// The vector tables of the SQLite file of the postings (nothing here imports node:sqlite: the callers hand in the database handle, as the loader of the postings does, a step of the
// operator's pipeline that is not in this repository):
//   chunk_vectors  one row per (model, dim, recipe, hash): vec is the unit-length float32 vector, little-endian, dim * 4 bytes; tokens is what the API counted
//                  (title included) for the text. hash = vectors/chunk.mjs chunkHash(title, chunk text), so identical chunks share a row
//   job_chunks     one row per chunk of a job under a recipe, keyed like jobs plus the recipe: (hojin_bango, final_url, recipe, chunk_idx); start_char / end_char
//                  are UTF-16 indices into jobs.text, so jobs.text.slice(start_char, end_char) (JavaScript, not SQLite's substr, which counts code points) is the
//                  passage. The map does not depend on the model, so two models of one recipe share its rows
//   vector_sets    one row per (model, dim, recipe) whose build has COMPLETED (a full run, not --limit, that reached the end without being stopped): the build asks for --yes
//                  before it re-embeds a lot of a completed set, never before it resumes an interrupted one
// The recipe (vectors/recipe.mjs, e.g. c3000-title-doc-v1) is how the chunks were made and sent: chunk size, title, task type, version. It is in both keys,
// so vector sets of different models, dimensions or recipes coexist in one file and rebuilding one never touches another.
// The tables are created beside the Layer 3 tables and nothing in the loaders of the main database touches them, so loading Layer 3 again keeps them.
import { DEFAULT_RECIPE } from './recipe.mjs';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS chunk_vectors (
    model TEXT NOT NULL, dim INTEGER NOT NULL, recipe TEXT NOT NULL, hash TEXT NOT NULL, vec BLOB NOT NULL, tokens INTEGER,
    PRIMARY KEY (model, dim, recipe, hash));
  CREATE TABLE IF NOT EXISTS job_chunks (
    hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, recipe TEXT NOT NULL, chunk_idx INTEGER NOT NULL, start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, hash TEXT NOT NULL,
    PRIMARY KEY (hojin_bango, final_url, recipe, chunk_idx));
  CREATE INDEX IF NOT EXISTS job_chunks_recipe_hash ON job_chunks (recipe, hash);
  CREATE TABLE IF NOT EXISTS vector_sets (
    model TEXT NOT NULL, dim INTEGER NOT NULL, recipe TEXT NOT NULL, completed_at TEXT NOT NULL,
    PRIMARY KEY (model, dim, recipe));`;

const exists = (db, table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
const hasRecipeColumn = (db, table) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, 'recipe') !== undefined;

// 'none' (no vector table yet), 'old' (the first version: no recipe column) or 'current'.
export function vectorSchema(db) {
  const present = ['chunk_vectors', 'job_chunks'].filter((t) => exists(db, t));
  if (!present.length) return 'none';
  return present.every((t) => hasRecipeColumn(db, t)) ? 'current' : 'old';
}

export const hasVectorTables = (db) => exists(db, 'chunk_vectors') && exists(db, 'job_chunks');

// Runs fn in a transaction unless the caller already opened one.
export function inTransaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// The first version had no recipe: every row of it was made at the default one (3,000 characters, with the title, as a document, version 1).
function migrate(db) {
  if (!hasVectorTables(db)) throw new Error('the vector tables are in an unexpected state (only one of chunk_vectors, job_chunks exists, without a recipe column)');
  inTransaction(db, () => {
    if (vectorSchema(db) !== 'old') return; // another process migrated them while this one waited for the write lock
    db.exec('ALTER TABLE chunk_vectors RENAME TO chunk_vectors_v1; ALTER TABLE job_chunks RENAME TO job_chunks_v1;');
    db.exec(SCHEMA);
    db.prepare('INSERT INTO chunk_vectors (model, dim, recipe, hash, vec, tokens) SELECT model, dim, ?, hash, vec, tokens FROM chunk_vectors_v1').run(DEFAULT_RECIPE);
    db.prepare('INSERT INTO job_chunks (hojin_bango, final_url, recipe, chunk_idx, start_char, end_char, hash) SELECT hojin_bango, final_url, ?, chunk_idx, start_char, end_char, hash FROM job_chunks_v1').run(DEFAULT_RECIPE);
    db.exec('DROP TABLE chunk_vectors_v1; DROP TABLE job_chunks_v1;');
  });
}

export function createVectorTables(db) {
  if (vectorSchema(db) === 'old') migrate(db);
  db.exec(SCHEMA);
}

// For the readers (dry run, search): tables of the first version cannot be read as they are, and a read-only handle cannot migrate them.
export function requireCurrentSchema(db) {
  if (vectorSchema(db) === 'old') throw new Error('the vector tables are from an older version (no recipe column): run node vectors/build.mjs --db <file> once, without --dry-run, to migrate them');
}

// The hashes that already have a vector for this model, dimension and recipe (empty when the tables do not exist yet).
export function storedHashes(db, { model, dim, recipe }) {
  requireCurrentSchema(db);
  if (!hasVectorTables(db)) return new Set();
  return new Set(db.prepare('SELECT hash FROM chunk_vectors WHERE model = ? AND dim = ? AND recipe = ?').all(model, dim, recipe).map((r) => r.hash));
}

// Which vector sets a file holds: [{model, dim, recipe, vectors}] (empty when there are no vector tables).
export function vectorSets(db) {
  requireCurrentSchema(db);
  if (!hasVectorTables(db)) return [];
  return db.prepare('SELECT model, dim, recipe, COUNT(*) AS vectors FROM chunk_vectors GROUP BY model, dim, recipe ORDER BY model, dim, recipe').all().map((r) => ({ ...r }));
}

// rows: [{hash, vector: Float32Array(dim), tokens}] -> stored (replacing a row with the same model, dimension, recipe and hash).
export function saveVectors(db, { model, dim, recipe }, rows) {
  const put = db.prepare('INSERT OR REPLACE INTO chunk_vectors (model, dim, recipe, hash, vec, tokens) VALUES (?, ?, ?, ?, ?, ?)');
  inTransaction(db, () => {
    for (const r of rows) {
      if (r.vector.length !== dim) throw new Error(`vector of ${r.hash} has ${r.vector.length} dimensions, expected ${dim}`);
      put.run(model, dim, recipe, r.hash, new Uint8Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength), r.tokens ?? null);
    }
  });
}

// The chunks of one job under one recipe: [{index, start, end, hash}] replace whatever the job had under that recipe (other recipes are not touched).
export function saveJobChunks(db, recipe, { hojin_bango, final_url }, chunks) {
  const del = db.prepare('DELETE FROM job_chunks WHERE hojin_bango = ? AND final_url = ? AND recipe = ?');
  const put = db.prepare('INSERT INTO job_chunks (hojin_bango, final_url, recipe, chunk_idx, start_char, end_char, hash) VALUES (?, ?, ?, ?, ?, ?, ?)');
  inTransaction(db, () => {
    del.run(hojin_bango, final_url, recipe);
    for (const c of chunks) put.run(hojin_bango, final_url, recipe, c.index, c.start, c.end, c.hash);
  });
}

// Whether a build of this set has completed (false while the table does not exist, as in a file a read-only caller opened before the first build).
export function setCompleted(db, { model, dim, recipe }) {
  return exists(db, 'vector_sets') && db.prepare('SELECT 1 FROM vector_sets WHERE model = ? AND dim = ? AND recipe = ?').get(model, dim, recipe) !== undefined;
}
export function markSetCompleted(db, { model, dim, recipe }) {
  db.prepare('INSERT OR REPLACE INTO vector_sets (model, dim, recipe, completed_at) VALUES (?, ?, ?, ?)').run(model, dim, recipe, new Date().toISOString());
}
export function clearSetCompleted(db, { model, dim, recipe }) {
  db.prepare('DELETE FROM vector_sets WHERE model = ? AND dim = ? AND recipe = ?').run(model, dim, recipe);
}

// How many jobs have a chunk in their map (under this recipe) that has no vector of this model and dimension. Only jobs that exist (a map without a job is not one).
// scope: upToRowid limits it to the jobs up to that rowid of jobs (what a run with --limit looked at); includeAiRestricted: false leaves out the rows a build skips on
// purpose (default true: all of them); only: a Set of rowids of jobs (the postings an operator's --where condition selected) leaves out every other job the same way; except: a Set of
// rowids of jobs that are out of the run's business for another reason (the postings of job_exclusions, which a build never embeds).
export function incompleteJobs(db, { model, dim, recipe }, { upToRowid, includeAiRestricted = true, only = null, except = null } = {}) {
  const from = `FROM job_chunks c JOIN jobs j ON j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url
    WHERE c.recipe = ? AND (? IS NULL OR j.rowid <= ?) AND (? = 1 OR j.ai_restricted IS NOT 1)
    AND NOT EXISTS (SELECT 1 FROM chunk_vectors v WHERE v.model = ? AND v.dim = ? AND v.recipe = c.recipe AND v.hash = c.hash)`;
  const args = [recipe, upToRowid ?? null, upToRowid ?? null, includeAiRestricted ? 1 : 0, model, dim];
  if (!only && !except?.size) return db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT c.hojin_bango, c.final_url ${from})`).get(...args).n;
  return db.prepare(`SELECT DISTINCT j.rowid AS id ${from}`).all(...args).filter((r) => (!only || only.has(r.id)) && !except?.has(r.id)).length; // a set of 100,000 rowids is no parameter list: it is checked here
}

// Removes the map rows of jobs that are no longer in jobs (the loader of the postings never deletes a posting, but a database can be rebuilt or edited), and then every vector
// that no remaining map row of its recipe points to (a chunk of a text that was replaced, a chunk of a job that is gone). dryRun counts and deletes nothing.
// No VACUUM: it would renumber the rowids of jobs, which jobs_fts and the search filter rely on.
// -> {mapRows, jobs, vectors, sets}; sets: [{label, total, orphans}], the map rows of each recipe and the vectors of each (model, dim, recipe), so that a caller can tell
// a normal prune (a few replaced texts) from the wipe of a whole set (jobs was emptied before a reload).
export function pruneOrphans(db, { dryRun = false } = {}) {
  const gone = 'NOT EXISTS (SELECT 1 FROM jobs j WHERE j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url)';
  const live = 'NOT EXISTS (SELECT 1 FROM job_chunks c JOIN jobs j ON j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url WHERE c.recipe = v.recipe AND c.hash = v.hash)';
  const one = (sql) => db.prepare(sql).get().n;
  const maps = db.prepare(`SELECT c.recipe, COUNT(*) AS total, SUM(${gone}) AS orphans FROM job_chunks c GROUP BY c.recipe ORDER BY c.recipe`).all();
  const vectors = db.prepare(`SELECT v.model, v.dim, v.recipe, COUNT(*) AS total, SUM(${live}) AS orphans FROM chunk_vectors v GROUP BY v.model, v.dim, v.recipe ORDER BY v.model, v.dim, v.recipe`).all();
  const counts = {
    mapRows: one(`SELECT COUNT(*) AS n FROM job_chunks c WHERE ${gone}`),
    jobs: one(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT c.hojin_bango, c.final_url FROM job_chunks c WHERE ${gone})`),
    vectors: vectors.reduce((n, r) => n + r.orphans, 0),
    sets: [
      ...maps.map((r) => ({ label: `map rows of recipe ${r.recipe}`, total: r.total, orphans: r.orphans })),
      ...vectors.map((r) => ({ label: `vectors of ${r.model}, ${r.dim} dimensions, recipe ${r.recipe}`, total: r.total, orphans: r.orphans })),
    ],
  };
  if (dryRun) return counts;
  inTransaction(db, () => {
    db.exec(`DELETE FROM job_chunks WHERE rowid IN (SELECT c.rowid FROM job_chunks c WHERE ${gone})`);
    db.exec('DELETE FROM chunk_vectors WHERE NOT EXISTS (SELECT 1 FROM job_chunks c WHERE c.recipe = chunk_vectors.recipe AND c.hash = chunk_vectors.hash)');
    if (exists(db, 'vector_sets')) db.exec('DELETE FROM vector_sets WHERE NOT EXISTS (SELECT 1 FROM chunk_vectors v WHERE v.model = vector_sets.model AND v.dim = vector_sets.dim AND v.recipe = vector_sets.recipe)');
  });
  return counts;
}
