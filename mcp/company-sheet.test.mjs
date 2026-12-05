// Run: node --test mcp/company-sheet.test.mjs
// company-sheet.mjs: what get_company says of one company, made from what the file holds, as pure functions of plain values. The facts of a company (company-facts.mjs) with their source, their
// dates, their kind and the credit the terms ask for; the postings of the company that are served, counted (the pay, the overtime, the places, the dates, with n for every figure); the
// questions that the data cannot answer (unknowns), and the topics that are not in this data at all. The expected values are written out by hand from the made-up rows below, not worked out
// the way the module works them out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobId } from './ids.mjs';

const sheet = await import('./company-sheet.mjs');
const { NOT_IN_THIS_DATA, candidatesOf, factsSheet, postingsSheet, prefectureOfAddress, unknownsOf } = sheet;
const { FACT_KINDS, FACT_SOURCES } = await import('./company-facts.mjs');

const ID = '0999000002001';
const GBIZ_CREDIT = '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成';
const SHOKUBA_CREDIT = '出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成';
const HAS_JAPANESE = /[぀-ヿ一-鿿]/;

// ---- the facts ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const BLOCKS = [
  { source: 'gbiz_basic', as_of: '2026-10-09', updated: '2025-07-22', items: { employees: { total: 548 }, address: { text: '東京都練馬区豊玉北9-9-9', postal_code: '176-9999' }, business_summary: { text: '住宅の改修工事を請け負う。', truncated: false } } },
  { source: 'shokuba', as_of: '2026-10-07', updated: '2026-04-23', items: { tenure: [{ scope: '正社員', all: 14.2 }], certifications: [{ name: 'えるぼし', level: '2段階目' }] } },
  { source: 'leader', as_of: '2026-10-15', updated: '2018-02-20', items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } },
];

test('every block of facts is shown with where it is from, the day it was taken and the day the source says the record changed, the page of the source for this company and the credit its terms ask for', () => {
  const { facts } = factsSheet(BLOCKS, ID);
  assert.deepEqual(facts.map((block) => block.source), ['gbiz_basic', 'shokuba', 'leader'], 'in the order given (the reader orders them)');
  assert.deepEqual(facts[0], {
    source: 'gbiz_basic', name: 'gBizINFO', section: '基本情報', kind: 'reported', url: `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${ID}`, as_of: '2026-10-09', updated: '2025-07-22', credit: GBIZ_CREDIT,
    items: {
      employees: { label: '従業員数', kind: 'reported', value: { total: 548 } },
      address: { label: '所在地（登記）', kind: 'registry', value: { text: '東京都練馬区豊玉北9-9-9', postal_code: '176-9999' } },
      business_summary: { label: '事業概要（企業自身の記述）', kind: 'self-description', value: { text: '住宅の改修工事を請け負う。', truncated: false } },
    },
  });
  assert.deepEqual(facts[1], {
    source: 'shokuba', name: '職場情報総合サイト（しょくばらぼ）', kind: 'statutory disclosure', url: 'https://shokuba.mhlw.go.jp/', as_of: '2026-10-07', updated: '2026-04-23', credit: SHOKUBA_CREDIT,
    items: {
      tenure: { label: '平均継続勤務年数', kind: 'statutory disclosure', value: [{ scope: '正社員', all: 14.2 }] },
      certifications: { label: '認定・届出・表彰', kind: 'certification', value: [{ name: 'えるぼし', level: '2段階目' }] },
    },
  });
  for (const block of facts) {
    assert.ok(block.credit.length > 10 && block.as_of && block.url && block.name, `${block.source} carries its source, its day, its page and its credit`);
    for (const [id, item] of Object.entries(block.items)) assert.ok(item.label && item.kind, `${id} has a label and a kind`);
  }
});

test('the representative is shown with the day the record was updated (1,628 of them are from 2018) and the caution that goes with it; a record with no update day says so instead of leaving it out', () => {
  const { facts } = factsSheet(BLOCKS, ID);
  const leader = facts.find((block) => block.source === 'leader');
  assert.equal(leader.updated, '2018-02-20');
  assert.deepEqual(leader.items.representative, {
    label: '代表者', kind: 'reported', value: { title: '代表取締役社長', name: '見本 太郎' },
    note: 'gBizINFOの記録が最後に更新された日（updated）が古い場合、現在の代表者と異なることがある',
  });
  assert.equal(leader.credit, GBIZ_CREDIT, 'the credit goes with the representative too');
  const undated = factsSheet([{ source: 'leader', as_of: '2026-10-15', updated: null, items: { representative: { name: '見本 太郎' } } }], ID).facts[0];
  assert.equal(undated.updated, null, 'no update day is null, not a missing key: the reader must not take the record for a fresh one');
  assert.ok('updated' in undated);
  const unsaid = factsSheet([{ source: 'leader', items: { representative: { name: '見本 太郎' } } }], ID).facts[0];
  assert.equal(unsaid.updated, null, 'a block that does not carry the key at all is the same');
  assert.equal(unsaid.as_of, null);
});

test('a representative whose record was last updated 3 years ago or more says so in so many words, with the day and the number of years (67% of the 4,859 are that old), beyond the caution every representative carries; a younger record, one with no day, and a call that gives no day do not', () => {
  const leader = (updated) => [{ source: 'leader', as_of: '2026-10-15', updated, items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } }];
  const item = (updated, today) => factsSheet(leader(updated), ID, today === undefined ? undefined : { today }).facts[0].items.representative;
  const old = item('2018-02-20', '2026-10-17');
  assert.equal(old.outdated, 'gBizINFOのこの記録は2018-02-20（8年前）から更新されていない。現在の代表者とは限らないので、「gBizINFOの記録では」と更新日を添えて伝え、現在の代表者として断定しないこと');
  assert.equal(old.note, 'gBizINFOの記録が最後に更新された日（updated）が古い場合、現在の代表者と異なることがある', 'and the caution is still there');
  assert.deepEqual(old.value, { title: '代表取締役社長', name: '見本 太郎' });
  // the edge: three whole years (the same day of the month, three years before) is old; a day less is not
  assert.match(item('2023-10-17', '2026-10-17').outdated, /（3年前）/);
  assert.ok(!('outdated' in item('2023-10-18', '2026-10-17')), 'two years and 364 days');
  assert.match(item('2023-02-28', '2026-02-28').outdated, /（3年前）/);
  assert.ok(!('outdated' in item('2023-03-01', '2026-02-28')));
  assert.match(item('2016-02-29', '2026-02-28').outdated, /（9年前）/, 'a record of the 29th of February has not had its tenth year on the 28th');
  assert.ok(!('outdated' in item('2026-02-17', '2026-10-17')), 'a record of this year');
  assert.ok(!('outdated' in item(null, '2026-10-17')), 'no day: the day is null, as before, and nothing is made up of it');
  assert.ok(!('outdated' in item('2018-02-20')), 'the function has no clock: without a day to compare with it says nothing more');
  assert.ok(!('outdated' in item('2018-02-20', undefined)));
  assert.ok(!('outdated' in item('not a day', '2026-10-17')), 'a day that is none');
  assert.ok(!('outdated' in item('2030-01-01', '2026-10-17')), 'a day in the future is not old');
  // it is a thing of the representative: no other fact of an old block is called outdated
  const other = factsSheet([{ source: 'gbiz_basic', as_of: '2026-10-09', updated: '2018-02-20', items: { employees: { total: 24 } } }], ID, { today: '2026-10-17' }).facts[0];
  assert.ok(!('outdated' in other.items.employees));
});

test('a fact that has a caution of its own carries it (the men and women of gBizINFO need not add up to the total), and the kinds that appear are explained once, in words, with none that does not', () => {
  const { facts, fact_kinds } = factsSheet([{ source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { employees: { total: 140 }, employees_by_sex: { men: 58, women: 33 } } }], ID);
  assert.equal(facts[0].items.employees_by_sex.note, '男女別の人数は gBizINFO の別の項目で、従業員数の合計と一致しないことがある');
  assert.ok(!('note' in facts[0].items.employees), 'a fact with no caution has no note');
  assert.deepEqual(fact_kinds, { reported: FACT_KINDS.reported }, 'only the kinds that are used');
  assert.deepEqual(Object.keys(factsSheet(BLOCKS, ID).fact_kinds).sort(), ['certification', 'registry', 'reported', 'self-description', 'statutory disclosure']);
  for (const text of Object.values(factsSheet(BLOCKS, ID).fact_kinds)) assert.match(text, HAS_JAPANESE);
});

test('a company with no blocks has no facts and no kinds; every source of company-facts.mjs has the credit it is shown with', () => {
  assert.deepEqual(factsSheet([], ID), { facts: [], fact_kinds: {} });
  for (const [source, info] of Object.entries(FACT_SOURCES)) {
    const shown = factsSheet([{ source, as_of: '2026-10-09', updated: null, items: {} }], ID).facts[0];
    assert.equal(shown.credit, info.credit, source);
    assert.equal(shown.url, info.url(ID), source);
  }
});

// ---- the postings -------------------------------------------------------------------------------------------------------------------------------------------------------------------
const URL_OF = (name) => `https://sheet.example/${name}`;
const POSTING = (name, extra) => ({ hojin_bango: ID, final_url: URL_OF(name), page_type: 'jd', types: [], processed: true, date_posted: null, fetched_at: '2026-10-10T03:00:00.000Z', prefectures: [],
  remote: 'unspecified', salary_period: 'unspecified', salary_min_jpy: null, salary_max_jpy: null, monthly_overtime_hours: null, fixed_overtime_hours: null, required_experience_years: null, new_grad: null, ...extra });
const ROWS = [
  POSTING('a1', { types: ['regular'], prefectures: ['東京都', '大阪府'], remote: 'hybrid', salary_period: 'month', salary_min_jpy: 300000, salary_max_jpy: 400000, monthly_overtime_hours: 20, fixed_overtime_hours: 30, required_experience_years: 3, date_posted: '2026-09-01' }),
  POSTING('a2', { types: ['regular', 'contract'], prefectures: ['東京都'], remote: 'onsite', salary_period: 'month', salary_min_jpy: 250000, date_posted: '2026-09-05' }),
  POSTING('a3', { types: ['contract'], prefectures: ['愛知県'], salary_period: 'year', salary_min_jpy: 5000000, salary_max_jpy: 7000000, monthly_overtime_hours: 0, required_experience_years: 5, date_posted: '2027-01-01', fetched_at: '2026-10-01T03:00:00.000Z' }), // posted after the day it was fetched: no date
  POSTING('a4', { types: ['regular'], prefectures: ['東京都'], remote: 'full', salary_period: 'hour', salary_min_jpy: 1500, fixed_overtime_hours: 45, required_experience_years: 0, date_posted: '2026-09-20', fetched_at: '2026-10-12T03:00:00.000Z' }),
  POSTING('a5', { prefectures: [], date_posted: '2026-07-01', fetched_at: '2026-10-12T03:00:00.000Z' }),
  POSTING('a6', { types: ['regular'], processed: false, salary_period: null, remote: null, monthly_overtime_hours: 99, new_grad: 'new_grad', date_posted: '2026-08-01', fetched_at: '2026-10-05T03:00:00.000Z' }), // nobody read its fields, but the overtime is read by rules from the text of every posting: not told
  POSTING('list', { page_type: 'jd_list', processed: false, salary_period: null, remote: null, fetched_at: '2026-10-01T03:00:00.000Z' }),
];
const HAVE = { employment: true, extracted: true, overtime: true, experience: true, places: true, flags: true };

test('the postings of a company, counted: how many are served, what they offer and where, the pay by the month and the year with n, the overtime, the years asked, the dates and the newest ids', () => {
  const postings = postingsSheet(ROWS, HAVE);
  assert.equal(postings.served, 6, 'a careers page that lists several openings is not a posting');
  assert.equal(postings.list_pages, 1);
  assert.deepEqual(postings.list_page_ids, [jobId(ID, URL_OF('list'))], 'and the page is named, so that get_job can read it');
  assert.equal(postings.processed, 5, 'the postings a model read the fields of');
  assert.deepEqual(postings.employment, { regular: 4, contract: 2, not_stated: 1 }, 'a posting that offers two types is in both');
  assert.deepEqual(postings.prefectures, [{ name: '東京都', n: 3 }, { name: '愛知県', n: 1 }, { name: '大阪府', n: 1 }], 'the most postings first, ties in the order of the country from the north (愛知 comes before 大阪 in the list of prefectures.mjs)');
  assert.deepEqual(postings.remote, { n: 3, full: 1, hybrid: 1, onsite: 1 }, 'of the postings that state it');
  assert.deepEqual(postings.pay, {
    month: { n: 2, bottom: { min: 250000, median: 275000, max: 300000 }, top: { median: 325000 } },
    year: { n: 1, bottom: { min: 5000000, median: 5000000, max: 5000000 }, top: { median: 7000000 } },
    other_period: 1, not_stated: 1,
  });
  assert.deepEqual(postings.overtime, { average: { n: 2, median: 10 }, fixed: { n: 2, median: 38 }, not_stated: 2 });
  assert.deepEqual(postings.experience_years, { n: 3, min: 0, median: 3, max: 5 });
  assert.equal(postings.new_grad, 1);
  assert.deepEqual(postings.date_posted, { n: 5, from: '2026-07-01', to: '2026-09-20' });
  assert.deepEqual(postings.collected, { from: '2026-10-01', to: '2026-10-12' });
  assert.deepEqual(postings.recent, ['a4', 'a2', 'a1', 'a6', 'a5'].map((name) => jobId(ID, URL_OF(name))), 'newest first by the day posted, those without a day after');
  assert.ok(postings.note.length > 20 && /not .*(statistics|company)/i.test(postings.note), 'it says that these are figures of postings, not of the company');
});

test('what a posting does not state is counted as not stated and never as a figure: pay by the hour or the day is told apart, a posting nobody processed is in no share, and a zero is a zero only when the posting says so', () => {
  const rows = [
    POSTING('p1', { salary_period: 'day', salary_min_jpy: 12000 }),
    POSTING('p2', {}),
    POSTING('p3', { monthly_overtime_hours: 0 }),
    POSTING('p4', { processed: false, salary_period: null, remote: null }),
  ];
  const postings = postingsSheet(rows, HAVE);
  assert.equal(postings.served, 4);
  assert.equal(postings.processed, 3);
  assert.deepEqual(postings.pay, { other_period: 1, not_stated: 2 }, 'no period by the month or the year: only what is true of the three that were read');
  assert.deepEqual(postings.overtime, { average: { n: 1, median: 0 }, not_stated: 2 }, 'a stated 0 is a figure; nothing stated for the others');
  assert.ok(!('remote' in postings), 'no posting states remote work: no figure');
  assert.ok(!('experience_years' in postings));
  assert.ok(!('new_grad' in postings), 'no posting is aimed at new graduates: the key is left out');
});

test('a file that lacks a part of the data says nothing of it: no employment types, no extracted fields, no prefectures, no flags, no overtime or experience column', () => {
  const bare = postingsSheet(ROWS, { employment: false, extracted: false, overtime: false, experience: false, places: false, flags: false });
  assert.deepEqual(Object.keys(bare).sort(), ['collected', 'date_posted', 'list_page_ids', 'list_pages', 'note', 'recent', 'served']);
  const older = postingsSheet(ROWS, { ...HAVE, overtime: false, experience: false });
  assert.ok(!('average' in older.overtime) && !('experience_years' in older), 'a column that came later is not made up');
  assert.deepEqual(older.overtime.fixed, { n: 2, median: 38 }, 'the fixed overtime is a column of the first extraction and is told');
  assert.equal(older.overtime.not_stated, 3, 'without the average, a posting that states no fixed overtime states none that is known');
  assert.ok('pay' in older && 'remote' in older);
});

test('a company with no served posting has served: 0 and nothing else to count', () => {
  assert.deepEqual(postingsSheet([], HAVE), { served: 0 });
  assert.deepEqual(postingsSheet([POSTING('list', { page_type: 'jd_list' })], HAVE), { served: 0, list_pages: 1, list_page_ids: [jobId(ID, URL_OF('list'))] });
  const many = Array.from({ length: 13 }, (_, n) => POSTING(`list-${String(n).padStart(2, '0')}`, { page_type: 'jd_list' }));
  const crowded = postingsSheet(many, HAVE);
  assert.equal(crowded.list_pages, 13, 'the number of pages is told whole');
  assert.deepEqual(crowded.list_page_ids, many.slice(0, 10).map((row) => jobId(ID, row.final_url)), 'and ten of them are named, in the order of the rows');
});

// ---- what is not known --------------------------------------------------------------------------------------------------------------------------------------------------------------
test('unknowns are the questions that nothing in the data answers, in a fixed order, each with its topic and a question in Japanese: a fact or a posting that gives the answer removes the question', () => {
  const none = unknownsOf({ facts: new Set(), postings: { served: 0 } });
  assert.deepEqual(none.map((u) => u.topic), ['salary', 'overtime', 'paid_leave', 'tenure', 'women_managers', 'pay_gap', 'remote', 'turnover']);
  for (const u of none) assert.match(u.question, HAS_JAPANESE, u.topic);
  const all = new Set(['overtime', 'paid_leave', 'tenure', 'women_managers', 'pay_gap']);
  const answered = unknownsOf({ facts: all, postings: postingsSheet(ROWS, HAVE) });
  assert.deepEqual(answered.map((u) => u.topic), ['turnover'], 'pay, overtime and remote are stated by the postings, the rest by the facts; nothing has the turnover');
  assert.deepEqual(unknownsOf({ facts: new Set(['overtime_scheduled']), postings: { served: 0 } }).map((u) => u.topic), ['salary', 'paid_leave', 'tenure', 'women_managers', 'pay_gap', 'remote', 'turnover'], 'the hours beyond the scheduled ones are an overtime figure of the company');
});

test('a posting that states pay only by the hour, or states nothing about overtime or remote work, leaves those questions open; one that states 0 hours of overtime answers it', () => {
  const rows = [POSTING('h', { salary_period: 'hour', salary_min_jpy: 1500 }), POSTING('z', { monthly_overtime_hours: 0, remote: 'onsite' })];
  const topics = unknownsOf({ facts: new Set(), postings: postingsSheet(rows, HAVE) }).map((u) => u.topic);
  assert.ok(topics.includes('salary'), 'the pay by the hour is not told as pay, so the question stays');
  assert.ok(!topics.includes('overtime'), 'a stated 0 is an answer');
  assert.ok(!topics.includes('remote'), 'onsite is an answer');
  const silent = unknownsOf({ facts: new Set(), postings: postingsSheet([POSTING('x')], HAVE) }).map((u) => u.topic);
  assert.ok(silent.includes('remote') && silent.includes('overtime') && silent.includes('salary'), 'postings that state nothing answer nothing: having postings is not having an answer');
});

test('the topics that are not in this data at all are fixed, and say where to look', () => {
  assert.deepEqual(NOT_IN_THIS_DATA.map((entry) => entry.topic), ['finances', 'news_ir', 'reviews', 'team']);
  for (const entry of NOT_IN_THIS_DATA) assert.ok(entry.where.length > 10, entry.topic);
  assert.ok(Object.isFrozen(NOT_IN_THIS_DATA));
});

// ---- the candidates -----------------------------------------------------------------------------------------------------------------------------------------------------------------
test('several companies fit the text: the ten with the most served postings come first, then the larger by employees, then by the number; how many there were is said', () => {
  const list = Array.from({ length: 13 }, (_, n) => ({ name: `会社${n}`, hojin_bango: `09990000072${String(n).padStart(2, '0')}`, postings: n % 4, employees: 100 + n, prefecture: '東京都', type: undefined }));
  const out = candidatesOf(list);
  assert.equal(out.matches, 13);
  assert.equal(out.candidates.length, 10);
  assert.equal(out.more, true);
  assert.deepEqual(out.candidates.slice(0, 4).map((c) => c.name), ['会社11', '会社7', '会社3', '会社10'], 'three postings: the larger of the three by employees first; then two');
  assert.ok(out.hint.length > 20);
  const few = candidatesOf(list.slice(0, 3));
  assert.equal(few.more, false);
  assert.deepEqual(few.candidates.map((c) => c.name), ['会社2', '会社1', '会社0']);
  assert.ok(!('type' in few.candidates[0]) && !('type' in out.candidates[0]), 'a company with no type has no key for it');
  assert.deepEqual(candidatesOf([{ name: 'A', hojin_bango: '1', postings: 1, employees: 5 }, { name: 'B', hojin_bango: '0', postings: 1, employees: 5 }]).candidates.map((c) => c.name), ['B', 'A'], 'what still ties is in the order of the numbers');
  assert.deepEqual(candidatesOf([{ name: 'A', hojin_bango: '1', postings: 0, employees: null }, { name: 'B', hojin_bango: '2', postings: 0, employees: 3 }]).candidates.map((c) => c.name), ['B', 'A'], 'no employee count is the smallest');
});

test('the list to choose from carries the credit of gBizINFO once, for the whole list, whenever a row shows an employee count or a prefecture (both are gBizINFO values); a list with neither carries none', () => {
  const credited = candidatesOf([{ name: 'A', hojin_bango: '1', postings: 2, employees: 100 }, { name: 'B', hojin_bango: '2', postings: 1, prefecture: '東京都' }, { name: 'C', hojin_bango: '3', postings: 0 }]);
  assert.equal(credited.credit, GBIZ_CREDIT);
  assert.ok(credited.candidates.every((entry) => !('credit' in entry)), 'one line for the answer, none per row');
  assert.equal(candidatesOf([{ name: 'A', hojin_bango: '1', postings: 2, employees: 100 }]).credit, GBIZ_CREDIT, 'a count alone');
  assert.equal(candidatesOf([{ name: 'B', hojin_bango: '2', postings: 1, prefecture: '東京都' }]).credit, GBIZ_CREDIT, 'a prefecture alone');
  const none = candidatesOf([{ name: 'A', hojin_bango: '1', postings: 2, employees: null, type: 'staffing' }, { name: 'B', hojin_bango: '2', postings: 1 }]);
  assert.ok(!('credit' in none), 'the names, the numbers and our own type are not gBizINFO values to credit');
  // the words are the credit of the block that carries gBizINFO's values, not another text
  assert.equal(GBIZ_CREDIT, FACT_SOURCES.gbiz_basic.credit);
});

test('the prefecture of a company is the one its registered address begins with, after a postal code if there is one; an address that begins with none gives none', () => {
  assert.equal(prefectureOfAddress('東京都練馬区豊玉北9-9-9'), '東京都');
  assert.equal(prefectureOfAddress('〒176-9999 東京都練馬区豊玉北9-9-9'), '東京都');
  assert.equal(prefectureOfAddress('　北海道札幌市中央区'), '北海道');
  assert.equal(prefectureOfAddress('大阪府大阪市北区'), '大阪府');
  assert.equal(prefectureOfAddress('京都府京都市'), '京都府', 'not 東京都, which holds 京都 too');
  assert.equal(prefectureOfAddress('Tokyo, Japan'), null);
  assert.equal(prefectureOfAddress(''), null);
  assert.equal(prefectureOfAddress(undefined), null);
  assert.equal(prefectureOfAddress('静岡市葵区'), null, 'a city with no prefecture in front of it is not guessed');
  assert.equal(prefectureOfAddress('本店所在地 東京都港区'), null, 'the address begins with the prefecture or it is not read');
});
