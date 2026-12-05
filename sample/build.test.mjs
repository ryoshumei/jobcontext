// The build of the sample database (build.mjs): the file that anyone can make in seconds, with no cloud account and no paid call, and serve with mcp/server.mjs. It is held to what the
// server reads of it, through the server's own readers: the mark of invented data (store.mjs), the rows of the sample, the offline vectors and the search index.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, skip, tempDir } from '../mcp/testdb.mjs';

const BUILD = fileURLToPath(new URL('./build.mjs', import.meta.url));
const { readDataset } = await import('../mcp/store.mjs');
const { openService } = await import('../mcp/service.mjs');
const { makeQueryEmbedder, vectorSetsOf } = await import('../mcp/embedder.mjs');
const { DEFAULT_RECIPE } = await import('../vectors/recipe.mjs');
const { readSample } = await import('./rows.mjs');
const sample = readSample();

const tmp = tempDir('jc-sample-build');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);
const run = (args, { env = process.env } = {}) => spawnSync(process.execPath, [BUILD, ...args], { encoding: 'utf8', env });
const opened = (path, fn) => { const db = new DatabaseSync(path, { readOnly: true }); try { return fn(db); } finally { db.close(); } };

t('the command builds the file at --out, marked as invented in the shape store.mjs reads, with the name and the licence of the data beside the mark', () => {
  const out = join(tmp.dir, 'marked', 'sample.sqlite');
  const done = run(['--out', out]);
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(opened(out, readDataset), { fictional: true });
  const rows = opened(out, (db) => db.prepare('SELECT key, value FROM dataset_meta ORDER BY key').all().map((row) => [row.key, row.value]));
  assert.deepEqual(rows, [['dataset', 'jobContext sample data'], ['fictional', 'true'], ['licence', 'CC BY 4.0']]);
  assert.deepEqual([sample.tables.meta.dataset, sample.tables.meta.licence], ['jobContext sample data', 'CC BY 4.0'], 'what data/tables.json says the data are');
  assert.match(done.stdout, /^built .*sample\.sqlite: \d+ postings of \d+ companies/);
});

// One build that the tests below read and never write
let built = null;
const once = () => {
  if (built) return built;
  const out = join(tmp.dir, 'once', 'jobcontext-sample.sqlite');
  const done = run(['--out', out]);
  assert.equal(done.status, 0, done.stderr);
  built = out;
  return out;
};

t('the server serves the file with no flag: its search index fits, and the vectors of the offline stand-in hold every posting it serves, in both modes', async () => {
  const out = once();
  const sets = await vectorSetsOf(out);
  assert.deepEqual(sets, [{ model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE }], 'one set of vectors, made by the offline stand-in');
  const { embedder, note } = makeQueryEmbedder({}, {}, {}, { sets }); // no flag and no variable: the vectors of the file name the embedder
  assert.equal(embedder.model, 'fake-hash');
  assert.match(note, /offline stand-in/);
  for (const aiRestricted of ['serve', 'exclude']) {
    const lines = [];
    const service = await openService({ db: out, aiRestricted }, { embedder, log: (line) => lines.push(line) });
    try {
      assert.equal(service.search.mode, 'index', `the search index is used (${aiRestricted})`);
      assert.equal(service.dataset.fictional, true);
      assert.ok(await service.preload(), `the vector index loads (${aiRestricted}): ${lines.join(' | ')}`);
      assert.ok(lines.some((line) => /^vector index loaded/.test(line)), lines.join(' | '));
      assert.ok(!lines.some((line) => /no complete vectors/.test(line)), `every posting served can be ranked by meaning (${aiRestricted}): ${lines.join(' | ')}`);
    } finally {
      service.close();
    }
  }
});

// Every row of every table of a file (blobs as base64), with what the build writes about itself set aside: the keys of the search index's description that say when and on which Node it was built,
// and the time the set of vectors was completed. -> {tables: {name: [row as JSON]}, own: the names of what was set aside}
const OWN_KEYS = ['built_at', 'seconds', 'node', 'unicode'];
function contentOf(path) {
  return opened(path, (db) => {
    const tables = {}, own = [];
    const text = (row) => JSON.stringify(row, (key, value) => (value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value));
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()) {
      let rows = db.prepare(`SELECT * FROM "${name}"`).all();
      if (name === 'jobs_fold_meta') {
        own.push(...rows.filter((row) => OWN_KEYS.includes(row.key)).map((row) => row.key));
        rows = rows.filter((row) => !OWN_KEYS.includes(row.key));
      }
      if (name === 'vector_sets') {
        own.push(...rows.filter((row) => row.completed_at).map(() => 'completed_at'));
        rows = rows.map(({ completed_at: _, ...rest }) => rest);
      }
      tables[name] = rows.map(text);
    }
    return { tables, own: own.sort() };
  });
}

t('deterministic: two builds hold the same rows in every table, apart from the build\'s own record of when and on which Node it ran', () => {
  const second = join(tmp.dir, 'again', 'jobcontext-sample.sqlite');
  const done = run(['--out', second]);
  assert.equal(done.status, 0, done.stderr);
  const a = contentOf(once()), b = contentOf(second);
  assert.deepEqual(a.own, ['built_at', 'completed_at', 'node', 'seconds', 'unicode'], 'the build records when and with which Node it ran, and nothing else of its own');
  assert.deepEqual(Object.keys(b.tables), Object.keys(a.tables));
  for (const name of Object.keys(a.tables)) assert.deepEqual(b.tables[name], a.tables[name], `table ${name}`);
});

t('it replaces a sample file it built before, and nothing else: a database without the mark (a main file), a file that is no database and a folder are left as they are', () => {
  const dir = join(tmp.dir, 'targets');
  mkdirSync(dir, { recursive: true });
  const again = join(dir, 'again.sqlite');
  assert.equal(run(['--out', again]).status, 0);
  const first = statSync(again).mtimeMs;
  const rebuilt = run(['--out', again]);
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.ok(statSync(again).mtimeMs >= first);
  assert.deepEqual(opened(again, readDataset), { fictional: true });

  const unmarked = join(dir, 'main.sqlite');
  const db = new DatabaseSync(unmarked);
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  db.close();
  const notDatabase = join(dir, 'notes.txt');
  writeFileSync(notDatabase, 'not a database\n');
  const folder = join(dir, 'folder.sqlite');
  mkdirSync(folder);
  for (const target of [unmarked, notDatabase, folder]) {
    const before = statSync(target);
    const refused = run(['--out', target]);
    assert.equal(refused.status, 2, `${target}: ${refused.stdout}`);
    assert.match(refused.stderr, /not replaced/);
    assert.equal(statSync(target).mtimeMs, before.mtimeMs, `${target} is left as it was`);
  }
  assert.equal(opened(unmarked, (main) => main.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'dataset_meta'").get().n), 0);
  assert.equal(readFileSync(notDatabase, 'utf8'), 'not a database\n');
  assert.deepEqual(readdirSync(dir).sort(), ['again.sqlite', 'folder.sqlite', 'main.sqlite', 'notes.txt'], 'no file of a build is left behind');
});

t('no cloud setting steers it and none is needed: with the variables of a Vertex AI setup and no gcloud on the PATH it builds the offline vectors all the same, in well under 10 seconds', async () => {
  const out = join(tmp.dir, 'cloudless', 'jobcontext-sample.sqlite');
  const env = { PATH: '', VECTORS_PROJECT: 'some-project', VECTORS_MODEL: 'gemini-embedding-001', VECTORS_DIM: '768', VECTORS_REGION: 'example-region1', CLOUDSDK_PYTHON: '/nowhere/python3' };
  const started = performance.now();
  const done = run(['--out', out], { env });
  const seconds = (performance.now() - started) / 1000;
  assert.equal(done.status, 0, done.stderr);
  assert.ok(seconds < 10, `the build took ${seconds.toFixed(1)} s`);
  assert.deepEqual(await vectorSetsOf(out), [{ model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE }]);
});

test('--help names the default file, under out/ in this folder; a flag it does not know is a usage error (exit 2) that writes nothing', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes(join(fileURLToPath(new URL('.', import.meta.url)), 'out', 'jobcontext-sample.sqlite')), help.stdout);
  const wrong = run(['--outt', join(tmp.dir, 'typo.sqlite')]);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /usage: node .*build\.mjs/);
  assert.deepEqual(readdirSync(tmp.dir).filter((name) => name.startsWith('typo')), []);
});

// The file of this build is the one to serve. build-serving.mjs runs on it (it is the step that cuts a main file of a deployment down), and its file keeps the mark, but it works the company facts out
// again from the raw tables of the public sources (company_facts of the main file is never copied), and the sample holds no such raw data: the invented figures of data/company-facts.jsonl would be
// lost, and only the readings and English names that insertFixture puts in gbiz_raw would be left. If build-serving ever keeps them, this fails: say so where the sample is documented.
t('build-serving runs on the file and keeps the mark, but loses the invented company facts: the file of this build is the one to serve', () => {
  const serving = join(tmp.dir, 'serving', 'jobcontext-sample-serving.sqlite');
  const done = spawnSync(process.execPath, [fileURLToPath(new URL('../mcp/build-serving.mjs', import.meta.url)), '--db', once(), '--out', serving, '--keep-restricted', '--quiet'], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(opened(serving, readDataset), { fictional: true });
  const blocks = (path) => opened(path, (db) => db.prepare('SELECT source, items FROM company_facts').all().map((row) => ({ source: row.source, items: Object.keys(JSON.parse(row.items)).sort() })));
  assert.equal(blocks(once()).length, sample.facts.length, 'the file of this build holds every block of data/company-facts.jsonl');
  const left = blocks(serving);
  assert.deepEqual([...new Set(left.map((block) => block.source))], ['gbiz_basic']);
  assert.ok(left.every((block) => block.items.every((item) => ['name_en', 'name_kana'].includes(item))), JSON.stringify(left.slice(0, 3)));
  assert.ok(left.length < sample.facts.length);
});

// The builders of a main file refuse a Node whose node:sqlite cuts a text at a NUL (mcp/node-version.mjs). This build asks no such question, and it need not: no text of the sample holds one.
test('no title or text of the sample holds a NUL, so any Node with node:sqlite reads them whole', () => {
  for (const posting of sample.postings) assert.ok(!`${posting.title ?? ''}${posting.text}`.includes('\u0000'), posting.url);
});

t('every company and posting of data/ is in the file, as the files have them', () => {
  const out = once();
  opened(out, (db) => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM companies').get().n, sample.companies.length);
    assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n, sample.postings.length);
    for (const posting of [sample.postings[0], sample.postings.at(-1)]) {
      assert.deepEqual({ ...db.prepare('SELECT title, text FROM jobs WHERE final_url = ?').get(posting.url) }, { title: posting.title, text: posting.text });
    }
  });
});
