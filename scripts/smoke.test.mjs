// Run: node --test scripts/smoke.test.mjs
// The smoke test (smoke.mjs): its judgement of an answer, held to answers written here, and the whole run on the fictional sample, which must pass, and on the same file without its mark,
// which must fail. The names of the public sources below are the ones the server credits; the answers that hold them are made up for this file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge } from './smoke.mjs';

const SMOKE = fileURLToPath(new URL('./smoke.mjs', import.meta.url));
// The folder that holds mcp/ and sample/: the root of this repository, one folder above scripts/. In the tree this repository is exported from, scripts/ lies three folders below it.
const here = dirname(SMOKE);
const root = [join(here, '..'), join(here, '..', '..', '..')].find((dir) => existsSync(join(dir, 'mcp', 'server.mjs')) && existsSync(join(dir, 'sample', 'build.mjs')));
const TOOLS = ['job_search_guide', 'search_jobs', 'filter_jobs', 'search_by_meaning', 'similar_jobs', 'get_job', 'get_company'];
const smoke = (args) => spawnSync(process.execPath, [SMOKE, '--root', root, ...args], { encoding: 'utf8', timeout: 120_000 });
const toolLines = (stdout, mode) => stdout.split('\n').filter((line) => line.startsWith(`${mode} `) && TOOLS.some((tool) => line.split(/\s+/)[1] === tool));

const NOTICE = 'All companies, job postings and figures on this server are invented: this is fictional sample data.';
const TAG = '(fictional sample)';
const words = { notice: NOTICE, tag: TAG };
const json = (body) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });

test('an answer passes when it begins with the notice, holds what was asked for, and names each public source with the tag', () => {
  const answer = json({ fictional: NOTICE, facts: [{ name: `gBizINFO ${TAG}`, items: { tenure: { note: `職場情報総合サイト（しょくばらぼ） ${TAG} の値` } } }] });
  assert.deepEqual(judge(answer, { ...words, wants: (body) => (body.facts.length ? null : 'no facts') }), []);
  const guide = { content: [{ type: 'text', text: `${NOTICE}\n# job_search_guide: companies\nFacts come from gBizINFO ${TAG} and しょくばらぼ ${TAG}.` }] };
  assert.deepEqual(judge(guide, words), [], 'an answer in plain text begins with the notice on its first line');
});

test('an answer fails without the notice, or with it anywhere but first', () => {
  assert.deepEqual(judge(json({ results: [1] }), words), ['it does not begin with the notice that the data are fictional']);
  assert.deepEqual(judge(json({ results: [1], fictional: NOTICE }), words), ['it does not begin with the notice that the data are fictional']);
  assert.deepEqual(judge({ content: [{ type: 'text', text: `# job_search_guide\n${NOTICE}` }] }, words), ['it does not begin with the notice that the data are fictional']);
});

test('an answer fails when it names a public source without the tag, shows a credit line, or links to the page of a source', () => {
  const problems = (body) => judge(json({ fictional: NOTICE, ...body }), words);
  assert.deepEqual(problems({ note: 'from gBizINFO' }), ['it names gBizINFO without "(fictional sample)"']);
  assert.deepEqual(problems({ note: '出典：職場情報総合サイト（しょくばらぼ）を加工して作成' }), ['it names 職場情報総合サイト（しょくばらぼ） without "(fictional sample)"']);
  assert.deepEqual(problems({ note: `しょくばらぼ ${TAG}, and しょくばらぼ again` }), ['it names しょくばらぼ without "(fictional sample)"']);
  assert.deepEqual(problems({ credit: '出典：「Gビズインフォ」（経済産業省）を加工して作成' }), ['it names Gビズインフォ without "(fictional sample)"']);
  assert.deepEqual(problems({ url: 'https://info.gbiz.go.jp/hojin/ichiran?hojinBango=0999000001001' }), ['it links to the pages of a public source (gbiz.go.jp)']);
  assert.deepEqual(problems({ name: `gBizINFO ${TAG}`, url: 'https://shokuba.mhlw.go.jp/' }), ['it links to the pages of a public source (mhlw.go.jp)']);
});

test('an answer fails when the tool reports an error, when it is empty, or when what was asked for is missing', () => {
  assert.deepEqual(judge({ isError: true, content: [{ type: 'text', text: `${NOTICE}\nNo posting has the id x.` }] }, words), ['the tool answered with an error: No posting has the id x.']);
  assert.deepEqual(judge({ content: [] }, words), ['the answer is empty']);
  assert.deepEqual(judge({ content: [{ type: 'text', text: NOTICE }] }, words), ['the answer is the notice and nothing else']);
  assert.deepEqual(judge(json({ fictional: NOTICE, results: [] }), { ...words, wants: (body) => (body.results.length ? null : 'no results') }), ['no results']);
});

test('on the fictional sample, built as a user builds it, the seven tools answer in both modes and the run passes: one line per tool, each ok', { timeout: 120_000 }, () => {
  assert.ok(root, 'the folder that holds mcp/ and sample/');
  const run = smoke([]);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  for (const mode of ['default', 'public']) {
    const lines = toolLines(run.stdout, mode);
    assert.deepEqual(lines.map((line) => line.split(/\s+/)[1]), TOOLS, `${mode}: one line per tool\n${run.stdout}`);
    for (const line of lines) assert.match(line, new RegExp(`^${mode}\\s+\\S+\\s+ok\\s`), line);
  }
});

// The sample built as a user builds it, and changed afterwards: tidy() takes the database and changes it
function changedSample(tidy) {
  const dir = mkdtempSync(join(tmpdir(), 'jobcontext-smoke-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'jobcontext-sample.sqlite');
  const built = spawnSync(process.execPath, [join(root, 'sample', 'build.mjs'), '--out', db], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const handle = new DatabaseSync(db);
  try { tidy(handle); } finally { handle.close(); }
  return db;
}

test('the same file without its mark fails: it is served as real data, so no answer says it is fictional, and get_company credits gBizINFO and links to its pages', { timeout: 120_000 }, () => {
  const db = changedSample((handle) => handle.exec('DROP TABLE dataset_meta'));
  const run = smoke(['--db', db]);
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  for (const mode of ['default', 'public']) {
    assert.match(run.stdout, new RegExp(`^${mode}\\s+server\\s+FAIL\\s.*does not say the data are fictional`, 'm'));
    const lines = toolLines(run.stdout, mode);
    assert.equal(lines.length, TOOLS.length, run.stdout);
    for (const line of lines) assert.match(line, /\sFAIL\s.*does not begin with the notice/, line);
    const company = lines.find((line) => line.split(/\s+/)[1] === 'get_company');
    assert.match(company, /names (gBizINFO|Gビズインフォ) without "\(fictional sample\)"/);
    assert.match(company, /links to the pages of a public source/);
  }
  assert.match(run.stdout, /^smoke: FAILED/m);
});

test('a mark the server cannot read stops it: the start fails, no tool is called, and the run fails', { timeout: 120_000 }, () => {
  const db = changedSample((handle) => handle.exec("UPDATE dataset_meta SET value = 'maybe' WHERE key = 'fictional'"));
  const run = smoke(['--db', db]);
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  for (const mode of ['default', 'public']) {
    assert.match(run.stdout, new RegExp(`^${mode}\\s+server\\s+FAIL\\s.*dataset_meta`, 'm'));
    const lines = toolLines(run.stdout, mode);
    assert.equal(lines.length, TOOLS.length, run.stdout);
    for (const line of lines) assert.match(line, /\sFAIL\s+not called: the server did not start/, line);
  }
});

test('usage: a wrong flag, a root without the server, or a --db that is not there is exit 2, and nothing is run', () => {
  const wrong = smoke(['--bogus']);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /usage: node scripts\/smoke\.mjs/);
  const empty = mkdtempSync(join(tmpdir(), 'jobcontext-smoke-test-'));
  after(() => rmSync(empty, { recursive: true, force: true }));
  const noRoot = spawnSync(process.execPath, [SMOKE, '--root', empty], { encoding: 'utf8' });
  assert.equal(noRoot.status, 2);
  assert.match(noRoot.stderr, /holds no mcp\/server\.mjs and sample\/build\.mjs/);
  const noDb = smoke(['--db', join(empty, 'missing.sqlite')]);
  assert.equal(noDb.status, 2);
  assert.match(noDb.stderr, /does not exist/);
  assert.equal(`${wrong.stdout}${noRoot.stdout}${noDb.stdout}`, '');
});

test('an answer or a description fails when it says that a text is sent to a cloud service, as the server says where Vertex AI embeds; a posting that names a cloud among its skills does not', () => {
  const said = (text) => judge({ content: [{ type: 'text', text: `${NOTICE}\n${text}` }] }, words);
  assert.deepEqual(said('- match_resume sends the profile text to Google Vertex AI to be embedded: use it only when the user chooses to.'), ['it says that a text is sent to a cloud service ("sends the profile text to Google")']);
  assert.deepEqual(said('The request is sent to Google Vertex AI to be embedded; nothing else of the conversation is.'), ['it says that a text is sent to a cloud service ("sent to Google")']);
  assert.deepEqual(said('An offline stand-in embeds the request on this machine by characters, not meaning; nothing is sent anywhere.'), []);
  assert.deepEqual(judge(json({ fictional: NOTICE, text: '- Experience with AWS or Google Cloud\n・クラウドサービス（AWS、Google Cloudなど）を使った開発' }), words), []);
});

test('the sample whose vectors are said to be of a real model is served with the words of Vertex AI: the start fails because a description says that a text is sent to a cloud service', { timeout: 120_000 }, () => {
  const db = changedSample((handle) => handle.exec("UPDATE chunk_vectors SET model = 'gemini-embedding-001'; UPDATE vector_sets SET model = 'gemini-embedding-001'"));
  const run = smoke(['--db', db]);
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  for (const mode of ['default', 'public']) assert.match(run.stdout, new RegExp(`^${mode}\\s+server\\s+FAIL\\s.*a description says that a text is sent to a cloud service`, 'm'));
  assert.match(run.stdout, /^smoke: FAILED/m);
});
