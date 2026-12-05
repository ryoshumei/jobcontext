// Run: node --test mcp/journal.test.mjs
// A write that is killed halfway (a build of the search index, a load of the postings) leaves a journal file next to the database. A reader that opens the file read-only,
// as the server does, cannot clear it: every statement fails with "attempt to write a readonly database" until a writer has opened the file once. What the server says then
// must tell the operator what to do, whether it was started on such a file or was already running when the write was killed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { jobId } = await import('./ids.mjs');
const { errorKindOf } = await import('./errors.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);
const opened = [];
after(() => { for (const s of opened) s.close(); });

// A writer that is killed in the middle of a transaction whose pages have been written to the file (a small cache makes it spill them): the journal it leaves is hot.
const CRASH = `
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(process.argv[1]);
  db.exec('PRAGMA cache_size = 10');
  db.exec('BEGIN');
  db.exec('CREATE TABLE crashed (a INTEGER PRIMARY KEY, b BLOB)');
  const insert = db.prepare('INSERT INTO crashed (b) VALUES (?)');
  const blob = Buffer.alloc(4000, 7);
  for (let i = 0; i < 2000; i++) insert.run(blob);
  process.kill(process.pid, 'SIGKILL');`;
function crash(path) {
  const run = spawnSync(process.execPath, ['--no-warnings', '-e', CRASH, path], { encoding: 'utf8' });
  assert.equal(run.signal, 'SIGKILL', run.stderr);
  assert.ok(existsSync(`${path}-journal`), 'the journal is there');
}
// any writer that reads the file rolls the journal back
const recover = (path) => { const db = new DatabaseSync(path); db.prepare('SELECT count(*) FROM jobs').get(); db.close(); assert.equal(existsSync(`${path}-journal`), false); };
let n = 0;
const fresh = async (options = {}) => (await makeFixtureDb(join(tmp.dir, `db-${n++}`), { withVectors: false, ...options })).path;

t('a server started on a file with a half-written transaction says what to do, not what SQLite said', async () => {
  const path = await fresh();
  crash(path);
  await assert.rejects(openService({ db: path }), (e) => {
    assert.equal(e.name, 'StartupError');
    assert.match(e.message, /rerun node mcp\/build-index\.mjs --db /);
    assert.match(e.message, /open the file once for writing/);
    assert.match(e.message, /-journal/, 'it names the file that is in the way');
    assert.doesNotMatch(e.message, /readonly/i, 'SQLite\'s own words are not the message');
    return true;
  });
  recover(path);
  const service = await openService({ db: path }, { embedder: null });
  opened.push(service);
  assert.ok(JSON.parse((await service.tools.search_jobs.handler({ query: '経理' })).content[0].text).results.length > 0, 'and after a writer has been there it starts');
});

t('a server that is running when a write is killed halfway answers with the same instruction, tells the log, and works again as soon as a writer has opened the file', async () => {
  const path = await fresh({ withIndex: true });
  const logs = [];
  const service = await openService({ db: path }, { embedder: null, log: (m) => logs.push(m) });
  opened.push(service);
  const ask = async (name, args) => service.tools[name].handler(args);
  const id = jobId(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1]);
  assert.equal((await ask('search_jobs', { query: '経理' })).isError, undefined);
  crash(path);
  for (const [name, args] of [['search_jobs', { query: '経理' }], ['get_job', { id }]]) {
    const r = await ask(name, args);
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /rerun node mcp\/build-index\.mjs/, name);
    assert.match(r.content[0].text, /open the file once for writing/, name);
    assert.doesNotMatch(r.content[0].text, /failed to answer|readonly/i, `${name}: not the general message and not SQLite's words`);
    assert.equal(errorKindOf(r), 'journal', `${name}: the log line of the call says what kind of failure it was`);
  }
  assert.ok(logs.some((l) => /interrupted write/.test(l) && /journal/.test(l)), logs.join('\n'));
  assert.ok(!logs.some((l) => /unexpected error/.test(l)), 'it is no bug of the server');
  recover(path);
  assert.ok(JSON.parse((await ask('search_jobs', { query: '経理' })).content[0].text).results.length > 0, 'the next search answers');
  assert.equal(JSON.parse((await ask('get_job', { id })).content[0].text).id, id);
});
