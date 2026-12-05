// Run: node --test mcp/posting-rules.test.mjs
// The rules about a posting that need no database (posting-rules.mjs): who a title is aimed at, the neutral order of a list, the sorts, the annual figure of a pay. They are pure, so they
// are tested with plain values; what the tools do with them is tested at the tool handlers (order.test.mjs, flags.test.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { FLAGS_VERSION, LIST_PAGE, NEW_GRAD_KINDS, annualYen, asksExperience, asksExperienceWhy, companyHash, isListPage, newGradKind, orderPostings, postedDate, statedPay } = await import('./posting-rules.mjs');

test('isListPage: a row whose page type is jd_list is a careers page that lists several openings; a row that says jd, says something else or says nothing is a posting (when unsure, a posting is let through)', () => {
  assert.equal(LIST_PAGE, 'jd_list');
  assert.equal(isListPage({ page_type: 'jd_list' }), true);
  for (const row of [{ page_type: 'jd' }, { page_type: null }, { page_type: undefined }, {}, { page_type: 'JD_LIST' }, { page_type: 'jd_list ' }, { page_type: 'search_page' }, null, undefined]) assert.equal(isListPage(row), false, JSON.stringify(row));
});

test('newGradKind reads the title: 新卒, NN卒 in either width, 卒業予定 are new graduates; 第二新卒 is its own kind; インターン is an internship', () => {
  const cases = [
    ['ルクセト電機 新卒採用（工場採用）', 'new_grad'],
    ['【正社員 - 新卒27卒】技術系総合職（設備保守）／ペルナモ建設G', 'new_grad'],
    ['〜28卒採用情報〜 「step by step」', 'new_grad'],
    ['２７卒　総合職', 'new_grad'], // full-width digits
    ['27卒 総合職', 'new_grad'],
    ['Class of 2028, 28卒対象 / UI/UX Designer', 'new_grad'],
    ['2027年卒向けエンジニア職', 'new_grad'],
    ['27年卒 募集要項', 'new_grad'],
    ['２０２７年卒募集', 'new_grad'],
    ['内定者向け　2027年3月に看護学校を卒業予定の方', 'new_grad'],
    ['卒業予定の方へ', 'new_grad'],
    ['【第二新卒歓迎】自社アプリの企画から運用まで任せます！', 'second_new_grad'],
    ['既卒・第二新卒', 'second_new_grad'],
    ['新卒・第二新卒歓迎の営業職', 'new_grad'], // aimed at both: the wider kind
    ['インターンシップ（エンジニア）', 'internship'],
    ['【大学生インターン】SNS広報サポート', 'internship'],
    ['ｲﾝﾀｰﾝ募集', 'internship'], // half-width katakana
    ['【27卒】サマーインターン', 'new_grad'], // both: the new graduate wins
    ['第二新卒向けインターン', 'second_new_grad'],
  ];
  for (const [title, kind] of cases) assert.equal(newGradKind(title), kind, title);
  const not = ['インターネット営業', 'インターナショナル部門の営業', '高卒採用', '大卒採用募集要項', '既卒採用情報', '中途採用', '経理 正社員', '100卒', '12345卒', '卒業生の声', '1卒', '', null, undefined, 42];
  for (const title of not) assert.equal(newGradKind(title), null, String(title));
  assert.deepEqual(NEW_GRAD_KINDS, ['new_grad', 'second_new_grad', 'internship']);
});

test('newGradKind: a graduation year with 業 after it is a year of graduation of somebody (平成10年卒業以上), not a class (27卒); 卒業予定 and 卒業見込 are the class', () => {
  for (const title of ['経理スタッフ（平成10年卒業以上の方）', '2010年卒業の方', '営業 27年卒業']) assert.equal(newGradKind(title), null, title);
  for (const title of ['2027年卒業予定の方', '28年3月卒業見込みの方', '卒業見込の学生', '27卒', '2027年卒']) assert.equal(newGradKind(title), 'new_grad', title);
});

test('newGradKind: the title of a person who recruits new graduates, or who runs an internship, is not aimed at new graduates; the postings that recruit them, and the people who may apply as new graduates, are', () => {
  // titles in the shapes that the new_grad switch listed for a new graduate in the serving file of 2026-10-15, and that are the jobs of the people who hire them (the companies are made up)
  const staff = [
    '新卒採用担当', '管理本部人事課 新卒採用担当', '【Zorvesta Labs】新卒採用担当', '【ソボリテン】新卒デザイナー採用担当', '【東京】新卒採用担当（メンバー）', '新卒採用担当（保育事業）',
    '採用担当（新卒採用）', '採用担当（新卒採用／中途採用）', '【新卒・中途採用担当者】一緒に働く仲間を増やす仕事（横浜）_J118■', '人事 採用担当（新卒総合職）', '【トリカネ印刷】広報人事（新卒採用担当）',
    '【ミルナボ食品】福岡工場 新卒採用リーダー', '新卒採用リーダー候補', '本社_人事部_新卒採用セクションリーダー候補_正社員', '人事/新卒採用主担当（課長代理）',
    '人事部/名古屋/新卒採用事務（派遣）', '【契約社員】新卒採用アシスタント（説明会の運営）', '新卒採用企画', '0412_新卒採用企画の専門職',
    '新卒採用人事', '新卒研究職採用人事', '新卒採用の人事・事務スタッフ（保育事業）', '社会福祉法人での人事採用(新卒保育士)',
    'Senior Recruiter (New Graduate) / 新卒採用リード - Zorvesta Labs', 'Talent Acquisition Manager (New Graduate) / 新卒採用マネージャー - Zorvesta Labs', 'リクルーター（中途・新卒採用）',
    '新卒採用（タレントアクイジション）／大阪本社', '人事（新卒採用・中途採用）', '205.【管理部門 大阪】人事（新卒・高卒採用）', '採用支援コンサルタント（新卒採用事業）', '第二新卒採用担当',
    'インターンシップ運営担当', 'インターン運営スタッフ', 'インターンシップの企画・運営', '27卒インターンシップ運営サポート', 'インターンシップ事務局',
    '新卒採用責任者', '新卒採用マネジャー', '新卒採用広報', '新卒採用業務', '新卒採用チーム', '新卒採用コンサルタント', '新卒採用スタッフ', '新卒採用メンバー', // the other words of the work of hiring
    '新卒採用マネージャー', '新卒採用リード', '新卒採用スペシャリスト', 'Senior Recruiter / 新卒採用', 'Talent Acquisition Manager / 新卒', // each word alone: the titles above have two
  ];
  for (const title of staff) assert.equal(newGradKind(title), null, title);
  const aimed = [
    ['新卒採用', 'new_grad'], ['新卒採用情報', 'new_grad'], ['recruit 新卒採用情報', 'new_grad'], ['採用情報を知る｜株式会社ルクセト電機｜recruit site｜新卒採用サイト', 'new_grad'], ['New Graduate Recruitment新卒採用', 'new_grad'],
    ['【2028新卒】人事職', 'new_grad'], ['【新卒採用】人材コンサルタント（総合職）', 'new_grad'], ['【新卒採用】総合職 リーダー候補', 'new_grad'], ['【新卒】人事部 インターン', 'new_grad'], ['新卒・キャリア採用 営業職', 'new_grad'],
    ['人事制度担当：評価制度の企画担当（第二新卒歓迎）', 'second_new_grad'], ['【静岡】精密部品の工場で労務人事・総務※ 第二新卒歓迎', 'second_new_grad'],
    ['設立3年目の会社で採用広報（採用事務・SNS運用等）を学べるインターン募集！', 'internship'], ['【インターンシップ】【オンライン開催】 物流業界研究！現場リーダーと人事が登壇！', 'internship'], ['夏季インターンシップ', 'internship'],
  ];
  for (const [title, kind] of aimed) assert.equal(newGradKind(title), kind, title);
});

test('companyHash is a fixed function of the id: the first page of a list depends on it, so it must not change between releases', () => {
  // golden values: if this fails the order of every default list has changed, which is a decision and not a refactoring
  // (FNV-1a over the characters, then the finalizer of MurmurHash3; the numbers were worked out by a second implementation, in Python)
  assert.equal(companyHash('0999000002001'), 2034896431);
  assert.equal(companyHash('0999000002002'), 467003272);
  assert.equal(companyHash('0999000002004'), 2879603958);
  assert.equal(companyHash(''), 2872998923);
  for (const id of ['0999000002001', 'x', '0999000005201']) assert.ok(Number.isInteger(companyHash(id)) && companyHash(id) >= 0 && companyHash(id) < 2 ** 32, id);
  // neighbouring ids do not stay neighbours: the registry office of a company does not decide where it stands
  const ids = Array.from({ length: 200 }, (_, n) => `0999${String(5001 + n).padStart(9, '0')}`); // 0999000005001 to 0999000005200: made up as every corporate number of the tree is, 0999 and a counter below 10,000
  const ranks = ids.map((id) => companyHash(id));
  let ascending = 0;
  for (let i = 1; i < ranks.length; i++) if (ranks[i] > ranks[i - 1]) ascending++;
  assert.ok(ascending > 60 && ascending < 140, `${ascending} of 199 neighbours go up: about half`);
});

test('annualYen turns a pay into yen a year: a month is 12, a day 240 (20 working days), an hour 1,920 (8 hours of those days); anything else is no figure', () => {
  assert.equal(annualYen('year', 6_000_000), 6_000_000);
  assert.equal(annualYen('month', 300_000), 3_600_000);
  assert.equal(annualYen('day', 12_000), 2_880_000);
  assert.equal(annualYen('hour', 1_500), 2_880_000);
  for (const [period, yen] of [['week', 1], ['unspecified', 1], [null, 1], ['month', null], ['month', undefined], ['month', 'x'], ['month', -5], [undefined, 3]]) assert.equal(annualYen(period, yen), null, `${period} ${yen}`);
});

test('annualYen: an hourly figure above 10,000 yen or a daily one above 100,000 is a misreading (the pay of a shift read as an hour, a day labelled as an hour), so it is no figure', () => {
  assert.equal(annualYen('hour', 10_000), 19_200_000, 'the bound itself is a figure');
  assert.equal(annualYen('hour', 10_001), null);
  assert.equal(annualYen('hour', 19_338), null, 'a security company: 19,338 yen is a 24-hour shift, read as an hourly pay of 37.1M a year');
  assert.equal(annualYen('hour', 14_500), null, '道路規制: 14,500 yen labelled 時給 is a day');
  assert.equal(annualYen('day', 100_000), 24_000_000);
  assert.equal(annualYen('day', 100_001), null);
  assert.equal(annualYen('month', 5_000_000), 60_000_000, 'only the pay by the hour and by the day is bounded: a month or a year is not read the way a shift is');
  assert.equal(annualYen('year', 50_000_000), 50_000_000);
});

test('statedPay: by month and by year, how many postings state a figure and the quartiles of the bottom of the stated range, on the straight line between two figures, rounded to a yen', () => {
  const month = (min, max) => ({ salary_period: 'month', salary_min_jpy: min, salary_max_jpy: max });
  const year = (min, max) => ({ salary_period: 'year', salary_min_jpy: min, salary_max_jpy: max });
  assert.deepEqual(statedPay([]), {}, 'nothing stated, nothing said');
  assert.deepEqual(statedPay([month(300000, 350000)]), { month: { n: 1, p25: 300000, median: 300000, p75: 300000 } }, 'one figure is all three');
  assert.deepEqual(statedPay([month(300000), month(400000)]), { month: { n: 2, p25: 325000, median: 350000, p75: 375000 } });
  assert.deepEqual(statedPay([month(500000), month(300000), month(400000), month(350000), month(450000)]), { month: { n: 5, p25: 350000, median: 400000, p75: 450000 } }, 'in any order: the sorted bottoms are 300,000 to 500,000');
  assert.deepEqual(statedPay([month(300000), month(400000), month(500000), month(700000)]), { month: { n: 4, p25: 375000, median: 450000, p75: 550000 } }, 'the quartiles of four: a quarter and three quarters of the way along');
  assert.deepEqual(statedPay([month(301, 1000), month(302)]), { month: { n: 2, p25: 301, median: 302, p75: 302 } }, 'rounded to a whole yen (301.25, 301.5, 301.75)');
  assert.deepEqual(statedPay([year(4000000, 5000000), year(6000000), month(350000)]), { month: { n: 1, p25: 350000, median: 350000, p75: 350000 }, year: { n: 2, p25: 4500000, median: 5000000, p75: 5500000 } }, 'each period for itself, never mixed');
  assert.deepEqual(statedPay([month(null, 450000), month(undefined, 350000)]), { month: { n: 2, p25: 375000, median: 400000, p75: 425000 } }, 'where only the top is stated it is the bottom too');
  assert.deepEqual(Object.keys(statedPay([year(5000000), month(350000)])), ['month', 'year'], 'the month first');
});

test('statedPay: the pay by the day and by the hour, no period, and a figure that is not a positive number are no pay of a list; the rows are not changed', () => {
  const rows = [
    { salary_period: 'hour', salary_min_jpy: 1500 }, { salary_period: 'day', salary_min_jpy: 12000 }, { salary_period: 'unspecified' }, { salary_period: null }, {}, { salary_period: 'week', salary_min_jpy: 80000 },
    { salary_period: 'month', salary_min_jpy: 0 }, { salary_period: 'month', salary_min_jpy: -5 }, { salary_period: 'month', salary_min_jpy: Number.NaN }, { salary_period: 'month', salary_min_jpy: '300000' },
    { salary_period: 'month' }, { salary_period: 'year', salary_min_jpy: Infinity },
    { salary_period: 'toString', salary_min_jpy: 300000 }, { salary_period: '__proto__', salary_min_jpy: 300000 }, // names of properties that every object has are no periods
  ];
  const before = JSON.stringify(rows);
  assert.deepEqual(statedPay(rows), {});
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(statedPay([...rows, { salary_period: 'month', salary_min_jpy: 320000 }]), { month: { n: 1, p25: 320000, median: 320000, p75: 320000 } }, 'and the one that is a figure is told');
});

test('postedDate is the day a posting says it was posted as YYYY-MM-DD, or null: not a date, or after the day it was fetched', () => {
  assert.equal(postedDate({ date_posted: '2026-10-10', fetched_at: '2026-10-11T11:00:00.000Z' }), '2026-10-10');
  assert.equal(postedDate({ date_posted: '2026-10-10T09:00:00Z', fetched_at: '2026-10-11T11:00:00.000Z' }), '2026-10-10', 'the time after the day is dropped');
  assert.equal(postedDate({ date_posted: '2026-10-11', fetched_at: '2026-10-11T11:00:00.000Z' }), '2026-10-11', 'the day it was fetched');
  assert.equal(postedDate({ date_posted: '2026-12-19', fetched_at: '2026-10-11T11:00:00.000Z' }), null, 'after the day it was fetched');
  assert.equal(postedDate({ date_posted: 'yesterday', fetched_at: '2026-10-11T11:00:00.000Z' }), null);
  assert.equal(postedDate({ date_posted: '2026-10-10' }), '2026-10-10', 'no day of fetching to compare with: the date stands');
  assert.equal(postedDate({ date_posted: '2026-10-10', fetched_at: 'x' }), '2026-10-10');
  assert.equal(postedDate({ date_posted: null }), null);
  assert.equal(postedDate({}), null);
});

// ---- the order of a list ------------------------------------------------------------------------------------------------------------------------------------------------
const row = (rid, company, url, date, extra = {}) => ({ rid, hojin_bango: company, final_url: url, date_posted: date, fetched_at: '2026-10-11T11:00:00.000Z', ...extra });
const A = '0999000002002', B = '0999000002001', C = '0999000002004'; // by companyHash: A 467003272 < B 2034896431 < C 2879603958

test('the neutral order: companies take turns in the order of their hash, and within a company the newest posting comes first (the unknown dates last, then by URL)', () => {
  const rows = [
    row(1, A, 'https://a.example/1', '2026-01-01'), row(2, A, 'https://a.example/2', '2026-09-30'), row(3, A, 'https://a.example/3', null), row(4, A, 'https://a.example/0', null), row(5, A, 'https://a.example/4', '2026-09-30'),
    row(6, B, 'https://b.example/1', '2026-05-05'), row(7, B, 'https://b.example/2', '2026-06-06'),
    row(8, C, 'https://c.example/1', null),
  ];
  // round 1: A's newest (2026-09-30, url a/2 before a/4), B's newest, C's only; round 2: A's other 2026-09-30, B's other; round 3: A's 2026-01-01; round 4 and 5: A's two without a date, a/0 before a/3
  assert.deepEqual(orderPostings(rows), [2, 7, 8, 5, 6, 1, 4, 3]);
  assert.deepEqual(orderPostings([...rows].reverse()), [2, 7, 8, 5, 6, 1, 4, 3], 'the order does not depend on the order the rows come in');
  assert.deepEqual(orderPostings(rows, { sort: undefined }), [2, 7, 8, 5, 6, 1, 4, 3]);
  assert.deepEqual(orderPostings([]), []);
  assert.deepEqual(orderPostings([rows[7]]), [8]);
  // one company only: its postings, newest first
  assert.deepEqual(orderPostings(rows.filter((r) => r.hojin_bango === A)), [2, 5, 1, 4, 3]);
  // a page does not fill with one company: with many postings each, the first three results are three companies
  const many = [A, B, C].flatMap((company, c) => Array.from({ length: 20 }, (_, n) => row(100 * c + n, company, `https://${company}/${n}`, `2026-0${1 + (n % 9)}-1${n % 9}`)));
  const first = orderPostings(many).slice(0, 3).map((rid) => many.find((r) => r.rid === rid).hojin_bango);
  assert.deepEqual(first, [A, B, C]);
});

test('a posting dated after the day it was fetched has no date; a date that is not YYYY-MM-DD is none either', () => {
  const rows = [
    row(1, A, 'https://a.example/1', '2026-12-19', { fetched_at: '2026-10-11T11:00:00.000Z' }), // posted after it was fetched: impossible, so unknown
    row(2, A, 'https://a.example/2', '2026-10-11'), // the day it was fetched is fine
    row(3, A, 'https://a.example/3', 'yesterday'),
    row(4, A, 'https://a.example/4', '2026-10-10T09:00:00Z'), // a time after the date: the date counts
  ];
  assert.deepEqual(orderPostings(rows), [2, 4, 1, 3], 'dated first, newest first; then those without a usable date, by URL');
  assert.deepEqual(orderPostings(rows, { sort: 'newest' }), [2, 4, 1, 3]);
});

test('sort newest: the newest date first across companies, the postings without a date last, ties in the neutral order', () => {
  const rows = [
    row(1, A, 'https://a.example/1', '2026-01-01'), row(2, A, 'https://a.example/2', '2026-09-30'), row(3, B, 'https://b.example/1', '2026-09-30'), row(4, B, 'https://b.example/2', null), row(5, C, 'https://c.example/1', '2026-03-03'), row(6, C, 'https://c.example/2', null),
  ];
  // 2026-09-30: A's and B's (A before B by hash), then 03-03, then 01-01, then the two without a date (B's before C's by hash)
  assert.deepEqual(orderPostings(rows, { sort: 'newest' }), [2, 3, 5, 1, 4, 6]);
});

test('sort salary: the bottom of the stated range, in yen a year, high to low; pay by the month or the year before pay by the day or the hour; a maximum alone after the minimums; no figure last; ties in the neutral order', () => {
  const pay = (period, min, max) => ({ salary_period: period, salary_min_jpy: min, salary_max_jpy: max });
  const rows = [
    row(1, A, 'https://a.example/1', null, pay('month', 300_000, 500_000)), // 3.6M
    row(2, A, 'https://a.example/2', null, pay('year', 6_000_000, null)), // 6M
    row(3, B, 'https://b.example/1', null, pay('hour', 1_500, 2_000)), // 2.88M, by the hour: after every pay by the month or the year
    row(4, B, 'https://b.example/2', null, pay('year', null, 5_000_000)), // only a top: after the postings that state a bottom (of its group)
    row(5, C, 'https://c.example/1', null, pay('unspecified', null, null)), // no pay
    row(6, C, 'https://c.example/2', null, {}), // not read
    row(7, C, 'https://c.example/3', null, pay('day', 15_000, 15_000)), // 3.6M a year, by the day
    row(8, A, 'https://a.example/3', null, pay('year', 3_600_000, 9_000_000)), // 3.6M and a higher top: ahead of its ties
    row(9, B, 'https://b.example/3', null, pay('hour', 19_338, 19_338)), // a security company: the pay of a 24-hour shift read as an hour: no figure
    row(10, C, 'https://c.example/4', null, pay('hour', 14_500, 21_000)), // 道路規制: a day labelled 時給: no figure
    row(11, C, 'https://c.example/5', null, pay('day', 120_000, null)), // more than 100,000 a day: no figure
    row(12, A, 'https://a.example/4', null, pay('month', 200_000, null)), // 2.4M, by the month: ahead of the hourly 2.88M and the daily 3.6M
    row(13, B, 'https://b.example/4', null, pay('hour', 20_000, 2_000)), // a bottom that is a misreading and a top that is not: no figure, and not ranked by the top
  ];
  // by the month or the year with a bottom: 6M (2), 3.6M with the higher top (8), 3.6M (1), 2.4M (12); then the year with a top only (4); then by the day or the hour: 3.6M (7), 2.88M (3); then no figure in the
  // neutral order (5 6 9 13 10 11: the rounds of the companies A, B and C take them in this order)
  assert.deepEqual(orderPostings(rows, { sort: 'salary' }), [2, 8, 1, 12, 4, 7, 3, 5, 6, 9, 13, 10, 11]);
  assert.deepEqual(orderPostings([...rows].reverse(), { sort: 'salary' }), [2, 8, 1, 12, 4, 7, 3, 5, 6, 9, 13, 10, 11], 'the order of the rows does not matter');
  // a maximum alone is placed after the minimums of its group, in its own group: the monthly max-only comes after the yearly min, and an hourly max-only after the daily min
  const maxOnly = [
    row(21, A, 'https://a.example/21', null, pay('month', null, 1_000_000)), // 12M by its top
    row(22, B, 'https://b.example/21', null, pay('month', 250_000, null)), // 3M by its bottom: ahead of the 12M that is a top
    row(23, C, 'https://c.example/21', null, pay('hour', null, 3_000)), // 5.76M by its top, by the hour: after the monthly ones, in the group of the hourly
    row(24, A, 'https://a.example/22', null, pay('hour', 1_000, null)), // 1.92M, by the hour: ahead of the hourly that is a top
  ];
  assert.deepEqual(orderPostings(maxOnly, { sort: 'salary' }), [22, 21, 24, 23]);
  // keepOrder: postings that tie stay in the order they come in
  const ranked = [row(31, C, 'https://c.example/31', null, pay('month', 300_000, null)), row(32, A, 'https://a.example/31', null, pay('month', 300_000, null)), row(33, B, 'https://b.example/31', null, {})];
  assert.deepEqual(orderPostings(ranked, { sort: 'salary', keepOrder: true }), [31, 32, 33]);
});

test('sort experience_fit: the stated years closest to the years asked for (and not above them) first, then the postings that state none (no years stated is no hard barrier for the user: it is not last, and it is not the best fit either), then the postings that state more, the smallest gap first; ties in the neutral order', () => {
  const years = (n) => ({ required_experience_years: n });
  const rows = [
    row(1, A, 'https://a.example/1', null, years(0)), row(2, A, 'https://a.example/2', null, years(3)), row(3, B, 'https://b.example/1', null, years(5)), row(4, B, 'https://b.example/2', null, years(null)),
    row(5, C, 'https://c.example/1', null, years(3)), row(6, C, 'https://c.example/2', null, years(1)), row(7, A, 'https://a.example/3', null, years(8)), row(8, C, 'https://c.example/3', null, {}),
  ];
  // the neutral order of these rows is 1 3 5 2 4 6 7 8 (the first posting of A, B and C, then their second ones, then A's and C's third)
  // for 5 years: the 5 (row 3) first, the two 3s (5 before 2), then 1, then 0; then the two that state none (4 and 8), a step behind the 0 (they are not the best fit, and not last); 8 years is above them, last
  assert.deepEqual(orderPostings(rows, { sort: 'experience_fit', years: 5 }), [3, 5, 2, 6, 1, 4, 8, 7]);
  // for 0: the 0 (row 1), then the two that state none (4, 8), then the nearest above: 1, 3 (two, 5 before 2), 5, 8
  assert.deepEqual(orderPostings(rows, { sort: 'experience_fit', years: 0 }), [1, 4, 8, 6, 5, 2, 3, 7]);
  // with 40 years every stated requirement fits, nearest first (8, 5, 3 3, 1, 0), and the two that state none come after them and not ahead of them
  assert.deepEqual(orderPostings(rows, { sort: 'experience_fit', years: 40 }), [7, 3, 5, 2, 6, 1, 4, 8]);
  // a posting that states none is never behind one that states more years than the user has, whatever the years of the user
  for (const asked of [0, 1, 2, 3, 5, 8]) {
    const order = orderPostings(rows, { sort: 'experience_fit', years: asked });
    const stated = new Map(rows.map((r) => [r.rid, r.required_experience_years]));
    for (const none of [4, 8]) for (const more of order.filter((rid) => Number.isInteger(stated.get(rid)) && stated.get(rid) > asked)) assert.ok(order.indexOf(none) < order.indexOf(more), `${none} before ${more} for ${asked}`);
  }
  assert.throws(() => orderPostings(rows, { sort: 'experience_fit' }), RangeError, 'the years are needed');
  assert.throws(() => orderPostings(rows, { sort: 'experience_fit', years: -1 }), RangeError);
  assert.throws(() => orderPostings(rows, { sort: 'experience_fit', years: 1.5 }), RangeError);
  assert.throws(() => orderPostings(rows, { sort: 'tallest' }), RangeError, 'a sort that does not exist');
});

// ---- does the text ask for experience? -----------------------------------------------------------------------------------------------------------------------------------------
// The rule is a heuristic over the text of a posting that states no years; its precision was measured against the labels of a language model, outside this repository. Here are the shapes of
// the cases it was built for, in made-up postings.
test('asksExperience: a condition of applying that names experience asks, in a section of conditions or anywhere it says so outright', () => {
  const asks = [
    ['【応募資格】\n実務経験3年以上の方\n'],
    ['応募資格：営業経験のある方\n'],
    ['■必須スキル\n・AWS構築、運用経験\n・OpenShiftの使用経験\n'], // items under a heading of what is needed
    ['応募資格\n大卒以上\n医療事務の経験がある方\n'],
    ['■経験・スキル\n・ネットショップの受注業務の実務経験\n'],
    ['仕事内容：...\n【必須】\n・営業経験\n【歓迎】\n・英語力\n'], // the first section asks, the second only welcomes
    ['経験者募集！\n'],
    ['応募資格／Qualifications\n・ホテルの予約受付経験必須\n'],
    ['要実務経験\n'],
    ['(実務経験18か月以上の方)\n'],
    ['■必要な業務経験\n・倉庫内の在庫管理と出荷の調整\n'], // a section that is about experience: whatever it lists
    ['【必須経験】\n・調理または栄養士業務\n・マネジメント業務\n'],
    ['【必須経験】事務経験\n'],
    ['ホテルの宴会場での配膳経験をお持ちの方を募集します。\n'], // 〜経験をお持ちの方 outside the sections of preferences
    ['資格\n・アパレル経験のある方\n'],
    ['【応募資格】\n・英語歓迎\n・営業経験\n'], // a line of welcome is an item of the list, not a new heading: the next item is still a condition
    ['雑貨店の売場スタッフを1名募集。\n接客経験必須です。\n'], // outside any section
    ['【能力・経験】\n・法人営業の経験\n'], ['■スキル・資格について\n・法人営業の経験\n'], // a pair of words of conditions is a heading of conditions, whatever the pair
    ['【応募資格】\n・営業経験(法人・個人不問)\n'], ['【応募資格】\n・接客業での経験(業界不問)\n'], ['【応募資格】\n・営業経験(有形・無形不問)\n'], // "not asked" is about the kind of the experience, which is still asked
    ['【応募資格】\n◆業界問わず部下を指導した経験がある方\n'], ['学歴不問・経験者のみ募集\n'], ['雑貨店の売場スタッフを1名募集。\n接客経験必須・年齢不問\n'], // not asked comes first or after a demand that is not negated
    ['【応募資格】\n・会計システム導入の実務経験をお持ちの方（ご経験に応じて担当範囲を決めます）\n'], // a demand that also goes by experience
    ['【応募資格】\n・不動産売買の仲介経験をお持ちの方※経験年数問わず\n'], ['【応募資格】\n・営業経験者(業界、経験年数不問)\n'], ['【応募資格】\n・店舗改装の現場管理経験(ご経験年数は問いません)\n'], ['【応募資格】\n・造園工事の施工管理経験をお持ちの方(経験年数不問)\n'], // the years are not asked, the experience is
    ['', '【経験者募集】営業'], // the title
    ['', '営業職（経験者）'],
  ];
  for (const [text, title] of asks) assert.ok(asksExperience(text, title ?? ''), JSON.stringify([text, title]));
  assert.deepEqual(asksExperienceWhy('応募資格：営業経験のある方\n'), { unit: '営業経験のある方', state: 'req', by: 'section' }, 'and it says which sentence it was');
});

test('asksExperience: beginners welcome, experience not asked, only welcome or preferred, experience to be gained or used, and what is not about the applicant do not ask', () => {
  const asks_not = [
    ['未経験歓迎！\n'], ['経験不問\n'], ['経験は問いません\n'], ['業界未経験者も可\n'], ['資格も経験も、今は必要ありません。\n'], ['【応募資格】\n年齢や経験の有無に関わらず、木工に興味のある方を歓迎\n'],
    ['【歓迎】\n・営業経験のある方\n'], ['経験者優遇\n'], ['■歓迎スキル・経験\n・営業経験\n'], ['求める経験（あれば望ましい）\n・食品工場での生産管理の経験がある方\n'], ['【必須・歓迎】\n・営業経験\n'],
    ['【応募資格】\n学歴不問・未経験者歓迎\n'], ['【必須】\n・未経験可\n'], ['ブランクがある方も大歓迎\n'],
    ['【応募条件】\n経験・学歴不問\n'], ['【応募資格】\n経験・年齢問わず\n'], ['※年齢不問・経験年数不問\n'], ['【応募資格】\n経験・資格不問\n'], ['【応募資格】\n経験・年数・学歴は問いません\n'], ['【応募資格】\n経験や年齢は問いません\n'], // experience among the things that are not asked
    ['【応募資格】\n・要普通自動車運転免許 ▼経験・学歴不問\n'], ['【応募資格】\n・宅地建物取引士(経験年数は問いません)\n'], ['【応募資格】\n・看護師免許(経験年数不問)\n'], // a licence, and the years of experience that are not asked: no experience is asked
    ['【応募資格】\n※ご経験に応じて、週3日の在宅勤務もご相談に応じます\n'], ['【応募資格】\n・経験によって給与の額を相談できます\n'], ['【応募資格】\n・経験・能力を考慮して、時給を決めます\n'], // pay by experience: not a demand
    ['【応募資格】\n・未経験OK\n・経験よりも人柄を見て選考します\n'], ['【応募資格】\n・経験より、学ぶ意欲を大切にしています\n'], // character before experience
    ['【応募資格】\n・半年で実務経験を習得できる研修があります\n'], ['【応募資格】\n・経験が積める環境です\n'], ['【応募資格】\n・経験を積める職場です\n'], // experience that is gained
    ['入社後に実務経験を積むことができます\n'], ['【応募資格】\n・業界経験者歓迎\n'], ['【応募資格】\n・前職での経験を活かして働きたい方\n'], ['経験がある方はご応募ください。\n'], // invites, asks nothing
    ['■必要な業務経験\n当社は創業50年の会社です。\n'], // a section of experience is the list under its heading, not the prose after it
    ['歓迎スキル・経験\n・受付/案内のお仕事経験のある方\n'], // スキル・経験 is a heading of conditions unless it says 歓迎
    ['スタッフ前職例\n・飲食、販売、配送などで経験がある方\n'], ['社員の声\n・販売経験のある先輩が店長として活躍しています\n'], // examples and voices: what staff did, not what is asked
    ['ランク手当別途支給(経験3年以上:5,000円、経験8年以上:10,000円)\n'], // a pay scale by years of experience
    ['経験を活かして活躍できます\n'], ['接客で磨いた経験を活かせる売場です\n'], ['前職で身につけたご経験は、当店の売場づくりにも活きます。\n'],
    ['給与：経験・能力を考慮の上決定\n'], ['当社の厨房では、調理経験がある方もない方も働かれています。\n'], ['〈ご経験〉\n未経験の方も歓迎\n'],
    ['応募資格\n・普通自動車免許\n・調理師免許\n'], ['勤務地：東京\n'], [''], [null], [undefined],
  ];
  for (const [text, title] of asks_not) assert.ok(!asksExperience(text, title ?? ''), JSON.stringify([text, title]));
  assert.equal(asksExperienceWhy('経験不問\n'), null);
  assert.equal(asksExperienceWhy(''), null);
});

test('asksExperience: a statement that experience is not required, in its general form, in the title or in the section of the demand, wins over a demand that is not a hard one (the retrieval pilot: a career changer who asks for no experience)', () => {
  const open = [
    // the note on the same line, on the next line, and a line of its own in the section (the case of the retrieval pilot: ※実務経験は必須ではありません under the list of what is needed)
    ['【必須条件/スキル】\n・表計算ソフトの関数を使った経験/スキル(ソフト問わず) ※実務経験は必須ではありません\n・VBAを使った集計表の作成\n'],
    ['【必須条件】\n・表計算ソフトの関数を使った経験/スキル(ソフト問わず)\n※実務経験は必須ではありません\n'],
    ['【応募資格】\n・営業経験のある方\n・未経験者歓迎\n'], ['【応募資格】\n・コーヒー専門店での勤務経験がある方\n・未経験OK\n'], ['応募資格・条件\n未経験ok/学歴不問\n設備管理業務経験者\n'],
    ['求める人材\n・歯科医院での受付経験者\n・経験がなくても一度ご相談ください\n'], ['資格・経験\n栄養士 ※経験少なくても大丈夫。献立づくりから一緒に覚えましょう。\n'],
    ['必須スキル・経験\n飲食店での経験がある方(雇用形態・期間問わず)\n経験が乏しくても、面接で意欲を伝えていただければ前向きに検討します。\n'],
    ['【応募資格】\n・外壁塗装の現場経験をお持ちの方\n◎未経験の方も応募可能です。※その場合は見習いの給与で採用します。\n'],
    ['【応募資格】\n・顧客折衝経験がある方\n年齢や経験は不問!!\n'],
    // the title says it
    ['【応募資格】\n・営業経験のある方\n', '【未経験歓迎】法人営業'], ['【応募資格】\n・営業経験のある方\n', '法人営業（未経験歓迎）'], ['【応募資格】\n・事務経験のある方\n', '【派遣社員】未経験可｜一般事務スタッフ'],
    ['【応募資格】\n・調理経験がある方\n', '社員食堂の調理師／経験が浅くてもOK'], ['■必須\n・営業経験\n', '海外営業 ※未経験者活躍中'],
  ];
  for (const [text, title] of open) assert.equal(asksExperienceWhy(text, title ?? ''), null, JSON.stringify([text, title]));
  assert.equal(asksExperience('【応募資格】\n・営業経験のある方\n', ''), true, 'and the same section without the statement still asks');
});

test('asksExperience: a statement that is about one kind of experience, one item, another section or another posting does not cancel the demand; a hard demand is never cancelled', () => {
  const still = [
    // narrowed: the experience of an industry, a tool, a product or a skill is not experience
    ['【応募資格】\n・法人営業の経験\n※業界未経験歓迎\n'], ['【応募資格】\n・設備設計の経験\n※CAD経験は不問です\n'], ['【応募資格】\n・システム開発の経験\n※データベース設計経験は必須ではありません\n'],
    ['【応募資格】\n・経理経験\n※旅行業の知識・ご経験は不問としています\n'], ['【応募資格】\n・設計経験\n※物流倉庫の設計業務経験は、必須ではありません\n'], ['【応募資格】\n・開発経験\n・AWSの経験は不問\n'],
    ['【必須】\n・SE経験\n', '【COBOL 経験不問】インフラエンジニア'], ['【必須】\n・SE経験\n', '【業界未経験歓迎】ネットワークエンジニア'], ['【必須】\n・SE経験\n', '社内SE（会計システム未経験可）'],
    // a note in brackets on one item of a list of alternatives, or on a clause before it
    ['【必須要件】\n以下いずれかのご経験・知識をお持ちの方\n・金融機関での市場リスク管理経験\n・金融工学に係る知識(実務経験不問)\n'],
    ['【応募資格】\n・家電の制御ソフトを開発した実務経験\n・車載ソフトの開発にご興味のある方(実務経験不問)\n'], ['【応募資格】\n・Javaでの開発経験\n・来期から新しい顧客管理システムを導入予定のため、経験はなくても可\n'],
    // another section, and the tags and the other postings of the page
    ['【応募資格】\n・営業経験のある方\n【福利厚生】\n・未経験OK(研修あり)\n'], ['【応募資格】\n・営業経験のある方\n【歓迎条件】\n・未経験OK\n'],
    ['【応募資格】\n・営業経験のある方\n特徴\n・未経験ok\n・交通費支給\n'], ['【応募資格】\n・医療相談員経験者\n\n特徴\n・無資格ok\n・未経験ok\n'], ['雑貨の販売経験のある方を募集中\n【未経験者歓迎】仕分けスタッフ\n'],
    // far from the demand in the same section, and a sentence about the page
    ['【応募資格】\n・営業経験のある方\n' + '・年齢は問いません。\n'.repeat(13) + '・未経験OK\n'], ['【応募資格】\n・営業経験のある方\n年齢や経験を問わず、誰でも提案できる職場です。\n'],
    // a hard demand: years, 必須, 要…経験, a title that asks for experienced people
    ['【応募資格】\n・実務経験3年以上\n・未経験OK\n'], ['【応募資格】\n・営業経験必須\n・未経験OK\n'], ['【応募資格】\n・要営業経験\n※未経験歓迎\n'], ['経験者のみ募集\n未経験歓迎の職種もあります\n'],
    ['【応募資格】\n・実務経験3年以上\n', '【未経験歓迎】営業'],
  ];
  for (const [text, title] of still) assert.ok(asksExperience(text, title ?? ''), JSON.stringify([text, title]));
});

test('asksExperience: a posting whose title is aimed at students asks nothing of a person with no experience, whatever else the page says', () => {
  const text = '【応募資格】\n実務経験3年以上の方（キャリア採用）\n';
  assert.ok(asksExperience(text, '営業職'));
  for (const title of ['【27卒】営業職', '新卒採用 営業職', '第二新卒歓迎 営業職', '夏のインターンシップ']) assert.equal(asksExperience(text, title), false, title);
  assert.ok(asksExperience(text, '中途採用 営業職'));
  // the people who recruit new graduates are not them (newGradKind): a posting for one of them is an ordinary posting, and its text asks
  for (const title of ['新卒採用担当', 'インターンシップ運営担当', '人事（新卒採用・中途採用）']) assert.ok(asksExperience(text, title), title);
  assert.equal(FLAGS_VERSION, 3, 'a change of the rules above is a new version: the files made with the old one are not used (flags.mjs)');
});
