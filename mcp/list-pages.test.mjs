// Run: node --test mcp/list-pages.test.mjs
// Careers pages that list several openings (page_type jd_list) are rarely one posting (the retrieval pilot of 2026-10-20: the judge grades them 0 by rule, and they took 5 of the 200 places of S2
// in the first 10 and 2 of the 100 of S1w; 5,545 of the 130,025 rows of the serving file 2026-10-19a are such pages). But the label is noisy: of 100 rows read by their titles, 30 were plainly one
// posting and 28 unclear. So the five tools that retrieve (search_jobs, filter_jobs, search_by_meaning, match_resume, similar_jobs) do not leave them out (that is fail closed): they put them after
// every other result, label them (page_type: jd_list on the result) and count them (moved_last.list_page); the totals and the counts count them. get_job reads one and get_company counts the pages of a
// company and names them. At the tool-handler boundary, over a made-up file in which the vector of every row is chosen by hand, so that the pages are the third and the fourth closest to the request
// and the order is worked out on paper.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';
import { scriptedEmbedder, vectorise as vectoriseBy } from './vectors-fixture.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, json, t } = await createHarness();

const ALPHA = '1000000000001', BETA = '2000000000002', GAMMA = '3000000000003';
const COMPANIES = [[ALPHA, 'アルファ株式会社', 1000, null, null, null, null], [BETA, 'ベータ株式会社', 2000, null, null, null, null], [GAMMA, 'ガンマ株式会社', 3000, null, null, null, null]];
const url = (name) => `https://lists.example/${name}`;
const idOf = (company, name) => jobId(company, url(name));
const posting = (company, name, source, title, location, body, extra, posted = null) => [company, url(name), source, title, location, '正社員', posted, body, extra];
const LIST = { page_type: 'jd_list' };
// alpha has two postings and a page that lists its openings, beta has nothing but such a page, gamma has a posting whose row says nothing of its page type (a row that says nothing is a posting)
const JOBS = [
  posting(ALPHA, 'accounting', 'hrmos', '経理スタッフ', '東京都', '月次決算と年次決算を担当します。経理の仕事です。', undefined, '2026-09-01'),
  posting(ALPHA, 'sales', 'hrmos', '法人営業', '東京都', '法人のお客様への提案営業です。', undefined, '2026-09-10'),
  posting(ALPHA, 'careers', 'html', '採用情報', null, '募集職種一覧: 経理 / 法人営業 / エンジニア。経理の求人もあります。', LIST, '2026-09-30'),
  posting(BETA, 'careers-beta', 'html', '採用情報 | ベータ', null, '募集職種一覧: エンジニア / 経理。', LIST, '2026-09-20'),
  posting(GAMMA, 'untyped', 'html', '経理補助', '東京都', '伝票の入力など、経理の手伝いをする仕事です。', undefined, '2026-08-01'),
];
const VECTORS = { accounting: [10, 1, 0], sales: [1, 8, 0], careers: [9, 3, 1], 'careers-beta': [8, 0, 3], untyped: [6, 0, 1] };
const ACCOUNTING = '経理 月次決算 東京'; // the request: the axis of accounting
const REQUESTS = { [ACCOUNTING]: [1, 0, 0] };
const vectorise = (path, vectors) => vectoriseBy(path, vectors, url);
async function made(name, { jobs = JOBS, vectors = VECTORS, ...options } = {}) {
  const { path } = await makeFixtureDb(join(tmp.dir, name), { companies: COMPANIES, jobs, withVectors: false, ...options });
  const db = new DatabaseSync(path);
  try { db.prepare('UPDATE jobs SET page_type = NULL WHERE final_url = ?').run(url('untyped')); } finally { db.close(); } // the fixture gives a row with no page type the type jd
  vectorise(path, vectors);
  return path;
}
const names = (found) => found.results.map((r) => r.url.replace('https://lists.example/', ''));
const PAGES = ['careers', 'careers-beta'];
// the cosines with the request, worked out by hand: accounting 10/sqrt(101) = .995, untyped 6/sqrt(37) = .986, the page of alpha 9/sqrt(91) = .943, the page of beta 8/sqrt(73) = .936, sales 1/sqrt(65) = .124

// ---- the five tools that retrieve ---------------------------------------------------------------------------------------------------------------------------------------------
t('search_by_meaning: a careers page is ranked after every posting, however close its text is, is labelled page_type jd_list, and the answer counts the pages it moved (moved_last.list_page); the totals count it', async () => {
  const service = await open({ db: await made('meaning') }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(found), ['accounting', 'untyped', 'sales', ...PAGES], 'the two pages are closer to the request than sales, and come after it');
  assert.deepEqual(found.results.map((r) => r.rank), [{ meaning: 1 }, { meaning: 2 }, { meaning: 5 }, { meaning: 3 }, { meaning: 4 }], 'the rank says the place by meaning, as it does for a posting that is moved for another reason');
  assert.equal(found.total, 5, 'total counts what is in the list: the pages are there');
  assert.deepEqual(found.considered, { meaning: 5 });
  assert.deepEqual(found.moved_last, { list_page: 2 });
  assert.ok(!('list_pages' in found), 'nothing is left out, so nothing is counted as left out');
  assert.deepEqual(found.results.map((r) => r.page_type), [undefined, undefined, undefined, 'jd_list', 'jd_list'], 'the pages say what they are, the postings say nothing');
  const first = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 3 }));
  assert.deepEqual([names(first), first.more, first.next_offset], [['accounting', 'untyped', 'sales'], true, 3], 'the first page is of postings only');
  const second = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 3, offset: 3 }));
  assert.deepEqual([names(second), second.more], [PAGES, false], 'and the pages are on the next one');
});

t('search_by_meaning: a company that has only a page gets it, labelled and not moved (there is nothing to put it behind); a company with postings and a page has the page last; keywords do not change that', async () => {
  const service = await open({ db: await made('meaning-scope') }, { embedder: scriptedEmbedder(REQUESTS) });
  const beta = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, company: 'ベータ' }));
  assert.deepEqual([names(beta), beta.total, beta.results[0].page_type, 'moved_last' in beta], [['careers-beta'], 1, 'jd_list', false], 'every result is a page: the order is the one by meaning, and nothing is moved');
  const alpha = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, company: 'アルファ' }));
  assert.deepEqual(names(alpha), ['accounting', 'sales', 'careers']);
  assert.deepEqual(alpha.moved_last, { list_page: 1 });
  const required = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, keywords: '経理', keywords_mode: 'require', limit: 25 }));
  assert.deepEqual(names(required), ['accounting', 'untyped', ...PAGES], 'the four rows that have the word, the pages last');
  assert.deepEqual(required.moved_last, { list_page: 2 });
  const boosted = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, keywords: '経理', limit: 25 }));
  assert.deepEqual(names(boosted).slice(0, 3), ['accounting', 'untyped', 'sales'], 'by both rankings, the postings first');
  assert.deepEqual(names(boosted).slice(3).sort(), PAGES);
  assert.deepEqual(boosted.moved_last, { list_page: 2 });
});

t('search_jobs: a careers page that has the words comes after the postings that have them, is in the total, is labelled and counted; words that only pages have find the pages', async () => {
  const service = await open({ db: await made('keyword') });
  const found = json(await call(service, 'search_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual(names(found).slice(0, 2).sort(), ['accounting', 'untyped']);
  assert.deepEqual(names(found).slice(2).sort(), PAGES);
  assert.equal(found.total, 4);
  assert.deepEqual(found.moved_last, { list_page: 2 });
  assert.ok(!('list_pages' in found));
  assert.deepEqual(found.results.map((r) => r.page_type), [undefined, undefined, 'jd_list', 'jd_list']);
  const only = json(await call(service, 'search_jobs', { query: '募集職種一覧' }));
  assert.deepEqual([names(only).sort(), only.total, 'moved_last' in only], [PAGES, 2, false], 'words that only the pages have find them, and there is no posting to put them behind');
  const none = json(await call(service, 'search_jobs', { query: '存在しない言葉です' }));
  assert.ok(!('moved_last' in none), 'nothing is moved, nothing is said');
  const beta = json(await call(service, 'search_jobs', { query: '経理', company: 'ベータ' }));
  assert.deepEqual([names(beta), beta.total], [['careers-beta'], 1]);
  const first = json(await call(service, 'search_jobs', { query: '経理', limit: 2 }));
  assert.deepEqual([names(first).sort(), first.more], [['accounting', 'untyped'], true], 'the first page of two is of postings');
});

t('filter_jobs: the total and the list count the pages, which come last (also after a sort the model chose), with and without a keyword; moved_last.list_page says how many they are, also for a count with no list', async () => {
  const service = await open({ db: await made('filter') });
  const all = json(await call(service, 'filter_jobs', { limit: 25 }));
  assert.equal(all.total, service.stats.jobs, 'the file serves five rows: all five are counted');
  assert.deepEqual(names(all).slice(0, 3).sort(), ['accounting', 'sales', 'untyped']);
  assert.deepEqual(names(all).slice(3).sort(), PAGES);
  assert.deepEqual(all.moved_last, { list_page: 2 });
  const count = json(await call(service, 'filter_jobs', { limit: 0 }));
  assert.deepEqual([count.total, count.results, 'moved_last' in count], [5, [], false], 'a count with no list lists nothing, so it moves nothing and says nothing of it (pre-deploy review: it said 4,058 on the real file)');
  assert.deepEqual(json(await call(service, 'filter_jobs', { limit: 1 })).moved_last, { list_page: 2 }, 'a list of one result: the pages are behind it, on later pages the client can ask for');
  const beta = json(await call(service, 'filter_jobs', { company: 'ベータ' }));
  assert.deepEqual([beta.total, names(beta), 'moved_last' in beta], [1, ['careers-beta'], false]);
  const keyword = json(await call(service, 'filter_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual([keyword.total, keyword.moved_last], [4, { list_page: 2 }]);
  assert.ok(!('moved_last' in json(await call(service, 'filter_jobs', { company: 'ガンマ' }))), 'a company with no page: nothing is moved');
  const newest = json(await call(service, 'filter_jobs', { sort: 'newest', limit: 25 }));
  assert.deepEqual(names(newest), ['sales', 'accounting', 'untyped', 'careers', 'careers-beta'], 'the postings by date, newest first, then the pages by date: the newest page (09-30) is behind the oldest posting (08-01)');
  assert.deepEqual(newest.moved_last, { list_page: 2 });
  const keyed = json(await call(service, 'filter_jobs', { query: '経理', sort: 'newest', limit: 25 }));
  assert.deepEqual(names(keyed), ['accounting', 'untyped', 'careers', 'careers-beta']);
  assert.deepEqual(keyed.moved_last, { list_page: 2 });
});

t('match_resume and similar_jobs: a careers page comes after the postings in both, labelled and counted; a page can be the seed of similar_jobs and is never among its own results', async () => {
  const service = await open({ db: await made('profile') }, { embedder: scriptedEmbedder(REQUESTS) });
  const matched = json(await call(service, 'match_resume', { resume: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(matched), ['accounting', 'untyped', 'sales', ...PAGES]);
  assert.deepEqual(matched.moved_last, { list_page: 2 });
  assert.deepEqual(matched.results.map((r) => r.page_type), [undefined, undefined, undefined, 'jd_list', 'jd_list']);
  // the cosines with accounting: untyped .981, the page of alpha .970, the page of beta .932, sales .222
  const like = json(await call(service, 'similar_jobs', { ids: [idOf(ALPHA, 'accounting')], scope: 'any', limit: 25 }));
  assert.deepEqual(names(like), ['untyped', 'sales', ...PAGES], 'the pages are close to the seed, and come after sales');
  assert.deepEqual(like.moved_last, { list_page: 2 });
  const own = json(await call(service, 'similar_jobs', { ids: [idOf(ALPHA, 'sales')], scope: 'same_company', limit: 25 }));
  assert.deepEqual(names(own), ['accounting', 'careers'], 'a company that has a page: the page is behind its posting');
  assert.deepEqual(own.moved_last, { list_page: 1 });
  // the cosines with the page of alpha: accounting .970, untyped .948, the page of beta .920, sales .429
  const seeded = json(await call(service, 'similar_jobs', { ids: [idOf(ALPHA, 'careers')], scope: 'any', limit: 25 }));
  assert.deepEqual(seeded.seeds.map((s) => s.id), [idOf(ALPHA, 'careers')]);
  assert.deepEqual(names(seeded), ['accounting', 'untyped', 'sales', 'careers-beta'], 'the seed is not a result; the other page is the last');
  assert.deepEqual(seeded.moved_last, { list_page: 1 });
});

t('match_resume and similar_jobs count what they move only among the results they show: a page that is a candidate but is not in the results is nothing a client can reach (there is no later page)', async () => {
  const closedText = [[ALPHA, url('sales'), 'ただいま応募を受け付けておりません']];
  const service = await open({ db: await made('shown', { closedText }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const moved = async (limit) => { const found = json(await call(service, 'match_resume', { resume: ACCOUNTING, limit })); return [names(found).length, found.moved_last]; };
  // by meaning the order is accounting, untyped, sales (the closed one), the page of alpha, the page of beta
  assert.deepEqual(await moved(2), [2, undefined], 'two postings shown: three candidates are behind them, none is moved in the results, and none is counted');
  assert.deepEqual(await moved(3), [3, { closed_in_text: 1 }], 'the closed one is shown: counted; the pages are not');
  assert.deepEqual(await moved(4), [4, { closed_in_text: 1, list_page: 1 }], 'one page is shown: one');
  assert.deepEqual(await moved(5), [5, { closed_in_text: 1, list_page: 2 }]);
  const like = async (limit) => { const found = json(await call(service, 'similar_jobs', { ids: [idOf(ALPHA, 'accounting')], scope: 'any', limit })); return [names(found).length, found.moved_last, found.more]; };
  // untyped, sales (closed), the page of alpha, the page of beta
  assert.deepEqual(await like(1), [1, undefined, true]);
  assert.deepEqual(await like(2), [2, { closed_in_text: 1 }, true]);
  assert.deepEqual(await like(3), [3, { closed_in_text: 1, list_page: 1 }, true]);
  assert.deepEqual(await like(4), [4, { closed_in_text: 1, list_page: 2 }, undefined]);
  // search_by_meaning pages its list: the whole list is reachable by next_offset, so the count is of the whole list
  const meaning = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 2 }));
  assert.deepEqual([names(meaning), meaning.moved_last, meaning.more], [['accounting', 'untyped'], { closed_in_text: 1, list_page: 2 }, true]);
});

t('a posting whose page says that applications are closed comes after the other postings and before the pages: three groups, each in its order, both counted', async () => {
  const closedText = [[ALPHA, url('sales'), 'ただいま応募を受け付けておりません']];
  const service = await open({ db: await made('both', { closedText }) }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, limit: 25 }));
  assert.deepEqual(names(found), ['accounting', 'untyped', 'sales', ...PAGES], 'sales is the closed one, and is behind the postings that are not');
  assert.deepEqual(found.moved_last, { closed_in_text: 1, list_page: 2 });
  assert.equal(found.results[2].closed_in_text, 'ただいま応募を受け付けておりません');
  const alpha = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, company: 'アルファ' }));
  assert.deepEqual(names(alpha), ['accounting', 'sales', 'careers']);
  assert.deepEqual(alpha.moved_last, { closed_in_text: 1, list_page: 1 });
  const none = json(await call(service, 'search_by_meaning', { request: ACCOUNTING, company: 'ベータ' }));
  assert.ok(!('moved_last' in none), 'only a page in the scope: nothing to put it behind');
});

// ---- what stays reachable --------------------------------------------------------------------------------------------------------------------------------------------------------
t('get_job reads a careers page by its id and says that it is one; get_company counts the pages of a company, names them and does not count them as postings', async () => {
  const service = await open({ db: await made('reach') });
  const page = json(await call(service, 'get_job', { id: idOf(ALPHA, 'careers') }));
  assert.equal(page.page_type, 'jd_list', 'the answer says that it is a list of openings and not a posting');
  assert.match(page.text, /募集職種一覧/);
  assert.ok(!('page_type' in json(await call(service, 'get_job', { id: idOf(ALPHA, 'sales') }))), 'a posting says nothing of its type');
  const alpha = json(await call(service, 'get_company', { company: 'アルファ' }));
  assert.equal(alpha.postings.served, 2);
  assert.equal(alpha.postings.list_pages, 1);
  assert.deepEqual(alpha.postings.list_page_ids, [idOf(ALPHA, 'careers')], 'the id of the page, which get_job reads');
  const beta = json(await call(service, 'get_company', { company: 'ベータ' }));
  assert.deepEqual(beta.postings, { served: 0, list_pages: 1, list_page_ids: [idOf(BETA, 'careers-beta')] });
  const gamma = json(await call(service, 'get_company', { company: 'ガンマ' }));
  assert.equal(gamma.postings.served, 1);
  assert.ok(!('list_pages' in gamma.postings) && !('list_page_ids' in gamma.postings));
});

// ---- the counts of what a condition leaves out count the pages as they count any row ------------------------------------------------------------------------------------------
const FIELDS = Object.fromEntries(JOBS.map((job) => [job[1], ['regular']]));
// every row is looked at by the extraction (the pages of the real file are: 5,537 of 5,545); only the posting about accounting states a pay
const LOOKED_AT = Object.fromEntries(JOBS.map((job) => [job[1], job[1] === url('accounting') ? { salary_period: 'month', salary_min_jpy: 400000, salary_max_jpy: 500000 } : {}]));

t('filter_jobs: not_stated counts the rows that state no pay, the pages among them (a page that states nothing is a row that states nothing), and the facets count them; a page that matches is behind the postings', async () => {
  const service = await open({ db: await made('not-stated', { fields: FIELDS, layer4: LOOKED_AT }) });
  const found = json(await call(service, 'filter_jobs', { salary: { at_least: 300000, period: 'month' }, limit: 25 }));
  assert.deepEqual(names(found), ['accounting']);
  assert.equal(found.not_stated.salary.total, 4, 'sales and the row with no page type, and the two pages');
  assert.ok(!('moved_last' in found), 'no page matches a condition on pay: none is moved');
  const lenient = json(await call(service, 'filter_jobs', { salary: { at_least: 300000, period: 'month' }, include_unstated: true, limit: 25 }));
  assert.deepEqual(names(lenient).slice(0, 3).sort(), ['accounting', 'sales', 'untyped']);
  assert.deepEqual(names(lenient).slice(3).sort(), PAGES);
  assert.deepEqual(lenient.moved_last, { list_page: 2 }, 'with include_unstated the pages match the conditions: they come last');
  const spread = json(await call(service, 'filter_jobs', { limit: 0, facets: ['employment'] }));
  assert.equal(spread.facets_of, 'all 5 matches');
  assert.deepEqual(spread.facets.employment, { regular: 5 });
});

t('the guide says what page_type jd_list and moved_last.list_page are: a careers page that lists several openings, ranked after every posting, read with get_job, named by get_company', async () => {
  const service = await open({ db: await made('guide') });
  const results = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.match(results, /^- moved_last: \{closed_in_text: n, list_page: m\}: in a ranked list, n postings whose page says that applications are closed \(closed_in_text, topic notices\) and m careers pages \(page_type jd_list\) were put after all the other results, the pages last; they are in the total and, in search_jobs, filter_jobs and search_by_meaning, on a later page of the list\. match_resume and similar_jobs have no later page: they count only those among the results shown\. A count with no list \(filter_jobs, limit 0\) says nothing of it\.$/m);
  assert.match(results, /^- page_type: jd_list: a careers page that lists several openings, not one posting; some are one posting all the same\. It is ranked after every posting: read it with get_job before saying what it offers\. get_company counts a company's pages and names them \(list_page_ids\)\.$/m);
  assert.ok(!/list_pages: how many careers pages/.test(results), 'nothing is left out any more, so the guide does not say that a count of pages left out comes with the answer');
});

t('the description of search_jobs says it in one clause: what a page is, that it comes last and where it is counted', async () => {
  const service = await open({ db: await made('description') });
  assert.match(service.tools.search_jobs.description, /page_type jd_list: several openings, not one posting; ranked last \(moved_last\.list_page\)\./);
});
