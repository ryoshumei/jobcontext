// Run: node --test mcp/company-names.test.mjs
// How a text is matched with the names of a company (company-names.mjs), with plain values and no database. The rows of the first group are made up in the shapes that the real ones have
// (company_aliases of a copy of the main file), shapes in which a match in the MIDDLE of an English word or of a reading stands for companies that the text does not mean: ELQ is in bELQiron
// and vELQuaraairlines, ECT in connECT, line in airLINEs, ヨルネ in ピョルネード (ピヨルネード once the small ョ is folded), グリノ in タグリノフーズ. And a text is not found at the START of a
// word either unless it is the whole word, because a company that is not in the data must never be taken for another one that looks like it: "VELQUARA AI" folds to velquaraai, which is the
// start of velquaraairlinesjapan, and a text of that shape once had the company argument answer with an airline for a company that the data did not have.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { aliasKey, aliasWords, createCompanyNames } = await import('./company-names.mjs');

const companies = [
  { hojin_bango: 'ELQ1', name: 'ＥＬＱ港湾サービス株式会社' },
  { hojin_bango: 'BELQ', name: 'ベルキロンコネクト株式会社' },
  { hojin_bango: 'AIR', name: '蒼翼航空株式会社' },
  { hojin_bango: 'ECT', name: 'ゼクティア通信株式会社' },
  { hojin_bango: 'YORU', name: 'ヨルネストア株式会社' },
  { hojin_bango: 'PYO', name: '株式会社ピョルネード' },
  { hojin_bango: 'TAGURI', name: '多栗野フーズ株式会社' },
  { hojin_bango: 'SHIP', name: '紬輪汽船株式会社' },
  { hojin_bango: 'TAVERO', name: 'Ｔａｖｅｒｏ　Ｌｉｎｅ株式会社' },
  { hojin_bango: 'TORUMI', name: 'トルミ自動車株式会社' },
  { hojin_bango: 'TSUSHO', name: '取海通商株式会社' },
  { hojin_bango: 'TSUMUWA', name: '紬輪物産株式会社' },
  { hojin_bango: 'KAVENDO', name: 'カヴェンド株式会社' },
];
const aliases = [
  { hojin_bango: 'BELQ', alias: 'Belqiron Connect Co., Ltd.', kind: 'name_en' },
  { hojin_bango: 'AIR', alias: 'Velquara Airlines Japan Co., Ltd.', kind: 'name_en' },
  { hojin_bango: 'ECT', alias: 'ECT Corporation', kind: 'name_en' },
  { hojin_bango: 'ECT', alias: 'ect', kind: 'site' },
  { hojin_bango: 'PYO', alias: 'ピョルネード', kind: 'kana' },
  { hojin_bango: 'YORU', alias: 'ヨルネストア', kind: 'kana' },
  { hojin_bango: 'TAGURI', alias: 'タグリノフーズ', kind: 'kana' },
  { hojin_bango: 'SHIP', alias: 'Tsumuwa R.T.K. Lines, Ltd.', kind: 'name_en' },
  { hojin_bango: 'TAVERO', alias: 'Tavero Line Corporation', kind: 'name_en' },
  { hojin_bango: 'TORUMI', alias: 'トルミジドウシャ', kind: 'kana' },
  { hojin_bango: 'TSUSHO', alias: 'トルミツウショウ', kind: 'kana' },
  { hojin_bango: 'TSUMUWA', alias: 'ツムワブッサン', kind: 'kana' },
  { hojin_bango: 'TSUMUWA', alias: 'TSUMUWA & CO., LTD.', kind: 'name_en' },
  { hojin_bango: 'TSUMUWA', alias: 'tsumuwa', kind: 'site' },
  { hojin_bango: 'KAVENDO', alias: 'カヴェンド', kind: 'kana' },
  { hojin_bango: 'KAVENDO', alias: 'kavendo', kind: 'site' },
];
const names = createCompanyNames(companies, aliases);
const found = (text) => names.find(text).ids;

test('ELQ is not Belqiron Connect (bELQiron) nor Velquara Airlines Japan (vELQuaraairlines): an English name of up to four letters is matched as a whole word', () => {
  assert.deepEqual(found('ELQ'), ['ELQ1']);
});

test('ECT is not Belqiron Connect (connECT): the word ECT is the company that has it', () => {
  assert.deepEqual(found('ECT'), ['ECT']);
});

test('ヨルネ is not ピョルネード (ピヨルネード once the small ョ is folded): a reading is matched at its start when the text is three characters long', () => {
  assert.deepEqual(found('ヨルネ'), ['YORU']);
});

test('グリノ is not 多栗野フーズ (タグリノフーズ), and line is not 紬輪汽船 (Lines) nor 蒼翼航空 (airLINEs)', () => {
  assert.deepEqual(found('グリノ'), []);
  assert.deepEqual(found('Line'), ['TAVERO'], 'the registered name Ｔａｖｅｒｏ　Ｌｉｎｅ and the word Line of its English name: one company');
  assert.deepEqual(found('line'), ['TAVERO']);
});

test('VELQUARA AI is not Velquara Airlines Japan (a company that is not in the data is never taken for another one): an English name is matched by whole words, and ai is the start of airlines, not a word of it', () => {
  for (const text of ['VELQUARA AI', 'velquara ai', 'Velquara Ai', 'velquaraai', 'velquara-ai', 'Velquara Air', 'Velquara Airline', 'velquaraair', 'airl']) assert.deepEqual(found(text), [], text);
  assert.deepEqual(names.suggest('VELQUARA AI'), [{ id: 'AIR', via: { kind: 'name_en', text: 'Velquara Airlines Japan Co., Ltd.' } }], 'but it is offered, to ask the user about, with the name it looks like');
  for (const text of ['Velquara Airlines Japan', 'VELQUARA AIRLINES JAPAN CO., LTD.', 'velquaraairlinesjapan', 'velquara-airlines-japan']) assert.deepEqual(names.find(text), { ids: ['AIR'], by: { AIR: 'english' }, exact: ['AIR'], byName: [], shared: 0, aliased: true }, text);
});

test('an English name is matched by whole words, next to one another: belqiron, connect and Belqiron Connect find Belqiron Connect, belqi, qiron and onnect do not', () => {
  for (const text of ['belqiron', 'Belqiron Connect', 'belqiron connect co', 'connect', 'BELQIRONCONNECT']) assert.deepEqual(found(text), ['BELQ'], text);
  for (const text of ['belqi', 'belqir', 'qiron', 'lqiron', 'onnect', 'nnect', 'belq', 'conn', 'conne', 'qir', 'Belqiron Conn']) assert.deepEqual(found(text), [], text);
  assert.deepEqual(found('airlines'), ['AIR']);
  assert.deepEqual(found('japan'), ['AIR'], 'a word of the name');
  assert.deepEqual(found('rtk'), [], 'the words of Tsumuwa R.T.K. Lines are tsumuwa, r, t, k and lines: rtk is none of them');
  assert.deepEqual(found('Tsumuwa R.T.K.'), ['SHIP'], 'but the words, one after the other, are');
  assert.deepEqual(names.find('Tsumuwa R.T.K. Lines').exact, ['SHIP']);
  assert.deepEqual(names.find('connect').exact, [], 'a word of a name is a part of it, not the name');
});

test('a reading is matched at its start from three characters, and never from the middle: the middle of a reading is another reading more often than not', () => {
  assert.deepEqual(found('ツムワ'), ['TSUMUWA'], 'three, at the start');
  assert.deepEqual(found('ツムワブッ'), ['TSUMUWA'], 'five, at the start');
  assert.deepEqual(found('ツムワブッサン'), ['TSUMUWA'], 'the whole reading');
  for (const text of ['ムワブ', 'ブッサ', 'ワブッサ', 'ブッサン', 'リノフー', 'ノフーズ']) assert.deepEqual(found(text), [], `${text}: in the middle or at the end`);
  assert.deepEqual(found('フーズ'), ['TAGURI'], 'but フーズ is in the registered name, 多栗野フーズ, which is matched anywhere');
  assert.deepEqual(names.suggest('リノフー'), [{ id: 'TAGURI', via: { kind: 'kana', text: 'タグリノフーズ' } }], 'the reading that has it inside is offered, to ask the user about');
  assert.deepEqual(found('トルミ'), ['TORUMI', 'TSUSHO'], 'the name of one, the start of the reading of the other');
});

test('a website name is the whole text: kavendo, and nothing that is part of it or longer, however long the part', () => {
  for (const text of ['kavendo', 'KAVENDO', 'ｋａｖｅｎｄｏ', 'kavendo Inc.']) assert.deepEqual(found(text), ['KAVENDO'], text);
  for (const text of ['kavend', 'kav', 'avendo', 'ndo', 'kavendoo', 'kavendo2', 'kavendoco']) assert.deepEqual(found(text), [], text);
  assert.deepEqual(names.find('tsumuwa'), { ids: ['SHIP', 'TSUMUWA'], by: { SHIP: 'part', TSUMUWA: 'english' }, exact: ['TSUMUWA'], byName: [], shared: 1, aliased: true }, 'a website name and an English name are two ways to one company (the name of one, TSUMUWA; and of 紬輪汽船, whose English name has the word Tsumuwa, a part)');
});

test('a name is matched anywhere in it when the text begins and ends with a kanji or a kana, whatever its length; a letter or a digit has to begin or end a word of the name', () => {
  assert.deepEqual(found('港湾'), ['ELQ1']);
  assert.deepEqual(found('ピョル'), ['PYO']);
  assert.deepEqual(found('ＥＬＱ'), ['ELQ1']);
  assert.deepEqual(found('ＥＬ'), [], 'two letters: the start of ＥＬＱ, and not a word of it');
  assert.deepEqual(found('グリ'), [], 'two characters, no name has it');
});

test('a registered name is matched in a Latin text only where words of the name start and end: mirva is not in MirvaQ, connect is not in connectralis, vzc runs over a blank into connectralis', () => {
  const latin = createCompanyNames([
    { hojin_bango: 'MV', name: '株式会社ＭｉｒｖａＱ' },
    { hojin_bango: 'VZ', name: 'ＶＺ　Ｃｏｎｎｅｃｔｒａｌｉｓ　Ｊａｐａｎ合同会社' },
    { hojin_bango: 'ACME', name: 'Acme Japan K.K.' },
    { hojin_bango: 'ES', name: 'ＥＣＴソリュート株式会社' },
    { hojin_bango: 'QN', name: 'Ｑ－ＮＯＲＶＡ株式会社' },
  ]);
  const ids = (text) => latin.find(text).ids;
  for (const text of ['mirva', 'Mirv', 'irvaq', 'rvaQ', 'connect', 'onnectralis', 'connectral', 'vzc', 'vz c', 'japa', 'apan', 'ec', 'ects', 'qn']) assert.deepEqual(ids(text), [], text);
  assert.deepEqual(ids('MirvaQ'), ['MV']);
  assert.deepEqual(ids('connectralis'), ['VZ'], 'a word of the name: the blanks of the name are the ends of words');
  assert.deepEqual(ids('vz connectralis'), ['VZ']);
  assert.deepEqual(ids('connectralis japan'), ['VZ']);
  assert.deepEqual(ids('japan'), ['VZ', 'ACME'], 'the last word of one, the middle word of the other (Japan K.K.)');
  assert.deepEqual(ids('acme japan'), ['ACME']);
  assert.deepEqual(ids('ect'), ['ES'], 'a letter next to a kana is next to the end of a word');
  assert.deepEqual(ids('norva'), ['QN'], 'a hyphen is the end of a word');
});

test('by: how each company matched - name, english, reading (the company is named exactly so), site (the name of its website) or part (a part of a name) - and which of them are named exactly', () => {
  assert.deepEqual(names.find('トルミ自動車株式会社'), { ids: ['TORUMI'], by: { TORUMI: 'name' }, exact: ['TORUMI'], byName: ['TORUMI'], shared: 0, aliased: true }, 'the registered name, whole');
  assert.deepEqual(names.find('トルミ'), { ids: ['TORUMI', 'TSUSHO'], by: { TORUMI: 'part', TSUSHO: 'part' }, exact: [], byName: ['TORUMI'], shared: 0, aliased: true }, 'no name is トルミ: the companies that have it as a part, and those of them whose registered name has it');
  assert.deepEqual(names.find('ツムワブッサン'), { ids: ['TSUMUWA'], by: { TSUMUWA: 'reading' }, exact: ['TSUMUWA'], byName: [], shared: 0, aliased: true }, 'a reading, whole');
  assert.deepEqual(names.find('ECT Corporation'), { ids: ['ECT'], by: { ECT: 'english' }, exact: ['ECT'], byName: [], shared: 1, aliased: true }, 'an English name, whole (and the website name of one company)');
  assert.deepEqual(names.find('ＥＬＱ港湾サービス').exact, ['ELQ1']);
  assert.deepEqual(names.find('ELQ'), { ids: ['ELQ1'], by: { ELQ1: 'part' }, exact: [], byName: ['ELQ1'], shared: 0, aliased: true }, 'the start of a name: a part');
  assert.deepEqual(names.find('nothing at all'), { ids: [], by: {}, exact: [], byName: [], shared: 0, aliased: true });
  assert.deepEqual(names.find('株式会社'), { ids: [], by: {}, exact: [], byName: [], shared: 0, aliased: false }, 'a legal form is no name');
});

test('two companies can be named exactly alike: the legal form is no part of a name (株式会社ヴォルネ and ヴォルネ株式会社), and a reading can be shared (翠嶺航業 and 翠嶺興業); find() names them all (a review found such pairs)', () => {
  const alike = createCompanyNames([
    { hojin_bango: 'A', name: '株式会社ヴォルネ' }, { hojin_bango: 'B', name: 'ヴォルネ株式会社' }, { hojin_bango: 'K1', name: '翠嶺航業株式会社' }, { hojin_bango: 'K2', name: '翠嶺興業株式会社' },
  ], [
    { hojin_bango: 'K1', alias: 'スイレイコウギョウ', kind: 'kana' }, { hojin_bango: 'K2', alias: 'スイレイコウギョウ', kind: 'kana' },
  ]);
  assert.deepEqual(alike.find('ヴォルネ株式会社'), { ids: ['A', 'B'], by: { A: 'name', B: 'name' }, exact: ['A', 'B'], byName: ['A', 'B'], shared: 0, aliased: true });
  assert.deepEqual(alike.find('すいれいこうぎょう').by, { K1: 'reading', K2: 'reading' });
  assert.deepEqual(alike.find('すいれいこうぎょう').exact, ['K1', 'K2']);
  assert.deepEqual(alike.find('翠嶺航業').exact, ['K1'], 'and a name that is one company\'s alone');
});

test('a reading is no name when a registered name has the text as it was written: しおぎり is the name of a group and not シオギリ株式会社, whose reading シオギリ is the text once the kana are folded (a review found the case)', () => {
  const shiogiri = createCompanyNames([
    { hojin_bango: 'MD', name: 'シオギリ株式会社' }, { hojin_bango: 'FOODS', name: '株式会社しおぎり食品' }, { hojin_bango: 'KAGAKU', name: '汐霧化学株式会社' }, { hojin_bango: 'TSUSHO', name: '取海通商株式会社' },
  ], [
    { hojin_bango: 'MD', alias: 'シオギリ', kind: 'kana' }, { hojin_bango: 'FOODS', alias: 'シオギリショクヒン', kind: 'kana' }, { hojin_bango: 'KAGAKU', alias: 'シオギリカガク', kind: 'kana' }, { hojin_bango: 'TSUSHO', alias: 'トルミツウショウ', kind: 'kana' },
  ]);
  assert.deepEqual(shiogiri.find('しおぎり').by, { MD: 'part', FOODS: 'part', KAGAKU: 'part' }, 'the food maker has the text in its name; the reading of シオギリ is only equal to it once folded, so it is a part like the others');
  assert.deepEqual(shiogiri.find('しおぎり').exact, []);
  assert.deepEqual(shiogiri.find('シオギリ').by, { MD: 'name', FOODS: 'part', KAGAKU: 'part' }, 'written in katakana the text is the registered name of シオギリ株式会社');
  assert.deepEqual(shiogiri.find('トルミツウショウ').by, { TSUSHO: 'reading' }, 'no registered name has the text: the reading is the name of the company');
  assert.deepEqual(shiogiri.find('とるみつうしょう').by, { TSUSHO: 'reading' }, 'in hiragana as well');
});

test('a website name is not a name of the company: by is site, and shared counts the companies that have it (zfq is the website of four, Medical of the section of a brand)', () => {
  const sites = createCompanyNames([
    { hojin_bango: 'ZFQ1', name: 'ゼルフィナ株式会社' }, { hojin_bango: 'ZFQ2', name: 'ＺＦシステムズ株式会社' }, { hojin_bango: 'ZFQ3', name: 'ゼルフィナ・テクノ株式会社' },
    { hojin_bango: 'MED', name: 'ニヨロンメディカル株式会社' }, { hojin_bango: 'NYO', name: 'ニヨロン株式会社' },
  ], [
    ...['ZFQ1', 'ZFQ2', 'ZFQ3'].map((id) => ({ hojin_bango: id, alias: 'zfq', kind: 'site' })),
    { hojin_bango: 'MED', alias: 'medical', kind: 'site' }, { hojin_bango: 'NYO', alias: 'nyoron', kind: 'site' }, { hojin_bango: 'NYO', alias: 'NYORON INC.', kind: 'name_en' },
  ]);
  assert.deepEqual(sites.find('ZFQ'), { ids: ['ZFQ1', 'ZFQ2', 'ZFQ3'], by: { ZFQ1: 'site', ZFQ2: 'site', ZFQ3: 'site' }, exact: [], byName: [], shared: 3, aliased: true });
  assert.deepEqual(sites.find('Medical'), { ids: ['MED'], by: { MED: 'site' }, exact: [], byName: [], shared: 1, aliased: true });
  assert.deepEqual(sites.find('nyoron').by, { NYO: 'english' }, 'its English name comes before the name of its website');
  assert.equal(sites.find('nyoron').shared, 1);
});

test('a mark that some name has as a word (KVX) also stands for the names that start a Latin word with it when their reading says its letters (ＫＶＸＲＸネットワークス), and for those only (the rule of a mark)', () => {
  // Before this rule a Latin text was not found at the START of a longer Latin word, which kept KVX from ＫＶＸＲＸ (kvxrx is one word of the name). The rule that would have found it, "a Latin word that
  // starts with the text is a part", brings every partial word back: on the real list it finds a company for 548 such starts (the start of an acronym or of a coined name), which the rule against
  // taking one company for another forbids. The three conditions together are narrow: (1) the text is a whole word of some name already (an acronym that dozens of names have; wxl, tre and kov are
  // in none), (2) the name starts a Latin word with it, and (3) the reading of the company begins with the letters said one by one (ケー ブイ エックス for K V X). On the real list a text of three
  // letters gains a company that way for three texts only.
  const companies = [
    { hojin_bango: 'DATA', name: 'ＫＶＸ情報システム株式会社' }, { hojin_bango: 'TRADE', name: '株式会社ＫＶＸトレード' }, { hojin_bango: 'PC', name: 'ＫＶＸＲＸネットワークス株式会社' },
    { hojin_bango: 'KVXX', name: 'ＫＶＸＸ株式会社' }, // starts the word kvxx, and its reading does not say K V X
    { hojin_bango: 'KOVI', name: 'ＫＯＶＩホールディングス株式会社' }, { hojin_bango: 'TREVAN', name: 'ＴＲＥＶＡＮ株式会社' }, { hojin_bango: 'WXLM', name: 'ＷＸＬＭ株式会社' }, { hojin_bango: 'WXLM2', name: 'ＷＸＬＭ株式会社' },
    { hojin_bango: 'SEAL', name: 'ピーイー・エルモア株式会社' },
  ];
  const readings = [
    { hojin_bango: 'DATA', alias: 'ケーブイエックスジョウホウシステム', kind: 'kana' }, { hojin_bango: 'TRADE', alias: 'ケーブイエックストレード', kind: 'kana' }, { hojin_bango: 'PC', alias: 'ケーブイエックスアールエックスネットワークス', kind: 'kana' },
    { hojin_bango: 'KVXX', alias: 'カヴェックス', kind: 'kana' }, { hojin_bango: 'KOVI', alias: 'コーヴィホールディングス', kind: 'kana' }, { hojin_bango: 'TREVAN', alias: 'トレヴァン', kind: 'kana' },
    { hojin_bango: 'WXLM', alias: 'ダブリューエックスエルエム', kind: 'kana' }, { hojin_bango: 'SEAL', alias: 'ピーイーエルモア', kind: 'kana' },
  ];
  const kvx = createCompanyNames(companies, readings);
  assert.deepEqual(kvx.find('KVX').ids, ['DATA', 'TRADE', 'PC']);
  assert.deepEqual(kvx.find('KVX').by, { DATA: 'part', TRADE: 'part', PC: 'part' }, 'a part of names, never named exactly: the answer says that this was not an exact match');
  assert.deepEqual(kvx.find('kvx').exact, []);
  assert.deepEqual(kvx.find('kvx').byName, ['DATA', 'TRADE'], 'byName is the names that have the text as a word: ＫＶＸＲＸ is found by its reading');
  assert.deepEqual(kvx.find('ＫＶＸ').ids, ['DATA', 'TRADE', 'PC'], 'full-width');
  assert.deepEqual(kvx.find('kvxrx').by, { PC: 'part' });
  assert.ok(!kvx.find('KVX').ids.includes('KVXX'), 'its reading does not say K V X');
  // the partial words of acronyms stay out, and so does a mark that no name has as a word
  for (const partial of ['kov', 'tre', 'wxl', 'pel', 'kvy']) assert.deepEqual(kvx.find(partial).ids, [], partial);
  // without the readings there is nothing that says the letters
  assert.deepEqual(createCompanyNames(companies).find('KVX').ids, ['DATA', 'TRADE']);
  // the letters may be said with or without the long vowel of ティー, and a reading that has them in the middle does not count
  const variants = createCompanyNames([{ hojin_bango: 'A', name: 'ＴＪＶ株式会社' }, { hojin_bango: 'B', name: 'ＴＪＶＺ株式会社' }, { hojin_bango: 'C', name: 'ＴＪＶＹ株式会社' }, { hojin_bango: 'D', name: 'ＴＪＶＷ株式会社' }],
    [{ hojin_bango: 'B', alias: 'ティジェイブイゼット', kind: 'kana' }, { hojin_bango: 'C', alias: 'ゼットティージェーブイワイ', kind: 'kana' }, { hojin_bango: 'D', alias: 'ティージェーブイダブリュー', kind: 'kana' }]);
  assert.deepEqual(variants.find('tjv').ids, ['A', 'B', 'D'], 'B says ティ and ジェイ, D says ティー and ジェー; C has them after a Z');
});

test('suggest: up to five names that look like a text that no name is and that is no part of one, the nearest first, each with the name it looks like when that is not the registered name', () => {
  const crowd = createCompanyNames([
    ...Array.from({ length: 7 }, (_, k) => ({ hojin_bango: `A${k}`, name: `ヌヴェラ商事${k}株式会社` })),
    { hojin_bango: 'ZM', name: '株式会社ゾルミナ' },
    { hojin_bango: 'KV', name: '株式会社カルヴェトリノス' },
    { hojin_bango: 'TY', name: 'トルミ自動車株式会社' },
    { hojin_bango: 'QN', name: 'Ｑ－ＮＯＲＶＡ株式会社' },
    { hojin_bango: 'ZN', name: 'ズノー株式会社' },
  ], [
    ...Array.from({ length: 7 }, (_, k) => ({ hojin_bango: `A${k}`, alias: `Nuvelatrade${k} Co., Ltd.`, kind: 'name_en' })),
    { hojin_bango: 'ZN', alias: 'zuno', kind: 'site' },
  ]);
  const ids = (text) => crowd.suggest(text).map((s) => s.id);
  assert.deepEqual(ids('nuvelat'), ['A0', 'A1', 'A2', 'A3', 'A4'], 'five of seven, the first five when none is nearer');
  assert.deepEqual(ids('ゾルミナー'), ['ZM'], 'a typing mistake');
  assert.deepEqual(ids('トルミ自動者'), ['TY']);
  assert.deepEqual(ids('カルヴェトリノスホールディングス'), ['KV'], 'a name and more');
  assert.deepEqual(ids('qnorva'), ['QN'], 'the same once the punctuation is gone comes first');
  assert.deepEqual(ids('zunoo'), ['ZN'], 'a website name and more');
  assert.deepEqual(crowd.suggest('nuvelat')[0], { id: 'A0', via: { kind: 'name_en', text: 'Nuvelatrade0 Co., Ltd.' } });
  assert.deepEqual(crowd.suggest('ズノーー')[0]?.via ?? null, null, 'the registered name has none to show');
  assert.deepEqual(crowd.suggest('Grauwind'), [], 'nothing looks like it');
  assert.deepEqual(crowd.suggest('a'), [], 'one character looks like everything');
  assert.deepEqual(crowd.suggest(''), []);
  assert.deepEqual(crowd.suggest('株式会社'), [], 'a legal form is nothing');
  assert.deepEqual(ids('sto'), [], 'a website name is not offered for a typing mistake or a part of it: it is a piece of an address');
});

test('what is looked at is told: names alone for a short text, the aliases too from three characters', () => {
  assert.equal(names.find('ツム').aliased, false);
  assert.equal(names.find('ツムワ').aliased, true);
  assert.deepEqual(names.find('ツム').ids, []);
  assert.deepEqual(names.find('ツムワ').byName, [], 'byName: the companies whose registered name has the text');
  assert.deepEqual(names.find('トルミ').byName, ['TORUMI']);
  assert.deepEqual(names.find('トルミ').ids, ['TORUMI', 'TSUSHO']);
});

test('aliasWords folds a text and splits it into words; aliasKey is the words joined', () => {
  assert.deepEqual(aliasWords('Tsumuwa R.T.K. Lines, Ltd.'), ['tsumuwa', 'r', 't', 'k', 'lines']);
  assert.deepEqual(aliasWords('TSUMUWA & CO., LTD.'), ['tsumuwa']);
  assert.deepEqual(aliasWords('ｋａｖｅｎｄｏ  Inc.'), ['kavendo']);
  assert.deepEqual(aliasWords('ぺるてぃ'), ['ペルテイ']);
  assert.deepEqual(aliasWords('ペルティ株式会社'), ['ペルテイ']);
  assert.deepEqual(aliasWords('ペルティ 株式会社 ペルティ'), ['ペルテイ', 'ペルテイ']);
  assert.deepEqual(aliasWords('Co., Ltd.'), []);
  assert.equal(aliasKey('Tsumuwa R.T.K. Lines, Ltd.'), 'tsumuwartklines');
  assert.equal(aliasKey('mul-dren'), 'muldren');
  assert.equal(aliasKey(''), '');
  assert.equal(aliasKey(null), '');
});
