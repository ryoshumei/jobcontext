// Run: node --test mcp/company-aliases.test.mjs
// The company argument of search_jobs, filter_jobs and match_resume at the handler boundary, over a made-up database that has the table company_aliases (testdb.mjs writes its rows by
// hand, so that nothing here depends on how build-aliases.mjs derives them; that has its own tests). A company is found by its name, as ever, and by the other names people use
// for it: its reading in katakana (gBizINFO's kana), its English name, and the name its website uses (kavendo for カヴェンド株式会社, whose site is corp.kavendo.example). A text is a name when
// it IS one, and otherwise a part of names only at the edges of words, because a company that is not in the data must never be taken for another one that looks like it
// (company-resolution.test.mjs is about that); the refusal of a text that no company is called says what was tried and offers the names that look like it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { COMPANIES, FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';

const { tmp, open, call, text, json, t } = await createHarness();

const PERTI = '0999000003001', KAVENDO = '0999000003002', TSUMUWA = '0999000003003', NYORON = '0999000003004', TSUSHO = '0999000003005', TORUMI = '0999000002002';
// hojin_bango, name, employees, company_url, shokuba_url, careers.site_url, careers.site_final_url: made up in the shapes of the names that gBizINFO registers (the readings and the sites below
// go with them)
const CAST = [
  [PERTI, '株式会社ＰＥＲＴＩ', 177, 'https://perti.example/about/', null, 'https://saiyo.perti.example/', 'https://saiyo.perti.example/'],
  [KAVENDO, 'カヴェンド株式会社', 232, null, null, 'https://corp.kavendo.example/company/', 'https://corp.kavendo.example/company/'],
  [TSUMUWA, '紬輪物産株式会社', 603, 'https://www.tsumuwa.example/ja/', null, null, null],
  [NYORON, 'ニヨロン株式会社', 1272, 'https://global.nyoron.example/ja/', null, null, null],
  [TSUSHO, '取海通商株式会社', 1152, null, null, null, null],
];
const posting = (id, n, word) => [id, `https://cast.example/${n}`, 'html', `${word} スタッフ`, '東京都', '正社員', null, `${word} の仕事です。\n`];
const JOBS = [...FIXTURE_JOBS, posting(PERTI, 1, 'PERTIWORD'), posting(KAVENDO, 2, 'KAVENDOWORD'), posting(TSUMUWA, 3, 'TSUMUWAWORD'), posting(NYORON, 4, 'NYORONWORD'), posting(TSUSHO, 5, 'TSUSHOWORD')];
// [hojin_bango, alias, kind], the rows build-aliases.mjs makes of these companies
const ALIASES = [
  [PERTI, 'ペルティ', 'kana'], [PERTI, 'perti', 'site'],
  [KAVENDO, 'カヴェンド', 'kana'], [KAVENDO, 'kavendo', 'site'],
  [TSUMUWA, 'ツムワブッサン', 'kana'], [TSUMUWA, 'TSUMUWA & CO., LTD.', 'name_en'], [TSUMUWA, 'tsumuwa', 'site'],
  [NYORON, 'ニヨロン', 'kana'], [NYORON, 'NYORON INC.', 'name_en'], [NYORON, 'nyoron', 'site'],
  [TSUSHO, 'トルミツウショウ', 'kana'],
  [TORUMI, 'トルミジドウシャ', 'kana'],
];
const cast = (name = 'cast', rows = {}) => makeFixtureDb(join(tmp.dir, name), { companies: [...COMPANIES, ...CAST], jobs: JOBS, aliases: ALIASES, ...rows });
const torumiJobs = FIXTURE_JOBS.filter((job) => job[0] === TORUMI).length;
// how many postings of the companies a text stands for: the total of filter_jobs, or the results of search_jobs (which has no total)
const total = async (service, company, tool = 'filter_jobs') => {
  const body = json(await call(service, tool, tool === 'search_jobs' ? { query: '仕事', company } : { company }));
  return tool === 'search_jobs' ? body.results.length : body.total;
};
const companiesOf = async (service, company) => [...new Set(json(await call(service, 'filter_jobs', { company, limit: 25 })).results.map((r) => r.company))].sort();

t('a company is found by its reading (katakana) as well as by its name, in all three tools: ペルティ is 株式会社ＰＥＲＴＩ', async () => {
  const service = await open({ db: (await cast()).path });
  const filtered = json(await call(service, 'filter_jobs', { company: 'ペルティ' }));
  assert.equal(filtered.total, 1);
  assert.deepEqual(filtered.results.map((r) => r.company), ['株式会社ＰＥＲＴＩ']);
  assert.deepEqual(json(await call(service, 'search_jobs', { query: 'PERTIWORD', company: 'ペルティ' })).results.map((r) => r.company), ['株式会社ＰＥＲＴＩ']);
  const matched = json(await call(service, 'match_resume', { resume: '営業の経験が5年あります。', company: 'ペルティ' }));
  assert.ok(matched.results.length > 0);
  assert.deepEqual([...new Set(matched.results.map((r) => r.company))], ['株式会社ＰＥＲＴＩ']);
  for (const company of ['ＰＥＲＴＩ', 'perti', '株式会社ＰＥＲＴＩ', PERTI]) assert.equal(await total(service, company), 1, `${company}: by its name or its number, as ever`);
});

t('a reading is compared as katakana, whatever the text is written in: hiragana, half-width kana, the large イ for the small ィ, with or without 株式会社 and blanks; a part of it is its start from three characters, never the middle', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['ペルティ', 'ぺるてぃ', 'ぺるてい', 'ペルテイ', 'ﾍﾟﾙﾃｨ', ' ペルティ ', 'ペルティ株式会社', '株式会社ペルティ', 'ペ ル テ ィ', 'ペルテ']) {
    assert.deepEqual(await companiesOf(service, company), ['株式会社ＰＥＲＴＩ'], company);
  }
  assert.deepEqual(await companiesOf(service, 'ニョロン'), ['ニヨロン株式会社'], 'ニョロン, as people write it, is ニヨロン: a small kana is the large one');
  for (const [company, offered] of [['ワブッサ', '紬輪物産株式会社'], ['ルティ', '株式会社ＰＥＲＴＩ'], ['ブッサ', '紬輪物産株式会社'], ['ムワブ', '紬輪物産株式会社']]) {
    const middle = await call(service, 'filter_jobs', { company });
    assert.equal(middle.isError, true, `${company}: a piece from the middle of a reading is another reading more often than not`);
    assert.match(text(middle), /^No company in jobContext is called /);
    assert.ok(text(middle).includes(offered), `${company}: the company that has it in its reading is offered, to ask the user about`);
  }
});

t('a text of fewer than three characters is not looked up in the readings, English names and website names: it would stand in hundreds of them; the name rule is as it always was', async () => {
  const service = await open({ db: (await cast()).path });
  const short = await call(service, 'filter_jobs', { company: 'ペル' });
  assert.equal(short.isError, true);
  assert.match(text(short), /^No company in jobContext is called "ペル"/);
  assert.match(text(short), /only from 3 characters/, 'and the message says why the reading was not tried');
  assert.ok(text(short).includes('株式会社ＰＥＲＴＩ'), 'ペルティ starts with it: offered');
  assert.equal(await total(service, '紬輪'), 1, 'two characters of kanji still find a name, as they always did (紬輪物産 contains 紬輪)');
  assert.equal((await call(service, 'filter_jobs', { company: 'ＰＥ' })).isError, true, 'two letters are the start of ＰＥＲＴＩ, not a word of it');
  const none = await call(service, 'filter_jobs', { company: 'co' });
  assert.equal(none.isError, true, 'co finds nothing: it is not a name, and not looked up elsewhere');
});

t('a website name matches whole, after folding: kavendo, ｋａｖｅｎｄｏ and KAVENDO find カヴェンド株式会社, kavend does not (and neither does a part of the name, or more than it)', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['kavendo', 'ｋａｖｅｎｄｏ', 'KAVENDO', ' Kavendo ', 'ＫＡＶＥＮＤＯ', 'kavendo 株式会社']) assert.deepEqual(await companiesOf(service, company), ['カヴェンド株式会社'], company);
  for (const company of ['kavend', 'kav', 'avendo', 'kavendoo', 'kavendo2', 'recruit', 'jp', 'co.jp']) {
    const result = await call(service, 'filter_jobs', { company });
    assert.equal(result.isError, true, `${company} finds nothing`);
    assert.match(text(result), /^No company in jobContext is called /);
  }
});

t('an English name is compared without its legal form, as a name is: tsumuwa and TSUMUWA & CO. find 紬輪物産株式会社, but Ltd, Inc, Corp and Co., Ltd. find nobody', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['tsumuwa', 'TSUMUWA & CO., LTD.', 'Tsumuwa & Co', 'tsumuwa co ltd', 'ＴＳＵＭＵＷＡ']) assert.deepEqual(await companiesOf(service, company), ['紬輪物産株式会社'], company);
  assert.deepEqual(await companiesOf(service, 'nyoron inc'), ['ニヨロン株式会社']);
  for (const company of ['ltd', 'Inc', 'corp', 'Co., Ltd.', 'corporation', 'limited']) assert.equal((await call(service, 'filter_jobs', { company })).isError, true, company);
  // an English name is matched by whole words: the start of a word, or the middle of one, is another word more often than not (tsumu is the start of tsumuwa)
  for (const company of ['tsumu', 'sumuwa', 'tsu', 'muwa', 'oron', 'ny']) assert.equal((await call(service, 'filter_jobs', { company })).isError, true, `${company}: the middle of a word, or part of one`);
});

t('a text is not found in the middle of another word: ELQ is the company that has ELQ in its name, not the one whose English name is Belqiron Connect (bELQiron); ヨルネ is not ピョルネード, which has it once its small ョ is folded; グリノ is not タグリノフーズ', async () => {
  const ELQ = '0999000003006', BELQ = '0999000003007', PYO = '0999000003008', YORU = '0999000003009', TAGURI = '0999000003010';
  const rows = [[ELQ, 'ＥＬＱ港湾サービス株式会社'], [BELQ, 'ベルキロンコネクト株式会社'], [PYO, '株式会社ピョルネード'], [YORU, 'ヨルネストア株式会社'], [TAGURI, '多栗野フーズ株式会社']]
    .map(([id, name]) => [id, name, 100, null, null, null, null]);
  const jobs = rows.map(([id], n) => posting(id, 20 + n, 'PRECISIONWORD'));
  const aliases = [[BELQ, 'Belqiron Connect Co., Ltd.', 'name_en'], [PYO, 'ピョルネード', 'kana'], [YORU, 'ヨルネストア', 'kana'], [TAGURI, 'タグリノフーズ', 'kana']];
  const { path } = await makeFixtureDb(join(tmp.dir, 'precision'), { companies: rows, jobs, aliases, withVectors: false });
  const service = await open({ db: path });
  assert.deepEqual(await companiesOf(service, 'ELQ'), ['ＥＬＱ港湾サービス株式会社']);
  assert.deepEqual(await companiesOf(service, 'ヨルネ'), ['ヨルネストア株式会社']);
  assert.equal((await call(service, 'filter_jobs', { company: 'グリノ' })).isError, true);
  assert.deepEqual(await companiesOf(service, 'belqiron'), ['ベルキロンコネクト株式会社'], 'a whole word of the English name: found');
  for (const company of ['belqi', 'リノフー']) {
    const refused = await call(service, 'filter_jobs', { company });
    assert.equal(refused.isError, true, `${company}: the start of a word, or the middle of a reading, is no name`);
  }
});

t('the names a text can stand for are added together, each company once, in the order of the file: トルミ is the company whose name has it and the one whose reading has it; nyoron is one company that three names point at', async () => {
  const service = await open({ db: (await cast()).path });
  assert.deepEqual(await companiesOf(service, 'トルミ'), ['トルミ自動車株式会社', '取海通商株式会社']);
  assert.equal(await total(service, 'トルミ'), torumiJobs + 1);
  assert.equal(await total(service, 'nyoron'), 1, 'the English name and the website name are one company');
  assert.deepEqual(await companiesOf(service, 'ニヨロン'), ['ニヨロン株式会社'], 'the name and the reading too');
  assert.equal(await total(service, 'nyoron', 'search_jobs'), 1);
});

t('a text that no name, reading, English name or website name stands for is an error that says all of that was tried, and what to try', async () => {
  const service = await open({ db: (await cast()).path });
  for (const [tool, args] of [['filter_jobs', { company: 'ヴォルミエ' }], ['search_jobs', { query: '仕事', company: 'ヴォルミエ' }], ['match_resume', { resume: '営業の経験', company: 'ヴォルミエ' }]]) {
    const none = await call(service, tool, args);
    assert.equal(none.isError, true, tool);
    assert.match(text(none), /^No company in jobContext is called "ヴォルミエ": no registered name, reading, English name or website name is the same as it or has it as a part\. Nothing was searched\./, tool);
    assert.match(text(none), /法人番号/, tool);
    assert.match(text(none), /torumi/, 'with an example of a website name');
  }
  for (const company of ['株式会社', ' 株式会社 ', '(株)']) {
    const legalFormOnly = await call(service, 'filter_jobs', { company });
    assert.equal(legalFormOnly.isError, true, company);
    assert.match(text(legalFormOnly), /has no name once 株式会社 and blanks are taken away/, `${company}: only a legal form is no name, and neither is it a reading`);
  }
  const number = await call(service, 'filter_jobs', { company: '0999000003758' });
  assert.equal(number.isError, true);
  assert.match(text(number), /^No company has the 法人番号 0999000003758\./);
});

t('a text that stands for more than 100 companies through their readings is refused, as it is through their names', async () => {
  const kana = (n) => 'ザルヴィン' + 'アイウエオカキクケコサシスセソタチツテトナニヌネノ'[n % 25] + 'アイウエオ'[Math.floor(n / 25)];
  const crowd = Array.from({ length: 120 }, (_, n) => [`099900000${3800 + n}`, `名前${n}株式会社`, 100, null, null, null, null]);
  const jobs = crowd.map(([id], n) => [id, `https://crowd.example/${n}`, 'html', `求人${n}`, null, null, null, 'クラウド基盤の運用']);
  const { path } = await makeFixtureDb(join(tmp.dir, 'crowd'), { withVectors: false, companies: crowd, jobs, aliases: crowd.map(([id], n) => [id, kana(n), 'kana']) });
  const service = await open({ db: path });
  const many = await call(service, 'filter_jobs', { company: 'ザルヴィン' });
  assert.equal(many.isError, true);
  assert.match(text(many), /120 companies match "ザルヴィン"/);
  assert.equal(json(await call(service, 'filter_jobs', { company: kana(7) })).total, 1, 'the whole reading of one of them names one company');
});

t('a text that stands for 1 to 100 companies by name keeps doing so when the readings and the rest would make it more than 100: it is answered with those companies, as it was before the other names', async () => {
  const kana = (n) => 'グループ' + 'アイウエオカキクケコサシスセソタチツテトナニヌネノ'[n % 25] + 'アイウエオ'[Math.floor(n / 25)];
  const named = Array.from({ length: 3 }, (_, n) => [`099900000${3100 + n}`, `名称${n}グループ株式会社`, 100, null, null, null, null]);
  const readers = Array.from({ length: 120 }, (_, n) => [`099900000${3200 + n}`, `読み${n}株式会社`, 100, null, null, null, null]);
  const many = Array.from({ length: 101 }, (_, n) => [`099900000${3400 + n}`, `多数${n}株式会社`, 100, null, null, null, null]);
  const namedTasu = Array.from({ length: 101 }, (_, n) => [`099900000${3600 + n}`, `タスウ${n}株式会社`, 100, null, null, null, null]); // 101 names have タスウ, and the readings of the 101 above start with it
  const companies = [...named, ...readers, ...many, ...namedTasu];
  const jobs = companies.map(([id], n) => [id, `https://cap.example/${n}`, 'html', `求人${n}`, null, null, null, '仕事の内容']);
  const aliases = [...readers.map(([id], n) => [id, kana(n), 'kana']), ...many.map(([id], n) => [id, `タスウ${kana(n)}`, 'kana'])];
  const { path } = await makeFixtureDb(join(tmp.dir, 'cap'), { withVectors: false, companies, jobs, aliases });
  const service = await open({ db: path });
  const byName = json(await call(service, 'filter_jobs', { company: 'グループ' }));
  assert.equal(byName.total, 3, 'the three companies whose names have it, not an error about the 123 that the readings add');
  assert.deepEqual([...new Set(byName.results.map((r) => r.company))].sort(), ['名称0グループ株式会社', '名称1グループ株式会社', '名称2グループ株式会社']);
  assert.equal(json(await call(service, 'search_jobs', { query: '仕事', company: 'グループ' })).results.length, 3);
  // ... but a text that no name has, and that the readings make more than 100, is refused; so is one that the names alone make more than 100
  const readings = await call(service, 'filter_jobs', { company: 'タスウグループ' });
  assert.equal(readings.isError, true);
  assert.match(text(readings), /101 companies match "タスウグループ"/);
  const names = await call(service, 'filter_jobs', { company: '多数' });
  assert.equal(names.isError, true);
  assert.match(text(names), /101 companies match "多数"/);
  // the names alone are over the cap, so there is nothing to fall back to, and the readings add to the count that the error gives
  const both = await call(service, 'filter_jobs', { company: 'タスウ' });
  assert.equal(both.isError, true);
  assert.match(text(both), /202 companies match "タスウ"/);
});

t('the descriptions of the company argument tell the model that it may use a name, its reading, or the name of its website, in search_jobs and get_company, and the other tools point to search_jobs (a review found the words said four times); a file without the table keeps the old words', async () => {
  const service = await open({ db: (await cast()).path });
  const described = (svc, tool) => svc.tools[tool].inputSchema.shape.company.description;
  assert.match(described(service, 'search_jobs'), /^Companies whose name contains this text \(トルミ finds トルミ自動車; 株式会社 and width do not matter; at most 100\)/, 'the sentence about names is as it was');
  assert.match(described(service, 'search_jobs'), /reading in katakana \(カフィロ finds 株式会社ＫＡＦＩＲＯ\)/);
  assert.match(described(service, 'search_jobs'), /English name/);
  assert.match(described(service, 'search_jobs'), /the name of its website \(torumi finds トルミ自動車株式会社; torum does not\)/);
  assert.match(described(service, 'search_jobs'), /13-digit 法人番号/);
  assert.equal(described(service, 'get_company'), 'Company name part, katakana reading or website name, or 13-digit 法人番号, as in search_jobs');
  for (const tool of ['filter_jobs', 'match_resume', 'search_by_meaning']) assert.equal(described(service, tool), 'Company, as in search_jobs', tool);
  const plain = await open();
  assert.equal(described(plain, 'search_jobs'), 'Companies whose name contains this text (トルミ finds トルミ自動車; 株式会社 and width do not matter; at most 100), or one 13-digit 法人番号');
  assert.equal(described(plain, 'get_company'), 'Company name part or 13-digit 法人番号, as in search_jobs');
  for (const tool of ['filter_jobs', 'match_resume', 'search_by_meaning']) assert.equal(described(plain, tool), 'Company, as in search_jobs', tool);
});

t('a file without the table (or with an empty one) matches names only, says so at start, and its no-match error says that only registered names were looked at', async () => {
  const logs = [];
  const plain = await open({}, { log: (message) => logs.push(message) });
  // the path is written in full, so that it is the path of the public repository there, as the message is (the export maps both)
  assert.ok(logs.join('\n').includes('company aliases: not available (the file has no table company_aliases); the company argument matches names only. Make them with: node mcp/build-aliases.mjs --db '), logs.join('\n'));
  const none = await call(plain, 'filter_jobs', { company: 'ペルティ' });
  assert.equal(none.isError, true);
  assert.equal(text(none), 'No company in jobContext is called "ペルティ": no registered name is the same as it or has it as a part. Nothing was searched. No name in jobContext looks like it either. Try the distinctive part of the Japanese name without 株式会社 (トルミ rather than トルミ自動車株式会社), or the 13-digit 法人番号. The company may not be in jobContext at all.');
  const emptied = join(tmp.dir, 'empty');
  const { path } = await makeFixtureDb(emptied, { withVectors: false, aliases: [] });
  const moreLogs = [];
  const empty = await open({ db: path }, { log: (message) => moreLogs.push(message) });
  assert.match(moreLogs.join('\n'), /company aliases: not available \(the table company_aliases is there, but has no row\)/);
  assert.equal((await call(empty, 'filter_jobs', { company: 'ペルティ' })).isError, true);
});

t('the server says at start what it has: how many readings, English names and website names, of how many companies', async () => {
  const logs = [];
  await open({ db: (await cast()).path }, { log: (message) => logs.push(message) });
  assert.match(logs.join('\n'), /company aliases: from company_aliases; 6 readings, 2 English names and 4 website names of 6 companies \(the company argument matches them as well as names\)/);
});

t('rows the server cannot use are left alone: a company that is not in the file, a kind it does not know, a text that is nothing once folded, and a short one', async () => {
  const rows = [...ALIASES, ['0999000003750', 'ゴーストカンパニー', 'kana'], [PERTI, 'ニックネーム', 'nickname'], [PERTI, '株式会社', 'kana'], [PERTI, 'ペル', 'kana'], [PERTI, 'co', 'site']];
  const { path } = await cast('odd', { aliases: rows });
  const service = await open({ db: path });
  for (const company of ['ゴーストカンパニー', 'ニックネーム', 'ペル']) assert.equal((await call(service, 'filter_jobs', { company })).isError, true, company);
  assert.equal(await total(service, 'ペルティ'), 1, 'and what is usable is used');
});
