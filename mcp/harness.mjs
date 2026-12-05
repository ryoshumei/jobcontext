// Test support shared by the test files that run the tool handlers over the made-up database of testdb.mjs (not a test file). createHarness() is called once at the top of a
// test file: it makes the database in a temporary directory, removes it and closes every service the file opened when the file is done.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { jobId } = await import('./ids.mjs');
const { buildIndex } = await import('./build-index.mjs');
const { readIndexMeta } = await import('./search-index.mjs');

// Every test made with t() runs twice: once over a database that has no search index, so that the server finds postings the way it does without one (the paths of
// store.mjs it falls back to), and once over a database that has the index. What a model gets must not depend on which. t.legacy() and t.index() are for the few tests of
// one way only. mode() says which one is running.
export async function createHarness() {
  const base = tempDir();
  after(() => base.remove());
  let scratch = base.dir; // tmp.dir: a directory of its own for every run of a test, because a test runs twice and makes files with fixed names
  const tmp = { get dir() { return scratch; }, remove: base.remove };
  const fx = skip ? null : await makeFixtureDb(base.dir);
  const opened = [];
  after(() => { for (const s of opened) s.close(); });
  let mode = 'legacy';
  const indexed = async (path) => { // a database of the test with the index in it, made when the test asks for it (the test may have changed the database first)
    const db = new DatabaseSync(path);
    try { if (!readIndexMeta(db)) await buildIndex(db); } finally { db.close(); }
    return path;
  };
  const fxIndexed = skip ? null : await (async () => { const path = join(base.dir, 'fixture-indexed.sqlite'); copyFileSync(fx.path, path); return indexed(path); })();
  let runs = 0;
  const register = (suffix, only) => (name, fn) => test(`${name} [${suffix}]`, { skip }, async () => {
    mode = only;
    scratch = join(base.dir, `run-${++runs}`);
    mkdirSync(scratch);
    await fn();
  });
  const t = (name, fn) => { register('without the index', 'legacy')(name, fn); register('with the index', 'index')(name, fn); };
  t.legacy = register('without the index', 'legacy');
  t.index = register('with the index', 'index');
  return {
    tmp,
    fx,
    mode: () => mode,
    // A service over the fixture (or over overrides.db), with the embedder the fixture's vectors were made with. deps: {embedder, log, tuning}.
    async open(overrides = {}, deps = {}) {
      const db = overrides.db ? (mode === 'index' ? await indexed(overrides.db) : overrides.db) : mode === 'index' ? fxIndexed : fx.path;
      // The caps on the results of one company are off unless a test asks for them: these tests are about what is found and in what order, and collapse.test.mjs about the caps
      const service = await openService({ searchPerCompany: 0, matchPerCompany: 0, ...overrides, db }, { embedder: fx.embedder, log: (m) => { if (/unexpected|fatal/.test(m)) console.error(m); }, ...deps });
      opened.push(service);
      if (overrides.searchIndex !== 'off') assert.equal(service.search.mode, mode, `the test runs ${mode === 'index' ? 'with' : 'without'} the search index, so the server must be using ${mode === 'index' ? 'it' : 'the paths that work without it'}`);
      return service;
    },
    // What the SDK does with a tools/call: arguments through the input schema (a failure is a tool error naming the field), then the handler.
    async call(service, name, args = {}) {
      const tool = service.tools[name];
      const parsed = tool.inputSchema.safeParse(args);
      if (!parsed.success) return { isError: true, content: [{ type: 'text', text: `Input validation error: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` }] };
      return tool.handler(parsed.data);
    },
    text: (result) => result.content.map((c) => c.text).join('\n'),
    json(result) { assert.notEqual(result.isError, true, result.content.map((c) => c.text).join('\n')); return JSON.parse(result.content.map((c) => c.text).join('\n')); },
    t,
    // The id of the n-th fixture posting (the key is in testdb.mjs; the hash itself is pinned by ids.test.mjs).
    idOf: (n) => jobId(FIXTURE_JOBS[n][0], FIXTURE_JOBS[n][1]),
    order: (found) => found.results.map((r) => r.id),
  };
}
