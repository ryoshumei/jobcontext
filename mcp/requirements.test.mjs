// Run: node --test mcp/requirements.test.mjs
// The requirement lines of a posting, as written (posting-rules.mjs requirementsOf: the server hands a client the facts of a posting, and what a posting asks is one of them): the lines under the heading
// of the must-haves (応募資格, 必須, 求める...), found by rules and no model, so that a client need not read a whole text to copy two lines and the public version of the server (which quotes short lines and
// never the whole text) can give the lines it needs. Pure: plain values in, plain values out. All the postings here are made up, written for these tests in the shapes the real ones come in (a heading in
// brackets and bullets under it; plain lines; the heading and the first line together; a heading that has a sub-heading under it; labels of the next section with no blank line before them).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { EXCERPT_REQUIREMENTS, PREFERRED_MAX_CHARS, PREFERRED_MAX_LINES, REQUIREMENTS_MAX_CHARS, REQUIREMENTS_MAX_LINES, REQUIREMENTS_MAX_LINE_CHARS, requirementsOf } = await import('./posting-rules.mjs');
const lines = (text) => requirementsOf(text)?.lines;

test('the lines under a heading of requirements, as they are written: the heading, the bullets, and nothing of the sections around them', () => {
  const text = '【仕事内容】\n家具工房の経理担当として、伝票の入力と月末の締めをお任せします。\n【応募資格】\n・日商簿記2級以上\n・経理実務経験３年以上\n【歓迎スキル】\n・IFRSの知識\n【勤務地】\n東京都文京区\n';
  assert.deepEqual(lines(text), ['【応募資格】', '・日商簿記2級以上', '・経理実務経験３年以上'], 'verbatim: the full-width 3 stays as the page wrote it');
  assert.equal(requirementsOf(text).truncated, undefined);
});

test('the heading with the first line on it, plain lines under a plain heading, and a label of the next section that ends the list with no blank line before it', () => {
  assert.deepEqual(lines('仕事内容\nデータ入力\n応募資格：大学卒業以上\n普通自動車免許（AT限定可）\n給与\n月給20万円\n'), ['応募資格：大学卒業以上', '普通自動車免許（AT限定可）']);
  assert.deepEqual(lines('応募資格\n大学卒業以上\n普通自動車免許（AT限定可）\n福利厚生\n社会保険完備\n'), ['応募資格', '大学卒業以上', '普通自動車免許（AT限定可）']);
  // labels of the sections that follow, with nothing between them and the list: the pay, the benefits, the kind of employment, the number of people wanted
  for (const label of ['給与', '福利厚生', '雇用形態', '採用予定人数', '勤務時間', '休日・休暇', '選考プロセス', '会社概要', '店舗情報', '職種 / 募集ポジション', '応募方法', '採用担当者より', '【職種】', '【responsibilities】', '■雇用形態■']) {
    assert.deepEqual(lines(`応募資格\n営業経験3年以上\n${label}\n正社員\n`), ['応募資格', '営業経験3年以上'], label);
  }
});

test('a note in parentheses, or a sentence with a quotation, under the heading is a line of the section (a line that is only a quotation of what a candidate may say is preferred: see R3); a short bracketed label of a heading we do not know is the next section', () => {
  assert.deepEqual(lines('応募資格\n・基本的なＰＣ操作ができる方\n（簡単な入力操作、Excel,Wordなど）\n「自分で企画した商品を店頭に並べたい」という方\n＜経験者には特別手当あり（スキルを承認後）＞\n【職種】\n営業\n'),
    ['応募資格', '・基本的なＰＣ操作ができる方', '（簡単な入力操作、Excel,Wordなど）', '「自分で企画した商品を店頭に並べたい」という方', '＜経験者には特別手当あり（スキルを承認後）＞']);
});

test('a sub-heading inside the section stays in it (必須, 必須要件), and a heading of what is preferred, or of anything else, ends it', () => {
  assert.deepEqual(lines('求める人材\n【必須】\n普通自動車運転免許をお持ちの方\n【歓迎】\n・未経験者歓迎！\n・バスが好きな方\n'), ['求める人材', '【必須】', '普通自動車運転免許をお持ちの方']);
  assert.deepEqual(lines('応募資格\n学歴\n大学院、大学卒以上\n必須要件\n・菓子や乳製品の工場で品質保証を担った経験\n・微生物検査の基礎知識を有する方\n歓迎要件\n・英語\n'), ['応募資格', '学歴', '大学院、大学卒以上', '必須要件', '・菓子や乳製品の工場で品質保証を担った経験', '・微生物検査の基礎知識を有する方']);
  assert.deepEqual(lines('応募資格：必須要件\n・決算業務の経験（目安：5年以上）\n応募資格：歓迎要件\n・監査法人での経験\n'), ['応募資格：必須要件', '・決算業務の経験（目安：5年以上）'], 'the heading whose second part says that it is what is preferred ends the section');
  assert.deepEqual(lines('■必須（MUST）\n・C/C++の経験\n・英語の仕様書が読めること\n\n■歓迎（WANT）\n・オーディオの知見\n'), ['■必須（MUST）', '・C/C++の経験', '・英語の仕様書が読めること'], 'a blank line is no end and no line');
});

test('a line that looks like a heading but is a requirement is kept, and a line that looks like a requirement heading but is none opens nothing', () => {
  // 必須 on a line of its own words: the licence is a requirement, not a heading of one
  assert.deepEqual(lines('資格\n栄養士免許　必須\n未経験の方もお気軽にどうぞ！\n採用予定人数\n1～5名\n'), ['資格', '栄養士免許　必須', '未経験の方もお気軽にどうぞ！']);
  // the label of a field of the application form
  assert.equal(requirementsOf('お問い合わせ\n氏名必須\nメールアドレス必須\n電話番号必須\n'), null);
  // a note on how the pay is decided, in brackets, has 経験 and 能力 in it and is no heading of requirements
  assert.equal(requirementsOf('給与\n月給25万円\n（経験・能力を踏まえ、当社規定に\n基づき決定します）\n※諸手当除く\n'), null);
  // a bare 経験 or 資格 is a heading of requirements when it stands alone, and "preferred" qualifications are not requirements
  assert.deepEqual(lines('経験\n営業 販売 接客\n資格\n普通自動車免許\n給与\n月給20万\n'), ['経験', '営業 販売 接客', '資格', '普通自動車免許']);
  assert.equal(requirementsOf('Preferred qualifications:\n- Python\n- AWS\n'), null);
  assert.equal(requirementsOf('Desired qualifications:\n- Python\n'), null);
});

test('in English: Requirements, Qualifications and Must have open a section; Nice to have, Benefits and a paragraph of the company end it', () => {
  const text = 'About the role\nYou will build pipelines.\nRequirements\n- 3+ years of experience with Python\n- Fluent English and Japanese\nNice to have\n- Airflow\nBenefits\n- Remote work\n';
  assert.deepEqual(lines(text), ['Requirements', '- 3+ years of experience with Python', '- Fluent English and Japanese']);
  assert.deepEqual(lines('Minimum qualifications:\n- Bachelor\'s degree\n- Experience in sales\nBenefits\n- Health insurance\n'), ['Minimum qualifications:', '- Bachelor\'s degree', '- Experience in sales']);
  // a paragraph of prose after the list is another part of the page (the legal text of a company), not a requirement
  const boilerplate = 'Requirements\n- Retail merchandising experience\n- Excel\nWe keep the team small on purpose, so every new member gets a mentor for the first three months and a desk next to the people they work with most.\n';
  assert.deepEqual(lines(boilerplate), ['Requirements', '- Retail merchandising experience', '- Excel']);
});

test('several sections are all taken, in the order of the page, until the limit; a section that has nothing under its heading is no section', () => {
  assert.deepEqual(lines('応募資格\n・営業経験\n給与\n月給30万円\n求める人物像\n・明るい方\n・素直な方\n'), ['応募資格', '・営業経験', '求める人物像', '・明るい方', '・素直な方']);
  assert.equal(requirementsOf('応募資格\n給与\n月給30万円\n'), null, 'the heading and then the pay: nothing is asked in writing');
  assert.equal(requirementsOf('求める人材\n【給与】\n月給20万円\n'), null);
});

test('the limits: at most REQUIREMENTS_MAX_LINES lines, REQUIREMENTS_MAX_CHARS characters, each line cut at REQUIREMENTS_MAX_LINE_CHARS, and truncated says that something was left', () => {
  assert.deepEqual([REQUIREMENTS_MAX_LINES, REQUIREMENTS_MAX_CHARS, REQUIREMENTS_MAX_LINE_CHARS], [12, 1200, 200]);
  const many = `応募資格\n${Array.from({ length: 30 }, (_, n) => `・条件${n + 1}`).join('\n')}\n給与\n月給30万円\n`;
  const found = requirementsOf(many);
  assert.equal(found.lines.length, 12);
  assert.equal(found.lines[0], '応募資格');
  assert.equal(found.lines[11], '・条件11');
  assert.equal(found.truncated, true);
  const long = `応募資格\n・${'あ'.repeat(300)}\n・短い\n`;
  const cut = requirementsOf(long);
  assert.equal(cut.lines[1].length, 201, 'the line is cut at 200 characters and says so with an ellipsis');
  assert.ok(cut.lines[1].endsWith('…'));
  assert.equal(cut.truncated, true);
  // by characters: lines of 150 characters are over 1,200 before they are over 12 lines (items may be long: only a paragraph of prose ends a section)
  const wide = `応募資格\n${Array.from({ length: 20 }, (_, n) => `・${String(n).padStart(2, '0')}${'い'.repeat(147)}`).join('\n')}\n`;
  const some = requirementsOf(wide);
  assert.ok(some.lines.join('').length <= REQUIREMENTS_MAX_CHARS);
  assert.deepEqual([some.lines.length, some.lines.join('').length], [8, 4 + 7 * 150], 'the heading and seven lines of 150 characters: an eighth would be over the 1,200');
  assert.equal(some.truncated, true);
});

test('a text with no heading of requirements, no text, and things that are not text say nothing', () => {
  assert.equal(requirementsOf('経理の仲間を一名募集しています。日商簿記2級以上の方。\n勤務地は東京です。\n'), null, 'a demand in a sentence with no heading is not found: it is not a section');
  for (const none of ['', '   \n\n', null, undefined, 42, {}]) assert.equal(requirementsOf(none), null, String(none));
});

// -> how many times requirementsOf reads a line of `text`: for the one call of text.split('\n') on this text, String.prototype.split hands back the list of lines inside a Proxy that counts the
// reads of its elements (a read of all[at], and each element that slice, includes or a loop takes from it), and split is given back when the rule returns
function linesRead(text) {
  const { split } = String.prototype;
  let reads = 0;
  const counted = (list) => new Proxy(list, { get: (target, key, receiver) => { if (typeof key === 'string' && Number.isInteger(Number(key))) reads++; return Reflect.get(target, key, receiver); } });
  String.prototype.split = function (...args) { const parts = Reflect.apply(split, this, args); return this === text ? counted(parts) : parts; };
  try { requirementsOf(text); } finally { String.prototype.split = split; }
  return reads;
}

test('the lines are the page\'s own: nothing is folded, translated or joined (width, case and punctuation stay), and a very long text is read in one pass', () => {
  assert.deepEqual(lines('【応募資格】\n・Ｇｏによるサーバー開発の経験　２年以上\n・ＡＷＳ（EC2／S3）の知識\n'), ['【応募資格】', '・Ｇｏによるサーバー開発の経験　２年以上', '・ＡＷＳ（EC2／S3）の知識']);
  const page = (n) => `${'会社の紹介です。\n'.repeat(n)}応募資格\n・経験3年以上\n給与\n月給30万円\n`; // 9 characters a line: 360,000 characters for 40,000 lines
  const long = page(40000);
  assert.deepEqual(lines(long), ['応募資格', '・経験3年以上']);
  // One pass, counted and not timed (how long it takes is timed apart, on the operator's quiet machine: a bound on time is no test for a shared runner). A pass reads each line a few times, so the
  // lines of a text sixteen times as long are read about sixteen times as often, where a step that looks back over the lines before each line reads them some 256 times as often; the bound,
  // 32, is sixteen to the power 1.25. What is counted is the reads of the list that text.split('\n') makes, where the rule makes its lines: a look-back over the text itself is not counted
  // (the timing catches that one).
  const read = { short: linesRead(page(250)), long: linesRead(page(4000)) };
  assert.ok(read.short >= 254, `the count saw ${read.short} reads of the 254 lines: the rule makes its lines some other way now, and the count must follow it`);
  assert.ok(read.long < 32 * read.short, `the 4,004 lines were read ${read.long} times and the 254 ${read.short} times: more than 32 times as often is not one pass`);
});

test('a posting for new graduates, or any other kind, is read the same way (the lines are facts, not a verdict)', () => {
  assert.deepEqual(lines('応募資格\n2027年3月卒業見込みの方\n'), ['応募資格', '2027年3月卒業見込みの方']);
});

// ---- the review of 2026-10-26: what is not a must-have must not be shown as one ----------------------------------------------------------------------------------------------------
// A misleading must-have line is worse than none (the owner's review of the first version, 84% of the 128,252 postings with lines, about one in three of the lines read not precise). The cases below are the
// shapes that review found, written for these tests: the tag blocks of a job board, the line of "nothing is required", the lines of what is welcome, repeated lines, and a licence under a sub-heading.
const preferred = (text) => requirementsOf(text)?.preferred;

test('the tag blocks of an Airワーク page (経験, スキル, 資格 and a line of tags) are no requirements: the page\'s own 求める人材 is read, and a posting that asks nothing is never shown as asking for the tags (the worst case of the review)', () => {
  const text = [
    '最終更新日：', '2026/09/30', '【正社員】介護スタッフ（日勤のみ）／ハルセナ', '', '月給 20万2000円 〜 24万8000円', '',
    'お仕事について', '仕事内容', '雇用形態：正社員', '職種：介護スタッフ、生活相談員', '',
    '特徴', '利用者さんとの会話が中心 夜勤のない働き方', '職種', '介護スタッフ', '生活相談員',
    '求める人材', '特になし（ブランクがある方も歓迎します）', '',
    '＼下記の資格をお持ちなら手当つきで優遇します／', '◆ 介護職員初任者研修（旧ヘルパー2級）', '◆ 介護福祉士（資格手当7,000〜9,000円/月）', '',
    '＼下記の施設での経験も大歓迎！／', '・小規模多機能や訪問介護で働いた経験', '・子育てなどで離職した方の復職も歓迎', '',
    '経験', 'ショートステイ 訪問入浴 小規模多機能 介護老人保健施設',
    '資格', '介護福祉士 介護職員初任者研修 生活相談員 福祉用具専門相談員',
    '勤務地', '車通勤OK 転勤なし', '勤務地', '株式会社ハルセナ みずすき台デイサービス', '',
  ].join('\n');
  const found = requirementsOf(text);
  assert.deepEqual(found.lines, ['求める人材', '特になし（ブランクがある方も歓迎します）'], 'nothing is asked, and that is what is shown; the tags of 経験 and 資格 are not');
  assert.deepEqual(found.preferred, ['＼下記の資格をお持ちなら手当つきで優遇します／', '◆ 介護職員初任者研修（旧ヘルパー2級）', '◆ 介護福祉士（資格手当7,000〜9,000円/月）', '＼下記の施設での経験も大歓迎！／', '・小規模多機能や訪問介護で働いた経験', '・子育てなどで離職した方の復職も歓迎'], 'what is welcome is told apart, and is not a must-have');
  // a page of that board with nothing but the blocks of tags has no requirements
  assert.equal(requirementsOf('最終更新日：\n2026/09/30\n求人\n経験\nショートステイ 訪問入浴\n資格\n介護福祉士 生活相談員\nスキル\nフォークリフト 玉掛け\n勤務地\n車通勤OK\n'), null);
  // ... and on any other page the same words are headings of the page (the layout is that of one board)
  assert.deepEqual(lines('経験\n営業 販売 接客\n勤務地\n東京\n'), ['経験', '営業 販売 接客']);
});

test('a line of welcome in the middle of the list is not a must-have and does not end the list: the lines after it are read, and it is told apart as preferred', () => {
  const text = '応募資格\n◇普通自動車免許（AT限定可）\n◇経験ある方は優遇\n◇学歴不問\n給与\n月給20万円\n';
  assert.deepEqual(lines(text), ['応募資格', '◇普通自動車免許（AT限定可）', '◇学歴不問']);
  assert.deepEqual(preferred(text), ['◇経験ある方は優遇']);
  assert.deepEqual(lines('応募資格\n・営業経験3年以上\n※経験者優遇\n・普通自動車免許\n'), ['応募資格', '・営業経験3年以上', '・普通自動車免許']);
  assert.equal(requirementsOf('応募資格\n・営業経験3年以上\n').preferred, undefined, 'no key when nothing is preferred');
});

test('the heading of what is welcome ends the must-haves and its lines are the preferred ones, to the next heading; a must-have heading after it starts the must-haves again; preferred alone is no requirement', () => {
  const text = '求める人材\n【必須】\n普通自動車運転免許をお持ちの方\n【歓迎】\n・未経験者歓迎！\n・バスが好きな方\n給与\n月給20万\n';
  assert.deepEqual(lines(text), ['求める人材', '【必須】', '普通自動車運転免許をお持ちの方']);
  assert.deepEqual(preferred(text), ['【歓迎】', '・未経験者歓迎！', '・バスが好きな方']);
  const twice = '必須要件\n・C/C++の経験\n歓迎要件\n・オーディオの知見\n必須要件\n・英語の仕様書が読めること\n';
  assert.deepEqual(lines(twice), ['必須要件', '・C/C++の経験', '・英語の仕様書が読めること'], 'the heading again directly after the same heading is not repeated');
  assert.deepEqual(preferred(twice), ['歓迎要件', '・オーディオの知見']);
  assert.deepEqual(preferred('応募資格：必須要件\n・決算業務の経験（目安：5年以上）\n応募資格：歓迎要件\n・監査法人での経験\n'), ['応募資格：歓迎要件', '・監査法人での経験']);
  assert.deepEqual(preferred('Requirements\n- 3+ years of Python\nNice to have\n- Airflow\n- dbt\nBenefits\n- Remote\n'), ['Nice to have', '- Airflow', '- dbt']);
  assert.deepEqual(lines('求める経験（あれば望ましい）\n・Python\n応募資格\n・大卒\n'), ['応募資格', '・大卒'], 'a heading that says it is only desired is no heading of requirements');
  assert.deepEqual(preferred('求める経験（あれば望ましい）\n・Python\n応募資格\n・大卒\n'), ['求める経験（あれば望ましい）', '・Python']);
  assert.equal(requirementsOf('【歓迎スキル】\n・IFRSの知識\n【勤務地】\n東京\n'), null, 'preferred lines without a must-have are not shown');
});

test('a line that leads into a list of what is welcome (以下の経験を歓迎します) makes the list preferred: the items under it are not must-haves', () => {
  const text = '応募資格\n〇高専または大学（理系学部）卒業\n〇製造現場での品質管理の実務経験\n以下に当てはまる方はさらに歓迎します\n〇検査データを集計・分析した経験\n〇新しい検査工程の立ち上げ経験\n勤務地\n東京\n';
  assert.deepEqual(lines(text), ['応募資格', '〇高専または大学（理系学部）卒業', '〇製造現場での品質管理の実務経験']);
  assert.deepEqual(preferred(text), ['以下に当てはまる方はさらに歓迎します', '〇検査データを集計・分析した経験', '〇新しい検査工程の立ち上げ経験']);
  // a lead-in that asks (no word of welcome) is a line of the must-haves, with the items under it
  assert.deepEqual(lines('必要要件\n以下いずれかのご経験がある方\n■SaaS導入経験\n■APIを用いた開発経験\n'), ['必要要件', '以下いずれかのご経験がある方', '■SaaS導入経験', '■APIを用いた開発経験']);
});

test('"nothing is required" is a fact and stays among the must-haves (特になし, 不問, 未経験歓迎), even though it says welcome; a heading with such a thing on its line is a line with content', () => {
  assert.deepEqual(lines('求める人材\n特になし（資格のない方も歓迎します）\n勤務地\n東京\n'), ['求める人材', '特になし（資格のない方も歓迎します）']);
  assert.deepEqual(lines('応募資格\n不問\n'), ['応募資格', '不問']);
  assert.deepEqual(lines('応募資格\n学歴不問\n経験者優遇\n'), ['応募資格', '学歴不問']);
  assert.deepEqual(preferred('応募資格\n学歴不問\n経験者優遇\n'), ['経験者優遇']);
  assert.deepEqual(lines('応募資格\n普通自動車免許\n未経験者歓迎！\n・学歴不問\n'), ['応募資格', '普通自動車免許', '未経験者歓迎！', '・学歴不問']);
  assert.deepEqual(lines('応募資格：未経験者歓迎\n勤務地\n東京\n'), ['応募資格：未経験者歓迎'], 'the heading and the fact on one line, and nothing under it');
  assert.deepEqual(lines('応募資格：学歴・経験不問\n'), ['応募資格：学歴・経験不問']);
  assert.equal(requirementsOf('応募資格：調理経験者\n勤務地\n東京\n'), null, 'a heading with its first item on its line, and nothing more, is still not a section (a field of a form reads the same: 必須：氏名)');
});

test('a line that the page repeats is shown once, and a section that says nothing new is left out', () => {
  assert.deepEqual(lines('必須資格\n・不問\n必須資格\n不問\n必須資格\n不問\n給与\n月給20万\n'), ['必須資格', '・不問'], 'the same heading and the same fact, three times: once');
  assert.deepEqual(lines('応募資格\n・A\n求める人物像\n・B\n応募資格\n・A\n・C\n'), ['応募資格', '・A', '求める人物像', '・B', '応募資格', '・C'], 'a heading comes back when another has come between; the line already said does not');
  assert.deepEqual(lines('応募資格\n2027年3月に高専を卒業する見込みの方\n応募資格\n2026年3月までに高専を卒業した方\n'), ['応募資格', '2027年3月に高専を卒業する見込みの方', '2026年3月までに高専を卒業した方']);
  // 3 years and 5 years are two lines
  assert.deepEqual(lines('応募資格\n・3年以上の経験\n・5年以上の経験\n'), ['応募資格', '・3年以上の経験', '・5年以上の経験']);
});

test('a licence under 【取得資格】 inside the section is read; outside a section the same word (what is trained for after joining) is not a heading', () => {
  const text = '【応募資格】\n・高卒以上\n【取得資格】\n・普通自動車運転免許（ＡＴ限定可）\n※大型免許の取得支援あり\n\n【歓迎要件】\n・けん引免許があれば歓迎\n';
  assert.deepEqual(lines(text), ['【応募資格】', '・高卒以上', '【取得資格】', '・普通自動車運転免許（ＡＴ限定可）', '※大型免許の取得支援あり']);
  assert.deepEqual(preferred(text), ['【歓迎要件】', '・けん引免許があれば歓迎']);
  assert.equal(requirementsOf('入社後の流れ\n取得資格：\n1.販売士検定3級\n2.販売士検定2級\n研修のあとは本人の希望を聞いて配属を決めます。\n'), null);
});

test('the labels of what follows end the list: allowances, smoke-free workplace, the documents to send, the fields of an application form, a company\'s section; "the terms are those of the regular post" is no requirement', () => {
  for (const label of ['通勤手当', '受動喫煙対策', '賃金', '働く環境', '提出書類', '応募書類', '勤務先情報', '配属先情報', '社員割引', '社会保険', '氏名必須', 'ふりがな必須', 'メールアドレス必須', '電話番号必須', '生年月日必須', '●ゆうらぎ台グループについて', '■会社について']) {
    assert.deepEqual(lines(`応募資格\n営業経験3年以上\n${label}\n全額支給\n`), ['応募資格', '営業経験3年以上'], label);
  }
  // labels that the first sample of the third re-review found at the end of 100 to 350 outputs each: the sections that follow on the pages of job boards, the buttons of a page
  for (const label of ['応募情報', '採用プロセス', '採用フロー', '面接地', '勤務期間', '初任給', 'アピールポイント', '更新日', '勤務先の情報', '勤務先について', 'よくある質問', 'こだわり条件', '採用情報', '求人情報', '関連情報', '想定年収', '開発環境', '技術スタック', '部署の雰囲気', '職場の雰囲気', 'Other Information:', '続きを見る', '無料登録する']) {
    assert.deepEqual(lines(`応募資格\n営業経験3年以上\n${label}\n全額支給\n`), ['応募資格', '営業経験3年以上'], label);
  }
  assert.deepEqual(lines('応募資格\n営業経験3年以上\n年齢不問\n性別不問\n'), ['応募資格', '営業経験3年以上', '年齢不問', '性別不問'], 'a fact that begins with the word of a field is not the field');
  assert.equal(requirementsOf('試用期間\n3ヶ月\n条件：本採用時と同様\n給与\n月給20万\n'), null);
});

test('the preferred lines have a smaller limit of their own (PREFERRED_MAX_LINES, PREFERRED_MAX_CHARS) and truncated says that something was left out', () => {
  assert.deepEqual([PREFERRED_MAX_LINES, PREFERRED_MAX_CHARS], [6, 600]);
  const text = `応募資格\n・高卒以上\n歓迎スキル\n${Array.from({ length: 12 }, (_, n) => `・スキル${n + 1}`).join('\n')}\n`;
  const found = requirementsOf(text);
  assert.deepEqual(found.lines, ['応募資格', '・高卒以上']);
  assert.equal(found.preferred.length, 6);
  assert.equal(found.preferred[0], '歓迎スキル');
  assert.equal(found.truncated, true);
  const wide = requirementsOf(`応募資格\n・高卒以上\n歓迎スキル\n${Array.from({ length: 8 }, (_, n) => `・${n}${'い'.repeat(190)}`).join('\n')}\n`);
  assert.ok(wide.preferred.join('').length <= PREFERRED_MAX_CHARS);
  assert.equal(wide.truncated, true);
});

test('a line of decoration only is no line; the name of a licence with 研修 in it is an item of the list and not the heading of the training', () => {
  assert.deepEqual(lines('資格\n【求める人材】\n✅：必須条件\n￣￣￣￣￣\n◆未経験OK\n◆資格・経験・学歴不問\n勤務地\n東京\n'), ['資格', '【求める人材】', '✅：必須条件', '◆未経験OK', '◆資格・経験・学歴不問']);
  assert.deepEqual(lines('応募資格\n━━━━━━\n営業経験3年以上\n'), ['応募資格', '営業経験3年以上']);
  assert.deepEqual(lines('応募資格\n◆ 介護職員初任者研修（旧ヘルパー2級）\n◆ 普通自動車免許\n給与\n月給20万\n'), ['応募資格', '◆ 介護職員初任者研修（旧ヘルパー2級）', '◆ 普通自動車免許']);
  assert.deepEqual(lines('応募資格\n営業経験\n研修制度\n入社後研修あり\n'), ['応募資格', '営業経験'], 'the heading of the training does end the list');
  assert.deepEqual(lines('応募資格\n営業経験\n新入社員研修\n入社後に行います\n'), ['応募資格', '営業経験']);
});

test('a welcome in a note in brackets after the words of a demand is still the demand, whole; a line that is only a bracket of welcome is the welcome', () => {
  const text = '必須要件\n■店舗で5名以上のスタッフを指導した経験（複数店舗の運営に関わったことがあれば、なお望ましい）\n';
  assert.deepEqual(lines(text), ['必須要件', '■店舗で5名以上のスタッフを指導した経験（複数店舗の運営に関わったことがあれば、なお望ましい）']);
  assert.equal(requirementsOf(text).preferred, undefined);
  assert.deepEqual(preferred('応募資格\n・普通自動車免許\n(夜間の配送にも対応できる方歓迎)\n'), ['(夜間の配送にも対応できる方歓迎)']);
  // a line that says both that it is a must and that more is welcome is read as the demand
  assert.deepEqual(lines('応募資格\n調理経験必須、店長経験者は歓迎\n'), ['応募資格', '調理経験必須、店長経験者は歓迎']);
});

test('a heading that ends in the name of what it lists (【あれば活かせる経験】) starts the preferred list; a statement of welcome (【未経験・第二新卒歓迎】) is one preferred line and the list goes on as the must-haves', () => {
  const text = '対象となる方\n【未経験・第二新卒歓迎】\n■高卒以上　■要普通免許(AT限定可)\n【あれば活かせる経験】\n■住宅設備メーカーでの提案営業の経験\n■ルート営業の経験\n会社情報\n会社名\nルクセト住設\n';
  assert.deepEqual(lines(text), ['対象となる方', '■高卒以上　■要普通免許(AT限定可)']);
  assert.deepEqual(preferred(text), ['【未経験・第二新卒歓迎】', '【あれば活かせる経験】', '■住宅設備メーカーでの提案営業の経験', '■ルート営業の経験']);
});

test('the application form at the end of a page is no requirement: its 必須 badges label fields, and the lines of the form are not read', () => {
  const page = '応募資格\n・正看護師\n・臨床経験3年以上\n休日・休暇\n週休2日\n求人票名\n必須\n\n氏名必須\n姓\n名\n\nふりがな必須\n\nメールアドレス必須\n\n電話番号必須\n\nお持ちの資格\n必須\n※該当する資格をすべて選んでください\n看護師 准看護師 助産師\n個人情報の取り扱いについて\n';
  assert.deepEqual(lines(page), ['応募資格', '・正看護師', '・臨床経験3年以上']);
  assert.equal(requirementsOf('求人票名\n必須\n氏名必須\nふりがな必須\nメールアドレス必須\nお持ちの資格\n必須\n※該当する資格をすべて選んでください\n'), null, 'nothing but the form');
  // one field of a form on its own is not a form (a requirement can say 氏名 or 性別)
  assert.deepEqual(lines('応募資格\n性別\n不問\n勤務地\n東京\n'), ['応募資格', '性別', '不問']);
});

test('the heading of requirements that says it is the part that is welcome (応募資格（歓迎）, 応募条件(WANT)) starts the preferred lines; a line that says must and welcome is not such a heading', () => {
  const text = '応募資格（必須）\n・普通自動車免許\n応募資格（歓迎）\n・経験者\n・英語力\n給与\n月給20万\n';
  assert.deepEqual(lines(text), ['応募資格（必須）', '・普通自動車免許']);
  assert.deepEqual(preferred(text), ['応募資格（歓迎）', '・経験者', '・英語力']);
  assert.deepEqual(preferred('応募条件\n・高卒以上\n応募条件(WANT)\n・簿記2級\n'), ['応募条件(WANT)', '・簿記2級']);
});

test('inside a section a heading with its first item on its line is a line with content (必須：英会話スキル）; "nothing special is needed" in the many ways it is written is a fact', () => {
  assert.deepEqual(lines('求める人材\n必須：英会話スキル（TOEIC600点以上）\n勤務地\n東京\n'), ['求める人材', '必須：英会話スキル（TOEIC600点以上）']);
  assert.equal(requirementsOf('必須：英会話スキル（TOEIC600点以上）\n勤務地\n東京\n'), null, 'a heading with its item that starts a section still needs a line under it');
  for (const fact of ['特にこれといった資格や経験はありませんが、伝票の数字を丁寧に確かめられる方を歓迎します。', '有資格者（保育士・幼稚園教諭）、指導経験者優遇 資格無しでもOK。', '運転免許も保育士資格も特に必要ありません。あれば歓迎します', '特に学歴は問いません。調理経験者は歓迎']) {
    assert.deepEqual(lines(`資格・経験\n${fact}\n給与\n月給20万\n`), ['資格・経験', fact], fact);
  }
});

test('a longer item that names what is asked and has a word like 会社 in it (◆不動産会社での賃貸仲介の実務経験) is an item and not the heading of another section', () => {
  const text = '応募資格\n【必須要件】\n◆不動産会社での賃貸仲介の実務経験\n◆重要事項説明を担当した経験\n【歓迎要件】\n◆英語でのビジネス経験\n職種\n営業\n';
  assert.deepEqual(lines(text), ['応募資格', '【必須要件】', '◆不動産会社での賃貸仲介の実務経験', '◆重要事項説明を担当した経験']);
  assert.deepEqual(preferred(text), ['【歓迎要件】', '◆英語でのビジネス経験']);
  // the short heading of another section still ends the list
  assert.deepEqual(lines('応募資格\n営業経験\n会社概要\n東京都\n'), ['応募資格', '営業経験']);
  assert.deepEqual(lines('応募資格\n営業経験\n【会社情報】\n東京都\n'), ['応募資格', '営業経験']);
});

test('a cloud of tags under a heading (the keywords that a job board hangs on a page) is no requirement; a list of qualifications that says "any of" is; English words in a line are not tags', () => {
  const soup = '訪問入浴、口腔ケア、服薬の確認、送迎の添乗、記録の入力、普通自動車第一種運転免許（AT限定）、レクの企画、家族との面談、夜間の見守り、看取りの介助';
  assert.equal(requirementsOf(`〈求める人材〉\n${soup}\n`), null);
  assert.deepEqual(lines(`応募資格\n・看護師\n〈求める人材〉\n${soup}\n`), ['応募資格', '・看護師']);
  assert.deepEqual(lines('応募資格\n・看護師\n資格\n資格なしでOK 前職を活かせる 資格取得の費用補助 交通費あり 学歴不問 週3日から\n'), ['応募資格', '・看護師']);
  const anyOf = '栄養士、調理師、保育士、看護師、児童指導員、小学校教諭、社会福祉士、幼稚園教諭のいずれか';
  assert.deepEqual(lines(`応募資格\n${anyOf}\n`), ['応募資格', anyOf]);
  assert.deepEqual(lines('Requirements\nExperience with Python SQL AWS Docker Kubernetes Terraform\n'), ['Requirements', 'Experience with Python SQL AWS Docker Kubernetes Terraform']);
  // the 〈求める人材〉 of some recruiting systems holds the keywords of the page, even a short list of them; the same words under another heading are a line
  assert.equal(requirementsOf('〈求める人材〉\n接客、品出し、レジ打ち、売場の清掃\n'), null);
  assert.deepEqual(lines('〈求める人材〉\n・明るく元気な方\n・調理、販売の経験がある方\n'), ['〈求める人材〉', '・明るく元気な方', '・調理、販売の経験がある方']);
  assert.deepEqual(lines('求める人材\n接客、品出し、レジ打ち、売場の清掃\n'), ['求める人材', '接客、品出し、レジ打ち、売場の清掃']);
});

test('the breadcrumb of a page (・HOME>) and the English "About the company" end what was read, and a bare "requirements" in the breadcrumb is no section', () => {
  assert.deepEqual(lines('requirements\n・HOME>\n・募集要項>\n・仕事内容紹介\n＜求める人材＞\n・声をかけ合って作業を進められる方\n'), ['＜求める人材＞', '・声をかけ合って作業を進められる方']);
  // the title of the page's list of conditions (募集要項) after a navigation word is the next label, not a line of requirements
  assert.deepEqual(lines('requirement\n募集要項\n応募資格\n普通自動車免許\n勤務地\n東京\n'), ['応募資格', '普通自動車免許']);
  assert.equal(requirementsOf('requirement\n募集要項\n'), null);
  assert.deepEqual(lines('Requirements:\n- Python\n- SQL\nAbout Quillfen Kitchen Equipment\nWe make ovens for small bakeries across the country.\n'), ['Requirements:', '- Python', '- SQL']);
});

test('a banner of welcome around a demand (＼インテリア業界は初めての方も大歓迎／ 接客販売の仕事を半年以上経験された方) leaves the demand a must-have; a line that is only the banner is the welcome', () => {
  const demand = '＼インテリア業界は初めての方も大歓迎／＼20代～40代活躍中／　接客販売の仕事を半年以上経験された方（アパレル、雑貨、飲食など）';
  const found = requirementsOf(`応募資格・条件\n${demand}\n勤務先情報\n駅から徒歩5分の本社ビル\n`);
  assert.deepEqual(found.lines, ['応募資格・条件', demand]);
  assert.equal(found.preferred, undefined);
  assert.deepEqual(preferred('応募資格\n・普通自動車免許\n＼未経験者の方も大歓迎／\n'), undefined, 'the banner alone says nothing is required: that is a fact and stays among the must-haves');
  assert.deepEqual(lines('応募資格\n・普通自動車免許\n＼未経験者の方も大歓迎／\n'), ['応募資格', '・普通自動車免許', '＼未経験者の方も大歓迎／']);
  assert.deepEqual(preferred('応募資格\n・普通自動車免許\n＼経験者は大歓迎／\n'), ['＼経験者は大歓迎／']);
});

test('on an Airワーク page any short label with a line of tags under it is a block of tags (事業への興味, 好みのワークスタイル), not only 経験, スキル and 資格', () => {
  const text = '最終更新日：\n2026/09/30\n求める人材\n応募資格\n卒業見込み校：大学院（博士）、大学院（修士）、大学、短大\n事業への興味\n人・世の中の安全を守りたい 健康促進に携わりたい 地域貢献に携わりたい\n好みのワークスタイル\n女性が働きやすい環境で働ける 若手が裁量を持てる環境\n勤務地\n東京\n';
  assert.deepEqual(lines(text), ['求める人材', '応募資格', '卒業見込み校：大学院（博士）、大学院（修士）、大学、短大']);
  // on another page the same label and line are a section's lines
  assert.deepEqual(lines('応募資格\n営業経験\n事業への興味\n人・世の中の安全を守りたい 健康促進に携わりたい\n'), ['応募資格', '営業経験', '事業への興味', '人・世の中の安全を守りたい 健康促進に携わりたい']);
});

test('a bracket that is only the label of welcome (レジ経験（歓迎）) makes the line a welcome line; "there is no must-have" is a fact; "it is not a must" does not make a demand of a welcome line', () => {
  const text = '応募資格\n・高卒以上\nレジ経験（歓迎）\n日商簿記検定2級合格者（優遇）\n（歓迎）宅地建物取引士、CADソフトの利用経験\n・普通自動車免許\n';
  assert.deepEqual(lines(text), ['応募資格', '・高卒以上', '・普通自動車免許']);
  assert.deepEqual(preferred(text), ['レジ経験（歓迎）', '日商簿記検定2級合格者（優遇）', '（歓迎）宅地建物取引士、CADソフトの利用経験']);
  const fact = '必須条件はありません。販売のご経験がある方は歓迎します';
  assert.deepEqual(lines(`応募資格\n${fact}\n`), ['応募資格', fact]);
  assert.deepEqual(preferred('応募資格\n・高卒以上\n歓迎する経験（必須ではありません）\n'), ['歓迎する経験（必須ではありません）']);
});

// ---- the re-review of 2026-10-27: the small fixes --------------------------------------------------------------------------------------------------------------------------------------
test('a dashed label (---魅力---, ---働く環境について---, ＝＝＝会社概要＝＝＝) ends the list, in the must-haves and in the preferred lines; a dashed heading of requirements is read as the heading it says', () => {
  const text = '求めるスキル\n・営業経験3年以上\n---魅力---\n・年間休日125日\n--- 働く環境について---\n・フレックス\n---選考フロー---\n書類選考\n';
  assert.deepEqual(lines(text), ['求めるスキル', '・営業経験3年以上']);
  assert.deepEqual(lines('応募資格\n・簿記2級\n＝＝＝会社概要＝＝＝\n東京都\n'), ['応募資格', '・簿記2級']);
  assert.deepEqual(preferred('応募資格\n・簿記2級\n歓迎スキル\n・英語\n---福利厚生---\n・社保完備\n'), ['歓迎スキル', '・英語']);
  // a page in the shape of the hrmos.co page of the review: the list of the desired skills ran on into the company
  const hrmos = '--- 募集内容および求めるスキル---\n必須条件\n・Java言語での開発経験　3年以上\n歓迎条件\n・在庫管理システムの構築経験\n---会社概要---\n当社は、物流倉庫向けの管理システムを開発しています。\n';
  assert.deepEqual(lines(hrmos), ['必須条件', '・Java言語での開発経験　3年以上']);
  assert.deepEqual(preferred(hrmos), ['歓迎条件', '・在庫管理システムの構築経験']);
  // a dashed heading of requirements opens a section, written as the page wrote it; lines of dashes only are nothing
  assert.deepEqual(lines('---魅力---\n福利厚生が充実\n---応募必須条件---\n・普通自動車免許\n---選考フロー---\n書類選考\n'), ['---応募必須条件---', '・普通自動車免許']);
  assert.deepEqual(lines('応募資格\n---------\n・簿記2級\n'), ['応募資格', '・簿記2級']);
  // a dash in front of an item is no label
  assert.deepEqual(lines('応募資格\n- 簿記2級\n- 英語\n'), ['応募資格', '- 簿記2級', '- 英語']);
});

test('an "apply here" line is dropped, the list goes on; a nothing-is-required line that begins like a label is a fact and not a label (■職種・業界経験一切不問)', () => {
  assert.deepEqual(lines('応募資格\n営業経験3年以上\nご応募はこちら\n・マイページからのご応募はこちら\nエントリーはこちらから\n普通自動車免許\n'), ['応募資格', '営業経験3年以上', '普通自動車免許']);
  assert.deepEqual(lines('応募資格\n■職種・業界経験一切不問\n勤務地\n東京\n'), ['応募資格', '■職種・業界経験一切不問']);
  assert.deepEqual(lines('応募資格\n【未経験歓迎】\n・普通自動車免許\n【職種】\n営業\n'), ['応募資格', '【未経験歓迎】', '・普通自動車免許']);
  assert.deepEqual(lines('応募資格\n営業経験\n■職種\n営業\n'), ['応募資格', '営業経験'], 'the label of the next section still ends the list');
});

test('an item marked (望ましい), (尚可) or (あると望ましい) is preferred; a longer note in brackets after a demand is not a label', () => {
  const text = '応募資格\n・簿記2級\n・Python経験（望ましい）\n・SQL（尚可）\n・英語（あると望ましい）\n・3年以上の経験（5年程度が望ましい）\n';
  assert.deepEqual(lines(text), ['応募資格', '・簿記2級', '・3年以上の経験（5年程度が望ましい）']);
  assert.deepEqual(preferred(text), ['・Python経験（望ましい）', '・SQL（尚可）', '・英語（あると望ましい）']);
});

test('on an Airワーク page a label with bullets or a plain "nothing is required" under it is a section of the page, not a block of tags (【経験・スキル】 ⭐学歴不問 ⭐経験不問 ※例外事由3号のイ：39歳まで); the tags under the same label are still tags', () => {
  const text = '最終更新日：\n2026/09/30\n求める人材\n【必須条件】\n✅普通自動車運転免許\n\n【経験・スキル】\n⭐学歴不問\n⭐経験不問\n※例外事由3号のイ：39歳まで\n長期キャリア形成のため\n\n【こんな方にオススメ】\n⏩接客が好きな方\n勤務地\n東京\n';
  assert.deepEqual(lines(text), ['求める人材', '【必須条件】', '✅普通自動車運転免許', '【経験・スキル】', '⭐学歴不問', '⭐経験不問', '※例外事由3号のイ：39歳まで']); // (the line after the age cap, 長期キャリア形成のため, reads as the heading of a section about the career, as it did: it ends the list)
  assert.deepEqual(lines('最終更新日：\n2026/09/30\n求める人材\n【経験・スキル】\n学歴不問 / 経験不問\n勤務地\n東京\n'), ['求める人材', '【経験・スキル】', '学歴不問 / 経験不問']);
  assert.equal(requirementsOf('最終更新日：\n2026/09/30\n経験\nショートステイ 訪問入浴\n資格\n介護福祉士\n'), null);
  // ... also when the tags begin with a figure (2級造園施工管理技士), and when they say 未経験 or 不問 (the tags of the board are not the page's lines: only a label in brackets is)
  assert.equal(requirementsOf('最終更新日：\n2026/09/30\n資格\n2級造園施工管理技士 樹木医補 小型車両系建設機械\n経験\n未経験歓迎 経験者優遇 ブランクOK\n'), null);
});

test('the limits can be set by the caller: the public version quotes at most 600 characters of must-haves and 300 of preferred lines (short quotes, never the whole text); the defaults are those of --source-text full', () => {
  assert.deepEqual({ ...EXCERPT_REQUIREMENTS }, { maxChars: 600, preferredMaxChars: 300 });
  const line = (n) => `・${String(n).padStart(2, '0')}${'あ'.repeat(97)}`; // 100 characters
  const text = `応募資格\n${Array.from({ length: 10 }, (_, n) => line(n)).join('\n')}\n歓迎スキル\n${Array.from({ length: 6 }, (_, n) => line(n + 20)).join('\n')}\n`;
  const full = requirementsOf(text);
  assert.equal(full.lines.length, 11, 'the heading and ten lines: 1,004 characters, within the 1,200 of --source-text full');
  assert.equal(full.preferred.length, 6, 'the heading and five lines of the preferred ones: 600');
  const quote = requirementsOf(text, EXCERPT_REQUIREMENTS);
  assert.ok(quote.lines.join('').length <= 600 && quote.lines.length === 6, `the heading and five lines: ${quote.lines.join('').length}`);
  assert.ok(quote.preferred.join('').length <= 300 && quote.preferred.length === 3, `the heading and two lines: ${quote.preferred.join('').length}`);
  assert.equal(quote.truncated, true);
  // the first lines are the same ones, in the same order
  assert.deepEqual(quote.lines, full.lines.slice(0, 6));
  assert.deepEqual(requirementsOf('応募資格\n・簿記2級\n', EXCERPT_REQUIREMENTS), { lines: ['応募資格', '・簿記2級'] });
});

// ---- the third review of 2026-10-27: two regressions and a trade --------------------------------------------------------------------------------------------------------------------------
test('R1: on an Airワーク page a line of dates with blanks (2023 年 9 月～ 2026 年 3 月に卒業した方) is not a line of tags, so the label above it (既卒学生) is a line of the section and not the end of it', () => {
  const text = '最終更新日：\n2026/06/03\n求める人材\n応募資格\n\n既卒学生\n2023 年 9 月～ 2026 年 3 月に卒業した方\n\n第二新卒の方、留学生の方も応募できます\n\n勤務地\n東京\n';
  assert.deepEqual(lines(text), ['求める人材', '応募資格', '既卒学生', '2023 年 9 月～ 2026 年 3 月に卒業した方', '第二新卒の方、留学生の方も応募できます']);
  // tags that begin with a figure are still tags (the fix is for dates, not for figures)
  assert.equal(requirementsOf('最終更新日：\n2026/09/30\n資格\n2級造園施工管理技士 樹木医補 小型車両系建設機械\n'), null);
  assert.deepEqual(lines('最終更新日：\n2026/06/03\n求める人材\n応募資格\n卒業見込み校：大学院（博士）、大学\n事業への興味\n人・世の中の安全を守りたい 健康促進に携わりたい 地域貢献に携わりたい\n勤務地\n東京\n'), ['求める人材', '応募資格', '卒業見込み校：大学院（博士）、大学'], 'a label with tags under it is still a block of tags');
});

test('R2: a dashed sub-label inside the requirements (--共通--, ＝＝以下の2点に当てはまる方＝＝) is a line of the list; a dashed label that names another section ends it', () => {
  const engage = '応募資格・条件\n学歴不問 / 未経験OK\n＝＝以下の2点に当てはまる方＝＝\n■調理師免許をお持ちの方\n■食品衛生責任者の講習を受けた方\n\n◎学歴、職歴の長さやブランクは問いません。\n募集人数・募集背景\n増員\n';
  assert.deepEqual(lines(engage), ['応募資格・条件', '学歴不問 / 未経験OK', '＝＝以下の2点に当てはまる方＝＝', '■調理師免許をお持ちの方', '■食品衛生責任者の講習を受けた方', '◎学歴、職歴の長さやブランクは問いません。']);
  const hrmos = '■ 募集要件\n（必須要件）\n--共通--\n・数字を正確に扱う仕事に誇りを持てる方\n--領域別（番号は担当する領域を表します）--\n１）\n・月次決算（2年以上）または税務申告（1年以上）のご経験がある方\n・会計システムの導入～運用（いずれか2年以上）のご経験がある方\n---会社概要---\n当社は、物流倉庫向けの管理システムを開発しています。\n';
  assert.deepEqual(lines(hrmos), ['（必須要件）', '--共通--', '・数字を正確に扱う仕事に誇りを持てる方', '--領域別（番号は担当する領域を表します）--', '１）', '・月次決算（2年以上）または税務申告（1年以上）のご経験がある方', '・会計システムの導入～運用（いずれか2年以上）のご経験がある方']);
  // the labels of the other sections still end it, whatever else the label says
  for (const label of ['---魅力---', '---働く環境について---', '＝＝＝会社概要＝＝＝', '---配属先情報---', '---選考フロー---', '---業務の魅力---', '--- 社長からひとこと ---']) assert.deepEqual(lines(`応募資格\n・簿記2級\n${label}\n福利厚生が充実\n`), ['応募資格', '・簿記2級'], label);
});

test('R3: the banner of a block of recommendation (＼⭐こんな方にオススメ⭐／) or of boasting (＼⭐️飲食や販売から転職した先輩が多数活躍中！⭐️／) ends the list after the facts that it kept; the facts stay', () => {
  const text = '求める人材\n■学歴不問\n■職種未経験OK\n■業種未経験OK\n\n未経験歓迎\n\n＼⭐こんな方にオススメ⭐／\n・ものづくりの現場で手に職をつけたい方\n・寮つきの職場で新生活を始めたい方\n\n＼⭐️飲食や販売から転職した先輩が多数活躍中！⭐️／\n検品スタッフ\n梱包\n勤務地\n東京\n';
  assert.deepEqual(lines(text), ['求める人材', '■学歴不問', '■職種未経験OK', '■業種未経験OK', '未経験歓迎']);
  // a banner that says nothing is required, or welcome, is what it was: a fact, or a preferred line
  assert.deepEqual(lines('求める人材\n⭐＼ 経験・知識は一切不問 ／⭐\n・普通自動車免許\n'), ['求める人材', '⭐＼ 経験・知識は一切不問 ／⭐', '・普通自動車免許']);
  assert.deepEqual(preferred('応募資格\n・普通自動車免許\n＼経験者は大歓迎／\n'), ['＼経験者は大歓迎／']);
  // a short label of recommendation without a banner ends it as well
  assert.deepEqual(lines('求める人材\n✅ 調理師免許をお持ちの方\n✨ 向いている人 ✨\n✅ 料理が好きな人\n'), ['求める人材', '✅ 調理師免許をお持ちの方']);
});

test('R3: a line that says who is active there (★20代・30代活躍中, 男女問わず活躍中) is no demand: it is preferred, whatever its mark; "currently active in" as a demand stays', () => {
  const text = '求める人材\n【学歴・経験不問】\n★未経験者・第二新卒者歓迎\n★20代・30代活躍中\n★男女問わず活躍中（女性店長活躍中）\n【必須】\n普通自動車免許（AT限定可）\n35歳以下（長期キャリア形成のため）\n';
  assert.deepEqual(lines(text), ['求める人材', '【学歴・経験不問】', '【必須】', '普通自動車免許（AT限定可）', '35歳以下（長期キャリア形成のため）']);
  assert.deepEqual(preferred(text), ['★未経験者・第二新卒者歓迎', '★20代・30代活躍中', '★男女問わず活躍中（女性店長活躍中）']);
  assert.deepEqual(lines('応募資格\nIT業界でご活躍中の方\n'), ['応募資格', 'IT業界でご活躍中の方']);
  assert.deepEqual(preferred('応募資格\n普通自動車免許\n活躍している先輩たちの前職は、花屋やパン屋などさまざま。手厚くサポートします♪\n'), ['活躍している先輩たちの前職は、花屋やパン屋などさまざま。手厚くサポートします♪']);
});

test('R3: a line made only of a quotation (「いつか自分でアプリを作りたい」: what a candidate may say) is preferred; a sentence that has a quotation in it is not', () => {
  const text = '応募条件\n学歴不問\n未経験OK\n【社会人経験・学歴・年齢不問】\n「いつか自分でアプリを作りたい」\n「ものづくりに興味がある」\n';
  assert.deepEqual(lines(text), ['応募条件', '学歴不問', '未経験OK', '【社会人経験・学歴・年齢不問】']);
  assert.deepEqual(preferred(text), ['「いつか自分でアプリを作りたい」', '「ものづくりに興味がある」']);
  assert.deepEqual(lines('求める人物像\n「もっと使いやすくするには」を考え、手を動かせる方\n'), ['求める人物像', '「もっと使いやすくするには」を考え、手を動かせる方']);
});

test('R3: a line led by a star or a fast-forward mark is a line like any other: the wishes under 求める人物像 stay; only what says who is active there is preferred', () => {
  const text = '求める人物像\n★販売を通じて商品知識/接客スキルを高めたい方\n★社歴が浅くても、早いうちから店づくりを任されたい方\n⏩ 30代活躍中\n';
  assert.deepEqual(lines(text), ['求める人物像', '★販売を通じて商品知識/接客スキルを高めたい方', '★社歴が浅くても、早いうちから店づくりを任されたい方']);
  assert.deepEqual(preferred(text), ['⏩ 30代活躍中']);
});

test('R3: a banner at the head of a list says nothing and is passed over (＼工場デビュー応援！／ ・資格不問); a banner after the facts ends the list; a banner with a demand, nothing required or welcome in it is what it says', () => {
  assert.deepEqual(lines('求める人材\n＼工場デビュー応援！／\n・資格不問\n・経験不問\n'), ['求める人材', '・資格不問', '・経験不問']);
  assert.deepEqual(lines('求める人材\n・資格不問\n＼こんなステップで正社員を目指せます！／\n最初の半年はアルバイトとして勤務\n→ その後、正社員に登用\n'), ['求める人材', '・資格不問']);
  assert.deepEqual(lines('応募資格\n＼医療事務・未経験OK／\nExcelでの集計経験があればOK\n'), ['応募資格', '＼医療事務・未経験OK／']);
  assert.deepEqual(preferred('応募資格\n＼医療事務・未経験OK／\nExcelでの集計経験があればOK\n'), ['Excelでの集計経験があればOK']);
  assert.deepEqual(lines('応募資格\n＼ 応募資格はなし ／\n＼資格や運転経験のないかたもOK　先輩が丁寧に同乗指導／\n'), ['応募資格', '＼ 応募資格はなし ／', '＼資格や運転経験のないかたもOK　先輩が丁寧に同乗指導／']);
  assert.deepEqual(lines('応募資格\n・簿記2級\n＼28歳までの方を募集！／\n'), ['応募資格', '・簿記2級', '＼28歳までの方を募集！／']);
});

test('R3: a sentence that has ピッタリ in it is a line; the label of a recommendation (＜このような方おすすめ＞, こんな方にピッタリ) is not', () => {
  assert.deepEqual(lines('応募資格\n朝型の生活リズムの方にピッタリの仕事です！\n☆年齢制限あり・・・35歳以下の方\n'), ['応募資格', '朝型の生活リズムの方にピッタリの仕事です！', '☆年齢制限あり・・・35歳以下の方']);
  assert.deepEqual(lines('資格\n・学歴・経験不問\n＜このような方おすすめ＞\n・明るく元気な対応ができる方\n'), ['資格', '・学歴・経験不問']);
  assert.deepEqual(lines('求める人材\n◆こんな方にピッタリ！\n◎ 倉庫の仕事は初めてという方\n'), undefined);
});

test('R3: a heading of the skills and experience that can be put to use (活かせるスキル・経験) is a heading of what is preferred, with or without 必須ではありません', () => {
  const text = '対象となる方\n・学歴不問\n・未経験歓迎\n活かせるスキル・経験\n・Excelで表を作れる方\n・電話での受付や予約対応の経験がある方\n';
  assert.deepEqual(lines(text), ['対象となる方', '・学歴不問', '・未経験歓迎']);
  assert.deepEqual(preferred(text), ['活かせるスキル・経験', '・Excelで表を作れる方', '・電話での受付や予約対応の経験がある方']);
  assert.deepEqual(preferred('応募資格\n・簿記2級\n＜活かせるスキル・経験＞※必須ではありません\n◎営業の経験\n'), ['＜活かせるスキル・経験＞※必須ではありません', '◎営業の経験']);  // when it is all that the list has, it is the list
  assert.deepEqual(lines('対象となる方\n【活かせる経験・スキル】\n＊売場づくり・在庫の管理・アルバイトの育成\n＊カフェでのドリンク作りや接客の経験\n'), ['対象となる方', '【活かせる経験・スキル】', '＊売場づくり・在庫の管理・アルバイトの育成', '＊カフェでのドリンク作りや接客の経験']);
});

test('R3: the notice of an age limit (年齢の条件と理由：あり) is a demand: it is read behind a block of recommendation that ended the list, and among the preferred lines it is a must-have of its own', () => {
  const notice = '年齢の条件と理由：あり（例外事由1号・60歳未満（定年のため））';
  // behind the recommendation that ended the list
  assert.deepEqual(lines(`求める人材\n・普通自動車免許\n＜こんな方にピッタリ＞\n・コツコツ作業が好きな方\n${notice}\n待遇\n月給20万円\n`), ['求める人材', '・普通自動車免許', notice]);
  assert.deepEqual(lines(`資格\n＜こんな方におすすめ＞\n・機械が好きな方\n${notice}\n`), [notice], 'a list that was all recommendation leaves the notice');
  // among the preferred lines: not a preference
  const text = `応募資格\n・普通自動車免許\n【歓迎】\n・フォークリフト免許\n${notice}\n`;
  assert.deepEqual(lines(text), ['応募資格', '・普通自動車免許', notice]);
  assert.deepEqual(preferred(text), ['【歓迎】', '・フォークリフト免許']);
  // the bounds: outside the requirements it is not read, and behind the heading of another section it is not read either
  assert.equal(requirementsOf(`待遇\n月給20万円\n${notice}\n`), null);
  assert.deepEqual(lines(`求める人材\n・普通自動車免許\n＜こんな方にピッタリ＞\n・コツコツ作業が好きな方\n福利厚生\n社会保険完備\n${notice}\n`), ['求める人材', '・普通自動車免許']);
});

test('a line with a mark of an item, blanks and English words in it (・日本語での読み書きと会話が不自由なく可能なこと / Fluent Japanese for daily work) is an item and not a cloud of tags; the benefits joined behind several marks are still a cloud', () => {
  const language = '・日本語での読み書きと会話が不自由なく可能なこと / Fluent Japanese for daily work';
  assert.deepEqual(lines(`必要な条件/経験\n・営業経験1年以上\n${language}\n望ましい経験/スキル\n・法人向け営業経験\n`), ['必要な条件/経験', '・営業経験1年以上', language]);
  assert.deepEqual(lines('応募資格\n・コンテナ技術（ECS / EKS / Kubernetes 等）を用いたシステム開発経験\n'), ['応募資格', '・コンテナ技術（ECS / EKS / Kubernetes 等）を用いたシステム開発経験']);
  assert.deepEqual(lines('応募資格\n・普通自動車免許\n◆社会保険完備　◆年次有給休暇　◆交通費規定支給　◆残業手当　◆制服貸与　◆車通勤可　◆賞与年２回\n'), ['応募資格', '・普通自動車免許']);
});
