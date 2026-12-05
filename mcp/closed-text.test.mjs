// Run: node --test mcp/closed-text.test.mjs
// A page whose own text says that applications are closed (retrieval pilot 2026-10-20: two 経理 postings of one company, "ただいま応募を受け付けておりません", that no field flagged and that the
// clients had to read to drop; a closed posting shown as open misleads the user). The serving file has a row for such a posting (job_closed_text: valid-through.mjs closedNoticeOf, made by
// build-serving.mjs). The server labels the posting with the line the page prints (closed_in_text; get_job adds a note like the one of the date), never hides it, and in the ranked lists
// puts it after every posting that has no such notice, each group in its order, and counts what it moved (moved_last). At the tool-handler boundary, over a made-up file in which the vector of
// every posting is chosen by hand, so that the closed ones are the second and the third closest to the request and the order is worked out on paper.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';
import { scriptedEmbedder, vectorise as vectoriseBy } from './vectors-fixture.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, json, t } = await createHarness();

const ALPHA = '0999000005202', BETA = '0999000005203'; // made-up corporate numbers: 0999 and a counter below 10,000, as every made-up number of the tree
const COMPANIES = [[ALPHA, 'ソメリカ株式会社', 1000, null, null, null, null], [BETA, 'トワネリス株式会社', 2000, null, null, null, null]];
const url = (name) => `https://closed.example/${name}`;
const idOf = (company, name) => jobId(company, url(name));
const posting = (company, name, source, title, location, body, extra) => [company, url(name), source, title, location, '正社員', null, body, extra];
const JOBS = [
  posting(ALPHA, 'accounting', 'hrmos', '経理スタッフ', '東京都', '月次決算と年次決算を担当します。'),
  posting(ALPHA, 'closed', 'jobcan', '経理担当', '東京都', '月次決算を担当します。\nただいま応募を受け付けておりません'),
  posting(BETA, 'bookkeeping', 'workday', '会計スタッフ', '愛知県', '会計業務全般と、取引先への請求書の発行を担います。'),
  posting(BETA, 'sales', 'jposting', '法人営業', '東京都', '提案営業です。経理の知識があると良いです。'),
  posting(BETA, 'closed-too', 'hrmos', '経理補助', '東京都', '経理補助です。\n・募集終了'),
];
const NOTICE = 'ただいま応募を受け付けておりません';
const CLOSED_TEXT = [[ALPHA, url('closed'), NOTICE], [BETA, url('closed-too'), '募集終了']];
// the request is the axis of accounting: the cosines, worked out by hand, are accounting 10/sqrt(101) = .995, closed 8/sqrt(68) = .970, closed-too .5/sqrt(.29) = .928, bookkeeping 5/sqrt(34) = .857, sales .124
const VECTORS = { accounting: [10, 1, 0], closed: [8, 2, 0], bookkeeping: [5, 3, 0], sales: [1, 8, 0], 'closed-too': [0.5, 0.2, 0] };
const ACCOUNTING = '経理 月次決算 東京';
const REQUESTS = { [ACCOUNTING]: [1, 0, 0] };
const vectorise = (path, vectors) => vectoriseBy(path, vectors, url);
async function made(name, options = {}) {
  const { path } = await makeFixtureDb(join(tmp.dir, name), { companies: COMPANIES, jobs: JOBS, withVectors: false, closedText: CLOSED_TEXT, ...options });
  vectorise(path, VECTORS);
  return path;
}
const names = (found) => found.results.map((r) => r.url.replace('https://closed.example/', ''));
const embedder = () => scriptedEmbedder(REQUESTS);

// ---- the label -------------------------------------------------------------------------------------------------------------------------------------------------------------------------
t('a posting whose text says that applications are closed carries the line the page prints (closed_in_text) in every list and in get_job, with a note like the one of the date; the others carry nothing', async () => {
  const service = await open({ db: await made('label') }, { embedder: embedder() });
  const found = json(await call(service, 'search_jobs', { query: '経理', limit: 25 }));
  const closed = found.results.find((r) => r.url.endsWith('/closed'));
  assert.equal(closed.closed_in_text, NOTICE);
  assert.equal(found.results.find((r) => r.url.endsWith('/closed-too')).closed_in_text, '募集終了');
  assert.ok(!('closed_in_text' in found.results.find((r) => r.url.endsWith('/accounting'))), 'a posting whose page says nothing of the kind: no key');
  const job = json(await call(service, 'get_job', { id: idOf(ALPHA, 'closed') }));
  assert.equal(job.closed_in_text, NOTICE);
  assert.match(job.closed_in_text_note, /^the page's own text says applications are closed \(closed_in_text\); it may be closed; confirm on the official site$/);
  assert.match(job.text, /ただいま応募を受け付けておりません/, 'and the text is there to read');
  const plain = json(await call(service, 'get_job', { id: idOf(ALPHA, 'accounting') }));
  assert.ok(!('closed_in_text' in plain) && !('closed_in_text_note' in plain));
  const listed = json(await call(service, 'filter_jobs', { limit: 25 }));
  assert.equal(listed.results.filter((r) => 'closed_in_text' in r).length, 2, 'filter_jobs shows it as well');
});

t('the label is a caution and never a reason to hide: the total counts the posting, a call that names its company lists it, and a list that holds nothing else lists it too', async () => {
  const service = await open({ db: await made('shown') }, { embedder: embedder() });
  assert.equal(json(await call(service, 'search_jobs', { query: '経理', limit: 25 })).total, 4);
  const own = json(await call(service, 'search_jobs', { query: '経理', company: 'ソメリカ', limit: 25 }));
  assert.deepEqual(names(own), ['accounting', 'closed']);
  const only = json(await call(service, 'filter_jobs', { query: '経理補助', limit: 25 }));
  assert.deepEqual(names(only), ['closed-too']);
  assert.ok(!('moved_last' in only), 'nothing to move behind: the list holds nothing else');
  assert.equal(json(await call(service, 'filter_jobs', { limit: 0 })).total, 5);
});

// ---- the ranked lists ------------------------------------------------------------------------------------------------------------------------------------------------------------
t('search_by_meaning: a posting that says it is closed comes after every other posting, each group in its order, and the answer counts what it moved; rank still says the place by meaning', async () => {
  const service = await open({ db: await made('meaning') }, { embedder: embedder() });
  const found = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(found), ['accounting', 'bookkeeping', 'sales', 'closed', 'closed-too'], 'by meaning: accounting, closed, closed-too, bookkeeping, sales');
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1 }, { meaning: 4 }, { meaning: 5 }, { meaning: 2 }, { meaning: 3 }]);
  assert.deepEqual(found.moved_last, { closed_in_text: 2 });
  assert.equal(found.total, 5, 'nothing is left out');
  const pages = [];
  for (let offset = 0, more = true; more; ) {
    const page = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 2, offset }));
    pages.push(names(page));
    more = page.more;
    offset = page.next_offset;
  }
  assert.deepEqual(pages, [['accounting', 'bookkeeping'], ['sales', 'closed'], ['closed-too']], 'the pages follow one order');
  const narrowed = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, company: 'ソメリカ' }));
  assert.deepEqual([names(narrowed), narrowed.moved_last], [['accounting', 'closed'], { closed_in_text: 1 }]);
  const required = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, keywords: '経理', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(names(required).slice(0, 2), ['accounting', 'sales'], 'the keywords that are required leave the order of the rest as it is');
  assert.deepEqual(names(required).slice(2).sort(), ['closed', 'closed-too'], 'and the postings that say they are closed come last');
  assert.deepEqual(required.moved_last, { closed_in_text: 2 });
});

t('match_resume and similar_jobs: the same, each group in its order, and the count', async () => {
  const service = await open({ db: await made('profile') }, { embedder: embedder() });
  const matched = json(await call(service, 'match_resume', { resume: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(matched), ['accounting', 'bookkeeping', 'sales', 'closed', 'closed-too']);
  assert.deepEqual(matched.moved_last, { closed_in_text: 2 });
  const like = json(await call(service, 'similar_jobs', { ids: [idOf(ALPHA, 'accounting')], scope: 'any', limit: 25 }));
  // by meaning: closed .990, closed-too .961, bookkeeping .904, sales .222
  assert.deepEqual(names(like), ['bookkeeping', 'sales', 'closed', 'closed-too']);
  assert.deepEqual(like.moved_last, { closed_in_text: 2 });
  const same = json(await call(service, 'similar_jobs', { ids: [idOf(BETA, 'sales')], scope: 'same_company', limit: 25 }));
  assert.deepEqual([names(same), same.moved_last], [['bookkeeping', 'closed-too'], { closed_in_text: 1 }]);
});

t('search_jobs and filter_jobs with a keyword: the ranked list puts them last, with the count; a list that is not ranked (no keyword, or a sort the model chose) is left as it is and still labelled', async () => {
  const service = await open({ db: await made('keyword') }, { embedder: embedder() });
  const found = json(await call(service, 'search_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual(names(found).slice(2).sort(), ['closed', 'closed-too'], 'the last two');
  assert.deepEqual(names(found).slice(0, 2).sort(), ['accounting', 'sales']);
  assert.deepEqual(found.moved_last, { closed_in_text: 2 });
  const first = json(await call(service, 'search_jobs', { query: '経理', limit: 2 }));
  assert.deepEqual(names(first).sort(), ['accounting', 'sales'], 'the first page has none of them');
  const second = json(await call(service, 'search_jobs', { query: '経理', limit: 2, offset: first.next_offset }));
  assert.deepEqual(names(second).sort(), ['closed', 'closed-too'], 'the second page has them');
  const ranked = json(await call(service, 'filter_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual(names(ranked).slice(2).sort(), ['closed', 'closed-too']);
  assert.deepEqual(ranked.moved_last, { closed_in_text: 2 });
  const neutral = json(await call(service, 'filter_jobs', { limit: 25 }));
  assert.ok(!('moved_last' in neutral), 'no ranking, nothing to move');
  assert.equal(neutral.results.length, 5);
  const sorted = json(await call(service, 'filter_jobs', { query: '経理', sort: 'newest', limit: 25 }));
  assert.ok(!('moved_last' in sorted), 'a sort the model chose is its order');
});

// ---- a file that has no such table ----------------------------------------------------------------------------------------------------------------------------------------------
t('a file without the table is served all the same: no label, no change of order, no count, and the start says why', async () => {
  const lines = [];
  const service = await open({ db: await made('plain', { closedText: undefined }) }, { embedder: embedder(), log: (line) => lines.push(line) });
  const found = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(found), ['accounting', 'closed', 'closed-too', 'bookkeeping', 'sales'], 'by meaning, as before');
  assert.ok(!('moved_last' in found) && found.results.every((r) => !('closed_in_text' in r)));
  assert.ok(!('closed_in_text' in json(await call(service, 'get_job', { id: idOf(ALPHA, 'closed') }))));
  assert.ok(!/closed_in_text/.test(service.tools.search_jobs.description), 'and no description speaks of a field that the file cannot give');
  assert.match(lines.join('\n'), /closed_text: not available \(the file has no table job_closed_text\)/);
});

t('the start says how many postings carry a notice, and the descriptions name the field where the file has the table', async () => {
  const lines = [];
  const service = await open({ db: await made('described') }, { embedder: embedder(), log: (line) => lines.push(line) });
  assert.match(lines.join('\n'), /closed_text: from job_closed_text; 2 of the 5 postings served say in their text that applications are closed \(closed_in_text\); they are labelled and ranked after the others, not left out/);
  assert.match(service.tools.search_jobs.description, /closed_in_text \(/);
  assert.match(service.tools.search_jobs.description, /moved_last/);
});

t('a notice of a posting that is not served (public mode, a restricted one) is not counted, and one of a posting the file no longer has is no row', async () => {
  const jobs = [...JOBS, posting(BETA, 'restricted', 'engage', '経理（限定）', '東京都', '限定の経理です。\n・募集終了', { ai_restricted: 1 })];
  const lines = [];
  const path = await made('restricted', { jobs, closedText: [...CLOSED_TEXT, [BETA, url('restricted'), '募集終了'], [BETA, 'https://closed.example/gone', '募集終了']] });
  await open({ db: path, aiRestricted: 'exclude' }, { embedder: embedder(), log: (line) => lines.push(line) });
  assert.match(lines.join('\n'), /closed_text: from job_closed_text; 2 of the 5 postings served say/);
});

t('the guide says what closed_in_text and moved_last are, in the topics notices and results: the page says so, the posting is flagged and not hidden, a ranked list puts it last and counts it, and the official site decides', async () => {
  const service = await open({ db: await made('guide') }, { embedder: embedder() });
  const guide = async (topic) => (await service.tools.job_search_guide.handler({ topic })).content[0].text;
  const notices = await guide('notices');
  assert.match(notices, /closed_in_text: <line>:/);
  assert.match(notices, /text of the page itself prints a notice that applications are closed/);
  assert.match(notices, /flagged and not hidden: get_job adds closed_in_text_note/);
  assert.match(notices, /after every posting that has no such notice, and moved_last counts them/);
  assert.match(notices, /A posting without the flag may be closed as well/);
  assert.match(await guide('results'), /moved_last: \{closed_in_text: n, list_page: m\}/);
  assert.match((await guide('overview')), /valid_through_passed and closed_in_text flags/);
});
