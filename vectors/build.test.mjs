// Run: node --test vectors/build.test.mjs
// buildVectors: the jobs table -> chunks -> one map per job, one vector per distinct chunk -> job_chunks + chunk_vectors; resumable, with an estimate, a cost cap,
// a lock, and a confirmation for a rerun that would embed a lot. The embedder is the offline fake or a stand-in; nothing here touches the network.
import assert from 'node:assert/strict';
import { test } from 'node:test';

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* not available */ }
const skip = sqlite ? false : 'node:sqlite is not available on this Node (this project needs Node 24 or later)';
const { DatabaseSync } = sqlite ?? {};
const { createJobsTables } = await import('../mcp/jobs-table.mjs');
const { buildVectors, main, pruneVectors, resumeCommand } = await import('./build.mjs');
const { chunkHash, chunkJob } = await import('./chunk.mjs');
const { hasVectorTables, setCompleted, vectorSchema } = await import('./db.mjs');
const { createFakeEmbedder, hashVector } = await import('./fake.mjs');
const { recipeLabel } = await import('./recipe.mjs');
const { loadVectorIndex } = await import('./search.mjs');
const { estimateTokens } = await import('./tokens.mjs');
const { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { spawnSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');
const t = (name, fn) => test(name, { skip }, fn);

// jobs: [[id, title, text, {ai_restricted, page_type, source}?]] -> an open database (in memory, or the file `path`) with a jobs table; rowid order = the order given
function jobsDb(jobs, path = ':memory:') {
  const db = new DatabaseSync(path);
  createJobsTables(db);
  const ins = db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text, page_type, source, ai_restricted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [id, title, text, o = {}] of jobs) ins.run(id, `https://x.example/${id}`, `https://x.example/${id}`, title, text, o.page_type ?? 'jd', o.source ?? 'hrmos', o.ai_restricted === undefined ? 0 : o.ai_restricted);
  return db;
}
const tmpFile = () => join(mkdtempSync(join(tmpdir(), 'vec-build-')), 'beta.sqlite');

const line = (s) => `${s} `.repeat(3).trim(); // a line of 80-90 characters made of its own words, so the fake embedder (a bag of n-grams) can tell lines apart
const THREE = [line('first line of the long text'), line('second line of the long text'), line('third line of the long text')].join('\n'); // 254 characters: two chunks (170 + 83) at 200
const SAMPLE = [['1', 'Sales', 'alpha line\nbeta line'], ['2', 'Accounting', THREE], ['3', 'Sales', 'alpha line\nbeta line']]; // job 3 repeats job 1: same title and text
const OPTS = { chunkChars: 200, log: () => {} }; // 200 is the smallest chunk size there is
const RECIPE = recipeLabel({ chunkChars: 200 });
const KEY = { model: 'fake-hash', dim: 64, recipe: RECIPE };
const only = (n) => Array.from({ length: n }, (_, i) => [`${i + 1}`, `title ${i + 1}`, `the only chunk of job number ${i + 1}`]); // n jobs with one distinct chunk each

const mappingOf = (db, id, recipe = RECIPE) => db.prepare('SELECT chunk_idx AS "index", start_char AS start, end_char AS "end", hash FROM job_chunks WHERE hojin_bango = ? AND recipe = ? ORDER BY chunk_idx').all(id, recipe).map((r) => ({ ...r }));
const chunksOf = (title, text, chunkChars = 200) => chunkJob({ title, text }, { maxChars: chunkChars }).map(({ index, start, end, hash }) => ({ index, start, end, hash }));
const n = (db, sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;

// The condition the owner passes for the production file: postings that the table job_fields (made by another step) flags part_time_only are left out.
const NOT_PART_TIME = 'NOT EXISTS (SELECT 1 FROM job_fields f WHERE f.hojin_bango = jobs.hojin_bango AND f.final_url = jobs.final_url AND f.part_time_only = 1)';
// Adds job_fields to a jobsDb: the ids in partTime are flagged 1, those in notPartTime 0; any other posting has no row there at all.
function withFields(db, { partTime = [], notPartTime = [] }) {
  db.exec('CREATE TABLE job_fields (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, part_time_only INTEGER, PRIMARY KEY (hojin_bango, final_url))');
  const ins = db.prepare('INSERT INTO job_fields (hojin_bango, final_url, part_time_only) VALUES (?, ?, ?)');
  for (const id of partTime) ins.run(id, `https://x.example/${id}`, 1);
  for (const id of notPartTime) ins.run(id, `https://x.example/${id}`, 0);
  return db;
}

t('--dry-run counts jobs, chunks and distinct chunks, estimates tokens and dollars of what is not stored yet, calls nothing and writes nothing', async () => {
  const db = jobsDb(SAMPLE);
  const embedder = createFakeEmbedder();
  const lines = [];
  const s = await buildVectors(db, { ...OPTS, embedder, dryRun: true, usdPerMTok: 0.15, log: (l) => lines.push(l) });

  assert.deepEqual({ jobs: s.jobs, chunks: s.chunks, unique: s.unique, stored: s.stored, toEmbed: s.toEmbed }, { jobs: 3, chunks: 4, unique: 3, stored: 0, toEmbed: 3 });
  const distinct = chunkJob({ title: 'Sales', text: 'alpha line\nbeta line' }, { maxChars: 200 }).concat(chunkJob({ title: 'Accounting', text: THREE }, { maxChars: 200 }));
  const expectedTokens = distinct.reduce((sum, c) => sum + estimateTokens(c.title) + estimateTokens(c.text), 0);
  assert.equal(s.estTokens, expectedTokens);
  assert.ok(Math.abs(s.estUsd - (expectedTokens * 0.15) / 1e6) < 1e-12);
  assert.equal(embedder.calls.length, 0, 'a dry run asks nobody');
  assert.equal(hasVectorTables(db), false, 'and creates no table');
  const text = lines.join('\n');
  assert.match(text, /jobs 3/);
  assert.match(text, /chunks 4/);
  assert.match(text, /unique 3/);
  assert.match(text, /\$/);
  assert.match(text, /model fake-hash, 64 dimensions, recipe c200-title-doc-v1/);
  assert.equal(s.recipe, RECIPE);
});

t('a build embeds each distinct chunk once, maps every job to its chunks, reports the billed tokens, and the result can be searched', async () => {
  const db = jobsDb(SAMPLE);
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder });

  assert.equal(embedder.calls.length, 1);
  assert.equal(embedder.calls[0].texts.length, 3, 'three distinct chunks out of four');
  assert.equal(n(db, 'chunk_vectors WHERE model = ? AND dim = ? AND recipe = ?', KEY.model, KEY.dim, KEY.recipe), 3);
  assert.deepEqual(mappingOf(db, '1'), chunksOf('Sales', 'alpha line\nbeta line'));
  assert.deepEqual(mappingOf(db, '2'), chunksOf('Accounting', THREE));
  assert.deepEqual(mappingOf(db, '3'), mappingOf(db, '1'), 'job 3 points at the same vector as job 1');
  assert.equal(mappingOf(db, '2').length, 2);

  assert.deepEqual({ embedded: s.embedded, jobsMapped: s.jobsMapped, jobsIncomplete: s.jobsIncomplete, failed: s.failed, stopped: s.stopped }, { embedded: 3, jobsMapped: 3, jobsIncomplete: 0, failed: [], stopped: null });
  assert.equal(s.tokens, embedder.stats.tokens);
  assert.ok(s.tokens > 0);
  assert.ok(Math.abs(s.usd - (s.tokens * 0.15) / 1e6) < 1e-12);

  const index = loadVectorIndex(db, KEY);
  assert.deepEqual(index.size, { jobs: 3, chunks: 4, vectors: 3, incompleteJobs: 0 });
  const [q] = await embedder.embed([{ text: line('third line of the long text') }], { task: 'RETRIEVAL_QUERY' });
  const top = index.search(q.vector, { k: 1 })[0];
  assert.equal(top.hojin_bango, '2');
  assert.equal(top.chunk.index, 1, 'the passage that holds the third line');
  assert.equal(top.chunk.hash, chunksOf('Accounting', THREE)[1].hash, 'and the hit says which chunk it is');
});

t('a second run asks nobody; when a posting changed, only the chunks with new text are embedded and its map follows', async () => {
  const db = jobsDb(SAMPLE);
  const embedder = createFakeEmbedder();
  await buildVectors(db, { ...OPTS, embedder });
  const before = JSON.stringify(['1', '2', '3'].map((id) => mappingOf(db, id)));

  const again = await buildVectors(db, { ...OPTS, embedder });
  assert.equal(embedder.calls.length, 1, 'the second run asked nobody');
  assert.deepEqual({ stored: again.stored, toEmbed: again.toEmbed, embedded: again.embedded, jobsMapped: again.jobsMapped }, { stored: 3, toEmbed: 0, embedded: 0, jobsMapped: 3 });
  assert.equal(JSON.stringify(['1', '2', '3'].map((id) => mappingOf(db, id))), before);

  // the loader of the operator's pipeline loaded a newer version of job 2: the third line was reworded (same length, so the cut between the chunks stays)
  const reworded = THREE.replace('third line of the long text', 'third line of the NEW text!');
  assert.equal(reworded.length, THREE.length);
  db.prepare("UPDATE jobs SET text = ? WHERE hojin_bango = '2'").run(reworded);
  const third = await buildVectors(db, { ...OPTS, embedder, yes: true }); // 1 new chunk of 3 is 33%: more than 20%, so it has to be said
  assert.equal(embedder.calls.length, 2);
  assert.equal(embedder.calls[1].texts.length, 1, 'the first chunk of job 2 is unchanged and is not embedded again');
  assert.ok(embedder.calls[1].texts[0].startsWith('third line of the NEW text!'));
  assert.equal(third.embedded, 1);
  assert.deepEqual(mappingOf(db, '2'), chunksOf('Accounting', reworded));
  assert.equal(JSON.stringify(['1', '3'].map((id) => mappingOf(db, id))), JSON.stringify(JSON.parse(before).filter((_, i) => i !== 1)), 'the other jobs are untouched');
});

t('a job gets the map of its CURRENT text at once, even when one of its new chunks is refused: found in a review: a stale range into a text that is no longer there', async () => {
  const db = jobsDb(SAMPLE);
  await buildVectors(db, { ...OPTS, embedder: createFakeEmbedder() });
  assert.equal(mappingOf(db, '2').at(-1).end, THREE.length, 'before: the map reaches the end of the long text');

  const shorter = [line('REFUSEME the whole posting was rewritten'), line('and it is shorter now')].join('\n'); // 191 characters: one chunk, and the API refuses it
  db.prepare("UPDATE jobs SET text = ? WHERE hojin_bango = '2'").run(shorter);
  const s = await buildVectors(db, { ...OPTS, embedder: createFakeEmbedder({ refuse: (it) => it.text.includes('REFUSEME') }), yes: true });
  assert.equal(s.failed.length, 1);
  assert.deepEqual(mappingOf(db, '2'), chunksOf('Accounting', shorter), 'the map is that of the new text although its vector is missing');
  assert.ok(mappingOf(db, '2').every((c) => c.end <= shorter.length));
  assert.equal(s.jobsIncomplete, 1);

  const index = loadVectorIndex(db, KEY);
  assert.equal(index.size.jobs, 2, 'the job is left out of the search until its new chunk has a vector, instead of matching on wording it no longer has');
  for (const hit of index.search(new Float32Array(64).fill(0.1), { k: 10 })) {
    const text = db.prepare('SELECT text FROM jobs WHERE hojin_bango = ?').get(hit.hojin_bango).text;
    assert.ok(hit.chunk.end <= text.length, 'every range lies inside the current text');
  }
});

t('--limit takes the first N jobs that have text; a job without text has no chunks, and one that lost its text loses its map', async () => {
  const db = jobsDb([['0', 'Empty', ''], ...SAMPLE]);
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder, limit: 2 });
  assert.deepEqual({ jobs: s.jobs, noText: s.noText, jobsMapped: s.jobsMapped }, { jobs: 2, noText: 1, jobsMapped: 2 });
  assert.deepEqual([mappingOf(db, '0').length, mappingOf(db, '1').length, mappingOf(db, '2').length, mappingOf(db, '3').length], [0, 1, 2, 0], 'job 3 is beyond the limit');

  await buildVectors(db, { ...OPTS, embedder, yes: true });
  assert.equal(mappingOf(db, '3').length, 1);
  db.prepare("UPDATE jobs SET text = NULL WHERE hojin_bango = '3'").run();
  const last = await buildVectors(db, { ...OPTS, embedder });
  assert.equal(last.jobsMapped, 2, 'only jobs with chunks count');
  assert.equal(mappingOf(db, '3').length, 0);
});

t('distinct new chunks go out in windows, and progress is logged after every window', async () => {
  const db = jobsDb(only(5));
  const embedder = createFakeEmbedder();
  const lines = [];
  const s = await buildVectors(db, { ...OPTS, embedder, windowChunks: 2, log: (l) => lines.push(l) });
  assert.deepEqual(embedder.calls.map((c) => c.texts.length), [2, 2, 1]);
  assert.deepEqual({ embedded: s.embedded, jobsMapped: s.jobsMapped }, { embedded: 5, jobsMapped: 5 });
  assert.equal(n(db, 'job_chunks'), 5);
  const progress = lines.filter((l) => l.startsWith('progress:'));
  assert.equal(progress.length, 3);
  assert.match(progress[0], /^progress: 2\/5 chunks stored \| billed [\d,]+ tokens = \$/);
  assert.match(progress[2], /^progress: 5\/5 chunks stored/);
});

t('--max-usd: an estimate above the cap stops the run before anything is sent or written; billing above the cap during the run stops it after the current window', async () => {
  const db = jobsDb(SAMPLE);
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder, maxUsd: 1e-7 });
  assert.equal(s.stopped, 'estimate');
  assert.ok(s.estUsd > 1e-7);
  assert.equal(embedder.calls.length, 0);
  assert.equal(hasVectorTables(db), false, 'nothing written');

  // the estimate is under the cap, but the "API" bills 1000 times the estimate: stop after the first window, keep what was paid for
  const db2 = jobsDb(only(4));
  const costly = createFakeEmbedder({ tokenFactor: 1000 });
  const capLines = [];
  const t2 = await buildVectors(db2, { ...OPTS, embedder: costly, windowChunks: 1, maxUsd: 5e-4, resume: 'node vectors/build.mjs --db /x/beta.sqlite', log: (l) => capLines.push(l) }); // the cap line comes before the final "done" line
  assert.equal(t2.stopped, 'max-usd');
  assert.match(capLines.at(-2), /^stopped: the tokens billed so far are above the cap \$0\.0005 \(--max-usd\) \| billed [\d,]+ tokens = \$[\d.]+ so far; stored: 1 chunk \([\d,]+ tokens\)\. What is stored is kept\. To continue, run: node vectors\/build\.mjs --db \/x\/beta\.sqlite$/);
  assert.ok(t2.estUsd < 5e-4 && t2.usd > 5e-4, `estimated ${t2.estUsd}, billed ${t2.usd}`);
  assert.equal(costly.calls.length, 1, 'no second window');
  assert.equal(t2.embedded, 1);
  assert.equal(n(db2, 'chunk_vectors'), 1, 'the vector that was paid for is stored');
  assert.equal(n(db2, 'job_chunks WHERE recipe = ?', RECIPE), 4, 'and EVERY job has the map of its current text, also those the run never reached (found in a review)');
  assert.equal(t2.jobsIncomplete, 3);
});

t('a chunk the API refuses is reported and leaves its job incomplete; the rest is done, it is not sent twice in a run, and a rerun retries only it', async () => {
  const db = jobsDb([['1', 'A', 'a fine posting'], ['2', 'B', 'POISON in this one'], ['3', 'C', 'another fine posting'], ['4', 'B', 'POISON in this one']]);
  const refusing = createFakeEmbedder({ refuse: (it) => it.text.includes('POISON') });
  const s = await buildVectors(db, { ...OPTS, embedder: refusing, windowChunks: 1 });
  assert.equal(refusing.calls.flatMap((c) => c.texts).filter((x) => x.includes('POISON')).length, 1, 'refused once, not once per window');
  assert.deepEqual({ embedded: s.embedded, jobsMapped: s.jobsMapped, jobsIncomplete: s.jobsIncomplete }, { embedded: 2, jobsMapped: 4, jobsIncomplete: 2 });
  assert.equal(s.failed.length, 1);
  assert.match(s.failed[0].hash, /^[0-9a-f]{64}$/);
  assert.match(s.failed[0].error, /refused/);
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 2, 'the search sees the two jobs that are whole');

  const fine = createFakeEmbedder();
  const again = await buildVectors(db, { ...OPTS, embedder: fine, yes: true });
  assert.deepEqual(fine.calls.map((c) => c.texts), [['POISON in this one']]);
  assert.deepEqual({ jobsIncomplete: again.jobsIncomplete, failed: again.failed }, { jobsIncomplete: 0, failed: [] });
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 4);
});

t('a jd_list row (several postings on one page) is chunked and embedded like any other posting, and a posting without a title is embedded without one', async () => {
  const db = jobsDb([['1', null, 'a posting that has no title in the data']]);
  db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, title, text, page_type, source, ai_restricted) VALUES ('2', 'https://x.example/list', 'https://x.example/list', 'Jobs of the day', ?, 'jd_list', 'html', 0)").run(THREE);
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual({ jobs: s.jobs, embedded: s.embedded, jobsMapped: s.jobsMapped }, { jobs: 2, embedded: 3, jobsMapped: 2 });
  assert.equal(mappingOf(db, '2').length, 2, 'the list page is cut into two chunks like a long posting');
  assert.deepEqual(embedder.calls[0].titles.sort(), [null, 'Jobs of the day', 'Jobs of the day'].sort(), 'no title for the untitled posting');
});

t('two chunk sizes and two models coexist in one file, and building one never touches another: found in a review: the first set fell from 1,531 jobs to 168', async () => {
  const db = jobsDb(SAMPLE);
  const a = createFakeEmbedder();
  await buildVectors(db, { ...OPTS, embedder: a });
  const keyA = { model: 'fake-hash', dim: 64, recipe: recipeLabel({ chunkChars: 200 }) };
  const sizeA = loadVectorIndex(db, keyA).size;
  assert.deepEqual(sizeA, { jobs: 3, chunks: 4, vectors: 3, incompleteJobs: 0 });

  const big = await buildVectors(db, { ...OPTS, chunkChars: 400, embedder: a }); // the same model, a coarser cut: THREE is now one chunk
  assert.equal(big.recipe, 'c400-title-doc-v1');
  const keyBig = { ...keyA, recipe: 'c400-title-doc-v1' };
  assert.deepEqual(loadVectorIndex(db, keyBig).size, { jobs: 3, chunks: 3, vectors: 2, incompleteJobs: 0 }, 'the second recipe has its own map and vectors');
  assert.deepEqual(loadVectorIndex(db, keyA).size, sizeA, 'the first recipe is whole');

  const b = createFakeEmbedder({ model: 'fake-b', dim: 32 });
  await buildVectors(db, { ...OPTS, embedder: b });
  assert.deepEqual(loadVectorIndex(db, { model: 'fake-b', dim: 32, recipe: keyA.recipe }).size, sizeA, 'another model, the same map');
  assert.deepEqual(loadVectorIndex(db, keyA).size, sizeA);

  const calls = a.calls.length;
  const again = await buildVectors(db, { ...OPTS, embedder: a });
  assert.deepEqual([again.toEmbed, a.calls.length], [0, calls], 'building the first again costs nothing: neither of the others took its place');
});

t('with the title off, chunks are sent and hashed without it, under a recipe of their own', async () => {
  const db = jobsDb([['1', 'Sales', 'alpha line\nbeta line'], ['2', 'Other title', 'alpha line\nbeta line']]);
  const withTitle = createFakeEmbedder();
  assert.equal((await buildVectors(db, { ...OPTS, embedder: withTitle })).unique, 2, 'with the title, two titles are two chunks');
  const without = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder: without, title: false });
  assert.deepEqual([s.recipe, s.unique, without.calls[0].titles], ['c200-notitle-doc-v1', 1, [null]], 'without it the same text is one chunk, sent without a title');
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 2, 'and the recipe with the title is as it was');
});

t('a vector is stored only when its save succeeded, the failure says what happened, and a rerun repairs it: found in a review: vectors counted as stored that never were', async () => {
  const file = tmpFile();
  jobsDb(only(6), file).close();
  const db = new DatabaseSync(file);
  const holder = new DatabaseSync(file); // another process: it takes the write lock while the build waits for the API
  const real = createFakeEmbedder();
  const blocking = { ...real, embed: async (items, o) => { holder.exec('BEGIN IMMEDIATE'); return real.embed(items, o); } };
  const lines = [];
  await assert.rejects(buildVectors(db, { ...OPTS, embedder: blocking, busyTimeoutMs: 30, log: (l) => lines.push(l) }), /locked|busy/i);
  holder.exec('ROLLBACK');

  assert.equal(n(db, 'chunk_vectors'), 0, 'nothing was stored');
  assert.match(lines.at(-1), /^failed: .*(locked|busy).* \| billed ([\d,]+) tokens = \$[\d.]+ so far; stored: 0 chunks \(0 tokens\); paid for and not stored: \2 tokens = \$[\d.]+, they will be paid for again/i,
    'the whole bill is said to be unstored: nothing was saved');
  assert.equal(existsSync(`${db.location()}.vectors.lock`), false, 'and the lock is released after a failure');

  const fixed = await buildVectors(db, { ...OPTS, embedder: createFakeEmbedder(), log: () => {} });
  assert.deepEqual({ embedded: fixed.embedded, jobsIncomplete: fixed.jobsIncomplete }, { embedded: 6, jobsIncomplete: 0 });
  db.close(); holder.close();

  // part of the bill is stored and part is not: the line adds up (billed = stored + not stored), whatever a failed save dropped with its batch
  const file2 = tmpFile();
  jobsDb(only(120), file2).close();
  const db2 = new DatabaseSync(file2), holder2 = new DatabaseSync(file2);
  const real2 = createFakeEmbedder();
  let batches = 0;
  const lateLock = { ...real2, embed: async (items, o) => { if (++batches === 2) holder2.exec('BEGIN IMMEDIATE'); return real2.embed(items, o); } };
  const lines2 = [];
  await assert.rejects(buildVectors(db2, { ...OPTS, embedder: lateLock, windowChunks: 60, busyTimeoutMs: 30, log: (l) => lines2.push(l) }), /locked|busy/i);
  holder2.exec('ROLLBACK');
  const m = /billed ([\d,]+) tokens = \$[\d.]+ so far; stored: (\d+) chunks \(([\d,]+) tokens\); paid for and not stored: ([\d,]+) tokens/.exec(lines2.at(-1));
  assert.ok(m, lines2.at(-1));
  const num = (x) => Number(x.replaceAll(',', ''));
  assert.equal(num(m[2]), n(db2, 'chunk_vectors'), 'the stored count is the table');
  assert.equal(num(m[3]), db2.prepare('SELECT SUM(tokens) t FROM chunk_vectors').get().t, 'and so are its tokens');
  assert.equal(num(m[1]), num(m[3]) + num(m[4]), 'billed = stored + not stored');
  assert.ok(num(m[2]) >= 60 && num(m[4]) > 0, 'the first window is stored, the second was paid for and lost');
  db2.close(); holder2.close();
});

t('a fatal error reports what was embedded and billed before it, keeps it, and says exactly what to run next', async () => {
  const db = jobsDb(only(5));
  const real = createFakeEmbedder();
  let calls = 0;
  const dying = { ...real, embed: async (items, o) => { if (++calls === 2) throw new Error('Vertex answered 403: Permission denied'); return real.embed(items, o); } };
  const lines = [];
  await assert.rejects(buildVectors(db, { ...OPTS, embedder: dying, windowChunks: 2, resume: "node vectors/build.mjs --db '/my data/beta.sqlite' --chunk-chars 200", log: (l) => lines.push(l) }), /403/);
  assert.match(lines.at(-1), /^failed: Vertex answered 403.* \| billed [\d,]+ tokens = \$[\d.]+ so far; stored: 2 chunks \([\d,]+ tokens\)\. What is stored is kept\. To continue, run: node vectors\/build\.mjs --db '\/my data\/beta\.sqlite' --chunk-chars 200$/);
  assert.equal(n(db, 'chunk_vectors'), 2, 'the first window is stored');
  assert.equal(n(db, 'job_chunks'), 5, 'and every job has its map');

  const bare = [];
  let again = 0;
  const dying2 = { ...real, embed: async (items, o) => { if (++again === 1) throw new Error('boom'); return real.embed(items, o); } };
  await assert.rejects(buildVectors(jobsDb(only(2)), { ...OPTS, embedder: dying2, log: (l) => bare.push(l) }), /boom/);
  assert.match(bare.at(-1), /What is stored is kept\. To continue, run the same build again$/, 'a caller that does not say how it was started gets the generic words');
});

t('two builds cannot run on one database at once, a lock left by a dead process is taken over, and the lock is gone after the run: found in a review', async () => {
  const file = tmpFile();
  jobsDb(SAMPLE, file).close();
  const a = new DatabaseSync(file), b = new DatabaseSync(file);
  const lock = `${a.location()}.vectors.lock`;
  let open; const gate = new Promise((resolve) => { open = resolve; });
  const real = createFakeEmbedder();
  const first = buildVectors(a, { ...OPTS, embedder: { ...real, embed: async (items, o) => { await gate; return real.embed(items, o); } } }); // holds the lock while it waits for the "API"
  assert.ok(existsSync(lock));
  const embedder = createFakeEmbedder();
  await assert.rejects(buildVectors(b, { ...OPTS, embedder }), /another build \(pid \d+, since .*\) is running on this database/);
  assert.equal(embedder.calls.length, 0);
  open();
  await first;
  assert.equal(existsSync(lock), false, 'released after the run');

  writeFileSync(lock, JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, since: '2026-01-01T00:00:00.000Z' })); // a build that was killed
  await buildVectors(b, { ...OPTS, embedder });
  assert.equal(existsSync(lock), false);
  a.close(); b.close();

  // a dry run takes no lock and an in-memory database needs none
  const held = await (async () => { const f = tmpFile(); jobsDb(SAMPLE, f).close(); const ro = new DatabaseSync(f, { readOnly: true }); writeFileSync(`${f}.vectors.lock`, JSON.stringify({ pid: process.pid, since: 'now' })); const s = await buildVectors(ro, { ...OPTS, embedder, dryRun: true }); ro.close(); return s; })();
  assert.equal(held.jobs, 3);
});

t('a real run migrates vector tables of the first version before it plans, so what they hold is not embedded again; a dry run only says what to do', async () => {
  const file = tmpFile();
  const db = jobsDb([['1', 'Sales', 'alpha line\nbeta line'], ['2', 'Other', 'a second posting']], file);
  // the tables as the first version made them, holding the vector of job 1 (fake-hash, 64 dimensions, made at the default recipe)
  db.exec(`CREATE TABLE chunk_vectors (hash TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, vec BLOB NOT NULL, tokens INTEGER, PRIMARY KEY (hash, model, dim));
    CREATE TABLE job_chunks (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, chunk_idx INTEGER NOT NULL, start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, chunk_idx));`);
  const v = hashVector('Sales\nalpha line\nbeta line', 64);
  db.prepare('INSERT INTO chunk_vectors VALUES (?, ?, ?, ?, ?)').run(chunkHash('Sales', 'alpha line\nbeta line'), 'fake-hash', 64, new Uint8Array(v.buffer, v.byteOffset, v.byteLength), 7);

  const embedder = createFakeEmbedder();
  await assert.rejects(buildVectors(db, { embedder, dryRun: true, log: () => {} }), /older version.*without --dry-run/);
  assert.equal(embedder.calls.length, 0);

  const lines = [];
  const s = await buildVectors(db, { embedder, yes: true, log: (l) => lines.push(l) }); // the default recipe c3000-title-doc-v1 is the one the old rows belong to; yes: 1 new chunk of 2 is 50%
  assert.match(lines.join('\n'), /migrated the vector tables of the first version/);
  assert.deepEqual({ stored: s.stored, toEmbed: s.toEmbed, embedded: s.embedded }, { stored: 1, toEmbed: 1, embedded: 1 }, 'the old vector counts; only the other posting is embedded');
  assert.deepEqual(embedder.calls.map((c) => c.texts), [['a second posting']]);
  assert.deepEqual(db.prepare('SELECT DISTINCT recipe FROM chunk_vectors').all().map((r) => r.recipe), ['c3000-title-doc-v1']);
  assert.equal(db.prepare('SELECT tokens FROM chunk_vectors WHERE hash = ?').get(chunkHash('Sales', 'alpha line\nbeta line')).tokens, 7, 'and it is the old row, not a new one');
  db.close();
});

t('the 20% question is asked about a COMPLETED set only: an interrupted run is resumed without it, so is the full run after a --limit test; the line says what to run (found in a second review)', async () => {
  const RESUME = 'node vectors/build.mjs --db /scratch/beta.sqlite --chunk-chars 200';
  const db = jobsDb(only(12));
  const real = createFakeEmbedder();
  const dyingAt = (k) => { let calls = 0; return { ...real, embed: async (items, o) => { if (++calls === k) throw new Error('Vertex answered 503: unavailable'); return real.embed(items, o); } }; };

  // 1. a first run dies in its second window: 4 of 12 chunks are stored
  const lines = [];
  await assert.rejects(buildVectors(db, { ...OPTS, embedder: dyingAt(2), windowChunks: 4, resume: RESUME, log: (l) => lines.push(l) }), /503/);
  assert.match(lines.at(-1), /To continue, run: node vectors\/build\.mjs --db \/scratch\/beta\.sqlite --chunk-chars 200$/);
  assert.equal(setCompleted(db, KEY), false);
  // the plain command resumes it, although 8 of 12 chunks (67%) are still to embed: the set was never completed
  const resumed = await buildVectors(db, { ...OPTS, embedder: real, windowChunks: 4 });
  assert.deepEqual([resumed.stopped, resumed.embedded, resumed.needsConfirmation], [null, 8, false]);
  assert.equal(setCompleted(db, KEY), true, 'the run reached the end of the file: the set is complete');

  // 2. a completed set: a rerun that would embed more than 20% (the text extraction changed) stops and asks, and says how to go ahead
  db.exec("UPDATE jobs SET text = text || ' (revised wording)'");
  const asked = [];
  const callsBefore = real.calls.length;
  const stopped = await buildVectors(db, { ...OPTS, embedder: real, resume: RESUME, log: (l) => asked.push(l) });
  assert.equal(stopped.stopped, 'confirm');
  assert.equal(real.calls.length, callsBefore, 'nothing was sent');
  assert.match(asked.at(-1), /^stopped: this rerun would embed 12 of 12 chunks \(100%, about [\d,]+ tokens = \$[\d.]+\) although 12 vectors of this model and recipe are already stored\. Nothing was sent\. If that is what you expect.*To go ahead, run: node vectors\/build\.mjs --db \/scratch\/beta\.sqlite --chunk-chars 200 --yes$/);
  const dry = await buildVectors(db, { ...OPTS, embedder: real, dryRun: true, log: (l) => asked.push(l) });
  assert.equal(dry.needsConfirmation, true);
  assert.match(asked.at(-1), /a real run would stop and ask for --yes/);

  // 3. with --yes it goes ahead and dies halfway: the set is no longer "completed" (it is being rebuilt), so the plain command resumes it without asking
  await assert.rejects(buildVectors(db, { ...OPTS, embedder: dyingAt(2), windowChunks: 5, yes: true, log: () => {} }), /503/);
  assert.equal(setCompleted(db, KEY), false);
  const again = await buildVectors(db, { ...OPTS, embedder: real, windowChunks: 5 });
  assert.deepEqual([again.stopped, again.embedded], [null, 7], '7 of 12 are still to embed: 58%, and nobody asks');
  assert.equal(setCompleted(db, KEY), true);

  // 4. growth is small: 2 new chunks of 14 are 14%, 5 new chunks of 19 are 26%
  const add = (i) => db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text, ai_restricted) VALUES (?, ?, ?, ?, ?, 0)').run(`${i}`, `https://x.example/${i}`, `https://x.example/${i}`, `title ${i}`, `the only chunk of job number ${i}`);
  for (const i of [13, 14]) add(i);
  assert.equal((await buildVectors(db, { ...OPTS, embedder: real })).stopped, null);
  for (const i of [15, 16, 17, 18, 19]) add(i);
  assert.equal((await buildVectors(db, { ...OPTS, embedder: real })).stopped, 'confirm');
});

t('a --limit run neither asks nor marks a set completed, and does not unmark one that is; so a test run of 100 jobs is followed by the full run without a question (found in a second review)', async () => {
  const db = jobsDb(only(12));
  const embedder = createFakeEmbedder();
  const first = await buildVectors(db, { ...OPTS, embedder, limit: 2 });
  assert.deepEqual([first.stopped, setCompleted(db, KEY)], [null, false], 'a test run is not a build');
  const full = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual([full.stopped, full.embedded, setCompleted(db, KEY)], [null, 10, true], '10 of 12 chunks (83%) after a test run: no question');

  db.exec("UPDATE jobs SET text = text || ' (revised)'");
  const limited = await buildVectors(db, { ...OPTS, embedder, limit: 2 });
  assert.deepEqual([limited.stopped, limited.embedded, setCompleted(db, KEY)], [null, 2, true], 'a --limit run on a completed set goes ahead (it can only touch 2 jobs) and leaves the mark');
  const asked = await buildVectors(db, { ...OPTS, embedder });
  assert.equal(asked.stopped, 'confirm', 'while the rest of the set would still be re-embedded: 10 of 12');
});

t('pruneVectors removes the map rows of deleted jobs and the vectors nothing points to; a dry run only reports; more than 20% of a set needs --yes (found in two reviews)', async () => {
  const db = jobsDb(only(10));
  await buildVectors(db, { ...OPTS, embedder: createFakeEmbedder() });
  db.prepare('DELETE FROM jobs WHERE rowid = 1').run(); // a normal prune: one job of ten is gone
  const lines = [];
  const dry = await pruneVectors(db, { dryRun: true, log: (l) => lines.push(l) });
  assert.deepEqual({ mapRows: dry.mapRows, jobs: dry.jobs, vectors: dry.vectors, needsConfirmation: dry.needsConfirmation }, { mapRows: 1, jobs: 1, vectors: 1, needsConfirmation: false });
  assert.match(lines.at(-1), /^would remove 1 map row of 1 job no longer in jobs and 1 vector that no job points to$/);
  assert.equal(n(db, 'job_chunks'), 10, 'a dry run deletes nothing');
  const small = await pruneVectors(db, { log: (l) => lines.push(l) });
  assert.deepEqual([small.mapRows, small.vectors, small.stopped], [1, 1, undefined]);
  assert.match(lines.at(-1), /^removed 1 map row of 1 job no longer in jobs and 1 vector that no job points to$/);
  assert.deepEqual([n(db, 'job_chunks'), n(db, 'chunk_vectors')], [9, 9]);

  // the wipe: jobs emptied before a clean reload, so that every map row and every vector looks like an orphan
  db.exec('DELETE FROM jobs');
  const msgs = [];
  const dryWipe = await pruneVectors(db, { dryRun: true, log: (l) => msgs.push(l) });
  assert.deepEqual([dryWipe.needsConfirmation, dryWipe.stopped, dryWipe.mapRows], [true, undefined, 9]);
  assert.match(msgs.at(-1), /a real run would stop and ask for --yes/);
  const refused = await pruneVectors(db, { resume: 'node vectors/build.mjs --db /x/beta.sqlite --prune', log: (l) => msgs.push(l) });
  assert.equal(refused.stopped, 'confirm');
  assert.match(msgs.at(-1), /^stopped: this would remove 9 of 9 map rows of recipe c200-title-doc-v1 \(100%, more than 20%\)\. If that is what you expect \(jobs was emptied before a reload\?\).* To go ahead, run: node vectors\/build\.mjs --db \/x\/beta\.sqlite --prune --yes; nothing was removed$/);
  assert.deepEqual([n(db, 'job_chunks'), n(db, 'chunk_vectors')], [9, 9], 'nothing was removed');
  const done = await pruneVectors(db, { yes: true, log: () => {} });
  assert.deepEqual([done.stopped, n(db, 'job_chunks'), n(db, 'chunk_vectors')], [undefined, 0, 0]);
  assert.deepEqual(await pruneVectors(db, { log: () => {} }).then((x) => [x.mapRows, x.jobs, x.vectors, x.stopped]), [0, 0, 0, undefined]);
});

t('rows of sites that bar AI crawlers are not embedded unless includeAiRestricted says so: their text may not go to Google until the owner has decided', async () => {
  const db = jobsDb([['1', 'A', 'a plain posting'], ['2', 'B', 'a restricted posting', { ai_restricted: 1 }], ['3', 'C', 'another plain posting'], ['4', 'D', 'a posting nobody has checked', { ai_restricted: null }]]);
  const embedder = createFakeEmbedder();
  const lines = [];
  const dry = await buildVectors(db, { ...OPTS, embedder, dryRun: true, log: (l) => lines.push(l) });
  assert.deepEqual({ jobs: dry.jobs, skippedRestricted: dry.skippedRestricted }, { jobs: 3, skippedRestricted: 1 });
  assert.match(lines.join('\n'), /skipped 1 row with ai_restricted = 1 .*--include-ai-restricted/);

  const s = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual({ jobs: s.jobs, embedded: s.embedded, skippedRestricted: s.skippedRestricted, jobsIncomplete: s.jobsIncomplete }, { jobs: 3, embedded: 3, skippedRestricted: 1, jobsIncomplete: 0 });
  assert.ok(!embedder.calls.flatMap((c) => c.texts).some((x) => x.includes('restricted posting')), 'its text was never sent');
  assert.equal(mappingOf(db, '4').length, 1, 'a row with no verdict (NULL) is not "restricted"');

  const all = await buildVectors(db, { ...OPTS, embedder, includeAiRestricted: true, yes: true });
  assert.deepEqual({ jobs: all.jobs, embedded: all.embedded, skippedRestricted: all.skippedRestricted }, { jobs: 4, embedded: 1, skippedRestricted: 0 });
  assert.equal(mappingOf(db, '2').length, 1);

  const db2 = jobsDb([['1', 'R', 'restricted', { ai_restricted: 1 }], ...only(3).map(([id, ...rest]) => [`${Number(id) + 1}`, ...rest])]);
  assert.equal((await buildVectors(db2, { ...OPTS, embedder: createFakeEmbedder(), limit: 2 })).jobs, 2, 'a skipped row does not use up the limit');
});

t('maps are written for EVERY row, restricted ones included; only the embedding skips them: found in a second review: the map of a row that became restricted stayed on its old text', async () => {
  const db = jobsDb([['1', 'A', THREE], ['2', 'B', 'a restricted posting that must not be sent', { ai_restricted: 1 }], ['3', 'C', 'another posting']]);
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual([mappingOf(db, '1').length, mappingOf(db, '2').length, mappingOf(db, '3').length], [2, 1, 1], 'the restricted row has a map as well');
  assert.deepEqual(mappingOf(db, '2'), chunksOf('B', 'a restricted posting that must not be sent'));
  assert.ok(!embedder.calls.flatMap((c) => c.texts).some((x) => x.includes('restricted posting')), 'but its text was not sent');
  assert.deepEqual({ jobsMapped: s.jobsMapped, jobsIncomplete: s.jobsIncomplete }, { jobsMapped: 3, jobsIncomplete: 0 }, 'and it is not an incomplete job of this run');

  // it was embedded once (a run with the flag); then its text changes while the flag is off: the map must follow the new text
  await buildVectors(db, { ...OPTS, embedder, includeAiRestricted: true, yes: true });
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 3);
  const rewritten = 'a completely rewritten text of the restricted posting, longer than the one before it was';
  db.prepare("UPDATE jobs SET text = ? WHERE hojin_bango = '2'").run(rewritten);
  await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual(mappingOf(db, '2'), chunksOf('B', rewritten), 'its map is that of the new text');
  assert.equal(embedder.calls.flatMap((c) => c.texts).includes(rewritten), false, 'the new text was not sent either');
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 2, 'and the job is out of the search until its new chunk has a vector');

  // --limit: the restricted rows inside the range the run walked get their maps, the rows after the cut do not
  const db2 = jobsDb([['1', 'A', 'first posting'], ['2', 'B', 'restricted, before the cut', { ai_restricted: 1 }], ['3', 'C', 'second posting'], ['4', 'D', 'restricted, after the cut', { ai_restricted: 1 }], ['5', 'E', 'third posting']]);
  await buildVectors(db2, { ...OPTS, embedder: createFakeEmbedder(), limit: 2 });
  assert.deepEqual(['1', '2', '3', '4', '5'].map((id) => mappingOf(db2, id).length), [1, 1, 1, 0, 0]);
});

t('what a run reports is about its scope: jobs beyond --limit, and rows left out on purpose, are not "incomplete", and the exit code follows: found in a second review', async () => {
  const file = tmpFile();
  jobsDb([...only(5), ['6', 'last', 'REFUSEME the last posting'], ['7', 'R', 'restricted posting', { ai_restricted: 1 }]], file).close();
  const refusing = createFakeEmbedder({ refuse: (it) => it.text.includes('REFUSEME') });
  const io = { log: () => {}, err: () => {}, embedder: refusing };
  const main200 = (...args) => main(['--db', file, '--chunk-chars', '200', ...args], io);

  assert.equal(await main200(), 1, 'the whole file: one chunk is refused, so one job (6) is incomplete; the restricted row (7) is no concern of this run');
  assert.equal(await main200('--limit', '1'), 0, 'a run that looked at job 1 only: job 6 is out of its scope');
  assert.equal(await main200('--limit', '5'), 0);
  assert.equal(await main200('--limit', '6'), 1, 'job 6 is the sixth: now it is in scope');

  const db = new DatabaseSync(file);
  const lib = (extra) => buildVectors(db, { ...OPTS, embedder: refusing, yes: true, ...extra }); // yes: the flag run embeds 2 of 7 chunks, 28%
  assert.equal((await lib({})).jobsIncomplete, 1, 'job 6');
  assert.equal((await lib({ limit: 1 })).jobsIncomplete, 0);
  assert.equal((await lib({ includeAiRestricted: true })).jobsIncomplete, 1, 'the restricted row is in scope now and gets its vector; job 6 is still refused');
  assert.equal(n(db, "job_chunks c JOIN chunk_vectors v ON v.hash = c.hash AND v.recipe = c.recipe WHERE c.hojin_bango = '7'"), 1, 'and it has it');
  db.close();
});

// --- --where: the operator's condition on jobs. A posting outside it is skipped exactly like a restricted row (a map, no vector, not "incomplete").

t('--where leaves the postings outside the condition out like restricted rows: they get maps, nothing of them is sent, they are not incomplete; a run without it embeds them without a question', async () => {
  // 6 postings: 2 and 4 are flagged part-time only, 5 is flagged "not", 1, 3 and 6 have no row in job_fields (NOT EXISTS keeps them)
  const db = withFields(jobsDb(only(6)), { partTime: ['2', '4'], notPartTime: ['5'] });
  const embedder = createFakeEmbedder();
  const lines = [];

  const dry = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME, dryRun: true, log: (l) => lines.push(l) });
  assert.deepEqual({ jobs: dry.jobs, chunks: dry.chunks, toEmbed: dry.toEmbed, skippedByWhere: dry.skippedByWhere, skippedRestricted: dry.skippedRestricted }, { jobs: 4, chunks: 4, toEmbed: 4, skippedByWhere: 2, skippedRestricted: 0 });
  assert.match(lines.join('\n'), /skipped 2 postings outside the --where condition \(their text is not sent anywhere; a run without --where, or with a wider condition, embeds them\)/);
  assert.equal(embedder.calls.length, 0, 'a dry run asks nobody');
  assert.equal(hasVectorTables(db), false, 'and writes nothing');

  const s = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME });
  assert.deepEqual({ embedded: s.embedded, jobsMapped: s.jobsMapped, jobsIncomplete: s.jobsIncomplete, failed: s.failed, stopped: s.stopped }, { embedded: 4, jobsMapped: 6, jobsIncomplete: 0, failed: [], stopped: null });
  const sent = embedder.calls.flatMap((c) => c.texts);
  assert.equal(sent.length, 4);
  assert.ok(!sent.some((x) => x.includes('job number 2') || x.includes('job number 4')), 'the text of a posting outside the condition is never sent');
  assert.deepEqual(mappingOf(db, '2'), chunksOf('title 2', 'the only chunk of job number 2'), 'but it has its map');
  assert.deepEqual(['1', '2', '3', '4', '5', '6'].map((id) => mappingOf(db, id).length), [1, 1, 1, 1, 1, 1]);
  assert.equal(setCompleted(db, KEY), false, 'a build that left postings out is not a completed build of the set');
  assert.deepEqual(loadVectorIndex(db, KEY).size, { jobs: 4, chunks: 4, vectors: 4, incompleteJobs: 2 }, 'search serves the four embedded postings; the other two wait for a vector like restricted rows do');

  // later, without the flag: the two left out are 2 of 6 chunks (33%), above the 20% line, but the set never completed, so nobody asks
  const rest = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual({ stopped: rest.stopped, needsConfirmation: rest.needsConfirmation, embedded: rest.embedded, jobsIncomplete: rest.jobsIncomplete, skippedByWhere: rest.skippedByWhere }, { stopped: null, needsConfirmation: false, embedded: 2, jobsIncomplete: 0, skippedByWhere: 0 });
  assert.equal(setCompleted(db, KEY), true, 'and the run that left nothing out completes the set');
  assert.equal(loadVectorIndex(db, KEY).size.jobs, 6);
});

t('a set built with a condition and then widened is not blocked by the 20% question and not marked by a run that left something out: narrow, wider, then everything', async () => {
  const db = jobsDb(only(10));
  const embedder = createFakeEmbedder();
  const step = (where) => buildVectors(db, { ...OPTS, embedder, where });

  const narrow = await step('jobs.rowid > 6'); // postings 7-10
  assert.deepEqual({ embedded: narrow.embedded, skippedByWhere: narrow.skippedByWhere, stopped: narrow.stopped, marked: setCompleted(db, KEY) }, { embedded: 4, skippedByWhere: 6, stopped: null, marked: false });
  const wider = await step('jobs.rowid > 3'); // 3 new chunks of 7 (43%)
  assert.deepEqual({ embedded: wider.embedded, skippedByWhere: wider.skippedByWhere, stopped: wider.stopped, marked: setCompleted(db, KEY) }, { embedded: 3, skippedByWhere: 3, stopped: null, marked: false });
  const all = await step('1 = 1'); // a condition that leaves nothing out is a full run; 3 new chunks of 10 (30%)
  assert.deepEqual({ embedded: all.embedded, skippedByWhere: all.skippedByWhere, stopped: all.stopped, marked: setCompleted(db, KEY) }, { embedded: 3, skippedByWhere: 0, stopped: null, marked: true });

  const again = await step('jobs.rowid > 6'); // the set is complete now: a narrow run neither clears the mark nor asks about the nothing it has to do
  assert.deepEqual({ embedded: again.embedded, stopped: again.stopped, marked: setCompleted(db, KEY) }, { embedded: 0, stopped: null, marked: true });
});

t('on a COMPLETED set a run with --where asks about a rebuild like any other run, and neither clears nor sets the mark', async () => {
  const db = withFields(jobsDb(only(10)), { partTime: ['8', '9', '10'] });
  const real = createFakeEmbedder();
  const markDuringRuns = [];
  const embedder = { ...real, embed: async (items, o) => { markDuringRuns.push(setCompleted(db, KEY)); return real.embed(items, o); } };
  await buildVectors(db, { ...OPTS, embedder });
  assert.equal(setCompleted(db, KEY), true);

  db.exec("UPDATE jobs SET text = text || ' (revised wording)'"); // the extraction changed: every chunk is new
  markDuringRuns.length = 0;
  const calls = real.calls.length;
  const asked = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME });
  assert.equal(asked.stopped, 'confirm', 'its 7 chunks would all be embedded again');
  assert.equal(real.calls.length, calls, 'nothing was sent');
  assert.equal(setCompleted(db, KEY), true);

  const go = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME, yes: true });
  assert.deepEqual([go.stopped, go.embedded, setCompleted(db, KEY)], [null, 7, true]);
  assert.deepEqual([...new Set(markDuringRuns)], [true], 'the mark stayed while it ran (a full run takes it away until it reaches the end)');

  // the 3 postings it left out still hold their old vectors: 3 of 10 chunks (30%) are new for a plain run, and the set is still the completed one
  const rest = await buildVectors(db, { ...OPTS, embedder });
  assert.equal(rest.stopped, 'confirm');
});

t('a condition that cannot run fails with a clear message before anything is written or sent, in a dry run too; an empty one is not "no condition"', async () => {
  const db = jobsDb(only(3)); // no job_fields table
  const embedder = createFakeEmbedder();
  for (const dryRun of [false, true]) {
    await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME, dryRun }), /the --where condition does not run on the jobs table: no such table: job_fields\. Nothing was sent or written/);
    await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: 'jobs.rowid >', dryRun }), /the --where condition does not run on the jobs table: .*syntax error/);
    await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: 'no_such_column = 1', dryRun }), /no such column: no_such_column/);
  }
  for (const empty of ['', '  \n ']) await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: empty }), /--where needs a condition/);
  await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: 42 }), /--where must be a string of SQL/);
  assert.equal(embedder.calls.length, 0);
  assert.equal(hasVectorTables(db), false, 'no table was made');

  // a comment at the end of the condition is fine; a condition that selects nothing leaves everything out
  const none = await buildVectors(db, { ...OPTS, embedder, where: '0 -- nothing at all', dryRun: true });
  assert.deepEqual([none.jobs, none.skippedByWhere], [0, 3]);

  // it fails before the write that comes first in a real run: the upgrade of vector tables of the first version
  db.exec(`CREATE TABLE chunk_vectors (hash TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, vec BLOB NOT NULL, tokens INTEGER, PRIMARY KEY (hash, model, dim));
    CREATE TABLE job_chunks (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, chunk_idx INTEGER NOT NULL, start_char INTEGER NOT NULL, end_char INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, chunk_idx));`);
  await assert.rejects(buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME }), /no such table: job_fields/);
  assert.equal(vectorSchema(db), 'old', 'the old tables were not migrated by a run that never got going');
  assert.equal(embedder.calls.length, 0);

});

t('--limit counts the postings that are embedded: those outside the condition do not use it up, and only the range the run walked gets maps', async () => {
  const db = withFields(jobsDb(only(6)), { partTime: ['2', '3'] });
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME, limit: 2 });
  assert.deepEqual({ jobs: s.jobs, embedded: s.embedded, jobsMapped: s.jobsMapped, skippedByWhere: s.skippedByWhere, jobsIncomplete: s.jobsIncomplete }, { jobs: 2, embedded: 2, jobsMapped: 4, skippedByWhere: 2, jobsIncomplete: 0 });
  assert.deepEqual(['1', '2', '3', '4', '5', '6'].map((id) => mappingOf(db, id).length), [1, 1, 1, 1, 0, 0], 'postings 1-4 were walked (2 and 3 skipped), 5 and 6 were not');
  assert.equal(setCompleted(db, KEY), false);
});

// The postings the operator has taken out of service (mcp/exclusions.mjs: the table job_exclusions of the main file): ids -> the table, with those rows
const excludeIds = (db, ids) => {
  db.exec('CREATE TABLE job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
  for (const id of ids) db.prepare("INSERT INTO job_exclusions VALUES (?, ?, 'robots_opt_out', '2026-10-16T00:00:00.000Z')").run(id, `https://x.example/${id}`);
};

t('postings of job_exclusions are never embedded, whatever the flags say: their text goes nowhere, they are counted as excluded (job_exclusions), they are not "incomplete", and they do not make the run partial', async () => {
  const jobs = [['1', 'A', 'a plain posting'], ['2', 'B', 'an excluded posting'], ['3', 'C', 'another plain posting'], ['4', 'D', 'an excluded and restricted posting', { ai_restricted: 1 }], ['5', 'E', 'a restricted posting', { ai_restricted: 1 }]];
  const db = jobsDb(jobs);
  excludeIds(db, ['2', '4']);
  const embedder = createFakeEmbedder();
  const lines = [];
  const dry = await buildVectors(db, { ...OPTS, embedder, dryRun: true, log: (l) => lines.push(l) });
  assert.deepEqual({ jobs: dry.jobs, skippedRestricted: dry.skippedRestricted, skippedExcluded: dry.skippedExcluded }, { jobs: 2, skippedRestricted: 2, skippedExcluded: 2 });
  assert.match(lines.join('\n'), /excluded \(job_exclusions\): 2 postings are not embedded, their text is not sent anywhere/);

  const s = await buildVectors(db, { ...OPTS, embedder });
  assert.deepEqual({ jobs: s.jobs, embedded: s.embedded, skippedExcluded: s.skippedExcluded, jobsIncomplete: s.jobsIncomplete }, { jobs: 2, embedded: 2, skippedExcluded: 2, jobsIncomplete: 0 });
  assert.equal(setCompleted(db, KEY), true, 'a posting that is out of service is not a posting left out of the set: the run completed it');
  const sent = () => embedder.calls.flatMap((c) => c.texts).filter((x) => /excluded/.test(x));
  assert.deepEqual(sent(), [], 'the text of an excluded posting was never sent');

  const all = await buildVectors(db, { ...OPTS, embedder, includeAiRestricted: true, yes: true });
  assert.deepEqual({ jobs: all.jobs, embedded: all.embedded, skippedRestricted: all.skippedRestricted, skippedExcluded: all.skippedExcluded, jobsIncomplete: all.jobsIncomplete }, { jobs: 3, embedded: 1, skippedRestricted: 0, skippedExcluded: 2, jobsIncomplete: 0 });
  assert.deepEqual(sent(), [], 'with --include-ai-restricted too, the excluded and restricted posting stays out');
  assert.equal(mappingOf(db, '2').length, 1, 'the map is written for it as for every posting (it holds ranges and hashes, no text)');
  assert.equal(n(db, 'chunk_vectors'), 3, 'one vector for each of the three postings that were embedded');

  // a file without the table, and a table that cannot be read (a server that does not know what to leave out must not send)
  const plain = jobsDb(jobs);
  assert.equal((await buildVectors(plain, { ...OPTS, embedder: createFakeEmbedder(), dryRun: true })).skippedExcluded, 0);
  const broken = jobsDb(jobs);
  broken.exec('CREATE TABLE job_exclusions (hojin_bango TEXT, reason TEXT)');
  await assert.rejects(buildVectors(broken, { ...OPTS, embedder: createFakeEmbedder(), dryRun: true }), /table job_exclusions has no column final_url/);
});

t('--where and --include-ai-restricted: a restricted row inside the condition is embedded only with the flag, one outside it never; each row is counted under one reason', async () => {
  const jobs = [['1', 'A', 'plain posting inside'], ['2', 'B', 'restricted posting inside', { ai_restricted: 1 }], ['3', 'C', 'plain posting outside'], ['4', 'D', 'restricted posting outside', { ai_restricted: 1 }]];
  const make = () => withFields(jobsDb(jobs), { partTime: ['3', '4'] });
  const count = async (extra) => { const s = await buildVectors(make(), { ...OPTS, embedder: createFakeEmbedder(), where: NOT_PART_TIME, dryRun: true, ...extra }); return { jobs: s.jobs, skippedRestricted: s.skippedRestricted, skippedByWhere: s.skippedByWhere }; };
  assert.deepEqual(await count({}), { jobs: 1, skippedRestricted: 2, skippedByWhere: 1 }, 'rows 2 and 4 are restricted; of the others only 3 is outside the condition');
  assert.deepEqual(await count({ includeAiRestricted: true }), { jobs: 2, skippedRestricted: 0, skippedByWhere: 2 });

  const db = make();
  const embedder = createFakeEmbedder();
  const s = await buildVectors(db, { ...OPTS, embedder, where: NOT_PART_TIME, includeAiRestricted: true });
  assert.deepEqual(embedder.calls.flatMap((c) => c.texts).sort(), ['plain posting inside', 'restricted posting inside']);
  assert.deepEqual({ embedded: s.embedded, jobsMapped: s.jobsMapped, jobsIncomplete: s.jobsIncomplete }, { embedded: 2, jobsMapped: 4, jobsIncomplete: 0 });
});

t('a posting that appears while a run with --where is going is not in the condition\'s snapshot: it is left for the next run, and the set is not marked completed by this one', async () => {
  const db = jobsDb(only(3));
  const real = createFakeEmbedder();
  let added = false;
  const embedder = { ...real, embed: async (items, o) => {
    if (!added) { // a loader adds a posting while the first window is out
      added = true;
      db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, title, text, ai_restricted) VALUES ('4', 'https://x.example/4', 'https://x.example/4', 'title 4', 'the only chunk of job number 4', 0)").run();
    }
    return real.embed(items, o);
  } };
  const s = await buildVectors(db, { ...OPTS, embedder, where: 'jobs.rowid >= 1', windowChunks: 1 });
  assert.deepEqual({ embedded: s.embedded, jobsIncomplete: s.jobsIncomplete, marked: setCompleted(db, KEY) }, { embedded: 3, jobsIncomplete: 0, marked: false }, 'the new posting was left out, so the run was not a full one');
  assert.equal(mappingOf(db, '4').length, 0);

  const next = await buildVectors(db, { ...OPTS, embedder: real }); // 1 new chunk of 4 (25%): the set never completed, nobody asks
  assert.deepEqual({ stopped: next.stopped, embedded: next.embedded, marked: setCompleted(db, KEY) }, { stopped: null, embedded: 1, marked: true });
});

// --- the command line: main(argv, {embedder, log, err}) -> the exit code (0 done, 1 some chunk was refused or a job is incomplete, 2 usage or error, 3 stopped before or while spending)

t('the build command: --dry-run is read-only, a run fills the tables, --max-usd stops with exit 3, a missing or mistyped --db is a usage error (2)', async () => {
  const file = tmpFile();
  jobsDb(SAMPLE, file).close();
  const out = [], err = [];
  const io = { log: (l) => out.push(l), err: (l) => err.push(l) };
  const embedder = createFakeEmbedder();

  assert.equal(await main(['--db', file, '--dry-run', '--chunk-chars', '200'], { ...io, embedder }), 0);
  assert.match(out.join('\n'), /jobs 3 .*chunks 4 .*unique 3/);
  assert.equal(embedder.calls.length, 0);
  assert.equal(hasVectorTables(new DatabaseSync(file, { readOnly: true })), false);

  assert.equal(await main(['--db', file, '--max-usd', '1e-9', '--chunk-chars', '200'], { ...io, embedder }), 3);
  assert.equal(embedder.calls.length, 0);

  out.length = 0;
  assert.equal(await main(['--db', file, '--chunk-chars', '200', '--limit', '2'], { ...io, embedder }), 0);
  assert.match(out.join('\n'), /done: embedded 3 chunks .* billed [\d,]+ tokens = \$[\d.]+ .* jobs mapped 2/);
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(n(db, 'job_chunks WHERE recipe = ?', RECIPE), 3, 'two jobs: one chunk and two chunks');

  assert.equal(await main([], { ...io, embedder }), 2);
  assert.match(err.join('\n'), /--db/);
  assert.equal(await main(['--db', file, '--bogus'], { ...io, embedder }), 2);
  const typo = join(tmpdir(), 'vec-no-such-dir', 'typo.sqlite');
  assert.equal(await main(['--db', typo], { ...io, embedder }), 2);
  assert.match(err.join('\n'), /does not exist/);
  assert.equal(existsSync(typo), false, 'a mistyped path must not create an empty database');
  assert.equal(await main(['--db', file, '--chunk-chars', '100'], { ...io, embedder }), 2);
  assert.match(err.join('\n'), /--chunk-chars must be at least 200/);
});

t('the build command: --yes, --prune, --include-ai-restricted, --no-title, and --fake only under a fake- model name (found in two reviews)', async () => {
  const file = tmpFile();
  jobsDb([...only(12), ['99', 'R', 'restricted text of some site', { ai_restricted: 1 }]], file).close();
  const out = [], err = [];
  const io = { log: (l) => out.push(l), err: (l) => err.push(l) };
  const run = (...args) => main(['--db', file, '--chunk-chars', '200', ...args], io);
  const peek = (fn) => { const d = new DatabaseSync(file, { readOnly: true }); try { return fn(d); } finally { d.close(); } };
  const tables = () => peek((d) => d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('chunk_vectors', 'job_chunks')").get().n);

  // --fake: a real model's name is refused, from the flag and from the environment, and nothing is created
  assert.equal(await run('--fake', '--model', 'gemini-embedding-001'), 2);
  assert.match(err.join('\n'), /--fake .*"fake-"/);
  process.env.VECTORS_MODEL = 'gemini-embedding-001';
  try { assert.equal(await run('--fake'), 2); } finally { delete process.env.VECTORS_MODEL; }
  assert.equal(tables(), 0, 'no table was made by a refused run');

  // a --limit test run, then the full run: no question (the test run did not complete the set); the restricted row gets a map and no vector
  assert.equal(await run('--fake', '--limit', '2'), 0);
  assert.match(out.join('\n'), /model fake-hash, 64 dimensions, recipe c200-title-doc-v1/);
  assert.equal(await run('--fake'), 0);
  assert.match(out.join('\n'), /skipped 1 row with ai_restricted = 1/);
  assert.equal(peek((d) => n(d, "job_chunks WHERE hojin_bango = '99'")), 1);
  assert.equal(peek((d) => n(d, "job_chunks c JOIN chunk_vectors v ON v.hash = c.hash AND v.recipe = c.recipe WHERE c.hojin_bango = '99'")), 0);

  // the set is complete now: a changed text extraction (5 of 12 chunks are new, 42%) asks, and the line says what to run
  const w = new DatabaseSync(file);
  w.exec("UPDATE jobs SET text = text || ' (revised)' WHERE rowid <= 5");
  w.close();
  assert.equal(await run('--fake'), 3);
  assert.match(out.at(-1), new RegExp(`To go ahead, run: node vectors/build\\.mjs --db ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --chunk-chars 200 --fake --yes$`));
  assert.equal(await run('--fake', '--yes'), 0);
  assert.equal(await run('--fake', '--include-ai-restricted'), 0);
  assert.equal(await run('--fake', '--no-title'), 0, 'a new recipe has no vectors yet: nothing to ask about');
  assert.deepEqual(peek((d) => d.prepare('SELECT DISTINCT recipe FROM job_chunks ORDER BY 1').all().map((r) => r.recipe)), ['c200-notitle-doc-v1', 'c200-title-doc-v1']);

  // --prune: jobs 1 and 2 are gone; the 5 reworded texts left 5 old vectors; so 7 of the 18 vectors of the title set (39%) would go: that needs --yes
  const w2 = new DatabaseSync(file);
  w2.exec('DELETE FROM jobs WHERE rowid <= 2');
  w2.close();
  out.length = 0;
  assert.equal(await run('--prune', '--dry-run'), 0);
  assert.match(out.join('\n'), /would remove 4 map rows of 2 jobs no longer in jobs and 9 vectors that no job points to/);
  assert.match(out.join('\n'), /a real run would stop and ask for --yes/);
  assert.equal(await run('--prune'), 3);
  assert.match(out.at(-1), /^stopped: this would remove 7 of 18 vectors of fake-hash, 64 dimensions, recipe c200-title-doc-v1 \(39%, more than 20%\)/);
  assert.equal(peek((d) => n(d, 'chunk_vectors')), 30, 'nothing was removed (18 + 12: the --no-title run left the restricted row out)');
  assert.equal(await run('--prune', '--yes'), 0);
  assert.match(out.join('\n'), /removed 4 map rows of 2 jobs no longer in jobs and 9 vectors that no job points to/);
  assert.equal(await run('--prune'), 0);
  assert.match(out.at(-1), /removed 0 map rows of 0 jobs no longer in jobs and 0 vectors/);
});

t('the build command: --where reaches the build, a condition that cannot run is a usage error (2) before anything is created, the stop line quotes it so it can be pasted, --prune refuses it, and --help calls it operator-only raw SQL', async () => {
  const file = tmpFile();
  withFields(jobsDb(only(10), file), { partTime: ['8', '9', '10'] }).close();
  const out = [], err = [];
  const embedder = createFakeEmbedder();
  const io = { log: (l) => out.push(l), err: (l) => err.push(l), embedder };
  const run = (...args) => main(['--db', file, '--chunk-chars', '200', ...args], io);
  const peek = (fn) => { const d = new DatabaseSync(file, { readOnly: true }); try { return fn(d); } finally { d.close(); } };
  const tables = () => peek((d) => d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('chunk_vectors', 'job_chunks', 'vector_sets')").get().n);

  const help = [];
  assert.equal(await main(['--help'], { log: (l) => help.push(l), err: () => {} }), 0);
  assert.match(help.join('\n'), /--where "<SQL>"\s+OPERATOR-ONLY/);
  assert.match(help.join('\n'), /raw SQL/);
  assert.match(help.join('\n'), /never .*(user|model|search)/i);

  assert.equal(await run('--dry-run', '--where', NOT_PART_TIME), 0);
  assert.match(out.join('\n'), /skipped 3 postings outside the --where condition/);
  assert.equal(tables(), 0, 'a dry run writes nothing');

  assert.equal(await run('--where', 'NOT EXISTS (SELECT 1 FROM nosuch n WHERE n.x = jobs.hojin_bango)'), 2);
  assert.match(err.join('\n'), /no such table: nosuch/);
  assert.equal(await run('--where', ''), 2, 'an empty condition is a mistake, not "no condition"');
  assert.match(err.join('\n'), /--where needs a condition/);
  assert.equal(await run('--dry-run', '--where', 'oops ('), 2, 'also in a dry run');
  assert.equal(tables(), 0, 'nothing was created');
  assert.equal(embedder.calls.length, 0, 'and nothing was sent');

  out.length = 0;
  assert.equal(await run('--where', NOT_PART_TIME), 0, 'three postings have no vector, and that is no failure');
  assert.match(out.join('\n'), /done: embedded 7 chunks .* jobs mapped 10, incomplete 0/);
  assert.equal(peek((d) => n(d, 'vector_sets')), 0, 'a run that left postings out does not complete the set');
  assert.equal(await run(), 0, 'the rest is 3 of 10 chunks (30%) and nobody asks');
  assert.equal(peek((d) => n(d, 'chunk_vectors')), 10);
  assert.equal(peek((d) => n(d, 'vector_sets')), 1);

  // the set is complete now; the text extraction changes: a conditioned rebuild is asked (exit 3), and the line to run next can be pasted
  const w = new DatabaseSync(file);
  w.exec("UPDATE jobs SET text = text || ' (revised)'");
  w.close();
  out.length = 0;
  assert.equal(await run('--where', NOT_PART_TIME), 3);
  assert.ok(out.at(-1).endsWith(` --where '${NOT_PART_TIME}' --yes`), out.at(-1));
  assert.equal(await run('--where', NOT_PART_TIME, '--yes'), 0);

  const pasted = resumeCommand(['--where', "title LIKE '%x%'"]).slice('node vectors/build.mjs '.length); // a quote inside the condition survives a shell
  const echoed = spawnSync('sh', ['-c', `printf '%s\\n' ${pasted}`], { encoding: 'utf8' });
  assert.deepEqual(echoed.stdout.split('\n').slice(0, 2), ['--where', "title LIKE '%x%'"]);

  assert.equal(await run('--prune', '--where', NOT_PART_TIME), 2, '--prune is about the whole file');
  assert.match(err.join('\n'), /--where does not apply to --prune/);
});

t('the condition is stored nowhere and only build.mjs takes it: the file keeps no trace of the SQL, and neither search.mjs nor match.mjs imports the build', async () => {
  const file = tmpFile();
  withFields(jobsDb(only(4), file), { partTime: ['4'] }).close();
  const marker = 'marker-3f9a41';
  assert.equal(await main(['--db', file, '--chunk-chars', '200', '--where', `${NOT_PART_TIME} /* ${marker} */`], { log: () => {}, err: () => {}, embedder: createFakeEmbedder() }), 0);
  const dir = join(file, '..');
  for (const name of readdirSync(dir)) assert.ok(!readFileSync(join(dir, name)).includes(marker), `${name} has no trace of the condition`);
  for (const name of ['search.mjs', 'match.mjs']) {
    const src = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\bimport\b[^;\n]*['"][^'"]*build\.mjs['"]/, `${name} does not import build.mjs`);
  }
});

t('run as a program, `node vectors/build.mjs --help` prints the usage and exits 0', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./build.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node vectors\/build\.mjs --db <file>/);
  assert.match(r.stdout, /--include-ai-restricted/);
  assert.match(r.stdout, /--yes/);
  assert.match(r.stdout, /--prune/);
});

t('inside the weekly refresh (the runner sets JC_REFRESH_TAG) the build refuses to run without --max-usd, dry run or not: the default of $20 is no cap of the owner; outside it nothing changes', async () => {
  const file = tmpFile();
  jobsDb(SAMPLE, file).close();
  const err = [];
  const io = { log: () => {}, err: (l) => err.push(l), embedder: createFakeEmbedder(), env: { JC_REFRESH_TAG: '1105' } };
  assert.equal(await main(['--db', file, '--chunk-chars', '200'], io), 2);
  assert.match(err.join('\n'), /inside the weekly refresh 1105 \(JC_REFRESH_TAG\) --max-usd is required/);
  assert.equal(await main(['--db', file, '--chunk-chars', '200', '--dry-run'], io), 2, 'the dry run too: the runner gives it what is left of the cap');
  assert.equal(io.embedder.calls.length, 0);
  assert.equal(await main(['--db', file, '--chunk-chars', '200', '--max-usd', '1'], io), 0);
  assert.equal(await main(['--db', file, '--chunk-chars', '200', '--dry-run'], { ...io, env: {} }), 0, 'outside the refresh the default stays');
});
