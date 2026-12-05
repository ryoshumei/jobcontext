// Run: node --test mcp/counts-http.test.mjs
// The daily counters over HTTP (counters.mjs wired into http.mjs and server.mjs): the HTTP app of http.mjs over the made-up database of testdb.mjs and the offline embedder, with the clock of
// the test, spoken to as a client speaks (raw JSON-RPC where the point is the bytes). What must hold: a conversation is counted when its initialize request comes, by the kind of client; a tool call is
// counted when its code runs, and an empty search besides; the words of a search are counted only if the vocabulary has them; nothing a person typed, no name of a client and no resume reaches the log or
// the sink; the line of a day is written when the day is over and again, as it stands, when the server stops; and none of it changes what a client reads when it connects.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { createHttpApp, scrubbingLog } = await import('./http.mjs');
const { createMcpServer } = await import('./server.mjs');

const tmp = tempDir();
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir);
const t = (name, fn) => test(name, { skip }, fn);
const TOKEN = 'T0ken.with~all-the_URL-safe.chars-0123456789';
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: `Bearer ${TOKEN}` };
const toClose = [];
after(async () => { for (const close of toClose.reverse()) await close().catch(() => {}); });
const jst = (day, hour = 12, minute = 0, second = 0) => Date.parse(`2026-10-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+09:00`);
const VOCABULARY = new Set(['経理', '月次決算', 'エンジニア', 'python', '東京', '東京都', 'スタッフ']);

// An HTTP-mode server in this process. deps: {now (the clock), vocabulary (a Set, or null), sink (the writer of the counts), service (a stand-in for the tools)}
async function start(settings = {}, { now, vocabulary = VOCABULARY, sink, db } = {}) {
  const logs = [];
  const say = scrubbingLog((m) => logs.push(String(m)), TOKEN);
  const real = await openService({ db: db ?? fx.path, http: 0, httpRate: 0, ...settings }, { embedder: fx.embedder, log: say });
  const service = { ...real, vocabulary };
  const app = createHttpApp({ service, createMcp: (context) => createMcpServer(service, { ...context, log: say }), token: TOKEN, log: say, ...(now ? { now } : {}), ...(sink ? { countsSink: sink } : {}) });
  const { host, port } = await app.start();
  toClose.push(async () => { await app.close(); real.close(); });
  return { base: `http://${host}:${port}`, logs, app, real };
}
const post = (base, message, headers = {}) => fetch(`${base}/mcp`, { method: 'POST', headers: { ...HEADERS, ...headers }, body: JSON.stringify(message) });
const rpc = async (base, method, params = {}, id = 1) => {
  const response = await post(base, { jsonrpc: '2.0', id, method, params });
  const text = await response.text();
  return { status: response.status, text, json: text.startsWith('{') ? JSON.parse(text) : null };
};
const call = (base, name, args) => rpc(base, 'tools/call', { name, arguments: args });
const initialize = (base, name) => rpc(base, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '9.9.9' } });
const countsLines = (logs) => logs.filter((line) => line.startsWith('counts: {')).map((line) => JSON.parse(line.slice('counts: '.length)));

t('a conversation is counted when its initialize request comes, by the kind of client; the listing, a ping and a notification are not conversations, and the name a client gives is not kept anywhere', async () => {
  let clock = jst(26, 12);
  const { base, logs, app } = await start({}, { now: () => clock });
  for (const name of ['claude-ai', 'claude-ai', 'claude-code', 'openai-mcp', 'Some Unknown Client taro@example.com', 'claude-desktop']) assert.equal((await initialize(base, name)).status, 200, name);
  await rpc(base, 'tools/list');
  await rpc(base, 'ping');
  await post(base, { jsonrpc: '2.0', method: 'notifications/initialized' });
  await fetch(`${base}/health`);
  await app.close();
  const [record] = countsLines(logs);
  assert.deepEqual(record, { day: '2026-10-26', starts: { chatgpt: 1, claude_ai: 2, claude_code: 1, claude_desktop: 1, other: 1 }, calls: {}, zero: {}, words: {}, so_far: true });
  assert.ok(!logs.join('\n').match(/taro@example|Some Unknown Client|9\.9\.9/), 'no word of what a client called itself');
});

t('a tool call is counted when its code runs, by name; a search that finds nothing is counted once more; a call that its arguments or the usage limit turn away is no call', async () => {
  const clock = jst(26, 12);
  const { base, logs, app } = await start({ dailyLimit: 6 }, { now: () => clock });
  await call(base, 'job_search_guide', {});
  await call(base, 'search_jobs', { query: '経理' }); // finds postings
  await call(base, 'search_jobs', { query: 'ぬるぽぬるぽ' }); // finds none
  await call(base, 'filter_jobs', { limit: 0 });
  await call(base, 'get_company', { company: 'ありえない社名' }); // a failure of the tool: the tool was called
  await call(base, 'search_jobs', { query: '経理', limit: 0 }); // breaks the schema: never reaches the tool
  await call(base, 'search_jobs', { query: '経理' });
  assert.equal((await call(base, 'search_jobs', { query: '経理' })).json.result.isError, true, 'the seventh is turned away by the day: 6 calls are the limit');
  await app.close();
  const [record] = countsLines(logs);
  assert.deepEqual(record.calls, { filter_jobs: 1, get_company: 1, job_search_guide: 1, search_jobs: 3 });
  assert.deepEqual(record.zero, { search_jobs: 1 });
});

t('the words of a search are counted when the vocabulary has them and from ten uses in the day, and nothing else of a call is: not a resume, not a company, not a word that is not in the vocabulary', async () => {
  const clock = jst(26, 12);
  const { base, logs, app } = await start({}, { now: () => clock });
  for (let n = 0; n < 12; n++) {
    await call(base, 'search_jobs', { query: `経理 月次決算 SECRETNAME${n} 山田太郎` });
    await call(base, 'search_by_meaning', { request: 'エンジニア python 東京', keywords: '経理' });
  }
  for (let n = 0; n < 3; n++) await call(base, 'search_jobs', { query: 'スタッフ' }); // three uses: held, never written
  for (let n = 0; n < 12; n++) {
    await call(base, 'match_resume', { resume: '経理 月次決算 エンジニア python 東京 スタッフ スタッフ スタッフ' });
    await call(base, 'get_company', { company: '経理 月次決算 スタッフ' });
    await call(base, 'filter_jobs', { company: 'エンジニア', location: 'python スタッフ', limit: 1 });
  }
  await app.close();
  const [record] = countsLines(logs);
  assert.deepEqual(record.words, { python: 12, エンジニア: 12, 月次決算: 12, 東京: 12, 経理: 24 }, 'the search tools only: スタッフ had three uses, and the resume, the company and the location counted for nothing');
  assert.ok(!logs.join('\n').match(/SECRETNAME|山田|スタッフ/), 'nothing else is anywhere in the log');
});

t('the places of the prefecture condition are words like the others, in the search tools that have one', async () => {
  const clock = jst(26, 12);
  const url = FIXTURE_JOBS[0][1];
  const withPlaces = (await makeFixtureDb(join(tmp.dir, 'places'), { fields: { [url]: ['regular'] }, places: { [url]: { prefectures: ['東京都'] } } })).path;
  const { base, logs, app } = await start({}, { now: () => clock, vocabulary: new Set(['東京都', '東京']), db: withPlaces });
  for (let n = 0; n < 10; n++) {
    await call(base, 'filter_jobs', { prefecture: ['東京'], limit: 1 });
    await call(base, 'search_jobs', { query: '経理', filter: { prefecture: ['東京都'] } });
  }
  await app.close();
  assert.deepEqual(countsLines(logs)[0].words, { 東京: 10, 東京都: 10 });
});

t('the line of a day is written when the day in Japan is over (by the first call of the next day or the tick), the day as it stands when the server stops, and the sink gets each record', async () => {
  let clock = jst(26, 23, 58);
  const sunk = [];
  const { base, logs, app } = await start({}, { now: () => clock, sink: async (record) => { sunk.push(record); } });
  await initialize(base, 'claude-ai');
  await call(base, 'search_jobs', { query: '経理' });
  assert.deepEqual(countsLines(logs), [], 'the day is not over');
  clock = jst(27, 0, 0, 30);
  await call(base, 'search_jobs', { query: '東京' });
  assert.equal(countsLines(logs).length, 1);
  assert.deepEqual(countsLines(logs)[0], { day: '2026-10-26', starts: { claude_ai: 1 }, calls: { search_jobs: 1 }, zero: {}, words: {} });
  await app.close();
  const lines = countsLines(logs);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[1], { day: '2026-10-27', starts: {}, calls: { search_jobs: 1 }, zero: {}, words: {}, so_far: true });
  assert.deepEqual(sunk, lines, 'the sink got the same two');
});

t('a sink that fails never changes an answer: the call is served, the line is in the log', async () => {
  const clock = jst(26, 12);
  const { base, logs, app } = await start({}, { now: () => clock, sink: async () => { throw new Error('the bucket is gone'); } });
  assert.equal((await call(base, 'search_jobs', { query: '経理' })).json.result.isError, undefined);
  await app.close();
  assert.equal(countsLines(logs).length, 1);
  assert.doesNotMatch(logs.join('\n'), /the bucket is gone/);
});

t('the start says what is counted; without a vocabulary no word is counted and the start says so; the log of a call is what it was (the tool, the time, the size)', async () => {
  const { base, logs, app } = await start({}, { vocabulary: null });
  assert.match(logs.join('\n'), /^counters: per day in Japan, in memory and in this log only: conversations by kind of client, calls and empty results of each tool; words: not counted \(no vocabulary\); nothing is stored for a request, no time of day, no address$/m);
  await call(base, 'search_jobs', { query: '経理' });
  assert.match(logs.join('\n'), /^search_jobs \d+ ms, \d+ chars$/m);
  await app.close();
  assert.deepEqual(countsLines(logs)[0].words, {});
  const { logs: withWords } = await start({}, {});
  assert.match(withWords.join('\n'), /^counters: per day in Japan, in memory and in this log only: conversations by kind of client, calls and empty results of each tool, and words of the requests of the search tools that are in a fixed vocabulary of 7 words, reported from 10 uses a day; nothing is stored for a request, no time of day, no address, no pair of words$/m);
});

t('the service makes the vocabulary of its postings when it runs in the HTTP mode, and not on stdio; the start says how large it is', async () => {
  const logs = [];
  const http = await openService({ db: fx.path, http: 0 }, { embedder: fx.embedder, log: (m) => logs.push(m) });
  const stdio = await openService({ db: fx.path }, { embedder: fx.embedder });
  try {
    assert.ok(http.vocabulary instanceof Set);
    for (const word of ['東京都', '東京', 'tokyo', '北海道']) assert.ok(http.vocabulary.has(word), word);
    assert.ok(!http.vocabulary.has('zetaunique'), 'a word of one posting is not in it');
    assert.equal(stdio.vocabulary, null);
    assert.match(logs.join('\n'), /^search words: a vocabulary of \d+ words, made from the titles and places of the postings served and the names of the prefectures; a word that is not in it is never counted$/m);
  } finally { http.close(); stdio.close(); }
});

t('the privacy topic of the guide says what is counted, so that a client can tell a user who asks: no time of day, no address, a fixed list of words from ten uses, never with the other words of a request and never a word of a resume', async () => {
  const service = await openService({ db: fx.path, http: 0 }, { embedder: fx.embedder });
  try {
    const privacy = (await service.tools.job_search_guide.handler({ topic: 'privacy' })).content[0].text;
    assert.match(privacy, /- The server logs the name of the tool, the time and the size of a call, never what was asked\. Run as a service \(over HTTP\), it also counts each day, with no time of day and no address, how many conversations began, how many calls each tool had and how many searches found nothing, and how often a word of a fixed list of job words \(titles, skills, places\) was asked for in a search: a word only from ten uses in the day, never together with the other words of its request, and never a word of a resume\./);
    assert.ok(privacy.length <= 8_000);
  } finally { service.close(); }
});

t('the listing and the instructions are the same bytes with the counters as without a request: what a client reads when it connects does not change', async () => {
  const { base } = await start({}, {});
  const before = JSON.stringify((await rpc(base, 'tools/list')).json.result);
  await initialize(base, 'claude-ai');
  await call(base, 'search_jobs', { query: '経理' });
  assert.equal(JSON.stringify((await rpc(base, 'tools/list')).json.result), before);
  assert.doesNotMatch(before, /counters|\bD\d{3}\b/, 'and it says nothing of them, nor any note of the operator (an id such as a decision\'s)');
});

// ---- the command: node server.mjs --http with JC_MCP_COUNTS_GCS ----------------------------------------------------------------------------------------------------------------------------
// The server as a child process with a stand-in for Cloud Storage on this machine (JC_GCS_ENDPOINT: the token never goes to it, and nothing leaves the machine): with the address set, the counts of the
// day as it stands are written when SIGTERM comes, as one object named as counts-writer.mjs names it (<prefix>/<day in Japan>/<start of the process>-<number>.json); with none, nothing
// is sent anywhere. The child gets the environment of the test without any setting of the server (JC_MCP_*, VECTORS_*, JC_GCS_ENDPOINT), so that a setting of the machine changes nothing, and
// a clock of its own (CLOCK, loaded before the server): Date.now() and new Date() read 12:15 in Japan on 2026-10-26 when the child starts and run on from there, so that no run crosses
// midnight in Japan, where the day of the counts ends.
const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));
const SECRET = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
const CLOCK = `data:text/javascript,${encodeURIComponent(`const Real = Date, offset = ${jst(26, 12, 15)} - Real.now();
function Shifted(...args) { return new.target ? Reflect.construct(Real, args.length ? args : [Real.now() + offset], new.target) : new Real(Real.now() + offset).toString(); }
Shifted.prototype = Real.prototype; Shifted.now = () => Real.now() + offset; Shifted.parse = Real.parse; Shifted.UTC = Real.UTC;
globalThis.Date = Shifted;`)}`;
const spawnServer = (flags, extraEnv = {}) => {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JC_MCP_') && !name.startsWith('VECTORS_') && name !== 'JC_GCS_ENDPOINT'));
  return spawn(process.execPath, [`--import=${CLOCK}`, SERVER, '--db', fx.path, '--fake', '--http', '0', ...flags], { env: { ...cleanEnv, JC_MCP_TOKEN: SECRET, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
};
async function runServer(extraEnv) {
  const child = spawnServer([], extraEnv);
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  toClose.push(async () => { child.kill('SIGKILL'); });
  let port = null;
  for (let n = 0; n < 400; n++) {
    const m = /listening on 127\.0\.0\.1:(\d+)/.exec(stderr.join(''));
    if (m) port = Number(m[1]);
    if (port !== null && /^\[jobcontext\] counters: /m.test(stderr.join(''))) break; // the start lines are written one after the other and may arrive in separate chunks: wait for the last one the test reads
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(port, `no port in:\n${stderr.join('')}`);
  const ask = async (method, params, id = 1) => (await fetch(`http://127.0.0.1:${port}/${SECRET}/mcp`, { method: 'POST', headers: { ...HEADERS, authorization: undefined }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json();
  return { child, exited, stderr, ask, secret: SECRET };
}
const standIn = async () => {
  const seen = [];
  const server = http.createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => { seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  toClose.push(() => new Promise((resolve) => server.close(resolve)));
  return { seen, endpoint: `http://127.0.0.1:${server.address().port}` };
};

t('node server.mjs --http with JC_MCP_COUNTS_GCS: the counts of the day as it stands are written to the bucket when the server is stopped, as one new object, and the log says so; the secret, what was asked and the name of the client are nowhere', async () => {
  const far = await standIn();
  const { child, exited, stderr, ask, secret } = await runServer({ JC_MCP_COUNTS_GCS: 'gs://example-counts/counts', JC_GCS_ENDPOINT: far.endpoint });
  assert.match(stderr.join(''), /^\[jobcontext\] counts: also written to gs:\/\/example-counts\/counts, one object for each aggregate$/m);
  assert.match(stderr.join(''), /^\[jobcontext\] search words: a vocabulary of \d+ words, made from /m);
  assert.match(stderr.join(''), /^\[jobcontext\] counters: per day in Japan, in memory, in this log and in the bucket of the operator \(--counts-gcs\): /m);
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1.0.0' } });
  await ask('tools/call', { name: 'search_jobs', arguments: { query: '経理' } }, 2);
  await ask('tools/call', { name: 'search_jobs', arguments: { query: 'ぬるぽぬるぽ SECRETQUERYWORD' } }, 3);
  assert.deepEqual(far.seen, [], 'nothing is written while the day goes on');
  child.kill('SIGTERM');
  const { code, signal } = await exited;
  assert.ok(code === 0 || signal === 'SIGTERM', `stopped (${code} ${signal})`);
  assert.equal(far.seen.length, 1);
  const [put] = far.seen;
  assert.equal(put.method, 'POST');
  assert.match(put.url, /^\/upload\/storage\/v1\/b\/example-counts\/o\?uploadType=media&name=counts%2F2026-10-26%2F20261026T03\d{4}Z-1\.json&ifGenerationMatch=0$/, 'the day of the clock of the child, and the time its process started');
  assert.equal(put.authorization, undefined, 'no token to a stand-in');
  const record = JSON.parse(put.body);
  assert.deepEqual(Object.keys(record), ['day', 'starts', 'calls', 'zero', 'words', 'so_far']);
  assert.deepEqual([record.day, record.starts, record.calls, record.zero, record.so_far], ['2026-10-26', { claude_code: 1 }, { search_jobs: 2 }, { search_jobs: 1 }, true]);
  const log = stderr.join('');
  assert.match(log, /^\[jobcontext\] counts: \{"day":"2026-10-26","starts":\{"claude_code":1\},"calls":\{"search_jobs":2\},"zero":\{"search_jobs":1\},"words":\{\},"so_far":true\}$/m);
  assert.match(log, /^\[jobcontext\] counts: written to gs:\/\/example-counts\/counts\/2026-10-26\/20261026T03\d{4}Z-1\.json$/m);
  assert.ok(!log.includes(secret) && !/SECRETQUERYWORD|経理|ぬるぽ|claude-code/.test(log), 'nothing of what was asked or of the client\'s name is in the log');
  assert.ok(!/SECRETQUERYWORD|経理|ぬるぽ/.test(put.body), 'or in the object');
});

t('without JC_MCP_COUNTS_GCS nothing is written anywhere: the counts are in the log only, and an address that is not one stops the server at start with the name of the setting', async () => {
  const far = await standIn();
  const { child, exited, stderr, ask } = await runServer({ JC_GCS_ENDPOINT: far.endpoint });
  assert.doesNotMatch(stderr.join(''), /counts: also written/);
  await ask('tools/call', { name: 'search_jobs', arguments: { query: '経理' } });
  child.kill('SIGTERM');
  await exited;
  assert.deepEqual(far.seen, []);
  assert.match(stderr.join(''), /^\[jobcontext\] counts: \{.*"so_far":true\}$/m);
  const bad = spawnServer(['--counts-gcs', 'not-an-address']);
  const out = [];
  bad.stderr.on('data', (chunk) => out.push(String(chunk)));
  const { code } = await new Promise((resolve) => bad.on('exit', (c) => resolve({ code: c })));
  assert.equal(code, 2);
  assert.match(out.join(''), /--counts-gcs must be an address of the form gs:\/\/<bucket>\[\/<prefix>\]/);
});
