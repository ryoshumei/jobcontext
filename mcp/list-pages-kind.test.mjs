// Run: node --test mcp/list-pages-kind.test.mjs
// A page that the crawler typed jd_list is one posting about as often as it is a list (retrieval pilot 2026-10-21: of 100 rows read at random 48 were one posting). The server reads the title, the
// address and the first lines of each such page (fields/page-kind.mjs) and treats the ones that are one posting by a mark of a detail page as postings: they are not ranked last, not labelled
// page_type jd_list, not counted as pages (moved_last, get_company), and they are counted as postings. The rest are as typed: lists, searches and careers pages that no mark tells are ranked last
// and labelled, as before. At the tool-handler boundary, over a made-up file in which the vector of every row is chosen by hand.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';
import { scriptedEmbedder, vectorise as vectoriseBy } from './vectors-fixture.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, json, t } = await createHarness();

const ALPHA = '0999000004009', BETA = '0999000004010';
const COMPANIES = [[ALPHA, 'アルファ株式会社', 1000, null, null, null, null], [BETA, 'ベータ株式会社', 2000, null, null, null, null]];
const href = (path) => `https://kinds.example/${path}`;
const row = (company, path, title, body, type = 'jd_list') => [company, href(path), 'html', title, '東京都', '正社員', null, body, type === 'jd_list' ? { page_type: 'jd_list' } : undefined];
const JOBS = [
  row(ALPHA, 'plain', '経理スタッフ', '月次決算と年次決算を担当します。経理の仕事です。', 'jd'),
  row(ALPHA, 'job/58204719/', '経理担当（月次決算）', '月次決算を担当する経理の求人です。'), // the address ends in the number of one job
  row(ALPHA, 'board/AC0391527806/MDkyujin_d.htm', '求人情報詳細 経理職（正社員）', '架空の会社で経理を担当する人を探しています。一覧に戻る'), // a detail page of a job board
  row(ALPHA, 'search/?page=2', '経理の求人検索', '検索結果一覧: 経理 / 営業 / エンジニア。全 35件中 21 - 40件を表示'), // a search page
  row(ALPHA, 'careers', '採用情報', '募集職種一覧: 経理 / 法人営業 / エンジニア。経理の求人もあります。'), // a careers page that no mark tells
  row(BETA, 'work/8162.html', '経理補助', '伝票の入力など、経理の手伝いをする仕事です。'), // beta has nothing but a page that is one posting
];
const VECTORS = { plain: [10, 1, 0], 'job/58204719/': [9, 2, 0], 'board/AC0391527806/MDkyujin_d.htm': [8, 1, 1], 'search/?page=2': [9, 3, 1], careers: [7, 0, 2], 'work/8162.html': [5, 5, 0] };
const REQUEST = '経理 月次決算 東京';
const REQUESTS = { [REQUEST]: [1, 0, 0] };
// the cosines with the request, worked out by hand: plain .995, the detail page .985, the number-address .976, the careers page .962, the search page .943, beta's page .707
const names = (found) => found.results.map((r) => r.url.replace('https://kinds.example/', ''));
const POSTINGS = ['plain', 'board/AC0391527806/MDkyujin_d.htm', 'job/58204719/', 'work/8162.html'];
const PAGES = ['careers', 'search/?page=2'];

async function made(name, options = {}) {
  const { path } = await makeFixtureDb(join(tmp.dir, name), { companies: COMPANIES, jobs: JOBS, withVectors: false, ...options });
  vectoriseBy(path, VECTORS, href);
  return path;
}

t('search_by_meaning: a page that is one posting by its address or its title is ranked among the postings, not labelled, not counted as a page; the search page and the careers page are last, labelled and counted', async () => {
  const service = await open({ db: await made('meaning') }, { embedder: scriptedEmbedder(REQUESTS) });
  const found = json(await call(service, 'search_by_meaning', { request: REQUEST, limit: 25 }));
  assert.deepEqual(names(found), [...POSTINGS, ...PAGES], 'by meaning the order is plain, the detail page, the number-address, the careers page, the search page, beta\'s: the two pages go behind every posting');
  assert.deepEqual(found.moved_last, { list_page: 2 });
  assert.deepEqual(found.results.map((r) => r.page_type), [undefined, undefined, undefined, undefined, 'jd_list', 'jd_list'], 'the postings say nothing of their type, the two pages say what they are');
  assert.equal(found.total, 6);
});

t('filter_jobs and search_jobs: the same split; the counts of pages are of the pages that are left', async () => {
  const service = await open({ db: await made('filter') });
  const all = json(await call(service, 'filter_jobs', { limit: 25 }));
  assert.deepEqual(names(all).slice(0, 4).sort(), [...POSTINGS].sort());
  assert.deepEqual(names(all).slice(4).sort(), [...PAGES].sort());
  assert.deepEqual(all.moved_last, { list_page: 2 });
  assert.ok(!('moved_last' in json(await call(service, 'filter_jobs', { limit: 0 }))), 'a count lists nothing and moves nothing');
  const beta = json(await call(service, 'filter_jobs', { company: 'ベータ' }));
  assert.deepEqual([names(beta), 'moved_last' in beta, beta.results[0].page_type], [['work/8162.html'], false, undefined], 'a company whose only page is one posting has a posting');
  const searched = json(await call(service, 'search_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual(searched.results.map((r) => r.page_type).filter(Boolean), ['jd_list', 'jd_list']);
  assert.deepEqual(searched.moved_last, { list_page: 2 });
});

t('get_job: a page that is one posting says nothing of a type, a careers page says that it is a list of openings', async () => {
  const service = await open({ db: await made('get-job') });
  for (const path of ['job/58204719/', 'board/AC0391527806/MDkyujin_d.htm', 'work/8162.html']) {
    const company = path.startsWith('work') ? BETA : ALPHA;
    assert.ok(!('page_type' in json(await call(service, 'get_job', { id: jobId(company, href(path)) }))), path);
  }
  for (const path of ['careers', 'search/?page=2']) assert.equal(json(await call(service, 'get_job', { id: jobId(ALPHA, href(path)) })).page_type, 'jd_list', path);
});

t('get_company: the pages that are one posting are counted as postings, the others as pages and named', async () => {
  const service = await open({ db: await made('company') });
  const alpha = json(await call(service, 'get_company', { company: 'アルファ' }));
  assert.equal(alpha.postings.served, 3, 'plain and the two that are one posting');
  assert.equal(alpha.postings.list_pages, 2);
  assert.deepEqual([...alpha.postings.list_page_ids].sort(), PAGES.map((p) => jobId(ALPHA, href(p))).sort());
  const beta = json(await call(service, 'get_company', { company: 'ベータ' }));
  assert.equal(beta.postings.served, 1);
  assert.ok(!('list_pages' in beta.postings) && !('list_page_ids' in beta.postings));
});

t('the start says how many pages are typed jd_list, how many of them are one posting by their address or title, and how many are ranked last; a file with none says nothing of it', async () => {
  const logs = [];
  await open({ db: await made('log') }, { log: (m) => logs.push(m) });
  assert.ok(logs.some((m) => /^page types: 5 careers pages \(page_type jd_list\) are served; 3 of them are one posting by their address or title \(fields\/page-kind\.mjs\) and rank as postings; 2 rank last, labelled/.test(m)), logs.join('\n'));
  const quiet = [];
  await open({ db: (await makeFixtureDb(join(tmp.dir, 'none'), { companies: COMPANIES, jobs: [JOBS[0]], withVectors: false })).path }, { log: (m) => quiet.push(m) });
  assert.ok(!quiet.some((m) => /^page types:/.test(m)), quiet.join('\n'));
});
