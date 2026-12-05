// Run: node --test vectors/match.test.mjs
// matchJobs: a resume or profile text (Japanese, Chinese, English) -> the closest jobs. Long text is cut into pieces and their vectors averaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { skip, fresh, addJob, unit4 } = await import('./testdb.mjs');
const { buildVectors } = await import('./build.mjs');
const { chunkHash } = await import('./chunk.mjs');
const { createFakeEmbedder } = await import('./fake.mjs');
const { matchJobs } = await import('./match.mjs');
const { loadVectorIndex } = await import('./search.mjs');
const t = (name, fn) => test(name, { skip }, fn);

t('matchJobs embeds the text as a query (no title) and returns the closest jobs with their passages', async () => {
  const db = fresh();
  const insert = db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text, source, ai_restricted) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [id, title, text] of [['1', 'Sales', 'We look for a corporate sales person in Tokyo'], ['2', 'Accounting', 'Monthly closing and tax filing duties'], ['3', 'Engineer', 'Develop web services with TypeScript']]) insert.run(id, `https://x.example/${id}`, `https://x.example/${id}`, title, text, 'hrmos', 0);
  const embedder = createFakeEmbedder();
  await buildVectors(db, { embedder, log: () => {} });

  const index = loadVectorIndex(db, { model: embedder.model, dim: embedder.dim });
  const hits = await matchJobs('corporate sales person', { index, embedder, k: 2 });
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Sales');
  assert.ok(hits[0].score > hits[1].score);
  assert.deepEqual(hits[0].chunk, { index: 0, start: 0, end: 'We look for a corporate sales person in Tokyo'.length, hash: chunkHash('Sales', 'We look for a corporate sales person in Tokyo') });

  const asked = embedder.calls.at(-1);
  assert.equal(asked.task, 'RETRIEVAL_QUERY');
  assert.deepEqual(asked.texts, ['corporate sales person']);
  assert.deepEqual(asked.titles, [null]);
});

// An embedder that answers with the vector we choose for each text, standing in for the model.
const scripted = (vectors, { model = 'm1', dim = 4, fallback = [1, 0, 0, 0] } = {}) => {
  const calls = [];
  return { model, dim, calls, embed: async (items, opts) => { calls.push({ texts: items.map((i) => i.text), task: opts.task }); return items.map((it) => ({ vector: unit4(vectors[it.text] ?? fallback) })); } };
};

t('a text longer than one chunk is cut into pieces and the unit mean of their vectors is the query', async () => {
  const db = fresh();
  addJob(db, '1', 'only alpha', [{ v: [1, 0, 0, 0] }]);
  addJob(db, '2', 'between both', [{ v: [1, 1, 0, 0] }]);
  addJob(db, '3', 'only beta', [{ v: [0, 1, 0, 0] }]);
  const index = loadVectorIndex(db, { model: 'm1', dim: 4 });
  const alpha = Array(30).fill('alpha').join(' '), beta = Array(30).fill('beta').join(' '); // 149 and 119 characters: together over 200, so two pieces
  const embedder = scripted({ [alpha]: [1, 0, 0, 0], [beta]: [0, 1, 0, 0] });

  const hits = await matchJobs(`${alpha}\n${beta}`, { index, embedder, k: 3, chunkChars: 200 });
  assert.deepEqual(embedder.calls, [{ texts: [alpha, beta], task: 'RETRIEVAL_QUERY' }]);
  assert.equal(hits[0].title, 'between both', 'the mean of alpha and beta points between them');
  assert.ok(Math.abs(hits[0].score - 1) < 1e-6);
  assert.ok(Math.abs(hits[1].score - Math.SQRT1_2) < 1e-6 && Math.abs(hits[2].score - Math.SQRT1_2) < 1e-6);
});

t('restricted jobs are out of every match unless filter.aiRestricted says otherwise; where and keys narrow further; an index of another model, or an empty text, is an error (found in a second review)', async () => {
  const db = fresh();
  const best = addJob(db, '1', 'best but restricted', [{ v: [1, 0, 0, 0] }], { ai_restricted: 1 });
  addJob(db, '2', 'allowed', [{ v: [0.8, 0.6, 0, 0] }]);
  const index = loadVectorIndex(db, { model: 'm1', dim: 4 });
  const embedder = scripted({ 'a resume': [1, 0, 0, 0] });
  const titles = async (opts) => (await matchJobs('a resume', { index, embedder, k: 5, ...opts })).map((h) => h.title);

  assert.deepEqual(await titles({}), ['allowed'], 'no filter passed: the default applies');
  assert.deepEqual(await titles({ keys: [best] }), [], 'only keys passed: the default applies');
  assert.deepEqual(await titles({ where: "source = 'hrmos'" }), ['allowed'], 'only where passed: the default applies');
  assert.deepEqual(await titles({ filter: {} }), ['allowed']);
  assert.deepEqual(await titles({ filter: { aiRestricted: true } }), ['best but restricted', 'allowed']);
  assert.deepEqual(await titles({ keys: [best], filter: { aiRestricted: true } }), ['best but restricted']);
  assert.deepEqual(await titles({ k: 1, where: 'ai_restricted = 0' }), ['allowed']);

  await assert.rejects(matchJobs('a resume', { index, embedder: scripted({}, { model: 'other-model' }) }), /vectors of different models cannot be compared/);
  await assert.rejects(matchJobs('a resume', { index, embedder: scripted({}, { dim: 8 }) }), /different models/);
  await assert.rejects(matchJobs('  \n ', { index, embedder }), /nothing to match/);
});

// --- the command line: main(argv, {embedder, log, err}) -> the exit code (0 done, 2 usage or error)
const { main } = await import('./match.mjs');
const { buildVectors: build } = await import('./build.mjs');
const { mkdtempSync, writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { spawnSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');

async function builtFile() {
  const dir = mkdtempSync(join(tmpdir(), 'vec-match-'));
  const file = join(dir, 'beta.sqlite');
  const db = new (await import('./testdb.mjs')).DatabaseSync(file);
  (await import('../mcp/jobs-table.mjs')).createJobsTables(db);
  const insert = db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, title, text, source, ai_restricted) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run('1', 'https://x.example/1', 'https://x.example/1', 'Sales', 'We look for a corporate sales person in Tokyo.\nYou visit existing customers.', 'hrmos', 0);
  insert.run('2', 'https://x.example/2', 'https://x.example/2', 'Accounting', 'Monthly closing and tax filing duties.', 'engage', 1);
  const embedder = createFakeEmbedder();
  await build(db, { embedder, includeAiRestricted: true, log: () => {} }); // job 2 is restricted, and the test wants it embedded
  db.close();
  return { file, dir, embedder };
}

t('the match command prints the closest jobs with their passage; --text-file, --where and --k work; missing input is a usage error', async () => {
  const { file, dir, embedder } = await builtFile();
  const out = [], err = [];
  const io = { log: (l) => out.push(l), err: (l) => err.push(l), embedder };

  assert.equal(await main(['--db', file, '--text', 'corporate sales person in Tokyo'], io), 0);
  const text = out.join('\n');
  assert.match(text, /1\.\s+0\.\d+\s+Sales/);
  assert.match(text, /https:\/\/x\.example\/1/);
  assert.match(text, /We look for a corporate sales person/, 'the passage');
  assert.doesNotMatch(text, /Accounting/, 'the restricted job is not served by default');
  out.length = 0;
  assert.equal(await main(['--db', file, '--text', 'corporate sales person in Tokyo', '--include-ai-restricted'], io), 0);
  assert.ok(out.join('\n').indexOf('Sales') < out.join('\n').indexOf('Accounting'), 'and with the flag it ranks second');

  out.length = 0;
  const resume = join(dir, 'resume.txt');
  writeFileSync(resume, 'Monthly closing and tax filing, five years of experience.');
  assert.equal(await main(['--db', file, '--text-file', resume, '--k', '1'], io), 0);
  assert.doesNotMatch(out.join('\n'), /Accounting/, 'the restricted job (the best match) is not served by default (found in a second review)');
  assert.match(out.join('\n'), /Sales/, 'the best of the others is');
  out.length = 0;
  assert.equal(await main(['--db', file, '--text-file', resume, '--k', '1', '--include-ai-restricted'], io), 0);
  assert.match(out.join('\n'), /Accounting/);
  out.length = 0;
  assert.equal(await main(['--db', file, '--text-file', resume, '--k', '1', '--where', 'ai_restricted = 1'], io), 0);
  assert.match(out.join('\n'), /no job matches/, 'where cannot reach them without the flag either');
  out.length = 0;
  assert.equal(await main(['--db', file, '--text-file', resume, '--k', '1', '--include-ai-restricted', '--where', 'ai_restricted = 1'], io), 0);
  assert.match(out.join('\n'), /Accounting/);
  assert.doesNotMatch(out.join('\n'), /Sales/);

  out.length = 0;
  assert.equal(await main(['--db', file, '--text', 'corporate sales', '--k', '500'], io), 0);
  assert.match(out.join('\n'), /k is limited to 200/);

  err.length = 0;
  assert.equal(await main(['--db', file, '--text', 'x', '--recipe', 'c1500-title-doc-v1'], io), 2);
  assert.match(err.join('\n'), /no vectors of fake-hash at 64 dimensions with recipe c1500-title-doc-v1; this file has: fake-hash, 64 dimensions, recipe c3000-title-doc-v1 \(2 vectors\)/);
  assert.equal(await main(['--db', file, '--text', 'x', '--recipe', 'nonsense'], io), 2);
  assert.match(err.join('\n'), /--recipe nonsense is not a recipe label/);

  assert.equal(await main(['--db', file], io), 2);
  assert.match(err.join('\n'), /--text/);
  assert.equal(await main(['--text', 'x'], io), 2);
  assert.equal(await main(['--db', join(dir, 'typo.sqlite'), '--text', 'x'], io), 2);
  assert.match(err.join('\n'), /does not exist/);
  assert.equal(await main(['--db', file, '--text', 'x', '--text-file', resume], io), 2);
});

t('run as a program, `node vectors/match.mjs --help` prints the usage and exits 0', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./match.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node vectors\/match\.mjs --db <file> --text-file <path>/);
});


t('a text of more than 20,000 characters is refused before anything is sent, and the filter reaches the search: found in a review', async () => {
  const db = fresh();
  addJob(db, '1', 'restricted but best', [{ v: [1, 0, 0, 0] }], { ai_restricted: 1 });
  addJob(db, '2', 'allowed', [{ v: [0.8, 0.6, 0, 0] }]);
  const index = loadVectorIndex(db, { model: 'm1', dim: 4 });
  const embedder = scripted({});

  await assert.rejects(matchJobs('x'.repeat(20_001), { index, embedder }), /20001 characters; at most 20000/);
  await assert.rejects(matchJobs(null, { index, embedder }), TypeError);
  assert.equal(embedder.calls.length, 0, 'nothing was sent');
  assert.ok((await matchJobs('x'.repeat(20_000), { index, embedder })).length, 'exactly 20,000 is accepted');
  assert.equal(embedder.calls.at(-1).texts.length, 7, 'and costs seven pieces of up to 3,000');

  assert.deepEqual((await matchJobs('a resume', { index, embedder, k: 5, filter: {} })).map((h) => h.title), ['allowed'], 'restricted rows are out unless asked for');
  assert.deepEqual((await matchJobs('a resume', { index, embedder, k: 5, filter: { aiRestricted: true } })).map((h) => h.title), ['restricted but best', 'allowed']);
  assert.equal((await matchJobs('a resume', { index, embedder, k: 1e9, filter: { aiRestricted: true } })).length, 2, 'k goes through the same clamp');
  await assert.rejects(matchJobs('a resume', { index, embedder, chunkChars: 1 }), /maxChars must be at least 200/);
});

// ---- the half of matchJobs that turns a text into a query vector, for a caller that does the search itself (and keeps the vector) ----------------------------

t('queryVector embeds a text as a query (no title) and gives its unit vector: one piece as it is, several as their unit mean; the limits of matchJobs hold', async () => {
  const { queryVector } = await import('./match.mjs');
  const alpha = Array(30).fill('alpha').join(' '), beta = Array(30).fill('beta').join(' ');
  const embedder = scripted({ 'one piece': [3, 4, 0, 0], [alpha]: [1, 0, 0, 0], [beta]: [0, 1, 0, 0] });

  const one = await queryVector('one piece', { embedder });
  assert.ok(one instanceof Float32Array);
  assert.ok(Math.abs(one[0] - 0.6) < 1e-6 && Math.abs(one[1] - 0.8) < 1e-6 && one[2] === 0, 'unit length: the vector the embedder gave was [3, 4, 0, 0]');
  assert.deepEqual(embedder.calls, [{ texts: ['one piece'], task: 'RETRIEVAL_QUERY' }]);

  const two = await queryVector(`${alpha}\n${beta}`, { embedder, chunkChars: 200 });
  assert.ok(Math.abs(two[0] - Math.SQRT1_2) < 1e-6 && Math.abs(two[1] - Math.SQRT1_2) < 1e-6, 'the unit mean of the two pieces');
  assert.deepEqual(embedder.calls.at(-1), { texts: [alpha, beta], task: 'RETRIEVAL_QUERY' });

  const before = embedder.calls.length;
  await assert.rejects(queryVector('x'.repeat(20_001), { embedder }), /20001 characters; at most 20000/);
  await assert.rejects(queryVector(null, { embedder }), TypeError);
  await assert.rejects(queryVector('  \n ', { embedder }), /nothing to match/);
  assert.equal(embedder.calls.length, before, 'nothing was sent');
});
