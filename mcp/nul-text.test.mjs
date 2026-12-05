// Run: node --test mcp/nul-text.test.mjs
// A posting whose text holds a NUL character (U+0000: some pages have one, and the loader keeps a text as it came) is found by a word that stands after the NUL. Through node:sqlite, Node 25.6.1
// (Homebrew's build, which linked SQLite 3.53.1) handed such a text over only up to the NUL, so the search index it built did not know the words after it (hence the rule of the operator: build it with the Node that
// will run it). The commands that read the texts ask node:sqlite first (node-version.mjs, nulProbe) and refuse a Node that cuts the text. This file is the defect itself, end to end, on the Node that runs
// it: the NUL is written by SQL (no JavaScript string carries it into the file), build-index.mjs builds the index, and search_jobs is asked for the word.
//   - the probe and the index agree: on a Node whose probe passes the posting is found by the word after the NUL, on one whose probe fails it is not (so the probe can stand in for the index at the
//     start of every build)
//   - the same build, handed the texts cut at the NUL as Node 25.6.1 handed them, makes an index that does not find the word: this is what the first test sees on such a Node
//   - started as a command, with no override, build-index.mjs builds such a file on a Node whose probe passes, and on one whose probe fails it refuses, says what the probe saw and writes nothing
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { buildIndex } = await import('./build-index.mjs');
const { nulProbe } = await import('./node-version.mjs');
const { openService } = await import('./service.mjs');
const { jobId } = await import('./ids.mjs');

const tmp = tempDir('jc-nul-text');
after(() => tmp.remove());
const opened = [];
after(() => { for (const service of opened) service.close(); });
const t = (name, fn) => test(name, { skip }, fn);

// The posting that gets the NUL, and the word after it, which no other posting of the fixture holds
const [COMPANY, URL] = FIXTURE_JOBS[0];
const WORD = '夜間保守';
const TAIL = `【夜間の業務】${WORD}の当番があります。\n`;
const ID = jobId(COMPANY, URL);
const probe = skip ? null : nulProbe();
const whole = probe?.ok === true;
const node = process.versions.node;

// A fixture file whose posting holds a NUL in its text, put there by SQL's char(0). -> its path
let files = 0;
const fileWithNul = async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, `nul-${files++}`), { withVectors: false });
  const db = new DatabaseSync(path);
  try { db.prepare('UPDATE jobs SET text = text || char(0) || ? WHERE final_url = ?').run(TAIL, URL); } finally { db.close(); }
  return path;
};
// What the file holds, asked of SQLite alone: where the NUL and the word are, in bytes (SQL's length() stops at a NUL, the bytes of the text do not)
const held = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare("SELECT instr(CAST(text AS BLOB), X'00') AS nul, instr(CAST(text AS BLOB), CAST(? AS BLOB)) AS word FROM jobs WHERE final_url = ?").get(WORD, URL); } finally { db.close(); }
};
const indexed = async (path, wrap = (db) => db) => {
  const db = new DatabaseSync(path);
  try { await buildIndex(wrap(db), {}); } finally { db.close(); }
};
// search_jobs for the word, as a client asks it -> {mode: how the server searched, hit: the posting with the NUL among the results, or undefined}
const search = async (path) => {
  const service = await openService({ db: path, searchPerCompany: 0, matchPerCompany: 0 }, { embedder: null, log: () => {} });
  opened.push(service);
  const found = JSON.parse((await service.tools.search_jobs.handler({ query: WORD })).content[0].text);
  return { mode: service.search.mode, hit: found.results.find((result) => result.id === ID) };
};

t(`a text that holds a NUL: the index that this Node (${node}) builds of it ${whole ? 'finds the posting by the word after the NUL' : 'does not know the word after the NUL'}, as its probe says (${probe?.length ?? 'none'} of 3 characters came back)`, async () => {
  assert.ok(!FIXTURE_JOBS.some((job) => `${job[3]}\n${job[7]}`.includes(WORD)), 'no other posting holds the word');
  const path = await fileWithNul();
  const where = held(path);
  assert.ok(where.nul > 0 && where.word > where.nul, `the file holds the NUL and the word after it: ${JSON.stringify(where)}`);
  await indexed(path);
  const { mode, hit } = await search(path);
  assert.equal(mode, 'index', 'the server searched through the index');
  assert.equal(Boolean(hit), whole, `the probe (${JSON.stringify(probe)}) and the index agree`);
  if (hit) assert.ok(hit.snippet.includes(WORD), `the excerpt shows the word: ${hit.snippet}`);
});

// node:sqlite as Node 25.6.1 was: a text that holds a NUL comes back only up to the NUL, from every statement and every row
const cutAtNul = (value) => (typeof value === 'string' && value.includes('\0') ? value.slice(0, value.indexOf('\0')) : value);
const cutRow = (row) => (row && typeof row === 'object' ? Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cutAtNul(value)])) : row);
const cutting = (db) => ({
  exec: (sql) => db.exec(sql),
  prepare: (sql) => {
    const statement = db.prepare(sql);
    return { run: (...args) => statement.run(...args), get: (...args) => cutRow(statement.get(...args)), all: (...args) => statement.all(...args).map(cutRow), *iterate(...args) { for (const row of statement.iterate(...args)) yield cutRow(row); } };
  },
});

t('the same build, handed the texts cut at the NUL as Node 25.6.1 handed them, makes an index that does not find the word: the defect that the probe keeps out', async () => {
  const path = await fileWithNul();
  await indexed(path, cutting);
  const where = held(path);
  assert.ok(where.nul > 0 && where.word > where.nul, 'the file still holds the whole text: only what the build was handed was cut');
  const { mode, hit } = await search(path);
  assert.equal(mode, 'index', 'the server took the index for a good one: nothing in the file tells it otherwise');
  assert.equal(hit, undefined, 'the word after the NUL is not found');
});

t(`started as a command with no override, build-index.mjs ${whole ? 'builds the index of such a file on this Node, and the word after the NUL is found' : 'refuses such a file on this Node, says what the probe saw, and writes nothing'}`, async () => {
  const path = await fileWithNul();
  const before = readFileSync(path);
  // the environment of a user: PATH and nothing else, so no override
  const run = spawnSync(process.execPath, [join(import.meta.dirname, 'build-index.mjs'), '--db', path, '--quiet'], { encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: tmp.dir }, timeout: 60_000 });
  if (whole) {
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const { mode, hit } = await search(path);
    assert.equal(mode, 'index');
    assert.ok(hit, 'found by the word after the NUL');
  } else {
    assert.equal(run.status, 2, `${run.stdout}${run.stderr}`);
    assert.match(run.stderr, new RegExp(`^build-index: this step cannot run on Node ${node.replaceAll('.', '\\.')}: `));
    assert.match(run.stderr, /The probe SELECT 'a' \|\| char\(0\) \|\| 'b' came back through node:sqlite with length \d+, not 3/);
    assert.match(run.stderr, /Node 24\.21\.0/, 'it names a Node that is known to hand the text back whole');
    assert.equal(run.stdout, '', 'it did not start');
    assert.deepEqual(readFileSync(path), before, 'not a byte');
  }
});
