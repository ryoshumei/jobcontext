// Run: node --test mcp/counts-writer.test.mjs
// The optional writer of the daily counts to Cloud Storage (counts-writer.mjs: the privacy policy says that the counts are kept for a year, and the log of the service is not kept so
// long). Off unless the operator sets --counts-gcs / JC_MCP_COUNTS_GCS. Each day's aggregate is one new object, never an overwrite, so the service account needs roles/storage.objectCreator on the bucket
// and nothing else. Nothing here touches Cloud Storage: the far end is a function in place of fetch, or a stand-in server on this machine, and no bucket is written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { test } from 'node:test';

const { createCountsWriter, objectNameOf, parseCountsAddress } = await import('./counts-writer.mjs');
const { resolveConfig, ConfigError } = await import('./config.mjs');
const { parseCli, USAGE } = await import('./cli.mjs');

const RECORD = { day: '2026-10-26', starts: { claude_ai: 3 }, calls: { search_jobs: 7 }, zero: { search_jobs: 1 }, words: { 経理: 12 } };
const TOKEN = 'fake-token-A0_with.the~usual+chars/and=';
const STARTED = Date.parse('2026-10-26T03:15:00Z');
const answer = (status, body = '') => ({ ok: status >= 200 && status < 300, status, text: async () => body, json: async () => JSON.parse(body || '{}') });
const sequence = (...statuses) => { const sent = []; let n = 0; return { sent, fetch: async (url, init) => { sent.push({ url: String(url), init }); const status = statuses[Math.min(n++, statuses.length - 1)]; return typeof status === 'function' ? status() : answer(status); } }; };
const make = (options = {}) => {
  const lines = [], tokens = [];
  const writer = createCountsWriter({ address: 'gs://example-counts/counts', getToken: async (o) => { tokens.push(o ?? {}); return TOKEN; }, now: () => STARTED, log: (line) => lines.push(line), sleep: async () => {}, ...options });
  return { writer, lines, tokens };
};

// the modules a file imports, as written in it (static, re-exported and dynamic)
const importsOf = (name) => [...readFileSync(new URL(name, import.meta.url), 'utf8').matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

test('the writer checks its address with gcs-endpoint.mjs, which imports nothing, and loads nothing of the download of a serving file into a container (a part of the deployment that is not in this repository): a server that writes counts carries no downloader', () => {
  assert.deepEqual(importsOf('./counts-writer.mjs'), ['./gcs-endpoint.mjs']);
  assert.deepEqual(importsOf('./gcs-endpoint.mjs'), []);
});

test('the address is a bucket and, if wanted, a prefix: gs://bucket or gs://bucket/some/prefix; anything else is refused with the name of the setting', () => {
  assert.deepEqual(parseCountsAddress('gs://example-counts'), { bucket: 'example-counts', prefix: '' });
  assert.deepEqual(parseCountsAddress('gs://example-counts/counts'), { bucket: 'example-counts', prefix: 'counts' });
  assert.deepEqual(parseCountsAddress('gs://example-counts/counts/prod/'), { bucket: 'example-counts', prefix: 'counts/prod' });
  for (const bad of ['example-counts', 'gs://', 'gs://J', 'gs://Example-Counts', 'gs://example-counts//x', 'gs://example-counts/../x', 'gs://example-counts/./x', 'https://example-counts.example', 'gs://example counts', 'gs://example-counts/a\nb', 42, null, '']) {
    assert.throws(() => parseCountsAddress(bad), /gs:\/\/<bucket>\[\/<prefix>\]/, String(bad));
  }
});

test('an object for each write: counts/<day>/<start of the process>-<number>.json, so that two writes never meet and the grant needed is only that of creating an object', () => {
  assert.equal(objectNameOf({ prefix: 'counts' }, RECORD, STARTED, 1), 'counts/2026-10-26/20261026T031500Z-1.json');
  assert.equal(objectNameOf({ prefix: '' }, RECORD, STARTED, 2), '2026-10-26/20261026T031500Z-2.json');
  const { writer } = make();
  assert.equal(writer.address, 'gs://example-counts/counts');
});

test('a write is one POST of the JSON of the record, created only if no object has that name, with the token of the service account; the answer is a success', async () => {
  const far = sequence(200);
  const { writer, lines } = make({ fetch: far.fetch });
  const done = await writer.write(RECORD);
  assert.deepEqual(done, { ok: true, name: 'counts/2026-10-26/20261026T031500Z-1.json' });
  assert.equal(far.sent.length, 1);
  const url = new URL(far.sent[0].url);
  assert.equal(url.origin, 'https://storage.googleapis.com');
  assert.equal(url.pathname, '/upload/storage/v1/b/example-counts/o');
  assert.equal(url.searchParams.get('uploadType'), 'media');
  assert.equal(url.searchParams.get('name'), 'counts/2026-10-26/20261026T031500Z-1.json');
  assert.equal(url.searchParams.get('ifGenerationMatch'), '0', 'create only: an existing object is never overwritten');
  assert.equal(far.sent[0].init.method, 'POST');
  assert.equal(far.sent[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(far.sent[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(far.sent[0].init.body), RECORD);
  assert.deepEqual(lines, ['counts: written to gs://example-counts/counts/2026-10-26/20261026T031500Z-1.json']);
  assert.ok(!lines.join('\n').includes(TOKEN));
  const second = await writer.write({ ...RECORD, so_far: true });
  assert.equal(second.name, 'counts/2026-10-26/20261026T031500Z-2.json', 'the second write of the process has another name');
});

test('the token goes to the address of Cloud Storage and to nowhere else: a stand-in on this machine gets none, and an address that is not that of Cloud Storage is refused when the writer is made', async () => {
  const seen = [];
  const server = http.createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => { seen.push({ url: req.url, authorization: req.headers.authorization, body }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { writer } = make({ endpoint: `http://127.0.0.1:${server.address().port}` });
    assert.equal((await writer.write(RECORD)).ok, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].authorization, undefined, 'no token to a stand-in');
    assert.match(seen[0].url, /^\/upload\/storage\/v1\/b\/example-counts\/o\?uploadType=media&name=counts%2F2026-10-26%2F20261026T031500Z-1\.json&ifGenerationMatch=0$/);
    assert.deepEqual(JSON.parse(seen[0].body), RECORD);
  } finally { await new Promise((resolve) => server.close(resolve)); }
  assert.throws(() => make({ endpoint: 'https://evil.example' }), /JC_GCS_ENDPOINT .* must be an https address under googleapis\.com, or http\(s\) on this machine/);
  assert.doesNotThrow(() => make({ endpoint: 'https://storage.googleapis.com' }));
});

test('a refusal says what to grant and is not tried again: 403 means the service account lacks roles/storage.objectCreator on the bucket; 404 that the bucket is not there; the words of the answer are not repeated', async () => {
  for (const [status, pattern] of [[403, /refused the write \(HTTP 403\): the service account needs roles\/storage\.objectCreator on gs:\/\/example-counts/], [404, /no bucket gs:\/\/example-counts \(HTTP 404\)/], [400, /not accepted \(HTTP 400\)/]]) {
    const far = sequence(() => answer(status, `{"error":{"message":"SECRETDETAIL ${TOKEN}"}}`));
    const { writer, lines } = make({ fetch: far.fetch });
    assert.deepEqual(await writer.write(RECORD), { ok: false, status });
    assert.equal(far.sent.length, 1, `${status}: asked once`);
    assert.match(lines.join('\n'), pattern);
    assert.ok(!lines.join('\n').includes('SECRETDETAIL') && !lines.join('\n').includes(TOKEN), 'nothing of the answer, and never the token');
  }
});

test('a failure that asking again may mend is asked again, up to three times with a pause, and then given up with the status in the log; a write never throws', async () => {
  const pauses = [];
  const far = sequence(503, 429, 200);
  const { writer, lines } = make({ fetch: far.fetch, sleep: async (ms) => { pauses.push(ms); } });
  assert.equal((await writer.write(RECORD)).ok, true);
  assert.equal(far.sent.length, 3);
  assert.deepEqual(pauses, [500, 1000]);
  assert.equal(far.sent[0].init.body, far.sent[2].init.body);
  const down = sequence(503);
  const second = make({ fetch: down.fetch });
  assert.deepEqual(await second.writer.write(RECORD), { ok: false, status: 503 });
  assert.equal(down.sent.length, 3);
  assert.match(second.lines.join('\n'), /^counts: not written to Cloud Storage \(HTTP 503\) after 3 tries; the line of the day is in this log$/m);
  const broken = make({ fetch: async () => { throw Object.assign(new Error(`connect ECONNRESET ${TOKEN}`), { code: 'ECONNRESET' }); } });
  assert.deepEqual(await broken.writer.write(RECORD), { ok: false, status: null });
  assert.match(broken.lines.join('\n'), /counts: not written to Cloud Storage \(ECONNRESET\) after 3 tries/);
  assert.ok(!broken.lines.join('\n').includes(TOKEN));
  const noToken = make({ getToken: async () => { throw new Error('metadata server token request failed: HTTP 500'); }, fetch: sequence(200).fetch });
  assert.deepEqual(await noToken.writer.write(RECORD), { ok: false, status: null });
  assert.match(noToken.lines.join('\n'), /counts: not written to Cloud Storage \(no access token: metadata server token request failed: HTTP 500\)/);
});

test('a token that Cloud Storage refuses (401) is renewed once, and the write is tried again with the new one', async () => {
  const far = sequence(401, 200);
  const { writer, tokens } = make({ fetch: far.fetch });
  assert.equal((await writer.write(RECORD)).ok, true);
  assert.equal(far.sent.length, 2);
  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens[1], { refresh: true, stale: TOKEN });
});

test('a write that never ends is given up after the time it is allowed, so that the stop of the server is not held up by it', async () => {
  const { writer, lines } = make({ fetch: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))), timeoutMs: 20, attempts: 1 });
  const started = performance.now();
  assert.deepEqual(await writer.write(RECORD), { ok: false, status: null });
  assert.ok(performance.now() - started < 1_000);
  assert.match(lines.join('\n'), /not written to Cloud Storage \(timed out\)/);
});

// ---- the setting -----------------------------------------------------------------------------------------------------------------------------------------------------------------------
test('the setting: off unless --counts-gcs / JC_MCP_COUNTS_GCS is given, an address checked at start, and a setting of the HTTP mode only', () => {
  assert.equal(resolveConfig({ db: 'x', http: 0 }).countsGcs, null, 'off by default');
  assert.equal(resolveConfig({ db: 'x', http: 0, countsGcs: 'gs://example-counts/counts' }).countsGcs, 'gs://example-counts/counts');
  assert.throws(() => resolveConfig({ db: 'x', http: 0, countsGcs: 'example-counts' }), (e) => e instanceof ConfigError && /--counts-gcs must be an address of the form gs:\/\/<bucket>\[\/<prefix>\]/.test(e.message));
  assert.throws(() => resolveConfig({ db: 'x', countsGcs: 'gs://example-counts' }), (e) => e instanceof ConfigError && /--counts-gcs only applies in the HTTP mode/.test(e.message));
  assert.deepEqual(parseCli(['--db', 'f', '--http', '0', '--counts-gcs', 'gs://example-counts/counts'], {}).settings, { db: 'f', http: 0, countsGcs: 'gs://example-counts/counts' });
  assert.deepEqual(parseCli(['--db', 'f', '--http', '0'], { JC_MCP_COUNTS_GCS: 'gs://example-counts' }).settings, { db: 'f', http: 0, countsGcs: 'gs://example-counts' });
  assert.match(USAGE, /--counts-gcs <address>\s+[^\n]*\[JC_MCP_COUNTS_GCS\]/);
});
