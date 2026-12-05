// The HTTP face of the server (--http <port>): the same four tools over the official SDK's Streamable HTTP transport, for a client that is not on this machine and reaches it
// through a tunnel. Everything that makes a server safe to put on the internet is here, and nothing of the tools: they are tools.mjs, unchanged.
//
//   Who gets in    One secret (JC_MCP_TOKEN, at least 32 characters), given as "Authorization: Bearer <secret>" or as the first path segment of the URL (/<secret>/mcp), because
//                  a custom connector of Claude's apps takes a URL and nothing else. It is compared by digest in constant time. Everything else, whatever it asks for, gets the
//                  same bare 404 as a path that does not exist. The health check is the one open path and says "ok", under two names: /healthz for the VM and its tunnel, and /health
//                  for Cloud Run, whose front end keeps the paths that end in z for itself (a request for /healthz from outside may never reach the container). With --access open
//                  (the public service) /mcp itself answers anyone, without the secret, and the secret forms still work; every other path is still the 404. Nothing here is
//                  kept for a caller (no session, no rate of one caller): the rates and the usage limits are one count for the process, open or not.
//   What it costs  A cap on the size of a body (413) and on the requests answered at once (503), a rate for the token (429), a tighter one for match_resume and another for search_by_meaning, each
//                  call of which is a paid embedding request (a tool error that says when to come back), and timeouts on the connection and on the answer (504). The slot of a request that
//                  timed out stays taken until its work really ends. On top of these, the limit on all tool calls together, per day in Japan and per minute (usage-limit.mjs): off until the operator sets it
//                  (JC_MCP_DAILY_LIMIT, JC_MCP_PER_MINUTE); a call over it does no work and gets a tool error in Japanese and English that says the limit is used up and when to come back.
//   A refusal      claude.ai shows "Invalid content from server" for a bare HTTP status, and the MCP SDK client throws. So a tools/call that the rate of the token (429) or the guard on requests at
//                  once (503) refuses is answered as a tool: HTTP 200 and a JSON-RPC result with isError that says the service is busy and in how many seconds to try again. Every other request that is
//                  refused (initialize, tools/list, a notification, a batch, a body that is not one message) keeps the bare status and its Retry-After.
//   What it says   The log has the tool, the time and the sizes of a call: never the secret (nothing here writes a URL or a header, and a line that held it would be scrubbed
//                  all the same), never what was asked, and never the words of an error. A failure inside a tool is a plain message to the model, with no stack. Besides, one aggregate line
//                  for each day in Japan (counters.mjs): conversations by kind of client, calls and empty searches of each tool, and the words of a fixed vocabulary that the searches
//                  asked for ten times or more in the day; the only request this file reads for it is an initialize, and only the kind of client in it is kept.
//   How            No sessions: each request is answered on its own by a fresh MCP server (the stateless way), as plain JSON and not as a stream, which is what tunnels and proxies
//                  handle best. A client of the 2025 protocol revisions is served by the SDK's transport in JSON mode, one of the 2026 revision by its handler (createMcpHandler).
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { WebStandardStreamableHTTPServerTransport, createMcpHandler, isLegacyRequest } from '@modelcontextprotocol/server';
import { createCounters } from './counters.mjs';
import { createLimiter, waitText, waitTextJa } from './limits.mjs';
import { createUsageLimit } from './usage-limit.mjs';

export const MIN_TOKEN_CHARS = 32;
export const HEALTH_PATHS = Object.freeze(['/health', '/healthz']); // the same answer under both names
const TOKEN_CHARS = /^[A-Za-z0-9._~-]+$/; // what can stand in a URL path unchanged

// -> why the secret will not do (for the operator, never repeating it), or null
export function tokenProblem(token) {
  if (typeof token !== 'string' || token === '') return `JC_MCP_TOKEN is not set: the HTTP mode needs a secret of at least ${MIN_TOKEN_CHARS} characters in that environment variable (for example: export JC_MCP_TOKEN=$(openssl rand -hex 32))`;
  if (token.length < MIN_TOKEN_CHARS) return `JC_MCP_TOKEN is ${token.length} characters long; the HTTP mode needs at least ${MIN_TOKEN_CHARS} (for example: openssl rand -hex 32)`;
  if (!TOKEN_CHARS.test(token)) return 'JC_MCP_TOKEN may hold only letters, digits and . _ ~ - (it can be the first segment of a URL path); openssl rand -hex 32 makes one';
  return null;
}

const digest = (text) => createHash('sha256').update(String(text)).digest();
// -> (candidate) => is it the secret? Both sides are hashed first, so that the comparison takes the same time whatever the candidate's length, and timingSafeEqual does the comparing.
export function secretMatcher(secret) {
  const expected = digest(secret);
  return (candidate) => typeof candidate === 'string' && timingSafeEqual(digest(candidate), expected);
}

// A log function that cannot write the secret (a line that holds it, as it is or with some of its characters percent-encoded, has it replaced) nor the words of an unexpected error
// (tools.mjs logs its stack, and the words of an error can quote what was asked): of such a line only the kind of error and the place it was thrown are kept.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
const secretPattern = (secret) => new RegExp([...secret].map((c) => {
  const hex = c.codePointAt(0).toString(16).padStart(2, '0');
  return `(?:${escapeRegExp(c)}|%${hex.toLowerCase()}|%${hex.toUpperCase()})`;
}).join(''), 'g');
export function scrubbingLog(log, token) {
  const pattern = typeof token === 'string' && token.length >= 8 ? secretPattern(token) : null;
  return (message) => {
    let line = String(message);
    if (pattern) line = line.replace(pattern, '[secret]');
    line = line.replace(/^unexpected error: ([\s\S]*)$/, (whole, rest) => {
      const [first, ...frames] = String(rest).split('\n');
      const kind = /^([A-Za-z]*Error)\b/.exec(first)?.[1] ?? 'Error';
      const frame = frames.find((l) => /^\s+at /.test(l))?.trim().slice(0, 200);
      return `unexpected error: ${kind}${frame ? ` ${frame}` : ''}`;
    });
    log(line);
  };
}

const decoded = (segment) => { try { return decodeURIComponent(segment); } catch { return ''; } };
const DROPPED = new Set(['authorization', 'cookie', 'host', 'connection', 'content-length', 'transfer-encoding', 'expect', 'upgrade', 'keep-alive', 'proxy-authorization']);
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'content-length']);

class TooLarge extends Error {}

// A JSON-RPC batch is an array. The server keeps no session and a batch has nothing to gain here; worse, one that holds a request and the cancellation of that request is never answered
// (the transport waits for a response that was cancelled), and one HTTP request would carry up to a hundred tool calls under one charge of the rate. So no body that starts with [ gets as
// far as an MCP server, on either route; a single message is the only shape that runs a tool. A leading UTF-8 BOM is skipped like whitespace: the decoder behind this guard strips it,
// so a BOM in front of [ would otherwise smuggle a batch through.
const startsLikeBatch = (bytes) => {
  const from = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  for (let i = from; i < bytes.length; i++) { const byte = bytes[i]; if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue; return byte === 0x5b; }
  return false;
};
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_INITIALIZE_BYTES = 16_384; // an initialize request is a few hundred bytes; a body of more is not looked at for one
const secondsText = (seconds) => `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
const BATCH_REFUSED = JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request: batch requests are not supported; send one message per HTTP request' }, id: null });

// service: the open service (its config holds the port and the limits); createMcp({gate, ...}): a fresh MCP server for one request (server.mjs createMcpServer); token: the secret;
// behindProxy: a platform's HTTPS front end (Cloud Run) is the only way in, so that listening beyond this machine is the plan and not a warning (set by cloudrun.mjs, never by a flag);
// timeouts: {headersMs, requestMs} for the tests, and keepAliveMs, how long an idle connection is kept (5 s; a front end that reuses its connections needs far longer, cloudrun.mjs).
// countsSink: where the aggregate of each day goes besides the log (server.mjs: the writer to Cloud Storage when the operator sets one); the vocabulary of the words is the service's.
export function createHttpApp({ service, createMcp, token, log = () => {}, now = Date.now, timeouts = {}, behindProxy = false, countsSink = null }) {
  const { config } = service;
  const open = config.access === 'open'; // the public service: /mcp answers without the secret
  const say = scrubbingLog(log, token);
  const same = secretMatcher(token);
  const limiter = createLimiter({ now });
  const KEY = createHash('sha256').update(`limits:${token}`).digest('hex').slice(0, 16); // the rates are the token's; its name is not the token
  const httpRules = [['http-minute', config.httpRate, 60_000]];
  const stats = { inflight: 0, refused: 0, requests: 0, abandoned: 0, limited: 0, told: 0 }; // abandoned: work whose answer was given up on (504) and that has not ended; limited: requests refused by the rate or by the guard on requests at once (429, 503), told: of them those answered as a tool result

  // The tools whose calls cost money (a call is an embedding request), each with its own limit: the rules of limits.mjs (a name, how many calls, in how many milliseconds; 0 is no limit) and
  // the words that tell it. A call is counted when it is made, in the tool (a refusal is a tool error that the model reads and tells the person), not in the transport; one that the schema
  // refuses (what the guard on a request does) never gets as far as the tool, and costs nothing. A vector that is remembered is a call all the same. A tool that is not in this table has no limit.
  const limitOf = (rate, daily, names) => ({
    rules: [[names[0], rate, 60_000], [names[1], daily, 86_400_000]],
    words: [rate > 0 && `${rate} ${rate === 1 ? 'call' : 'calls'} a minute`, daily > 0 && `${daily} ${rate > 0 ? '' : daily === 1 ? 'call ' : 'calls '}a day`].filter(Boolean).join(' and '),
  });
  const limited = {
    match_resume: limitOf(config.matchRate, config.matchDaily, ['match-minute', 'match-day']),
    search_by_meaning: limitOf(config.meaningRate, config.meaningDaily, ['meaning-minute', 'meaning-day']),
  };
  const hasLimit = (name) => Boolean(limited[name]?.words);
  const sayList = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
  // What a call turned away by the limit of its own tool is told. Once the usage limit is set (and match_resume is off, as in the public service) this is a public answer, so it is said as the usage limit's are (usage-limit.mjs):
  // Japanese first and a line of English, no number of the settings, and a limit shared by everyone. It says which window is full. The minute's asks for a little waiting. The day's is the last 24 hours and not the
  // day in Japan, because the window of a tool is a sliding one (limits.mjs; the settings say "in 24 hours"): so it says how long it really is to wait, and not 00:00. The tools that have no limit of their own
  // are named as the ones this limit does not affect, and not as "not limited": they are under the usage limit if it is set (the call got past it just now, so they can be used now).
  const toolWords = (name, rule, ms, free) => {
    const minute = rule.endsWith('-minute');
    const ja = minute
      ? `jobContext の ${name} は現在、呼び出しが集中しています。約${waitTextJa(ms)}待ってから、もう一度お試しください。`
      : `jobContext の ${name} は、直近24時間の利用上限に達しました。約${waitTextJa(ms)}後にもう一度お試しください。`;
    const en = minute
      ? `${name} is receiving too many calls in a short time, a limit shared by everyone who uses it. Try again in about ${waitText(ms)}. Do not call again before then, and do not call in a loop.`
      : `${name} has reached its usage limit for the last 24 hours, a limit shared by everyone who uses it. Try again in about ${waitText(ms)}. Do not call again before then.`;
    if (free.length === 0) return `${ja}\n${en}`;
    return `${ja}${free.join('、')} はこの上限の対象ではなく、引き続き使えます。\n${en} ${sayList(free)} ${free.length === 1 ? 'is' : 'are'} not affected by this limit and can still be used.`;
  };
  // The usage limit on all the tools together (usage-limit.mjs): the calls of a day in Japan and of a minute. It is counted here, in the gate, with the tool limits and for the same reason: a tool call, and
  // nothing else (initialize, tools/list, a notification and the health check never get to a tool), and a call that the schema refuses, a request that the guard of search_by_meaning refuses, or the busy
  // answer of the rate of the token (429) or of the guard on requests at once (503) never gets here either, and does no work.
  const usage = createUsageLimit({ dailyLimit: config.dailyLimit, perMinute: config.perMinute, now, log: say });
  // The gate of a tool call, asked by the MCP server before a tool's code runs: -> null when the call may be made, or the refusal {message, kind} that the model is given as the result of its call (isError;
  // the kind ends the log line of the call, errors.mjs). The order is the point. The usage limit is asked first and charges nothing; then the tool's own limit, which charges its windows only when it lets the
  // call through; and the call is counted for the day and the minute last, so that a call which any limit turns away is counted by none of the others, and does not use up the day it was turned away from.
  const gate = (name) => {
    const turned = usage.check();
    if (turned) return { message: turned.message, kind: turned.kind };
    if (hasLimit(name)) {
      const taken = limiter.take(KEY, limited[name].rules);
      if (!taken.ok) {
        const free = Object.keys(service.tools).filter((tool) => !hasLimit(tool)); // the tools there are that have no limit: a message does not name one that is not offered, or one that has its own
        return { message: toolWords(name, taken.rule, taken.retryAfterMs, free), kind: 'rate_limited' };
      }
    }
    usage.record();
    return null;
  };
  const limitsSaid = Object.keys(service.tools).filter((tool) => tool in limited).map((tool) => `${tool} ${limited[tool].words || 'unlimited'}`).join(', ');
  // The daily counters (counters.mjs): conversations by kind of client (the initialize request below), the calls of each tool and the words of the searches (the MCP server, once a tool has run)
  const counters = createCounters({ tools: Object.keys(service.tools), vocabulary: service.vocabulary ?? null, now, log: say, sink: countsSink });
  const factory = (context = {}) => createMcp({ ...context, gate, counters });
  const modern = createMcpHandler(factory, {
    legacy: 'reject', // the 2025 revisions are served below, in JSON mode
    responseMode: 'auto', // JSON, unless a message comes before the result, and nothing here sends one
    maxRequestBodySize: config.httpMaxBody,
    maxSubscriptions: 1, // nothing here publishes anything: no stream is worth keeping open
    onerror: (e) => say(`protocol error (${e?.name ?? 'Error'})`),
  });

  // one request of a client of the 2025 revisions: a fresh server and a transport that answers with JSON, and nothing is kept
  async function legacy(request) {
    const server = factory({ era: 'legacy' });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: config.httpMaxBody });
    transport.onerror = (e) => say(`protocol error (${e?.name ?? 'Error'})`);
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }
  const dispatch = async (request) => ((await isLegacyRequest(request, undefined, { maxRequestBodySize: config.httpMaxBody })) ? legacy(request) : modern.fetch(request));

  const plain = (res, status, headers = {}) => { res.writeHead(status, { 'content-length': '0', 'cache-control': 'no-store', ...headers }); res.end(); };
  const deny = (res) => { stats.refused++; plain(res, 404); };

  async function readBody(req, limit) {
    const declared = req.headers['content-length'];
    if (declared !== undefined && Number(declared) > limit) throw new TooLarge();
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new TooLarge();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }

  async function send(res, response) {
    if (res.destroyed) return 0; // the client went away while the work ran
    const headers = {};
    for (const [name, value] of response.headers) if (!HOP.has(name)) headers[name] = value;
    res.writeHead(response.status, { ...headers, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    let bytes = 0;
    if (response.body) {
      const reader = response.body.getReader();
      res.once('close', () => reader.cancel().catch(() => {}));
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (!res.write(value)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
        if (res.destroyed) break;
      }
    }
    res.end();
    return bytes;
  }

  // the secret is the bearer token or the first segment of /<secret>/mcp; both are always compared, whichever is there. With --access open, /mcp itself needs none (whatever the
  // header says: it is dropped before the SDK, as always), and the secret forms answer as before
  function authorized(req, path) {
    if (open && path === '/mcp') return true;
    const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    const parts = path.split('/'); // ['', 'mcp'] or ['', secret, 'mcp']
    const viaHeader = same(bearer ?? '');
    const viaPath = same(parts.length === 3 ? decoded(parts[1]) : '');
    return (viaHeader && path === '/mcp') || (viaPath && parts.length === 3 && parts[0] === '' && parts[2] === 'mcp');
  }

  // The request as the SDK is handed it: no credentials, no hop-by-hop headers (the secret is the server's business), the body as it was read.
  const requestOf = (req, body, signal) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (!DROPPED.has(name) && value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    return new Request('http://localhost/mcp', { method: req.method, headers, ...(signal ? { signal } : {}), ...(body ? { body } : {}) });
  };

  // A request that the rate of the token (429) or the guard on requests at once (503) refuses. A tools/call (one JSON-RPC request with an id) is answered as a tool: HTTP 200 and a result with isError, which
  // a client shows to the model as the result of its call, and which says that the service is busy and when to try again, in seconds. Anything else gets the bare status and Retry-After it always got:
  // the handshake and the listing are not calls of a tool, and a client that has not connected has no call to be answered. The refusal takes no place (no slot) and charges nothing more: the body is read
  // once, up to the limit of the HTTP mode, to find out what was asked, and a body that is over it or is not one message gets the status.
  async function refuse(req, res, { status, retryAfterMs, rate }) {
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    stats.limited++;
    const bare = () => plain(res, status, { 'retry-after': String(seconds) });
    let body;
    try { body = await readBody(req, config.httpMaxBody); } catch (e) {
      if (!(e instanceof TooLarge)) throw e;
      res.setHeader('connection', 'close');
      return bare();
    }
    let message = null;
    if (!startsLikeBatch(body)) { try { message = JSON.parse(body.toString('utf8')); } catch { message = null; } }
    if (!isObject(message) || message.jsonrpc !== '2.0' || message.method !== 'tools/call' || !(typeof message.id === 'string' || (typeof message.id === 'number' && Number.isFinite(message.id)))) return bare();
    const said = rate
      ? `jobContext is busy: it answers at most ${config.httpRate} requests a minute, shared by everyone who uses it, and that many have been made. Try again in about ${secondsText(seconds)}. Do not call again before then, and do not call in a loop.`
      : `jobContext is busy: it is answering ${config.httpMaxConcurrent} requests already, the most it takes at once. Try again in about ${secondsText(seconds)}.`;
    const modern = !(await isLegacyRequest(requestOf(req, body), message, { maxRequestBodySize: config.httpMaxBody })); // a client of the 2026 revision wants the discriminator of its results
    const text = JSON.stringify({ result: { content: [{ type: 'text', text: said }], isError: true, ...(modern ? { resultType: 'complete' } : {}) }, jsonrpc: '2.0', id: message.id });
    stats.told++;
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return res.end(text);
  }

  // A conversation begins with an initialize request (the 2025 revisions of the protocol; one of 2026 has none): it is counted by the kind of client it names, and the name is not kept.
  // Only a body that is small and says "initialize" is read for it; anything that does not parse is none.
  const countStart = (body) => {
    let message;
    try { message = JSON.parse(body.toString('utf8')); } catch { return; }
    if (isObject(message) && message.method === 'initialize') counters.start(message.params?.clientInfo?.name);
  };

  async function onRequest(req, res) {
    const started = performance.now();
    const path = String(req.url ?? '').split('?')[0];
    try {
      if (HEALTH_PATHS.includes(path)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res);
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': '2', 'cache-control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : 'ok');
      }
      if (!authorized(req, path)) return deny(res);
      stats.requests++;
      if (req.method !== 'POST') { // nothing here streams or keeps a session: there is no GET to answer and no DELETE to honour
        const body = '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed."},"id":null}';
        res.writeHead(405, { allow: 'POST', 'content-type': 'application/json', 'content-length': String(body.length), 'cache-control': 'no-store' });
        return res.end(body);
      }
      const taken = limiter.take(KEY, httpRules);
      if (!taken.ok) return await refuse(req, res, { status: 429, retryAfterMs: taken.retryAfterMs, rate: true });
      if (stats.inflight >= config.httpMaxConcurrent) return await refuse(req, res, { status: 503, retryAfterMs: 1000, rate: false });
      stats.inflight++;
      let released = false;
      const release = () => { if (!released) { released = true; stats.inflight--; } };
      let work = null, timer = null, timedOut = false;
      // A slot is held by an answer that is being waited for, never by the work behind it: it goes back when the answer is given up on (504), when the client hangs up, and when
      // the work ends. Work that does not end (the legacy transport cannot be told to stop) is counted in stats.abandoned and cannot lock the server.
      const controller = new AbortController();
      res.once('close', () => { if (!res.writableFinished) { controller.abort(); release(); } });
      try {
        let body;
        try { body = await readBody(req, config.httpMaxBody); } catch (e) {
          if (!(e instanceof TooLarge)) throw e;
          res.setHeader('connection', 'close');
          return plain(res, 413);
        }
        if (startsLikeBatch(body)) {
          say(`http POST mcp 400 ${Math.round(performance.now() - started)} ms, ${body.length} bytes in, a batch was refused`);
          res.writeHead(400, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(BATCH_REFUSED)), 'cache-control': 'no-store' });
          return res.end(BATCH_REFUSED);
        }
        if (body.length <= MAX_INITIALIZE_BYTES && body.includes('initialize')) countStart(body);
        const request = requestOf(req, body, controller.signal);
        work = dispatch(request).finally(() => { release(); if (timedOut) stats.abandoned--; });
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), config.httpTimeoutSeconds * 1000); });
        const response = await Promise.race([work, late]);
        if (response === null) {
          timedOut = true;
          stats.abandoned++;
          controller.abort(); // the 2026 route stops its work; the 2025 route cannot be stopped, and its slot is given back all the same
          release();
          work.catch(() => {});
          say(`http ${req.method} mcp 504 ${Math.round(performance.now() - started)} ms, the answer took too long`);
          return plain(res, 504);
        }
        const out = await send(res, response);
        say(`http ${req.method} mcp ${response.status} ${Math.round(performance.now() - started)} ms, ${body?.length ?? 0} bytes in, ${out} bytes out`);
      } finally {
        clearTimeout(timer);
        if (work === null) release(); // a request that never got to its work gives its slot back at once
      }
    } catch (e) {
      say(`http: internal error (${e?.name ?? 'Error'})`);
      if (!res.headersSent) plain(res, 500); else res.destroy();
    }
  }

  const server = http.createServer({
    headersTimeout: timeouts.headersMs ?? 10_000,
    requestTimeout: timeouts.requestMs ?? 30_000,
    keepAliveTimeout: timeouts.keepAliveMs ?? 5_000,
    maxHeaderSize: 16_384,
    connectionsCheckingInterval: 1_000,
  }, onRequest);
  server.maxConnections = Math.max(64, config.httpMaxConcurrent * 8);
  server.timeout = (config.httpTimeoutSeconds + 30) * 1000; // a socket that has done nothing for this long (a client that never reads its answer) is dropped; an answer's own limit is shorter
  server.on('clientError', (e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); else socket.destroy(); });

  let tick = null;
  return {
    server,
    get stats() { return stats; },
    // the day in Japan that is being counted and the calls of all the tools counted in it so far: {day, calls}
    get usage() { return usage.today(); },
    // loads what the first match_resume would load (unless the caller has: {preload: false}), then listens -> {host, port}
    async start({ preload = true } = {}) {
      if (preload) await service.preload?.();
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.http, config.httpHost, () => { server.off('error', reject); resolve(); }); });
      const { address, port } = server.address();
      const loopback = /^(127\.|::1$|localhost$)/.test(config.httpHost);
      say(`HTTP mode: listening on ${address}:${port}; ${open ? 'MCP at /mcp, open: no secret needed (the secret forms still work: a bearer token, or /<secret>/mcp)' : 'MCP at /mcp (the secret as a bearer token, or as the first segment: /<secret>/mcp)'}, /health and /healthz are open; at most ${config.httpMaxConcurrent} requests at once, ${config.httpMaxBody} bytes a body, ${config.httpRate || 'any number of'} requests a minute, ${limitsSaid}${server.keepAliveTimeout === 5_000 ? '' : `; idle connections are kept for ${server.keepAliveTimeout / 1000} s`}`);
      say(`usage limit: ${usage.describe()}`);
      say(`counters: ${counters.describe()}`);
      if (!loopback) {
        if (open) say(behindProxy ? `listening on ${address} behind the platform's HTTPS front end; open: anyone can call /mcp, and the usage limits are what hold it` : `WARNING: listening on ${address}, not only on this machine, and open: anyone who reaches it can call /mcp, so put TLS (a tunnel or a proxy) in front`);
        else say(behindProxy ? `listening on ${address} behind the platform's HTTPS front end; the secret is what keeps strangers out` : `WARNING: listening on ${address}, not only on this machine: the secret is all that keeps strangers out, so put TLS (a tunnel or a proxy) in front`);
      }
      let refusedBefore = 0, limitedBefore = 0, toldBefore = 0;
      tick = setInterval(() => {
        limiter.prune();
        usage.tick(); // writes the line of a day in Japan that is over, even when no call has come since
        counters.tick(); // ... and so does the line of the counts
        if (stats.refused > refusedBefore) { say(`http: ${stats.refused - refusedBefore} requests were refused with 404 in the last minute`); refusedBefore = stats.refused; }
        if (stats.limited > limitedBefore) { say(`http: ${stats.limited - limitedBefore} requests were refused as over the rate or too many at once in the last minute, ${stats.told - toldBefore} of them told as a tool result`); limitedBefore = stats.limited; toldBefore = stats.told; }
      }, 60_000);
      tick.unref();
      return { host: address, port };
    },
    // stops listening, lets the requests that are being answered finish (a few seconds at most), then ends the connections
    async close() {
      clearInterval(tick);
      if (!server.listening) return;
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeIdleConnections();
      const grace = setTimeout(() => server.closeAllConnections(), 5_000);
      await closed;
      clearTimeout(grace);
      usage.close(); // the calls of the day so far, once the last answer has been given: the count goes with this process
      await counters.close(); // the counts of the day so far, and the write of them to Cloud Storage where the operator has one
      await modern.close().catch(() => {});
    },
  };
}
