#!/usr/bin/env node
// The smoke test of this repository: it builds the fictional sample, starts the server on it as a user does (node mcp/server.mjs, over stdio), once as it starts with no flag and once with
// the flags of the public version, calls each of the seven tools of the public version with a request that makes sense for the sample, and checks every answer.
//
//   node scripts/smoke.mjs [--db <file>] [--root <folder>]
//
//   --db <file>       check this database instead of building the sample into a temporary folder: a file of sample/build.mjs, or a serving file made from one (it is only read)
//   --root <folder>   the folder that holds mcp/ and sample/ (default: the one above scripts/)
//
// An answer passes when the tool did not report an error, the answer begins with the notice that the data are fictional (the first key of an answer in JSON, the first line of one in text),
// it names no public source without the tag "(fictional sample)" and links to no page of one, it says nowhere that a text is sent to a cloud service, and it holds what was asked for (results, a
// posting, the facts of a company, a section of the guide). The words of the notice and of the tag are the server's own (mcp/tools.mjs FICTIONAL). The start of the server passes when its title says the data are fictional, its instructions
// end with the notice, it lists the seven tools (and, in the public version, no other), and no description of a tool says that a text is sent to a cloud service: the sample's vectors are the
// offline stand-in's, so the server embeds on this machine and must say so.
// It prints a line for the build, a line for each start of the server and one line per tool and mode, then the verdict. Exit code: 0 every answer passed, 1 one did not (its line says
// why), 2 a wrong argument, a root without the server and the sample, or a server whose packages are not installed (npm ci --prefix mcp).
// Nothing leaves the machine: the sample's vectors are the offline stand-in's, and the server embeds a request with the same stand-in. Only node: modules are imported here; the server's words
// are read from the root at run time.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// The public sources whose names would vouch for a figure: the names the server gives them, and the names their credit lines use; longest first, so that a name is read whole. And the hosts
// of their pages. In a file marked as invented, a name is always followed by the tag, and no page of a source is linked.
const SOURCE_NAMES = ['職場情報総合サイト（しょくばらぼ）', '職場情報総合サイト', 'しょくばらぼ', 'Gビズインフォ', 'gBizINFO'];
const SOURCE_HOSTS = ['gbiz.go.jp', 'mhlw.go.jp'];
// A sentence that says a text is sent to a cloud service ("the request is sent to Google Vertex AI", "sends the profile text to Google"): the words of the server where Vertex AI embeds, never right
// on the sample. A posting that names a cloud among its skills (AWS or Google Cloud) says no such thing.
const CLOUD_CLAIM = /\bsen(?:t|ds?|ding)\b[^.;\n]{0,60}?\b(?:Google|Vertex AI|cloud service)/i;
const cloudProblem = (text) => { const m = CLOUD_CLAIM.exec(text); return m ? `it says that a text is sent to a cloud service ("${m[0]}")` : null; };

// The two ways the server is started: as it starts with no flag (full text, eight tools), and with the flags of the public version (the public service sets them in its environment:
// restricted postings served, match_resume off, get_job without the text of a posting).
export const MODES = Object.freeze({
  default: [],
  public: ['--ai-restricted', 'serve', '--match-resume', 'off', '--source-text', 'excerpt'],
});
export const TOOLS = Object.freeze(['job_search_guide', 'search_jobs', 'filter_jobs', 'search_by_meaning', 'similar_jobs', 'get_job', 'get_company']);

// What is asked of the sample.
const KEYWORD = '経理'; // accounting: in the titles of postings of several companies
const FILTER = { prefecture: ['大阪府'], employment: ['regular'] };
// The vectors of the sample are made by the offline stand-in (vectors/fake.mjs), which hashes the characters and the pairs of characters of a text into 64 numbers: it ranks the postings that
// share the characters of a request, not those that mean the same. So the request is made of words the postings themselves use (経理担当, 決算: titles such as 経理（決算担当） and
// 経理・財務担当) and names no place, whose characters the postings of every kind of work in that place share. With it the best results are postings in accounting, which is checked: a
// server that embedded the request otherwise than the vectors were made would rank at random. Other words (経理 月次決算 東京, or "accountant") get an answer too, not a sensible one.
const MEANING = { request: '経理担当 決算', expect: '経理' };
const COMPANY = 'ラグモ精工株式会社'; // a company of the sample with facts under both public sources

const TIMEOUT_MS = 30_000;
const PROTOCOL = '2025-06-18';

// -> the problems of the names and links of public sources in a text (none: [])
function sourceProblems(text, tag) {
  const problems = new Set();
  for (let at = 0; at < text.length;) {
    const name = SOURCE_NAMES.find((candidate) => text.startsWith(candidate, at));
    if (!name) { at++; continue; }
    if (!text.startsWith(` ${tag}`, at + name.length)) problems.add(`it names ${name} without "${tag}"`);
    at += name.length;
  }
  for (const host of SOURCE_HOSTS) if (text.includes(host)) problems.add(`it links to the pages of a public source (${host})`);
  return [...problems];
}

// -> the problems of one answer of a tool (none: []). answer: the result of tools/call ({content, isError}); notice: the sentence that begins every answer of a file marked as invented,
// the first key (fictional) of an answer in JSON or the first line of one in text; tag: the words that follow every name of a public source in such a file; wants(body): the problem of
// what the answer holds (body: the answer parsed, or its text), or null.
export function judge(answer, { notice, tag, wants = () => null }) {
  const text = (answer?.content ?? []).filter((item) => item.type === 'text').map((item) => item.text).join('\n');
  if (!text.trim()) return ['the answer is empty'];
  const problems = [];
  const json = text.startsWith('{');
  let body = text;
  if (json) {
    try { body = JSON.parse(text); } catch { return ['the answer is not the JSON it seems to be']; }
  }
  const noticed = json ? Object.keys(body)[0] === 'fictional' && body.fictional === notice : text.split('\n')[0] === notice;
  if (answer.isError) problems.push(`the tool answered with an error: ${(noticed ? text.slice(notice.length) : text).trim().slice(0, 200)}`);
  else if (!noticed) problems.push('it does not begin with the notice that the data are fictional');
  else if (!json && !text.slice(notice.length).trim()) problems.push('the answer is the notice and nothing else');
  problems.push(...sourceProblems(text, tag));
  const cloud = cloudProblem(text);
  if (cloud) problems.push(cloud);
  if (!problems.length) {
    const wanted = wants(body);
    if (wanted) problems.push(wanted);
  }
  return problems;
}

// The server as a user starts it, in an environment without the settings of the server and of the embedder (JC_MCP_*, VECTORS_*): what is under test is the file and the flags.
// -> {request(method, params), notify(method, params), stop(), log()}: request answers the result of a call, or throws with the error of the protocol, the end of the server or a timeout.
function startServer({ root, db, flags }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(JC_MCP_|VECTORS_)/.test(name)));
  const child = spawn(process.execPath, [join(root, 'mcp', 'server.mjs'), '--db', db, ...flags], { stdio: ['pipe', 'pipe', 'pipe'], env });
  const pending = new Map();
  let buffer = '', log = '', next = 0, ended = null;
  const endAll = (why) => { ended ??= why; for (const [, settle] of pending) settle({ error: { message: ended } }); pending.clear(); };
  child.on('error', (e) => endAll(`the server could not be started: ${e.message}`));
  child.stdin.on('error', () => {}); // a server that has ended: endAll says so
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { log += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const settle = pending.get(message.id);
      if (settle) { pending.delete(message.id); settle(message); }
    }
  });
  const exited = new Promise((done) => child.on('close', (code, signal) => { endAll(`the server ended (${signal ?? `exit code ${code}`})`); done(); }));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method, params) => new Promise((done, fail) => {
    if (ended) { fail(new Error(ended)); return; }
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`no answer to ${method} in ${TIMEOUT_MS / 1000} s`)); }, TIMEOUT_MS);
    pending.set(id, (message) => { clearTimeout(timer); if (message.error) fail(new Error(message.error.message)); else done(message.result); });
    send({ id, method, params });
  });
  const stop = async () => {
    child.stdin.end(); // a stdio server ends with its input
    const kill = setTimeout(() => child.kill('SIGKILL'), 5_000);
    await exited;
    clearTimeout(kill);
  };
  return { request, notify: (method, params) => send({ method, params }), stop, log: () => log };
}

const lastLine = (text) => text.trim().split('\n').at(-1) ?? '';
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// One start of the server and the seven calls. -> the lines of the start and of the tools: {name, ok, detail}
async function runMode({ root, db, mode, words, topics }) {
  const lines = [];
  const server = startServer({ root, db, flags: MODES[mode] });
  try {
    try {
      const started = await server.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'jobcontext-smoke', version: '1' } });
      server.notify('notifications/initialized');
      const { tools } = await server.request('tools/list', {});
      const listed = tools.map((tool) => tool.name);
      const problems = [];
      if (!/fictional/i.test(started.serverInfo?.title ?? '')) problems.push(`the title of the server (${JSON.stringify(started.serverInfo?.title)}) does not say the data are fictional`);
      if (!(started.instructions ?? '').endsWith(words.notice)) problems.push('the instructions do not end with the notice');
      const missing = TOOLS.filter((name) => !listed.includes(name)), extra = listed.filter((name) => !TOOLS.includes(name));
      if (missing.length) problems.push(`the tools ${missing.join(', ')} are not listed`);
      if (mode === 'public' && extra.length) problems.push(`the public version lists ${extra.join(', ')} too`);
      const cloud = cloudProblem(JSON.stringify(tools));
      if (cloud) problems.push(`a description ${cloud.replace(/^it /, '')}`);
      lines.push({ name: 'server', ok: !problems.length, detail: problems.length ? problems.join('; ') : `${JSON.stringify(started.serverInfo.title)}, ${count(listed.length, 'tool')}, the notice ends the instructions` });
    } catch (e) {
      lines.push({ name: 'server', ok: false, detail: `${e.message}${server.log() ? `: ${lastLine(server.log())}` : ''}` });
      for (const name of TOOLS) lines.push({ name, ok: false, detail: 'not called: the server did not start' });
      return lines;
    }
    // -> what the answer holds, parsed (also when it failed a check: the calls after it still have something to ask for), or null
    const call = async (name, args, wants, detail) => {
      let answer;
      try { answer = await server.request('tools/call', { name, arguments: args }); } catch (e) { lines.push({ name, ok: false, detail: e.message }); return null; }
      const problems = judge(answer, { ...words, wants });
      const text = (answer.content ?? []).map((item) => item.text ?? '').join('\n');
      let body = null;
      try { body = text.startsWith('{') ? JSON.parse(text) : text; } catch { /* judge says so */ }
      lines.push(problems.length ? { name, ok: false, detail: problems.join('; ') } : { name, ok: true, detail: detail(body, text) });
      return body;
    };
    const results = (body) => (Array.isArray(body.results) && body.results.length ? null : 'no results');

    // the guide: the overview and every topic, in one line
    let guideChars = 0;
    const guideProblems = [];
    for (const topic of [undefined, ...topics]) {
      let answer;
      try { answer = await server.request('tools/call', { name: 'job_search_guide', arguments: topic === undefined ? {} : { topic } }); } catch (e) { guideProblems.push(`${topic ?? 'overview'}: ${e.message}`); continue; }
      const problems = judge(answer, words);
      if (problems.length) guideProblems.push(`${topic ?? 'overview'}: ${problems.join('; ')}`);
      guideChars += (answer.content ?? []).reduce((n, item) => n + (item.text?.length ?? 0), 0);
    }
    lines.push({ name: 'job_search_guide', ok: !guideProblems.length, detail: guideProblems.length ? guideProblems.join(' | ') : `the overview and ${count(topics.length, 'topic')}, ${count(guideChars, 'character')}` });

    const found = await call('search_jobs', { query: KEYWORD }, results, (body) => `${count(body.total, 'posting')} for ${KEYWORD}; first: ${body.results[0].title}`);
    await call('filter_jobs', FILTER, results, (body) => `${count(body.total, 'posting')} in ${FILTER.prefecture.join(', ')}, ${FILTER.employment.join(', ')} employment`);
    const ranked = (body) => results(body)
      ?? (body.not_matchable ? `${count(body.not_matchable.total, 'posting')} served cannot be ranked by meaning (no vectors)` : null)
      ?? (String(body.results[0].title).includes(MEANING.expect) ? null : `the best result for "${MEANING.request}" is ${JSON.stringify(body.results[0].title)}, which has no ${MEANING.expect}: the request was not ranked as the vectors were made`);
    await call('search_by_meaning', { request: MEANING.request }, ranked, (body) => `best of ${count(body.total, 'posting')} for "${MEANING.request}": ${body.results[0].title} (${body.results[0].score})`);
    const id = found?.results?.[0]?.id;
    if (id) {
      await call('similar_jobs', { ids: [id] }, results, (body) => `${count(body.results.length, 'posting')} like ${body.seeds[0].title}`);
      await call('get_job', { id }, (body) => (body.id === id && body.title ? null : `not the posting ${id}`), (body, text) => `${body.title}: ${mode === 'public' ? 'the facts and the requirement lines, no text' : `${count(body.text_chars ?? 0, 'character')} of text`} (${count(text.length, 'character')} in all)`);
    } else {
      for (const name of ['similar_jobs', 'get_job']) lines.push({ name, ok: false, detail: 'not called: search_jobs gave no posting to ask for' });
    }
    await call('get_company', { company: COMPANY }, (body) => (Array.isArray(body.facts) && body.facts.length ? null : `no facts of ${COMPANY}`), (body) => `${body.company.name}: ${count(body.facts.length, 'block')} of facts (${body.facts.map((block) => block.name).join('; ')})`);
    return lines;
  } finally {
    await server.stop();
  }
}

// The server's own words for a file marked as invented (mcp/tools.mjs FICTIONAL: the notice and the tag) and the topics of its guide. -> {words, topics}, or an Error that says what is wrong
async function serverWords(root) {
  const tools = join(root, 'mcp', 'tools.mjs');
  let FICTIONAL, GUIDE_TOPICS;
  try {
    ({ FICTIONAL, GUIDE_TOPICS } = await import(pathToFileURL(tools).href));
  } catch (e) {
    return new Error(e?.code === 'ERR_MODULE_NOT_FOUND' ? `the server cannot load its packages (${e.message.split('\n')[0]}): install them first, with npm ci --prefix ${join(root, 'mcp')}` : `${tools} cannot be read: ${e.message}`);
  }
  if (!/fictional/i.test(FICTIONAL?.notice ?? '') || !/fictional/i.test(FICTIONAL?.source ?? '') || !Array.isArray(GUIDE_TOPICS)) return new Error(`${tools} has no words that say the data are fictional (FICTIONAL), or no topics of the guide`);
  return { words: { notice: FICTIONAL.notice, tag: FICTIONAL.source }, topics: GUIDE_TOPICS.filter((topic) => topic !== 'overview') };
}

// The two starts of the server on the database `db`. -> {answers: {passed, failed}, starts: {passed, failed}}; log gets each line as it is made.
async function smoke({ root, db, words, topics, log }) {
  const answers = { passed: 0, failed: 0 }, starts = { passed: 0, failed: 0 };
  for (const mode of Object.keys(MODES)) {
    for (const line of await runMode({ root, db, mode, words, topics })) {
      (line.name === 'server' ? starts : answers)[line.ok ? 'passed' : 'failed']++;
      log(`${mode.padEnd(8)} ${line.name.padEnd(18)} ${line.ok ? 'ok  ' : 'FAIL'}  ${line.detail}`);
    }
  }
  return { answers, starts };
}

// The last line: the verdict
function verdict({ answers, starts }) {
  if (!answers.failed && !starts.failed) return `smoke: passed: ${count(answers.passed, 'answer')} of ${TOOLS.length} tools in ${count(starts.passed, 'start')} of the server, each with the notice that the data are fictional`;
  const failed = [answers.failed && `${answers.failed} of ${answers.passed + answers.failed} answers`, starts.failed && `${starts.failed} of ${starts.passed + starts.failed} starts of the server`].filter(Boolean);
  return `smoke: FAILED: ${failed.join(', ')}`;
}

export const USAGE = `usage: node scripts/smoke.mjs [--db <file>] [--root <folder>]
  builds the fictional sample (or takes --db), starts node mcp/server.mjs on it over stdio, once with no flag and once with ${MODES.public.join(' ')},
  calls ${TOOLS.join(', ')}, and checks that every answer holds what was asked for, begins with the notice that the data are fictional
  names no public source without "(fictional sample)" and says nowhere that a text is sent to a cloud service. Exit code: 0 passed, 1 an answer failed, 2 a wrong argument, no server under the root or its
  packages not installed (npm ci --prefix mcp).`;

export async function main(argv, { log = console.log, err = console.error } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { db: { type: 'string' }, root: { type: 'string' }, help: { type: 'boolean' } } }));
  } catch (e) {
    err(`smoke: ${e.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) { log(USAGE); return 0; }
  const root = resolve(values.root ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const server = join(root, 'mcp', 'server.mjs'), builder = join(root, 'sample', 'build.mjs');
  if (!existsSync(server) || !existsSync(builder)) { err(`smoke: ${root} holds no mcp/server.mjs and sample/build.mjs: run it from the repository, or give --root\n${USAGE}`); return 2; }
  if (values.db !== undefined && !existsSync(values.db)) { err(`smoke: ${values.db} does not exist`); return 2; }
  const known = await serverWords(root);
  if (known instanceof Error) { err(`smoke: ${known.message}`); return 2; }
  const scratch = values.db === undefined ? mkdtempSync(join(tmpdir(), 'jobcontext-smoke-')) : null; // the sample is built here, and removed with it
  try {
    let db = values.db === undefined ? null : resolve(values.db);
    if (db === null) {
      db = join(scratch, 'jobcontext-sample.sqlite');
      const built = spawnSync(process.execPath, [builder, '--out', db], { encoding: 'utf8' });
      if (built.status !== 0) { log(`build    sample/build.mjs   FAIL  exit code ${built.status}: ${lastLine(built.stderr || built.stdout)}`); log('smoke: FAILED: the sample could not be built'); return 1; }
      log(`build    sample/build.mjs   ok    ${basename(db)}: ${lastLine(built.stdout).replace(/^built \S+: /, '')}`);
    }
    const result = await smoke({ root, db, ...known, log });
    log(verdict(result));
    return result.answers.failed || result.starts.failed ? 1 : 0;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`smoke: ${e?.stack ?? e}`); process.exitCode = 2; });
}
