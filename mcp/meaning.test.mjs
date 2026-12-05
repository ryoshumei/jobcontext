// Run: node --test mcp/meaning.test.mjs
// search_by_meaning at the tool-handler boundary: one short request about the job to find, embedded as a query and compared with the vectors the file holds. Over a small made-up file in
// which the vector of every posting is chosen by hand (vectors-fixture.mjs), and an embedder that answers each request with the vector chosen for it, so that the expected order is worked
// out on paper and not by the code under test. Each call goes through the tool's input schema first, as the MCP SDK does before it runs a handler.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';
import { scriptedEmbedder, vectorise as vectoriseBy } from './vectors-fixture.mjs';

const { jobId } = await import('./ids.mjs');
const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

// ---- the made-up file -----------------------------------------------------------------------------------------------------------------------------------------------------
const ALPHA = '0999000005202', BETA = '0999000005203', GAMMA = '0999000005204', DELTA = '0999000005205'; // made-up corporate numbers: 0999 and a counter below 10,000, as every made-up number of the tree
const COMPANIES = [[ALPHA, 'ソメリカ株式会社', 1000, null, null, null, null], [BETA, 'トワネリス株式会社', 2000, null, null, null, null], [GAMMA, 'ハグロミナ株式会社', 3000, null, null, null, null], [DELTA, 'ヌエカミラ株式会社', 4000, null, null, null, null]];
const url = (name) => `https://meaning.example/${name}`;
const idOf = (company, name) => jobId(company, url(name));
const posting = (company, name, source, title, location, body, extra) => [company, url(name), source, title, location, '正社員', null, body, extra];
// three axes: accounting (x), sales (y), engineering (z)
const BASE = [
  posting(ALPHA, 'accounting', 'hrmos', '経理スタッフ', '東京都', '月次決算と年次決算を担当します。'),
  posting(BETA, 'accounting-osaka', 'hrmos', '経理担当', '大阪府', '経理全般をお任せします。'),
  posting(BETA, 'accounting-tokyo', 'hrmos', '経理担当', '東京都', '東京本社で経理全般をお任せします。'), // the same position as the one above, at another place
  posting(GAMMA, 'bookkeeping', 'workday', '会計スタッフ', '愛知県', '会計業務全般と、取引先への請求書の発行を担います。'),
  posting(DELTA, 'sales', 'jposting', '法人営業', '東京都', '法人のお客様への提案営業です。'),
  posting(BETA, 'engineer', 'workday', 'エンジニア', '東京都', '社内システムの改修と保守をお任せします。'),
];
const VECTORS = { accounting: [10, 1, 0], 'accounting-osaka': [8, 3, 0], 'accounting-tokyo': [8, 3.5, 0], bookkeeping: [5, 3, 0], sales: [1, 8, 0], engineer: [0, 0, 1] };
const ACCOUNTING = '経理 月次決算 東京'; // the request: the axis of accounting
const REQUESTS = { [ACCOUNTING]: [1, 0, 0], '法人営業 新規開拓': [0, 1, 0], 'バックエンドエンジニア Python': [0, 0, 1] };

const vectorise = (path, vectors) => vectoriseBy(path, vectors, url);
async function made(name, { jobs = BASE, vectors = VECTORS, ...options } = {}) {
  const { path } = await makeFixtureDb(join(tmp.dir, name), { companies: COMPANIES, jobs, withVectors: false, ...options });
  vectorise(path, vectors);
  return path;
}
const meaning = (service, args) => call(service, 'search_by_meaning', args);
const names = (found) => found.results.map((r) => r.url.replace('https://meaning.example/', ''));

t('search_by_meaning: the postings closest to the request by meaning come back best first, in the order of the cosines, each with a score, a rank and the passage that matched', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await made('ranking') }, { embedder });
  const found = json(await meaning(service, { request: ACCOUNTING, limit: 25 }));
  // 10/sqrt(101), 8/sqrt(73), 8/sqrt(76.25) (folded under the one before), 5/sqrt(34), 1/sqrt(65), 0: the cosines worked out by hand
  assert.deepEqual(names(found), ['accounting', 'accounting-osaka', 'bookkeeping', 'sales', 'engineer']);
  assert.deepEqual(found.results.map((r) => r.score), [0.995, 0.936, 0.857, 0.124, 0]);
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1 }, { meaning: 2 }, { meaning: 4 }, { meaning: 5 }, { meaning: 6 }], 'the place in the ranking of the closest postings: the folded one was third');
  const top = found.results[0];
  assert.equal(top.id, idOf(ALPHA, 'accounting'));
  assert.equal(top.company, 'ソメリカ株式会社');
  assert.equal(top.passage, '月次決算と年次決算を担当します。');
  assert.equal(top.passage_offset, 0);
  assert.deepEqual(Object.keys(top).sort(), ['company', 'employment_type', 'fetched', 'id', 'location', 'passage', 'passage_offset', 'rank', 'score', 'title', 'url']);
  assert.deepEqual(found.results[1].same_title, [{ id: idOf(BETA, 'accounting-tokyo'), location: '東京都' }], 'one position at two places is one result that lists the other place');
  assert.deepEqual(found.folded, { same_title: 1 });
  assert.deepEqual(found.considered, { meaning: 6 }, 'how many postings the ranking covered');
  assert.equal(json(await call(service, 'get_job', { id: top.id })).title, top.title, 'the id opens with get_job');
  assert.ok(!('not_matchable' in found) && !('partial' in found) && !('applied' in found));
});

t('search_by_meaning: the request is embedded as a query, as it was written and nothing besides, and a request asked again (in another width, with another condition) is not embedded again', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await made('embedding') }, { embedder });
  const first = json(await meaning(service, { request: `  ${ACCOUNTING}\n` }));
  assert.deepEqual(embedder.calls, [{ task: 'RETRIEVAL_QUERY', texts: [ACCOUNTING] }], 'the request, trimmed, as a query');
  const again = json(await meaning(service, { request: ACCOUNTING, limit: 10 }));
  const narrowed = json(await meaning(service, { request: ACCOUNTING, company: 'トワネリス' }));
  assert.equal(embedder.calls.length, 1, 'with another condition too: the vector is remembered');
  assert.deepEqual(again, first);
  assert.deepEqual(names(narrowed), ['accounting-osaka', 'accounting-tokyo', 'engineer'], 'a call that names one company folds no titles');

  await meaning(service, { request: 'バックエンドエンジニア Python' });
  assert.equal(embedder.calls.length, 2, 'another request is another call');
  const respelled = json(await meaning(service, { request: 'バックエンドエンジニア Ｐｙｔｈｏｎ' }));
  assert.equal(embedder.calls.length, 2, 'the same words in another width are the same request');
  assert.equal(respelled.results[0].title, 'エンジニア');
});

// the same postings with the table job_fields (employment types) and extracted fields (pay), and one more: a part-time-only posting that is the closest of all to the request
const FIELDED = [...BASE, posting(DELTA, 'parttime', 'hrmos', 'パート経理', '東京都', 'パートタイムの経理補助です。')];
const FIELDED_VECTORS = { ...VECTORS, parttime: [10, 0.5, 0] };
const TYPES = { [url('bookkeeping')]: ['contract'], [url('parttime')]: ['part_time'] };
const FIELDS = Object.fromEntries(FIELDED.map((job) => [job[1], TYPES[job[1]] ?? ['regular']]));
const PAY = {
  [url('accounting-osaka')]: { salary_period: 'month', salary_min_jpy: 350000, salary_max_jpy: 450000 },
  [url('bookkeeping')]: { salary_period: 'month', salary_min_jpy: 400000, salary_max_jpy: 500000 },
  [url('sales')]: { salary_period: 'year', salary_min_jpy: 5000000, salary_max_jpy: 7000000 },
};

t('search_by_meaning: company, sources, employment and the filter object narrow the postings before they are ranked, like they do for match_resume, and the part-time-only postings are not served unless the operator says so', async () => {
  const path = await made('fielded', { jobs: FIELDED, vectors: FIELDED_VECTORS, fields: FIELDS, layer4: PAY });
  const service = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  const ask = async (args, svc = service) => json(await meaning(svc, { request: ACCOUNTING, limit: 25, ...args }));
  assert.deepEqual(names(await ask({})), ['accounting', 'accounting-osaka', 'bookkeeping', 'sales', 'engineer'], 'the closest of all, the part-time-only posting, is not served');
  assert.deepEqual(names(await ask({ employment: ['contract'] })), ['bookkeeping']);
  assert.deepEqual(names(await ask({ employment: ['regular'] })), ['accounting', 'accounting-osaka', 'sales', 'engineer']);
  assert.deepEqual(names(await ask({ filter: { employment: ['contract'] } })), ['bookkeeping'], 'employment inside filter is read as the argument, as for the other tools');
  const paid = await ask({ filter: { salary: { at_least: 400000, period: 'month' } } });
  assert.deepEqual(names(paid), ['bookkeeping'], 'the bottom of the range must reach it: 350,000 does not; pay in another period is not compared; no pay is no pay');
  assert.deepEqual(paid.applied, { salary: [{ at_least: 400000, period: 'month', basis: 'min' }] }, 'and the answer says how the condition was read');
  assert.deepEqual(names(await ask({ company: 'ハグロミナ' })), ['bookkeeping']);
  assert.deepEqual(names(await ask({ sources: ['Workday'] })), ['bookkeeping', 'engineer']);
  const unknownSource = await meaning(service, { request: ACCOUNTING, sources: ['no-such-source'] });
  assert.equal(errorKindOf(unknownSource), 'unknown_source');
  assert.match(text(unknownSource), /hrmos, jposting, workday/);
  assert.equal(errorKindOf(await meaning(service, { request: ACCOUNTING, company: 'ズウルミナ' })), 'no_company');
  const stray = await meaning(service, { request: ACCOUNTING, filter: { request: 'x', limit: 3 } });
  assert.match(text(stray), /request and limit are arguments of search_by_meaning itself, not conditions of the filter: pass them next to filter, not inside it/);

  const showing = await open({ db: path, partTimeOnly: 'show' }, { embedder: scriptedEmbedder(REQUESTS) });
  assert.deepEqual(names(await ask({}, showing)), ['parttime', 'accounting', 'accounting-osaka', 'bookkeeping', 'sales', 'engineer'], 'shown, it leads');
});

t('search_by_meaning: postings of sites that bar AI crawlers follow the operator\'s setting: served by default, in no list in public mode (a posting with no verdict counts as restricted), and the model cannot change it', async () => {
  const restricted = posting(BETA, 'restricted', 'engage', '経理（限定）', '東京都', '限定公開の経理の求人です。', { ai_restricted: 1 });
  const noVerdict = posting(GAMMA, 'no-verdict', 'html', '経理事務', '東京都', '判定のない経理の求人です。', { ai_restricted: null });
  const path = await made('restricted', { jobs: [...BASE, restricted, noVerdict], vectors: { ...VECTORS, restricted: [10, 2, 0], 'no-verdict': [10, 3, 0] } });
  const beta = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  assert.deepEqual(names(json(await meaning(beta, { request: ACCOUNTING, limit: 25 }))), ['accounting', 'restricted', 'no-verdict', 'accounting-osaka', 'bookkeeping', 'sales', 'engineer']);
  const pub = await open({ db: path, aiRestricted: 'exclude' }, { embedder: scriptedEmbedder(REQUESTS) });
  assert.deepEqual(names(json(await meaning(pub, { request: ACCOUNTING, limit: 25 }))), ['accounting', 'accounting-osaka', 'bookkeeping', 'sales', 'engineer']);
  for (const extra of [{ aiRestricted: true }, { filter: { aiRestricted: true } }, { where: '1 = 1' }, { k: 500 }]) {
    const stopped = await meaning(pub, { request: ACCOUNTING, ...extra });
    assert.equal(stopped.isError, true, JSON.stringify(extra));
  }
});

t('search_by_meaning: what is not a request is refused before anything is embedded or counted, with words that teach the right way: contact details, the look of a resume, more than a sentence', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await made('guarded') }, { embedder });
  const refusals = [
    ['taro.yamada@example.com 経理の仕事', /contact details \(an email address, a phone number or a link\)/],
    ['090-1234-5678 まで連絡ください 営業', /contact details/],
    ['https://example.com/jobs/1 のような求人', /contact details/],
    ['氏名：山田太郎 生年月日：1990年4月1日 職歴：2013年4月〜2020年3月 株式会社ソルテミ商事 営業部', /reads like a resume.*takes no resume.*read it yourself.*one request for each direction/],
    ['2018年4月 入社 2021年3月 退社 営業', /reads like a resume \(dated periods of a career\)/],
    ['あ'.repeat(201), /201 characters; at most 200 are accepted: a request is one short sentence about the job to find, not a profile/],
    ['経理\n東京\nリモート可\n年収600万以上', /4 lines; at most 3 are accepted/],
    ['   ', /empty/],
  ];
  for (const [request, pattern] of refusals) {
    const refused = await meaning(service, { request }); // the harness checks the schema first, as the SDK does
    assert.equal(refused.isError, true, request);
    assert.match(text(refused), pattern, request);
    const direct = await service.tools.search_by_meaning.handler({ request }); // the handler checks its own arguments as well
    assert.equal(direct.isError, true, request);
    assert.equal(errorKindOf(direct), 'invalid_argument', request);
    assert.match(text(direct), /^Invalid arguments for search_by_meaning: request: /);
    assert.match(text(direct), pattern, request);
    assert.doesNotMatch(text(direct), /taro|yamada|1234|山田|example\.com\/jobs/, 'what was sent is not repeated');
  }
  assert.deepEqual(embedder.calls, [], 'nothing was embedded');
  const short = await open({ db: await made('guarded-short'), maxRequestChars: 40 }, { embedder });
  assert.match(text(await meaning(short, { request: 'あ'.repeat(41) })), /41 characters; at most 40 are accepted/);
  assert.equal(short.tools.search_by_meaning.inputSchema.safeParse({ request: 'あ'.repeat(40) }).success, true);
  assert.equal(JSON.stringify(service.tools.search_by_meaning.inputSchema.safeParse({ request: 'x', limit: 0 }).error?.issues.map((i) => i.path)), '[["limit"]]');
});

t('search_by_meaning: a request that is only a request passes the guard, whatever it mentions: years, a salary floor, a start in April, the class of graduation, a resume that is not needed', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await made('requests') }, { embedder });
  for (const request of ['27卒 総合職 技術系 2027年4月入社', '履歴書不要 即日面接 営業職', '経験5年 Java 年収700万円〜 リモート', 'Node.js TypeScript バックエンド 東京', '年収 400~600万 経理 東京']) {
    const found = await meaning(service, { request });
    assert.notEqual(found.isError, true, `${request}: ${text(found).slice(0, 100)}`);
  }
  assert.equal(embedder.calls.length, 5);
});

t('search_by_meaning: a failure of the embedding service is one fixed message that names this tool and none of the far end\'s words, and the other tools work', async () => {
  const logs = [];
  const failing = { model: 'fake-hash', dim: 64, embed: async () => { throw Object.assign(new Error('Vertex said: SECRET-DETAIL for projects/some-project'), { status: 401 }); } };
  const service = await open({ db: await made('failing') }, { embedder: failing, log: (line) => logs.push(line) });
  const refused = await meaning(service, { request: ACCOUNTING });
  assert.equal(refused.isError, true);
  assert.equal(errorKindOf(refused), 'embedding_failed');
  assert.match(text(refused), /^The embedding service refused the server's Google Cloud credentials, so search_by_meaning cannot work until the operator signs in again/);
  assert.doesNotMatch(text(refused), /match_resume|SECRET-DETAIL|some-project/);
  assert.match(logs.join('\n'), /embedding failed \(auth\)/);
  assert.doesNotMatch(logs.join('\n'), /経理|月次決算|some-project/, 'what was asked is not in the log, nor is the project');
  assert.ok(json(await call(service, 'search_jobs', { query: '経理' })).results.length > 0);
  const slow = { model: 'fake-hash', dim: 64, embed: async () => { throw Object.assign(new Error('slow down'), { status: 429 }); } };
  const limited = await meaning(await open({ db: await made('limited') }, { embedder: slow }), { request: ACCOUNTING });
  assert.match(text(limited), /^The embedding service is limiting how often this server may call it\. Wait a minute, then try search_by_meaning again\.$/);
});

t('search_by_meaning: a file with no vectors of the embedder\'s model, and a server with no embedding model, say so in the name of the tool, and nothing is embedded', async () => {
  const bare = await makeFixtureDb(join(tmp.dir, 'bare'), { companies: COMPANIES, jobs: BASE, withVectors: false });
  const spy = scriptedEmbedder(REQUESTS);
  const noVectors = await meaning(await open({ db: bare.path }, { embedder: spy }), { request: ACCOUNTING });
  assert.equal(errorKindOf(noVectors), 'unavailable');
  assert.match(text(noVectors), /^search_by_meaning is not available: this database has no vectors of fake-hash \(64 dimensions, recipe c\d+-title-doc-v\d+\); it has no vectors at all\./);
  assert.deepEqual(spy.calls, []);
  const service = await open({ db: bare.path }, { embedder: null });
  const noModel = await meaning(service, { request: ACCOUNTING });
  assert.equal(errorKindOf(noModel), 'unavailable');
  assert.match(text(noModel), /^search_by_meaning is not set up on this server: it has no embedding model\./);
  assert.ok(json(await call(service, 'search_jobs', { query: '経理' })).results.length > 0);
});

t('search_by_meaning: the served postings that have no complete vectors are counted in the answer for the scope of the call, in the name of the tool; a posting whose text changed after it was embedded is left out', async () => {
  const jobs = [...BASE, posting(GAMMA, 'bare', 'hrmos', '経理補助', '東京都', '経理の補助業務です。')]; // served, and no vectors
  const path = await made('not-matchable', { jobs });
  const service = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  const hint = 'postings in this scope that have no vectors yet, so search_by_meaning cannot rank them; search_jobs and filter_jobs find them (give the company, or words from the posting)';
  const found = json(await meaning(service, { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(found.not_matchable, { total: 1, hint });
  assert.deepEqual(json(await meaning(service, { request: ACCOUNTING, company: 'ハグロミナ' })).not_matchable, { total: 1, hint });
  assert.ok(!('not_matchable' in json(await meaning(service, { request: ACCOUNTING, company: 'トワネリス' }))), 'the scope is the scope of the call');
  assert.ok(!('not_matchable' in json(await meaning(service, { request: ACCOUNTING, sources: ['workday'] }))));
  const { DatabaseSync } = await import('./testdb.mjs');
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET text = replace(text, ?, ?) WHERE final_url = ?').run('会計業務全般', '会計業務一般', url('bookkeeping'));
  rw.close();
  assert.deepEqual(names(json(await meaning(await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) }), { request: ACCOUNTING, limit: 25 }))), ['accounting', 'accounting-osaka', 'sales', 'engineer']);
});

t('search_by_meaning: limit caps the list; considered says how many postings the ranking covered; the operator limit caps limit', async () => {
  const service = await open({ db: await made('limit'), maxResults: 4 }, { embedder: scriptedEmbedder(REQUESTS) });
  const two = json(await meaning(service, { request: ACCOUNTING, limit: 2 }));
  assert.deepEqual(names(two), ['accounting', 'accounting-osaka']);
  assert.deepEqual(two.considered, { meaning: 6 }, 'the ranking covered all six postings of the file; the list shows two');
  assert.equal(json(await meaning(service, { request: ACCOUNTING })).results.length, 4, 'the default never exceeds the operator limit');
  const over = await meaning(service, { request: ACCOUNTING, limit: 5 });
  assert.equal(over.isError, true);
  assert.match(text(over), /limit/);
});

t('search_by_meaning: a posting the operator took out of service (job_exclusions) is in no list and named nowhere, as a copy of another or as one without vectors, although the vector index holds its vectors: a legal line', async () => {
  const bare = posting(GAMMA, 'bare', 'hrmos', '経理補助', '東京都', '経理の補助業務です。');
  const path = await made('excluded', { jobs: [...BASE, bare], exclusions: [[ALPHA, url('accounting')], [BETA, url('accounting-tokyo')], [GAMMA, url('bare')]] });
  const service = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await meaning(service, { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(found), ['accounting-osaka', 'bookkeeping', 'sales', 'engineer'], 'the best match is gone');
  const wire = JSON.stringify(found);
  for (const gone of ['accounting', 'accounting-tokyo', 'bare']) assert.ok(!wire.includes(`${url(gone)}"`), `${gone}: no URL`);
  assert.ok(!wire.includes(idOf(ALPHA, 'accounting')) && !wire.includes(idOf(BETA, 'accounting-tokyo')) && !wire.includes(idOf(GAMMA, 'bare')), 'no id');
  assert.ok(!('folded' in found) && !('not_matchable' in found) && !found.results.some((r) => 'same_title' in r));
  // the three are nowhere, in the counts as well: as if they had never been (review of slices 4 to 6: a count that includes them says that they are there)
  assert.deepEqual(found.considered, { meaning: 4 }, 'the ranking covers what is served');
  assert.equal(found.total, 4);
  assert.deepEqual(found.results.map((r) => r.rank.meaning), [1, 2, 3, 4], 'and the places in it are those among what is served');
  assert.ok(!JSON.stringify(found).includes('unmatched'), 'a posting taken out of service is not counted as one that changed');
});

t('search_by_meaning: when the closest 200 postings are used up before the list is full (an operator cap of one result for a company, which hides the other 194 postings of one position at 210 places), the answer says partial: true, and a window that is not full says nothing (review of slices 1 to 3)', async () => {
  const stores = Array.from({ length: 210 }, (_, n) => posting(BETA, `store${n}`, 'hrmos', '正看護師', `店舗${n}`, `店舗${n} の訪問看護に携わる正看護師の求人です。`));
  const far = posting(GAMMA, 'far', 'hrmos', '会計スタッフ', '愛知県', '会計業務です。');
  const vectors = { far: [0, 1, 0], ...Object.fromEntries(stores.map((_, n) => [`store${n}`, [1, 0.001 * (n + 1), 0]])) };
  const service = await open({ db: await made('window', { jobs: [...stores, far], vectors }), matchPerCompany: 1 }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await meaning(service, { request: ACCOUNTING, limit: 10 }));
  assert.deepEqual(names(found), ['store0']);
  assert.deepEqual(found.folded, { same_title: 5, company_cap: 194 }, 'five named under the result, the rest of the 200 over the cap of the company');
  assert.deepEqual(found.considered, { meaning: 200 });
  assert.equal(found.partial, true);
  assert.match(service.tools.search_by_meaning.description, /partial: true: the closest 200 postings were used up before the list was full, so there may be more; narrow the conditions/);
  const narrowed = json(await meaning(service, { request: ACCOUNTING, company: 'ハグロミナ' }));
  assert.deepEqual(names(narrowed), ['far']);
  assert.ok(!('partial' in narrowed));
  assert.equal(json(await call(service, 'match_resume', { resume: ACCOUNTING, limit: 10 })).partial, true, 'match_resume ranks the same window and says the same');
  assert.match(service.tools.match_resume.description, /not_matchable and partial are as in search_by_meaning/, 'said once, in search_by_meaning, and pointed to');
  assert.doesNotMatch(service.tools.match_resume.description, /the closest 200 postings were used up/);
});

// ---- slice 5: keywords next to the meaning of the request -------------------------------------------------------------------------------------------------------------------------
// Four postings on the axes of the request (accounting, x): two have the keyword Python (one in the title, one in the text), two do not.
//   meaning:   acc-py 0.995, acc 0.936, sales 0.124, eng-py 0          keywords (a title hit leads): eng-py, acc-py
//   boost:     acc-py 1/61 + 1/62 = 0.03252, eng-py 1/64 + 1/61 = 0.03202, acc 1/62, sales 1/63
//   require:   acc-py and eng-py only; 1/61 + 1/62 for both: the tie goes to the higher cosine
const HYBRID = [
  posting(BETA, 'acc-py', 'hrmos', '経理スタッフ', '東京都', 'Python で経理の自動化も行います。月次決算を担当します。'),
  posting(ALPHA, 'acc', 'hrmos', '経理担当', '大阪府', '月次決算を担当します。'),
  posting(DELTA, 'sales', 'jposting', '法人営業', '東京都', '法人のお客様への提案営業です。'),
  posting(GAMMA, 'eng-py', 'workday', 'Python エンジニア', '東京都', '社内システムの改修と保守をお任せします。'),
];
const HYBRID_VECTORS = { 'acc-py': [10, 1, 0], acc: [8, 3, 0], sales: [1, 8, 0], 'eng-py': [0, 0, 1] };
const hybrid = async (name, options = {}) => made(name, { jobs: HYBRID, vectors: HYBRID_VECTORS, ...options });

t('search_by_meaning with keywords (boost, the default): the postings of the meaning and those of the keywords are one list in the order of the reciprocal rank fusion, each with its place in both, and the keywords a posting has', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await hybrid('boost') }, { embedder });
  const found = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 }));
  assert.deepEqual(names(found), ['acc-py', 'eng-py', 'acc', 'sales'], 'the keyword lifts the engineer posting, which the meaning alone puts last, above the accounting one');
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1, keywords: 2 }, { meaning: 4, keywords: 1 }, { meaning: 2 }, { meaning: 3 }]);
  assert.deepEqual(found.results.map((r) => r.score), [0.995, 0, 0.936, 0.124], 'the cosine stays what it is: the fusion orders, it does not score');
  assert.deepEqual(found.results.map((r) => r.keywords_found ?? null), [['Python'], ['Python'], null, null], 'the keywords a posting has; none, no key');
  assert.ok(found.results.every((r) => typeof r.passage === 'string' && r.passage_offset === 0 && !('snippet' in r)), 'a posting the vectors found shows the passage that matched');
  assert.deepEqual(found.considered, { meaning: 4, keywords: 2 });
  assert.deepEqual(embedder.calls, [{ task: 'RETRIEVAL_QUERY', texts: [ACCOUNTING] }], 'the keywords are not embedded: nothing of them leaves the server');
  // without keywords it is the meaning alone, as before
  assert.deepEqual(names(json(await meaning(service, { request: ACCOUNTING, limit: 25 }))), ['acc-py', 'acc', 'sales', 'eng-py']);
  // a keyword that no posting has: the meaning alone, and the answer says that none matched
  const none = json(await meaning(service, { request: ACCOUNTING, keywords: 'Kotlin', limit: 25 }));
  assert.deepEqual(names(none), ['acc-py', 'acc', 'sales', 'eng-py']);
  assert.deepEqual(none.considered, { meaning: 4, keywords: 0 });
  assert.ok(none.results.every((r) => !('keywords_found' in r)));
  // all the terms must occur for a posting to be on the keyword list, as in search_jobs
  const both = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python 経理', limit: 25 }));
  assert.deepEqual(both.considered, { meaning: 4, keywords: 1 }, 'only acc-py has both');
  assert.deepEqual(both.results[0].keywords_found, ['Python', '経理']);
});

t('search_by_meaning with keywords_mode: require: only the postings that have every keyword, ranked by the fusion of the meaning inside that set and the keywords', async () => {
  const service = await open({ db: await hybrid('require') }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(names(found), ['acc-py', 'eng-py'], 'the accounting and the sales postings have no Python');
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1, keywords: 2 }, { meaning: 2, keywords: 1 }], 'the meaning ranks inside the set: the same sum, and the higher cosine leads');
  assert.deepEqual(found.considered, { meaning: 2, keywords: 2 });
  assert.ok(found.results.every((r) => !('keywords_found' in r)), 'every posting has them: the mode says it');
  assert.ok(!('partial' in found));
  // nothing has them: nothing is returned, and nothing is embedded to find out
  const embedder = scriptedEmbedder(REQUESTS);
  const empty = json(await meaning(await open({ db: await hybrid('require-none') }, { embedder }), { request: ACCOUNTING, keywords: 'Kotlin', keywords_mode: 'require' }));
  assert.deepEqual(empty.results, []);
  assert.deepEqual(empty.considered, { meaning: 0, keywords: 0 });
  // boost is the default and the same as saying it
  const boost = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', keywords_mode: 'boost', limit: 25 }));
  assert.deepEqual(boost, json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 })));
});

t('search_by_meaning with keywords_mode: require orders the postings as boost does, by the meaning inside the set and the keywords together, and not by the meaning alone: the description says so (review of slices 4 to 6)', async () => {
  // three postings that all have the keyword. The meaning puts a first, b second, c third; the keywords (a title hit leads, then the posting that says it more often) put c first, b second, a third.
  //   fusion: a 1/61 + 1/63, c 1/63 + 1/61 (the same: the higher cosine leads, a), b 1/62 + 1/62 (a hair less)  ->  a, c, b; the meaning alone would be a, b, c
  const jobs = [
    posting(ALPHA, 'a', 'hrmos', '経理スタッフ', '東京都', 'Python で経理の自動化も行います。'),
    posting(BETA, 'b', 'hrmos', '経理担当', '東京都', 'Python の経験者歓迎。Python と SQL で集計します。Python が得意な方。'),
    posting(GAMMA, 'c', 'hrmos', 'Python エンジニア', '東京都', 'システム開発です。'),
  ];
  const vectors = { a: [10, 1, 0], b: [8, 3, 0], c: [2, 8, 0] };
  const service = await open({ db: await made('require-fusion', { jobs, vectors }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1, keywords: 3 }, { meaning: 3, keywords: 1 }, { meaning: 2, keywords: 2 }], 'the places in both rankings');
  assert.deepEqual(names(found), ['a', 'c', 'b'], 'the order of the fusion: not the order of the meaning (a, b, c)');
  assert.deepEqual(names(json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 }))), ['a', 'c', 'b'], 'and the same as boost, which has no other postings to add here');
  const description = service.tools.search_by_meaning.description;
  assert.doesNotMatch(description, /ranks them by meaning/);
  assert.match(description, /keywords_mode: boost or require/, 'the modes are told in the parameter');
  assert.match(service.tools.search_by_meaning.inputSchema.shape.keywords_mode.description, /require: only postings that have every keyword; the meaning ranks within that set and the order is as in boost, by both rankings/);
  assert.doesNotMatch(service.tools.search_by_meaning.inputSchema.shape.keywords_mode.description, /ranked by meaning inside/);
});

t('search_by_meaning with keywords: a keyword that is not valid is refused before the request is embedded (nothing is paid for it), and keywords_mode needs keywords', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await hybrid('bad-keywords') }, { embedder });
  const single = await meaning(service, { request: ACCOUNTING, keywords: 'C' });
  assert.equal(errorKindOf(single), 'invalid_query');
  assert.match(text(single), /single character/);
  assert.equal(errorKindOf(await meaning(service, { request: ACCOUNTING, keywords: 'aa bb cc dd ee ff gg hh ii' })), 'invalid_query');
  assert.equal(errorKindOf(await meaning(service, { request: ACCOUNTING, keywords: '   ' })), 'invalid_query');
  const alone = await service.tools.search_by_meaning.handler({ request: ACCOUNTING, keywords_mode: 'require' });
  assert.equal(errorKindOf(alone), 'invalid_argument');
  assert.match(text(alone), /keywords_mode applies to keywords: give keywords, or leave keywords_mode out/);
  const wrong = await meaning(service, { request: ACCOUNTING, keywords: 'Python', keywords_mode: 'maybe' });
  assert.equal(wrong.isError, true);
  assert.match(text(wrong), /keywords_mode/);
  assert.deepEqual(embedder.calls, [], 'none of these reached the embedding service');
});

t('search_by_meaning with keywords: a posting that has no vectors but has the keywords is listed by the keywords (a snippet, no score, a rank among the keywords only); not_matchable counts the scope of the call, which with require is the postings that have the keywords', async () => {
  const jobs = [...HYBRID, posting(GAMMA, 'bare-py', 'hrmos', 'バックエンド', '東京都', 'Python でバックエンドを開発します。'), posting(GAMMA, 'bare-other', 'hrmos', '総務', '東京都', '総務全般の業務です。')];
  const service = await open({ db: await made('keyword-bare', { jobs, vectors: HYBRID_VECTORS }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const hint = 'postings in this scope that have no vectors yet, so search_by_meaning cannot rank them; search_jobs and filter_jobs find them (give the company, or words from the posting)';
  const boost = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 }));
  const listed = Object.fromEntries(boost.results.map((r) => [r.url.replace('https://meaning.example/', ''), r]));
  assert.deepEqual(Object.keys(listed).sort(), ['acc', 'acc-py', 'bare-py', 'eng-py', 'sales'], 'the keywords find it, the meaning cannot');
  assert.deepEqual(Object.keys(listed['bare-py']).sort(), ['company', 'employment_type', 'fetched', 'id', 'location', 'rank', 'snippet', 'title', 'url', 'keywords_found'].sort(), 'no score and no passage');
  assert.equal(listed['bare-py'].rank.meaning, undefined);
  assert.match(listed['bare-py'].snippet, /Python でバックエンドを開発します/);
  assert.deepEqual(boost.considered, { meaning: 4, keywords: 3 });
  assert.deepEqual(boost.not_matchable, { total: 2, hint }, 'the scope of the call: two postings have no vectors, whatever the keywords');
  const required = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(names(required).sort(), ['acc-py', 'eng-py'], 'required, the meaning ranks what it can rank: the posting without vectors is not on the list');
  assert.deepEqual(required.not_matchable, { total: 1, hint }, 'but it is said that one posting of the set could not be ranked: bare-py, not bare-other');
});

// 205 postings near the request and one that is far from it and says Python in its title: the meaning list holds the closest 200 and leaves that one out, the keyword list holds it first
const CROWD = Array.from({ length: 205 }, (_, n) => posting(ALPHA, `crowd${n}`, 'hrmos', `雑務${n}`, '東京都', `その他の業務${n}です。ABC手当あり。`));
const CROWD_JOBS = [...CROWD, posting(GAMMA, 'kw-only', 'workday', 'Python エンジニア', '東京都', '社内システムの改修と保守をお任せします。')];
const CROWD_VECTORS = { 'kw-only': [0, 0, 1], ...Object.fromEntries(CROWD.map((_, n) => [`crowd${n}`, [1, 0.001 * (n + 1), 0]])) };

t('search_by_meaning with keywords (boost): a posting that only the keywords find, because the closest 200 by meaning leave it out, is in the list at the place the fusion gives it, with a snippet around the keyword and no score', async () => {
  const service = await open({ db: await made('crowd', { jobs: CROWD_JOBS, vectors: CROWD_VECTORS }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 }));
  assert.deepEqual(names(found).slice(0, 4), ['crowd0', 'kw-only', 'crowd1', 'crowd2'], 'first in the keywords, in no place in the meaning: 1/61, the same as the first of the meaning, which has a cosine and wins the tie');
  const only = found.results[1];
  assert.deepEqual(only.rank, { keywords: 1 });
  assert.ok(!('score' in only) && !('passage' in only) && !('passage_offset' in only));
  assert.match(only.snippet, /^Python|社内システムの改修と保守をお任せします/);
  assert.deepEqual(only.keywords_found, ['Python']);
  assert.deepEqual(found.considered, { meaning: 200, keywords: 1 });
  assert.equal(found.results.length, 25);
  assert.ok(!('partial' in found), 'the list is full');
  // without the keywords the posting is nowhere near the 200 closest
  const plain = json(await meaning(service, { request: ACCOUNTING, limit: 25 }));
  assert.ok(!names(plain).includes('kw-only') && plain.considered.meaning === 200);
  assert.equal(plain.partial, undefined);
});

t('search_by_meaning with keywords: the keyword list has the closest 200 for boost and every posting a search may read for require, and says when it stopped before the end: keywords_total_is_lower_bound, and partial when the list is not full', async () => {
  const service = await open({ db: await made('crowd-bound', { jobs: CROWD_JOBS, vectors: CROWD_VECTORS }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const boost = json(await meaning(service, { request: ACCOUNTING, keywords: 'ABC手当', limit: 25 }));
  assert.deepEqual(boost.considered, { meaning: 200, keywords: 200, keywords_total_is_lower_bound: true }, '205 postings have the keyword; the 200 best of them are used');
  assert.equal(boost.results.length, 25);
  const all = json(await meaning(service, { request: ACCOUNTING, keywords: 'ABC手当', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(all.considered, { meaning: 200, keywords: 205 }, 'required, every one of the 205 is in the set the meaning ranks in: the closest 200 of them');
  assert.ok(!('keywords_total_is_lower_bound' in all.considered));

  // a search may read at most maxExamined candidates: with 3 the keyword list is cut, and the answer says so
  const small = await open({ db: await made('crowd-small', { jobs: CROWD_JOBS, vectors: CROWD_VECTORS }) }, { embedder: scriptedEmbedder(REQUESTS), tuning: { maxExamined: 3 } });
  const cut = json(await meaning(small, { request: ACCOUNTING, keywords: 'ABC手当', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(cut.considered, { meaning: 3, keywords: 3, keywords_total_is_lower_bound: true });
  assert.equal(cut.results.length, 3);
  assert.equal(cut.partial, true, 'the list is short and the set was cut: there may be more');
});

t('search_by_meaning with keywords: the conditions, public mode and the postings taken out of service apply to the postings the keywords find as they do to those the meaning finds', async () => {
  const restricted = posting(BETA, 'restricted-py', 'engage', 'Python 経理', '東京都', 'Python を使った経理の仕事です。', { ai_restricted: 1 });
  const excluded = posting(BETA, 'excluded-py', 'hrmos', 'Python 経理補助', '東京都', 'Python を使った経理補助の仕事です。');
  const other = posting(DELTA, 'delta-py', 'jposting', 'Python 営業', '東京都', 'Python を使った営業の仕事です。');
  const path = await made('keyword-conditions', { jobs: [...HYBRID, restricted, excluded, other], vectors: HYBRID_VECTORS, exclusions: [[BETA, url('excluded-py')]] }); // the three have no vectors: the keywords are all that finds them
  const ask = async (args, svc) => json(await meaning(svc, { request: ACCOUNTING, keywords: 'Python', limit: 25, ...args }));
  const beta = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  assert.deepEqual(names(await ask({}, beta)).sort(), ['acc', 'acc-py', 'delta-py', 'eng-py', 'restricted-py', 'sales'], 'the restricted posting is served by default; the excluded one never');
  assert.ok(!JSON.stringify(await ask({}, beta)).includes(`${url('excluded-py')}"`));
  assert.deepEqual(names(await ask({ company: 'トワネリス' }, beta)).sort(), ['acc-py', 'restricted-py']);
  assert.deepEqual(names(await ask({ sources: ['jposting'] }, beta)).sort(), ['delta-py', 'sales']);
  const pub = await open({ db: path, aiRestricted: 'exclude' }, { embedder: scriptedEmbedder(REQUESTS) });
  assert.deepEqual(names(await ask({}, pub)).sort(), ['acc', 'acc-py', 'delta-py', 'eng-py', 'sales'], 'public mode: not in the keyword list either');
  const required = await ask({ keywords_mode: 'require' }, pub);
  assert.deepEqual(names(required).sort(), ['acc-py', 'eng-py']);
  assert.deepEqual(required.considered, { meaning: 2, keywords: 3 }, 'delta-py has the keyword and no vectors: it is in the set, and the meaning cannot rank it');
});

t.index('search_by_meaning with keywords: the search index can be older than the text: a posting it lists for the keywords whose text no longer has them is left out, as in search_jobs, and one that still has them is not', async () => {
  const jobs = [...HYBRID, posting(GAMMA, 'edited-py', 'hrmos', 'バックエンド', '東京都', 'Python でバックエンドを開発します。'), posting(GAMMA, 'kept-py', 'hrmos', 'インフラ', '東京都', 'Python でインフラを自動化します。')];
  const path = await made('stale-index', { jobs, vectors: HYBRID_VECTORS });
  const service = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) }); // the search index is made now
  const ask = async () => json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25 }));
  assert.ok(names(await ask()).includes('edited-py'));
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET text = ? WHERE final_url = ?').run('もうその言葉はありません。', url('edited-py')); // the index does not know
  rw.close();
  const after = await ask();
  assert.ok(!names(after).includes('edited-py'), 'the text as it is now has the last word');
  assert.ok(names(after).includes('kept-py'));
});

t('search_by_meaning pages inside the closest 200 postings it ranked (its window): total is the size of the window, offset and next_offset go through it, the pages add up to it, and only the last page says partial; asking again for the next page does not reach the embedder', async () => {
  const embedder = scriptedEmbedder(REQUESTS);
  const service = await open({ db: await made('window-pages', { jobs: CROWD_JOBS, vectors: CROWD_VECTORS }) }, { embedder });
  const ask = (args) => meaning(service, { request: ACCOUNTING, ...args }).then(json);
  const pages = [];
  for (let offset = 0; ;) {
    const found = await ask(offset === 0 ? { limit: 25 } : { limit: 25, offset });
    pages.push(found);
    if (found.next_offset === undefined) break;
    offset = found.next_offset;
  }
  assert.equal(pages.length, 8, '200 postings, 25 to a page');
  pages.forEach((found, n) => {
    assert.equal(found.total, 200, 'the window: the closest 200, however many postings there are');
    assert.equal(found.offset, n * 25);
    assert.equal(found.results.length, 25);
    if (n < 7) assert.deepEqual([found.more, found.next_offset, 'partial' in found], [true, (n + 1) * 25, false], `page ${n + 1} goes on`);
    else assert.deepEqual([found.more, 'next_offset' in found, found.partial], [false, false, true], 'the last page: the window was all there was room for, so there may be more beyond it');
  });
  assert.deepEqual(pages.flatMap((found) => names(found)), Array.from({ length: 200 }, (_, n) => `crowd${n}`), 'the order of the cosines, page after page; the five postings beyond the window are nowhere');
  assert.equal(embedder.calls.length, 1, 'eight calls, one request: the vector of a request is remembered');
  const past = await meaning(service, { request: ACCOUNTING, offset: 200 });
  assert.equal(errorKindOf(past), 'invalid_offset');
  assert.match(text(past), /offset 200 is past the end of the 200 postings this request ranked/);
  assert.match(text(past), /filter_jobs/, 'and where the rest is found');
  // with keywords the window holds what the meaning found and what only the keywords found, and the pages add up to that
  const hybrid = [];
  for (let offset = 0; ;) {
    const found = json(await meaning(service, { request: ACCOUNTING, keywords: 'Python', limit: 25, ...(offset ? { offset } : {}) }));
    hybrid.push(found);
    if (found.next_offset === undefined) break;
    offset = found.next_offset;
  }
  assert.equal(hybrid.length, 9, '200 by meaning and the one the keywords add: 201 postings');
  assert.ok(hybrid.every((found) => found.total === 201));
  assert.deepEqual(hybrid.flatMap((found) => names(found)).slice(0, 4), ['crowd0', 'kw-only', 'crowd1', 'crowd2']);
  assert.equal(new Set(hybrid.flatMap((found) => names(found))).size, 201, 'no posting twice');
  assert.equal(hybrid.at(-1).results.length, 1);
  assert.equal(hybrid.at(-1).partial, true);
  assert.match(service.tools.search_by_meaning.inputSchema.shape.offset.description, /next_offset/);
  assert.match(service.tools.search_by_meaning.description, /filter_jobs/);
});

t('search_by_meaning: a posting of the window whose text changed since its vectors were made (the score is for other text) is left out of its page and counted in folded.unmatched, so that the pages still add up to the total (review of slices 4 to 6)', async () => {
  const path = await made('window-stale', { jobs: CROWD_JOBS, vectors: CROWD_VECTORS });
  const service = await open({ db: path }, { embedder: scriptedEmbedder(REQUESTS) });
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET text = ? WHERE final_url = ?').run('その業務は変わりました。', url('crowd3'));
  rw.close();
  const pages = [];
  for (let offset = 0; ;) {
    const found = json(await meaning(service, { request: ACCOUNTING, limit: 25, ...(offset ? { offset } : {}) }));
    pages.push(found);
    if (found.next_offset === undefined) break;
    offset = found.next_offset;
  }
  assert.ok(pages.every((found) => found.total === 200));
  assert.equal(pages[0].folded.unmatched, 1, 'the first page read the changed posting and says that it left it out');
  assert.ok(pages.slice(1).every((found) => !found.folded?.unmatched));
  const shown = pages.reduce((sum, found) => sum + found.results.length + Object.values(found.folded ?? {}).reduce((a, b) => a + b, 0), 0);
  assert.equal(shown, 200, 'results, copies and the one left out are the 200 of the window');
  assert.ok(!pages.flatMap((found) => names(found)).includes('crowd3'));
  assert.equal(pages.flatMap((found) => names(found)).length, 199);
  // the same with keywords: a posting listed for its keywords whose text no longer has them
  const kw = json(await meaning(service, { request: ACCOUNTING, keywords: 'ABC手当', keywords_mode: 'require', limit: 25 }));
  assert.ok(!names(kw).includes('crowd3'), 'the text as it is now has the last word');
});
