// Run: node --test vectors/config.test.mjs
// The embedder settings of the command lines and of the server: flags, then VECTORS_* variables, then the defaults of the provider; which provider (the offline stand-in or
// Vertex AI) is named, or, for the server, inferred from the vectors of its file; and the rule that a command that writes vectors is told which embedder makes them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { embedderSettings, makeEmbedder } from './config.mjs';
import { FAKE_PREFIX, createFakeEmbedder } from './fake.mjs';
import { DEFAULTS } from './embed.mjs';
import { DEFAULT_RECIPE } from './recipe.mjs';
import { DatabaseSync, skip } from './testdb.mjs';

const picked = (s) => ({ provider: s.provider, model: s.model, dim: s.dim, region: s.region, project: s.project });

test('with no provider named and no file looked at, Vertex AI with its model, dimension and region, and no project; flags beat variables beat defaults', () => {
  const d = embedderSettings({}, {});
  assert.deepEqual(picked(d), { provider: 'vertex', model: 'gemini-embedding-001', dim: 768, region: DEFAULTS.region, project: undefined });
  const e = embedderSettings({ region: 'us-central1' }, { VECTORS_MODEL: 'text-multilingual-embedding-002', VECTORS_DIM: '512', VECTORS_REGION: 'europe-west4', VECTORS_PROJECT: 'p9' });
  assert.deepEqual(picked(e), { provider: 'vertex', model: 'text-multilingual-embedding-002', dim: 512, region: 'us-central1', project: 'p9' });
  assert.equal(embedderSettings({ project: 'p1' }, { VECTORS_PROJECT: 'p9' }).project, 'p1');
  assert.equal(embedderSettings({}, { VECTORS_PROJECT: '' }).project, undefined, 'an empty variable is no project');
});

test('--fake stores only under a model name that starts with "fake-", from a flag or from the environment: found in a review', () => {
  assert.equal(FAKE_PREFIX, 'fake-');
  assert.equal(embedderSettings({ fake: true }, {}).model, 'fake-hash');
  assert.equal(embedderSettings({ fake: true, model: 'fake-b' }, {}).model, 'fake-b');
  assert.equal(embedderSettings({ fake: true }, { VECTORS_DIM: '768' }).dim, 768, 'the dimension is free');
  for (const [values, env] of [
    [{ fake: true, model: 'gemini-embedding-001' }, {}],
    [{ fake: true }, { VECTORS_MODEL: 'gemini-embedding-001' }], // what the reviewer did to show the fault: the variable the A/B setup exports
    [{ fake: true, model: 'text-multilingual-embedding-002' }, {}],
    [{ fake: true, model: 'faker' }, {}],
    [{ provider: 'fake', model: 'gemini-embedding-001' }, {}],
  ]) {
    assert.throws(() => embedderSettings(values, env), /--fake .*"fake-"/, JSON.stringify([values, env]));
  }
  assert.throws(() => createFakeEmbedder({ model: 'gemini-embedding-001' }), /"fake-"/, 'and not through the library either');
  assert.equal(createFakeEmbedder({ model: 'fake-x' }).model, 'fake-x');
});

test('--provider is fake or vertex; --fake is --provider fake, and the two cannot disagree', () => {
  assert.deepEqual(picked(embedderSettings({ provider: 'fake' }, {})), { provider: 'fake', model: 'fake-hash', dim: 64, region: undefined, project: undefined });
  assert.equal(embedderSettings({ provider: 'fake', fake: true }, {}).provider, 'fake');
  assert.deepEqual(picked(embedderSettings({ provider: 'vertex' }, { VECTORS_PROJECT: 'p3' })), { provider: 'vertex', model: 'gemini-embedding-001', dim: 768, region: DEFAULTS.region, project: 'p3' });
  assert.throws(() => embedderSettings({ provider: 'openai' }, {}), /--provider must be fake or vertex, not "openai"/);
  assert.throws(() => embedderSettings({ provider: 'vertex', fake: true }, {}), /--fake is --provider fake: it cannot be given with --provider vertex/);
});

// ---- the server: with no provider named, the vectors of its file say which -----------------------------------------------------------------------------------------------------
const set = (model, dim, recipe = DEFAULT_RECIPE) => ({ model, dim, recipe });

test('the server with no provider named takes the model and the dimension of the vectors of its file, and the provider from the name: fake- is the offline stand-in, any other Vertex AI', () => {
  assert.deepEqual(picked(embedderSettings({}, {}, { sets: [set('fake-hash', 64)] })), { provider: 'fake', model: 'fake-hash', dim: 64, region: undefined, project: undefined });
  assert.equal(embedderSettings({}, {}, { sets: [set('fake-hash', 64)] }).source, 'file');
  assert.deepEqual(picked(embedderSettings({}, {}, { sets: [set('fake-hash', 128)] })), { provider: 'fake', model: 'fake-hash', dim: 128, region: undefined, project: undefined }, 'a build of another dimension');
  assert.deepEqual(picked(embedderSettings({}, { VECTORS_PROJECT: 'live-project' }, { sets: [set('gemini-embedding-001', 768)] })),
    { provider: 'vertex', model: 'gemini-embedding-001', dim: 768, region: DEFAULTS.region, project: 'live-project' }, 'the live service: a file of Vertex vectors and the project of the service');
  assert.deepEqual(picked(embedderSettings({}, {}, { sets: [set('gemini-embedding-001', 768)] })),
    { provider: 'vertex', model: 'gemini-embedding-001', dim: 768, region: DEFAULTS.region, project: undefined }, 'without the project the provider is still Vertex AI: the server says what is missing');
  // a set of another recipe is not one the server can search with (it reads the default recipe): it does not count
  assert.equal(embedderSettings({}, {}, { sets: [set('gemini-embedding-001', 768, 'c1500-title-doc-v1'), set('fake-hash', 64)] }).provider, 'fake');
});

test('a file with no vectors the server can use gets the offline stand-in, which can spend nothing (the meaning tools then say that the file has no vectors)', () => {
  for (const sets of [[], [set('gemini-embedding-001', 768, 'c1500-title-doc-v1')]]) {
    const s = embedderSettings({}, { VECTORS_PROJECT: 'p' }, { sets });
    assert.deepEqual([s.provider, s.model, s.dim, s.source], ['fake', 'fake-hash', 64, 'empty'], JSON.stringify(sets));
  }
});

test('several vector sets: the one of the Vertex default when it is there (as before), the one of the dimension that is given, else the operator names the model', () => {
  const both = [set('fake-hash', 64), set('gemini-embedding-001', 768)];
  assert.deepEqual([embedderSettings({}, {}, { sets: both }).provider, embedderSettings({}, {}, { sets: both }).model], ['vertex', 'gemini-embedding-001']);
  assert.throws(() => embedderSettings({}, {}, { sets: [set('fake-hash', 64), set('fake-hash', 128)] }), /2 sets of vectors \(fake-hash, 64 dimensions; fake-hash, 128 dimensions\).*--model and --dim/);
  assert.deepEqual(picked(embedderSettings({ dim: '128' }, {}, { sets: [set('fake-hash', 64), set('fake-hash', 128)] })), { provider: 'fake', model: 'fake-hash', dim: 128, region: undefined, project: undefined });
  assert.throws(() => embedderSettings({}, {}, { sets: [set('fake-hash', 64), set('fake-b', 64)] }), /2 sets of vectors \(fake-hash, 64 dimensions; fake-b, 64 dimensions\).*--model and --dim/);
});

test('what the operator names is not overruled by the file: --fake, --provider, a model (fake- the stand-in, any other Vertex AI)', () => {
  const vertexFile = { sets: [set('gemini-embedding-001', 768)] };
  assert.deepEqual([embedderSettings({ fake: true }, {}, vertexFile).provider, embedderSettings({ fake: true }, {}, vertexFile).model], ['fake', 'fake-hash']);
  assert.equal(embedderSettings({ fake: true }, {}, vertexFile).source, 'named');
  const byName = embedderSettings({ model: 'fake-hash', dim: '64' }, {}, vertexFile);
  assert.deepEqual([byName.provider, byName.model, byName.dim, byName.source], ['fake', 'fake-hash', 64, 'model']);
  assert.equal(embedderSettings({}, { VECTORS_MODEL: 'fake-hash' }).provider, 'fake');
  const real = embedderSettings({ model: 'text-multilingual-embedding-002' }, {}, { sets: [set('fake-hash', 64)] });
  assert.deepEqual([real.provider, real.dim, real.source], ['vertex', 768, 'model']);
  assert.deepEqual([embedderSettings({ provider: 'vertex', model: 'fake-hash', dim: '64' }, {}).provider, embedderSettings({ provider: 'vertex', model: 'fake-hash', dim: '64' }, {}).model], ['vertex', 'fake-hash'], 'a named provider is taken at its word (the tests of the Vertex client run it over a scripted far end)');
});

// ---- a command that writes vectors: the choice is the operator's ---------------------------------------------------------------------------------------------------------------
test('a command that writes vectors is told which embedder makes them: --fake (or --provider fake), or Vertex AI with a project; with neither it stops, naming both', () => {
  const NONE = /which embedder makes the vectors\? None was named: --fake \(or --provider fake\) for the offline stand-in, .* or Vertex AI with the project that pays for it \(--project or VECTORS_PROJECT\)/;
  for (const [values, env] of [[{}, {}], [{ model: 'fake-hash' }, {}], [{}, { VECTORS_MODEL: 'fake-hash' }], [{ model: 'gemini-embedding-001', dim: '768' }, {}], [{}, { VECTORS_PROJECT: '' }]]) {
    assert.throws(() => makeEmbedder(values, env), NONE, JSON.stringify([values, env]));
  }
  assert.throws(() => makeEmbedder({ provider: 'vertex' }, {}), /--provider vertex needs the Google Cloud project that pays for the embeddings: --project or VECTORS_PROJECT/);
  const fake = makeEmbedder({ fake: true }, { VECTORS_PROJECT: 'p2' });
  assert.deepEqual([fake.model, fake.dim, typeof fake.calls], ['fake-hash', 64, 'object'], 'the flag wins: a project in the environment does not make it Vertex AI');
  assert.equal(makeEmbedder({ provider: 'fake' }, {}).model, 'fake-hash');
  const byFlag = makeEmbedder({ project: 'p1' }, {});
  assert.deepEqual([byFlag.model, byFlag.dim, byFlag.region, byFlag.project], ['gemini-embedding-001', 768, DEFAULTS.region, 'p1']);
  assert.equal(byFlag.endpoint, `https://${DEFAULTS.region}-aiplatform.googleapis.com/v1/projects/p1/locations/${DEFAULTS.region}/publishers/google/models/gemini-embedding-001:predict`);
  assert.equal(makeEmbedder({}, { VECTORS_PROJECT: 'p2' }).project, 'p2');
  assert.equal(makeEmbedder({ provider: 'vertex', project: 'p4', model: 'text-multilingual-embedding-002', dim: '256' }, {}).endpoint, `https://${DEFAULTS.region}-aiplatform.googleapis.com/v1/projects/p4/locations/${DEFAULTS.region}/publishers/google/models/text-multilingual-embedding-002:predict`);
});

test('no project id and no path of a machine in the code or the usage of the embedder settings', async () => {
  const { EMBEDDER_USAGE } = await import('./config.mjs');
  assert.match(EMBEDDER_USAGE, /--provider fake\|vertex/);
  assert.match(EMBEDDER_USAGE, /no default/);
  for (const file of ['./config.mjs', './embed.mjs', './token.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /projects\/[a-z][a-z0-9-]{4,}\d|\/opt\/homebrew|python3\.\d/, file);
  }
});

// ---- the seam of the build command: no choice, no spend ------------------------------------------------------------------------------------------------------------------------
const { main: buildMain } = await import('./build.mjs');
const withoutVectorsEnv = async (fn) => { // build.mjs reads the VECTORS_* variables of the process: none of the shell's may decide these tests
  const saved = Object.fromEntries(['VECTORS_PROJECT', 'VECTORS_MODEL', 'VECTORS_DIM', 'VECTORS_REGION', 'JC_REFRESH_TAG'].map((name) => [name, process.env[name]]));
  for (const name of Object.keys(saved)) delete process.env[name];
  try { return await fn(); } finally { for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value; }
};

test('vectors/build.mjs with no provider choice stops before anything is written or sent: exit 2 and the message; with --project it is Vertex AI (a dry run here: nothing is sent)', { skip }, async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createJobsTables } = await import('../mcp/jobs-table.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'vec-config-'));
  try {
    const file = join(dir, 'jobs.sqlite');
    const db = new DatabaseSync(file);
    createJobsTables(db);
    db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, title, text, page_type, source, ai_restricted) VALUES ('1', 'https://x.example/1', 'https://x.example/1', 'Sales', ?, 'jd', 'hrmos', 0)").run('a posting of some length about sales in Tokyo. '.repeat(20));
    db.close();
    const before = readFileSync(file);
    const out = [], err = [];
    const io = { log: (l) => out.push(l), err: (l) => err.push(l) };
    for (const args of [[], ['--dry-run'], ['--model', 'fake-hash']]) {
      err.length = 0;
      assert.equal(await withoutVectorsEnv(() => buildMain(['--db', file, ...args], io)), 2, args.join(' '));
      assert.match(err.join('\n'), /which embedder makes the vectors\? None was named/);
    }
    assert.ok(readFileSync(file).equals(before), 'the file is as it was: no map, no vector table');
    assert.equal(await withoutVectorsEnv(() => buildMain(['--db', file, '--provider', 'vertex', '--dry-run'], io)), 2);
    assert.match(err.join('\n'), /--provider vertex needs the Google Cloud project/);
    out.length = 0;
    assert.equal(await withoutVectorsEnv(() => buildMain(['--db', file, '--project', 'p1', '--dry-run'], io)), 0, err.join('\n'));
    assert.match(out.join('\n'), /model gemini-embedding-001, 768 dimensions/);
    assert.ok(readFileSync(file).equals(before), 'a dry run writes nothing either');
    assert.equal(await withoutVectorsEnv(() => buildMain(['--db', file, '--fake'], io)), 0, err.join('\n'));
    assert.match(out.join('\n'), /model fake-hash, 64 dimensions/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
