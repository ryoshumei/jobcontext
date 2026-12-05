#!/usr/bin/env node
// The jobContext MCP server: a local stdio server that lets a model search and read the job postings of the SQLite file that the loader of the main database makes, and match a resume
// against them. Read-only; nothing is written to the database, and nothing but the request of search_by_meaning and the profile of match_resume leaves the machine (to Vertex AI, to be
// embedded; nothing at all with the offline stand-in, embedder.mjs).
//
//   node mcp/server.mjs --db <database file>                       (--help for the settings and for how to register it with Claude Code)
//
// stdout belongs to the protocol: everything this process says goes to stderr.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { USAGE, parseCli } from './cli.mjs';
import { ConfigError } from './config.mjs';
import { gcloudToken, metadataToken } from '../vectors/token.mjs';
import { makeQueryEmbedder, vectorSetsOf } from './embedder.mjs';
import { StartupError, errorKindOf, failure } from './errors.mjs';
import { createCountsWriter } from './counts-writer.mjs';
import { createHttpApp, scrubbingLog, tokenProblem } from './http.mjs';
import { openService } from './service.mjs';
import { FICTIONAL } from './tools.mjs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const log = (message) => process.stderr.write(`[jobcontext] ${message}\n`);

// The failure that a tool shows to the model when something that is not ours went wrong inside it: the words of the error are for the operator's log (and not even there in the
// HTTP mode), never for the model
const FAILED = 'The server failed to answer this request (details are in its log). Try again; if it keeps failing, tell the operator.';

// The MCP server of one open service: its tools, registered as the SDK wants them. The tool definitions (tools.mjs) hold no protocol code.
// options: gate(name) -> {message, kind} when the call may not be made now (a limit of the HTTP mode: a tool error that the model reads; the kind, a word of errors.mjs ERROR_KINDS, ends the log line
// of the call), or null; log, for the HTTP mode's own.
export function createMcpServer(service, { gate, counters, log: say = log } = {}) {
  const server = new McpServer(
    // jobContext, with the operator's note on the deployment in brackets (--title-note) where the text of postings is served; a file whose data are invented (store.mjs, dataset_meta) says so first
    { name: 'jobcontext', title: service.dataset.fictional ? FICTIONAL.title : !service.config.excerptsOnly && service.config.titleNote ? `jobContext (${service.config.titleNote})` : 'jobContext', version },
    {
      instructions: service.instructions,
      capabilities: { tools: {} },
      maxToolInputElements: 100, // arrays and objects in one call: nothing here needs more than a handful
    },
  );
  for (const [name, tool] of Object.entries(service.tools)) {
    server.registerTool(name, { title: tool.title, description: tool.description, // the title is short; Claude's directory asks for one and ChatGPT expects one
       inputSchema: tool.inputSchema, annotations: tool.annotations }, async (args) => {
      const started = performance.now();
      const blocked = gate?.(name);
      let result;
      if (blocked) result = failure(blocked.message, blocked.kind);
      else {
        try { result = await tool.handler(args); } catch (e) { say(`unexpected error: ${e?.stack ?? e}`); result = failure(FAILED, 'failed'); }
      }
      // one line per call for the operator: how long and how big, never what was asked (a profile is a person's CV). A call that failed ends with the kind of failure, a word of
      // errors.mjs ERROR_KINDS (", error: no_company"), so that the log can tell failures apart without a word of the request in it.
      say(`${name} ${Math.round(performance.now() - started)} ms, ${result.content.reduce((n, c) => n + c.text.length, 0)} chars${result.isError ? `, error: ${errorKindOf(result)}` : ''}`);
      if (!blocked) counters?.served(name, args, result); // the daily counts (counters.mjs): a call that ran, an empty search, the words of a search; a call that a limit turned away is not one
      return result;
    });
  }
  return server;
}

// deps are for cloudrun.mjs, which runs this in a container and has other things to say and to demand: onPhase(name, ms), told when 'open' (the database and the settings),
// 'vectors' (the vector index) and 'listening' are done; strictVectors, to stop with the exit code 1 when the vector index cannot be loaded (a server that is only half there
// would pass the startup probe); behindProxy, that a platform's HTTPS front end is the only way in; keepAliveMs, how long an idle connection is kept.
export async function main(argv, env = process.env, deps = {}) {
  const { onPhase, strictVectors = false, behindProxy = false, keepAliveMs } = deps;
  const timed = async (name, work) => { const started = performance.now(); const result = await work(); onPhase?.(name, performance.now() - started); return result; };
  let service, token, say = log, tokenSource = 'gcloud', note = null;
  try {
    const cli = parseCli(argv, env);
    if (cli.help) { process.stdout.write(`${USAGE}\n`); return 0; }
    if (cli.settings.http !== undefined) { // the HTTP mode: nothing is opened before the secret is known to be good, and nothing it says can hold the secret
      const problem = tokenProblem(cli.token);
      if (problem) throw new ConfigError(problem);
      token = cli.token;
      say = scrubbingLog(log, token);
    }
    // the embedder: with none named, the one the vectors of the file were made with (embedder.mjs); what is worth saying about it is said after the line of what is served
    let embedder;
    const sets = await vectorSetsOf(cli.settings.db);
    try { ({ embedder, note } = makeQueryEmbedder(cli.embedder, env, {}, { sets })); } catch (e) { throw new ConfigError(e.message); }
    tokenSource = cli.embedder['token-source'] ?? 'gcloud'; // the access token of the service account, for the embedder and for the writer of the counts
    service = await timed('open', () => openService(cli.settings, { embedder, log: say }));
  } catch (e) {
    if (!(e instanceof ConfigError || e instanceof StartupError)) throw e;
    log(e.message);
    if (e instanceof ConfigError) log('run with --help for the settings');
    return 2;
  }
  const { config, stats, fields } = service;
  // The ways out come first: building the MCP server takes a few milliseconds, and a signal that arrives meanwhile must close the database, not kill the process.
  let handle = null, closing = null;
  const shutdown = () => (closing ??= (async () => { try { await handle?.close(); } catch { /* already closed */ } service.close(); })());
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown().finally(() => process.exit(0)));
  if (config.http === null) process.stdin.once('end', () => { shutdown(); }); // a server under a service manager or nohup has no stdin to speak of: only stdio ends with it
  say(`serving ${stats.jobs} postings from ${stats.companies} companies in ${config.db}; ai_restricted postings: ${config.aiRestricted === 'serve' ? 'served' : 'excluded'}; part-time-only postings: ${!fields.available ? 'not distinguished (no job_fields)' : config.hidesPartTimeOnly ? 'left out' : 'served'}; search: ${service.search.mode === 'index' ? 'through the search index' : 'without the search index'}; match_resume: ${config.matchResume === 'off' ? 'off (not one of the tools)' : 'offered'}; source text: ${config.excerptsOnly ? 'excerpt (get_job gives the facts, the requirement lines, the url and the day and no text; get_company cuts the words of a company to one sentence)' : 'full (get_job gives the text of a posting in pages)'}`);
  if (service.dataset.fictional) say(`${FICTIONAL.notice} (the file is marked so: get_company and get_job show no credit line and no page of a source)`);
  if (note) say(note);
  if (config.http !== null) {
    // a server that strangers can reach is not to be taken down by one request: a promise nobody waited for is logged by its kind, and an exception nobody caught ends the process
    // (its state is not to be trusted) with the kind of error and not its words, which can quote what was asked
    process.on('unhandledRejection', (e) => say(`unhandled rejection (${e?.name ?? 'Error'})`));
    process.on('uncaughtException', (e) => { say(`fatal: uncaught exception (${e?.name ?? 'Error'})`); process.exit(1); });
    // the vector index is loaded here, before the port is opened, so that the first match_resume does not pay for it and a probe of /health is not answered by a server that is not ready
    const vectors = await timed('vectors', () => service.preload());
    if (strictVectors && !vectors) { say('the vector index is required here and could not be loaded (the reason is in the line above); stopping'); await shutdown(); return 1; }
    // the daily counts also go to Cloud Storage where the operator has set --counts-gcs (counts-writer.mjs); the address was checked at start
    let countsSink = null;
    if (config.countsGcs) {
      try { countsSink = createCountsWriter({ address: config.countsGcs, getToken: tokenSource === 'metadata' ? metadataToken() : gcloudToken(), endpoint: env.JC_GCS_ENDPOINT || undefined, log: say }).write; } catch (e) { say(`${e.message}`); await shutdown(); return 2; }
      say(`counts: also written to ${config.countsGcs}, one object for each aggregate`);
    }
    const app = createHttpApp({ service, createMcp: (context) => createMcpServer(service, { ...context, log: say }), token, log: say, behindProxy, countsSink, ...(keepAliveMs ? { timeouts: { keepAliveMs } } : {}) });
    handle = app;
    try { await timed('listening', () => app.start({ preload: false })); } catch (e) { say(`cannot listen on ${config.httpHost}:${config.http}: ${e?.code ?? e?.name ?? 'error'}`); await shutdown(); return 1; }
    return null; // serving: the process ends on a signal
  }
  handle = serveStdio(() => createMcpServer(service), { onerror: (e) => log(`protocol error: ${e.message}`) });
  return null; // serving: the process ends when the client closes stdin or a signal arrives
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { if (code !== null) process.exitCode = code; }, (e) => { log(`fatal: ${e?.stack ?? e}`); process.exitCode = 1; });
}
