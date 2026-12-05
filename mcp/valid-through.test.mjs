// Run: node --test mcp/valid-through.test.mjs
// valid-through.mjs: the day a page says its posting is open until (the validThrough of the JobPosting JSON-LD), read out of the raw JSON-LD for the serving file, and the test of whether it has
// passed. The owner's rule of 2026-10-17: 1,414 postings carry a validThrough in the past and nobody has checked those dates; HRMOS writes the day of the crawl plus five years, so its value
// is no date of the posting. A posting whose date has passed is flagged (valid_through_passed) and not hidden. The expected values are written out by hand.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { DatabaseSync, skip, tempDir } from './testdb.mjs';

const { CLOSED_TEXT_TABLE, VALID_THROUGH_TABLE, closedNoticeOf, closedTextInfo, createClosedTextTable, deriveClosedText, deriveValidThrough, jstDay, passed, validThroughInfo, validThroughOf } = await import('./valid-through.mjs');
const tmp = tempDir('jc-valid');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const posting = (extra = {}) => ({ '@context': 'https://schema.org', '@type': 'JobPosting', title: '経理', datePosted: '2026-01-10', ...extra });

test('the day is read from the JobPosting: a date or a date with a time and an offset, in an object, a list of objects or a @graph', () => {
  assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: '2026-03-31' }))), '2026-03-31');
  assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: '2026-03-31T23:59:59+09:00' }))), '2026-03-31', 'the day as the page writes it, not shifted by an offset');
  assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: '2026-03-31T00:00' }))), '2026-03-31');
  assert.equal(validThroughOf(JSON.stringify([{ '@type': 'Organization', name: 'A' }, posting({ validThrough: '2026-04-30' })])), '2026-04-30', 'a list of objects, one of them the posting');
  assert.equal(validThroughOf(JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite' }, posting({ validThrough: '2026-05-31' })] })), '2026-05-31', 'a @graph');
  assert.equal(validThroughOf(JSON.stringify(posting({ '@type': ['JobPosting', 'Thing'], validThrough: '2026-06-30' }))), '2026-06-30', 'a type that is a list');
  assert.equal(validThroughOf(JSON.stringify(posting({ '@type': 'jobposting', validThrough: '2026-06-30' }))), '2026-06-30', 'the case of the type does not matter');
});

test('what is no date is none: no key, text that is no date, an impossible day, a number, an object, JSON that is not JSON, nothing at all', () => {
  assert.equal(validThroughOf(JSON.stringify(posting())), null, 'no validThrough');
  for (const bad of ['', 'ASAP', 'until filled', '2026/03/31', '31-03-2026', '2026-13-01', '2026-02-30', '2026-00-10', '2026-03-00', '26-03-31', 20260331, null, { date: '2026-03-31' }, ['2026-03-31']]) {
    assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: bad }))), null, JSON.stringify(bad));
  }
  assert.equal(validThroughOf('{not json'), null);
  assert.equal(validThroughOf(''), null);
  assert.equal(validThroughOf(null), null);
  assert.equal(validThroughOf(undefined), null);
  assert.equal(validThroughOf('"2026-03-31"'), null, 'a string is no object');
  assert.equal(validThroughOf(JSON.stringify({ '@type': 'Organization', validThrough: '2026-03-31' })), null, 'not a JobPosting');
  assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: '2028-02-29' }))), '2028-02-29', 'a leap day is a day');
  assert.equal(validThroughOf(JSON.stringify(posting({ validThrough: '2027-02-29' }))), null, 'and 2027 has none');
});

test('a page that holds several postings says nothing of one of them: with two JobPostings there is no day', () => {
  const two = JSON.stringify([posting({ validThrough: '2026-03-31' }), posting({ validThrough: '2026-06-30' })]);
  assert.equal(validThroughOf(two), null);
  const same = JSON.stringify([posting({ validThrough: '2026-03-31' }), posting({ validThrough: '2026-03-31' })]);
  assert.equal(validThroughOf(same), null, 'not even when they agree: the page is a list');
});

test('HRMOS is ignored: its validThrough is the day of the crawl plus five years, which is no date of the posting', () => {
  const json = JSON.stringify(posting({ validThrough: '2031-10-09' }));
  assert.equal(validThroughOf(json, 'hrmos'), null);
  assert.equal(validThroughOf(json, 'HRMOS'), null);
  assert.equal(validThroughOf(json, 'jposting'), '2031-10-09', 'the other sources are read');
  assert.equal(validThroughOf(json), '2031-10-09', 'a source that is not named is read');
});

test('a posting is open through its day: the date has passed when it is before today, and today is not before today', () => {
  assert.equal(passed('2026-10-16', '2026-10-17'), true);
  assert.equal(passed('2026-10-17', '2026-10-17'), false);
  assert.equal(passed('2026-10-18', '2026-10-17'), false);
  assert.equal(passed(null, '2026-10-17'), false);
  assert.equal(passed(undefined, '2026-10-17'), false);
  assert.equal(passed('2026-10-16', undefined), false, 'with no clock nothing has passed');
});

const makeDb = (name, rows, { jsonLd = true } = {}) => {
  const db = new DatabaseSync(join(tmp.dir, `${name}.sqlite`));
  db.exec(`CREATE TABLE jobs (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, source TEXT, page_type TEXT${jsonLd ? ', json_ld TEXT' : ''}, PRIMARY KEY (hojin_bango, final_url))`);
  const put = db.prepare(`INSERT INTO jobs (hojin_bango, final_url, source, page_type${jsonLd ? ', json_ld' : ''}) VALUES (?, ?, ?, ?${jsonLd ? ', ?' : ''})`);
  for (const [id, url, source, pageType, json] of rows) put.run(...(jsonLd ? [id, url, source, pageType, json] : [id, url, source, pageType]));
  return db;
};

t('the table is made from the main file: a posting with a day, not HRMOS, not a page that lists openings, in the order of the key; the day of one that has none is not there', () => {
  const db = makeDb('derive', [
    ['2', 'https://b.example/1', 'json_ld', 'jd', JSON.stringify(posting({ validThrough: '2026-03-31' }))],
    ['1', 'https://a.example/1', 'jposting', 'jd', JSON.stringify(posting({ validThrough: '2026-12-31T23:59:59+09:00' }))],
    ['1', 'https://a.example/2', 'hrmos', 'jd', JSON.stringify(posting({ validThrough: '2031-10-09' }))],
    ['1', 'https://a.example/3', 'json_ld', 'jd_list', JSON.stringify(posting({ validThrough: '2026-03-31' }))],
    ['1', 'https://a.example/4', 'json_ld', 'jd', JSON.stringify(posting())],
    ['1', 'https://a.example/5', 'json_ld', 'jd', null],
    ['1', 'https://a.example/6', 'json_ld', 'jd', '{broken'],
  ]);
  try {
    assert.deepEqual(deriveValidThrough(db), [
      { hojin_bango: '1', final_url: 'https://a.example/1', valid_through: '2026-12-31' },
      { hojin_bango: '2', final_url: 'https://b.example/1', valid_through: '2026-03-31' },
    ]);
    assert.deepEqual(deriveValidThrough(makeDb('derive-none', [], {}) ), [], 'no posting, no row');
    assert.deepEqual(deriveValidThrough(makeDb('derive-nojsonld', [['1', 'https://a.example/1', 'json_ld', 'jd']], { jsonLd: false })), [], 'a file with no json_ld column has no day to read');
  } finally { db.close(); }
});

t('a page typed jd_list that is one posting by its address (fields/page-kind.mjs) has its day read too; a list, a search and a page that no mark tells do not (found by the review before a deploy)', () => {
  const json = JSON.stringify(posting({ validThrough: '2026-03-31' }));
  const db = makeDb('derive-kinds', [
    ['1', 'https://a.example/job/20481001/', 'json_ld', 'jd_list', json],
    ['1', 'https://a.example/search/?page=2', 'json_ld', 'jd_list', json],
    ['1', 'https://a.example/careers', 'json_ld', 'jd_list', json],
    ['1', 'https://a.example/job/20481002/', 'json_ld', 'jd', json],
  ]);
  try {
    assert.deepEqual(deriveValidThrough(db).map((r) => r.final_url), ['https://a.example/job/20481001/', 'https://a.example/job/20481002/']);
  } finally { db.close(); }
});

t('it reads another schema of the same connection, which is how the serving file is made from the main file attached to it; the name of a schema is a plain name', () => {
  const db = makeDb('attached', [['1', 'https://a.example/1', 'json_ld', 'jd', JSON.stringify(posting({ validThrough: '2026-03-31' }))]]);
  try {
    const other = new DatabaseSync(':memory:');
    try {
      other.exec(`ATTACH DATABASE '${join(tmp.dir, 'attached.sqlite')}' AS src`);
      assert.deepEqual(deriveValidThrough(other, { schema: 'src' }), [{ hojin_bango: '1', final_url: 'https://a.example/1', valid_through: '2026-03-31' }]);
      assert.throws(() => deriveValidThrough(other, { schema: 'src; DROP TABLE jobs' }), RangeError);
    } finally { other.close(); }
  } finally { db.close(); }
});

t('the server reads the table when the file has it, with its key and its day; without it, or with a column missing, the flag is not offered and the reason is told', () => {
  const none = makeDb('info-none', []);
  const good = makeDb('info-good', []);
  const lacking = makeDb('info-lacking', []);
  try {
    assert.deepEqual(validThroughInfo(none), { available: false, reason: `the file has no table ${VALID_THROUGH_TABLE}` });
    good.exec(`CREATE TABLE ${VALID_THROUGH_TABLE} (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, valid_through TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
    assert.deepEqual(validThroughInfo(good), { available: true, reason: null });
    lacking.exec(`CREATE TABLE ${VALID_THROUGH_TABLE} (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
    assert.deepEqual(validThroughInfo(lacking), { available: false, reason: `table ${VALID_THROUGH_TABLE} has no column valid_through` });
  } finally { none.close(); good.close(); lacking.close(); }
});

test('today is the day in Japan: the pages write their days there, so a posting that ends on the 31st is open until midnight of Japan, whatever the clock of the machine says', () => {
  assert.equal(jstDay(new Date('2026-10-17T14:59:59Z')), '2026-10-17');
  assert.equal(jstDay(new Date('2026-10-17T15:00:00Z')), '2026-10-18', 'midnight of Japan');
  assert.equal(jstDay(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01', 'a time in milliseconds too');
  assert.match(jstDay(new Date()), /^\d{4}-\d{2}-\d{2}$/);
});

// ---- the text of the page says that applications are closed (retrieval pilot: closed postings that no field flagged, which the clients had to read to drop) ----------------------------------
// A page that is closed often has no validThrough, so nothing flags it; its text says so, in the words of its template: JobCan prints "ただいま応募を受け付けておりません" in place of the apply button, HRMOS
// ends the page with the button "・募集終了", a site of local jobs starts a line with the sentence EXPIRED below, a feed of JSON-LD pages prints the line FEED below or the line "募集は終了しました" above
// the title. Only a NOTICE counts: a line of its own that says so. A sentence (that the class of 2027 is closed, that the entries ended, "現在募集しておりません") was about the page as a whole in 74% to 91%
// of the contexts read in the serving file 2026-10-19a (a class of graduates, an internship, a seminar date, one job of a page of many are the rest), so no sentence is read; the notices were right in
// all of the 180 contexts read (valid-through.mjs says which). The pages of the examples are made up; the forms are those of the real pages.
// The notices are the templates' own wording, written out here once (the expected values are not taken from valid-through.mjs): the rule must know them as the templates print them.
const JOBCAN = 'ただいま応募を受け付けておりません';
const EXPIRED = '募集期間が終了した求人ページです';
const FEED = 'この求人の募集は終了しました';
const SHOP_FEED = 'このお店は求人募集を終了しました';

test('closedNoticeOf: the notice of a template is a line of its own, and the answer is that line (as the page prints it, without its bullets and its full stop)', () => {
  const cases = [
    [`【東京】経理担当\n会社概要\n設立\n1968年4月\n資本金\n3億円\n${JOBCAN}`, JOBCAN], // JobCan: in place of the button, at the end
    [`経理担当\n設立\n1968年\n${JOBCAN}。\n`, JOBCAN], // a full stop, a line feed at the end
    ['経理スタッフ\n・正社員\n会社名\n株式会社ノルデカ\n・募集終了', '募集終了'], // HRMOS: the button is the last line
    ['経理スタッフ\n・正社員\n会社名\n株式会社ノルデカ\n・募集終了\n\n  \n', '募集終了'], // ... also when blank lines follow
    [`倉庫内の仕分け\n・パート・アルバイト\n${EXPIRED}。掲載の内容は終了時点のものです。\n募集期間終了\n2026年06月14日更新\n倉庫内の仕分け`, `${EXPIRED}。掲載の内容は終了時点のものです`], // a site of local jobs
    ['清掃パート\n時給1,080円\n・松本市\n募集期間終了\n2026年08月23日更新\n清掃パート\n建物の清掃です', '募集期間終了'], // ... the label with the day of the update, no sentence
    [`設備管理員\n給料月給 244,000円\n・パート\n・${FEED}\n\n[phone]\n[受付時間]9:00〜18:00\nこのお仕事のポイント!`, FEED],
    ['寮管理人\n給料月給 238,000円\n時間フルタイム\n募集は終了しました\n2026/07/31 23:59まで\n更新日：2026/06/02\n求人番号：', '募集は終了しました'], // the banner above the body
    ['2027年度採用【学芸員】\n＜募集は終了いたしました＞\n学芸員\n業務内容', '募集は終了いたしました'],
    ['・【医療法人】皮膚科の看護師\n・正社員\n※充足のため募集終了※\n業務内容\n外来', '充足のため募集終了'],
    [`・TOP\n・求人検索\n・カフェ ミルテア\n${SHOP_FEED}\n・別の求人を探す\n・お気に入りに追加する`, SHOP_FEED],
    ['募集要項\nrequirements\n・導入SE\n募集停止中\nキャリア採用 正社員\n導入SE', '募集停止中'],
    ['業務内容\n現在募集停止中\n勤務地\n大阪', '現在募集停止中'],
  ];
  for (const [text, notice] of cases) assert.equal(closedNoticeOf(text), notice, text.slice(0, 40));
});

test('closedNoticeOf: what is not a notice is none: a condition ("when the places are filled"), a label with a day, a sentence about a class or one part of the page, a line that is not at the place the template puts it, and a page that says nothing', () => {
  const none = [
    '・面接枠が埋まった時点で募集を終了する場合があります\n応募方法',
    '予定の人数に達した時点で求人を締め切ります。\n担当者',
    '※先着30名に達した時点で受付終了',
    '応募が多い場合は、早めに募集を終了します',
    '面接は応募順に行います。5名の採用が決まった時点で応募受付を終了します。',
    '・採用者が決まった段階で、募集を終了とさせていただくことがあります。',
    '・十分な応募があれば掲載終了', // a condition
    '公開終了日 ： -\n募集職種一覧', // a label
    '・掲載終了予定日：2030-12-31', // a label with a day
    '募集終了まで残り5日\n11月30日をもって掲載を終了します', // still open
    'エントリー締切日\n2026年10月31日', // a label
    '※2027年卒の方を対象とした募集は終了しました。\n2028年卒の方は来春の案内をお待ちください。', // a class of graduates: the page may be for the next one
    '2027年度新卒採用のエントリー受付は終了いたしました。\n2028年度の募集要項', // ... the same
    '・店舗設計スタッフ【募集を終了しました】\n・施工管理スタッフ【募集を終了しました】\n・CADオペレーター', // one job of a page of several
    '惣菜　現在募集停止中\n精肉　石川県、富山県', // one department
    '（現在募集停止中のため、条件の確認のみ可能です）', // a sentence with more in it
    `${'・採用情報のメニューです\n'.repeat(14)}日程\n2026年09月25日(金)14時00分 ~ 16時00分\n募集は終了しました\n2026年10月23日(金)14時00分 ~ 16時00分\n申し込む`, // a date of a seminar, some way down the page
    `${'説明のための長い文章です。\n'.repeat(30)}募集は終了しました\n問い合わせ先`, // the banner is at the top of the page or it is none
    '・募集終了\n問い合わせ先\n担当者', // the button of HRMOS is the last line
    '会社概要\n募集終了（定員充足）\n実装技術エンジニア', // one theme of a page of many
    '現在は募集しておりません。\n中途採用', '現在、この職種の募集はしていません', '※新卒の採用は今年度は予定しておりません。\n中途向け募集要項', // statements about "now" are said of too many things
    '募集期間終了\n勤務地', // the label alone, with no day of update after it
    '経理\n月次決算を担当します\n応募資格\n日商簿記2級', // a plain page
    '', '\n\n', null, undefined, 7,
  ];
  for (const text of none) assert.equal(closedNoticeOf(text), null, String(text).slice(0, 50));
});

test('closedNoticeOf: the notice is read in a line of its own whatever stands around it (bullets, brackets, a full stop), and a notice with words added is another sentence', () => {
  for (const line of ['募集停止中', '・募集停止中', '※募集停止中※', '【募集停止中】', '(募集停止中)', '＜募集停止中＞', '募集停止中。', ' 　募集停止中  ']) assert.equal(closedNoticeOf(`導入SE\n${line}\n正社員`), '募集停止中', line);
  for (const line of ['募集停止中のため応募できません', '現在は募集停止中です', 'ただいま募集停止中', '募集停止中です']) assert.equal(closedNoticeOf(`導入SE\n${line}\n正社員`), null, line);
});

const textDb = (name, rows, { text = true, pageType = true } = {}) => {
  const db = new DatabaseSync(join(tmp.dir, `${name}.sqlite`));
  db.exec(`CREATE TABLE jobs (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL${pageType ? ', page_type TEXT' : ''}${text ? ', text TEXT' : ''}, PRIMARY KEY (hojin_bango, final_url))`);
  const columns = ['hojin_bango', 'final_url', ...(pageType ? ['page_type'] : []), ...(text ? ['text'] : [])];
  const put = db.prepare(`INSERT INTO jobs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  for (const [id, url, kind, body] of rows) put.run(...[id, url, ...(pageType ? [kind] : []), ...(text ? [body] : [])]);
  return db;
};
const CLOSED = '経理担当\n設立\n1987年\nただいま応募を受け付けておりません';

t('the table is made from the text of the file: a posting whose text has a notice, not a page that lists openings, in the order of the key, with the line that says it', () => {
  const db = textDb('closed-derive', [
    ['2', 'https://b.example/1', 'jd', CLOSED],
    ['1', 'https://a.example/1', 'jd', '経理\n・正社員\n・募集終了'],
    ['1', 'https://a.example/2', 'jd', '経理\n月次決算\n応募資格'],
    ['1', 'https://a.example/3', 'jd_list', CLOSED],
    ['1', 'https://a.example/4', null, '求人\n募集停止中\n正社員'],
    ['1', 'https://a.example/5', 'jd', null],
  ]);
  try {
    assert.deepEqual(deriveClosedText(db), [
      { hojin_bango: '1', final_url: 'https://a.example/1', notice: '募集終了' },
      { hojin_bango: '1', final_url: 'https://a.example/4', notice: '募集停止中' },
      { hojin_bango: '2', final_url: 'https://b.example/1', notice: 'ただいま応募を受け付けておりません' },
    ]);
    assert.deepEqual(deriveClosedText(textDb('closed-none', [])), [], 'no posting, no row');
    assert.deepEqual(deriveClosedText(textDb('closed-nopagetype', [['1', 'https://a.example/1', null, CLOSED]], { pageType: false })).map((r) => r.final_url), ['https://a.example/1'], 'a file with no page_type column has only postings');
    assert.deepEqual(deriveClosedText(textDb('closed-notext', [['1', 'https://a.example/1', 'jd']], { text: false })), [], 'a file with no text has nothing to read');
  } finally { db.close(); }
});

t('a page typed jd_list that is one posting by its address or title (fields/page-kind.mjs) is a posting: its notice is read; a list, a search and a page that no mark tells are not (found by the review before a deploy)', () => {
  const db = textDb('closed-kinds', [
    ['1', 'https://a.example/job/20481001/', 'jd_list', CLOSED], // the address ends in the number of one job: a posting
    ['1', 'https://a.example/board/MDkyujin_d.htm', 'jd_list', CLOSED], // a detail page of a job board
    ['1', 'https://a.example/search/?page=2', 'jd_list', CLOSED], // a search: no posting
    ['1', 'https://a.example/careers', 'jd_list', CLOSED], // a careers page that no mark tells: it stays as the crawler typed it
    ['1', 'https://a.example/job/20481002/', 'jd', CLOSED], // typed jd: as before
  ]);
  try {
    assert.deepEqual(deriveClosedText(db).map((r) => r.final_url), ['https://a.example/board/MDkyujin_d.htm', 'https://a.example/job/20481001/', 'https://a.example/job/20481002/']);
  } finally { db.close(); }
});

t('it reads another schema of the same connection, which is how a serving file reads the main file; the name of a schema is a plain name', () => {
  const db = textDb('closed-attached', [['1', 'https://a.example/1', 'jd', CLOSED]]);
  try {
    const other = new DatabaseSync(':memory:');
    try {
      other.exec(`ATTACH DATABASE '${join(tmp.dir, 'closed-attached.sqlite')}' AS src`);
      assert.deepEqual(deriveClosedText(other, { schema: 'src' }).map((r) => r.notice), ['ただいま応募を受け付けておりません']);
      assert.throws(() => deriveClosedText(other, { schema: 'src; DROP TABLE jobs' }), RangeError);
    } finally { other.close(); }
  } finally { db.close(); }
});

t('the server reads the table when the file has it, with its key and its notice; without it, or with a column missing, the label is not offered and the reason is told', () => {
  const none = textDb('closed-info-none', []);
  const good = textDb('closed-info-good', []);
  const lacking = textDb('closed-info-lacking', []);
  try {
    assert.deepEqual(closedTextInfo(none), { available: false, reason: `the file has no table ${CLOSED_TEXT_TABLE}` });
    createClosedTextTable(good);
    assert.deepEqual(closedTextInfo(good), { available: true, reason: null });
    lacking.exec(`CREATE TABLE ${CLOSED_TEXT_TABLE} (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
    assert.deepEqual(closedTextInfo(lacking), { available: false, reason: `table ${CLOSED_TEXT_TABLE} has no column notice` });
  } finally { none.close(); good.close(); lacking.close(); }
});
