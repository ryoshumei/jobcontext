// Run: node --test mcp/http.test.mjs
// The HTTP mode (--http <port>, http.mjs): the four tools over the SDK's Streamable HTTP transport, for a client that reaches the server through a tunnel. Spoken to through the
// official MCP client where a client would speak, and through raw requests where the point is what a stranger can do. The database is the made-up one of testdb.mjs, the embedder
// the offline fake, so nothing here touches the network or costs anything.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
const { openService } = await import('./service.mjs');
const { createHttpApp, scrubbingLog, secretMatcher, tokenProblem } = await import('./http.mjs');
const { DEFAULTS } = await import('./config.mjs');
const { createMcpServer } = await import('./server.mjs');
const { jobId } = await import('./ids.mjs');
const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));

const tmp = tempDir();
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir);
const FIELDED = [['0999000002003', 'https://fielded.example/regular', 'jposting', 'FIELDEDWORD 事務スタッフ（正社員）', '東京都', '正社員', null, 'FIELDEDWORD 事務の仕事です。\n'],
  ['0999000002003', 'https://fielded.example/part', 'jposting', 'FIELDEDWORD 事務補助（アルバイト）', '東京都', 'アルバイト', null, 'FIELDEDWORD 事務の補助の仕事です。\n']];
const fxFields = skip ? null : await makeFixtureDb(join(tmp.dir, 'fielded'), { jobs: FIELDED, fields: { 'https://fielded.example/regular': ['regular'], 'https://fielded.example/part': ['part_time'] } });
const fxLayer4 = skip ? null : await makeFixtureDb(join(tmp.dir, 'layer4'), { jobs: FIELDED, fields: { 'https://fielded.example/regular': ['regular'], 'https://fielded.example/part': ['part_time'] }, layer4: { 'https://fielded.example/regular': { remote: 'full' } } }); // (the extracted fields make the tools offer `filter`)
const fxNoVectors = skip ? null : await makeFixtureDb(join(tmp.dir, 'novectors'), { withVectors: false });
const t = (name, fn) => test(name, { skip }, fn);

const TOKEN = 'T0ken.with~all-the_URL-safe.chars-0123456789';
const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' };

const toClose = [];
after(async () => { for (const close of toClose.reverse()) await close().catch(() => {}); });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// An HTTP-mode server in this process over the database `db`: -> {base, logs, app, service}. settings: what the command line would give; deps: {embedder, service (a stand-in for the
// tools), now, timeouts, behindProxy}.
async function start(settings = {}, deps = {}) {
  const logs = [];
  const say = scrubbingLog((m) => logs.push(String(m)), TOKEN);
  const service = await openService({ db: deps.db ?? fx.path, http: 0, ...settings }, { embedder: deps.embedder ?? fx.embedder, log: say });
  const used = deps.service ?? service;
  const app = createHttpApp({ service: used, createMcp: (context) => createMcpServer(used, { ...context, log: say }), token: TOKEN, log: say, ...(deps.now ? { now: deps.now } : {}), ...(deps.timeouts ? { timeouts: deps.timeouts } : {}), ...(deps.behindProxy ? { behindProxy: true } : {}) });
  const { host, port } = await app.start();
  toClose.push(async () => { await app.close(); service.close(); });
  return { base: `http://${host}:${port}`, host, port, logs, app, service };
}
const connect = async (url, headers) => { const client = new Client({ name: 'http-test', version: '1.0.0' }); await client.connect(new StreamableHTTPClientTransport(new URL(url), headers ? { requestInit: { headers } } : {})); toClose.push(() => client.close()); return client; };
const bearer = { Authorization: `Bearer ${TOKEN}` };
const payload = (result) => { assert.notEqual(result.isError, true, result.content?.[0]?.text); return JSON.parse(result.content[0].text); };
const rpc = async (base, path, method, params = {}, headers = bearer) => {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, json: text.startsWith('{') ? JSON.parse(text) : null };
};
const call = (base, name, args, path = '/mcp', headers = bearer) => rpc(base, path, 'tools/call', { name, arguments: args }, headers);

// ---- the secret -------------------------------------------------------------------------------------------------------------------------------------------------------------------
test('the secret has to be there, long enough and fit for a URL; two secrets are compared by their digests, and the message never repeats what was given', () => {
  assert.equal(tokenProblem(TOKEN), null);
  assert.equal(tokenProblem('a'.repeat(32)), null);
  for (const [bad, pattern] of [[undefined, /JC_MCP_TOKEN is not set/], ['', /not set/], ['a'.repeat(31), /31 characters long.*at least 32/], ['short', /5 characters/], ['a'.repeat(40) + '/', /only letters, digits and \. _ ~ -/], ['a b'.repeat(20), /only letters/], ['é'.repeat(40), /only letters/]]) {
    const problem = tokenProblem(bad);
    assert.match(problem, pattern, JSON.stringify(bad));
    if (typeof bad === 'string' && bad.length > 6) assert.ok(!problem.includes(bad), 'the secret is not repeated');
  }
  const same = secretMatcher(TOKEN);
  assert.equal(same(TOKEN), true);
  for (const wrong of [TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase(), '', ' ', undefined, null, 7, ['x'], TOKEN + TOKEN]) assert.equal(same(wrong), false, String(wrong));
  assert.match(readFileSync(new URL('./http.mjs', import.meta.url), 'utf8'), /timingSafeEqual\(/, 'compared in constant time');
});

test('the log function the server uses writes neither the secret (as it is or percent-encoded) nor the words of an unexpected error, only its kind and where', () => {
  const lines = [];
  const say = scrubbingLog((line) => lines.push(line), 'abc.def~ghi-0123456789');
  say('plain line stays');
  say('GET /abc.def~ghi-0123456789/mcp went wrong; again abc.def~ghi-0123456789 and abc.def%7Eghi-0123456789');
  say('unexpected error: TypeError: the query SECRETQUERY failed\n    at handler (file:///srv/tools.mjs:10:5)\n    at next (file:///srv/x.mjs:1:1)');
  say('unexpected error: boom with SECRETWORDS');
  say('unexpected error: RangeError [ERR_X]: SECRETRANGE');
  assert.equal(lines[0], 'plain line stays');
  assert.equal(lines[1], 'GET /[secret]/mcp went wrong; again [secret] and [secret]'.replace('[secret]/mcp', '[secret]/mcp'));
  assert.equal(lines[2], 'unexpected error: TypeError at handler (file:///srv/tools.mjs:10:5)');
  assert.equal(lines[3], 'unexpected error: Error', 'a thrown string is not a kind of error, and its words are not kept');
  assert.equal(lines[4], 'unexpected error: RangeError');
  assert.ok(!lines.join('\n').includes('SECRET'));
  const short = [];
  scrubbingLog((line) => short.push(line), 'x')('x marks the spot');
  assert.equal(short[0], 'x marks the spot', 'a secret too short to be one (the tests of others) is not hunted for in a line');
});

// ---- the tools over HTTP ----------------------------------------------------------------------------------------------------------------------------------------------------------
t('over HTTP the eight tools are listed and each answers, with the secret as a bearer header and with the secret as the first path segment', async () => {
  const { base, service } = await start();
  for (const [url, headers] of [[`${base}/mcp`, bearer], [`${base}/${TOKEN}/mcp`, undefined]]) {
    const client = await connect(url, headers);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['filter_jobs', 'get_company', 'get_job', 'job_search_guide', 'match_resume', 'search_by_meaning', 'search_jobs', 'similar_jobs']);
    assert.deepEqual(tools.map((tool) => tool.description).sort(), Object.values(service.tools).map((tool) => tool.description).sort(), 'the same descriptions as over stdio');
    assert.deepEqual(tools.map((tool) => tool.title).sort(), Object.values(service.tools).map((tool) => tool.title).sort(), 'and the same titles');
    assert.deepEqual(tools.map((tool) => tool.annotations).filter((a) => a.readOnlyHint === true && a.destructiveHint === false && a.idempotentHint === true && typeof a.openWorldHint === 'boolean').length, tools.length, 'every tool says all four hints');
    assert.ok(client.getInstructions().slice(0, 512).includes('job_search_guide'), 'and the instructions name the guide in their first 512 characters');
    for (const tool of tools) { assert.equal(tool.inputSchema.type, 'object'); assert.equal(tool.annotations.readOnlyHint, true); assert.equal(tool.annotations.title, tool.title, `${tool.name}: annotations.title is its title`); }
    const found = payload(await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } }));
    assert.equal(found.results[0].title, '経理スタッフ（月次決算）');
    const job = payload(await client.callTool({ name: 'get_job', arguments: { id: found.results[0].id } }));
    assert.match(job.text, /月次決算/);
    assert.equal(job.company.name, '架空建設株式会社');
    const sheet = payload(await client.callTool({ name: 'get_company', arguments: { company: '架空' } }));
    assert.equal(sheet.company.name, '架空建設株式会社');
    assert.ok(sheet.postings.served >= 4 && Array.isArray(sheet.unknowns));
    const matched = payload(await client.callTool({ name: 'match_resume', arguments: { resume: '経理の実務経験が5年あります。月次決算と税務申告を担当してきました。' } }));
    assert.equal(matched.results[0].title, '経理スタッフ（月次決算）');
    const filtered = payload(await client.callTool({ name: 'filter_jobs', arguments: { query: '経理' } }));
    assert.ok(filtered.total >= 1 && Array.isArray(filtered.results));
    const like = payload(await client.callTool({ name: 'similar_jobs', arguments: { ids: [found.results[0].id], scope: 'any', limit: 3 } }));
    assert.equal(like.seeds[0].id, found.results[0].id);
    assert.equal(like.results.length, 3);
    const byMeaning = payload(await client.callTool({ name: 'search_by_meaning', arguments: { request: '経理 月次決算 東京', limit: 3 } }));
    assert.equal(byMeaning.results.length, 3);
    assert.ok(byMeaning.results.every((r) => typeof r.score === 'number' && r.rank.meaning >= 1));
    const notARequest = await client.callTool({ name: 'search_by_meaning', arguments: { request: 'taro@example.com 経理' } });
    assert.equal(notARequest.isError, true);
    assert.match(notARequest.content[0].text, /contact details \(an email address, a phone number or a link\)/);
    const refused = await client.callTool({ name: 'get_job', arguments: { id: 'no-such-id' } });
    assert.equal(refused.isError, true, 'a tool error comes back as one, in words for the model');
    assert.match(refused.content[0].text, /not a job id/);
    await client.close();
  }
});

// The public service is read over HTTP by the automated check of Claude's directory (2026-11-06), which asked for annotations.title on each tool and for a type on the argument filter.
t('over HTTP the public version lists seven tools, each with annotations.title (the words of its title), and types the filter of the three that take one as an object', async () => {
  const { base } = await start({ matchResume: 'off', sourceText: 'excerpt', aiRestricted: 'serve' }, { db: fxLayer4.path });
  const client = await connect(`${base}/mcp`, bearer);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
  assert.ok(!tools.some((tool) => tool.name === 'match_resume'), 'the public version has no match_resume');
  for (const tool of tools) {
    assert.ok(typeof tool.title === 'string' && tool.title.length > 0, `${tool.name} has a title`);
    assert.equal(tool.annotations.title, tool.title, `${tool.name}: annotations.title is its title`);
  }
  assert.deepEqual(tools.filter((tool) => tool.inputSchema.properties.filter).map((tool) => [tool.name, tool.inputSchema.properties.filter.type]).sort(), [['search_by_meaning', 'object'], ['search_jobs', 'object'], ['similar_jobs', 'object']]);
  await client.close();
});

t('the answers are plain JSON, not a stream, which is what a tunnel and a proxy handle best; a GET for a stream gets a 405 and a notification a 202', async () => {
  const { base } = await start();
  const list = await rpc(base, '/mcp', 'tools/list');
  assert.equal(list.status, 200);
  assert.match(list.headers.get('content-type'), /^application\/json/);
  assert.equal(list.json.result.tools.length, 8);
  assert.equal(list.headers.get('mcp-session-id'), null, 'no session: every request stands on its own');
  const initialize = await rpc(base, `/${TOKEN}/mcp`, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } }, {});
  assert.equal(initialize.status, 200);
  assert.match(initialize.headers.get('content-type'), /^application\/json/);
  assert.equal(initialize.json.result.serverInfo.name, 'jobcontext');
  assert.match(initialize.json.result.instructions, /search_jobs/);
  const notification = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(notification.status, 202);
  const stream = await fetch(`${base}/mcp`, { headers: { accept: 'text/event-stream', ...bearer } });
  assert.equal(stream.status, 405);
  assert.equal((await fetch(`${base}/mcp`, { method: 'DELETE', headers: bearer })).status, 405);
  const wrongType = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...bearer, 'content-type': 'text/plain', accept: 'application/json, text/event-stream' }, body: '{}' });
  assert.ok([400, 415].includes(wrongType.status), `a body that is not JSON is refused (${wrongType.status})`);
  const garbage = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: '{not json' });
  assert.ok(garbage.status >= 400 && garbage.status < 500, `garbage is a 4xx (${garbage.status})`);
});

t('a client of the 2026-07-28 revision (the version and the client in _meta, no initialize) is served as well, with the same secret and the same limits', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const { base } = await start({ matchRate: 1, matchDaily: 0, httpRate: 0 });
  const modern = async (path, method, params, headers = bearer) => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { ...JSON_HEADERS, 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}), ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } }) });
    const text = await response.text();
    return { status: response.status, type: response.headers.get('content-type'), json: text ? JSON.parse(text) : null };
  };
  const list = await modern('/mcp', 'tools/list', {});
  assert.equal(list.status, 200);
  assert.match(list.type, /^application\/json/);
  assert.equal(list.json.result.tools.length, 8);
  assert.equal((await modern('/mcp', 'server/discover', {})).json.result.supportedVersions[0], '2026-07-28');
  const found = await modern(`/${TOKEN}/mcp`, 'tools/call', { name: 'search_jobs', arguments: { query: '経理' } }, {});
  assert.equal(found.status, 200);
  assert.equal(JSON.parse(found.json.result.content[0].text).results[0].title, '経理スタッフ（月次決算）');
  assert.equal((await modern('/mcp', 'tools/list', {}, {})).status, 404, 'no secret, no answer, in this revision either');
  const resume = { name: 'match_resume', arguments: { resume: '経理の実務経験が5年あります。' } };
  assert.notEqual((await modern('/mcp', 'tools/call', resume)).json.result.isError, true);
  const limited = await modern('/mcp', 'tools/call', resume);
  assert.equal(limited.json.result.isError, true);
  assert.match(limited.json.result.content[0].text, /^jobContext の match_resume は現在、呼び出しが集中しています。/, 'the limit of its own tool, said in Japanese first and then in English');
});

t('several clients are served at once', async () => {
  const { base } = await start();
  const clients = await Promise.all(Array.from({ length: 6 }, (_, n) => connect(n % 2 ? `${base}/${TOKEN}/mcp` : `${base}/mcp`, n % 2 ? undefined : bearer)));
  const answers = await Promise.all(clients.flatMap((client) => ['経理', '営業', 'AI'].map((query) => client.callTool({ name: 'search_jobs', arguments: { query } }))));
  assert.equal(answers.length, 18);
  for (const answer of answers) assert.notEqual(answer.isError, true);
});

// ---- who gets in ------------------------------------------------------------------------------------------------------------------------------------------------------------------
t('a request with a wrong, a missing or a misplaced secret gets the same plain 404 as a path that does not exist: no body, no hint, no challenge', async () => {
  const { base, logs } = await start();
  const bodyOf = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const denied = [
    ['no credentials', 'POST', '/mcp', {}], ['wrong bearer', 'POST', '/mcp', { Authorization: `Bearer ${TOKEN}x` }], ['bearer cut short', 'POST', '/mcp', { Authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
    ['basic scheme', 'POST', '/mcp', { Authorization: `Basic ${TOKEN}` }], ['token without a scheme', 'POST', '/mcp', { Authorization: TOKEN }], ['empty bearer', 'POST', '/mcp', { Authorization: 'Bearer ' }],
    ['wrong path secret', 'POST', `/${TOKEN}x/mcp`, {}], ['path secret in another place', 'POST', `/mcp/${TOKEN}`, {}], ['path secret without /mcp', 'POST', `/${TOKEN}`, {}], ['path secret and more', 'POST', `/${TOKEN}/mcp/extra`, {}],
    ['secret in the query', 'POST', `/mcp?token=${TOKEN}`, {}], ['secret in a header of another name', 'POST', '/mcp', { 'X-Api-Key': TOKEN }], ['the secret as a cookie', 'POST', '/mcp', { Cookie: `token=${TOKEN}` }],
    ['the root', 'POST', '/', bearer], ['another path with the secret', 'POST', '/api', bearer], ['trailing slash', 'POST', '/mcp/', bearer], ['upper case path', 'POST', '/MCP', bearer], ['GET with no secret', 'GET', '/mcp', {}],
    ['a path that was never there', 'GET', '/robots.txt', {}], ['healthz with a body', 'POST', '/healthz', {}], ['healthz with a slash', 'GET', '/healthz/', {}], ['health with a body', 'POST', '/health', {}], ['health with a slash', 'GET', '/health/', {}], ['health in capitals', 'GET', '/HEALTH', {}], ['health with a suffix', 'GET', '/healthy', {}], ['health as the first segment', 'POST', '/health/mcp', bearer], ['dot segments', 'POST', `/x/../${TOKEN}x/mcp`, {}],
  ];
  const seen = new Set();
  for (const [label, method, path, headers] of denied) {
    const response = await fetch(`${base}${path}`, { method, headers: { ...JSON_HEADERS, ...headers }, ...(method === 'POST' ? { body: bodyOf } : {}) });
    assert.equal(response.status, 404, label);
    assert.equal(await response.text(), '', `${label}: nothing is said`);
    assert.equal(response.headers.get('www-authenticate'), null, label);
    assert.equal(response.headers.get('content-length'), '0', label);
    seen.add(JSON.stringify([...response.headers].filter(([name]) => !['date', 'connection', 'keep-alive'].includes(name)).sort()));
  }
  assert.equal(seen.size, 1, 'the answer is the same for every kind of refusal');
  // the right secret, the right place, in both forms; the bearer scheme in any case
  for (const [path, headers] of [['/mcp', bearer], [`/${TOKEN}/mcp`, {}], ['/mcp', { Authorization: `bearer   ${TOKEN}` }], [`/${TOKEN.replace('~', '%7E')}/mcp`, {}], [`/${TOKEN}/mcp?x=1`, {}]]) {
    assert.equal((await rpc(base, path, 'tools/list', {}, headers)).status, 200, path);
  }
  assert.equal(logs.filter((line) => line.includes(TOKEN)).length, 0);
});

// ---- --access open, /mcp without the secret (the public service; the owner, 2026-11-01) ------------------------------------------------------------------------------------------------------------
const LIMITS = { dailyLimit: 1_000, perMinute: 1_000 }; // open does not start without both (config.test.mjs); these are far above what a test calls
const OPEN = { access: 'open', ...LIMITS };
t('the public service: with --access open, /mcp answers without the secret (tools/list, and initialize and a call through the SDK client); the secret forms still work; a wrong secret in the path, and every other path, is still a 404; the start line says it', async () => {
  const { base, logs } = await start(OPEN);
  const list = await rpc(base, '/mcp', 'tools/list', {}, {});
  assert.equal(list.status, 200);
  assert.ok(list.json.result.tools.some((tool) => tool.name === 'search_jobs'));
  const client = await connect(`${base}/mcp`);
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'job_search_guide'));
  assert.equal(payload(await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).results[0].title, '経理スタッフ（月次決算）');
  for (const [label, path, headers] of [['the bearer', '/mcp', bearer], ['the path form', `/${TOKEN}/mcp`, {}], ['a wrong bearer does not matter on the open path', '/mcp', { Authorization: 'Bearer wrong' }]]) {
    assert.equal((await rpc(base, path, 'tools/list', {}, headers)).status, 200, label);
  }
  for (const [label, path] of [['a wrong secret in the path', `/${TOKEN}x/mcp`], ['another path', '/api'], ['a trailing slash', '/mcp/'], ['upper case', '/MCP'], ['the root', '/']]) {
    const refused = await rpc(base, path, 'tools/list', {}, {});
    assert.equal(refused.status, 404, label);
    assert.equal(refused.text, '', label);
  }
  assert.ok(logs.some((line) => /MCP at \/mcp, open: no secret needed \(the secret forms still work: a bearer token, or \/<secret>\/mcp\)/.test(line)), logs.join('\n'));
  assert.equal(logs.filter((line) => line.includes(TOKEN)).length, 0, 'the secret is in no line');
});

t('open or not, the server says the same: the instructions, the listing and the guide are the same bytes; and the default still answers 404 without the secret', async () => {
  const closed = await start(LIMITS), open = await start(OPEN); // the same limits: the access is the one difference
  assert.equal((await rpc(closed.base, '/mcp', 'tools/list', {}, {})).status, 404, 'the default wants the secret');
  const said = async (base, headers) => {
    const init = await rpc(base, '/mcp', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'http-test', version: '1' } }, headers);
    const list = await rpc(base, '/mcp', 'tools/list', {}, headers);
    const guide = await rpc(base, '/mcp', 'tools/call', { name: 'job_search_guide', arguments: {} }, headers);
    return [init.json.result.instructions, JSON.stringify(list.json.result), JSON.stringify(guide.json.result)];
  };
  assert.deepEqual(await said(open.base, {}), await said(closed.base, bearer));
});

t('on the open path the usage limit is the gate, one count for the process: calls without the secret and with it are counted together', async () => {
  const { base } = await start({ ...OPEN, perMinute: 2 });
  const first = await call(base, 'search_jobs', { query: '経理' }, '/mcp', {});
  const second = await call(base, 'search_jobs', { query: '経理' }, `/${TOKEN}/mcp`, {});
  const third = await call(base, 'search_jobs', { query: '経理' }, '/mcp', bearer);
  assert.notEqual(first.json.result.isError, true);
  assert.notEqual(second.json.result.isError, true);
  assert.equal(third.json.result.isError, true, 'the third call of the minute, whatever the form');
  assert.match(third.json.result.content[0].text, /呼び出しが集中しています/);
});

t('/healthz answers ok to anyone, and nothing else', async () => {
  const { base } = await start();
  for (const path of ['/healthz', '/healthz?x=1']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ok');
    assert.match(response.headers.get('content-type'), /^text\/plain/);
  }
  const head = await fetch(`${base}/healthz`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await fetch(`${base}/healthz`, { method: 'POST', body: 'x' })).status, 404);
  assert.equal((await fetch(`${base}/healthz`, { headers: { Authorization: 'Bearer wrong' } })).status, 200, 'no credentials needed, wrong ones do not matter');
});

t("/health answers exactly as /healthz does, to anyone, and nothing else (Cloud Run's front end keeps the paths that end in z for itself, so the container answers a name without a z as well)", async () => {
  const { base, app } = await start();
  const shape = async (path, init) => {
    const response = await fetch(`${base}${path}`, init);
    return { status: response.status, body: await response.text(), headers: [...response.headers].filter(([name]) => !['date', 'connection', 'keep-alive'].includes(name)).sort() };
  };
  for (const [what, suffix, init] of [['GET', '', undefined], ['a query', '?x=1', undefined], ['HEAD', '', { method: 'HEAD' }], ['POST with a body', '', { method: 'POST', body: 'x' }], ['PUT', '', { method: 'PUT' }], ['DELETE', '', { method: 'DELETE' }],
    ['wrong credentials', '', { headers: { Authorization: 'Bearer wrong' } }], ['the real secret', '', { headers: bearer }], ['a slash', '/', undefined], ['capitals', '', undefined]]) {
    const path = what === 'capitals' ? '/HEALTH' : `/health${suffix}`, other = what === 'capitals' ? '/HEALTHZ' : `/healthz${suffix}`;
    assert.deepEqual(await shape(path, init), await shape(other, init), `${what}: /health is answered as /healthz`);
  }
  const ok = await fetch(`${base}/health`);
  assert.deepEqual([ok.status, await ok.text(), ok.headers.get('content-type'), ok.headers.get('cache-control'), ok.headers.get('content-length')], [200, 'ok', 'text/plain; charset=utf-8', 'no-store', '2']);
  const head = await fetch(`${base}/health`, { method: 'HEAD' });
  assert.deepEqual([head.status, await head.text()], [200, '']);
  assert.equal((await fetch(`${base}/health`, { method: 'POST', body: 'x' })).status, 404);
  assert.equal(app.stats.requests, 0, 'neither name is a counted request of the protocol');
});

// ---- limits -----------------------------------------------------------------------------------------------------------------------------------------------------------------------
t('a request body over the limit is refused with a 413 before it is read, whether the length is declared or only observed', async () => {
  const { base, app } = await start({ httpMaxBody: 2000 });
  const small = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: small })).status, 200);
  const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_jobs', arguments: { query: 'x'.repeat(5000) } } });
  const response = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: big });
  assert.equal(response.status, 413);
  assert.equal(await response.text(), '');
  // a length that is declared, and a body that never comes
  const raw = await new Promise((resolve) => {
    const socket = net.connect(app.server.address().port, '127.0.0.1');
    let data = '';
    socket.on('data', (chunk) => { data += chunk; if (data.includes('\r\n\r\n')) { socket.destroy(); resolve(data); } });
    socket.on('close', () => resolve(data));
    socket.write(`POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nContent-Length: 100000000\r\n\r\n{`);
  });
  assert.match(raw, /^HTTP\/1\.1 413 /, 'answered from the header alone');
  // no length declared (chunked): counted as it arrives, and refused as soon as it is over the limit, without waiting for the end of a body that never ends
  const chunked = await new Promise((resolve) => {
    const socket = net.connect(app.server.address().port, '127.0.0.1');
    let data = '';
    const timer = setTimeout(() => { socket.destroy(); resolve(`no answer:${data}`); }, 3000);
    socket.on('data', (chunk) => { data += chunk; if (data.includes('\r\n\r\n')) { clearTimeout(timer); socket.destroy(); resolve(data); } });
    socket.write(`POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
    for (let i = 0; i < 6; i++) socket.write(`${(500).toString(16)}\r\n${' '.repeat(500)}\r\n`); // 3,000 bytes of a body with no last chunk
  });
  assert.match(chunked, /^HTTP\/1\.1 413 /, chunked);
  const stream = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: ReadableStream.from((async function* () { for (let i = 0; i < 20; i++) yield new TextEncoder().encode(' '.repeat(400)); })()), duplex: 'half' });
  assert.equal(stream.status, 413);
  assert.equal(app.stats.inflight, 0, 'nothing is left running');
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: small })).status, 200, 'and the server goes on');
});

t('the limit on the body fits a profile of the longest length: 6,000 characters of Japanese, escaped as JSON, go through by default', async () => {
  const { base } = await start();
  const resume = '経理の実務経験があります。'.repeat(450).slice(0, 6000);
  const answer = await call(base, 'match_resume', { resume });
  assert.equal(answer.status, 200);
  assert.notEqual(answer.json.result.isError, true, answer.text.slice(0, 200));
  const escaped = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'match_resume', arguments: { resume } } });
  assert.ok(Buffer.byteLength(escaped) < 262_144 / 4, 'the default limit is four times what the longest profile needs');
});

t('match_resume, each call a paid embedding request, is limited per minute and per day with a tool error that says when to come back; the other tools are not', async () => {
  let clock = 1_000_000;
  const { base, logs } = await start({ matchRate: 2, matchDaily: 3, httpRate: 0 }, { now: () => clock });
  const resume = '経理の実務経験が5年あります。';
  const first = await call(base, 'match_resume', { resume });
  const second = await call(base, 'match_resume', { resume });
  assert.notEqual(first.json.result.isError, true);
  assert.notEqual(second.json.result.isError, true);
  const third = await call(base, 'match_resume', { resume });
  assert.equal(third.status, 200, 'a tool error, not an HTTP error: the model reads it');
  assert.equal(third.json.result.isError, true);
  assert.match(third.json.result.content[0].text, /^jobContext の match_resume は現在、呼び出しが集中しています。約\d+秒待ってから、/, 'the minute is full: said in Japanese first');
  assert.match(third.json.result.content[0].text, /\nmatch_resume is receiving too many calls in a short time, a limit shared by everyone who uses it\. Try again in about \d+ seconds?\. /, 'and in English, with no number of the settings');
  assert.doesNotMatch(third.json.result.content[0].text, /calls? a (minute|day)|on this server|not limited/);
  assert.match(third.json.result.content[0].text, /search_jobs, get_job, get_company, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used\.$/, 'the tools there are that have no limit of their own (search_by_meaning has one of its own)');
  const searched = await call(base, 'search_jobs', { query: '経理' });
  assert.notEqual(searched.json.result.isError, true, 'another tool');
  const liked = await call(base, 'similar_jobs', { ids: [JSON.parse(searched.json.result.content[0].text).results[0].id], scope: 'any', limit: 3 });
  assert.notEqual(liked.json.result.isError, true, 'similar_jobs embeds nothing, costs nothing and has no limit of its own');
  clock += 61_000;
  assert.notEqual((await call(base, 'match_resume', { resume })).json.result.isError, true, 'the minute is over: the third of the day');
  clock += 61_000;
  const fourth = await call(base, 'match_resume', { resume });
  assert.equal(fourth.json.result.isError, true);
  assert.match(fourth.json.result.content[0].text, /Try again in about \d+ hours?/, 'the day is what is full now');
  clock += 86_400_000;
  assert.notEqual((await call(base, 'match_resume', { resume })).json.result.isError, true, 'a day later');
  assert.ok(!logs.join('\n').includes(resume.slice(0, 6)), 'what was asked is not in the log');
});

t('search_by_meaning, each call a paid embedding request, has a limit of its own apart from match_resume\'s, counted when the call is made (a vector that is remembered counts, a request the guard refuses does not), with a tool error that names it and the tools that have no limit', async () => {
  let clock = 2_000_000;
  const { base, logs } = await start({ meaningRate: 2, meaningDaily: 3, matchRate: 1, matchDaily: 0, httpRate: 0 }, { now: () => clock });
  const request = '経理 月次決算 東京';
  const ask = (text) => call(base, 'search_by_meaning', { request: text });
  const textOf = (answer) => answer.json.result.content[0].text;
  for (let i = 0; i < 6; i++) { // what is no request is refused before the gate: nothing is counted, however often it is tried
    const refused = await ask('taro@example.com 経理');
    assert.equal(refused.json.result.isError, true);
    assert.match(textOf(refused), /contact details/);
    assert.doesNotMatch(textOf(refused), /limited to/);
  }
  assert.notEqual((await ask(request)).json.result.isError, true);
  assert.notEqual((await ask(request)).json.result.isError, true);
  const third = await ask(request); // the vector of this request was remembered: the call counts all the same
  assert.equal(third.status, 200, 'a tool error, not an HTTP error: the model reads it');
  assert.equal(third.json.result.isError, true);
  assert.match(textOf(third), /^jobContext の search_by_meaning は現在、呼び出しが集中しています。約\d+秒待ってから、[^\n]*?search_jobs、get_job、get_company、filter_jobs、similar_jobs、job_search_guide はこの上限の対象ではなく、引き続き使えます。\nsearch_by_meaning is receiving too many calls in a short time, a limit shared by everyone who uses it\. Try again in about \d+ seconds?\. Do not call again before then, and do not call in a loop\. search_jobs, get_job, get_company, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used\.$/, 'Japanese first, a line of English, no number of the settings, and a true word about the other tools');
  // match_resume counts apart: its one call a minute is still there, and then it is limited by its own rule
  const resume = '経理の実務経験が5年あります。';
  assert.notEqual((await call(base, 'match_resume', { resume })).json.result.isError, true);
  const limited = await call(base, 'match_resume', { resume });
  assert.match(textOf(limited), /^jobContext の match_resume は現在、呼び出しが集中しています。/);
  assert.match(textOf(limited), /search_jobs, get_job, get_company, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used\.$/, 'search_by_meaning has a limit, so it is not named as one that has none');
  for (const free of [['search_jobs', { query: '経理' }], ['filter_jobs', {}]]) assert.notEqual((await call(base, ...free)).json.result.isError, true, free[0]);
  clock += 61_000;
  assert.notEqual((await ask(request)).json.result.isError, true, 'the minute is over: the third of the day');
  const fourth = await ask(request);
  assert.equal(fourth.json.result.isError, true);
  assert.match(textOf(fourth), /Try again in about \d+ hours?\./, 'the day is what is full now');
  assert.ok(!logs.join('\n').includes('経理'), 'what was asked is not in the log');
  assert.match(logs.join('\n'), /match_resume 1 call a minute, search_by_meaning 2 calls a minute and 3 a day/, 'the start says both limits');
});

t('a tool that has no limit is named in the message of one that has: match_resume where its limits are off, and not where the operator left it out of the tools', async () => {
  const { base } = await start({ meaningRate: 1, meaningDaily: 0, matchRate: 0, matchDaily: 0, httpRate: 0 });
  const request = '経理 月次決算 東京';
  const ask = () => call(base, 'search_by_meaning', { request });
  assert.notEqual((await ask()).json.result.isError, true);
  assert.match((await ask()).json.result.content[0].text, /^jobContext の search_by_meaning は現在、呼び出しが集中しています。約\d+秒待ってから、[^\n]*?search_jobs、get_job、get_company、match_resume、filter_jobs、similar_jobs、job_search_guide はこの上限の対象ではなく、引き続き使えます。\nsearch_by_meaning is receiving too many calls in a short time, a limit shared by everyone who uses it\. Try again in about \d+ seconds?\. Do not call again before then, and do not call in a loop\. search_jobs, get_job, get_company, match_resume, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used\.$/);
  const off = await start({ meaningRate: 1, meaningDaily: 0, httpRate: 0, matchResume: 'off' });
  const askOff = () => call(off.base, 'search_by_meaning', { request });
  await askOff();
  assert.match((await askOff()).json.result.content[0].text, /search_jobs, get_job, get_company, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used\.$/);
  assert.doesNotMatch(off.logs.join('\n'), /match_resume/, 'the start does not speak of a tool that is not there');
  assert.match(off.logs.join('\n'), /search_by_meaning 1 call a minute/);
  const none = await start({ meaningRate: 0, meaningDaily: 0, matchRate: 0, matchDaily: 0, httpRate: 0 });
  for (let i = 0; i < 4; i++) assert.notEqual((await call(none.base, 'search_by_meaning', { request })).json.result.isError, true, 'no limit');
  assert.match(none.logs.join('\n'), /match_resume unlimited, search_by_meaning unlimited/);
  // one call and one call: the words are singular, with the minute and with the day alone (review of slices 4 to 6: "1 calls a minute")
  const day = await start({ meaningRate: 0, meaningDaily: 1, matchRate: 1, matchDaily: 1, httpRate: 0 });
  assert.match(day.logs.join('\n'), /match_resume 1 call a minute and 1 a day, search_by_meaning 1 call a day/);
  await call(day.base, 'search_by_meaning', { request });
  assert.match((await call(day.base, 'search_by_meaning', { request })).json.result.content[0].text, /^jobContext の search_by_meaning は、直近24時間の利用上限に達しました。約24時間後に/, 'the day of a tool is the last 24 hours (a sliding window), said so');
});

t('every request of the token counts against a limit of its own: 429 with Retry-After; refused requests (404) cost nothing', async () => {
  let clock = 5_000_000;
  const { base } = await start({ httpRate: 5 }, { now: () => clock });
  for (let i = 0; i < 20; i++) assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, authorization: 'Bearer wrong' }, body: '{}' })).status, 404);
  for (let i = 0; i < 5; i++) assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200, `request ${i + 1}`);
  const limited = await rpc(base, '/mcp', 'tools/list');
  assert.equal(limited.status, 429);
  assert.equal(limited.text, '');
  assert.match(limited.headers.get('retry-after'), /^\d+$/);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1 && Number(limited.headers.get('retry-after')) <= 60);
  assert.equal((await fetch(`${base}/healthz`)).status, 200, '/healthz is not counted');
  assert.equal((await fetch(`${base}/health`)).status, 200, '/health is not counted either');
  clock += 61_000;
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200, 'a minute later');
});

t('only so many requests are answered at once, the others get a 503 at once; a slot is free again when the work is done', async () => {
  const release = deferred();
  const slow = { ...fx.embedder, embed: async (...args) => { await release.promise; return fx.embedder.embed(...args); } };
  const { base, app } = await start({ httpMaxConcurrent: 2, httpRate: 0 }, { embedder: slow });
  const resume = '経理の実務経験が5年あります。';
  const running = [call(base, 'match_resume', { resume }), call(base, 'match_resume', { resume })];
  while (app.stats.inflight < 2) await new Promise((r) => setTimeout(r, 5));
  const busy = await rpc(base, '/mcp', 'tools/list');
  assert.equal(busy.status, 503);
  assert.equal(busy.text, '');
  assert.equal(busy.headers.get('retry-after'), '1');
  assert.equal((await fetch(`${base}/healthz`)).status, 200, 'the health check does not wait in line');
  assert.equal((await fetch(`${base}/health`)).status, 200, 'under its other name neither');
  release.resolve();
  for (const answer of await Promise.all(running)) assert.equal(answer.status, 200);
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200);
  assert.equal(app.stats.inflight, 0);
});

// ---- a refusal that a client can read (a bare HTTP status shows an error and the client reads nothing) -------------------------------------------------------------------------------------------------------------------------------------
// claude.ai shows "Invalid content from server" for a bare HTTP status, and the MCP SDK client throws (SdkHttpError, status 429 or 503, no text). A tools/call that the rate of the token (429) or the
// guard on requests at once (503) refuses is therefore answered as a tool: HTTP 200 and a JSON-RPC result with isError that says the service is busy and when to try again, in seconds. The other
// requests (initialize, tools/list, notifications, batches, a body that is not JSON) keep the bare status and the Retry-After; the values of the limits did not change.
const BUSY = /^jobContext is busy: /;
const toolCall = (id, name = 'search_jobs', args = { query: '経理' }) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const post = (base, body, headers = {}) => fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer, ...headers }, body });
const refusedText = (result) => result.content.map((c) => c.text).join('\n');

t('a tool call that the rate of the token refuses comes back as a tool result through the SDK client (no exception): jobContext is busy, and in how many seconds to try again; it works again when the minute is over', async () => {
  let clock = 9_000_000;
  const { base, app } = await start({ httpRate: 6 }, { now: () => clock });
  const client = await connect(`${base}/mcp`, bearer); // initialize and its notification: two requests of the six
  for (let i = 0; i < 4; i++) assert.notEqual((await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).isError, true, `call ${i + 1}`);
  const refused = await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } }); // the seventh request of the minute
  assert.equal(refused.isError, true, 'a tool result, not a thrown error');
  assert.equal(refused.content.length, 1);
  assert.equal(refused.content[0].type, 'text');
  assert.match(refused.content[0].text, BUSY);
  assert.match(refused.content[0].text, /at most 6 requests a minute, shared by everyone who uses it, and that many have been made\./, 'and why: the limit is shared by everyone who uses the service, not one connection\'s (pre-deploy review)');
  assert.doesNotMatch(refused.content[0].text, /this connection|token|secret|bearer/i, 'and says nothing of how the limit is kept');
  assert.match(refused.content[0].text, /Try again in about 60 seconds\./, 'the oldest request of the minute leaves its window in 60 seconds of this clock');
  assert.match(refused.content[0].text, /Do not call again before then, and do not call in a loop\.$/);
  assert.equal(app.stats.limited, 1);
  assert.equal(app.stats.told, 1, 'told as a tool result');
  clock += 61_000;
  assert.notEqual((await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).isError, true, 'a minute later');
});

t('the same on the wire: HTTP 200, JSON, the id of the request (a number or a text) and a result with isError; a client of the 2026 revision gets resultType complete; Retry-After is not needed, the text says when', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  let clock = 9_500_000;
  const { base } = await start({ httpRate: 2 }, { now: () => clock });
  assert.equal((await post(base, toolCall(1))).status, 200);
  assert.equal((await post(base, toolCall(2))).status, 200);
  const legacy = await post(base, toolCall(3), { 'mcp-protocol-version': '2025-06-18' });
  assert.equal(legacy.status, 200);
  assert.match(legacy.headers.get('content-type'), /^application\/json/);
  const body = await legacy.json();
  assert.equal(body.jsonrpc, '2.0');
  assert.equal(body.id, 3);
  assert.equal(body.result.isError, true);
  assert.match(refusedText(body.result), BUSY);
  assert.ok(!('resultType' in body.result), 'a client of the 2025 revisions knows no resultType');
  assert.ok(!('error' in body));
  const text = await post(base, toolCall('abc-123'), { 'mcp-protocol-version': '2025-06-18' });
  assert.equal((await text.json()).id, 'abc-123', 'the id is echoed as it came, a text too');
  const modern = await post(base, JSON.stringify({ jsonrpc: '2.0', id: 'm-1', method: 'tools/call', params: { name: 'search_jobs', arguments: { query: '経理' }, _meta: meta } }), { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'search_jobs' });
  assert.equal(modern.status, 200);
  const result = (await modern.json());
  assert.equal(result.id, 'm-1');
  assert.equal(result.result.isError, true);
  assert.equal(result.result.resultType, 'complete', 'the discriminator of the 2026 revision');
  assert.match(refusedText(result.result), BUSY);
});

t('the guard on requests at once says it the same way: a tool call that finds every place taken is told as a tool result, with one second to wait; the places are not charged to it, and the place of the work that was running is free when it ends', async () => {
  const release = deferred();
  const slow = { ...fx.embedder, embed: async (...args) => { await release.promise; return fx.embedder.embed(...args); } };
  const { base, app } = await start({ httpMaxConcurrent: 2, httpRate: 0 }, { embedder: slow });
  const resume = '経理の実務経験が5年あります。';
  const running = [call(base, 'match_resume', { resume }), call(base, 'match_resume', { resume })];
  while (app.stats.inflight < 2) await new Promise((r) => setTimeout(r, 5));
  const client = await connect(`${base}/mcp`, bearer).catch(() => null); // the handshake is refused too (bare 503): a client that has not connected yet has nothing to be told
  assert.equal(client, null, 'initialize keeps the bare status');
  const busy = await post(base, toolCall(5, 'get_job', { id: 'a-b' }));
  assert.equal(busy.status, 200);
  const body = await busy.json();
  assert.equal(body.id, 5);
  assert.equal(body.result.isError, true);
  assert.match(refusedText(body.result), /^jobContext is busy: it is answering 2 requests already, the most it takes at once\. Try again in about 1 second\./);
  assert.equal(app.stats.inflight, 2, 'a refusal takes no place');
  assert.equal(app.stats.limited >= 2 && app.stats.told === 1, true);
  release.resolve();
  for (const answer of await Promise.all(running)) assert.equal(answer.status, 200);
  assert.equal(app.stats.inflight, 0);
  const served = await post(base, toolCall(6));
  assert.equal(served.status, 200);
  assert.notEqual((await served.json()).result.isError, true, 'and it is served once the work has ended');
});

t('everything that is not one tool call keeps the bare status and the Retry-After: tools/list, initialize, a notification, a tools/call with no id, a batch, a body that is not JSON, a body over the limit, a call whose id is null', async () => {
  let clock = 9_700_000;
  const { base } = await start({ httpRate: 1, httpMaxBody: 4000 }, { now: () => clock });
  assert.equal((await post(base, toolCall(1))).status, 200);
  const kinds = {
    'tools/list': JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    initialize: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
    notification: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    'tools/call with no id': JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'search_jobs', arguments: { query: '経理' } } }),
    'tools/call with a null id': JSON.stringify({ jsonrpc: '2.0', id: null, method: 'tools/call', params: { name: 'search_jobs', arguments: { query: '経理' } } }),
    'a batch': JSON.stringify([JSON.parse(toolCall(1))]),
    'not JSON': '{not json',
    'a body over the limit': JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_jobs', arguments: { query: 'x'.repeat(5000) } } }),
    'a number, not a message': '7',
  };
  for (const [what, body] of Object.entries(kinds)) {
    const refused = await post(base, body);
    assert.equal(refused.status, 429, what);
    assert.equal(await refused.text(), '', `${what}: nothing is said`);
    assert.match(refused.headers.get('retry-after'), /^\d+$/, what);
  }
});

t('the limits themselves are what they were: 120 requests a minute for the token and 8 at once by default', () => {
  assert.equal(DEFAULTS.httpRate, 120);
  assert.equal(DEFAULTS.httpMaxConcurrent, 8);
});

t('an answer that takes too long is a 504 and gives its slot back at once, however the work behind it ends: a tool that never returns does not lock the server', async () => {
  const release = deferred();
  const slow = { ...fx.embedder, embed: async (...args) => { await release.promise; return fx.embedder.embed(...args); } };
  const { base, app } = await start({ httpTimeoutSeconds: 1, httpMaxConcurrent: 2, httpRate: 0, matchRate: 0, matchDaily: 0 }, { embedder: slow });
  const resume = '経理の実務経験が5年あります。';
  for (let round = 1; round <= 3; round++) { // three rounds of two calls that never come back: with the slots held for ever the second round would be refused
    const started = performance.now();
    const late = await Promise.all([call(base, 'match_resume', { resume }), call(base, 'match_resume', { resume })]);
    const took = performance.now() - started;
    assert.deepEqual(late.map((answer) => answer.status), [504, 504], `round ${round}`);
    assert.deepEqual(late.map((answer) => answer.text), ['', '']);
    assert.ok(took >= 900 && took < 4000, `after about a second (${Math.round(took)} ms)`);
    assert.equal(app.stats.inflight, 0, 'the slots are free when the answer is given up on');
  }
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200, 'and the server answers');
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal(app.stats.abandoned, 6, 'the work behind the answers is counted, for the operator to see');
  release.resolve();
  while (app.stats.abandoned > 0) await new Promise((r) => setTimeout(r, 5));
  assert.equal(app.stats.abandoned, 0, 'and not counted any more when it ends');
});

t('the same on the 2026 route, whose work is told to stop when the answer is given up on', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const real = await openService({ db: fx.path, http: 0 }, { embedder: fx.embedder, log: () => {} });
  toClose.push(async () => real.close());
  const hangs = { ...real, tools: { ...real.tools, get_job: { ...real.tools.get_job, handler: () => new Promise(() => {}) } } };
  const { base, app } = await start({ httpTimeoutSeconds: 1, httpMaxConcurrent: 1, httpRate: 0 }, { service: hangs });
  const hanging = () => fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'get_job' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_job', arguments: { id: 'a-b' }, _meta: meta } }) });
  assert.equal((await hanging()).status, 504);
  assert.equal(app.stats.inflight, 0);
  assert.equal((await hanging()).status, 504, 'the only slot was free again');
  assert.equal(app.stats.inflight, 0);
});

t('a client that hangs up gives its slot back at once, and a batch of the kind that hung the server is refused before it takes one', async () => {
  const release = deferred();
  const slow = { ...fx.embedder, embed: async (...args) => { await release.promise; return fx.embedder.embed(...args); } };
  const { base, app } = await start({ httpMaxConcurrent: 1, httpRate: 0, matchRate: 0, matchDaily: 0 }, { embedder: slow });
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'match_resume', arguments: { resume: '経理の実務経験が5年あります。' } } });
  const socket = net.connect(app.server.address().port, '127.0.0.1');
  socket.on('error', () => {});
  socket.write(`POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  while (app.stats.inflight < 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 503, 'the only slot is in use');
  const hungUp = performance.now();
  socket.destroy();
  while (app.stats.inflight > 0 && performance.now() - hungUp < 3000) await new Promise((r) => setTimeout(r, 5));
  assert.equal(app.stats.inflight, 0, 'the client went away: its slot is free within moments (not when the answer would have timed out), although the work has not ended');
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200);
  release.resolve();
});

t('a JSON-RPC batch is refused on both routes before it is read by anything: the server keeps no session, so a batch has nothing to gain, and one that cancels its own request never gets an answer', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const { base, logs, app } = await start({ httpTimeoutSeconds: 5, httpRate: 0 });
  const tool = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const shapes = {
    'a request and its cancellation': [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }],
    'a tool call and its cancellation': [tool(1, 'search_jobs', { query: '経理' }), { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'x' } }],
    'two tool calls': [tool(1, 'search_jobs', { query: '経理' }), tool(2, 'search_jobs', { query: '営業' })],
    'a hundred tool calls': Array.from({ length: 100 }, (_, n) => tool(n + 1, 'search_jobs', { query: '経理' })),
    'one tool call in an array': [tool(1, 'search_jobs', { query: '経理' })],
    'an empty array': [],
    'an array in an array': [[tool(1, 'search_jobs', { query: '経理' })]],
    'notifications only': [{ jsonrpc: '2.0', method: 'notifications/initialized' }],
  };
  const sent = [];
  for (const [label, shape] of Object.entries(shapes)) {
    for (const [route, extra] of [['2025', { 'mcp-protocol-version': '2025-06-18' }], ['2026', { 'mcp-protocol-version': '2026-07-28' }]]) {
      for (const prefix of ['', ' \n\t', '\r\n', '﻿', '﻿\r\n']) { // a UTF-8 BOM is stripped by the decoder behind the guard, so it must not hide the array either
        const started = performance.now();
        const response = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer, ...extra }, body: prefix + JSON.stringify(shape) });
        const text = await response.text();
        sent.push(label);
        assert.equal(response.status, 400, `${label} (${route}, prefix ${JSON.stringify(prefix)}): ${text.slice(0, 100)}`);
        assert.match(response.headers.get('content-type'), /^application\/json/);
        const answer = JSON.parse(text);
        assert.deepEqual([answer.jsonrpc, answer.error.code, answer.id], ['2.0', -32600, null]);
        assert.match(answer.error.message, /batch/i);
        assert.doesNotMatch(text, /\bat \w+.*\.mjs|stack/i);
        assert.ok(performance.now() - started < 1500, `${label}: answered at once`);
      }
    }
  }
  assert.equal(sent.length, Object.keys(shapes).length * 10);
  assert.equal(app.stats.inflight, 0);
  assert.ok(!logs.some((line) => /^(search_jobs|get_job|match_resume|filter_jobs) \d+ ms/.test(line)), 'no tool ran for any of them');
  // two messages in one body are no batch and no way round it: the body is not JSON
  const twice = JSON.stringify(tool(1, 'search_jobs', { query: '経理' }));
  const concatenated = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: `${twice}${twice}` });
  assert.ok(concatenated.status >= 400 && concatenated.status < 500, String(concatenated.status));
  assert.ok(!logs.some((line) => /^search_jobs \d+ ms/.test(line)), 'and no tool ran for them either');
  // a single message still works, with the array syntax only refused
  assert.equal((await call(base, 'search_jobs', { query: '経理' })).status, 200);
  assert.equal(logs.filter((line) => /^search_jobs \d+ ms/.test(line)).length, 1);
  void meta;
});

t('eight batches of the kind that locked the server up for good (a request and its cancellation) leave it answering, and nothing is left in flight', async () => {
  const { base, app } = await start({ httpTimeoutSeconds: 3 });
  const body = '[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}]';
  const eight = await Promise.all(Array.from({ length: 8 }, () => fetch(`${base}/${TOKEN}/mcp`, { method: 'POST', headers: JSON_HEADERS, body }).then((r) => r.status)));
  assert.deepEqual(eight, Array(8).fill(400));
  assert.equal(app.stats.inflight, 0);
  assert.equal((await call(base, 'search_jobs', { query: '経理' })).status, 200);
  assert.equal((await rpc(base, '/mcp', 'tools/list')).status, 200);
});

t('the connection has timeouts of its own: a header that never ends and a body that never comes are cut off, and the server says how long it waits', async () => {
  const { app } = await start();
  assert.deepEqual([app.server.headersTimeout, app.server.requestTimeout, app.server.keepAliveTimeout, app.server.maxHeaderSize], [10_000, 30_000, 5_000, 16_384]);
  assert.equal(app.server.connectionsCheckingInterval, 1_000, 'checked every second, not every 30');
  assert.equal(app.server.timeout, 90_000, 'a socket that does nothing for the time of an answer and 30 seconds is dropped: the client that never reads what it asked for');
  const quick = await start({}, { timeouts: { headersMs: 300, requestMs: 600 } });
  const closedAfter = (written) => new Promise((resolve) => {
    const socket = net.connect(quick.port, '127.0.0.1');
    const started = performance.now();
    socket.on('data', () => {});
    socket.on('close', () => resolve(performance.now() - started));
    socket.write(written);
  });
  const header = await closedAfter('POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer abc');
  assert.ok(header < 4000, `a header that never ends: closed after ${Math.round(header)} ms`);
  const body = await closedAfter(`POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`);
  assert.ok(body < 4000, `a body that never comes: closed after ${Math.round(body)} ms`);
  assert.equal((await fetch(`${quick.base}/healthz`)).status, 200);
});

// ---- what is said and what is not -------------------------------------------------------------------------------------------------------------------------------------------------
t('the log has the tool, the time and the sizes of a call and never the secret, the query, the profile, the filter or the company that was asked for', async () => {
  const { base, logs, app } = await start();
  const client = await connect(`${base}/${TOKEN}/mcp`);
  await client.callTool({ name: 'search_jobs', arguments: { query: 'SECRETQUERYWORD', company: 'SECRETCOMPANY' } }); // an error: there is no such company
  await client.callTool({ name: 'search_jobs', arguments: { query: 'SECRETQUERYWORD' } });
  await client.callTool({ name: 'filter_jobs', arguments: { location: 'SECRETLOCATION', query: 'SECRETQUERYWORD' } });
  await client.callTool({ name: 'match_resume', arguments: { resume: 'SECRETRESUMEWORD 経理の経験', filter: { location: 'SECRETFILTER' } } });
  await client.callTool({ name: 'match_resume', arguments: { resume: 'SECRETRESUMEWORD 経理の経験' } });
  await client.callTool({ name: 'get_job', arguments: { id: 'SECRETID-is-not-an-id' } });
  await fetch(`${base}/${TOKEN}x/mcp`, { method: 'POST', body: '{}' });
  await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: '{"jsonrpc":"2.0","id":1,"method":"SECRETMETHOD' });
  await app.close();
  const all = logs.join('\n');
  for (const secret of [TOKEN, TOKEN.slice(0, 20), 'SECRETQUERYWORD', 'SECRETCOMPANY', 'SECRETLOCATION', 'SECRETRESUMEWORD', 'SECRETFILTER', 'SECRETID', 'SECRETMETHOD']) assert.ok(!all.includes(secret), `${secret} is in the log:\n${all}`);
  assert.match(all, /^search_jobs \d+ ms, \d+ chars$/m);
  assert.match(all, /^search_jobs \d+ ms, \d+ chars, error: no_company$/m, 'a failure ends with its kind, a word of a fixed list');
  assert.match(all, /^match_resume \d+ ms, \d+ chars$/m);
  assert.match(all, /^get_job \d+ ms, \d+ chars, error: invalid_id$/m);
  assert.match(all, /^HTTP mode: listening on 127\.0\.0\.1:\d+/m);
  assert.match(all, /^HTTP mode: listening on 127\.0\.0\.1:\d+;.*, \/health and \/healthz are open;/m, 'the start line names both health paths');
  assert.match(all, /^http POST mcp 200 \d+ ms, \d+ bytes in, \d+ bytes out$/m);
});

t('a call that fails ends its log line with the kind of failure, a word of a fixed list, and nothing of the request: no_company (also for get_company), invalid_query, invalid_offset, no_posting, invalid_id, rate_limited, and failed for a bug', async () => {
  const { base, logs, app } = await start({ matchRate: 1, matchDaily: 0, httpRate: 0 });
  const client = await connect(`${base}/${TOKEN}/mcp`);
  const id = jobId(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1]);
  const asked = [
    ['filter_jobs', { company: 'SECRETCOMPANY' }, 'no_company'],
    ['search_jobs', { query: '経理', company: 'SECRETCOMPANY' }, 'no_company'],
    ['search_jobs', { query: 'S' }, 'invalid_query'],
    ['get_job', { id, offset: 9_000_000 }, 'invalid_offset'],
    ['get_job', { id: '0999000002001-000000000000' }, 'no_posting'],
    ['get_job', { id: 'SECRETID-is-not-an-id' }, 'invalid_id'],
    ['get_company', { company: 'SECRETCOMPANY' }, 'no_company'],
    ['get_company', { company: '架空' }, null],
    ['match_resume', { resume: 'SECRETPROFILE 経理の経験' }, null], // the one call the limit allows
    ['match_resume', { resume: 'SECRETPROFILE 経理の経験' }, 'rate_limited'],
  ];
  for (const [name, args] of asked) await client.callTool({ name, arguments: args });
  await app.close();
  const calls = logs.filter((line) => /^(search_jobs|filter_jobs|get_job|get_company|match_resume) \d+ ms, \d+ chars/.test(line));
  assert.equal(calls.length, asked.length, logs.join('\n'));
  asked.forEach(([name, , kind], n) => assert.match(calls[n], new RegExp(`^${name} \\d+ ms, \\d+ chars${kind ? `, error: ${kind}` : '$'}$`), calls[n]));
  assert.doesNotMatch(logs.join('\n'), /SECRET/, 'nothing of the request');
  // the kinds that a line can end with are the words of errors.mjs and no others
  const { ERROR_KINDS } = await import('./errors.mjs');
  for (const line of logs) { const kind = /, error: (\S+)$/.exec(line)?.[1]; if (kind) assert.ok(Object.hasOwn(ERROR_KINDS, kind), line); }
});

t('a call whose arguments break the schema never reaches the server\'s code: the SDK answers it with a tool result (isError: true, "Input validation error: ..."), not a protocol error, and the log has no line of a tool call for it', async () => {
  const { base, logs, app } = await start();
  const client = await connect(`${base}/${TOKEN}/mcp`);
  const broken = await client.callTool({ name: 'search_jobs', arguments: { query: 'SECRETQUERYWORD', limit: 0 } }); // resolves: nothing is thrown at the client
  assert.equal(broken.isError, true);
  assert.match(broken.content[0].text, /^Input validation error: Invalid arguments for tool search_jobs: limit: /);
  const another = await client.callTool({ name: 'filter_jobs', arguments: { company: '' } });
  assert.equal(another.isError, true);
  assert.match(another.content[0].text, /^Input validation error: Invalid arguments for tool filter_jobs: company: /);
  await app.close();
  assert.deepEqual(logs.filter((line) => /^(search_jobs|filter_jobs|get_job|match_resume) \d+ ms/.test(line)), [], logs.join('\n'));
  assert.doesNotMatch(logs.join('\n'), /SECRETQUERYWORD/);
});

t('a failure inside a tool is a plain message to the model, with no stack and no file name, and a line for the operator with the kind of error and where, not what was asked', async () => {
  const logs = [];
  const real = await openService({ db: fx.path, http: 0 }, { embedder: fx.embedder, log: () => {} });
  toClose.push(async () => real.close());
  const hostile = { ...real, tools: { ...real.tools, filter_jobs: { ...real.tools.filter_jobs, handler: async (args) => { throw new TypeError(`internal detail about ${JSON.stringify(args)} at /srv/someone/secret/path.mjs`); } } } };
  const { base, logs: seen } = await start({}, { service: hostile });
  const client = await connect(`${base}/mcp`, bearer);
  const result = await client.callTool({ name: 'filter_jobs', arguments: { query: 'SECRETQUERYWORD' } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^The server failed to answer this request/);
  assert.doesNotMatch(result.content[0].text, /internal detail|SECRETQUERYWORD|\.mjs|\bat \w|node_modules|Error:/);
  assert.match(seen.join('\n'), /^unexpected error: TypeError\b/m);
  assert.match(seen.join('\n'), /^filter_jobs \d+ ms, \d+ chars, error: failed$/m, 'and the line of the call says it was a failure the server did not expect');
  assert.doesNotMatch(seen.join('\n'), /internal detail|SECRETQUERYWORD|someone/, 'the log has the kind of error, not its words');
  // an error of the tools' own kind (guarded in tools.mjs): the database closed under a running server
  const { base: base2, service: closing, logs: seen2 } = await start();
  closing.close();
  const c2 = await connect(`${base2}/mcp`, bearer);
  const broken = await c2.callTool({ name: 'search_jobs', arguments: { query: 'SECRETQUERYWORD' } });
  assert.equal(broken.isError, true);
  assert.doesNotMatch(broken.content[0].text, /not open|\.mjs|\bat \w|SECRETQUERYWORD/);
  assert.match(seen2.join('\n'), /unexpected error: \w+/);
  assert.doesNotMatch(seen2.join('\n'), /SECRETQUERYWORD|not open/);
  void logs;
});

t('a request that is not JSON-RPC at all gets a JSON-RPC error without a stack, and the log says that something was wrong, not what', async () => {
  const { base, logs } = await start();
  const response = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...JSON_HEADERS, ...bearer }, body: '{"jsonrpc":"2.0","id":"SECRETIDVALUE","method":"nonsense/SECRETMETHOD","params":{"SECRETKEY":1}}' });
  const text = await response.text();
  assert.ok(response.status === 200 || response.status === 400, String(response.status));
  assert.doesNotMatch(text, /\bat \w+.*\.mjs|node_modules|stack/i);
  assert.ok(!logs.join('\n').includes('SECRETMETHOD') && !logs.join('\n').includes('SECRETKEY'));
});

// ---- the defaults of the HTTP mode ------------------------------------------------------------------------------------------------------------------------------------------------
t('HTTP mode serves the public face by default (ai_restricted postings excluded, part-time-only postings hidden) unless the operator says otherwise, and listens on this machine only', async () => {
  const pub = await start();
  assert.equal(pub.host, '127.0.0.1');
  assert.equal(pub.app.server.address().address, '127.0.0.1');
  const restricted = jobId('0999000002004', 'https://en-gage.example/selmina/10');
  const search = async (server, query) => payload((await (await connect(`${server.base}/mcp`, bearer)).callTool({ name: 'search_jobs', arguments: { query } })));
  assert.equal((await search(pub, 'ZETAUNIQUE')).results.length, 0, 'public mode: the postings of sites that bar AI crawlers are not served');
  const c = await connect(`${pub.base}/mcp`, bearer);
  assert.equal((await c.callTool({ name: 'get_job', arguments: { id: restricted } })).isError, true);
  const open = await start({ aiRestricted: 'serve' });
  assert.equal((await search(open, 'ZETAUNIQUE')).results.length, 2, 'the operator can say otherwise');
  const fielded = await start({}, { db: fxFields.path });
  const found = await search(fielded, 'FIELDEDWORD');
  assert.deepEqual(found.results.map((r) => r.url), ['https://fielded.example/regular'], 'the posting that offers part-time work only is hidden, as in the stdio server');
});

t('listening beyond this machine is possible and is said, and the secret is not in what is said', async () => {
  const { logs, host } = await start({ httpHost: '0.0.0.0' });
  assert.equal(host, '0.0.0.0');
  assert.match(logs.join('\n'), /WARNING: listening on 0\.0\.0\.0, not only on this machine/);
  assert.ok(!logs.join('\n').includes(TOKEN));
});

t('behind the HTTPS front end of a platform (Cloud Run) the server says so instead of warning: the warning is for a server that strangers reach without TLS, and it is still given when the operator did not say there is a front end', async () => {
  const { logs, host } = await start({ httpHost: '0.0.0.0' }, { behindProxy: true });
  assert.equal(host, '0.0.0.0');
  const text = logs.join('\n');
  assert.match(text, /^listening on 0\.0\.0\.0 behind the platform's HTTPS front end; the secret is what keeps strangers out$/m);
  assert.doesNotMatch(text, /WARNING/);
  assert.ok(!text.includes(TOKEN));
  const alone = await start({ httpHost: '0.0.0.0' });
  assert.match(alone.logs.join('\n'), /WARNING: listening on 0\.0\.0\.0, not only on this machine/);
  const local = await start({}, { behindProxy: true });
  assert.doesNotMatch(local.logs.join('\n'), /WARNING|front end/, 'on this machine only there is nothing to say');
});

t('an idle connection is kept for as long as keepAliveMs says (a front end that reuses its connections must not find them closed), is not cut by the header timeout while it idles, and is closed after that', async () => {
  const { app, port } = await start({}, { timeouts: { headersMs: 400, requestMs: 2000, keepAliveMs: 2500 } });
  assert.equal(app.server.keepAliveTimeout, 2500);
  const socket = net.connect(port, '127.0.0.1');
  const heard = [];
  let closedAt = null;
  const t0 = performance.now();
  socket.on('data', (d) => heard.push(String(d).split('\r\n')[0]));
  socket.on('close', () => { closedAt = performance.now() - t0; });
  await new Promise((resolve) => socket.once('connect', resolve));
  const ask = 'GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n';
  socket.write(ask);
  await new Promise((resolve) => setTimeout(resolve, 1500)); // longer than the header timeout, shorter than the keep-alive
  assert.equal(closedAt, null, 'still open');
  socket.write(ask);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(heard, ['HTTP/1.1 200 OK', 'HTTP/1.1 200 OK'], 'both requests were answered on the one connection');
  await new Promise((resolve) => { const check = setInterval(() => { if (closedAt !== null || performance.now() - t0 > 7000) { clearInterval(check); resolve(); } }, 50); });
  assert.ok(closedAt !== null && closedAt < 6000, `closed after the keep-alive time (${closedAt === null ? 'never' : Math.round(closedAt)} ms)`);
  socket.destroy();
  const defaults = await start();
  assert.equal(defaults.app.server.keepAliveTimeout, 5000, 'unchanged when nothing is said');
  assert.doesNotMatch(defaults.logs.join('\n'), /idle connections/, 'and nothing is said about it');
  const longer = await start({}, { timeouts: { keepAliveMs: 620_000 } });
  assert.match(longer.logs.join('\n'), /^HTTP mode: listening on 127\.0\.0\.1:\d+;.*; idle connections are kept for 620 s$/m);
});

// ---- the vector index is loaded before the first request ------------------------------------------------------------------------------------------------------------------------
t('the vector index is loaded at start, before the server listens, so that the first match_resume does not pay for it; a database without vectors still starts', async () => {
  const { logs } = await start();
  const text = logs.join('\n');
  assert.ok(text.indexOf('vector index loaded') >= 0 && text.indexOf('vector index loaded') < text.indexOf('HTTP mode: listening'), `loaded first:\n${text}`);
  const bare = await start({}, { db: fxNoVectors.path });
  assert.match(bare.logs.join('\n'), /HTTP mode: listening/);
  assert.match(bare.logs.join('\n'), /vector index: not loaded at start \(the vector search is not available: this database has no vectors/);
  const client = await connect(`${bare.base}/mcp`, bearer);
  const result = await client.callTool({ name: 'match_resume', arguments: { resume: '経理の経験' } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /not available/);
  assert.notEqual((await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).isError, true, 'the rest works');
});

// ---- the process: server.mjs --http ----------------------------------------------------------------------------------------------------------------------------------------------
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JC_MCP_') && !name.startsWith('VECTORS_')));
function run(args, env = {}) {
  const child = spawn(process.execPath, [SERVER, '--db', fx.path, '--fake', ...args], { env: { ...cleanEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const stderr = [];
  let stdout = '';
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  toClose.push(async () => { child.kill('SIGKILL'); });
  const port = async () => { for (let i = 0; i < 400; i++) { const m = /listening on 127\.0\.0\.1:(\d+)/.exec(stderr.join('')); if (m) return Number(m[1]); await new Promise((r) => setTimeout(r, 25)); } throw new Error(`no port in:\n${stderr.join('')}`); };
  return { child, stderr, exited, port, stdout: () => stdout };
}

t('node server.mjs --http: refuses to start without a good secret (exit code 2, a message that does not repeat it), serves with one, answers /healthz, and stops on SIGTERM', async () => {
  for (const [env, pattern] of [[{}, /JC_MCP_TOKEN is not set/], [{ JC_MCP_TOKEN: 'short-secret-1234' }, /17 characters long; the HTTP mode needs at least 32/], [{ JC_MCP_TOKEN: `${'ab'.repeat(20)}/../` }, /may hold only letters, digits/]]) {
    const refused = run(['--http', '0'], env);
    const { code } = await refused.exited;
    assert.equal(code, 2, refused.stderr.join(''));
    assert.match(refused.stderr.join(''), pattern);
    assert.ok(!refused.stderr.join('').includes(env.JC_MCP_TOKEN ?? '@@'), 'the secret is not repeated');
    assert.equal(refused.stdout(), '', 'stdout belongs to nobody in this mode, and says nothing');
  }
  const secret = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
  const server = run(['--http', '0'], { JC_MCP_TOKEN: secret });
  const port = await server.port();
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status, 404);
  const client = new Client({ name: 'process', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/${secret}/mcp`)));
  assert.equal((await client.listTools()).tools.length, 8);
  assert.notEqual((await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).isError, true);
  assert.equal(payload(await client.callTool({ name: 'search_jobs', arguments: { query: 'ZETAUNIQUE' } })).results.length, 0, 'public by default');
  await client.close();
  server.child.kill('SIGTERM');
  const { code, signal } = await server.exited;
  assert.ok(code === 0 || signal === 'SIGTERM', `stopped (${code} ${signal})`);
  const log = server.stderr.join('');
  assert.ok(!log.includes(secret), 'the secret is in the log');
  assert.match(log, /HTTP mode: listening on 127\.0\.0\.1:\d+/);
  assert.match(log, /ai_restricted postings: excluded; part-time-only postings: /, 'public by default, and said at start');
  assert.equal(server.stdout(), '');
});

t('node server.mjs --http on a database that has no vectors of the embedder: it starts, says once that the vector index was not loaded, and the other tools work', async () => {
  const secret = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
  const server = run(['--http', '0', '--db', fxNoVectors.path], { JC_MCP_TOKEN: secret });
  const port = await server.port();
  const log = server.stderr.join('');
  assert.equal((log.match(/vector index: not loaded at start/g) ?? []).length, 1, `said once:\n${log}`);
  assert.match(log, /vector index: not loaded at start \(the vector search is not available: this database has no vectors/);
  const client = new Client({ name: 'novectors', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/${secret}/mcp`)));
  assert.notEqual((await client.callTool({ name: 'search_jobs', arguments: { query: '経理' } })).isError, true);
  assert.equal((await client.callTool({ name: 'match_resume', arguments: { resume: '経理の経験' } })).isError, true);
  await client.close();
  server.child.kill('SIGTERM');
  await server.exited;
});

t('a port that is taken is said, with the exit code 1 and without a stack', async () => {
  const secret = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
  const first = run(['--http', '0'], { JC_MCP_TOKEN: secret });
  const port = await first.port();
  const second = run(['--http', String(port)], { JC_MCP_TOKEN: secret });
  const { code } = await second.exited;
  assert.equal(code, 1, second.stderr.join(''));
  assert.match(second.stderr.join(''), new RegExp(`cannot listen on 127\\.0\\.0\\.1:${port}: EADDRINUSE`));
  assert.doesNotMatch(second.stderr.join(''), /\bat \w+.*\.mjs|fatal/);
  first.child.kill('SIGTERM');
  await first.exited;
});

t('the stdio server is the default and does not change: no --http, no secret needed, the protocol on stdout', async () => {
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER, '--db', fx.path, '--fake'], env: cleanEnv, stderr: 'pipe' });
  const client = new Client({ name: 'stdio', version: '1' });
  await client.connect(transport);
  try { // closed whatever the assertions say: a child process left open keeps the test run waiting for ever
    assert.equal((await client.listTools()).tools.length, 8);
    const found = payload(await client.callTool({ name: 'search_jobs', arguments: { query: 'ZETAUNIQUE' } }));
    assert.equal(found.results.length, 2, 'unchanged: stdio serves everything unless told not to');
  } finally { await client.close(); }
});
