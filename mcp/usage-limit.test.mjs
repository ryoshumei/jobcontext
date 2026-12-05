// Run: node --test mcp/usage-limit.test.mjs
// The usage limit of the HTTP mode (usage-limit.mjs): a limit on all tool calls together, per day in Japan, and a limit on a burst of calls in a minute, so that a public address
// without keys cannot spend more than the owner's budget allows. The counter is tested here with an injected clock (the day boundary at 00:00 in Japan, the minute, what is charged and what
// is not, the words of the two refusals, the one line of the log for each day); the HTTP face of it (the refusal as a tool result, the health check and the listing not counted, the listing
// unchanged) is in the second half of this file, over the real HTTP app; the settings are tested in config.test.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { createUsageLimit } = await import('./usage-limit.mjs');

// Japan is UTC+9 all year (no daylight saving), so 12:00 on 2026-10-24 there is 03:00 UTC, and 00:00 on the 25th is 15:00 UTC on the 24th.
const jst = (day, hour = 0, minute = 0, second = 0, ms = 0) => Date.UTC(2026, 9, day, hour - 9, minute, second, ms);
const HOUR = 3_600_000;

// ---- the day's limit --------------------------------------------------------------------------------------------------------------------------------------------------------------
test('a day\'s limit lets that many calls through and turns the next away, saying how long it is to 00:00 in Japan; a call that is turned away is not counted', () => {
  let clock = jst(24, 12);
  const usage = createUsageLimit({ dailyLimit: 3, now: () => clock });
  for (let call = 1; call <= 3; call++) {
    assert.equal(usage.check(), null, `call ${call} of 3`);
    usage.record();
  }
  const refused = usage.check();
  assert.equal(refused.kind, 'daily_limit');
  assert.equal(refused.retryAfterMs, 12 * HOUR, 'from noon to midnight in Japan');
  assert.equal(usage.check().kind, 'daily_limit', 'and the next, and the next: asking again changes nothing');
  assert.equal(usage.today().calls, 3, 'only the calls that were made are counted');
});

test('the day ends at 00:00 in Japan and not at midnight UTC: the count starts again with the first millisecond of the new day, and 09:00 in Japan (midnight UTC) is no boundary', () => {
  let clock = jst(24, 23, 59, 59, 998);
  const usage = createUsageLimit({ dailyLimit: 2, now: () => clock });
  usage.record();
  usage.record();
  assert.equal(usage.check().kind, 'daily_limit');
  clock = jst(24, 23, 59, 59, 999);
  assert.equal(usage.check().retryAfterMs, 1, 'one millisecond to go');
  assert.equal(usage.today().day, '2026-10-24');
  clock = Date.UTC(2026, 9, 24, 15, 0, 0, 0); // 00:00:00.000 on the 25th in Japan, written as the UTC instant it is
  assert.equal(usage.check(), null, 'the first millisecond of the 25th');
  assert.deepEqual([usage.today().day, usage.today().calls], ['2026-10-25', 0]);
  usage.record();
  usage.record();
  assert.equal(usage.check().kind, 'daily_limit');
  clock = Date.UTC(2026, 9, 25, 0, 0, 0, 0); // midnight UTC, 09:00 in Japan: a limit kept by the UTC day would start again here
  assert.equal(usage.check().kind, 'daily_limit', 'midnight UTC is no boundary');
  assert.equal(usage.check().retryAfterMs, 15 * HOUR, 'the day still ends at 00:00 in Japan, 15 hours on');
  clock = jst(24, 12); // a clock that is set back (by an operator or by time sync) does not give the day back
  assert.equal(usage.check().kind, 'daily_limit', 'the count of the 25th stays');
  assert.equal(usage.today().day, '2026-10-25');
});

// ---- the burst limit --------------------------------------------------------------------------------------------------------------------------------------------------------------
test('a burst is turned away: so many calls in any 60 seconds, then the wait until the oldest of them leaves the minute; a call turned away is not counted, and does not use up the day', () => {
  let clock = jst(24, 12);
  const usage = createUsageLimit({ perMinute: 2, dailyLimit: 100, now: () => clock });
  assert.equal(usage.check(), null);
  usage.record(); // at 12:00:00
  clock += 10_000;
  assert.equal(usage.check(), null);
  usage.record(); // at 12:00:10
  clock += 10_000; // 12:00:20
  const refused = usage.check();
  assert.equal(refused.kind, 'burst_limit');
  assert.equal(refused.retryAfterMs, 40_000, 'the first call leaves the minute at 12:01:00, 40 seconds on');
  assert.equal(usage.check().retryAfterMs, 40_000, 'asking again does not push it back');
  assert.equal(usage.today().calls, 2, 'the calls that were turned away are not in the count of the day');
  clock += 39_999; // 12:00:59.999
  assert.equal(usage.check().kind, 'burst_limit');
  clock += 1; // 12:01:00.000: the first call has been in the window for a whole minute
  assert.equal(usage.check(), null);
  usage.record();
  clock += 9_999; // 12:01:09.999: the call of 12:00:10 is still in the minute, with the one of 12:01:00
  assert.equal(usage.check().retryAfterMs, 1);
  clock += 1;
  assert.equal(usage.check(), null, 'and now it has left');
  assert.equal(usage.today().calls, 3);
});

// ---- what a refusal says ----------------------------------------------------------------------------------------------------------------------------------------------------------
// The AI client relays the text to a person, so it is short, in Japanese with a line of English, and says what happened and when to come back. It holds no number of the settings.
test('the day\'s refusal says in Japanese and in English that the limit for today is used up and that 00:00 in Japan is when it starts again, with the time to go in the English line', () => {
  const full = (hour, minute = 0, second = 0) => {
    const clock = jst(24, hour, minute, second);
    const usage = createUsageLimit({ dailyLimit: 1, now: () => clock });
    usage.record();
    return usage.check();
  };
  const JAPANESE = 'jobContext は本日の利用上限に達しました。日本時間 0:00 以降にもう一度お試しください。';
  assert.equal(full(19).message, `${JAPANESE}\njobContext has reached its usage limit for today, shared by everyone who uses it. Try again after 00:00 Japan time (JST), in about 5 hours. Do not call again before then.`);
  assert.match(full(23, 30).message, new RegExp(`^${JAPANESE}\\n.* in about 30 minutes\\. `));
  assert.match(full(23, 59, 30).message, /^jobContext は本日の利用上限に達しました。.*\n.* in about 30 seconds\. /);
  assert.match(full(0, 0, 1).message, / in about 24 hours\. /, 'a whole day to go');
  assert.match(full(18, 59, 59).message, / in about 5 hours\. /, '5 hours and 1 second to go is about 5 hours, not 6 (found in a review of the usage limit)');
  assert.match(full(18, 30).message, / in about 6 hours\. /, 'and 5 hours 30 minutes is about 6');
  const clock = jst(24, 19);
  const numbered = createUsageLimit({ dailyLimit: 7321, perMinute: 4177, now: () => clock });
  for (let call = 0; call < 7321; call++) { numbered.record(); }
  assert.doesNotMatch(numbered.check().message, /7321|4177/, 'the message holds no number of the settings');
});

test('the burst\'s refusal asks the caller to wait a little, in Japanese and in English, with the seconds to wait; when the day is full as well, the day\'s words are the ones said (the longer wait)', () => {
  let clock = jst(24, 12);
  const usage = createUsageLimit({ perMinute: 1, now: () => clock });
  usage.record();
  clock += 20_000;
  assert.equal(usage.check().message, 'jobContext は現在、呼び出しが集中しています。約40秒待ってから、もう一度お試しください。\njobContext is receiving too many calls in a short time, a limit shared by everyone who uses it. Try again in about 40 seconds. Do not call again before then, and do not call in a loop.');
  const both = createUsageLimit({ dailyLimit: 1, perMinute: 1, now: () => clock });
  both.record();
  assert.equal(both.check().kind, 'daily_limit');
});

// ---- the log -----------------------------------------------------------------------------------------------------------------------------------------------------------------------
// One line for each day that had calls, written when the day is over (by the first thing that happens on the next day, or by the tick of the HTTP mode if the process is awake): the day, how
// many calls were counted, how many were turned away and by which limit, and the limits. Never a word of what was asked: the module is not given it.
test('one line is written for each day that had calls, when the day is over: the day in Japan, the calls counted, the calls turned away and by which limit, and the limits; a day with no calls has none', () => {
  const lines = [];
  let clock = jst(24, 20);
  const usage = createUsageLimit({ dailyLimit: 3, perMinute: 2, now: () => clock, log: (line) => lines.push(line) });
  usage.record(); usage.record(); // two calls in a minute
  assert.equal(usage.check().kind, 'burst_limit'); // turned away by the minute
  clock += 61_000;
  usage.record(); // the third of the day
  clock += 61_000;
  assert.equal(usage.check().kind, 'daily_limit');
  assert.equal(usage.check().kind, 'daily_limit');
  assert.equal(usage.check().kind, 'daily_limit'); // three turned away by the day
  assert.deepEqual(lines, [], 'nothing is written while the day goes on');
  clock = jst(25, 0, 0, 1);
  assert.equal(usage.check(), null, 'a new day');
  assert.deepEqual(lines, ['usage: 2026-10-24 (day in Japan): 3 calls counted, 4 turned away (3 by the limit of the day, 1 by the limit of the minute); limits: 3 a day, 2 a minute']);
  usage.record();
  clock = jst(28, 12); // three days on, with the 25th having had one call and the 26th and 27th none
  usage.tick();
  assert.deepEqual(lines.slice(1), ['usage: 2026-10-25 (day in Japan): 1 call counted, none turned away; limits: 3 a day, 2 a minute'], 'the tick writes the line of a day that is over, and the quiet days have no line');
  usage.tick();
  assert.equal(lines.length, 2, 'and once');
});

test('no limits are said as none and the days are counted and logged all the same, so that the owner can see the demand before choosing a number; the start says what the limits are', () => {
  const lines = [];
  let clock = jst(24, 20);
  const unlimited = createUsageLimit({ now: () => clock, log: (line) => lines.push(line) });
  for (let call = 0; call < 12; call++) unlimited.record();
  clock = jst(25, 9);
  unlimited.tick();
  assert.deepEqual(lines, ['usage: 2026-10-24 (day in Japan): 12 calls counted, none turned away; limits: none']);
  assert.equal(unlimited.describe(), 'all tools together: no limit (JC_MCP_DAILY_LIMIT and JC_MCP_PER_MINUTE are 0); the calls of each day in Japan are counted and logged all the same');
  assert.equal(createUsageLimit({ dailyLimit: 4000, perMinute: 45 }).describe(), 'all tools together: 4000 calls a day in Japan (from 0:00 to 24:00 JST) and 45 calls a minute; counted in this process, so a restart counts from zero');
  assert.match(createUsageLimit({ dailyLimit: 1 }).describe(), /^all tools together: 1 call a day in Japan \(from 0:00 to 24:00 JST\); counted in this process/);
  assert.match(createUsageLimit({ perMinute: 1 }).describe(), /^all tools together: 1 call a minute; counted in this process/);
});

test('when the server stops the day that is going on is written as it stands, and said not to be kept; a day with no calls says nothing', () => {
  const lines = [];
  const clock = jst(24, 20);
  const usage = createUsageLimit({ dailyLimit: 5, now: () => clock, log: (line) => lines.push(line) });
  usage.close();
  assert.deepEqual(lines, []);
  usage.record();
  usage.record();
  usage.close();
  assert.deepEqual(lines, ['usage: 2026-10-24 (day in Japan) so far: 2 calls counted, none turned away; limits: 5 a day; the server is stopping and this count is not kept']);
});

test('no limit is set by 0, which is the default: any number of calls pass, and are counted all the same', () => {
  let clock = jst(24, 12);
  const usage = createUsageLimit({ now: () => clock });
  for (let call = 0; call < 5_000; call++) { assert.equal(usage.check(), null); usage.record(); clock += 1; }
  assert.equal(usage.today().calls, 5_000);
});

// ---- over HTTP ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The HTTP app of http.mjs over the made-up database of testdb.mjs and the offline embedder (nothing here touches the network or costs anything), with the clock of the test, spoken to as a client
// would speak: raw JSON-RPC where the point is the bytes, the official client where the point is what a client shows.
const { openService } = await import('./service.mjs');
const { createHttpApp, scrubbingLog } = await import('./http.mjs');
const { createMcpServer } = await import('./server.mjs');
const { jobId } = await import('./ids.mjs');

const tmp = tempDir();
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir);
const t = (name, fn) => test(name, { skip }, fn);
const TOKEN = 'T0ken.with~all-the_URL-safe.chars-0123456789';
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: `Bearer ${TOKEN}` };
const toClose = [];
after(async () => { for (const close of toClose.reverse()) await close().catch(() => {}); });

// An HTTP-mode server in this process: settings are what the command line would give; deps: {now (the clock), worked (an array that is given the name of every tool whose code ran)}.
async function start(settings = {}, { now, worked } = {}) {
  const logs = [];
  const say = scrubbingLog((m) => logs.push(String(m)), TOKEN);
  const real = await openService({ db: fx.path, http: 0, httpRate: 0, ...settings }, { embedder: fx.embedder, log: say });
  const service = worked ? { ...real, tools: Object.fromEntries(Object.entries(real.tools).map(([name, tool]) => [name, { ...tool, handler: async (args) => { worked.push(name); return tool.handler(args); } }])) } : real;
  const app = createHttpApp({ service, createMcp: (context) => createMcpServer(service, { ...context, log: say }), token: TOKEN, log: say, ...(now ? { now } : {}) });
  const { host, port } = await app.start();
  toClose.push(async () => { await app.close(); real.close(); });
  return { base: `http://${host}:${port}`, logs, app };
}
const post = (base, message, headers = {}) => fetch(`${base}/mcp`, { method: 'POST', headers: { ...HEADERS, ...headers }, body: JSON.stringify(message) });
const connect = async (url) => {
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const client = new Client({ name: 'usage-limit-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  toClose.push(() => client.close());
  return client;
};
const rpc = async (base, method, params = {}, id = 1) => {
  const response = await post(base, { jsonrpc: '2.0', id, method, params });
  const text = await response.text();
  return { status: response.status, text, json: text.startsWith('{') ? JSON.parse(text) : null };
};
const call = (base, name, args) => rpc(base, 'tools/call', { name, arguments: args });
const isRefusal = (answer) => answer.json?.result?.isError === true;

t('a tool call over the limit of the day is answered as a tool result, in Japanese and in English, does no work, and its log line ends with daily_limit; the calls before it were served', async () => {
  let clock = jst(24, 19);
  const worked = [];
  const { base, logs } = await start({ dailyLimit: 3 }, { now: () => clock, worked });
  for (let n = 1; n <= 3; n++) {
    const served = await call(base, 'search_jobs', { query: '経理' });
    assert.equal(served.status, 200);
    assert.equal(isRefusal(served), false, `call ${n} of 3`);
  }
  assert.equal(worked.length, 3);
  const refused = await call(base, 'search_jobs', { query: '経理' });
  assert.equal(refused.status, 200, 'a tool result and not an HTTP error: a client shows it to the model');
  assert.equal(refused.json.id, 1);
  assert.deepEqual(Object.keys(refused.json.result).sort(), ['content', 'isError'], 'the shape of the server\'s other refusals');
  assert.equal(refused.json.result.isError, true);
  assert.equal(refused.json.result.content.length, 1);
  assert.equal(refused.json.result.content[0].type, 'text');
  assert.match(refused.json.result.content[0].text, /^jobContext は本日の利用上限に達しました。日本時間 0:00 以降に[^\n]*\njobContext has reached its usage limit for today, shared by everyone who uses it\. Try again after 00:00 Japan time \(JST\), in about 5 hours\. /);
  assert.equal(worked.length, 3, 'a call that is turned away does no work');
  assert.match(logs.join('\n'), /^search_jobs \d+ ms, \d+ chars, error: daily_limit$/m);
});

t('the health check and the protocol\'s own requests are not counted and are never turned away: only tool calls use up the limit, and the handshake and the listing still work when the day is full', async () => {
  const { base, app } = await start({ dailyLimit: 2, perMinute: 2 });
  for (const path of ['/health', '/healthz']) for (let n = 0; n < 6; n++) assert.equal((await fetch(`${base}${path}`)).status, 200, path);
  const client = await connect(`${base}/mcp`); // initialize, and the notification that follows it
  for (let n = 0; n < 6; n++) assert.equal((await client.listTools()).tools.length, 8);
  assert.equal((await rpc(base, 'ping')).status, 200);
  assert.equal(app.usage.calls, 0, 'not one of them was a tool call');
  for (let n = 1; n <= 2; n++) assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false, `tool call ${n} of 2`);
  assert.equal(app.usage.calls, 2);
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), true, 'the third is over');
  // the day is full and the minute is full: the health check, the handshake and the listing are as they were
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await client.listTools()).tools.length, 8);
  const again = await connect(`${base}/mcp`);
  assert.equal(again.getInstructions().includes('job_search_guide'), true, 'a client that connects now is told what every client is told');
  assert.equal((await rpc(base, 'ping')).status, 200);
  assert.equal(app.usage.calls, 2, 'and none of it was counted');
});

// The limit acts when a tool is called and nowhere else. What a client reads when it connects (the instructions and the eight tools with their descriptions and schemas) is not touched by it, so
// that no client has a listing that depends on the day, on the load, or on whether the owner has set a number: the bytes on the wire are compared, on the two routes of the protocol.
t('the instructions and the listing of the tools are the same bytes with the limit off, set, and used up, on both routes of the protocol, and say nothing of any limit', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const modernListing = async (base) => {
    const response = await post(base, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' });
    assert.equal(response.status, 200);
    return response.text();
  };
  const wire = async (settings, calls = 0) => {
    const { base } = await start(settings);
    for (let n = 0; n < calls; n++) assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false);
    return {
      base,
      initialize: (await rpc(base, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'listing', version: '1' } })).text,
      listing: (await rpc(base, 'tools/list')).text,
      modern: await modernListing(base),
    };
  };
  const off = await wire({});
  const set = await wire({ dailyLimit: 4_000, perMinute: 45 });
  const used = await wire({ dailyLimit: 2, perMinute: 2 }, 2);
  assert.equal(isRefusal(await call(used.base, 'search_jobs', { query: '経理' })), true, 'the day is used up in this one');
  assert.ok(off.listing.length > 20_000 && JSON.parse(off.listing).result.tools.length === 8, 'the real listing of eight tools is what is compared');
  for (const [what, other] of [['set', set], ['used up', used]]) {
    assert.equal(other.initialize, off.initialize, `the instructions and the handshake: ${what}`);
    assert.equal(other.listing, off.listing, `tools/list of the 2025 revisions: ${what}`);
    assert.equal(other.modern, off.modern, `tools/list of the 2026 revision: ${what}`);
  }
  const everything = [off.initialize, off.listing, off.modern, used.initialize, used.listing].join('\n');
  assert.doesNotMatch(everything, /利用上限|呼び出しが集中|usage limit|JC_MCP_|Japan time|daily_limit|burst_limit|turned away/, 'nothing of the limit is in what a client reads when it connects');
});

// ---- what is counted ---------------------------------------------------------------------------------------------------------------------------------------------------------------
t('a call of a client of the 2026 revision and one of the 2025 revisions are counted together and turned away alike, and every one of the eight tools is under the limit', async () => {
  const { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } = await import('@modelcontextprotocol/server');
  const meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'modern', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {} };
  const modern = async (name, args) => {
    const response = await post(base, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args, _meta: meta } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': name });
    return { status: response.status, json: await response.json() };
  };
  const { base, app } = await start({ dailyLimit: 2 });
  assert.notEqual((await modern('search_jobs', { query: '経理' })).json.result.isError, true);
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false);
  assert.equal(app.usage.calls, 2, 'one count for both routes');
  const refused = await modern('search_jobs', { query: '経理' });
  assert.equal(refused.status, 200);
  assert.equal(refused.json.id, 7);
  assert.equal(refused.json.result.isError, true);
  assert.match(refused.json.result.content[0].text, /^jobContext は本日の利用上限に達しました。/);
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), true, 'and the other route is turned away as well');
  // the day is full: every tool is turned away, with valid arguments, so that it is the limit and not the schema that answers
  const id = jobId(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1]);
  const arguments_ = {
    search_jobs: { query: '経理' }, filter_jobs: {}, get_job: { id }, get_company: { company: '架空' }, match_resume: { resume: '経理の実務経験が5年あります。' },
    similar_jobs: { ids: [id], scope: 'any', limit: 3 }, search_by_meaning: { request: '経理 月次決算 東京' }, job_search_guide: {},
  };
  assert.equal(Object.keys(arguments_).length, 8);
  for (const [name, args] of Object.entries(arguments_)) {
    const answer = await call(base, name, args);
    assert.equal(isRefusal(answer), true, name);
    assert.match(answer.json.result.content[0].text, /^jobContext は本日の利用上限に達しました。/, name);
  }
  assert.equal(app.usage.calls, 2, 'and none of the refusals was counted');
});

t('a call that the limit of its own tool turns away is not counted for the day, and a call that the day turns away does not use up the windows of its tool', async () => {
  let clock = jst(24, 21);
  const { base, app } = await start({ dailyLimit: 3, matchRate: 1, matchDaily: 2 }, { now: () => clock });
  const resume = '経理の実務経験が5年あります。';
  const text = (answer) => answer.json.result.content[0].text;
  assert.equal(isRefusal(await call(base, 'match_resume', { resume })), false); // 1 of the day; 1 of 1 a minute and 1 of 2 in 24 hours for match_resume
  assert.match(text(await call(base, 'match_resume', { resume })), /^jobContext の match_resume は現在、呼び出しが集中しています。/, 'turned away by the minute of its own tool');
  assert.equal(app.usage.calls, 1, 'turned away by its own tool: not a call of the day');
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false); // 2
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false); // 3: the day is full, and would have been a call earlier if the refusal had counted
  clock += 61_000; // the minute of match_resume is over; the day is not
  for (let n = 0; n < 3; n++) assert.match(text(await call(base, 'match_resume', { resume })), /^jobContext は本日の利用上限に達しました。/, 'turned away by the day, not by the tool');
  clock = jst(25, 0, 0, 5); // a new day in Japan, three hours later; the 24 hours of match_resume are still running with one call of its two in them
  assert.equal(isRefusal(await call(base, 'match_resume', { resume })), false, 'the calls the day turned away did not use up the window of the tool');
  assert.equal(app.usage.day, '2026-10-25');
  assert.equal(app.usage.calls, 1, 'and the new day starts from zero');
});

// The limit of a tool's own (http.mjs: match_resume and search_by_meaning, each call a paid embedding request) is a public answer too once the usage limit is set and match_resume is off (as in the public version): it is said as the
// usage limit is, in Japanese and in English, with no number of the settings, and it says the truth about the other tools (found in a review of the usage limit). Its day is the last 24 hours and not the day in Japan,
// because the window of the tool is a sliding one (limits.mjs, documented as "in 24 hours"): so the answer says the last 24 hours and how long it really is to wait, and not 00:00.
t('the limit of a tool\'s own turns a call away in Japanese and in English like the usage limit does, with no number of the settings, the wait of the window that is full, and a true word about the other tools', async () => {
  let clock = jst(24, 19);
  const { base, app } = await start({ matchResume: 'off', meaningRate: 2, meaningDaily: 3, dailyLimit: 4_000, perMinute: 45 }, { now: () => clock });
  const ask = () => call(base, 'search_by_meaning', { request: '経理 月次決算 東京' });
  const text = (answer) => answer.json.result.content[0].text;
  const OTHERS_JA = 'search_jobs、get_job、get_company、filter_jobs、similar_jobs、job_search_guide はこの上限の対象ではなく、引き続き使えます。';
  const OTHERS_EN = 'search_jobs, get_job, get_company, filter_jobs, similar_jobs and job_search_guide are not affected by this limit and can still be used.';
  assert.equal(isRefusal(await ask()), false);
  assert.equal(isRefusal(await ask()), false);
  const minute = await ask(); // the third call in the minute: the window of the minute is full
  assert.equal(minute.status, 200);
  assert.equal(minute.json.result.isError, true);
  assert.equal(text(minute), [
    `jobContext の search_by_meaning は現在、呼び出しが集中しています。約60秒待ってから、もう一度お試しください。${OTHERS_JA}`,
    `search_by_meaning is receiving too many calls in a short time, a limit shared by everyone who uses it. Try again in about 60 seconds. Do not call again before then, and do not call in a loop. ${OTHERS_EN}`,
  ].join('\n'));
  clock += 61_000;
  assert.equal(isRefusal(await ask()), false); // the third of the day
  clock = jst(24, 21); // two hours on: the minute is clear, and the first call of the last 24 hours (19:00) leaves them in 22 hours
  const day = await ask();
  assert.equal(day.json.result.isError, true);
  assert.equal(text(day), [
    `jobContext の search_by_meaning は、直近24時間の利用上限に達しました。約22時間後にもう一度お試しください。${OTHERS_JA}`,
    `search_by_meaning has reached its usage limit for the last 24 hours, a limit shared by everyone who uses it. Try again in about 22 hours. Do not call again before then. ${OTHERS_EN}`,
  ].join('\n'));
  for (const answer of [minute, day]) assert.doesNotMatch(text(answer), /calls? a (minute|day)|on this server|not limited|\b(?:2|3) /, 'no number of the settings, and nothing that is not true');
  assert.equal(app.usage.calls, 3, 'the calls this limit turned away are not calls of the day');
});

t('a burst of calls is answered with words that ask for a little waiting, and its log line ends with burst_limit; the calls turned away use up neither the minute nor the day, and a minute on the calls are served again', async () => {
  let clock = jst(24, 10);
  const { base, app, logs } = await start({ dailyLimit: 100, perMinute: 2 }, { now: () => clock });
  const text = (answer) => answer.json.result.content[0].text;
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false); // at 10:00:00
  clock += 5_000;
  assert.equal(isRefusal(await call(base, 'get_company', { company: '架空' })), false); // at 10:00:05
  clock += 5_000; // 10:00:10
  for (let n = 0; n < 3; n++) {
    const answer = await call(base, 'search_jobs', { query: '経理' });
    assert.equal(answer.status, 200);
    assert.equal(answer.json.result.isError, true);
    assert.match(text(answer), /^jobContext は現在、呼び出しが集中しています。約50秒待ってから、[^\n]*\njobContext is receiving too many calls in a short time, a limit shared by everyone who uses it\. Try again in about 50 seconds\. Do not call again before then, and do not call in a loop\.$/);
  }
  assert.equal(app.usage.calls, 2, 'the calls that were turned away are not in the day');
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.match(logs.join('\n'), /^search_jobs \d+ ms, \d+ chars, error: burst_limit$/m);
  clock += 50_000; // 10:01:00: the first call has left the minute
  assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false);
  assert.equal(app.usage.calls, 3);
});

// ---- what is said ------------------------------------------------------------------------------------------------------------------------------------------------------------------------
t('the log says the limits when the server starts, one line for a day in Japan when it is over and one when the server stops, and none of them holds a word of what was asked', async () => {
  let clock = jst(24, 23, 58);
  const { base, logs, app } = await start({ dailyLimit: 5, perMinute: 30 }, { now: () => clock });
  const usageLines = () => logs.filter((line) => /^usage: /.test(line));
  assert.match(logs.join('\n'), /^usage limit: all tools together: 5 calls a day in Japan \(from 0:00 to 24:00 JST\) and 30 calls a minute; counted in this process, so a restart counts from zero$/m);
  await call(base, 'search_jobs', { query: 'SECRETQUERYWORD' });
  await call(base, 'get_company', { company: 'SECRETCOMPANY' }); // a failure of the tool, counted all the same: the tool was called
  assert.deepEqual(usageLines(), [], 'the day is not over');
  clock = jst(25, 0, 0, 30);
  await call(base, 'search_jobs', { query: 'SECRETQUERYWORD' });
  assert.deepEqual(usageLines(), ['usage: 2026-10-24 (day in Japan): 2 calls counted, none turned away; limits: 5 a day, 30 a minute']);
  await app.close();
  assert.deepEqual(usageLines().slice(1), ['usage: 2026-10-25 (day in Japan) so far: 1 call counted, none turned away; limits: 5 a day, 30 a minute; the server is stopping and this count is not kept']);
  assert.doesNotMatch(logs.join('\n'), /SECRET/, 'nothing of what was asked');
});

t('with nothing set the server is what it was: any number of calls pass, the start says there is no limit, and the calls are counted all the same', async () => {
  const { base, logs, app } = await start({});
  assert.match(logs.join('\n'), /^usage limit: all tools together: no limit \(JC_MCP_DAILY_LIMIT and JC_MCP_PER_MINUTE are 0\); the calls of each day in Japan are counted and logged all the same$/m);
  for (let n = 0; n < 60; n++) assert.equal(isRefusal(await call(base, 'search_jobs', { query: '経理' })), false);
  assert.equal(app.usage.calls, 60);
  assert.doesNotMatch(logs.join('\n'), /error: (daily|burst)_limit/);
});

t('a call that does not reach the tool is not a call of the day: one whose arguments break the schema, one that the guard of search_by_meaning refuses, and the busy answer of the rate of the token', async () => {
  const { base, app } = await start({ dailyLimit: 2 });
  for (let n = 0; n < 4; n++) {
    const broken = await call(base, 'search_jobs', { query: '経理', limit: 0 });
    assert.equal(broken.json.result.isError, true);
    assert.match(broken.json.result.content[0].text, /^Input validation error/);
  }
  assert.match((await call(base, 'search_by_meaning', { request: 'taro@example.com 経理' })).json.result.content[0].text, /contact details/);
  assert.equal(app.usage.calls, 0, 'refused by the schema, so no work was asked of the tool');
  const busy = await start({ dailyLimit: 5, httpRate: 2 });
  assert.equal(isRefusal(await call(busy.base, 'search_jobs', { query: '経理' })), false);
  assert.equal(isRefusal(await call(busy.base, 'search_jobs', { query: '経理' })), false);
  const told = await call(busy.base, 'search_jobs', { query: '経理' });
  assert.match(told.json.result.content[0].text, /^jobContext is busy: /, 'the third request of the minute is over the rate of the token');
  assert.equal(busy.app.usage.calls, 2, 'and was not counted');
});

// ---- the process: server.mjs --http with the variables of the settings ---------------------------------------------------------------------------------------------------------------
// The outermost seam: the server as Cloud Run starts it, with the limits in the environment and nowhere else.
t('node server.mjs --http with JC_MCP_DAILY_LIMIT and JC_MCP_PER_MINUTE in its environment: the start says the limits, the calls over the day\'s limit are turned away, the listing is as it is, and SIGTERM writes the day as it stands', async () => {
  const secret = 'S3cret-0123456789-abcdefghijklmnopqrstuvwxyz';
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JC_MCP_') && !name.startsWith('VECTORS_')));
  // the clock of the child: it runs as the real one does, from noon in Japan of a fixed day, so that the two calls and the one turned away are of one day whatever the hour of the run
  const clock = join(tmp.dir, 'noon-in-japan.mjs');
  writeFileSync(clock, 'const real = Date.now.bind(Date);\nconst offset = Date.UTC(2026, 9, 24, 3, 0, 0) - real();\nDate.now = () => real() + offset;\n');
  const child = spawn(process.execPath, [`--import=${pathToFileURL(clock).href}`, fileURLToPath(new URL('./server.mjs', import.meta.url)), '--db', fx.path, '--fake', '--http', '0'], { env: { ...cleanEnv, JC_MCP_TOKEN: secret, JC_MCP_DAILY_LIMIT: '2', JC_MCP_PER_MINUTE: '30' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  toClose.push(async () => { child.kill('SIGKILL'); });
  let port = null;
  for (let n = 0; n < 400; n++) {
    const m = /listening on 127\.0\.0\.1:(\d+)/.exec(stderr.join(''));
    if (m) port = Number(m[1]);
    if (port !== null && /^\[jobcontext\] usage limit: /m.test(stderr.join(''))) break; // the start lines are written one after the other and may arrive in separate chunks: wait for the last one the test reads
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(port, `no port in:\n${stderr.join('')}`);
  const base = `http://127.0.0.1:${port}`;
  const ask = async (method, params) => {
    const response = await fetch(`${base}/${secret}/mcp`, { method: 'POST', headers: { ...HEADERS, authorization: undefined }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return { status: response.status, json: await response.json() };
  };
  assert.match(stderr.join(''), /^\[jobcontext\] usage limit: all tools together: 2 calls a day in Japan \(from 0:00 to 24:00 JST\) and 30 calls a minute; counted in this process, so a restart counts from zero$/m);
  for (let n = 1; n <= 2; n++) assert.notEqual((await ask('tools/call', { name: 'search_jobs', arguments: { query: '経理' } })).json.result.isError, true, `call ${n} of 2`);
  const refused = await ask('tools/call', { name: 'search_jobs', arguments: { query: '経理' } });
  assert.equal(refused.status, 200);
  assert.equal(refused.json.result.isError, true);
  assert.match(refused.json.result.content[0].text, /^jobContext は本日の利用上限に達しました。日本時間 0:00 以降に[^\n]*\n/);
  assert.equal((await ask('tools/list', {})).json.result.tools.length, 8, 'the listing is there');
  assert.equal((await fetch(`${base}/health`)).status, 200);
  child.kill('SIGTERM');
  const { code, signal } = await exited;
  assert.ok(code === 0 || signal === 'SIGTERM', `stopped (${code} ${signal})`);
  const log = stderr.join('');
  assert.match(log, /^\[jobcontext\] search_jobs \d+ ms, \d+ chars, error: daily_limit$/m);
  assert.match(log, /^\[jobcontext\] usage: 2026-10-24 \(day in Japan\) so far: 2 calls counted, 1 turned away \(1 by the limit of the day\); limits: 2 a day, 30 a minute; the server is stopping and this count is not kept$/m, 'the day as it stood when the process was stopped');
  assert.ok(!log.includes(secret) && !/経理/.test(log), 'neither the secret nor what was asked is in the log');
});
