// Run: node --test vectors/search.test.mjs
// Brute-force cosine search over the vectors held in memory: best chunk per job, hard filters before ranking.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { skip, fresh, addJob, KEY } = await import('./testdb.mjs');
const { MAX_K, loadVectorIndex, openVectorIndex } = await import('./search.mjs');
const { DEFAULT_RECIPE } = await import('./recipe.mjs');
const { saveJobChunks, saveVectors } = await import('./db.mjs');
const { near } = await import('./testkit.mjs');
const t = (name, fn) => test(name, { skip }, fn);

t('search ranks jobs by the cosine similarity of their best chunk and gives title, score and the range of that chunk', () => {
  const db = fresh();
  addJob(db, '1', '営業', [{ v: [1, 0, 0, 0], start: 0, end: 50 }]);
  addJob(db, '2', '経理', [{ v: [0.6, 0.8, 0, 0], start: 0, end: 70 }]);
  addJob(db, '3', '開発', [{ v: [0, 0, 1, 0], start: 0, end: 30 }]);
  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(index.size, { jobs: 3, chunks: 3, vectors: 3, incompleteJobs: 0 });

  const hits = index.search([3, 4, 0, 0], { k: 2 }); // not unit length: cosine is what counts
  assert.deepEqual(hits.map((h) => h.title), ['経理', '営業']);
  assert.ok(near(hits.map((h) => h.score), [1, 0.6], 1e-6));
  assert.deepEqual(hits[0].chunk, { index: 0, start: 0, end: 70, hash: '2/0' }, 'the hash of the chunk is returned with the range (found in a review)');
  assert.deepEqual([hits[0].hojin_bango, hits[0].final_url], ['2', 'https://x.example/2']);
});

t('a job is scored by its best chunk and listed once; jobs that share a chunk text share its vector', () => {
  const db = fresh();
  addJob(db, '1', '営業 A', [{ v: [1, 0, 0, 0], start: 0, end: 100 }, { v: [0, 1, 0, 0], start: 101, end: 180 }]);
  addJob(db, '2', '営業 B', [{ v: [0.5, 0.5, 0.5, 0.5] }]);
  addJob(db, '3', '営業 C (same text as 2)', [{ v: [0.5, 0.5, 0.5, 0.5], hash: '2/0' }]); // the chunk of job 2: a hash that is already stored
  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(index.size, { jobs: 3, chunks: 4, vectors: 3, incompleteJobs: 0 }, '4 chunks, 3 distinct vectors');

  const hits = index.search([0, 1, 0, 0], { k: 10 });
  assert.deepEqual(hits.map((h) => h.title), ['営業 A', '営業 B', '営業 C (same text as 2)']);
  assert.deepEqual(hits[0].chunk, { index: 1, start: 101, end: 180, hash: '1/1' }, 'the second chunk of job 1 is the passage');
  assert.ok(near(hits.map((h) => h.score), [1, 0.5, 0.5]));
});

t('the index holds the vectors of its model and dimension only, and leaves out the mappings of jobs that are gone', () => {
  const db = fresh();
  addJob(db, '1', 'current', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'only embedded by another model', [{ v: [1, 0, 0, 0] }], { key: { ...KEY, model: 'm2' } });
  saveJobChunks(db, KEY.recipe, { hojin_bango: '9', final_url: 'https://gone.example/' }, [{ index: 0, start: 0, end: 10, hash: '1/0' }]); // no such job
  saveVectors(db, { ...KEY, dim: 8 }, [{ hash: '1/0', vector: new Float32Array(8).fill(0.35), tokens: 1 }]); // same hash, another dimension

  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(index.size, { jobs: 1, chunks: 1, vectors: 1, incompleteJobs: 1 }, 'job 2 has no vector of this model yet, job 9 is not a job');
  assert.deepEqual(index.search([1, 0, 0, 0], { k: 10 }).map((h) => h.title), ['current']);
  assert.deepEqual(loadVectorIndex(db, { ...KEY, model: 'm2' }).size, { jobs: 1, chunks: 1, vectors: 1, incompleteJobs: 1 }, 'the other model has its own index');
  assert.equal(loadVectorIndex(db, { model: 'nobody', dim: 4 }).search([1, 0, 0, 0]).length, 0, 'an empty index finds nothing');
});

t('a job is in the index only if EVERY chunk of its map has a vector; the stats count the jobs that were left out: found in a second review', () => {
  const db = fresh();
  addJob(db, '1', 'whole', [{ v: [1, 0, 0, 0] }, { v: [0, 1, 0, 0] }]);
  addJob(db, '2', 'last chunk never embedded', [{ v: [1, 0, 0, 0] }, { v: [0, 1, 0, 0] }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '2', final_url: 'https://x.example/2' }, [
    { index: 0, start: 0, end: 10, hash: '2/0' }, { index: 1, start: 11, end: 20, hash: '2/1' }, { index: 2, start: 21, end: 30, hash: 'refused-or-killed' }]);
  addJob(db, '3', 'nothing embedded', [{ v: [1, 0, 0, 0] }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '3', final_url: 'https://x.example/3' }, [{ index: 0, start: 0, end: 10, hash: 'no-vector-at-all' }]);

  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(index.size, { jobs: 1, chunks: 2, vectors: 2, incompleteJobs: 2 }, 'vectors: only those of the jobs that are in the index are held');
  // the reviewer's case: the query is the text of the embedded first chunk of the partly embedded job, and it used to be hit number 1 through that chunk
  const hits = index.search([1, 0, 0, 0], { k: 5 });
  assert.deepEqual(hits.map((h) => h.title), ['whole']);
  assert.equal(hits.some((h) => h.hojin_bango === '2'), false);

  saveVectors(db, KEY, [{ hash: 'refused-or-killed', vector: Float32Array.from([0.5, 0.5, 0, 0]), tokens: 5 }]); // the missing chunk arrives
  const later = loadVectorIndex(db, KEY);
  assert.deepEqual(later.size, { jobs: 2, chunks: 5, vectors: 5, incompleteJobs: 1 });
  assert.deepEqual(later.search([1, 0, 0, 0], { k: 5 }).map((h) => h.title).sort(), ['last chunk never embedded', 'whole']);
});

t('holds(rowid) says whether the job with that rowid of jobs is in the index: a whole job is, one with a chunk missing, one with no map at all, a rowid that is no job and one beyond the table are not', () => {
  const db = fresh();
  addJob(db, '1', 'whole', [{ v: [1, 0, 0, 0] }, { v: [0, 1, 0, 0] }]);
  addJob(db, '2', 'last chunk never embedded', [{ v: [1, 0, 0, 0] }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '2', final_url: 'https://x.example/2' }, [{ index: 0, start: 0, end: 10, hash: '2/0' }, { index: 1, start: 11, end: 20, hash: 'refused-or-killed' }]);
  db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (?, ?, ?, ?, ?, ?, 0, ?)').run('3', 'https://x.example/3', 'https://x.example/3', 'no map', 'text', 'hrmos', 'jd');
  addJob(db, '4', 'whole too', [{ v: [0, 0, 1, 0] }]);
  const rowid = (id) => db.prepare('SELECT rowid AS r FROM jobs WHERE hojin_bango = ?').get(id).r;
  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(['1', '2', '3', '4'].map((id) => index.holds(rowid(id))), [true, false, false, true]);
  assert.deepEqual([0, -1, 99, 4_000_000_000].map((id) => index.holds(id)), [false, false, false, false]);
  // the same when the rowids are too sparse for the table the index keeps (a Map instead)
  db.prepare("INSERT INTO jobs (rowid, hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (9000000, '5', 'https://x.example/5', 'https://x.example/5', 'far', 'text', 'hrmos', 0, 'jd')").run();
  saveVectors(db, KEY, [{ hash: '5/0', vector: Float32Array.from([0, 0, 0, 1]), tokens: 5 }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '5', final_url: 'https://x.example/5' }, [{ index: 0, start: 0, end: 10, hash: '5/0' }]);
  const sparse = loadVectorIndex(db, KEY);
  assert.deepEqual([rowid('1'), 9_000_000, 8_999_999, 9_000_001].map((id) => sparse.holds(id)), [true, true, false, false]);
});

t('hard filters run before ranking: a set of job keys, a SQL WHERE on jobs (with parameters), or both', () => {
  const db = fresh();
  const best = addJob(db, '1', 'best match, restricted', [{ v: [1, 0, 0, 0] }], { source: 'engage', ai_restricted: 1 });
  const second = addJob(db, '2', 'second', [{ v: [0.8, 0.6, 0, 0] }], { source: 'hrmos' });
  const third = addJob(db, '3', 'third', [{ v: [0, 1, 0, 0] }], { source: 'jposting' });
  const index = loadVectorIndex(db, KEY);
  const all = { aiRestricted: true }; // the best match is restricted: it has to be asked for
  const titles = (opts) => index.search([1, 0, 0, 0], { k: 1, ...opts }).map((h) => h.title);

  assert.deepEqual(titles({ filter: all }), ['best match, restricted']);
  assert.deepEqual(titles({}), ['second'], 'k = 1 still returns the best of the allowed jobs, not an empty list');
  assert.deepEqual(titles({ where: 'ai_restricted = 0' }), ['second']);
  assert.deepEqual(titles({ where: 'source = ? OR source = ?', params: ['jposting', 'engage'], filter: all }), ['best match, restricted']);
  assert.deepEqual(titles({ where: 'source = ? OR source = ?', params: ['jposting', 'engage'] }), ['third']);
  assert.deepEqual(titles({ where: 'source = ?', params: ['jposting'] }), ['third']);
  assert.deepEqual(titles({ keys: [third, second] }), ['second']);
  assert.deepEqual(titles({ keys: [best, third], where: 'ai_restricted = 0' }), ['third'], 'both: only what satisfies both');
  assert.deepEqual(titles({ keys: [best] }), [], 'a restricted key is not served unless it is asked for');
  assert.deepEqual(titles({ keys: [best], filter: all }), ['best match, restricted']);
  assert.deepEqual(titles({ keys: [] }), [], 'an empty set of keys allows nothing');
  assert.deepEqual(titles({ keys: [{ hojin_bango: '404', final_url: 'https://nowhere.example/' }] }), [], 'a key that is not in the index allows nothing');
  assert.deepEqual(index.search([1, 0, 0, 0], { k: 10, where: 'ai_restricted = 0' }).map((h) => h.title), ['second', 'third']);
});

t('restricted jobs are left out of EVERY search unless filter.aiRestricted is true: with no filter, with only keys, with only where; and the flag is read from own properties only (found in a second review)', () => {
  const db = fresh();
  const restricted = addJob(db, '1', 'restricted, best match', [{ v: [1, 0, 0, 0] }], { ai_restricted: 1 });
  const allowed = addJob(db, '2', 'allowed', [{ v: [0.8, 0.6, 0, 0] }]);
  const index = loadVectorIndex(db, KEY);
  const titles = (opts) => index.search([1, 0, 0, 0], { k: 10, ...opts }).map((h) => h.title);

  assert.deepEqual(titles({}), ['allowed'], 'no options at all');
  assert.deepEqual(titles({ keys: [restricted, allowed] }), ['allowed'], 'keys only');
  assert.deepEqual(titles({ where: "source = 'hrmos'" }), ['allowed'], 'where only');
  assert.deepEqual(titles({ where: 'ai_restricted = 1' }), [], 'even a where that asks for them: they have to be asked for with the flag');
  assert.deepEqual(titles({ filter: { companyIds: ['1', '2'] } }), ['allowed'], 'a filter that does not mention the flag');
  assert.deepEqual(titles({ filter: { aiRestricted: true } }), ['restricted, best match', 'allowed']);
  assert.deepEqual(titles({ filter: { aiRestricted: true }, where: 'ai_restricted = 1' }), ['restricted, best match']);
  assert.deepEqual(titles({ filter: { aiRestricted: true }, keys: [restricted] }), ['restricted, best match']);

  // the flag is the one field of the filter that decides what may leave the file: it is read from the filter's OWN properties
  const polluted = Object.assign({}, JSON.parse('{"__proto__":{"aiRestricted":true}}')); // the reviewer's way: the prototype of the copy now carries the flag
  assert.equal(polluted.aiRestricted, true, 'visible through the prototype ...');
  assert.deepEqual(titles({ filter: polluted }), ['allowed'], '... and ignored');
  assert.deepEqual(titles({ filter: Object.create({ aiRestricted: true, companyIds: ['nobody'] }) }), ['allowed'], 'no field is taken from a prototype');
  assert.deepEqual(titles({ filter: Object.create(null) }), ['allowed'], 'a filter without a prototype works');
});

t('k bounds the answer: fewer jobs than k gives all of them, k below 1 gives none, and a query of the wrong size is an error', () => {
  const db = fresh();
  addJob(db, '1', 'one', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'two', [{ v: [0, 1, 0, 0] }]);
  const index = loadVectorIndex(db, KEY);
  assert.equal(index.search([1, 0, 0, 0], { k: 100 }).length, 2);
  assert.deepEqual(index.search([1, 0, 0, 0], { k: 0 }), []);
  assert.deepEqual(index.search([1, 0, 0, 0], { k: 1 }).map((h) => h.title), ['one']);
  assert.throws(() => index.search([1, 0, 0], { k: 1 }), /3 dimensions, the index 4/);
});


t('vector sets of different recipes are separate indexes, and building one never shrinks another (found in a review: A fell from 1,531 jobs to 168)', () => {
  const db = fresh();
  const B = { ...KEY, recipe: 'c1500-title-doc-v1' };
  for (let i = 1; i <= 5; i++) addJob(db, `${i}`, `job ${i}`, [{ v: [1, i, 0, 0] }]); // recipe A, the default
  addJob(db, '1', 'job 1', [{ v: [1, 1, 0, 0], hash: 'b1' }, { v: [0, 1, 0, 0], hash: 'b2' }], { key: B }); // job 1 again, cut differently, under recipe B
  assert.deepEqual(loadVectorIndex(db, KEY).size, { jobs: 5, chunks: 5, vectors: 5, incompleteJobs: 0 }, 'recipe A is whole');
  assert.deepEqual(loadVectorIndex(db, B).size, { jobs: 1, chunks: 2, vectors: 2, incompleteJobs: 0 });
  const byDefault = loadVectorIndex(db, { model: KEY.model, dim: KEY.dim });
  assert.deepEqual([byDefault.recipe, byDefault.size.jobs], [DEFAULT_RECIPE, 5], 'the default recipe when none is named');
  assert.deepEqual(loadVectorIndex(db, { ...KEY, recipe: 'c999-title-doc-v1' }).size, { jobs: 0, chunks: 0, vectors: 0, incompleteJobs: 0 });
  assert.deepEqual(loadVectorIndex(db, { ...KEY, recipe: 'c999-title-doc-v1' }).search([1, 0, 0, 0]), []);
});

t('the filter object is the safe way to restrict a search: fixed fragments, bound values, restricted rows out unless they are asked for', () => {
  const db = fresh();
  addJob(db, '10', 'a', [{ v: [1, 0, 0, 0] }], { source: 'hrmos', page_type: 'jd' });
  addJob(db, '10', 'a2', [{ v: [0.9, 0.1, 0, 0] }], { source: 'engage', ai_restricted: 1, url: 'https://x.example/10b' }); // the same company, a restricted site
  addJob(db, '20', 'b', [{ v: [0.8, 0.2, 0, 0] }], { source: 'jposting', page_type: 'jd_list' });
  addJob(db, '30', 'c', [{ v: [0.7, 0.3, 0, 0] }], { source: 'hrmos' });
  const index = loadVectorIndex(db, KEY);
  const titles = (filter, k = 10) => index.search([1, 0, 0, 0], { k, filter }).map((h) => h.title);

  assert.deepEqual(titles({}), ['a', 'b', 'c'], 'restricted rows are out by default');
  assert.deepEqual(titles({ aiRestricted: false }), ['a', 'b', 'c']);
  assert.deepEqual(titles({ aiRestricted: true }), ['a', 'a2', 'b', 'c'], 'and in when they are asked for');
  assert.deepEqual(titles({ companyIds: ['20', '30'] }), ['b', 'c']);
  assert.deepEqual(titles({ sources: ['hrmos'] }), ['a', 'c']);
  assert.deepEqual(titles({ pageTypes: ['jd_list'] }), ['b']);
  assert.deepEqual(titles({ aiRestricted: true, companyIds: ['10'], sources: ['hrmos', 'engage'] }), ['a', 'a2']);
  assert.deepEqual(titles({ companyIds: [] }), [], 'an empty list allows nothing');
  assert.deepEqual(titles({ sources: ['jposting', 'hrmos'] }, 1), ['a'], 'the ranking comes after the filter');
  assert.deepEqual(index.search([1, 0, 0, 0], { filter: { aiRestricted: true }, where: "source = 'hrmos'" }).map((h) => h.title), ['a', 'c'], 'with the trusted forms, all of them must hold');
  assert.deepEqual(index.search([1, 0, 0, 0], { filter: {}, keys: [{ hojin_bango: '30', final_url: 'https://x.example/30' }] }).map((h) => h.title), ['c']);
});

t('filter values are bound and never spliced into the SQL, and anything the filter does not know is an error: found in a review', () => {
  const db = fresh();
  addJob(db, '1', 'one', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'two', [{ v: [0, 1, 0, 0] }], { ai_restricted: 1 });
  const index = loadVectorIndex(db, KEY);
  const q = [1, 1, 0, 0];
  for (const evil of ["x' OR '1'='1", "x') OR (1", '1) --', "'; DROP TABLE jobs; --", '" OR 1=1 --']) {
    for (const field of ['companyIds', 'sources', 'pageTypes']) assert.deepEqual(index.search(q, { filter: { [field]: [evil] } }), [], `${field}: ${evil}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 2, 'nothing was changed');
  assert.deepEqual(index.search(q, { filter: { companyIds: ['1', "2' OR ai_restricted = 1 --"] } }).map((h) => h.title), ['one'], 'a restricted job cannot be smuggled in');

  const many = (n) => Array.from({ length: n }, (_, i) => `z${i}`);
  for (const bad of [{ aiRestriced: true }, { aiRestricted: 'yes' }, { aiRestricted: 1 }, { companyIds: '1' }, { companyIds: [1] }, { sources: [null] }, { pageTypes: { a: 1 } }, { where: 'x' }, { companyIds: many(1001) }, null, 'ai_restricted = 0']) {
    assert.throws(() => index.search(q, { filter: bad }), TypeError, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.equal(index.search(q, { filter: { companyIds: many(1000) } }).length, 0, '1,000 values are allowed');
});

t('k is a whole number up to 200: found in a review: k = 1e9 returned all 43,000 jobs', () => {
  const db = fresh();
  for (let i = 0; i < 230; i++) addJob(db, `${i}`, `job ${i}`, [{ v: [1, i + 1, 0, 0] }]);
  const index = loadVectorIndex(db, KEY);
  const n = (k) => index.search([1, 0, 0, 0], { k }).length;
  assert.equal(MAX_K, 200);
  assert.deepEqual([1e9, Infinity, 201, 200].map(n), [200, 200, 200, 200]);
  assert.deepEqual([3.9, '5', 1].map(n), [3, 5, 1]);
  assert.deepEqual([NaN, 'abc', -1, 0, 0.5, null].map(n), [0, 0, 0, 0, 0, 0]);
});

t('openVectorIndex opens the file read-only, so nothing a query or a filter does can write: found in a review', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'vec-open-')), 'beta.sqlite');
  const w = fresh(file);
  addJob(w, '1', 'one', [{ v: [1, 0, 0, 0] }]);
  addJob(w, '2', 'two', [{ v: [0, 1, 0, 0] }], { ai_restricted: 1 });
  w.close();

  const index = await openVectorIndex(file, KEY);
  assert.deepEqual(index.search([1, 1, 0, 0], { k: 5, filter: {} }).map((h) => h.title), ['one']);
  assert.throws(() => index.db.exec('DELETE FROM job_chunks'), /readonly/i);
  assert.throws(() => index.db.exec('UPDATE jobs SET ai_restricted = 0'), /readonly/i);
  index.search([1, 0, 0, 0], { where: '1); DROP TABLE jobs; --' }); // the driver compiles the first statement only; on a read-only handle even that could not matter
  assert.deepEqual([index.db.prepare('SELECT COUNT(*) n FROM jobs').get().n, index.db.prepare('SELECT COUNT(*) n FROM job_chunks').get().n], [2, 2], 'both tables are still there');
  index.close();
  await assert.rejects(openVectorIndex(join(tmpdir(), 'vec-no-such-dir', 'x.sqlite'), KEY), /unable to open|no such|does not exist/i);
});

// ---- what the similar-postings and the meaning-plus-keywords searches are built on ----------------------------------------------------------------------------

const rowidOf = (db, id) => db.prepare('SELECT rowid AS r FROM jobs WHERE hojin_bango = ?').get(id).r;

t('every hit carries the rowid of its job in the jobs table, so that a caller can join the hits to other lists of postings without a lookup by key', () => {
  const db = fresh();
  addJob(db, '1', 'one', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'two', [{ v: [0, 1, 0, 0] }]);
  addJob(db, '3', 'three', [{ v: [0, 0, 1, 0] }]);
  db.prepare('DELETE FROM jobs WHERE hojin_bango = ?').run('1'); // the rowids do not have to be 1, 2, 3 ...
  addJob(db, '4', 'four', [{ v: [0, 0, 0, 1] }]); // ... nor in the order of the ids
  db.prepare("INSERT INTO jobs (rowid, hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (900, '5', 'https://x.example/5', 'https://x.example/5', 'five', 'text of five', 'hrmos', 0, 'jd')").run();
  saveVectors(db, KEY, [{ hash: '5/0', vector: Float32Array.from([0, 0, 0, 1]), tokens: 5 }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '5', final_url: 'https://x.example/5' }, [{ index: 0, start: 0, end: 12, hash: '5/0' }]);
  const index = loadVectorIndex(db, KEY);
  const hits = index.search([0, 0, 1, 1], { k: 10 });
  assert.deepEqual(hits.map((h) => h.title).sort(), ['five', 'four', 'three', 'two']);
  for (const hit of hits) assert.equal(hit.rowid, rowidOf(db, hit.hojin_bango), `${hit.title}: the rowid of its row`);
  assert.equal(hits.find((h) => h.title === 'five').rowid, 900);
});

t('a rowids restriction allows only the jobs with those rowids of jobs, before ranking, and all the other restrictions still hold', () => {
  const db = fresh();
  addJob(db, '1', 'best match, restricted', [{ v: [1, 0, 0, 0] }], { source: 'engage', ai_restricted: 1 });
  addJob(db, '2', 'second', [{ v: [0.8, 0.6, 0, 0] }], { source: 'hrmos' });
  addJob(db, '3', 'third', [{ v: [0, 1, 0, 0] }], { source: 'jposting' });
  addJob(db, '4', 'fourth', [{ v: [0, 0, 1, 0] }], { source: 'hrmos' });
  const index = loadVectorIndex(db, KEY);
  const [r1, r2, r3, r4] = ['1', '2', '3', '4'].map((id) => rowidOf(db, id));
  const titles = (opts) => index.search([1, 0, 0, 0], { k: 10, ...opts }).map((h) => h.title);

  assert.deepEqual(titles({ rowids: [r3, r2] }), ['second', 'third'], 'ranked by similarity, not in the order of the list');
  assert.deepEqual(titles({ rowids: [r3, r4] , k: 1 }), ['third'], 'k is the k best of the allowed jobs');
  assert.deepEqual(titles({ rowids: new Set([r4]) }), ['fourth'], 'a Set does as well');
  assert.deepEqual(titles({ rowids: [] }), [], 'an empty list allows nothing');
  assert.deepEqual(titles({ rowids: [r1] }), [], 'a restricted job has to be asked for with the flag, whatever else is given');
  assert.deepEqual(titles({ rowids: [r1, r2], filter: { aiRestricted: true } }), ['best match, restricted', 'second']);
  assert.deepEqual(titles({ rowids: [r2, r3, r4], where: 'source = ?', params: ['hrmos'] }), ['second', 'fourth'], 'with where: only what satisfies both');
  assert.deepEqual(titles({ rowids: [r2, r3, r4], filter: { sources: ['jposting', 'engage'] } }), ['third'], 'with the filter object');
  assert.deepEqual(titles({ rowids: [r2, r3], keys: [{ hojin_bango: '3', final_url: 'https://x.example/3' }, { hojin_bango: '4', final_url: 'https://x.example/4' }] }), ['third'], 'with keys');
  assert.deepEqual(titles({ rowids: [0, -1, 99, 4_000_000_000, r4] }), ['fourth'], 'a rowid that is no job of the index is allowed nothing and is no error');
  for (const bad of [r2, '2', [r2, '3'], [1.5], [NaN], [null], 'abc', { 0: r2 }]) assert.throws(() => index.search([1, 0, 0, 0], { rowids: bad }), TypeError, JSON.stringify(bad));

  // the same when the rowids are too sparse for the table the index keeps (a Map instead)
  db.prepare("INSERT INTO jobs (rowid, hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (9000000, '5', 'https://x.example/5', 'https://x.example/5', 'far away', 'text', 'hrmos', 0, 'jd')").run();
  saveVectors(db, KEY, [{ hash: '5/0', vector: Float32Array.from([0, 0, 0, 1]), tokens: 5 }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '5', final_url: 'https://x.example/5' }, [{ index: 0, start: 0, end: 10, hash: '5/0' }]);
  const sparse = loadVectorIndex(db, KEY);
  assert.deepEqual(sparse.search([1, 0, 0, 0], { rowids: [r2, 9_000_000, 8_999_999] }).map((h) => h.title), ['second', 'far away']);
});

t('filter.excludeCompanyIds leaves the jobs of those companies out, before ranking, with bound values only; an empty list leaves nothing out', () => {
  const db = fresh();
  addJob(db, '10', 'a', [{ v: [1, 0, 0, 0] }], { source: 'hrmos' });
  addJob(db, '10', 'a2', [{ v: [0.95, 0.05, 0, 0] }], { source: 'engage', ai_restricted: 1, url: 'https://x.example/10b' });
  addJob(db, '20', 'b', [{ v: [0.8, 0.2, 0, 0] }], { source: 'jposting' });
  addJob(db, '30', 'c', [{ v: [0.7, 0.3, 0, 0] }], { source: 'hrmos' });
  const index = loadVectorIndex(db, KEY);
  const titles = (filter, k = 10) => index.search([1, 0, 0, 0], { k, filter }).map((h) => h.title);

  assert.deepEqual(titles({ excludeCompanyIds: ['10'] }), ['b', 'c']);
  assert.deepEqual(titles({ excludeCompanyIds: ['10', '30'] }), ['b']);
  assert.deepEqual(titles({ excludeCompanyIds: ['10'] }, 1), ['b'], 'the ranking comes after the filter: the best of the jobs that are left');
  assert.deepEqual(titles({ excludeCompanyIds: [] }), ['a', 'b', 'c'], 'an empty list excludes nothing (companyIds: [] allows nothing)');
  assert.deepEqual(titles({ excludeCompanyIds: ['999'] }), ['a', 'b', 'c'], 'a company that has no job does no harm');
  assert.deepEqual(titles({ aiRestricted: true, excludeCompanyIds: ['20'] }), ['a', 'a2', 'c'], 'restricted jobs are still out unless they are asked for');
  assert.deepEqual(titles({ excludeCompanyIds: ['10'], companyIds: ['10', '20'] }), ['b'], 'with companyIds: both must hold');
  assert.deepEqual(titles({ excludeCompanyIds: ['20'], sources: ['hrmos'] }), ['a', 'c']);
  assert.deepEqual(index.search([1, 0, 0, 0], { filter: { excludeCompanyIds: ['10'] }, where: "source = 'jposting'" }).map((h) => h.title), ['b'], 'with the trusted forms, all of them must hold');

  // the values are bound, never spliced into the SQL: nothing is excluded by an injected condition, and nothing changes
  for (const evil of ["x' OR '1'='1", "x') OR (1", '1) --', "'; DROP TABLE jobs; --", '" OR 1=1 --', "10' OR hojin_bango = '20"]) assert.deepEqual(titles({ excludeCompanyIds: [evil] }), ['a', 'b', 'c'], evil);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 4, 'nothing was changed');
  const many = (n) => Array.from({ length: n }, (_, i) => `z${i}`);
  for (const bad of [{ excludeCompanyIds: '10' }, { excludeCompanyIds: [10] }, { excludeCompanyIds: [null] }, { excludeCompanyIds: { 0: '10' } }, { excludeCompanyIds: many(1001) }, { excludeCompanyId: ['10'] }]) {
    assert.throws(() => index.search([1, 0, 0, 0], { filter: bad }), TypeError, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.equal(index.search([1, 0, 0, 0], { filter: { excludeCompanyIds: many(1000) } }).length, 3, '1,000 values are allowed');
  assert.throws(() => index.search([1, 0, 0, 0], { filter: { excludeCompany: ['10'] } }), /fields are aiRestricted, companyIds, sources, pageTypes, excludeCompanyIds/, 'the message lists the field');
});

t('vectorOf(rowids) is the unit mean of the vectors of those jobs, and the vector of a job is the unit mean of its own chunks: every job counts once, whatever the length of its text', () => {
  const db = fresh();
  addJob(db, '1', 'one chunk', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'two chunks', [{ v: [0, 1, 0, 0] }, { v: [0, 0, 1, 0] }]);
  addJob(db, '3', 'same chunk twice', [{ v: [0, 0, 0, 1] }, { v: [0, 0, 0, 1], hash: '3/again' }, { v: [0, 0, 0, 1], hash: '3/and again' }]);
  addJob(db, '4', 'whole', [{ v: [1, 0, 0, 0] }, { v: [0, 1, 0, 0] }]);
  addJob(db, '5', 'last chunk never embedded', [{ v: [1, 0, 0, 0] }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '5', final_url: 'https://x.example/5' }, [{ index: 0, start: 0, end: 10, hash: '5/0' }, { index: 1, start: 11, end: 20, hash: 'refused-or-killed' }]);
  const index = loadVectorIndex(db, KEY);
  const [r1, r2, r3, r4, r5] = ['1', '2', '3', '4', '5'].map((id) => rowidOf(db, id));
  const h = Math.SQRT1_2;

  const one = index.vectorOf([r1]);
  assert.ok(one instanceof Float32Array && one.length === 4);
  assert.ok(near(one, [1, 0, 0, 0]));
  assert.ok(near(index.vectorOf([r2]), [0, h, h, 0]), 'the unit mean of its two chunks');
  assert.ok(near(index.vectorOf([r3]), [0, 0, 0, 1]), 'chunks that are one vector are that vector');
  assert.ok(near(index.vectorOf([r1, r2]), [h, 0.5, 0.5, 0]), 'job 2 counts once (the mean of its chunks), not once for each chunk: that would be [1, 1, 1, 0] / sqrt 3');
  assert.ok(near(index.vectorOf([r2, r1]), index.vectorOf([r1, r2])), 'the order does not matter');
  assert.ok(near(index.vectorOf(new Set([r1, r2])), [h, 0.5, 0.5, 0]), 'a Set does as well');
  assert.ok(near(index.vectorOf([r1, r1, r2]), [h, 0.5, 0.5, 0]), 'a job named twice counts once');
  for (const rowids of [[r1], [r2], [r1, r2], [r1, r2, r3, r4]]) assert.ok(Math.abs(Math.hypot(...index.vectorOf(rowids)) - 1) < 1e-6, `unit length: ${rowids}`);

  // the vector is searched with like any other: a job of one chunk is at cosine 1 from its own vector; a job of two is scored by its best chunk, as every job is, so it is not (its
  // chunks are at 45 degrees from the mean): a caller that does not want the jobs it started from in the answer has to leave them out itself
  const alone = index.search(index.vectorOf([r1]), { k: 2 });
  assert.deepEqual(alone.map((hit) => hit.title), ['one chunk', 'whole'], 'the job and the job that has the same chunk, tied at cosine 1');
  assert.ok(near(alone.map((hit) => hit.score), [1, 1]));
  const two = index.search(index.vectorOf([r2]), { k: 2 });
  assert.deepEqual(two.map((hit) => hit.title), ['two chunks', 'whole'], 'tied at the cosine of a chunk to the mean of two (the job with the lower key first)');
  assert.ok(near(two.map((hit) => hit.score), [h, h]));

  // the jobs the index does not hold are an error that names them: a start from a job that has no complete vectors would be a start from a part of it
  assert.throws(() => index.vectorOf([r1, r5]), (e) => e instanceof RangeError && new RegExp(`rowid ${r5}\\b`).test(e.message));
  assert.throws(() => index.vectorOf([r1, 424242, 0]), (e) => e instanceof RangeError && /rowid 424242, 0/.test(e.message));
  assert.throws(() => index.vectorOf([]), RangeError);
  assert.throws(() => index.vectorOf(new Set()), RangeError);
  for (const bad of [r1, '1', [r1, '2'], [1.5], [NaN], [null], 'abc', undefined, { 0: r1 }]) assert.throws(() => index.vectorOf(bad), TypeError, JSON.stringify(bad));
  assert.deepEqual(index.size, { jobs: 4, chunks: 8, vectors: 8, incompleteJobs: 1 });

  // the same when the rowids are too sparse for the table the index keeps (a Map instead)
  db.prepare("INSERT INTO jobs (rowid, hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (9000000, '6', 'https://x.example/6', 'https://x.example/6', 'far away', 'text', 'hrmos', 0, 'jd')").run();
  saveVectors(db, KEY, [{ hash: '6/0', vector: Float32Array.from([0, 0, 0, 1]), tokens: 5 }, { hash: '6/1', vector: Float32Array.from([0, 0, 1, 0]), tokens: 5 }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '6', final_url: 'https://x.example/6' }, [{ index: 0, start: 0, end: 10, hash: '6/0' }, { index: 1, start: 11, end: 20, hash: '6/1' }]);
  const sparse = loadVectorIndex(db, KEY);
  assert.ok(near(sparse.vectorOf([9_000_000]), [0, 0, h, h]));
  assert.ok(near(sparse.vectorOf([r1, 9_000_000]), [h, 0, 0.5, 0.5]));
  assert.throws(() => sparse.vectorOf([8_999_999]), RangeError);
});

// ---- review of slices 1 to 3: a caller that starts from a job has to be able to tell that the vectors are still of the text it reads now ------------------------------------------------
t('chunksOf(rowid) gives the chunks the index holds for a job, with the ranges and hashes it was loaded with, and null for a job it does not hold: a caller checks them against the text it reads now', () => {
  const db = fresh();
  addJob(db, '1', 'two chunks', [{ v: [1, 0, 0, 0], start: 0, end: 40 }, { v: [0, 1, 0, 0], start: 41, end: 90 }]);
  addJob(db, '2', 'one chunk', [{ v: [0, 0, 1, 0], start: 0, end: 30 }]);
  addJob(db, '3', 'last chunk never embedded', [{ v: [1, 0, 0, 0] }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '3', final_url: 'https://x.example/3' }, [{ index: 0, start: 0, end: 10, hash: '3/0' }, { index: 1, start: 11, end: 20, hash: 'refused-or-killed' }]);
  db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES ('4', 'https://x.example/4', 'https://x.example/4', 'no map', 'text', 'hrmos', 0, 'jd')").run();
  const index = loadVectorIndex(db, KEY);
  const [r1, r2, r3, r4] = ['1', '2', '3', '4'].map((id) => rowidOf(db, id));
  assert.deepEqual(index.chunksOf(r1), [{ index: 0, start: 0, end: 40, hash: '1/0' }, { index: 1, start: 41, end: 90, hash: '1/1' }]);
  assert.deepEqual(index.chunksOf(r2), [{ index: 0, start: 0, end: 30, hash: '2/0' }]);
  assert.equal(index.chunksOf(r3), null, 'a job that is not whole is not in the index');
  assert.equal(index.chunksOf(r4), null, 'nor is one with no map');
  assert.deepEqual([0, -1, 99, 1.5, '1', null, undefined].map((rowid) => index.chunksOf(rowid)), Array(7).fill(null), 'a rowid that is no job of the index');
  // what it gives is the same as what a search returns for the chunk that matched
  const hit = index.search([0, 1, 0, 0], { k: 1 })[0];
  assert.deepEqual(index.chunksOf(hit.rowid).find((chunk) => chunk.index === hit.chunk.index), hit.chunk);

  // the same when the rowids are too sparse for the table the index keeps (a Map instead)
  db.prepare("INSERT INTO jobs (rowid, hojin_bango, url, final_url, title, text, source, ai_restricted, page_type) VALUES (9000000, '5', 'https://x.example/5', 'https://x.example/5', 'far away', 'text', 'hrmos', 0, 'jd')").run();
  saveVectors(db, KEY, [{ hash: '5/0', vector: Float32Array.from([0, 0, 0, 1]), tokens: 5 }]);
  saveJobChunks(db, KEY.recipe, { hojin_bango: '5', final_url: 'https://x.example/5' }, [{ index: 0, start: 0, end: 4, hash: '5/0' }]);
  const sparse = loadVectorIndex(db, KEY);
  assert.deepEqual(sparse.chunksOf(9_000_000), [{ index: 0, start: 0, end: 4, hash: '5/0' }]);
  assert.equal(sparse.chunksOf(8_999_999), null);
  assert.deepEqual(sparse.chunksOf(r1), index.chunksOf(r1));
  // a caller cannot change what the index holds by changing what it was given
  const given = index.chunksOf(r1);
  given[0].hash = 'changed'; given.pop();
  assert.deepEqual(index.chunksOf(r1), [{ index: 0, start: 0, end: 40, hash: '1/0' }, { index: 1, start: 41, end: 90, hash: '1/1' }]);
});

t('excludeCompanyIds is applied in memory, from the company each job of the index has: the search sends the file no statement that names the companies (a NOT IN reads the whole table of postings: 46 ms warm and 1.2 s cold on the full file, against about 1 ms here)', () => {
  const db = fresh();
  addJob(db, '10', 'a', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '10', 'a2', [{ v: [0.9, 0.1, 0, 0] }], { url: 'https://x.example/10b' });
  addJob(db, '20', 'b', [{ v: [0.8, 0.2, 0, 0] }]);
  addJob(db, '30', 'c', [{ v: [0.7, 0.3, 0, 0] }], { ai_restricted: 1 });
  const statements = [];
  const spy = new Proxy(db, { get(target, key) { const value = target[key]; return key === 'prepare' ? (sql) => { statements.push(sql); return target.prepare(sql); } : typeof value === 'function' ? value.bind(target) : value; } });
  const index = loadVectorIndex(spy, KEY);
  const before = statements.length;
  const titles = (filter, options = {}) => index.search([1, 0, 0, 0], { filter, ...options }).map((h) => h.title);
  assert.deepEqual(titles({ excludeCompanyIds: ['10'] }), ['b']);
  assert.deepEqual(titles({ excludeCompanyIds: ['10', '20'], aiRestricted: true }), ['c'], 'with the restricted jobs asked for');
  assert.deepEqual(titles({ excludeCompanyIds: ['20'], sources: ['hrmos'] }), ['a', 'a2']);
  assert.deepEqual(titles({ excludeCompanyIds: ['999'] }), ['a', 'a2', 'b']);
  assert.deepEqual(titles({ excludeCompanyIds: ['10'] }, { rowids: [rowidOf(db, '20')] }), ['b'], 'with the other restrictions');
  const sent = statements.slice(before).join('\n');
  assert.doesNotMatch(sent, /hojin_bango|NOT IN/i, 'the statements the searches sent: none names the companies');
  assert.match(sent, /ai_restricted/, '... the others are still asked of the file');
});
