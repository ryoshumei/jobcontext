// Run: node --test mcp/fictional-data.test.mjs
// The mark of a file whose data are invented (the table dataset_meta, store.mjs): the sample that anyone can build (sample/build.mjs) holds made-up companies, and their made-up figures sit in
// blocks named after gBizINFO and しょくばらぼ. Served as they are, they would carry the credit line and the page of a government source. What a marked file changes, and only that:
//   - get_company shows no credit line and no page of a source (url), and neither the list of companies to choose from nor get_job a credit line; the rest of each answer is the unmarked file's
//   - every answer of a tool begins with the sentence; every name of a public source in a sheet, its note on a company with no facts and the guide is followed by "(fictional sample)", and
//     every explanation of a kind of fact ends with it; where the guide would tell to show a credit line it says that there is none (tools.mjs FICTIONAL)
//   - a request that the protocol layer rejects before a tool runs (an argument that fails the input schema) gets the SDK's error and no sentence: the contract in store.mjs claims no more
//   - the instructions are the unmarked file's and then the one sentence that says the data are fictional sample data (tools.mjs FICTIONAL, the one place of the words): the rules within the
//     first 512 characters stay there
//   - over stdio, the title of the server says so too, and the start log has the sentence; the listing of the tools is the unmarked file's
//   - a mark that cannot be read (another value, no row fictional, other columns) stops the start: invented data are never served as real; ('fictional', 'false') is a file with no mark
//   - build-serving.mjs copies the table, every row, so that the serving file of a marked file is marked; it makes none for a file with no mark, and stops on a mark that cannot be read
// A file with no mark (every file of the live service) is served as before: on the fixture every test file uses, the service has the keys it had and the instructions are the ones
// listing-frozen.test.mjs pins over stdio, byte for byte.
// The companies, numbers and texts here are made up for this file: every number starts with 0, which no 法人番号 does.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { Client } = await import('@modelcontextprotocol/client');
const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));

const { openService } = await import('./service.mjs');
const { openStore } = await import('./store.mjs');
const { StartupError, errorKindOf } = await import('./errors.mjs');
const { buildServing } = await import('./build-serving.mjs');
const { resolveConfig } = await import('./config.mjs');
const { FICTIONAL, GUIDE_TOPICS } = await import('./tools.mjs');
const tmp = tempDir();
const opened = [];
after(() => { for (const service of opened) service.close(); tmp.remove(); });
const t = (name, fn) => test(name, { skip }, fn);

const ONE = '0999000002102', TWO = '0999000002103';
const GBIZ_CREDIT = '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成';
const SHOKUBA_CREDIT = '出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成';
// hojin_bango, name, employees, company_url, shokuba_url, careers.site_url, careers.site_final_url
const COMPANIES = [
  [ONE, 'カクウ商事1株式会社', 420, 'https://kakuu-one.example/', null, 'https://kakuu-one.example/careers/', 'https://kakuu-one.example/careers/'],
  [TWO, 'カクウ商事2株式会社', 35, null, null, null, null],
];
const JOBS = [
  [ONE, 'https://kakuu-one.example/jobs/1', 'html', 'Sample Widget Assembler', 'Tokyo', 'FULL_TIME', '2026-11-02', 'Assemble sample widgets in a sample plant.\n'],
  [TWO, 'https://kakuu-two.example/jobs/1', 'html', 'Sample Desk Clerk', 'Osaka', 'FULL_TIME', '2026-11-03', 'Answer sample calls at a sample desk.\n'],
];
const FACTS = [
  { hojin_bango: ONE, source: 'gbiz_basic', as_of: '2026-11-01', updated: '2026-10-01', items: {
    employees: { total: 420 }, employees_by_sex: { men: 300, women: 120 }, address: { text: '東京都千代田区カクウ1-1' }, business_summary: { text: 'Makes sample widgets for tests. It has one plant.', truncated: false },
  } },
  { hojin_bango: ONE, source: 'shokuba', as_of: '2026-11-01', updated: '2026-09-01', items: { tenure: [{ scope: '正社員', all: 9.5 }] } },
];

// What a builder writes to mark a file: the table, and the row ('fictional', 'true'). Written here in SQL, as the contract of store.mjs says it, not by a helper of the code under test.
function mark(path, rows = [['fictional', 'true']], table = 'dataset_meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID') {
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE ${table}`);
    for (const row of rows) db.prepare('INSERT INTO dataset_meta VALUES (?, ?)').run(...row);
  } finally { db.close(); }
}
// the same file twice: as it is, and marked
const plain = skip ? null : await makeFixtureDb(join(tmp.dir, 'plain'), { companies: COMPANIES, jobs: JOBS, companyFacts: FACTS });
const marked = skip ? null : join(tmp.dir, 'marked.sqlite');
if (!skip) { copyFileSync(plain.path, marked); mark(marked); }

const open = async (db, settings = {}, embedder = plain.embedder) => { const service = await openService({ db, ...settings }, { embedder, log: () => {} }); opened.push(service); return service; };
const sha = (text) => createHash('sha256').update(text).digest('hex');
// The instructions depend on the mode, not on the file: sha256 of them as listing-frozen.test.mjs pins them over stdio, for the full text with one deployment's note (internal beta,
// the value of --title-note they are pinned with) and for the public version
const MODES = { full: [{ titleNote: 'internal beta' }, '947c211dfa6acf14cdb81eefc89a5292413e0e2901bdc4794649981a870a9122'], public: [{ aiRestricted: 'serve', matchResume: 'off', sourceText: 'excerpt' }, '8a6809a0be180733ecc4e5f6472947b5aaf6ebc2c066ec1af055ec061d4c9843'] };
const KEYS_BEFORE = ['config', 'tools', 'vocabulary', 'stats', 'fields', 'search', 'instructions', 'preload', 'close']; // the keys of the service before the mark (commit 7eab0ea)
const answer = async (service, name, args) => { const result = await service.tools[name].handler(args); assert.notEqual(result.isError, true, result.content[0].text); return JSON.parse(result.content[0].text); };
// an answer of the unmarked file without what a marked file leaves out: the credit lines, and the page of each source
const withoutSources = ({ credit, ...rest }) => ({ ...rest, ...(rest.facts ? { facts: rest.facts.map(({ url, credit: line, ...block }) => block) } : {}) });
// an answer of the marked file without what it adds: the sentence (its first key), and the words after each name of a source
const withoutNotice = (answer) => { const { fictional, ...rest } = JSON.parse(JSON.stringify(answer).replaceAll(` ${FICTIONAL.source}`, '')); return rest; };
// the names of public sources in an answer that are not followed by the words of FICTIONAL.source (the names as the sheet writes them, the longest first)
const SOURCE_NAMES = ['職場情報総合サイト（しょくばらぼ）', 'gBizINFO', 'しょくばらぼ'];
const bareSourceNames = (answer) => { let text = JSON.stringify(answer); for (const name of SOURCE_NAMES) text = text.replaceAll(`${name} ${FICTIONAL.source}`, ''); return text.match(/gBizINFO|しょくばらぼ/g) ?? []; };

t('a marked file: get_company shows no credit line and no page of a source, and every name of a source in it (labels, notes, kinds, the mark of a company\'s own words) carries the words of FICTIONAL.source, in both versions; the rest of the sheet is the unmarked file\'s', async () => {
  assert.match(FICTIONAL.source, /fictional sample/);
  for (const [mode, [settings]] of Object.entries(MODES)) {
    const before = await answer(await open(plain.path, settings), 'get_company', { company: ONE });
    assert.deepEqual(before.facts.map((block) => [block.source, block.name, block.url, block.credit]), [
      ['gbiz_basic', 'gBizINFO', `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${ONE}`, GBIZ_CREDIT],
      ['shokuba', '職場情報総合サイト（しょくばらぼ）', 'https://shokuba.mhlw.go.jp/', SHOKUBA_CREDIT],
    ], `${mode}, unmarked: each block carries the name, the page and the credit line of its source, as before`);
    assert.match(before.facts[0].items.employees_by_sex.note, /gBizINFO/, `${mode}, unmarked: a note names the source`);
    assert.match(before.fact_kinds.reported, /gBizINFO/, `${mode}, unmarked: so does a kind`);
    if (mode === 'public') assert.match(before.facts[0].items.business_summary.value.text, /^企業自述（gBizINFO）：/, 'and the mark of the company\'s own words');
    const markedService = await open(marked, settings);
    const after = await answer(markedService, 'get_company', { company: ONE });
    assert.deepEqual(after.facts.map((block) => [block.source, block.name, 'url' in block, 'credit' in block]), [
      ['gbiz_basic', `gBizINFO ${FICTIONAL.source}`, false, false], ['shokuba', `職場情報総合サイト（しょくばらぼ） ${FICTIONAL.source}`, false, false],
    ], `${mode}, marked: each label names the source with the words; no page and no credit line`);
    assert.doesNotMatch(JSON.stringify(after), /info\.gbiz\.go\.jp|shokuba\.mhlw\.go\.jp|出典/, `${mode}: no link and no credit of a government source anywhere in the answer`);
    assert.deepEqual(bareSourceNames(after), [], `${mode}: no name of a source without the words`);
    for (const [kind, text] of Object.entries(after.fact_kinds)) assert.ok(text.endsWith(` ${FICTIONAL.source}`), `${mode}: the explanation of ${kind} (the register, the law, the state ...) ends with the words`);
    assert.deepEqual(withoutNotice(after), withoutSources(before), `${mode}: nothing else changes`);
    // a company with no facts: the note that says so names the sources too
    const [none, noneBefore] = [await answer(markedService, 'get_company', { company: TWO }), await answer(await open(plain.path, settings), 'get_company', { company: TWO })];
    assert.match(noneBefore.facts_note, /gBizINFO/, `${mode}, unmarked: the note names the sources`);
    assert.deepEqual(bareSourceNames(none), [], `${mode}: marked, it names none without the words`);
    assert.deepEqual(withoutNotice(none), noneBefore, `${mode}: nothing else changes`);
  }
});

t('a marked file: the guide names no source without the words of FICTIONAL.source, and where it tells to show a credit line it says instead that there is none, in both versions; every other line of every topic is the unmarked guide\'s', async () => {
  const guide = async (service, topic) => (await service.tools.job_search_guide.handler({ topic })).content[0].text;
  assert.doesNotMatch(FICTIONAL.credits, /show the credit line|credit line (?:that comes with|to show)/, 'the words say that there is none');
  assert.match(FICTIONAL.credits, /invented/);
  for (const [mode, [settings]] of Object.entries(MODES)) {
    const unmarked = await open(plain.path, settings), markedService = await open(marked, settings);
    for (const topic of ['coverage', 'present', 'companies', 'rules']) {
      const text = await guide(unmarked, topic);
      assert.match(text, /gBizINFO/, `${mode}, unmarked: ${topic} names the sources, as before`);
      if (topic !== 'coverage') assert.match(text, /show the credit line|credit line (?:that comes with|to show)/, `${mode}, unmarked: ${topic} tells to show the credit line, as before`);
    }
    for (const topic of GUIDE_TOPICS) {
      const plainText = await guide(unmarked, topic);
      const [first, ...lines] = (await guide(markedService, topic)).split('\n');
      const markedText = lines.join('\n');
      assert.equal(first, FICTIONAL.notice, `${mode} ${topic}: the sentence first`);
      assert.deepEqual(bareSourceNames(markedText), [], `${mode} ${topic}: no source named without the words`);
      assert.doesNotMatch(markedText, /show the credit line|credit line (?:that comes with|to show)/, `${mode} ${topic}: no credit line to show`);
      const [plainLines, markedLines] = [plainText.split('\n'), markedText.replaceAll(` ${FICTIONAL.source}`, '').split('\n')];
      assert.equal(markedLines.length, plainLines.length, `${mode} ${topic}: the same lines`);
      plainLines.forEach((line, n) => { if (markedLines[n] !== line) assert.match(line, /credit line/, `${mode} ${topic}: only a line on credit lines differs, and this one does: ${line}`); });
    }
    for (const topic of ['rules', 'companies']) assert.ok((await guide(markedService, topic)).includes(FICTIONAL.credits), `${mode}: ${topic} says that there is no credit line to show`);
  }
});

t('a marked file: the list of companies to choose from and get_job carry no credit line (the employee count and the prefecture are values of gBizINFO there); the rest is the unmarked file\'s', async () => {
  const [unmarked, markedService] = [await open(plain.path), await open(marked)];
  const list = await answer(unmarked, 'get_company', { company: 'カクウ商事' });
  assert.equal(list.matches, 2);
  assert.equal(list.credit, GBIZ_CREDIT, 'unmarked: one credit line for the list, as before');
  const markedList = await answer(markedService, 'get_company', { company: 'カクウ商事' });
  assert.ok(!('credit' in markedList), 'marked: none');
  assert.deepEqual(withoutNotice(markedList), withoutSources(list), 'nothing else changes');
  const id = (await answer(unmarked, 'search_jobs', { query: 'widgets' })).results[0].id;
  const job = await answer(unmarked, 'get_job', { id });
  assert.equal(job.company.employees, 420);
  assert.equal(job.credit, GBIZ_CREDIT, 'unmarked: the employee count carries the credit line, as before');
  const markedJob = await answer(markedService, 'get_job', { id });
  assert.ok(!('credit' in markedJob), 'marked: none');
  assert.deepEqual(withoutNotice(markedJob), withoutSources(job), 'nothing else changes');
});

t('a marked file: every answer of every tool begins with the sentence, as its first key (fictional) in JSON and as its first line in text (the guide, an error, whose kind stays); the rest is the unmarked file\'s answer', async () => {
  const [unmarked, markedService] = [await open(plain.path), await open(marked)];
  const id = (await answer(unmarked, 'search_jobs', { query: 'widgets' })).results[0].id;
  const calls = [
    ['search_jobs', { query: 'widgets' }], ['filter_jobs', {}], ['get_job', { id }], ['get_company', { company: ONE }], ['get_company', { company: 'カクウ商事' }],
    ['match_resume', { resume: 'Assembles sample widgets in a sample plant.' }], ['similar_jobs', { ids: [id] }], ['search_by_meaning', { request: 'sample widgets' }],
    ['job_search_guide', {}], ['get_job', { id: 'not-an-id' }],
  ];
  assert.deepEqual([...new Set(calls.map(([name]) => name))].sort(), Object.keys(markedService.tools).sort(), 'every tool of the server');
  for (const [name, args] of calls) {
    const what = `${name} ${JSON.stringify(args)}`;
    const before = await unmarked.tools[name].handler(args), after = await markedService.tools[name].handler(args);
    const [plainText, markedText] = [before.content[0].text, after.content[0].text];
    assert.equal(after.isError, before.isError, what);
    if (!before.isError && plainText.startsWith('{')) {
      const parsed = JSON.parse(markedText);
      assert.deepEqual([Object.keys(parsed)[0], parsed.fictional], ['fictional', FICTIONAL.notice], `${what}: the first key`);
      assert.deepEqual(withoutNotice(parsed), withoutSources(JSON.parse(plainText)), `${what}: and then the unmarked answer`);
    } else {
      assert.equal(markedText, `${FICTIONAL.notice}\n${plainText}`, `${what}: the first line, and then the unmarked answer`);
      assert.equal(errorKindOf(after), errorKindOf(before), `${what}: the kind of an error stays`);
    }
  }
});

t('a marked file: the instructions are the unmarked file\'s and then the one sentence that says the data are fictional sample data, so that the rules within the first 512 characters (all that ChatGPT reads) are the same, in both modes; the service says what it says of the unmarked file', async () => {
  assert.match(FICTIONAL.notice, /fictional sample data/, 'the sentence says so');
  assert.match(FICTIONAL.notice, /^[^.!?]+[.!?]$/, 'in one sentence');
  for (const [mode, [settings]] of Object.entries(MODES)) {
    const unmarked = await open(plain.path, settings), markedService = await open(marked, settings);
    assert.equal(markedService.instructions, `${unmarked.instructions} ${FICTIONAL.notice}`, `${mode}: the instructions as they are, then the sentence`);
    // the rules of the essentials ("Rules: a; b; ...; z." before the tools), and those of them that end within the first 512 characters
    const { instructions } = unmarked, rules = instructions.slice(instructions.indexOf('Rules: ') + 'Rules: '.length, instructions.indexOf(' Tools: ')).split('; ');
    const within = (text) => rules.filter((rule) => text.includes(rule) && text.indexOf(rule) + rule.length <= 512);
    assert.ok(rules.length >= 10 && within(instructions).length === rules.length, `${mode}: every rule is within the first 512 characters of an unmarked file`);
    assert.deepEqual(within(markedService.instructions), within(instructions), `${mode}: and of a marked file`);
    assert.ok(markedService.instructions.length <= 1_500, `${mode}: within the bound that docs.test.mjs and e2e.test.mjs hold the instructions to (${markedService.instructions.length} characters)`);
    assert.deepEqual([unmarked.dataset, markedService.dataset], [{ fictional: false }, { fictional: true }]);
    for (const key of ['stats', 'fields', 'search']) assert.deepEqual(markedService[key], unmarked[key], `${mode}: ${key}`);
    assert.deepEqual({ ...markedService.config, db: null }, { ...unmarked.config, db: null }, `${mode}: config`);
  }
});

// The server over stdio, as a client sees it: -> {title, instructions, tools (the listing as JSON, with the path of the file, which a description can name, as <db>), log (the lines of its start),
// answers (of the calls [[tool, arguments]], made in turn)}
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JC_MCP_'))); // no setting of the caller's changes what is said here
async function connect(db, args = [], calls = []) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER, '--db', db, '--fake', ...args], env: cleanEnv, stderr: 'pipe' });
  const stderr = [];
  transport.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  const client = new Client({ name: 'fictional-data-test', version: '1.0.0' });
  await client.connect(transport);
  try {
    const answers = [];
    for (const [name, input] of calls) answers.push(await client.callTool({ name, arguments: input }));
    return { title: client.getServerVersion().title, instructions: client.getInstructions(), tools: JSON.stringify((await client.listTools()).tools).replaceAll(db, '<db>'), log: stderr.join('').split('\n').filter(Boolean), answers };
  } finally { await client.close(); }
}

t('over stdio, a marked file: a request that the protocol layer rejects before a tool runs (an argument that fails the input schema) gets the SDK\'s error and no sentence, while an error of a tool has it: the contract in store.mjs claims no more', async () => {
  const { answers: [rejected, refused] } = await connect(marked, [], [['search_jobs', { query: '' }], ['search_jobs', { query: 'a' }]]);
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /^Input validation error/, 'the SDK answered: the tool never ran');
  assert.ok(!rejected.content[0].text.includes(FICTIONAL.notice), 'so no sentence');
  assert.equal(refused.isError, true);
  assert.ok(refused.content[0].text.startsWith(`${FICTIONAL.notice}\n`), 'the tool ran and refused the one-character term: the sentence is there');
});

t('over stdio, a marked file: the title of the server says fictional sample data, the instructions begin with the sentence and the start log has it; the listing of the tools is the unmarked file\'s, and an unmarked file says none of it', async () => {
  const [unmarked, markedServer] = [await connect(plain.path), await connect(marked)];
  assert.equal(markedServer.title, FICTIONAL.title);
  assert.match(markedServer.title, /fictional sample data/);
  assert.ok(markedServer.instructions.endsWith(` ${FICTIONAL.notice}`));
  assert.ok(markedServer.log.some((line) => line.includes(FICTIONAL.notice)), markedServer.log.join('\n'));
  assert.equal(markedServer.tools, unmarked.tools, 'the listing is the same');
  assert.equal(unmarked.title, 'jobContext', 'unmarked: the title of a server with no note (--title-note)');
  assert.ok(!unmarked.instructions.includes(FICTIONAL.notice) && !unmarked.log.some((line) => /fictional/i.test(line)), 'unmarked: no word of it');
  assert.equal((await connect(marked, ['--source-text', 'excerpt'])).title, FICTIONAL.title, 'the public version of a marked file says it too');
});

t('a mark that cannot be read stops the start, and says what the table must hold: invented data are never served as real; (\'fictional\', \'false\') is a file with no mark', async () => {
  const copy = (name, ...how) => { const path = join(tmp.dir, `${name}.sqlite`); copyFileSync(plain.path, path); mark(path, ...how); return path; };
  for (const [name, rows] of [['other-value', [['fictional', 'yes']]], ['other-case', [['fictional', 'True']]], ['no-row', [['name', 'a sample']]], ['null', [['fictional', null]]]]) {
    await assert.rejects(open(copy(name, rows)), (e) => e instanceof StartupError && e.message.includes('dataset_meta') && e.message.includes("('fictional', 'true')"), name);
  }
  await assert.rejects(open(copy('other-columns', [['fictional', 'true']], 'dataset_meta (name TEXT, flag TEXT)')), (e) => e instanceof StartupError && e.message.includes('dataset_meta'), 'other columns');
  const notMarked = await open(copy('false', [['fictional', 'false'], ['name', 'real data']]));
  assert.deepEqual(notMarked.dataset, { fictional: false });
  assert.equal(notMarked.instructions, (await open(plain.path)).instructions);
});

t('build-serving.mjs: the serving file of a marked file holds the table as it is, every row, and is served as marked; that of a file with no mark has no such table; a mark that cannot be read stops the build, and nothing is written', async () => {
  const main = await makeFixtureDb(join(tmp.dir, 'main')); // the fixture every test file uses, which build-serving.test.mjs builds serving files of
  const markedMain = join(tmp.dir, 'main-marked.sqlite'), badMain = join(tmp.dir, 'main-bad.sqlite');
  copyFileSync(main.path, markedMain);
  mark(markedMain, [['fictional', 'true'], ['name', 'a made-up sample']]);
  copyFileSync(main.path, badMain);
  mark(badMain, [['fictional', 'yes']]);
  const rows = (path) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare("SELECT name FROM sqlite_master WHERE name = 'dataset_meta'").get() ? db.prepare('SELECT key, value FROM dataset_meta ORDER BY key').all().map((r) => [r.key, r.value]) : null; } finally { db.close(); } };
  const build = (source, name) => buildServing({ source, out: join(tmp.dir, 'serving', `${name}.sqlite`), log: () => {} });
  const served = (await build(markedMain, 'marked')).out;
  assert.deepEqual(rows(served), [['fictional', 'true'], ['name', 'a made-up sample']], 'every row, as it is');
  const fromMarked = await open(served, {}, main.embedder);
  assert.deepEqual(fromMarked.dataset, { fictional: true });
  assert.ok(fromMarked.instructions.endsWith(` ${FICTIONAL.notice}`));
  assert.equal(rows((await build(main.path, 'plain')).out), null, 'a file with no mark: no table');
  await assert.rejects(build(badMain, 'bad'), /dataset_meta says fictional "yes"/);
  assert.equal(existsSync(join(tmp.dir, 'serving', 'bad.sqlite')), false, 'nothing at --out');
});

t('a file with no mark, the fixture every test file uses: the service has the keys it had, and dataset after them; the instructions are the pinned ones, byte for byte; config, stats, fields and search are what the store says', async () => {
  const fixture = await makeFixtureDb(join(tmp.dir, 'fixture'));
  for (const [mode, [settings, pinned]] of Object.entries(MODES)) {
    const service = await open(fixture.path, settings, fixture.embedder);
    assert.deepEqual(Object.keys(service), [...KEYS_BEFORE, 'dataset'], mode);
    assert.equal(sha(service.instructions), pinned, `${mode}: the instructions of before`);
    assert.deepEqual(service.dataset, { fictional: false }, mode);
    const config = resolveConfig({ db: fixture.path, ...settings });
    const store = await openStore(config);
    try {
      assert.deepEqual({ config: service.config, stats: service.stats, fields: service.fields, search: service.search }, { config, stats: store.stats, fields: store.fields, search: store.search }, mode);
    } finally { store.close(); }
  }
});
