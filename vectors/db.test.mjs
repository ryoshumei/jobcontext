// Run: node --test vectors/db.test.mjs
// The vector tables of the SQLite file of the postings: chunk_vectors (one float32 BLOB per model, dimension, recipe and hash) and job_chunks (job + recipe -> chunks).
import assert from 'node:assert/strict';
import { test } from 'node:test';

// node:sqlite is behind --experimental-sqlite on Node 22.12 (the VM): without it the whole file is skipped instead of failing to load.
let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* not available */ }
const skip = sqlite ? false : 'node:sqlite is not available on this Node (this project needs Node 24 or later)';
const { DatabaseSync } = sqlite ?? {};
const { createJobsTables } = await import('../mcp/jobs-table.mjs');
const { clearSetCompleted, createVectorTables, incompleteJobs, markSetCompleted, pruneOrphans, saveJobChunks, saveVectors, setCompleted, storedHashes, vectorSchema } = await import('./db.mjs');
const { DEFAULT_RECIPE } = await import('./recipe.mjs');
const t = (name, fn) => test(name, { skip }, fn);

const KEY = { model: 'm1', dim: 4, recipe: DEFAULT_RECIPE };
const vec = (x) => Float32Array.from([x, 0, 0, 0]);
const count = (db, sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;

t('both tables are keyed by the recipe, and the vectors also by model and dimension: sets coexist and writing one never touches another (found in a review)', () => {
  const db = new DatabaseSync(':memory:');
  createVectorTables(db);
  const A = KEY, B = { ...KEY, recipe: 'c1500-title-doc-v1' }, C = { ...KEY, model: 'm2' }, D = { ...KEY, dim: 8 };
  const job = { hojin_bango: '1', final_url: 'https://x.example/1' };
  saveVectors(db, A, [{ hash: 'h', vector: vec(1), tokens: 1 }]);
  saveVectors(db, B, [{ hash: 'h', vector: vec(2), tokens: 1 }]); // the same text under another recipe
  saveVectors(db, C, [{ hash: 'h', vector: vec(3), tokens: 1 }]); // ... another model
  saveVectors(db, D, [{ hash: 'h', vector: new Float32Array(8).fill(0.1), tokens: 1 }]); // ... another dimension
  assert.equal(count(db, 'chunk_vectors'), 4);
  for (const key of [A, B, C, D]) assert.deepEqual(storedHashes(db, key), new Set(['h']));
  assert.deepEqual(storedHashes(db, { ...A, recipe: 'c999-title-doc-v1' }), new Set());

  saveJobChunks(db, A.recipe, job, [{ index: 0, start: 0, end: 10, hash: 'h' }, { index: 1, start: 11, end: 20, hash: 'h2' }]);
  saveJobChunks(db, B.recipe, job, [{ index: 0, start: 0, end: 20, hash: 'h3' }]);
  saveJobChunks(db, A.recipe, job, [{ index: 0, start: 0, end: 5, hash: 'h4' }]); // the map of recipe A is rewritten ...
  const rows = (recipe) => db.prepare('SELECT chunk_idx, start_char, end_char, hash FROM job_chunks WHERE recipe = ? ORDER BY chunk_idx').all(recipe).map((r) => ({ ...r }));
  assert.deepEqual(rows(A.recipe), [{ chunk_idx: 0, start_char: 0, end_char: 5, hash: 'h4' }]);
  assert.deepEqual(rows(B.recipe), [{ chunk_idx: 0, start_char: 0, end_char: 20, hash: 'h3' }], '... and the map of recipe B is as it was');
});

t('tables of the first version, without a recipe, are migrated in place: rows get the default recipe, nothing is lost, and a read-only caller is told what to do', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE chunk_vectors (hash TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, vec BLOB NOT NULL, tokens INTEGER, PRIMARY KEY (hash, model, dim));
    CREATE TABLE job_chunks (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, chunk_idx INTEGER NOT NULL, start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, hash TEXT NOT NULL,
      PRIMARY KEY (hojin_bango, final_url, chunk_idx));`);
  const blob = new Uint8Array(Float32Array.from([0.5, -0.5, 0.25, 0.75]).buffer);
  db.prepare('INSERT INTO chunk_vectors VALUES (?, ?, ?, ?, ?)').run('h1', 'gemini-embedding-001', 4, blob, 1234);
  db.prepare('INSERT INTO chunk_vectors VALUES (?, ?, ?, ?, ?)').run('h2', 'fake-hash', 4, blob, null);
  db.prepare('INSERT INTO job_chunks VALUES (?, ?, ?, ?, ?, ?)').run('7', 'https://x.example/7', 0, 0, 99, 'h1');
  assert.equal(vectorSchema(db), 'old');
  assert.throws(() => storedHashes(db, KEY), /older version.*build\.mjs/);

  createVectorTables(db);
  assert.equal(vectorSchema(db), 'current');
  const v = db.prepare('SELECT hash, model, dim, recipe, vec, tokens FROM chunk_vectors ORDER BY hash').all();
  assert.deepEqual(v.map((r) => [r.hash, r.model, r.dim, r.recipe, r.tokens]), [['h1', 'gemini-embedding-001', 4, DEFAULT_RECIPE, 1234], ['h2', 'fake-hash', 4, DEFAULT_RECIPE, null]]);
  assert.deepEqual(Array.from(v[0].vec), Array.from(blob), 'the vector bytes are the same');
  assert.deepEqual(db.prepare('SELECT hojin_bango, final_url, recipe, chunk_idx, start_char, end_char, hash FROM job_chunks').all().map((r) => ({ ...r })), [{ hojin_bango: '7', final_url: 'https://x.example/7', recipe: DEFAULT_RECIPE, chunk_idx: 0, start_char: 0, end_char: 99, hash: 'h1' }]);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%v1'").all(), [], 'no copy of the old tables is left');
  createVectorTables(db); // idempotent
  assert.equal(count(db, 'chunk_vectors'), 2);
  assert.deepEqual(storedHashes(db, { model: 'fake-hash', dim: 4, recipe: DEFAULT_RECIPE }), new Set(['h2']));
});

t('pruneOrphans removes the map rows of jobs that are gone and the vectors no live map row points to, whatever their model; --dry-run only counts (found in a review)', () => {
  const db = new DatabaseSync(':memory:');
  createJobsTables(db);
  createVectorTables(db);
  for (const id of ['1', '2']) db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text) VALUES (?, ?, ?, ?, ?)').run(id, `https://x.example/${id}`, `https://x.example/${id}`, 't', 'x');
  const B = { ...KEY, recipe: 'c1500-title-doc-v1' };
  for (const key of [KEY, { ...KEY, model: 'm2' }, B]) saveVectors(db, key, ['h1', 'h2', 'h3', 'h4', 'h5'].map((hash) => ({ hash, vector: vec(1), tokens: 1 })));
  saveJobChunks(db, KEY.recipe, { hojin_bango: '1', final_url: 'https://x.example/1' }, [{ index: 0, start: 0, end: 5, hash: 'h1' }, { index: 1, start: 6, end: 9, hash: 'h2' }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '2', final_url: 'https://x.example/2' }, [{ index: 0, start: 0, end: 5, hash: 'h3' }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '9', final_url: 'https://gone.example/' }, [{ index: 0, start: 0, end: 5, hash: 'h4' }]); // its job is gone
  saveJobChunks(db, B.recipe, { hojin_bango: '1', final_url: 'https://x.example/1' }, [{ index: 0, start: 0, end: 9, hash: 'h1' }]);

  const dry = pruneOrphans(db, { dryRun: true });
  // map rows: the one of job 9. Vectors with no live map row: h4 (only job 9 pointed to it) and h5 (nobody did), once per model for recipe c3000 (m1, m2) = 4;
  // recipe c1500 keeps only h1: h2 h3 h4 h5 are orphans there = 4. Total 8.
  assert.deepEqual({ mapRows: dry.mapRows, jobs: dry.jobs, vectors: dry.vectors }, { mapRows: 1, jobs: 1, vectors: 8 });
  // and per set, which is what a guard needs to tell a normal prune from the wipe of a whole set (found in a second review)
  assert.deepEqual(dry.sets.map((x) => [x.label, x.total, x.orphans]), [
    ['map rows of recipe c1500-title-doc-v1', 1, 0], ['map rows of recipe c3000-title-doc-v1', 4, 1],
    ['vectors of m1, 4 dimensions, recipe c1500-title-doc-v1', 5, 4], ['vectors of m1, 4 dimensions, recipe c3000-title-doc-v1', 5, 2], ['vectors of m2, 4 dimensions, recipe c3000-title-doc-v1', 5, 2]]);
  assert.equal(count(db, 'job_chunks'), 5, 'a dry run deletes nothing');
  assert.equal(count(db, 'chunk_vectors'), 15);

  const real = pruneOrphans(db);
  assert.deepEqual({ mapRows: real.mapRows, jobs: real.jobs, vectors: real.vectors }, { mapRows: 1, jobs: 1, vectors: 8 });
  assert.equal(count(db, 'job_chunks'), 4);
  assert.deepEqual(db.prepare('SELECT recipe, model, hash FROM chunk_vectors ORDER BY recipe, model, hash').all().map((r) => `${r.recipe}/${r.model}/${r.hash}`),
    ['c1500-title-doc-v1/m1/h1', 'c3000-title-doc-v1/m1/h1', 'c3000-title-doc-v1/m1/h2', 'c3000-title-doc-v1/m1/h3', 'c3000-title-doc-v1/m2/h1', 'c3000-title-doc-v1/m2/h2', 'c3000-title-doc-v1/m2/h3']);
  const none = pruneOrphans(db);
  assert.deepEqual({ mapRows: none.mapRows, jobs: none.jobs, vectors: none.vectors }, { mapRows: 0, jobs: 0, vectors: 0 }, 'nothing left to prune');
});

t('incompleteJobs counts the jobs of the scope whose map has a chunk without a vector of this model, dimension and recipe (found in a second review)', () => {
  const db = new DatabaseSync(':memory:');
  createJobsTables(db);
  createVectorTables(db);
  saveVectors(db, KEY, [{ hash: 'h1', vector: vec(1), tokens: 1 }, { hash: 'h2', vector: vec(1), tokens: 1 }]);
  const put = (id, hashes, { recipe = KEY.recipe, restricted = 0 } = {}) => {
    db.prepare('INSERT OR IGNORE INTO jobs (hojin_bango, url, final_url, title, text, ai_restricted) VALUES (?, ?, ?, ?, ?, ?)').run(id, `https://x.example/${id}`, `https://x.example/${id}`, 't', 'x', restricted);
    saveJobChunks(db, recipe, { hojin_bango: id, final_url: `https://x.example/${id}` }, hashes.map((hash, index) => ({ index, start: 0, end: 1, hash })));
  };
  put('1', ['h1', 'h2']); // complete
  put('2', ['h1', 'missing']); // one chunk without a vector
  put('3', ['missing', 'missing2']);
  put('4', ['h1'], { recipe: 'c1500-title-doc-v1' }); // another recipe: not counted for KEY, and without a vector in that recipe it is incomplete there
  put('5', ['missing'], { restricted: 1 }); // a job a build skips on purpose
  saveJobChunks(db, KEY.recipe, { hojin_bango: '9', final_url: 'https://gone.example/' }, [{ index: 0, start: 0, end: 1, hash: 'missing' }]); // not a job any more

  assert.equal(incompleteJobs(db, KEY), 3, 'jobs 2, 3 and 5; a map without a job is not a job');
  assert.equal(incompleteJobs(db, KEY, { includeAiRestricted: false }), 2, 'the run left restricted rows out: they are not its business');
  const rowid = (id) => db.prepare('SELECT rowid AS r FROM jobs WHERE hojin_bango = ?').get(id).r;
  assert.equal(incompleteJobs(db, KEY, { includeAiRestricted: false, upToRowid: rowid('2') }), 1, 'a run that stopped after job 2 (--limit) does not answer for job 3');
  assert.equal(incompleteJobs(db, KEY, { includeAiRestricted: false, upToRowid: rowid('1') }), 0);
  assert.equal(incompleteJobs(db, { ...KEY, model: 'm2' }), 4, 'for another model nothing is embedded yet: jobs 1, 2, 3 and 5 (job 4 belongs to another recipe, job 9 is gone)');
  assert.equal(incompleteJobs(db, { ...KEY, recipe: 'c1500-title-doc-v1' }), 1);

  // only: the rowids of the jobs an operator's --where condition selected; a job outside it is not this run's business either
  const among = (...ids) => new Set(ids.map(rowid));
  assert.equal(incompleteJobs(db, KEY, { only: among('1', '2') }), 1, 'job 2; jobs 3 and 5 are outside the condition');
  assert.equal(incompleteJobs(db, KEY, { only: among('2', '3', '5') }), 3);
  assert.equal(incompleteJobs(db, KEY, { only: among('2', '3', '5'), includeAiRestricted: false }), 2, 'the restriction applies as well');
  assert.equal(incompleteJobs(db, KEY, { only: among('2', '3'), upToRowid: rowid('2') }), 1, 'and so does the cut of --limit');
  assert.equal(incompleteJobs(db, KEY, { only: new Set() }), 0, 'a condition that selects nothing');
  assert.equal(incompleteJobs(db, KEY, { only: null }), 3, 'no condition');

  // except: the rowids of jobs the run leaves out for another reason (the postings of job_exclusions): never this run's business, whatever else holds
  assert.equal(incompleteJobs(db, KEY, { except: among('2') }), 2, 'jobs 3 and 5');
  assert.equal(incompleteJobs(db, KEY, { except: among('2', '3', '5') }), 0);
  assert.equal(incompleteJobs(db, KEY, { except: new Set() }), 3, 'nothing left out');
  assert.equal(incompleteJobs(db, KEY, { except: among('3'), only: among('2', '3', '5'), includeAiRestricted: false }), 1, 'together with the other restrictions: job 2');
  assert.equal(incompleteJobs(db, KEY, { except: among('2'), upToRowid: rowid('3') }), 1, 'and the cut of --limit: job 3');
});

t('whether a build of a set (model, dimension, recipe) has completed is recorded per set, and forgotten when the set is pruned away (found in a second review)', () => {
  const db = new DatabaseSync(':memory:');
  createJobsTables(db);
  assert.equal(setCompleted(db, KEY), false, 'no table yet: not completed');
  createVectorTables(db);
  assert.equal(setCompleted(db, KEY), false);
  markSetCompleted(db, KEY);
  assert.equal(setCompleted(db, KEY), true);
  assert.equal(setCompleted(db, { ...KEY, model: 'm2' }), false, 'per model ...');
  assert.equal(setCompleted(db, { ...KEY, dim: 8 }), false, '... dimension ...');
  assert.equal(setCompleted(db, { ...KEY, recipe: 'c1500-title-doc-v1' }), false, '... and recipe');
  markSetCompleted(db, KEY); // again: no error
  clearSetCompleted(db, KEY);
  assert.equal(setCompleted(db, KEY), false);

  saveVectors(db, KEY, [{ hash: 'h1', vector: vec(1), tokens: 1 }]);
  saveVectors(db, { ...KEY, model: 'm2' }, [{ hash: 'h1', vector: vec(1), tokens: 1 }]);
  markSetCompleted(db, KEY); markSetCompleted(db, { ...KEY, model: 'm2' });
  pruneOrphans(db); // no map references either: both sets lose all their vectors
  assert.equal(setCompleted(db, KEY), false, 'a set that has no vectors left is not a completed set');
  assert.equal(setCompleted(db, { ...KEY, model: 'm2' }), false);
});
