// Run: node --test mcp/embedder.test.mjs
// The embedder of the server when no provider is named (embedder.mjs, server.mjs): it is taken from the vectors of the file. A file of fake- vectors gets the offline stand-in, so that
// the server answers search_by_meaning with no flag at all; a file of Vertex AI vectors gets the Vertex client, which needs the operator's project (VECTORS_PROJECT or --project:
// there is no default), and without one the server still starts, similar_jobs (which embeds nothing) works, and the tools that would embed refuse, with the variable named in the
// log; a file with no vectors gets the stand-in, which can spend nothing. A scripted far end stands in for Vertex AI and the token sources are spies: no network, no gcloud, no cost.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { makeQueryEmbedder, vectorSetsOf } = await import('./embedder.mjs');
const { embeddingMessage } = await import('./vectors.mjs');
const { DEFAULT_RECIPE } = await import('../vectors/recipe.mjs');
const { DEFAULTS } = await import('../vectors/embed.mjs');
const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));

const tmp = tempDir('jc-embedder');
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir);
// the same postings with their vectors under the name of a Vertex AI model: a file that vectors/build.mjs --project made, as far as the server can tell
const vertexFile = skip ? null : (() => {
  const file = join(tmp.dir, 'vertex.sqlite');
  copyFileSync(fx.path, file);
  const db = new DatabaseSync(file);
  db.exec("UPDATE chunk_vectors SET model = 'gemini-embedding-001'");
  db.close();
  return file;
})();
const bare = skip ? null : await makeFixtureDb(join(tmp.dir, 'bare'), { withVectors: false });
const t = (name, fn) => test(name, { skip }, fn);

const PROFILE = '経理の実務経験が5年あります。月次決算と税務申告を担当してきました。';
const reply = (status, body) => new Response(JSON.stringify(body), { status });
const GOOD = (init) => reply(200, { predictions: JSON.parse(init.body).instances.map((x) => ({ embeddings: { values: Array.from({ length: 64 }, (_, k) => (k === x.content.length % 64 ? 1 : 0.01)), statistics: { token_count: x.content.length } } })) });
const text = (result) => result.content[0].text;

// the services of a file with the embedder the server would make for it: -> {service, embedder, note, logs, asked: the tokens asked for, sent: the requests sent}
async function serve(file, values = {}, env = {}, { fetch } = {}) {
  const asked = [], sent = [], logs = [];
  const { embedder, note } = makeQueryEmbedder(values, env, {
    getToken: async () => { asked.push(1); return 'fake-test-token'; },
    fetch: async (url, init) => { sent.push(url); return (fetch ?? GOOD)(init); },
    sleep: async () => {},
  }, { sets: await vectorSetsOf(file) });
  const service = await openService({ db: file }, { embedder, log: (m) => logs.push(String(m)) });
  after(() => service.close());
  return { service, embedder, note, logs, asked, sent };
}
const firstId = async (service) => JSON.parse(text(await service.tools.search_jobs.handler({ query: '経理' }))).results[0].id;

t('vectorSetsOf reads the vector sets of a file (model, dimension, recipe) without loading a vector; no vector table is none; a file that cannot be read is null', async () => {
  assert.deepEqual(await vectorSetsOf(fx.path), [{ model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE }]);
  assert.deepEqual(await vectorSetsOf(vertexFile), [{ model: 'gemini-embedding-001', dim: 64, recipe: DEFAULT_RECIPE }]);
  assert.deepEqual(await vectorSetsOf(bare.path), []);
  assert.equal(await vectorSetsOf(join(tmp.dir, 'no-such-file.sqlite')), null);
  const two = join(tmp.dir, 'two.sqlite');
  copyFileSync(fx.path, two);
  const db = new DatabaseSync(two);
  db.exec("INSERT INTO chunk_vectors (model, dim, recipe, hash, vec, tokens) SELECT 'gemini-embedding-001', 768, recipe, hash, vec, tokens FROM chunk_vectors WHERE model = 'fake-hash'");
  db.exec("INSERT INTO chunk_vectors (model, dim, recipe, hash, vec, tokens) SELECT model, dim, 'c1500-title-doc-v1', hash, vec, tokens FROM chunk_vectors WHERE model = 'fake-hash'");
  db.close();
  assert.deepEqual(await vectorSetsOf(two), [{ model: 'fake-hash', dim: 64, recipe: 'c1500-title-doc-v1' }, { model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE }, { model: 'gemini-embedding-001', dim: 768, recipe: DEFAULT_RECIPE }]);
});

t('a file of fake- vectors and no flag: the offline stand-in of the file\'s model and dimension, said once at start; search_by_meaning and match_resume answer, and nothing is asked for or sent', async () => {
  const { service, embedder, note, asked, sent } = await serve(fx.path);
  assert.deepEqual([embedder.model, embedder.dim, typeof embedder.calls], ['fake-hash', 64, 'object'], 'the stand-in (it keeps what it was asked)');
  assert.match(note, /^embedding: the offline stand-in \(fake-hash, 64 dimensions\), as the vectors of the file were made: nothing is sent anywhere/);
  const found = JSON.parse(text(await service.tools.search_by_meaning.handler({ request: '経理 月次決算 東京' })));
  assert.ok(found.results.length > 0, 'ranked by the vectors the file holds');
  assert.ok(JSON.parse(text(await service.tools.match_resume.handler({ resume: PROFILE }))).results.length > 0);
  assert.deepEqual([asked.length, sent.length], [0, 0]);
});

t('a file of Vertex AI vectors without VECTORS_PROJECT: the server starts and says what is missing, similar_jobs works, and the tools that would embed refuse with nothing asked for or sent; the log names the variable', async () => {
  const { service, embedder, note, logs, asked, sent } = await serve(vertexFile);
  assert.deepEqual([embedder.model, embedder.dim], ['gemini-embedding-001', 64], 'the model and the dimension of the vectors of the file');
  assert.match(note, /^embedding: Vertex AI gemini-embedding-001 \(64 dimensions\), as the vectors of the file were made; VECTORS_PROJECT is not set \(nor --project\), so search_by_meaning and match_resume cannot embed a request until it is \(similar_jobs works without it\)$/);
  const similar = JSON.parse(text(await service.tools.similar_jobs.handler({ ids: [await firstId(service)], scope: 'any' })));
  assert.ok(similar.results.length > 0, 'similar_jobs averages the stored vectors: no embedding, no project');
  for (const [tool, args] of [['search_by_meaning', { request: '経理 月次決算 東京' }], ['match_resume', { resume: PROFILE }]]) {
    const refused = await service.tools[tool].handler(args);
    assert.equal(refused.isError, true, tool);
    assert.equal(text(refused), embeddingMessage('other', tool), 'the fixed words of a failure that is not the model\'s to fix: it is told to tell the operator');
  }
  assert.match(logs.join('\n'), /embedding failed \(other\): VECTORS_PROJECT is not set \(nor --project\): the vectors are of gemini-embedding-001, which Vertex AI embeds/);
  assert.deepEqual([asked.length, sent.length], [0, 0], 'no token was asked for and nothing was sent');
  assert.deepEqual(embedder.secrets(), [], 'nothing to scrub: no token, no project');
});

t('the live way (a file of Vertex AI vectors, VECTORS_PROJECT set, --token-source metadata): the Vertex client of before, with its model, dimension, region, project, endpoint and the policy of a person waiting, and no note', async () => {
  const { service, embedder, note, asked, sent } = await serve(vertexFile, { 'token-source': 'metadata' }, { VECTORS_PROJECT: 'live-project' });
  assert.equal(note, null);
  assert.deepEqual([embedder.model, embedder.dim, embedder.region, embedder.project], ['gemini-embedding-001', 64, DEFAULTS.region, 'live-project']);
  assert.equal(embedder.endpoint, `https://${DEFAULTS.region}-aiplatform.googleapis.com/v1/projects/live-project/locations/${DEFAULTS.region}/publishers/google/models/gemini-embedding-001:predict`);
  const found = JSON.parse(text(await service.tools.search_by_meaning.handler({ request: '経理 月次決算 東京' })));
  assert.ok(found.results.length > 0);
  assert.deepEqual(sent, [embedder.endpoint], 'one request, to the endpoint of the project');
  assert.equal(asked.length, 1);
  assert.deepEqual(embedder.secrets(), ['fake-test-token', 'live-project'], 'what the log scrubs: the token and the project');
  // and the same with the model and the dimension named, as cloudrun.mjs could: the file is not needed then
  const named = makeQueryEmbedder({ model: 'gemini-embedding-001', dim: '768', 'token-source': 'metadata' }, { VECTORS_PROJECT: 'live-project' }, { getToken: async () => 'fake-token-x' });
  assert.deepEqual([named.embedder.model, named.embedder.dim, named.embedder.project, named.note], ['gemini-embedding-001', 768, 'live-project', null]);
});

t('a file with no vectors and no flag: the stand-in, which can spend nothing, and the meaning tools say that the file has no vectors', async () => {
  const { service, embedder, note, asked, sent } = await serve(bare.path, {}, { VECTORS_PROJECT: 'p' });
  assert.deepEqual([embedder.model, embedder.dim, note], ['fake-hash', 64, null]);
  const refused = await service.tools.search_by_meaning.handler({ request: '経理' });
  assert.match(text(refused), /^search_by_meaning is not available: this database has no vectors of fake-hash \(64 dimensions, recipe c\d+-title-doc-v\d+\); it has no vectors at all\./);
  assert.deepEqual([asked.length, sent.length], [0, 0]);
});

t('--fake is still the stand-in whatever the file holds, and a fake- model named without it is the stand-in too; Vertex AI named with a fake- model is taken at its word (the tests of the client do that)', async () => {
  const sets = await vectorSetsOf(vertexFile);
  assert.deepEqual([makeQueryEmbedder({ fake: true }, {}, {}, { sets }).embedder.model, makeQueryEmbedder({ fake: true }, {}, {}, { sets }).note], ['fake-hash', null], 'named: nothing to say');
  const byModel = makeQueryEmbedder({ model: 'fake-hash', dim: '64' }, {}, {}, { sets });
  assert.deepEqual([byModel.embedder.model, typeof byModel.embedder.calls], ['fake-hash', 'object']);
  assert.match(byModel.note, /^embedding: the offline stand-in \(fake-hash, 64 dimensions\), as the model named \(--model or VECTORS_MODEL\) is: nothing is sent anywhere/);
  const vertex = makeQueryEmbedder({ provider: 'vertex', model: 'fake-hash', dim: '64', project: 'p' }, {}, { getToken: async () => 'fake-token-x' }, { sets });
  assert.equal(vertex.embedder.endpoint, `https://${DEFAULTS.region}-aiplatform.googleapis.com/v1/projects/p/locations/${DEFAULTS.region}/publishers/google/models/fake-hash:predict`);
  assert.throws(() => makeQueryEmbedder({}, {}, {}, { sets: [{ model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE }, { model: 'fake-b', dim: 64, recipe: DEFAULT_RECIPE }] }), /--model and --dim/);
});

// ---- the command line ------------------------------------------------------------------------------------------------------------------------------------------------------------
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JC_MCP_') && !name.startsWith('VECTORS_')));
const SECRET = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
function start(file, args = [], env = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER, '--db', file, '--http', '0', ...args], { env: { ...cleanEnv, JC_MCP_TOKEN: SECRET, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  after(() => child.kill('SIGKILL'));
  const port = async () => { for (let i = 0; i < 400; i++) { const m = /listening on 127\.0\.0\.1:(\d+)/.exec(stderr.join('')); if (m) return Number(m[1]); if (child.exitCode !== null) break; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`no port in:\n${stderr.join('')}`); };
  const stop = async () => { child.kill('SIGTERM'); await exited; };
  return { stderr: () => stderr.join(''), port, stop };
}
async function callTool(port, name, args) {
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const client = new Client({ name: 'embedder-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/${SECRET}/mcp`)));
  try { return await client.callTool({ name, arguments: args }); } finally { await client.close(); }
}

t('node server.mjs --db <the fixture> with no embedder flag answers search_by_meaning, with the offline stand-in of the vectors of the file', async () => {
  const server = start(fx.path);
  const port = await server.port();
  const found = await callTool(port, 'search_by_meaning', { request: '経理 月次決算 東京' });
  assert.notEqual(found.isError, true, text(found));
  assert.ok(JSON.parse(text(found)).results.length > 0);
  await server.stop();
  assert.equal((server.stderr().match(/embedding: the offline stand-in \(fake-hash, 64 dimensions\)/g) ?? []).length, 1, server.stderr());
});

t('node server.mjs on a file of Vertex AI vectors: without VECTORS_PROJECT it starts and names the variable once, similar_jobs answers; with it the start says nothing new', async () => {
  const without = start(vertexFile);
  const port = await without.port();
  const id = JSON.parse(text(await callTool(port, 'search_jobs', { query: '経理' }))).results[0].id;
  const similar = await callTool(port, 'similar_jobs', { ids: [id], scope: 'any' });
  assert.notEqual(similar.isError, true, text(similar));
  await without.stop();
  assert.equal((without.stderr().match(/VECTORS_PROJECT is not set \(nor --project\), so search_by_meaning and match_resume cannot embed a request until it is/g) ?? []).length, 1, without.stderr());
  assert.match(without.stderr(), /vector index loaded: \d+ postings/, 'the vectors are loaded all the same');

  const live = start(vertexFile, ['--token-source', 'metadata'], { VECTORS_PROJECT: 'live-project' });
  await live.port();
  await live.stop();
  assert.doesNotMatch(live.stderr(), /embedding:|VECTORS_PROJECT|live-project/, live.stderr());
  assert.match(live.stderr(), /vector index loaded: \d+ postings, \d+ chunks \(gemini-embedding-001, 64 dimensions\)/);
});
