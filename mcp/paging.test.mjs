// Run: node --test mcp/paging.test.mjs
// Paging through a list of postings by offset, at the tool-handler boundary (once without the search index and once with it): filter_jobs (with and without a keyword query) and
// search_jobs say how many postings matched (total), where the page began (offset) and where the next one begins (next_offset), and the pages of a list add up to the total: every
// posting is, once, a result, a copy folded into a result, or a posting left out by the cap on a company. limit: 0 counts and lists nothing. search_by_meaning pages inside the closest
// 200 postings it ranks (its window), and has its own test of that at the end.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const posting = (company, name, title, body, location = '神奈川県', extra) => [company, `https://paging.example/${name}`, 'hrmos', title, location, '正社員', null, body, extra];
// five stores of one company that post one nurse each (the same position at five places): one result, four copies folded under it (same_title)
const STORES = ['横須賀市', '川崎市宮前区', '川崎市麻生区', '横浜市南区', '大和市'].map((town, n) => posting(KVX, `store${n}`, '正看護師', `PAGEWORD 正看護師の募集。勤務地は${town}。夜勤あり。\n`, town));
// five other positions of the same company
const POSITIONS = ['准看護師', '看護助手', '介護福祉士', '事務スタッフ', '調理スタッフ'].map((title, n) => posting(KVX, `position${n}`, title, `PAGEWORD ${title}の募集です。勤務地は本院。\n`));
// one posting under three companies (the same title and the same text): one result, two copies folded under it (same_text)
const SHARED = 'PAGEWORD 薬をつくる工場の設備を担当する技術者。グループの会社で募集しています。\n';
const SIBLINGS = [posting(PEVLO, 'shared0', '製造技術者', SHARED), posting(TORUMI, 'shared1', '製造技術者', SHARED), posting(SELMINA, 'shared2', '製造技術者', SHARED)];
// look-alikes that are not the same posting, and some postings of their own
const OTHERS = [
  posting(ACME, 'decoy0', '品質管理者', SHARED), posting(ACME, 'decoy1', '製造技術者', 'PAGEWORD 医薬品の包装ラインの作業者。\n'),
  ...['経理', '総務', '人事'].map((title, n) => posting(PEVLO, `pevlo${n}`, `${title}スタッフ`, `PAGEWORD ${title}の仕事です。\n`, '東京都')),
  ...['組立工', '検査員'].map((title, n) => posting(TORUMI, `torumi${n}`, title, `PAGEWORD ${title}の仕事です。\n`, '長野県')),
  ...['営業', '企画'].map((title, n) => posting(SELMINA, `selmina${n}`, title, `PAGEWORD ${title}の仕事です。\n`, '東京都')),
];
const JOBS = [...STORES, ...POSITIONS, ...SIBLINGS, ...OTHERS];
const FOLDED = 6; // four stores and two siblings
const TOTAL = JOBS.length; // 22 postings, 16 results when none is cut off
const pagingDb = async (jobs = JOBS, name = 'paging') => (await makeFixtureDb(join(tmp.dir, name), { jobs, withVectors: false })).path;
const idOfJob = (job) => jobId(job[0], job[1]);
const EVERY_ID = JOBS.map(idOfJob).sort();

const filter = (service, args = {}) => call(service, 'filter_jobs', args).then(json);
const search = (service, args = {}) => call(service, 'search_jobs', { query: 'PAGEWORD', ...args }).then(json);
const foldedCount = (found) => Object.values(found.folded ?? {}).reduce((sum, n) => sum + n, 0);
// the postings a page shows: the results, and the copies named under them (the company cap names none: it only counts)
const idsOf = (found) => found.results.flatMap((r) => [r.id, ...(r.same_text ?? []).map((o) => o.id), ...(r.same_title ?? []).map((o) => o.id)]);
async function allPages(fetch, limit) {
  const pages = [];
  let offset = 0;
  for (;;) {
    const found = await fetch(offset === 0 ? { limit } : { limit, offset });
    pages.push(found);
    if (found.next_offset === undefined) return pages;
    assert.ok(found.next_offset > offset, `page ${pages.length} ends further on than it began`);
    assert.ok(pages.length < 50, 'a list of 22 postings has no 50 pages');
    offset = found.next_offset;
  }
}
// What a page says about itself, and what the pages say together: each began where the one before stopped, a page that is not the last has `more` and the posting to go on from, the last has
// neither, a page took up as many postings as it shows (results and copies folded into them or cut off by the cap), and together they took up exactly `total`.
function addsUp(pages, total, label) {
  let offset = 0, took = 0;
  pages.forEach((found, n) => {
    const here = `${label}, page ${n + 1} of ${pages.length}`;
    assert.equal(found.total, total, `${here}: total`);
    assert.equal(found.offset, offset, `${here}: offset`);
    const shown = found.results.length + foldedCount(found);
    if (n < pages.length - 1) {
      assert.equal(found.more, true, `${here}: more`);
      assert.equal(found.next_offset - found.offset, shown, `${here}: the next page begins after the postings this one took up`);
      offset = found.next_offset;
    } else {
      assert.ok(!found.more, `${here}: the last page has no more`);
      assert.ok(!('next_offset' in found), `${here}: and no next_offset`);
      assert.equal(total - found.offset, shown, `${here}: the last page takes up the rest`);
    }
    took += shown;
  });
  assert.equal(took, total, `${label}: the pages together`);
}

t('filter_jobs: a list is paged by offset; each page says its total, its offset and where the next one begins, and the pages add up to the total whatever the page size: every posting once, as a result or as a copy folded into one', async () => {
  const service = await open({ db: await pagingDb() });
  const whole = await filter(service, { limit: 25 });
  assert.equal(whole.total, TOTAL);
  assert.equal(whole.offset, 0);
  assert.equal(whole.results.length, TOTAL - FOLDED);
  assert.deepEqual(whole.folded, { same_text: 2, same_title: 4 });
  assert.ok(!whole.more && !('next_offset' in whole), 'one page held it all');
  assert.deepEqual(idsOf(whole).sort(), EVERY_ID, 'results and the copies named under them are the 22 postings');
  for (const limit of [1, 2, 3, 5, 7, 16, 25]) {
    const pages = await allPages((args) => filter(service, args), limit);
    addsUp(pages, TOTAL, `limit ${limit}`);
    assert.deepEqual(pages.flatMap(idsOf).sort(), EVERY_ID, `limit ${limit}: no posting twice, none missing`);
    assert.ok(pages.every((found) => found.results.length <= limit));
  }
  const first = await filter(service, { limit: 3 });
  assert.equal(first.more, true);
  assert.ok(first.next_offset >= 3, 'three results took up at least three postings');
  assert.deepEqual((await filter(service, { limit: 3, offset: first.next_offset })).results.map((r) => r.id).filter((id) => first.results.some((r) => r.id === id)), [], 'the second page does not repeat the first');
});

t('filter_jobs with a keyword query: the same paging over the ranked matches, and a conditions-only list in a sort of its own is paged in that order', async () => {
  const service = await open({ db: await pagingDb() });
  const ask = (args) => filter(service, { query: 'PAGEWORD', ...args });
  const whole = await ask({ limit: 25 });
  assert.equal(whole.total, TOTAL);
  for (const limit of [1, 4, 9]) {
    const pages = await allPages(ask, limit);
    addsUp(pages, TOTAL, `query, limit ${limit}`);
    assert.deepEqual(pages.flatMap(idsOf).sort(), EVERY_ID);
  }
  // the first page is the head of the whole list (later pages fold copies on their own: a copy of a posting of an earlier page is a result there, with an id of its own)
  assert.deepEqual((await ask({ limit: 4 })).results.map((r) => r.id), whole.results.slice(0, 4).map((r) => r.id), 'the first page of 4 is the first four results of the page of 50');
  const bySort = (args) => filter(service, { sort: 'newest', ...args });
  addsUp(await allPages(bySort, 3), TOTAL, 'sort newest');
});

t('search_jobs: the same, with the total counted the way filter_jobs counts the matches of a query', async () => {
  const service = await open({ db: await pagingDb() });
  const whole = await search(service, { limit: 25 });
  assert.equal(whole.total, TOTAL);
  assert.equal(whole.offset, 0);
  assert.equal(whole.more, false);
  assert.ok(!('total_is_lower_bound' in whole) && !('partial' in whole));
  assert.deepEqual(idsOf(whole).sort(), EVERY_ID);
  for (const limit of [1, 2, 5, 16]) {
    const pages = await allPages((args) => search(service, args), limit);
    addsUp(pages, TOTAL, `search_jobs, limit ${limit}`);
    assert.deepEqual(pages.flatMap(idsOf).sort(), EVERY_ID);
  }
  assert.deepEqual((await search(service, { limit: 2 })).results.map((r) => r.id), whole.results.slice(0, 2).map((r) => r.id), 'the first page is the head of the whole list');
  const some = await search(service, { company: 'トルミ', limit: 1 });
  assert.deepEqual([some.total, some.more, some.next_offset], [3, true, 1], 'the total is of the matches of the call (a company, a source, conditions): three postings of Torumi here');
});

t('the cap on the results of one company (an operator setting) counts the postings it leaves out, and the pages still add up to the total; naming the company lifts the cap', async () => {
  const service = await open({ db: await pagingDb(JOBS, 'paging-cap'), searchPerCompany: 2 });
  for (const [label, fetch] of [['filter_jobs', (args) => filter(service, args)], ['search_jobs', (args) => search(service, args)]]) {
    const pages = await allPages(fetch, 3);
    addsUp(pages, TOTAL, `${label} with a cap`);
    const capped = pages.reduce((sum, found) => sum + (found.folded?.company_cap ?? 0), 0);
    assert.ok(capped > 0, 'the cap cut something off, and the pages count it');
    assert.equal(pages.flatMap((found) => found.results).length + pages.reduce((sum, found) => sum + (found.folded?.same_text ?? 0) + (found.folded?.same_title ?? 0), 0) + capped, TOTAL, 'every posting is a result, a copy or cut off');
  }
  const one = await filter(service, { company: 'ＫＶＸ', limit: 25 });
  assert.equal(one.total, 10);
  assert.equal(one.results.length, 10, 'no cap, and no titles folded: the five stores are five results');
});

t('filter_jobs: limit 0 counts and lists nothing (the total, and the facets when they are asked for, are all the answer holds); the other tools still need a limit of 1 or more', async () => {
  const service = await open({ db: await pagingDb() });
  const counted = await filter(service, { limit: 0 });
  assert.deepEqual([counted.total, counted.offset, counted.results], [TOTAL, 0, []]);
  assert.ok(!counted.more && !('next_offset' in counted));
  assert.equal((await filter(service, { limit: 0, company: 'ＫＶＸ' })).total, 10, 'with the conditions of the call');
  assert.equal((await filter(service, { limit: 0, query: 'PAGEWORD' })).total, TOTAL);
  assert.equal((await filter(service, { limit: 0, query: '看護' })).total, 7, 'and with a query');
  for (const [tool, args] of [['search_jobs', { query: 'PAGEWORD' }], ['match_resume', { resume: 'PAGEWORD' }]]) {
    const refused = await call(service, tool, { ...args, limit: 0 });
    assert.equal(refused.isError, true, tool);
    assert.match(text(refused), /limit/, tool);
  }
});

t('an offset at or past the end of the list is invalid_offset and says how many postings there are; an offset that is not a whole number is refused by the schema', async () => {
  const service = await open({ db: await pagingDb() });
  const kindOf = async (tool, args) => { const r = await call(service, tool, args); assert.equal(r.isError, true, `${tool} ${JSON.stringify(args)}: ${text(r).slice(0, 120)}`); return [errorKindOf(r), text(r)]; };
  for (const [tool, base] of [['filter_jobs', {}], ['filter_jobs', { query: 'PAGEWORD' }], ['search_jobs', { query: 'PAGEWORD' }]]) {
    const [kind, message] = await kindOf(tool, { ...base, offset: TOTAL });
    assert.equal(kind, 'invalid_offset', tool);
    assert.match(message, new RegExp(`offset ${TOTAL} is past the end of the ${TOTAL} postings`), 'it says where the list ends');
    const last = await call(service, tool, { ...base, offset: TOTAL - 1, limit: 5 });
    assert.notEqual(last.isError, true, `${tool}: the last posting is still there to start from`);
    for (const offset of [-1, 1.5, '2']) assert.equal((await call(service, tool, { ...base, offset })).isError, true, `${tool} offset ${JSON.stringify(offset)}`);
  }
  assert.equal((await call(service, 'filter_jobs', { offset: 0 })).isError, undefined, 'offset 0 is the first page');
  assert.equal((await kindOf('filter_jobs', { company: 'ＫＶＸ', query: 'PAGEWORD', offset: 99 }))[0], 'invalid_offset');
  assert.equal((await filter(service, { query: '存在しない言葉の検索', offset: 0 })).total, 0, 'a list that is empty is not an error at offset 0');
  assert.equal((await kindOf('filter_jobs', { query: '存在しない言葉の検索', offset: 1 }))[0], 'invalid_offset', 'but past it is');
});

t('the descriptions of the paged tools say what offset, total and next_offset are, and limit 0', async () => {
  const service = await open({ db: await pagingDb() });
  for (const tool of ['filter_jobs', 'search_jobs']) {
    assert.match(service.tools[tool].inputSchema.shape.offset.description, /next_offset/, tool);
    assert.match(service.tools[tool].description, /next_offset/, tool);
    assert.match(service.tools[tool].description, /total/, tool);
  }
  assert.match(service.tools.filter_jobs.inputSchema.shape.limit.description, /\b0\b[^.]*(total|count)/i);
  assert.ok(!('offset' in service.tools.match_resume.inputSchema.shape) && !('offset' in service.tools.similar_jobs.inputSchema.shape), 'the others do not page');
});

t('a keyword search reads at most maxExamined matches: total says how many it counted and total_is_lower_bound that there are more, the last page it can give says partial, and an offset past what it reads says so', async () => {
  const service = await open({ db: await pagingDb() }, { tuning: { maxExamined: 5 } });
  for (const [tool, ask] of [['search_jobs', (args) => search(service, args)], ['filter_jobs', (args) => filter(service, { query: 'PAGEWORD', ...args })]]) {
    const first = await ask({ limit: 2 });
    assert.deepEqual([first.total, first.total_is_lower_bound, first.offset, first.more, first.next_offset], [5, true, 0, true, first.next_offset], tool);
    assert.ok(first.next_offset >= 2 && first.next_offset <= 5, tool);
    const pages = await allPages(ask, 2);
    assert.ok(pages.every((found) => found.total === 5 && found.total_is_lower_bound === true), tool);
    const last = pages.at(-1);
    assert.ok(!last.more && !('next_offset' in last), `${tool}: the last page`);
    if (tool === 'search_jobs') assert.equal(last.partial, true, 'there may be matches beyond the five that were read: the last page says so');
    assert.equal(pages.reduce((sum, found) => sum + found.results.length + foldedCount(found), 0), 5, `${tool}: the pages together are the five it read`);
    const past = await call(service, tool, { query: 'PAGEWORD', offset: 5 });
    assert.equal(errorKindOf(past), 'invalid_offset', tool);
    assert.match(text(past), /offset 5 is past the end of the 5 postings this search reads \(it reads at most 5 matches and there are more: narrow the query\)/, tool);
  }
});

// ---- groups of copies bigger than a result can name (review of slices 4 to 6: the copies beyond the fifth were counted and named nowhere, so no page listed them) -------------------------------
const EXTRA = ['0999000004015', '0999000004016', '0999000004017', '0999000004018'];
const BIG_COMPANIES = [
  [KVX, 'ＫＶＸ情報システム株式会社', 1000, null, null, null, null], [PEVLO, '架空建設株式会社', 1000, null, null, null, null], [TORUMI, 'トルミ自動車株式会社', 1000, null, null, null, null],
  [SELMINA, 'セルミナグループ株式会社', 1000, null, null, null, null], [ACME, 'ハルセオ株式会社', 1000, null, null, null, null], ...EXTRA.map((id, n) => [id, `兄弟${n + 1}株式会社`, 500, null, null, null, null]),
];
// thirteen stores of one company that post one nurse each (one position at 13 places: more than a result names), the same page under nine companies (more than a result names), and four others
const STORES13 = Array.from({ length: 13 }, (_, n) => posting(KVX, `big-store${n}`, '正看護師', `PAGEWORD 正看護師の募集。勤務地は店舗${n}。\n`, `店舗${n}`));
const SIBS9 = [PEVLO, TORUMI, SELMINA, ACME, ...EXTRA].map((company, n) => posting(company, `big-shared${n}`, '製造技術者', 'PAGEWORD 薬をつくる工場の設備を担当する技術者。\n'));
const LONERS = ['経理', '総務', '人事', '法務'].map((title, n) => posting(PEVLO, `big-pevlo${n}`, `${title}スタッフ`, `PAGEWORD ${title}の仕事です。\n`, '東京都'));
const BIG = [...STORES13, ...SIBS9, ...LONERS];
const EVERY_BIG = BIG.map(idOfJob).sort();
const bigDb = async () => (await makeFixtureDb(join(tmp.dir, 'paging-big'), { jobs: BIG, companies: BIG_COMPANIES, withVectors: false })).path;

t('a list with groups of copies bigger than a result names (13 stores of one position, one page under 9 companies) shows every posting by an id on some page: the copies beyond five are results of their own, and nothing is counted and left unnamed', async () => {
  const service = await open({ db: await bigDb() });
  const namedIn = (found) => found.results.flatMap((r) => [r.id, ...(r.same_text ?? []).map((o) => o.id), ...(r.same_title ?? []).map((o) => o.id)]);
  for (const [label, fetch] of [['filter_jobs, newest first', (args) => filter(service, { sort: 'newest', ...args })], ['filter_jobs, a query', (args) => filter(service, { query: 'PAGEWORD', ...args })], ['search_jobs', (args) => search(service, args)]]) {
    const whole = await fetch({ limit: 25 });
    assert.equal(whole.total, BIG.length, label);
    assert.deepEqual(namedIn(whole).sort(), EVERY_BIG, `${label}: one page of 25 shows every one of the 26 postings by an id, once each`);
    assert.ok(whole.results.every((r) => !('same_text_more' in r) && !('same_title_more' in r) && (r.same_text ?? []).length <= 5 && (r.same_title ?? []).length <= 5), `${label}: a result names five of each kind at most, and counts none it does not name`);
    assert.ok(whole.results.length >= 3 + 2 + 4, `${label}: the stores are three results, the shared page two, the others four`);
    for (const limit of [1, 2, 3, 5, 7, 25]) {
      const pages = await allPages(fetch, limit);
      addsUp(pages, BIG.length, `${label}, limit ${limit}`);
      assert.deepEqual(pages.flatMap(namedIn).sort(), EVERY_BIG, `${label}, limit ${limit}: every posting is named on some page, once`);
    }
  }
});

t('the cap on a company (an operator setting) is the one way left to count postings that no page names: folded.company_cap says how many, and the pages still add up to the total', async () => {
  const service = await open({ db: await bigDb(), searchPerCompany: 2 });
  const pages = await allPages((args) => search(service, args), 25);
  addsUp(pages, BIG.length, 'search_jobs with a cap');
  const capped = pages.reduce((sum, found) => sum + (found.folded?.company_cap ?? 0), 0);
  assert.ok(capped > 0, 'the stores of KVX are three results, and the cap lets the company have two');
});

t.index('a posting the search index lists that the text no longer matches (the index is older than the text) is counted in the total and left out of the pages, and the page says so: folded.unmatched, so that the pages still add up to the total (review of slices 4 to 6)', async () => {
  const path = await pagingDb(JOBS, 'paging-stale');
  const service = await open({ db: path }); // the search index is made now
  const ask = [['search_jobs', (args) => search(service, args)], ['filter_jobs with a query', (args) => filter(service, { query: 'PAGEWORD', ...args })]];
  const before = await search(service, { limit: 25 });
  assert.ok(!before.folded?.unmatched, 'nothing is stale yet');
  const edited = JOBS[7]; // a position of KVX with a title of its own
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET text = ? WHERE final_url = ?').run('その言葉はもうありません。', edited[1]); // the index does not know
  rw.close();
  for (const [label, fetch] of ask) {
    const whole = await fetch({ limit: 25 });
    assert.equal(whole.total, TOTAL, `${label}: the count is the index's: the stale posting is in it`);
    assert.equal(whole.folded.unmatched, 1, `${label}: and the page says that it left one out`);
    assert.ok(!idsOf(whole).includes(idOfJob(edited)), `${label}: the posting is not listed`);
    assert.equal(whole.results.length + foldedCount(whole), TOTAL, `${label}: results, copies and the one left out are the total`);
    for (const limit of [1, 3, 7]) {
      const pages = await allPages(fetch, limit);
      addsUp(pages, TOTAL, `${label}, limit ${limit}`);
      assert.equal(pages.reduce((sum, found) => sum + (found.folded?.unmatched ?? 0), 0), 1, `${label}, limit ${limit}: once, on the page that read it`);
      assert.deepEqual(pages.flatMap(idsOf).sort(), EVERY_ID.filter((id) => id !== idOfJob(edited)), `${label}, limit ${limit}: every other posting once`);
    }
  }
  assert.match((await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text, /unmatched are listed but their text no longer matches/, 'the guide says it (guidance v2 moved the note from the description of search_jobs)');
});
