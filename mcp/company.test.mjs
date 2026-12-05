// Run: node --test mcp/company.test.mjs
// get_company: what the data says of one company, with where each fact is from. At the handlers, with and without the search index, over made-up files: the facts of
// company-facts.mjs written by hand (testdb-company.mjs), the postings of the fixture with extracted fields, prefectures, flags and company types. What it must do:
//   - one company: its name and number, its facts by source (each block with the day the data was taken, the day the source's record changed, the page of the source and the credit its terms
//     ask for, each fact with its kind), its type (judged by a machine, with the quote), the counts of its served postings, the questions the data cannot answer, and what is not in this
//     data at all; the representative with the day of the record, unless the operator hides it (and then no business summary that names a person either)
//   - a company with no posting has its facts all the same (the owner decided so; ネルミオ here has none), a file without the facts says so, and several companies give a short list to choose from
//   - the postings are the ones that are served now: public mode, part-time-only, job_exclusions
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';
import { createHarness } from './harness.mjs';
import { jobId } from './ids.mjs';

const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005', NERMIO = '0999000002108';
const GBIZ_CREDIT = '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成';
const SHOKUBA_CREDIT = '出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成';
const url = (n) => FIXTURE_JOBS[n][1];
const [T3, T4, T5, T7, T18, T20, T21, T22, T24, T27] = [2, 3, 4, 16, 17, 19, 20, 21, 23, 26]; // the indexes of the postings of Torumi in FIXTURE_JOBS
const JOBS_OF = (id) => FIXTURE_JOBS.filter((job) => job[0] === id);

const COMPANIES_PLUS = [...COMPANIES, [NERMIO, 'ネルミオ株式会社', 471, 'https://www.nermio.example/', null, null, null]];
const FACTS = [
  { hojin_bango: TORUMI, source: 'gbiz_basic', as_of: '2026-10-09', updated: '2025-07-22', items: { employees: { total: 2980 }, address: { text: '長野県松本市中央9-9-9', postal_code: '390-9999' }, business_summary: { text: '小型の電動車の製造と販売。', truncated: false } } },
  { hojin_bango: TORUMI, source: 'shokuba', as_of: '2026-10-07', updated: '2026-03-09', items: { tenure: [{ scope: '正社員', all: 9.6 }], paid_leave: [{ scope: '全体', percent: 31.8 }] } },
  { hojin_bango: TORUMI, source: 'leader', as_of: '2026-10-15', updated: '2018-02-20', items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } },
  { hojin_bango: NERMIO, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { employees: { total: 471 }, address: { text: '東京都杉並区高円寺南9-9-9' }, business_summary: { text: '帳票ソフトの開発。\n代表取締役　架空　花子' } } },
  { hojin_bango: SELMINA, source: 'gbiz_basic', as_of: '2026-10-09', updated: '2026-02-17', items: { address: { text: '東京都江戸川区船堀9-9-9' } } },
];
const FIELDS = { [url(T3)]: ['regular'], [url(T4)]: ['regular'], [url(T5)]: ['regular', 'contract'], [url(T22)]: ['part_time'] }; // T22 offers part-time work only: not served
const LAYER4 = {
  [url(T3)]: { salary_period: 'month', salary_min_jpy: 260000, salary_max_jpy: 350000, remote: 'hybrid', monthly_overtime_hours: 24, fixed_overtime_hours: 45, required_experience_years: 2 },
  [url(T4)]: { salary_period: 'month', salary_min_jpy: 430000, remote: 'onsite', required_experience_years: 8 },
  [url(T5)]: { salary_period: 'year', salary_min_jpy: 5200000, salary_max_jpy: 7100000, remote: 'full', monthly_overtime_hours: 0 },
  [url(T18)]: {}, // looked at, and states nothing
};
const PLACES = { [url(T3)]: { prefectures: ['長野県', '東京都'] }, [url(T4)]: { prefectures: ['東京都'] }, [url(T5)]: { prefectures: ['東京都'] } };
const TAGS = { [TORUMI]: ['product', 'staffing'], [SELMINA]: ['si_contract', null] };
const ALIASES = [[TORUMI, 'トルミジドウシャ', 'kana'], [TORUMI, 'TORUMI MOTOR CORPORATION', 'name_en'], [TORUMI, 'torumi', 'site']];
const FLAGS = { [url(T3)]: { new_grad: 'new_grad' } };

const made = async (name, extra = {}) => (await makeFixtureDb(join(tmp.dir, name), { companies: COMPANIES_PLUS, fields: FIELDS, layer4: LAYER4, places: PLACES, companyTags: TAGS, aliases: ALIASES, flags: FLAGS, companyFacts: FACTS, ...extra })).path;
const sheet = async (service, company) => json(await call(service, 'get_company', { company }));

t('one company: who it is, its facts by source with the day, the page and the credit of each, its type with the quote, and what is not known', async () => {
  const service = await open({ db: await made('one') });
  const found = await sheet(service, 'トルミ');
  assert.deepEqual(found.company, { name: 'トルミ自動車株式会社', hojin_bango: TORUMI, site_url: 'https://torumi.example/' }, 'the name, the number and the site: the readings and the English name are gBizINFO values, and the credit goes with the facts');
  assert.equal((await sheet(service, 'TORUMI MOTOR')).company.hojin_bango, TORUMI, 'the company is found as the company argument finds it: by an English name as well');
  assert.equal((await sheet(service, TORUMI)).company.name, 'トルミ自動車株式会社', 'and by its 13-digit number');
  assert.deepEqual(found.facts.map((block) => block.source), ['gbiz_basic', 'shokuba', 'leader'], 'in the order of the sources');
  assert.deepEqual(found.facts[0], {
    source: 'gbiz_basic', name: 'gBizINFO', section: '基本情報', kind: 'reported', url: `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${TORUMI}`, as_of: '2026-10-09', updated: '2025-07-22', credit: GBIZ_CREDIT,
    items: {
      employees: { label: '従業員数', kind: 'reported', value: { total: 2980 } },
      address: { label: '所在地（登記）', kind: 'registry', value: { text: '長野県松本市中央9-9-9', postal_code: '390-9999' } },
      business_summary: { label: '事業概要（企業自身の記述）', kind: 'self-description', value: { text: '小型の電動車の製造と販売。', truncated: false } },
    },
  });
  assert.equal(found.facts[1].credit, SHOKUBA_CREDIT);
  assert.equal(found.facts[1].updated, '2026-03-09');
  assert.deepEqual(Object.keys(found.fact_kinds).sort(), ['registry', 'reported', 'self-description', 'statutory disclosure']);
  assert.deepEqual(found.company_type, { tag: 'product', secondary: 'staffing', evidence: 'a quote of the input', judged_by: 'machine', model: 'fixture', date: '2026-10-10' });
  assert.deepEqual(found.unknowns.map((u) => u.topic), ['women_managers', 'pay_gap', 'turnover'], 'tenure, paid leave, pay, overtime and remote work are answered by the facts and the postings');
  assert.deepEqual(found.not_in_this_data.map((entry) => entry.topic), ['finances', 'news_ir', 'reviews', 'team']);
  assert.equal('facts_note' in found, false);
});

t('the representative is shown with the day the record was updated, from a record of 2018 as from one of today, and with the credit of gBizINFO and the caution that goes with the name', async () => {
  const service = await open({ db: await made('leader') });
  const leader = (await sheet(service, 'トルミ')).facts.find((block) => block.source === 'leader');
  assert.equal(leader.updated, '2018-02-20');
  assert.equal(leader.as_of, '2026-10-15');
  assert.equal(leader.credit, GBIZ_CREDIT);
  assert.deepEqual(leader.items.representative.value, { title: '代表取締役社長', name: '見本 太郎' });
  assert.match(leader.items.representative.note, /updated.*古い場合/);
});

t('the representative of a record that is 3 years old or more is called outdated in the answer, by the day of the server (its clock is the one that valid_through uses); one that was updated lately is not', async () => {
  const at = (iso) => () => new Date(iso);
  const recent = [...FACTS, { hojin_bango: SELMINA, source: 'leader', as_of: '2026-10-15', updated: '2026-02-17', items: { representative: { title: '代表取締役', name: '架空 次郎' } } }];
  const path = await made('outdated', { companyFacts: recent });
  const service = await open({ db: path }, { now: at('2026-10-17T03:00:00Z') });
  const torumi = (await sheet(service, 'トルミ')).facts.find((block) => block.source === 'leader').items.representative;
  assert.match(torumi.outdated, /^gBizINFOのこの記録は2018-02-20（8年前）から更新されていない。/);
  assert.match(torumi.note, /updated.*古い場合/, 'beside the caution every representative has');
  const selmina = (await sheet(service, 'セルミナ')).facts.find((block) => block.source === 'leader').items.representative;
  assert.ok(!('outdated' in selmina), 'updated on 2026-02-17');
  // the same file a few years on: the record of 2026 has aged
  const later = await open({ db: path }, { now: at('2029-02-18T03:00:00Z') });
  assert.match((await sheet(later, 'セルミナ')).facts.find((block) => block.source === 'leader').items.representative.outdated, /（3年前）/);
  // the day is the one of Japan: 15:30 UTC of the 16th of February 2029 is already the 17th
  const edge = await open({ db: path }, { now: at('2029-02-16T15:30:00Z') });
  assert.match((await sheet(edge, 'セルミナ')).facts.find((block) => block.source === 'leader').items.representative.outdated, /（3年前）/);
  const before = await open({ db: path }, { now: at('2029-02-16T14:30:00Z') });
  assert.ok(!('outdated' in (await sheet(before, 'セルミナ')).facts.find((block) => block.source === 'leader').items.representative));
});

t('with --leaders hide there is no representative in the answer, and no business summary that names a person (the rest of the block stays); the answer says nothing of what it hides', async () => {
  const service = await open({ db: await made('hide'), leaders: 'hide' });
  const torumi = await sheet(service, 'トルミ');
  assert.deepEqual(torumi.facts.map((block) => block.source), ['gbiz_basic', 'shokuba']);
  assert.ok(!JSON.stringify(torumi).includes('見本'), 'no name of a person');
  const nermio = await sheet(service, 'ネルミオ');
  assert.deepEqual(Object.keys(nermio.facts[0].items), ['employees', 'address'], 'the summary that names 架空 goes, the employees and the address stay');
  assert.ok(!text(await call(service, 'get_company', { company: 'ネルミオ' })).includes('架空'));
  const shown = await sheet(await open({ db: await made('shown') }), 'ネルミオ');
  assert.deepEqual(Object.keys(shown.facts[0].items), ['employees', 'address', 'business_summary'], 'by default the summary is as the company wrote it');
});

t('the postings are those that are served now, counted: what they offer, where, the pay with n, the overtime, the years, the dates, and the ids of the newest', async () => {
  const service = await open({ db: await made('postings') });
  const { postings } = await sheet(service, 'トルミ');
  assert.equal(postings.served, 9, 'ten postings, and T22 offers part-time work only');
  assert.equal(postings.processed, 4);
  assert.deepEqual(postings.employment, { regular: 3, contract: 1, not_stated: 6 });
  assert.deepEqual(postings.prefectures, [{ name: '東京都', n: 3 }, { name: '長野県', n: 1 }]);
  assert.deepEqual(postings.remote, { n: 3, full: 1, hybrid: 1, onsite: 1 });
  assert.deepEqual(postings.pay, {
    month: { n: 2, bottom: { min: 260000, median: 345000, max: 430000 }, top: { median: 390000 } },
    year: { n: 1, bottom: { min: 5200000, median: 5200000, max: 5200000 }, top: { median: 7100000 } },
    not_stated: 1,
  });
  assert.deepEqual(postings.overtime, { average: { n: 2, median: 12 }, fixed: { n: 1, median: 45 }, not_stated: 2 });
  assert.deepEqual(postings.experience_years, { n: 2, min: 2, median: 5, max: 8 });
  assert.equal(postings.new_grad, 1);
  assert.deepEqual(postings.date_posted, { n: 3, from: '2026-07-01', to: '2026-08-20' });
  assert.deepEqual(postings.collected, { from: '2026-10-10', to: '2026-10-10' });
  assert.deepEqual(postings.recent, [T4, T3, T5, T18, T20].map((n) => jobId(TORUMI, url(n))), 'the newest by the day posted; those with no day after them, by address');
  assert.match(postings.note, /not statistics of the company/);
  for (const id of postings.recent) assert.equal(json(await call(service, 'get_job', { id })).id, id, 'each id is one that get_job reads');
});

t('postings that are not served are not counted: the restricted ones in public mode, the ones the operator excluded (job_exclusions), the part-time-only ones', async () => {
  const path = await made('served', { exclusions: [[SELMINA, url(6)]] });
  const total = JOBS_OF(SELMINA).length;
  const restricted = JOBS_OF(SELMINA).filter((job) => job[8]?.ai_restricted).length;
  assert.equal(restricted, 1);
  const shown = await open({ db: path });
  assert.equal((await sheet(shown, 'セルミナ')).postings.served, total - 1, 'one posting is excluded');
  const publicMode = await open({ db: path, aiRestricted: 'exclude' });
  assert.equal((await sheet(publicMode, 'セルミナ')).postings.served, total - 1 - restricted, 'and in public mode the restricted one is not counted either');
  const withParts = await open({ db: path, partTimeOnly: 'show' });
  assert.equal((await sheet(withParts, 'トルミ')).postings.served, 10, 'the part-time-only posting is counted when the operator serves it');
  // a careers page that lists several openings is served, and is not a posting: it is told apart, and it is in no count
  const acme = JOBS_OF(ACME), lists = acme.filter((job) => job[8]?.page_type === 'jd_list').length;
  assert.equal(lists, 1);
  const { postings } = await sheet(shown, 'Acme');
  assert.equal(postings.served, acme.length - lists);
  assert.equal(postings.list_pages, 1);
});

t('a company with no posting has its facts all the same (the data holds them for every company), and a count of 0', async () => {
  const service = await open({ db: await made('nopostings') });
  const found = await sheet(service, 'ネルミオ');
  assert.deepEqual(found.company, { name: 'ネルミオ株式会社', hojin_bango: NERMIO, site_url: 'https://www.nermio.example/' });
  assert.equal(found.facts[0].items.employees.value.total, 471);
  assert.deepEqual(found.postings, { served: 0 });
  assert.ok(found.unknowns.some((u) => u.topic === 'salary') && found.unknowns.some((u) => u.topic === 'remote'), 'with no posting, nothing is known of the pay or remote work');
  assert.ok(!('company_type' in found), 'a company nobody judged has no type');
  assert.equal(json(await call(service, 'get_company', { company: NERMIO })).company.name, 'ネルミオ株式会社', 'by the 13-digit number as well');
});

t('a file without the facts says so instead of an empty sheet: no blocks, why, and every question the facts would have answered', async () => {
  const service = await open({ db: await made('nofacts', { companyFacts: undefined }) });
  const found = await sheet(service, 'トルミ');
  assert.deepEqual(found.facts, []);
  assert.ok(!('fact_kinds' in found), 'no facts, no kinds to explain');
  assert.match(found.facts_note, /no company facts in this file/i);
  assert.match(found.facts_note, /build-company-facts\.mjs/);
  assert.ok(found.unknowns.some((u) => u.topic === 'tenure') && found.unknowns.some((u) => u.topic === 'paid_leave'));
  assert.equal(found.postings.served, 9, 'the postings are told all the same');
  assert.equal(found.company.name, 'トルミ自動車株式会社');
  // a company that the facts do not know is told as such
  const known = await open({ db: await made('nofacts-for-one') });
  const none = await sheet(known, 'KVX情報');
  assert.deepEqual(none.facts, []);
  assert.match(none.facts_note, /no facts for this company/i);
});

t('a table of facts made by other rules is not used, and the answer says why', async () => {
  const service = await open({ db: await made('oldfacts', { companyFacts: { rows: FACTS, version: 1 } }) });
  const found = await sheet(service, 'トルミ');
  assert.deepEqual(found.facts, []);
  assert.match(found.facts_note, /version 1/);
});

t('several companies fit the text: the ten with the most served postings are listed, with their numbers, size, prefecture and type, and how many there were', async () => {
  const names = Array.from({ length: 13 }, (_, k) => k + 1);
  const numberOf = (k) => `0999000002${200 + k}`; // 0999000002201 to 0999000002213, made up as every corporate number of the tree is
  const companies = names.map((k) => [numberOf(k), `ミナモ商事${k}株式会社`, 560 + k, null, null, null, null]);
  const jobs = names.flatMap((k) => Array.from({ length: k % 4 }, (_, m) => [numberOf(k), `https://minamo.example/${k}/${m}`, 'html', `ミナモの仕事${k}-${m}`, '東京都', '正社員', null, `ミナモ商事${k}の求人 ${m}\n`]));
  jobs.push(['0999000002204', 'https://minamo.example/4/list', 'html', '採用情報', null, null, null, '募集職種一覧\n', { page_type: 'jd_list' }]); // company 4 has a careers page and no posting: it counts none
  const facts = [{ hojin_bango: '0999000002211', source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { address: { text: '〒537-9999 大阪府大阪市東成区中本9-9-9' } } }];
  const path = (await makeFixtureDb(join(tmp.dir, 'candidates'), { companies, jobs, companyTags: { ['0999000002211']: ['staffing', null] }, companyFacts: facts })).path;
  const service = await open({ db: path });
  const found = await sheet(service, 'ミナモ商事');
  assert.equal(found.matches, 13);
  assert.equal(found.more, true);
  assert.equal(found.candidates.length, 10);
  assert.deepEqual(found.candidates.map((c) => c.name), [11, 7, 3, 10, 6, 2, 13, 9, 5, 1].map((k) => `ミナモ商事${k}株式会社`), 'three postings first, the larger company first among equals');
  assert.deepEqual(found.candidates[0], { name: 'ミナモ商事11株式会社', hojin_bango: '0999000002211', postings: 3, employees: 571, prefecture: '大阪府', type: 'staffing', matched_by: 'part_of_name' });
  assert.deepEqual(found.candidates[1], { name: 'ミナモ商事7株式会社', hojin_bango: '0999000002207', postings: 3, employees: 567, matched_by: 'part_of_name' }, 'no address and no type: no key; the text is a part of each name, and each says so');
  assert.match(found.hint, /None of them is named exactly "ミナモ商事": it is a part of each name\./);
  assert.equal(found.credit, GBIZ_CREDIT, 'the employee counts and the prefecture are gBizINFO values: one credit line for the whole list');
  assert.match(found.hint, /13 companies/);
  assert.ok(!('facts' in found) && !('postings' in found), 'a list to choose from has no sheet');
  assert.equal(json(await call(service, 'get_company', { company: found.candidates[1].hojin_bango })).company.name, 'ミナモ商事7株式会社', 'the number picks one');
});

t('get_job carries the credit of gBizINFO once when the company it shows has an employee count, and none when the company shows no gBizINFO value; the answer of a removed posting, which shows none, has none', async () => {
  const noCount = ['0999000002107', '人数なし株式会社', null, null, null, null, null];
  const jobs = [[noCount[0], 'https://nocount.example/1', 'html', '求人', '東京都', '正社員', null, '本文\n']];
  const path = (await makeFixtureDb(join(tmp.dir, 'credit'), { companies: [...COMPANIES, noCount], jobs: [...FIXTURE_JOBS, ...jobs], exclusions: [[PEVLO, FIXTURE_JOBS[1][1], 'bot_blocked']] })).path;
  const service = await open({ db: path });
  const withCount = json(await call(service, 'get_job', { id: jobId(PEVLO, FIXTURE_JOBS[0][1]) }));
  assert.equal(withCount.company.employees, 548);
  assert.equal(withCount.credit, GBIZ_CREDIT);
  const without = json(await call(service, 'get_job', { id: jobId(noCount[0], 'https://nocount.example/1') }));
  assert.ok(!('employees' in without.company));
  assert.ok(!('credit' in without), 'no gBizINFO value, no credit');
  assert.ok(!('credit' in json(await call(service, 'get_job', { id: jobId(PEVLO, FIXTURE_JOBS[1][1]) }))), 'a removed posting shows the name and the link of the company, no figure');
});

t('no company fits: no_company, with what to try; more than 100: too_many_companies', async () => {
  const service = await open({ db: await made('none') });
  const none = await call(service, 'get_company', { company: 'ありえない名前の会社' });
  assert.equal(none.isError, true);
  assert.equal(errorKindOf(none), 'no_company');
  assert.match(text(none), /^No company in jobContext is called "ありえない名前の会社"/);
  const wrongNumber = await call(service, 'get_company', { company: '0999000002109' });
  assert.equal(errorKindOf(wrongNumber), 'no_company');
  const companies = Array.from({ length: 101 }, (_, k) => [`099900000${7001 + k}`, `ヤマト商店${k}株式会社`, null, null, null, null, null]); // 0999000007001 to 0999000007101
  const many = await open({ db: (await makeFixtureDb(join(tmp.dir, 'many'), { companies, jobs: [], withVectors: false })).path });
  const refused = await call(many, 'get_company', { company: 'ヤマト商店' });
  assert.equal(errorKindOf(refused), 'too_many_companies');
  assert.match(text(refused), /101 companies match/);
});

t('the arguments are bounded: the company is required and at most 100 characters, and nothing else is taken', async () => {
  const service = await open({ db: await made('args') });
  assert.equal((await call(service, 'get_company', {})).isError, true);
  assert.equal((await call(service, 'get_company', { company: '' })).isError, true);
  assert.equal((await call(service, 'get_company', { company: 'あ'.repeat(101) })).isError, true);
  assert.equal((await call(service, 'get_company', { company: 'トルミ', filter: {} })).isError, true, 'strict');
  const direct = await service.tools.get_company.handler({ company: 'あ'.repeat(101) });
  assert.equal(direct.isError, true, 'the handler checks its own arguments too');
  assert.deepEqual(service.tools.get_company.annotations, { title: 'Get a company', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, 'the title is said in the annotations too, and the four hints are as they were');
});

// ---- a review found that the quote of the company type is a text of the company too ------------------------------------------------------------------------------------------------
t('the quote that a model gave for the type of a company is shown as it is while the representatives are shown, and left out when they are hidden if it names a person (as a business summary is); a quote that names none stays, and so does everything else of the type', async () => {
  const path = await made('quote-names');
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE company_tags SET evidence = ? WHERE hojin_bango = ?').run('小型の電動車の製造と販売。代表取締役　試験　一郎', TORUMI);
  rw.prepare('UPDATE company_tags SET evidence = ? WHERE hojin_bango = ?').run('業務ソフトの受託開発。代表的な取引先は地方の小売業。', SELMINA); // words that only look like a title
  rw.close();
  const shown = await open({ db: path });
  assert.equal((await sheet(shown, 'トルミ')).company_type.evidence, '小型の電動車の製造と販売。代表取締役　試験　一郎', 'by default the quote is as the model gave it');
  const hidden = await open({ db: path, leaders: 'hide' });
  const torumi = await sheet(hidden, 'トルミ');
  assert.deepEqual(torumi.company_type, { tag: 'product', secondary: 'staffing', judged_by: 'machine', model: 'fixture', date: '2026-10-10' }, 'the type, the model and the day stay; the quote that names a person goes');
  assert.ok(!text(await call(hidden, 'get_company', { company: 'トルミ' })).includes('試験'), 'no name of a person in an answer of a server that hides them');
  assert.equal((await sheet(hidden, 'セルミナ')).company_type.evidence, '業務ソフトの受託開発。代表的な取引先は地方の小売業。', 'words that are not a person stay');
});
