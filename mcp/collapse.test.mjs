// Run: node --test mcp/collapse.test.mjs
// Fewer repeats in a list of postings, at the tool-handler boundary (once without the search index and once with it): the same posting under several companies comes as one
// result that names the others, one position of a company at several places is one result that lists the places, a company can be capped if the operator wants it; the answer
// says how many were folded away.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { test } from 'node:test';
import { makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { openService } = await import('./service.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const NAME = { [PEVLO]: '架空建設株式会社', [TORUMI]: 'トルミ自動車株式会社', [SELMINA]: 'セルミナグループ株式会社', [KVX]: 'ＫＶＸ情報システム株式会社', [ACME]: 'Acme Japan K.K.' };
const job = (company, url, title, text, extra, location = '神奈川県') => [company, url, 'hrmos', title, location, '正社員', null, text, extra];

// five postings of one company that differ in the place only (a nurse in five towns), as the stores of a care company post them
const TOWNS = ['横須賀市', '川崎市宮前区', '川崎市麻生区', '横浜市南区', '大和市'];
const STORES = TOWNS.map((town, n) => job(KVX, `https://stores.example/${n}`, '正看護師', `COLLAPSEWORD 正看護師の募集。勤務地は${town}。夜勤あり。\n`, undefined, town));
// five different positions of one company (what a cap is for): the title differs
const POSITIONS = ['正看護師', '准看護師', '看護助手', '介護福祉士', '事務スタッフ'].map((title, n) => job(KVX, `https://positions.example/${n}`, title, `COLLAPSEWORD ${title}の募集です。勤務地は本院。\n`));
// one posting under three companies: the same title and the same text (the first and the third even have the same URL, as two sibling companies on one careers page do)
const SHARED = 'COLLAPSEWORD 薬をつくる工場の設備を担当する技術者。グループの会社で募集しています。\n';
const SIBLINGS = [job(PEVLO, 'https://shared.example/jobs/1', '製造技術者', SHARED), job(TORUMI, 'https://shared.example/jobs/2', '製造技術者', SHARED), job(SELMINA, 'https://shared.example/jobs/1', '製造技術者', SHARED)];
// look-alikes that are not the same posting: the same text under another title, the same title over another text
const DECOYS = [job(ACME, 'https://decoy.example/1', '品質管理者', SHARED), job(ACME, 'https://decoy.example/2', '製造技術者', 'COLLAPSEWORD 医薬品の包装ラインの作業者。\n')];
const JOBS = [...STORES, ...SIBLINGS, ...DECOYS];
const JOBS_CAP = [...POSITIONS, ...SIBLINGS, ...DECOYS];
const collapseDb = async (jobs = JOBS, name = 'collapse') => (await makeFixtureDb(join(tmp.dir, name), { jobs })).path;
const CAPS = { searchPerCompany: 3, matchPerCompany: 2 };
const search = (service, args = {}) => call(service, 'search_jobs', { query: 'COLLAPSEWORD', limit: 25, ...args }).then(json);
const match = (service, args = {}) => call(service, 'match_resume', { resume: 'COLLAPSEWORD 正看護師の募集。勤務地は横須賀市。夜勤あり。', limit: 25, ...args }).then(json);
const company = (found) => found.results.map((r) => r.company);
const count = (found, name) => found.results.filter((r) => r.company === name).length;

t('postings with the same title and the same text are one result that names the others, with the company and the URL only where they differ; a look-alike is not folded', async () => {
  const service = await open({ db: await collapseDb(), ...CAPS });
  const found = await search(service);
  const group = found.results.filter((r) => r.title === '製造技術者' && r.snippet.includes('設備を担当する技術者'));
  assert.equal(group.length, 1, 'three postings, one result');
  const [head] = group;
  assert.equal(head.same_text.length, 2);
  const everyone = [head, ...head.same_text].map((p) => p.company ?? head.company);
  assert.deepEqual([...everyone].sort(), [NAME[PEVLO], NAME[TORUMI], NAME[SELMINA]].sort(), 'the three companies, the first in the result and the others named');
  for (const other of head.same_text) {
    const companyOfOther = other.company ?? head.company;
    assert.ok(companyOfOther !== head.company || other.company === undefined);
    assert.equal(other.id, jobId(Object.keys(NAME).find((id) => NAME[id] === companyOfOther), other.url ?? head.url), `the id of ${companyOfOther} opens that posting`);
    assert.deepEqual(Object.keys(other).filter((k) => !['id', 'company', 'url'].includes(k)), [], 'compact: an id, a company, a URL');
    assert.equal(json(await call(service, 'get_job', { id: other.id })).company.name, companyOfOther);
  }
  const sameUrl = head.same_text.filter((other) => !('url' in other));
  assert.ok(sameUrl.length <= 1, 'the sibling on the very same URL does not repeat it');
  assert.ok(head.same_text.some((other) => !('url' in other)) || [PEVLO, SELMINA].every((id) => !everyone.includes(NAME[id])), 'the two companies that share one URL: one of them leaves it out');
  assert.equal(found.results.filter((r) => r.company === NAME[ACME]).length, 2, 'the same text under another title, and the same title over another text, are results of their own');
  assert.ok(!found.results.some((r) => r.title === '品質管理者' && r.same_text), 'the decoys are not folded into anything');
});

t('the same title and text at another location is not a copy but one position at another place: it is listed under the result, and a copy of a posting is still a copy', async () => {
  const text = 'COLLAPSEWORD 全国の店舗で働く販売スタッフ。\n';
  const jobs = ['東京都', '大阪府', '東京都'].map((location, n) => [ACME, `https://places.example/${n}`, 'hrmos', '販売スタッフ', location, '正社員', null, text]);
  const found = await search(await open({ db: await collapseDb(jobs, 'places'), ...CAPS }));
  assert.equal(found.results.length, 1, 'three postings of one company, one position');
  const [head] = found.results;
  assert.equal(head.same_text.length, 1, 'the two in Tokyo are copies');
  assert.equal(head.same_title.length, 1, 'Osaka is the same position at another place');
  assert.deepEqual(found.folded, { same_text: 1, same_title: 1 });
});

t('one company fills no more of a list than its cap (3 for search_jobs): the others are counted in folded.company_cap, and a call that names the company has no cap', async () => {
  const service = await open({ db: await collapseDb(JOBS_CAP, 'capped'), ...CAPS });
  const found = await search(service);
  assert.equal(count(found, NAME[KVX]), 3, 'five stores, three shown');
  assert.deepEqual(found.folded, { same_text: 2, company_cap: 2 });
  assert.equal(found.results.length, 3 + 1 + 2, 'three of the stores, the shared posting once, the two look-alikes');
  assert.equal(found.more, false);

  const named = await search(service, { company: 'ＫＶＸ情報' });
  assert.equal(named.results.length, 5, 'one company named: all of its postings');
  assert.ok(!('folded' in named), 'and nothing is folded');
  const byNumber = await search(service, { company: KVX });
  assert.equal(byNumber.results.length, 5, 'the 法人番号 names one company as well');
  const two = await search(service, { company: 'セルミナ' });
  assert.equal(two.results.length, 1);
  assert.ok(!('same_text' in two.results[0]), 'the sibling on the other companies is not asked for, so it is not named either');
  assert.ok(!('folded' in two));
});

t('the cap follows the operator: 1 shows one posting of a company, 0 shows them all, and by default there is no cap', async () => {
  const path = await collapseDb(JOBS_CAP, 'capped');
  assert.equal(count(await search(await open({ db: path, searchPerCompany: 1 })), NAME[KVX]), 1);
  assert.equal(count(await search(await open({ db: path, searchPerCompany: 4 })), NAME[KVX]), 4);
  const none = await search(await open({ db: path, searchPerCompany: 0 }));
  assert.equal(count(none, NAME[KVX]), 5);
  assert.deepEqual(none.folded, { same_text: 2 }, 'with no cap there is nothing to count under company_cap');
  const defaults = await openService({ db: path }, { embedder: (await makeFixtureDb(join(tmp.dir, 'embedder-only'), { jobs: JOBS })).embedder, log: () => {} });
  try {
    const found = JSON.parse((await defaults.tools.search_jobs.handler({ query: 'COLLAPSEWORD', limit: 25 })).content[0].text);
    assert.equal(count(found, NAME[KVX]), 5, 'search_jobs: no cap by default');
    assert.ok(!('company_cap' in (found.folded ?? {})));
    const matched = JSON.parse((await defaults.tools.match_resume.handler({ resume: 'COLLAPSEWORD 正看護師の募集。勤務地は本院。', limit: 25 })).content[0].text);
    assert.equal(count(matched, NAME[KVX]), 5, 'match_resume: no cap by default');
    assert.doesNotMatch(defaults.tools.search_jobs.description + defaults.tools.match_resume.description, /at most \d results of one company/, 'and nothing to say about a cap');
  } finally { defaults.close(); }
});

t('match_resume folds in the same way: identical postings are one result, a company has at most 2 results where the operator caps it, and none of that applies to a call that names one company', async () => {
  const service = await open({ db: await collapseDb(JOBS_CAP, 'capped'), ...CAPS });
  const found = await match(service);
  assert.equal(count(found, NAME[KVX]), 2);
  assert.equal(found.results.length, 2 + 1 + 2, 'two stores, the shared posting once, the two look-alikes');
  assert.deepEqual(found.folded, { same_text: 2, company_cap: 3 });
  const group = found.results.find((r) => r.same_text);
  assert.equal(group.same_text.length, 2);
  assert.ok(found.results.every((r) => typeof r.score === 'number' && typeof r.passage === 'string'), 'a folded result is a result like the others');
  assert.deepEqual(found.results.map((r) => r.score), found.results.map((r) => r.score).sort((a, b) => b - a), 'still best first');
  const named = await match(service, { company: 'ＫＶＸ情報' });
  assert.equal(named.results.length, 5);
  assert.ok(!('folded' in named));
  const limited = await match(service, { limit: 2 });
  assert.equal(limited.results.length, 2);
});

t('a posting of a company that has used up its cap does not push out the postings of other companies: the list is filled from the rest', async () => {
  const many = Array.from({ length: 12 }, (_, n) => job(KVX, `https://flood.example/${n}`, `看護職${n}`, `COLLAPSEWORD 看護職${n}の募集。勤務地は第${n}病院。\n`));
  const others = [PEVLO, TORUMI, SELMINA, ACME].map((id, n) => job(id, `https://other.example/${n}`, '看護師長', `COLLAPSEWORD 看護師の管理業務${n}。勤務地は本院。\n`));
  const path = await collapseDb([...many, ...others], 'flood');
  const service = await open({ db: path, ...CAPS });
  const found = await search(service, { limit: 7 });
  assert.equal(found.results.length, 7, 'three of the flood and the four others');
  assert.equal(count(found, NAME[KVX]), 3);
  assert.deepEqual(new Set(company(found)), new Set(Object.values(NAME).filter((n) => n !== NAME[KVX]).concat([NAME[KVX]])));
  assert.equal(found.more, false, 'nine more of the flood are folded, which is not "more"');
  assert.equal(found.folded.company_cap, 9);
  const matched = await match(service, { limit: 6 });
  assert.equal(matched.results.length, 6, 'two of the flood and the four others');
  assert.equal(count(matched, NAME[KVX]), 2);
});

t('a search that spends its budget on the postings of a company over its cap says partial, because the postings behind them were not looked at', async () => {
  const many = Array.from({ length: 12 }, (_, n) => job(KVX, `https://budget.example/${n}`, `看護職${n}`, `COLLAPSEWORD 看護職${n}の募集。勤務地は第${n}病院。夜勤あり。\n`));
  const other = job(PEVLO, 'https://budget.example/other', '看護助手', 'COLLAPSEWORD 看護の補助業務です。\n');
  const path = await collapseDb([...many, other], 'budget');
  const tight = await open({ db: path, ...CAPS }, { tuning: { maxExamined: 5 } });
  const found = await search(tight);
  assert.equal(count(found, NAME[KVX]), 3, 'the cap');
  assert.equal(found.partial, true, 'five postings were read and the search stopped; the other company\'s posting may be behind them');
  assert.equal(found.more, false);
  const roomy = await open({ db: path, ...CAPS });
  const whole = await search(roomy);
  assert.equal(whole.results.length, 4, 'with the budget it has, it gets past them');
  assert.equal(whole.partial, undefined);
  assert.deepEqual(whole.folded, { company_cap: 9 });
});

t('more means another posting that would have been shown, not one that is folded; folded counts what the list left out up to that point', async () => {
  const jobs = [PEVLO, TORUMI, SELMINA].flatMap((id, n) => [0, 1].map((k) => job(id, `https://pairs.example/${n}-${k}`, `看護師${n}-${k}`, `COLLAPSEWORD 看護師の仕事 ${n} ${k}。\n`)));
  const path = await collapseDb(jobs, 'pairs');
  const service = await open({ db: path, searchPerCompany: 1 });
  const all = await search(service, { limit: 3 });
  assert.equal(all.results.length, 3, 'one of each company');
  assert.equal(all.more, false, 'the second posting of each company is folded, and there is no fourth company');
  assert.equal(all.folded.company_cap, 3);
  const cut = await search(service, { limit: 2 });
  assert.equal(cut.results.length, 2);
  assert.equal(cut.more, true, 'a third company has a posting that would have been shown');
  assert.equal(new Set(company(cut)).size, 2);
  const few = await open({ db: path, searchPerCompany: 2 });
  const exact = await search(few, { limit: 6 });
  assert.equal(exact.results.length, 6);
  assert.equal(exact.more, false);
  assert.ok(!('folded' in exact));
});

t('a result names at most five copies of each kind, and every posting that is folded is named, so that an id of it is in the answer: the copies beyond five start a result of their own; a posting of the same company is named without the company', async () => {
  const copies = Array.from({ length: 8 }, (_, n) => job(ACME, `https://copies.example/${n}`, '同じ求人', 'COLLAPSEWORD 同じ文面の求人です。\n'));
  const path = await collapseDb(copies, 'copies');
  const found = await search(await open({ db: path, ...CAPS }));
  assert.equal(found.results.length, 1, 'eight copies of one posting of one company: the head, five named as copies, and two named as the same position (the same place)');
  const [head] = found.results;
  assert.equal(head.same_text.length, 5);
  assert.equal(head.same_title.length, 2);
  assert.ok(!('same_text_more' in head) && !('same_title_more' in head), 'nothing is counted and not named');
  assert.deepEqual(found.folded, { same_text: 5, same_title: 2 });
  const ids = [head.id, ...head.same_text.map((o) => o.id), ...head.same_title.map((o) => o.id)];
  assert.deepEqual([...ids].sort(), copies.map((c) => jobId(ACME, c[1])).sort(), 'all eight, once each');
  for (const other of head.same_text) {
    assert.ok(!('company' in other), 'the same company as the result');
    assert.match(other.url, /^https:\/\/copies\.example\/\d$/);
    assert.equal(other.id, jobId(ACME, other.url));
  }
  assert.equal(new Set([head.url, ...head.same_text.map((o) => o.url)]).size, 6, 'six different postings');
});

t('a posting that public mode withholds is neither named nor counted in what is folded', async () => {
  const jobs = [job(PEVLO, 'https://pub.example/1', '共通求人', SHARED), job(TORUMI, 'https://pub.example/2', '共通求人', SHARED), job(SELMINA, 'https://pub.example/3', '共通求人', SHARED, { ai_restricted: 1 }),
    ...Array.from({ length: 4 }, (_, n) => job(KVX, `https://pub.example/n${n}`, '看護師', `COLLAPSEWORD 看護師の募集 ${n}。\n`, n === 3 ? { ai_restricted: 1 } : undefined, `第${n}病院`)),
    ...Array.from({ length: 4 }, (_, n) => job(ACME, `https://pub.example/a${n}`, `Nurse ${n}`, `COLLAPSEWORD nurse ${n}。\n`, n === 3 ? { ai_restricted: 1 } : undefined))];
  const path = await collapseDb(jobs, 'pub');
  const open2 = (settings) => open({ db: path, ...CAPS, ...settings });
  const served = await search(await open2({}));
  const head = served.results.find((r) => r.snippet.includes('設備を担当'));
  assert.equal(head.same_text.length, 2, 'served by default: the three are one');
  assert.deepEqual(served.folded, { same_text: 2, same_title: 3, company_cap: 1 }, 'the four of KVX are one position, the four of Acme are capped at three');
  const pub = await search(await open2({ aiRestricted: 'exclude' }));
  const publicHead = pub.results.find((r) => r.snippet.includes('設備を担当'));
  assert.equal(publicHead.same_text.length, 1, 'public mode: the restricted one is not named');
  assert.ok(![publicHead, ...publicHead.same_text].some((r) => r.id === jobId(SELMINA, 'https://pub.example/3')), 'and it is not an id either');
  assert.ok(!JSON.stringify(pub).includes('pub.example/3'), 'its URL is nowhere in the answer');
  assert.ok(!JSON.stringify(pub).includes('pub.example/n3') && !JSON.stringify(pub).includes('第3病院'), 'the restricted nurse is not listed under the position either');
  const nurses = pub.results.find((r) => r.company === NAME[KVX]);
  assert.equal(nurses.same_title.length, 2, 'three are visible: the result and two others');
  assert.equal(count(pub, NAME[ACME]), 3, 'three of Acme\'s postings are visible, all shown');
  assert.deepEqual(pub.folded, { same_text: 1, same_title: 2 }, 'nothing of the withheld postings is counted, not as a duplicate and not as a posting over the cap');
  const matched = await match(await open2({ aiRestricted: 'exclude' }));
  assert.ok(!JSON.stringify(matched).includes('pub.example/3'));
  assert.ok(!JSON.stringify(matched).includes('pub.example/n3'));
});

t('what the list left out can be read from the description: search_jobs says how results are folded, and that naming one company lifts the cap and the folding of titles; the other lists say they fold the same way, and what the cap leaves out', async () => {
  const service = await open({ db: await collapseDb(), ...CAPS });
  const full = service.tools.search_jobs.description;
  for (const word of ['same_text', 'same_title', 'folded']) assert.match(full, new RegExp(word));
  assert.match(full, /Copies of a posting are folded into one result \(same_text, same_title; the guide, topic results, says what folded counts\)\./, 'guidance v2: the long note moved to the guide');
  assert.match(full, /A list holds at most 3 results of one company \(company_cap\), unless the call names one\./, 'the cap, where the operator sets one, and that naming one company lifts it');
  const guide = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  for (const word of ['same_text is the same posting under several companies', 'same_title one title of one company at several places', 'company_cap', 'unmatched are listed but their text no longer matches']) assert.ok(guide.includes(word), `the guide, topic results, says what folded counts: ${word}`);
  assert.match(guide, /A call that names one company folds no titles and has no cap/, 'naming one company lifts the cap and the folding of titles (the list is still at most limit results)');
  assert.match(guide, /a result names up to five of each/, 'a result names five of each at most; the sixth is a result of its own');
  assert.doesNotMatch(full, /shows all of one company/, 'no promise of more than that');
  for (const tool of ['match_resume', 'filter_jobs', 'similar_jobs', 'search_by_meaning']) {
    const description = service.tools[tool].description;
    assert.match(description, /Copies are folded as in search_jobs \(see folded\)/, tool);
    assert.doesNotMatch(description, /shows all of one company/, tool);
  }
  assert.match(service.tools.filter_jobs.description, /A list holds at most 3 results of one company \(company_cap\), unless the call names one/);
  for (const tool of ['match_resume', 'similar_jobs', 'search_by_meaning']) assert.match(service.tools[tool].description, /A list holds at most 2 results of one company \(company_cap\), unless the call names one/, tool);
  const uncapped = await open({ db: await collapseDb(JOBS, 'uncapped'), searchPerCompany: 0, matchPerCompany: 0 });
  assert.doesNotMatch(uncapped.tools.search_jobs.description, /at most \d results of one company/, 'no cap, nothing to say');
  assert.doesNotMatch(uncapped.tools.filter_jobs.description, /company_cap/);
  assert.match(uncapped.tools.search_jobs.description, /same_text/);
  assert.match(uncapped.tools.search_jobs.description, /Copies of a posting are folded into one result \(same_text, same_title;/, 'one position at several places is one result that lists the others (the guide says how)');
});

t('get_job is not folded: every posting of a group opens by its own id', async () => {
  const service = await open({ db: await collapseDb(), ...CAPS });
  for (const [company_, url] of [[PEVLO, 'https://shared.example/jobs/1'], [TORUMI, 'https://shared.example/jobs/2'], [SELMINA, 'https://shared.example/jobs/1']]) {
    const read = json(await call(service, 'get_job', { id: jobId(company_, url) }));
    assert.equal(read.company.hojin_bango, company_);
    assert.equal(read.text, SHARED);
  }
  assert.ok(text(await call(service, 'get_job', { id: jobId(KVX, 'https://stores.example/4') })).includes('大和市'), 'and so does a store the list left out');
});

t('one title of one company at several places is one result that lists the others by id and place, and nothing is capped by default', async () => {
  const service = await open({ db: await collapseDb() });
  const found = await search(service);
  const nurses = found.results.filter((r) => r.company === NAME[KVX]);
  assert.equal(nurses.length, 1, 'five stores, one result');
  const [head] = nurses;
  assert.equal(head.same_title.length, 4);
  assert.ok(!('same_title_more' in head));
  for (const other of head.same_title) assert.deepEqual(Object.keys(other), ['id', 'location'], 'compact: an id and a place');
  assert.deepEqual([head.location, ...head.same_title.map((o) => o.location)].sort(), [...TOWNS].sort(), 'the five places, the first in the result and the others listed');
  for (const other of head.same_title) {
    const n = TOWNS.indexOf(other.location);
    assert.equal(other.id, jobId(KVX, `https://stores.example/${n}`), 'the id of that store');
    assert.ok(json(await call(service, 'get_job', { id: other.id })).text.includes(other.location), 'opens that posting');
  }
  assert.deepEqual(found.folded, { same_text: 2, same_title: 4 });
  assert.equal(found.results.length, 1 + 1 + 2, 'the position, the shared posting once, the two look-alikes');
  assert.equal(found.more, false);
  const matched = await match(service);
  assert.equal(matched.results.filter((r) => r.company === NAME[KVX]).length, 1);
  assert.equal(matched.results.find((r) => r.company === NAME[KVX]).same_title.length, 4);
  assert.deepEqual(matched.folded, { same_text: 2, same_title: 4 });
});

t('the other postings of a position are listed up to five under a result, and the sixth starts a result of its own that lists the next five (so that every posting has an id in the answer); a call that names the company lists every posting of it', async () => {
  const jobs = Array.from({ length: 9 }, (_, n) => job(ACME, `https://nine.example/${n}`, '販売スタッフ', `COLLAPSEWORD 販売スタッフ ${n}番店の募集。\n`, undefined, `第${n}店`));
  const service = await open({ db: await collapseDb(jobs, 'nine') });
  const found = await search(service);
  assert.equal(found.results.length, 2, 'nine stores: a result with five, and a result with the three that did not fit');
  assert.deepEqual(found.results.map((r) => r.same_title.length), [5, 2]);
  assert.ok(found.results.every((r) => !('same_title_more' in r)));
  assert.deepEqual(found.folded, { same_title: 7 });
  assert.deepEqual([...found.results.flatMap((r) => [r.id, ...r.same_title.map((o) => o.id)])].sort(), jobs.map((j) => jobId(ACME, j[1])).sort(), 'all nine, once each');
  const named = await search(service, { company: 'Acme' });
  assert.equal(named.results.length, 9, 'one company named: all of its postings, as with the cap');
  assert.ok(!('folded' in named) && named.results.every((r) => !('same_title' in r)));
  assert.equal((await search(service, { company: NAME[ACME].slice(0, 4) })).results.length, 9);
});

t('only a company and a title make a position: the same title at two companies, or two titles at one, are results of their own; width and case of the title do not matter; no title is no position', async () => {
  const jobs = [
    job(PEVLO, 'https://pos.example/1', '正看護師', 'COLLAPSEWORD 正看護師の募集その1。\n'), job(TORUMI, 'https://pos.example/2', '正看護師', 'COLLAPSEWORD 正看護師の募集その2。\n'),
    job(ACME, 'https://pos.example/3', '看護助手', 'COLLAPSEWORD 看護助手の募集その3。\n'), job(ACME, 'https://pos.example/4', '看護補助', 'COLLAPSEWORD 看護補助の募集その4。\n'),
    job(SELMINA, 'https://pos.example/5', 'ＩＴエンジニア', 'COLLAPSEWORD ITの募集その5。\n', undefined, '東京都'), job(SELMINA, 'https://pos.example/6', 'ITエンジニア', 'COLLAPSEWORD ITの募集その6。\n', undefined, '大阪府'),
    job(KVX, 'https://pos.example/7', '', 'COLLAPSEWORD 題名のない募集その7。\n'), job(KVX, 'https://pos.example/8', '', 'COLLAPSEWORD 題名のない募集その8。\n'),
  ];
  const found = await search(await open({ db: await collapseDb(jobs, 'positions') }));
  assert.equal(found.results.length, 2 + 2 + 1 + 2, 'two nurses, two assistants, the engineer once, the two without a title');
  assert.deepEqual(found.folded, { same_title: 1 });
  const engineer = found.results.find((r) => r.company === NAME[SELMINA]);
  assert.deepEqual(engineer.same_title.map((o) => o.location).length, 1);
  assert.ok(found.results.filter((r) => r.company === NAME[KVX]).every((r) => !('same_title' in r)));
});

t('where the operator sets a cap, the postings of one position fold by title and do not count against it', async () => {
  const jobs = [...STORES.slice(0, 3), POSITIONS[1]]; // three stores of one position and one other position of the same company
  const found = await search(await open({ db: await collapseDb(jobs, 'both'), searchPerCompany: 2 }));
  assert.equal(count(found, NAME[KVX]), 2, 'two positions, within the cap');
  assert.deepEqual(found.folded, { same_title: 2 }, 'the other two stores are listed under their position, not counted against the cap');
});

t('what is folded by title leaves the list no shorter than it should be: limit counts results, and more is still only another result', async () => {
  const jobs = [...Array.from({ length: 6 }, (_, n) => job(ACME, `https://lim.example/${n}`, '販売スタッフ', `COLLAPSEWORD 販売スタッフ ${n}。\n`, undefined, `第${n}店`)), job(PEVLO, 'https://lim.example/p', '現場監督', 'COLLAPSEWORD 現場監督。\n')];
  const service = await open({ db: await collapseDb(jobs, 'limited') });
  const two = await search(service, { limit: 2 });
  assert.equal(two.results.length, 2, 'the position and the other company\'s posting');
  assert.equal(two.more, false, 'the five others are folded, which is not "more"');
  const one = await search(service, { limit: 1 });
  assert.equal(one.results.length, 1);
  assert.equal(one.more, true, 'the other company\'s posting would have been a result');
});

t('a cap on the results of one company (an operator setting) says at the start which lists lose the postings over it: no page lists them, they are only counted in folded.company_cap; no cap, no warning (review of slices 4 to 6)', async () => {
  const path = await collapseDb();
  const warnings = async (settings) => { const lines = []; await open({ db: path, searchPerCompany: 0, matchPerCompany: 0, ...settings }, { log: (m) => lines.push(m) }); return lines.filter((m) => /^warning:/.test(m)); };
  assert.deepEqual(await warnings({}), [], 'no cap, nothing to warn of');
  const search = await warnings({ searchPerCompany: 3 });
  assert.equal(search.length, 1);
  assert.match(search[0], /^warning: --search-per-company 3 .*search_jobs and filter_jobs/);
  assert.match(search[0], /no page lists them/);
  assert.match(search[0], /folded\.company_cap/);
  assert.doesNotMatch(search[0], /match_resume/);
  const match = await warnings({ matchPerCompany: 2 });
  assert.equal(match.length, 1);
  assert.match(match[0], /^warning: --match-per-company 2 .*match_resume, similar_jobs and search_by_meaning/);
  const both = await warnings({ searchPerCompany: 3, matchPerCompany: 2 });
  assert.equal(both.length, 2);
});

// ---- the collector itself: the order in which postings arrive decides which of two copies is the result, so these are exact -----------------------------------------------
const { createCollector, identityOf } = await import('./collapse.mjs');
const row = (company, title, location, text, n) => ({ hojin_bango: company, final_url: `https://unit.example/${n}`, title, location, text });
const named = (other) => ({ id: other.final_url });
const titled = (other) => ({ id: other.final_url, location: other.location });
const feed = (rows, options = { limit: 10 }) => { const c = createCollector(options); const verdicts = rows.map((r) => c.offer(r, () => ({ url: r.final_url }))); return { verdicts, ...c.finish(named, titled) }; };

test('the collector: a posting of the company and the title of a result is listed under it, whatever the place or the text; a copy of a posting is a copy first', () => {
  const rows = [row('A', '看護師', '横須賀', 't1', 1), row('A', '看護師', '大和', 't2', 2), row('A', '看護師', '横須賀', 't1', 3), row('B', '看護師', '横須賀', 't1', 4), row('B', '看護師', '大和', 't9', 5)];
  const out = feed(rows);
  assert.deepEqual(out.verdicts, ['added', 'same_title', 'same_text', 'same_text', 'added']);
  assert.equal(out.results.length, 2);
  assert.deepEqual(out.results[0].same_title, [{ id: 'https://unit.example/2', location: '大和' }]);
  assert.deepEqual(out.results[0].same_text, [{ id: 'https://unit.example/3' }, { id: 'https://unit.example/4' }], 'a copy at another company is named in same_text');
  assert.deepEqual(out.results[1], { url: 'https://unit.example/5' }, 'company B has this title over another text and place: a result of its own');
  assert.deepEqual(out.folded, { same_text: 2, same_title: 1 });
});

test('the collector: a copy of a posting that was listed by title joins the result that lists it', () => {
  const rows = [row('A', '看護師', '横須賀', 't1', 1), row('A', '看護師', '大和', 't2', 2), row('B', '看護師', '大和', 't2', 3), row('B', '看護師', '横須賀', 't1', 4)];
  const out = feed(rows);
  assert.deepEqual(out.verdicts, ['added', 'same_title', 'same_text', 'same_text']);
  assert.equal(out.results.length, 1, 'both of B\'s postings are copies of what A\'s result holds');
  assert.deepEqual(out.folded, { same_text: 2, same_title: 1 });
});

test('the collector: a result names five at most, the sixth posting of a position is a result of its own and takes the next five; a null title, an empty one and one of blanks are no position; width and case are folded', () => {
  const many = Array.from({ length: 9 }, (_, n) => row('A', '看護師', `place${n}`, `t${n}`, n));
  const out = feed(many);
  assert.deepEqual(out.verdicts, ['added', 'same_title', 'same_title', 'same_title', 'same_title', 'same_title', 'added', 'same_title', 'same_title']);
  assert.deepEqual(out.results.map((r) => r.same_title.length), [5, 2]);
  assert.ok(out.results.every((r) => !('same_title_more' in r)));
  assert.deepEqual(out.folded, { same_title: 7 });
  const none = feed([row('A', null, 'x', 't1', 1), row('A', null, 'y', 't2', 2), row('A', '', 'x', 't3', 3), row('A', '', 'y', 't4', 4), row('A', ' \u3000', 'x', 't5', 5), row('A', ' \u3000', 'y', 't6', 6)]);
  assert.equal(none.results.length, 6);
  assert.equal(none.folded, undefined);
  const wide = feed([row('A', 'ＩＴ Engineer', 'x', 't1', 1), row('A', 'it engineer', 'y', 't2', 2), row('A', ' IT Engineer ', 'z', 't3', 3)]);
  assert.equal(wide.results.length, 1);
  assert.deepEqual(wide.folded, { same_title: 2 });
});

test('the collector: titles are not folded where the caller says so (a call that names one company); the cap and the limit see only results', () => {
  const rows = [row('A', 'N', 'x', 't1', 1), row('A', 'N', 'y', 't2', 2), row('A', 'M', 'x', 't3', 3), row('A', 'K', 'x', 't4', 4), row('B', 'N', 'x', 't5', 5)];
  assert.equal(feed(rows, { limit: 10, sameTitle: false }).results.length, 5);
  const capped = feed(rows, { limit: 10, perCompany: 2 });
  assert.deepEqual(capped.verdicts, ['added', 'same_title', 'added', 'company_cap', 'added']);
  assert.deepEqual(capped.folded, { same_title: 1, company_cap: 1 });
  const cut = feed(rows, { limit: 2 });
  assert.deepEqual(cut.verdicts, ['added', 'same_title', 'added', 'more', 'more'], 'a full list: the next posting that would be a result is more, one of a listed position is not');
  assert.equal(cut.more, true);
  const same = feed([row('A', 'N', 'x', 't1', 1), row('A', 'N', 'y', 't2', 2)], { limit: 1 });
  assert.equal(same.more, false, 'a posting of the position that is listed never makes more');
});

test('the collector: a posting with no text is not a copy of anything, and identityOf says so', () => {
  assert.equal(identityOf({ title: 'a', location: 'b', text: '' }), null);
  assert.equal(identityOf({ title: 'a', location: 'b' }), null);
  assert.notEqual(identityOf({ title: 'a', location: 'b', text: 'c' }), identityOf({ title: 'a', location: 'd', text: 'c' }));
});

test('the collector: the copies of one posting at other companies fill a result five at a time, and the next copy is a result of its own, so that every posting is named once', () => {
  const copies = Array.from({ length: 14 }, (_, n) => row(`company${n}`, '共通の求人', '東京', 'the same text', n)); // 6 + 6 + 2
  const out = feed(copies);
  assert.deepEqual(out.verdicts, ['added', ...Array(5).fill('same_text'), 'added', ...Array(5).fill('same_text'), 'added', 'same_text']);
  assert.deepEqual(out.results.map((r) => r.same_text.length), [5, 5, 1]);
  assert.ok(out.results.every((r) => !('same_text_more' in r)));
  assert.deepEqual(out.folded, { same_text: 11 });
  const seen = out.results.flatMap((r) => [r.url, ...r.same_text.map((o) => o.id)]);
  assert.deepEqual([...seen].sort(), copies.map((c) => c.final_url).sort(), 'every posting once');
});

test('the collector: a result that has five copies of its text and five of its position takes no more of either; the limit and the cap apply to the results that overflow into', () => {
  // the same posting, ten times, at one company: five named as copies, five as places, and the eleventh is a result of its own
  const rows = Array.from({ length: 11 }, (_, n) => row('A', '看護師', '大和', 'one text', n));
  const out = feed(rows);
  assert.deepEqual(out.verdicts, ['added', ...Array(5).fill('same_text'), ...Array(5).fill('same_title')]);
  assert.equal(out.results.length, 1);
  assert.deepEqual([out.results[0].same_text.length, out.results[0].same_title.length], [5, 5]);
  const twelve = feed([...rows, row('A', '看護師', '大和', 'one text', 11)]);
  assert.deepEqual(twelve.verdicts.slice(-1), ['added'], 'the twelfth has no room in the result: it is a result of its own');
  // the limit applies to the overflow: with room for one result the sixth copy is "more"
  const limited = feed(Array.from({ length: 7 }, (_, n) => row(`company${n}`, '共通の求人', '東京', 'the same text', n)), { limit: 1 });
  assert.deepEqual(limited.verdicts, ['added', ...Array(5).fill('same_text'), 'more']);
  assert.equal(limited.more, true);
  // ... and so does the cap on a company: a company that has its share gets no result of its own for the sixth copy of a position
  const capped = feed(Array.from({ length: 7 }, (_, n) => row('A', '看護師', `place${n}`, `t${n}`, n)), { limit: 10, perCompany: 1 });
  assert.deepEqual(capped.verdicts, ['added', ...Array(5).fill('same_title'), 'company_cap']);
  assert.deepEqual(capped.folded, { same_title: 5, company_cap: 1 });
});
