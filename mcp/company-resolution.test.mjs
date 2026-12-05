// Run: node --test mcp/company-resolution.test.mjs
// A company that is not in the data must not silently become another company. On 2026-10-23 a test asked for a company that jobContext does not have, and got no error: the postings were
// those of an airline whose English name starts with the words of the text. The same shape with made-up names: the English name "Velquara Airlines Japan Co., Ltd." is the words velquara, airlines
// and japan, the text "VELQUARA AI" folds to velquaraai, and velquaraai is the start of velquaraairlinesjapan (company-names.mjs used to match an English name at the start of a word, over the words
// joined). Every tool that takes a company (get_company, search_jobs, filter_jobs, match_resume, search_by_meaning; similar_jobs has no company argument) asks store.companyMatch, so these tests
// are at the handlers, over a made-up file whose companies and other names (company_aliases) have the shapes of the rows of the real serving file of 2026-10-21. What must hold:
//   - a text that is the name of a company, folded (NFKC, case, blanks, 株式会社; its English name; its reading, unless a registered name has the text as it was written), is that company
//   - a text that is a part of a name stands for the companies that have it, as it always did (トルミ finds トルミ紡織), and the answer says that this was not an exact match and which companies
//     are named exactly so, and how; a Latin text is a part only where a word of the name starts and ends (mirva is not in MirvaQ, ECT is not in connECTralis, velquara ai is not in
//     velquara airlines japan)
//   - the name of a company's website is not the name of the company (a review found one taken for it): a match by it alone is flagged in every tool, with the number of companies that share it
//   - otherwise the call is refused as no_company, with up to 5 names that look like the text, to ask the user about (they are never taken)
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { COMPANIES, FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';

const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const TRIVEN = '0999000003003', LS = '0999000003006', LS_TECHNO = '0999000003005', MIRVAQ = '0999000003010', AIR = '0999000003007', AIRE = '0999000003004', VZ = '0999000003008';
const ACME = '0999000002005', ECT = '0999000003012', ECT_SI = '0999000003013', BELQ = '0999000003014', TSUSHO = '0999000003015', TORUMI = '0999000002002';
// the group called しおぎり and シオギリ株式会社, the ニヨロン companies, the three companies whose website name is a generic word, the four that share zfq, and the KVX companies
const SHIOGIRI_MD = '0999000003001', SHIOGIRI_FOODS = '0999000003016', SHIOGIRI_LOGI = '0999000003017', SHIOGIRI_HD = '0999000003018';
const NYORON = '0999000003019', NYORONMEDICAL = '0999000003009', QVRM_ADV = '0999000003002', WAVE_PRINT = '0999000003011';
const ZFQ = ['0999000003020', '0999000003021', '0999000003022', '0999000003023'], KVXRX = '0999000003024';
// companies that share a name (a review found such names): two whose registered names are the same once the legal form is gone, two with the same reading, four medical corporations with one reading,
// and two that share the text Volne, one by its registered name and one by its English name
const VOLNE1 = '0999000003026', VOLNE2 = '0999000003027', SUIREI_A = '0999000003028', SUIREI_B = '0999000003029', RYOGETSU = ['0999000003030', '0999000003031', '0999000003032', '0999000003033'];
const VOLNE_CAPS = '0999000003034', VOLNE_SPELLED = '0999000003035';
// hojin_bango, name, employees, company_url, shokuba_url, careers.site_url, careers.site_final_url
const CAST = [
  [TRIVEN, '株式会社ＴＲｉｖｅｎ', 32], [LS, '株式会社ルヴォシェルト', 347], [LS_TECHNO, 'ルヴォシェルトテクノ株式会社', 76], [MIRVAQ, '株式会社ＭｉｒｖａＱ', 84],
  [AIR, '蒼翼航空株式会社', 1246], [AIRE, '蒼翼航空機材販売株式会社', 603], [VZ, 'ＶＺ　Ｃｏｎｎｅｃｔｒａｌｉｓ　Ｊａｐａｎ合同会社', 153],
  [ECT, 'ゼクティア通信株式会社', 2297], [ECT_SI, 'ＥＣＴソリュート株式会社', 589], [BELQ, 'ベルキロンコネクト株式会社', 1219], [TSUSHO, '取海通商株式会社', 1152],
  [SHIOGIRI_MD, 'シオギリ株式会社', 69], [SHIOGIRI_FOODS, '株式会社しおぎり食品', 2236], [SHIOGIRI_LOGI, 'しおぎり物流株式会社', 1124], [SHIOGIRI_HD, '株式会社しおぎりホールディングス', 138],
  [NYORON, 'ニヨロン株式会社', 1272], [NYORONMEDICAL, 'ニヨロンメディカル株式会社', 603], [QVRM_ADV, '株式会社ＱＶＲＭアドバイザリー', 169], [WAVE_PRINT, '霞見美術印刷株式会社', 16],
  [ZFQ[0], 'ゼルフィナ株式会社', 1187], [ZFQ[1], 'ゼルフィナデジタル株式会社', 347], [ZFQ[2], 'ゼルフィナ・テクノ株式会社', 169], [ZFQ[3], 'ＺＦシステムズ株式会社', 76],
  [KVXRX, 'ＫＶＸＲＸネットワークス株式会社', 146],
  [VOLNE1, '株式会社ヴォルネ', 69], [VOLNE2, 'ヴォルネ株式会社', 27], [SUIREI_A, '翠嶺航業株式会社', 161], [SUIREI_B, '翠嶺興業株式会社', 1124],
  [RYOGETSU[0], '医療法人社団稜月会', 76], [RYOGETSU[1], '医療法人涼月会', 27], [RYOGETSU[2], '社会医療法人遼月会', 84], [RYOGETSU[3], '医療法人社団諒月会', 69],
  [VOLNE_CAPS, 'ＶＯＬＮＥ株式会社', 21], [VOLNE_SPELLED, 'ブイオーエルエヌイー株式会社', 12],
].map(([id, name, employees]) => [id, name, employees, null, null, null, null]);
const posting = (id, n, word) => [id, `https://resolution.example/${n}`, 'html', `${word} スタッフ`, '東京都', '正社員', null, `${word} の仕事です。\n`];
const KVX_SYS = '0999000002003'; // of the fixture, with no posting that says 仕事: it gets one for the tests of KVX
const JOBS = [...FIXTURE_JOBS, ...CAST.map(([id], n) => posting(id, n, `WORD${n}`)), posting(TORUMI, 90, 'WORDTORUMI'), posting(KVX_SYS, 92, 'WORDKVXSYS')]; // the postings of the fixture say nothing of 仕事, which search_jobs asks for
// [hojin_bango, alias, kind]
const ALIASES = [
  [TRIVEN, 'トリヴェン', 'kana'], [TRIVEN, 'triven', 'site'],
  [LS, 'ルヴォシェルト', 'kana'], [LS, 'luvoschelt', 'site'],
  [LS_TECHNO, 'ルヴォシェルトテクノ', 'kana'], [LS_TECHNO, 'lstechno', 'site'],
  [MIRVAQ, 'ミルヴァキュー', 'kana'], [MIRVAQ, 'mirvaq', 'site'],
  [AIR, 'ソウヨクコウクウ', 'kana'], [AIR, 'Velquara Airlines Japan Co., Ltd.', 'name_en'], [AIR, 'vqj', 'site'],
  [AIRE, 'ソウヨクコウクウキザイハンバイ', 'kana'], [AIRE, 'vqm', 'site'],
  [VZ, 'ブイゼットコネクトラリスジャパン', 'kana'],
  [ECT, 'ゼクティアツウシン', 'kana'], [ECT, 'ECT Corporation', 'name_en'], [ECT, 'ect', 'site'],
  [ECT_SI, 'エクトソリュート', 'kana'],
  [BELQ, 'ベルキロンコネクト', 'kana'], [BELQ, 'Belqiron Connect Co., Ltd.', 'name_en'], [BELQ, 'belqiron', 'site'],
  [TSUSHO, 'トルミツウショウ', 'kana'], [TORUMI, 'トルミジドウシャ', 'kana'],
  [SHIOGIRI_MD, 'シオギリ', 'kana'], [SHIOGIRI_FOODS, 'シオギリショクヒン', 'kana'], [SHIOGIRI_FOODS, 'shiogirifoods', 'site'], [SHIOGIRI_LOGI, 'シオギリブツリュウ', 'kana'], [SHIOGIRI_HD, 'シオギリホールディングス', 'kana'],
  [NYORON, 'ニヨロン', 'kana'], [NYORON, 'NYORON INC.', 'name_en'], [NYORON, 'nyoron', 'site'], [NYORONMEDICAL, 'ニヨロンメディカル', 'kana'],
  // the generic labels that the table of 2026-10-21 holds (jp.medical.nyoron, a customer's page on the host of an ISP, home.qvrm): build-aliases.mjs no longer makes them, the tables made before still have them
  [NYORONMEDICAL, 'medical', 'site'], [QVRM_ADV, 'キューブイアールエムアドバイザリー', 'kana'], [QVRM_ADV, 'home', 'site'], [WAVE_PRINT, 'カスミビジュツインサツ', 'kana'], [WAVE_PRINT, 'wave', 'site'],
  // the brand and the label in front of a brand's own top-level domain (jp.medical.nyoron), together, as the name of the website: what build-aliases.mjs makes of it now
  [NYORONMEDICAL, 'nyoron medical', 'site'],
  ...ZFQ.map((id) => [id, 'zfq', 'site']), [ZFQ[0], 'ゼルフィナ', 'kana'], [ZFQ[1], 'ゼルフィナデジタル', 'kana'], [ZFQ[2], 'ゼルフィナテクノ', 'kana'], [ZFQ[3], 'ゼットエフシステムズ', 'kana'],
  [KVXRX, 'ケーブイエックスアールエックスネットワークス', 'kana'],
  [SUIREI_A, 'スイレイコウギョウ', 'kana'], [SUIREI_B, 'スイレイコウギョウ', 'kana'], ...RYOGETSU.map((id) => [id, 'リョウゲツカイ', 'kana']), [VOLNE_SPELLED, 'Volne Co., Ltd.', 'name_en'],
];
const cast = (name = 'cast', rows = {}) => makeFixtureDb(join(tmp.dir, name), { companies: [...COMPANIES, ...CAST], jobs: JOBS, aliases: ALIASES, ...rows });
const nameOf = (id) => CAST.find(([c]) => c === id)?.[1];
const companiesOf = (body) => [...new Set(body.results.map((r) => r.company))];

// every tool that takes a company, with the arguments of a call that names it
const askers = (company) => [
  ['get_company', { company }],
  ['filter_jobs', { company }],
  ['search_jobs', { query: '仕事', company }],
  ['match_resume', { resume: '営業の経験が5年あります。', company }],
  ['search_by_meaning', { request: '営業 東京', company }],
];

t('VELQUARA AI is not 蒼翼航空: no tool that takes a company answers it with the postings of Velquara Airlines Japan, and the refusal names 蒼翼航空 (with its 法人番号) as a name to ask the user about', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['VELQUARA AI', 'velquara ai', 'Velquara Ai', 'ＶＥＬＱＵＡＲＡ　ＡＩ', 'VELQUARA-AI', 'velquaraai', 'velquara air', 'Velquara Airline']) {
    for (const [tool, args] of askers(company)) {
      const answer = await call(service, tool, args);
      assert.equal(answer.isError, true, `${tool} ${company}: refused`);
      assert.equal(errorKindOf(answer), 'no_company', `${tool} ${company}`);
      const message = text(answer);
      assert.match(message, /^No company in jobContext is called /, `${tool} ${company}`);
      assert.ok(message.includes(nameOf(AIR)) && message.includes(AIR), `${tool} ${company}: the name and the 法人番号 of 蒼翼航空 are given as a similar name\n${message}`);
      assert.match(message, /Ask the user whether one of them is the company they mean; do not use one without asking/, `${tool} ${company}: it is the user who says whether it is that company`);
      assert.match(message, /Nothing was searched/, `${tool} ${company}`);
    }
  }
});

// ---- names that are in the data keep resolving ---------------------------------------------------------------------------------------------------------------------------------------
// [the texts that name one company, each written the way a user, or a model that copies what the user wrote, may write it; the companies they stand for; the one that they name exactly, or
// null when the text is only the name of a website]
// (the katakana ルヴォシェルト is also a part of the name of ルヴォシェルトテクノ, and 蒼翼航空 and its reading of those of 蒼翼航空機材販売: as it always was, those are searched too and the answer says so)
const WRITTEN = [
  [['株式会社ＴＲｉｖｅｎ', 'ＴＲｉｖｅｎ株式会社', 'ＴＲｉｖｅｎ', 'TRiven', 'triven', 'TRIVEN', 'ＴＲＩＶＥＮ', ' TRiven ', '株式会社 TRiven', '株式会社TRiven', '(株)TRiven', 'トリヴェン', 'とりゔぇん', 'ﾄﾘｳﾞｪﾝ', TRIVEN], [TRIVEN], TRIVEN],
  [['MirvaQ', 'mirvaq', 'MIRVAQ', 'ＭｉｒｖａＱ', 'ｍｉｒｖａｑ', 'ＭＩＲＶＡＱ', 'Mirva Q', '株式会社MirvaQ', '株式会社ＭｉｒｖａＱ', 'MirvaQ株式会社', 'ＭｉｒｖａＱ株式会社', 'ミルヴァキュー', MIRVAQ], [MIRVAQ], MIRVAQ],
  [[LS], [LS], LS],
  [['luvoschelt', 'LuvoSchelt', 'ＬＵＶＯＳＣＨＥＬＴ'], [LS], null],
  [['ルヴォシェルト', '株式会社ルヴォシェルト', 'ルヴォシェルト株式会社', 'ﾙｳﾞｫｼｪﾙﾄ', 'ルヴォ シェルト'], [LS, LS_TECHNO], LS],
  [['Velquara Airlines Japan', 'VELQUARA AIRLINES JAPAN CO., LTD.', 'velquaraairlinesjapan', 'velquara-airlines-japan', AIR], [AIR], AIR],
  [['vqj', 'VQJ'], [AIR], null],
  [['蒼翼航空', '蒼翼航空株式会社', 'ソウヨクコウクウ', 'そうよくこうくう'], [AIR, AIRE], AIR],
];
const sorted = (list) => [...list].sort();

t('the names of the companies that are in the data resolve to that company, in every tool: with and without 株式会社, in half-width and full-width letters, in any case, with blanks, by reading or English name, or by 法人番号; the name of a website resolves too, flagged as what it is', async () => {
  const service = await open({ db: (await cast()).path });
  for (const [texts, searched, exact] of WRITTEN) {
    for (const company of texts) {
      const where = `${JSON.stringify(company)}`;
      const filtered = json(await call(service, 'filter_jobs', { company, limit: 25 }));
      assert.deepEqual(sorted(companiesOf(filtered)), sorted(searched.map(nameOf)), `filter_jobs ${where}`);
      assert.equal(filtered.total, searched.length, `filter_jobs ${where}: the one posting of each company`);
      const match = filtered.company_match;
      if (exact === null) {
        assert.equal(match.exact, false, `filter_jobs ${where}: the name of a website is not the name of the company`);
        assert.deepEqual(match.by_website_name, { count: 1, names: [nameOf(searched[0])], shared_by: 1 }, `filter_jobs ${where}`);
        assert.ok(!('named_exactly' in match), where);
      } else if (searched.length === 1) assert.ok(!('company_match' in filtered), `filter_jobs ${where}: nothing to say of a text that names one company and no other`);
      else assert.deepEqual(match.named_exactly.companies.map((c) => c.name), [nameOf(exact)], `filter_jobs ${where}`);
      const searchedBy = json(await call(service, 'search_jobs', { query: '仕事', company }));
      assert.deepEqual(sorted(companiesOf(searchedBy)), sorted(searched.map(nameOf)), `search_jobs ${where}`);
      const sheet = json(await call(service, 'get_company', { company }));
      if (searched.length === 1) {
        assert.equal(sheet.company?.hojin_bango, searched[0], `get_company ${where}: the sheet of ${nameOf(searched[0])}`);
        assert.equal('company_match' in sheet, exact === null, `get_company ${where}: the sheet says it when the text is a website name only`);
      } else {
        assert.deepEqual(sorted(sheet.candidates.map((c) => c.hojin_bango)), sorted(searched), `get_company ${where}: a list to choose from`);
        assert.ok(sheet.hint.includes(`${nameOf(exact)} (法人番号 ${exact}) is named exactly`), `get_company ${where}: the list says which one is named exactly so\n${sheet.hint}`);
        assert.deepEqual(sheet.candidates.map((c) => c.matched_by).sort(), [...searched.map((id) => (id === exact ? sheet.candidates.find((c) => c.hojin_bango === id).matched_by : 'part_of_name'))].sort(), `get_company ${where}: each says how it matched`);
        assert.ok(['name', 'english', 'reading'].includes(sheet.candidates.find((c) => c.hojin_bango === exact).matched_by), `get_company ${where}: the one that is named so says by what`);
      }
    }
    const company = texts[0];
    const matched = json(await call(service, 'match_resume', { resume: '営業の経験が5年あります。', company, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(matched)), sorted(searched.map(nameOf)), `match_resume ${JSON.stringify(company)}`);
    const meant = json(await call(service, 'search_by_meaning', { request: '営業 東京', company, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(meant)), sorted(searched.map(nameOf)), `search_by_meaning ${JSON.stringify(company)}`);
  }
});

// ---- a part of a word is not a name ------------------------------------------------------------------------------------------------------------------------------------------------
t('a Latin text is not found inside a longer word: mirva is not MirvaQ, connect is not connectralis, belqi is not Belqiron; the refusal offers the names that have it inside a word, and the whole word is found', async () => {
  const service = await open({ db: (await cast()).path });
  // [the text, the company whose name has it inside a longer word (the refusal offers it)]
  const inside = [['Mirva', MIRVAQ], ['mirva', MIRVAQ], ['Mirv', MIRVAQ], ['irvaq', MIRVAQ], ['belqi', BELQ], ['Belqir', BELQ], ['Belqiron Conn', BELQ], ['onnect', BELQ], ['connectral', VZ], ['Velquara Airline', AIR]];
  for (const [company, offered] of inside) {
    for (const [tool, args] of [['get_company', { company }], ['filter_jobs', { company }]]) {
      const answer = await call(service, tool, args);
      assert.equal(answer.isError, true, `${tool} ${company}: a part of a word is no name`);
      assert.equal(errorKindOf(answer), 'no_company', `${tool} ${company}`);
      assert.ok(text(answer).includes(`法人番号 ${offered}`), `${tool} ${company}: ${nameOf(offered)} is offered\n${text(answer)}`);
    }
  }
  // a whole word of a name is found: Connect is a word of Belqiron Connect, and is not the start of Connectralis (VZ Connectralis Japan has it inside a word)
  const connect = json(await call(service, 'filter_jobs', { company: 'Connect', limit: 25 }));
  assert.deepEqual([...new Set(connect.results.map((r) => r.company))], [nameOf(BELQ)]);
  assert.equal(json(await call(service, 'get_company', { company: 'connect' })).company.hojin_bango, BELQ);
  // ... and so is a word of a registered name that is written with blanks: Japan is a word of VZ Connectralis Japan, of Acme Japan K.K. and of the English name Velquara Airlines Japan
  const japan = json(await call(service, 'get_company', { company: 'Japan' }));
  assert.deepEqual(japan.candidates.map((c) => c.hojin_bango).sort(), [ACME, AIR, VZ].sort());
});

t('ECT is the company named ECT and the companies that have ECT as a word of their names (ＥＣＴソリュート), and not the one whose name has ECT inside connectralis', async () => {
  const service = await open({ db: (await cast()).path });
  const filtered = json(await call(service, 'filter_jobs', { company: 'ECT', limit: 25 }));
  assert.deepEqual(sorted(companiesOf(filtered)), sorted([nameOf(ECT), nameOf(ECT_SI)]), 'ＶＺ Ｃｏｎｎｅｃｔｒａｌｉｓ Ｊａｐａｎ is not among them');
  assert.deepEqual(filtered.company_match.named_exactly, { count: 1, companies: [{ name: nameOf(ECT), matched_by: 'english' }] }, 'ECT Corporation is its English name');
  assert.equal(filtered.company_match.searched, 2);
  assert.deepEqual(filtered.company_match.part_of_name, { count: 1, names: [nameOf(ECT_SI)] });
  const list = json(await call(service, 'get_company', { company: 'ect' }));
  assert.deepEqual(sorted(list.candidates.map((c) => c.hojin_bango)), sorted([ECT, ECT_SI]));
  assert.deepEqual(list.candidates.map((c) => [c.hojin_bango, c.matched_by]).sort(), [[ECT, 'english'], [ECT_SI, 'part_of_name']].sort());
});

// ---- the answer says how the text was read -------------------------------------------------------------------------------------------------------------------------------------------
const searchers = (company) => askers(company).filter(([tool]) => tool !== 'get_company');

t('a text that is the name of a company searches that company and, as it always did, the companies that have it as a part of their names; the answer tells which is which, and how the first matched (ルヴォシェルト is the name of one and a part of the name of another)', async () => {
  const service = await open({ db: (await cast()).path });
  for (const [tool, args] of searchers('ルヴォシェルト')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(body)), sorted([nameOf(LS), nameOf(LS_TECHNO)]), tool);
    const match = body.company_match;
    assert.equal(match.asked, 'ルヴォシェルト', tool);
    assert.equal(match.exact, false, 'not every company searched is named so');
    assert.equal(match.searched, 2, tool);
    assert.deepEqual(match.named_exactly, { count: 1, companies: [{ name: nameOf(LS), matched_by: 'name' }] }, tool);
    assert.deepEqual(match.part_of_name, { count: 1, names: [nameOf(LS_TECHNO)] }, tool);
    assert.ok(!('by_website_name' in match), tool);
    assert.match(match.note, /^"ルヴォシェルト" is the exact name of a company \(named_exactly\)\. 1 other company has it as a part of a name \(part_of_name\)\. All of them were searched: this is not an exact match\./, tool);
    assert.match(match.note, /the 13-digit 法人番号 of a company searches that company only/, tool);
  }
  // the 法人番号 searches one company, and has nothing to say; so does a text that names one company and is a part of no other name
  for (const company of [LS, LS_TECHNO, 'TRiven', TRIVEN, 'ソウヨクコウクウキザイハンバイ']) {
    const filtered = json(await call(service, 'filter_jobs', { company }));
    assert.ok(!('company_match' in filtered), `${company}: ${JSON.stringify(filtered.company_match)}`);
  }
  assert.ok(!('company_match' in json(await call(service, 'get_company', { company: 'TRiven' }))));
  assert.ok(!('company_match' in json(await call(service, 'get_company', { company: LS }))));
});

t('every company named exactly says how: by its registered name, its English name or its reading (ソウヨクコウクウ is the reading of 蒼翼航空 and the start of the reading of 蒼翼航空機材販売; ニョロン, as it is typed, is the reading of ニヨロン)', async () => {
  const service = await open({ db: (await cast()).path });
  const reading = json(await call(service, 'filter_jobs', { company: 'ソウヨクコウクウ', limit: 25 }));
  assert.deepEqual(reading.company_match.named_exactly, { count: 1, companies: [{ name: nameOf(AIR), matched_by: 'reading' }] });
  assert.deepEqual(reading.company_match.part_of_name, { count: 1, names: [nameOf(AIRE)] });
  const typed = json(await call(service, 'filter_jobs', { company: 'ニョロン', limit: 25 }));
  assert.deepEqual(typed.company_match.named_exactly, { count: 1, companies: [{ name: nameOf(NYORON), matched_by: 'reading' }] }, 'no registered name has ニョロン as it was typed, so the reading is the name');
  assert.deepEqual(typed.company_match.part_of_name, { count: 1, names: [nameOf(NYORONMEDICAL)] }, 'the reading of ニヨロンメディカル starts with it');
  const english = json(await call(service, 'filter_jobs', { company: 'NYORON INC', limit: 25 }));
  assert.ok(!('company_match' in english), 'an English name that only one company has');
});

t('しおぎり is the name of a group and not of シオギリ株式会社, whose reading is シオギリ: once the kana are folded a reading equals the text, but when registered names have the text as it was written the reading is no name (a review found the case)', async () => {
  const service = await open({ db: (await cast()).path });
  const group = [SHIOGIRI_MD, SHIOGIRI_FOODS, SHIOGIRI_LOGI, SHIOGIRI_HD];
  for (const [tool, args] of searchers('しおぎり')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(body)), sorted(group.map(nameOf)), `${tool}: the group is searched, as it always was`);
    const match = body.company_match;
    assert.equal(match.exact, false, tool);
    assert.equal(match.searched, 4, tool);
    assert.ok(!('named_exactly' in match), `${tool}: no company is named しおぎり, and シオギリ株式会社 is not`);
    assert.equal(match.part_of_name.count, 4, tool);
    assert.ok(match.part_of_name.names.includes(nameOf(SHIOGIRI_MD)), `${tool}: シオギリ株式会社 is a part like the others`);
    assert.match(match.note, /^No company is named exactly "しおぎり"\. 4 companies have it as a part of a name \(part_of_name\)\. All of them were searched: this is not an exact match\./, tool);
    assert.ok(!match.note.includes('is the exact name'), tool);
  }
  const list = json(await call(service, 'get_company', { company: 'しおぎり' }));
  assert.match(list.hint, /None of them is named exactly "しおぎり"/);
  assert.deepEqual(list.candidates.map((c) => c.matched_by), group.map(() => 'part_of_name'), 'and each says how it matched');
  // the katakana spelling is the registered name of シオギリ株式会社, and only of it
  for (const [tool, args] of searchers('シオギリ')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(body.company_match.named_exactly, { count: 1, companies: [{ name: nameOf(SHIOGIRI_MD), matched_by: 'name' }] }, tool);
    assert.equal(body.company_match.part_of_name.count, 3, `${tool}: the readings of the group start with シオギリ`);
  }
  const kata = json(await call(service, 'get_company', { company: 'シオギリ' }));
  assert.ok(kata.hint.includes(`${nameOf(SHIOGIRI_MD)} (法人番号 ${SHIOGIRI_MD}) is named exactly`));
});

t('a text that is the exact name of several companies is flagged too: they share the name, the answer lists them with how each matched and says to ask the user which one (a review found such names: the legal form is no part of a name, a reading is shared)', async () => {
  const service = await open({ db: (await cast()).path });
  // [the text, the companies it names exactly, how each matched]
  const shared = [
    ['ヴォルネ株式会社', [VOLNE1, VOLNE2], ['name', 'name']],
    ['すいれいこうぎょう', [SUIREI_A, SUIREI_B], ['reading', 'reading']],
    ['りょうげつかい', RYOGETSU, ['reading', 'reading', 'reading', 'reading']],
    ['Volne', [VOLNE_CAPS, VOLNE_SPELLED], ['name', 'english']],
  ];
  for (const [company, ids, how] of shared) {
    for (const [tool, args] of searchers(company)) {
      const body = json(await call(service, tool, { ...args, limit: 25 }));
      assert.deepEqual(sorted(companiesOf(body)), sorted(ids.map(nameOf)), `${tool} ${company}: all of them, as they always were`);
      const match = body.company_match;
      assert.equal(match.asked, company, tool);
      assert.equal(match.exact, true, `${tool} ${company}: every one of them is named exactly so`);
      assert.equal(match.searched, ids.length, `${tool} ${company}`);
      assert.deepEqual(match.named_exactly, { count: ids.length, companies: ids.map((id, n) => ({ name: nameOf(id), matched_by: how[n] })) }, `${tool} ${company}`);
      assert.ok(!('by_website_name' in match) && !('part_of_name' in match), `${tool} ${company}`);
      assert.equal(match.note, `${JSON.stringify(company)} is the exact name of ${ids.length} companies (named_exactly): they share this name. All of them were searched. Tell the user which companies they are and ask which one they mean; the 13-digit 法人番号 of a company searches that company only.`, `${tool} ${company}`);
    }
    // the list of get_company is a list to choose from already, and is as it was
    const list = json(await call(service, 'get_company', { company }));
    assert.deepEqual(sorted(list.candidates.map((c) => c.hojin_bango)), sorted(ids), company);
  }
  // one company named so, alone, is as before: nothing to say; so is the 法人番号 of one of them
  assert.ok('company_match' in json(await call(service, 'filter_jobs', { company: 'ＶＯＬＮＥ' })), 'Volne, written full-width, is the name of two');
  assert.ok(!('company_match' in json(await call(service, 'filter_jobs', { company: VOLNE1 }))));
  assert.ok(!('company_match' in json(await call(service, 'filter_jobs', { company: '翠嶺航業株式会社' }))), 'a name that is one company\'s alone, whose reading another company has');
});

t('a text that is only a part of names searches the companies that have it and says so: this was not an exact match (トルミ is the group, 蒼翼航空電 a part of one kanji name)', async () => {
  const service = await open({ db: (await cast()).path });
  for (const [tool, args] of searchers('トルミ')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(companiesOf(body).sort(), ['トルミ自動車株式会社', '取海通商株式会社'].sort(), tool);
    const match = body.company_match;
    assert.equal(match.exact, false, tool);
    assert.equal(match.asked, 'トルミ', tool);
    assert.equal(match.searched, 2, tool);
    assert.deepEqual(match.part_of_name, { count: 2, names: ['トルミ自動車株式会社', '取海通商株式会社'] }, tool);
    assert.ok(!('named_exactly' in match) && !('by_website_name' in match), `${tool}: no company is named so`);
    assert.match(match.note, /^No company is named exactly "トルミ"\. 2 companies have it as a part of a name \(part_of_name\)\. All of them were searched: this is not an exact match\./, tool);
    assert.match(match.note, /the 13-digit 法人番号 of a company searches that company only/, tool);
  }
  const list = json(await call(service, 'get_company', { company: 'トルミ' }));
  assert.equal(list.matches, 2);
  assert.match(list.hint, /None of them is named exactly "トルミ": it is a part of each name\./, 'a list of companies that have the text as a part of their names says so');
  assert.deepEqual(list.candidates.map((c) => c.matched_by), ['part_of_name', 'part_of_name']);
  // one company: its sheet, with the same words
  const one = json(await call(service, 'get_company', { company: '蒼翼航空機材' }));
  assert.equal(one.company.hojin_bango, AIRE);
  assert.equal(one.company_match.exact, false);
  assert.equal(one.company_match.searched, 1);
  assert.deepEqual(one.company_match.part_of_name, { count: 1, names: [nameOf(AIRE)] });
  assert.match(one.company_match.note, /^No company is named exactly "蒼翼航空機材"\. 1 company has it as a part of a name \(part_of_name\)\. It was searched: this is not an exact match\. Tell the user which company was searched;/);
  // a list of companies that share a name (the English name of two companies): all are named exactly so, and the list says nothing more
  const shared = await cast('shared', { aliases: [...ALIASES, [ECT_SI, 'Belqiron Connect Co., Ltd.', 'name_en']] });
  const sharing = json(await call(await open({ db: shared.path }), 'get_company', { company: 'Belqiron Connect' }));
  assert.deepEqual(sharing.candidates.map((c) => c.hojin_bango).sort(), [ECT_SI, BELQ].sort());
  assert.ok(!/named exactly/.test(sharing.hint), sharing.hint);
  assert.ok(sharing.candidates.every((c) => !('matched_by' in c)), 'a list in which every company is named so says nothing more');
  // ... in the list to choose from; the search tools flag it all the same (several companies share the name)
  const filtered = json(await call(await open({ db: shared.path }), 'filter_jobs', { company: 'Belqiron Connect', limit: 25 }));
  assert.equal(filtered.company_match.exact, true);
  assert.deepEqual(filtered.company_match.named_exactly.companies.map((c) => c.matched_by), ['english', 'english']);
});

// ---- the name of a website is not the name of the company ----------------------------------------------------------------------------------------------------------------------------
t('a match by the name of a website alone is flagged in every tool: not an exact match, matched by the website, and how many companies share it (zfq is the website of four companies; the generic labels Medical, Wave and Home of the tables made before)', async () => {
  const service = await open({ db: (await cast()).path });
  for (const [tool, args] of searchers('zfq')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(body)), sorted(ZFQ.map(nameOf)), `${tool}: all four, as they always were`);
    const match = body.company_match;
    assert.equal(match.exact, false, tool);
    assert.equal(match.searched, 4, tool);
    assert.deepEqual(match.by_website_name, { count: 4, names: ZFQ.map(nameOf), shared_by: 4 }, tool);
    assert.ok(!('named_exactly' in match) && !('part_of_name' in match), tool);
    assert.match(match.note, /^No company is named exactly "zfq"\. The 4 companies searched have it as the name of their website, which 4 companies share \(by_website_name\): a website name is not the name of the company\. All of them were searched: this is not an exact match\./, tool);
  }
  const list = json(await call(service, 'get_company', { company: 'zfq' }));
  assert.equal(list.matches, 4);
  assert.deepEqual(list.candidates.map((c) => c.matched_by), ['site', 'site', 'site', 'site'], 'each company of the list says how it matched');
  assert.match(list.hint, /None of them is named exactly "zfq": they have it as the name of their website, which 4 companies share\./);
  // one company, and the labels of the table of 2026-10-21 that name nothing: Medical (jp.medical.nyoron), Wave (a customer's page on the host of an ISP), Home (home.qvrm)
  for (const [company, id] of [['Medical', NYORONMEDICAL], ['Wave', WAVE_PRINT], ['HOME', QVRM_ADV], ['luvoschelt', LS], ['vqj', AIR]]) {
    for (const [tool, args] of searchers(company)) {
      const body = json(await call(service, tool, { ...args, limit: 25 }));
      assert.deepEqual(companiesOf(body), [nameOf(id)], `${tool} ${company}`);
      const match = body.company_match;
      assert.equal(match.exact, false, `${tool} ${company}: the name of a website is not the name of the company`);
      assert.deepEqual(match.by_website_name, { count: 1, names: [nameOf(id)], shared_by: 1 }, `${tool} ${company}`);
      assert.ok(!('named_exactly' in match), `${tool} ${company}`);
      assert.match(match.note, new RegExp(`^No company is named exactly "${company}"\\. The company searched has it as the name of its website, which no other company has \\(by_website_name\\): a website name is not the name of the company\\. It was searched: this is not an exact match\\.`), `${tool} ${company}`);
    }
    const sheet = json(await call(service, 'get_company', { company }));
    assert.equal(sheet.company.hojin_bango, id, `get_company ${company}: the sheet is of the company, with the flag`);
    assert.deepEqual(sheet.company_match.by_website_name, { count: 1, names: [nameOf(id)], shared_by: 1 }, `get_company ${company}`);
  }
  // a website name that is also the registered name of the company is the name (triven), and so is the 法人番号 of a company that has one
  assert.ok(!('company_match' in json(await call(service, 'filter_jobs', { company: 'triven' }))));
  assert.ok(!('company_match' in json(await call(service, 'filter_jobs', { company: ZFQ[0] }))));
  // a website name next to a part of a name: vqj is the website of 蒼翼航空 and a word of the name ＶＱＪスカイ
  const SKY = '0999000003025';
  const sky = await cast('sky', { companies: [...COMPANIES, ...CAST, [SKY, 'ＶＱＪスカイ株式会社', 27, null, null, null, null]], jobs: [...JOBS, posting(SKY, 91, 'WORDSKY')], aliases: [...ALIASES, [SKY, 'ブイキュージェイスカイ', 'kana']] });
  const mixed = json(await call(await open({ db: sky.path }), 'filter_jobs', { company: 'vqj', limit: 25 }));
  assert.deepEqual(sorted(companiesOf(mixed)), sorted([nameOf(AIR), 'ＶＱＪスカイ株式会社']));
  assert.equal(mixed.company_match.searched, 2);
  assert.deepEqual(mixed.company_match.by_website_name, { count: 1, names: [nameOf(AIR)], shared_by: 1 });
  assert.deepEqual(mixed.company_match.part_of_name, { count: 1, names: ['ＶＱＪスカイ株式会社'] });
  assert.ok(!('named_exactly' in mixed.company_match));
  assert.match(mixed.company_match.note, /^No company is named exactly "vqj"\. The company searched has it as the name of its website, which no other company has \(by_website_name\): a website name is not the name of the company\. 1 other company has it as a part of a name \(part_of_name\)\. All of them were searched: this is not an exact match\./);
});

// ---- the names the refusal offers ------------------------------------------------------------------------------------------------------------------------------------------------------
t('the refusal offers at most 5 names, each with its 法人番号, the nearest first; a text that looks like no name is refused without any; the 法人番号 of an offered name then works', async () => {
  // eight companies whose English names start with the word nuvelatradeN: "nuvelat" is the start of each (a part of a word, so no name), and none is nearer than another
  const crowd = Array.from({ length: 8 }, (_, k) => [`099900000${3950 + k}`, `ヌヴェラ商事${k + 1}株式会社`, 100, null, null, null, null]);
  const { path } = await cast('crowd', { companies: [...COMPANIES, ...CAST, ...crowd], jobs: [...JOBS, ...crowd.map(([id], k) => posting(id, 100 + k, `WORDCROWD${k}`))], aliases: [...ALIASES, ...crowd.map(([id], k) => [id, `Nuvelatrade${k + 1} Co., Ltd.`, 'name_en'])] });
  const service = await open({ db: path });
  const refused = await call(service, 'filter_jobs', { company: 'Nuvelat' });
  assert.equal(errorKindOf(refused), 'no_company');
  const offered = [...text(refused).matchAll(/法人番号 (\d{13})/g)].map((m) => m[1]);
  assert.deepEqual(offered, crowd.slice(0, 5).map(([id]) => id), 'five of the eight, the first five of the file when none is nearer');
  assert.match(text(refused), /English name "Nuvelatrade1 Co\., Ltd\."/, 'and the name it looks like, when that is not the registered name');
  // a text that looks like no name: no name is offered, and it is said
  const none = await call(service, 'get_company', { company: 'Grauwind' });
  assert.equal(errorKindOf(none), 'no_company');
  assert.match(text(none), /^No company in jobContext is called "Grauwind": /);
  assert.ok(!/法人番号 \d{13}/.test(text(none)), 'no name is offered');
  assert.match(text(none), /No name in jobContext looks like it either\./);
  assert.match(text(none), /The company may not be in jobContext at all\./);
  // the 法人番号 of the name that was offered works in every tool
  const unknownName = await call(service, 'filter_jobs', { company: 'VELQUARA AI' });
  const [, number] = text(unknownName).match(/法人番号 (\d{13})/);
  assert.equal(number, AIR);
  for (const [tool, args] of askers(number)) assert.notEqual((await call(service, tool, args)).isError, true, tool);
});

t('a company text that is nothing once 株式会社 and blanks are taken away, a 法人番号 that no company has, and a text of one or two characters keep their own refusals', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['株式会社', ' (株) ', '合同会社']) {
    const answer = await call(service, 'get_company', { company });
    assert.equal(errorKindOf(answer), 'no_company', company);
    assert.match(text(answer), /has no name once 株式会社 and blanks are taken away/, company);
  }
  assert.match(text(await call(service, 'get_company', { company: '0999000003758' })), /^No company has the 法人番号 0999000003758\./);
  // two letters of a Latin name are no word of it (ＴＲ is the start of ＴＲｉｖｅｎ); a reading and the rest are looked up from three characters
  const short = await call(service, 'filter_jobs', { company: 'ＴＲ' });
  assert.equal(errorKindOf(short), 'no_company');
  assert.match(text(short), /a reading, English name or website name is looked up only from 3 characters/);
  assert.ok(text(short).includes(`法人番号 ${TRIVEN}`), 'but ＴＲｉｖｅｎ is offered');
});

t('Nyoron Medical finds ニヨロンメディカル by the name of its website (jp.medical.nyoron: the brand and the section together), flagged as what it is in every tool; Nyoron alone is still the brand and its sites, and the words next to it that no site has are refused (the rule for the own top-level domain of a brand)', async () => {
  const service = await open({ db: (await cast()).path });
  for (const company of ['Nyoron Medical', 'nyoron medical', 'NYORON MEDICAL', 'Nyoron-Medical', ' Nyoron  Medical ']) {
    for (const [tool, args] of searchers(company)) {
      const body = json(await call(service, tool, { ...args, limit: 25 }));
      assert.deepEqual(companiesOf(body), [nameOf(NYORONMEDICAL)], `${tool} ${company}`);
      const match = body.company_match;
      assert.equal(match.exact, false, `${tool} ${company}: the name of a website is not the name of the company`);
      assert.equal(match.searched, 1, `${tool} ${company}`);
      assert.deepEqual(match.by_website_name, { count: 1, names: [nameOf(NYORONMEDICAL)], shared_by: 1 }, `${tool} ${company}`);
      assert.ok(!('named_exactly' in match) && !('part_of_name' in match), `${tool} ${company}`);
      assert.match(match.note, /^No company is named exactly ".*"\. The company searched has it as the name of its website, which no other company has \(by_website_name\): a website name is not the name of the company\. It was searched: this is not an exact match\./, `${tool} ${company}`);
    }
    const sheet = json(await call(service, 'get_company', { company }));
    assert.equal(sheet.company.hojin_bango, NYORONMEDICAL, `get_company ${company}`);
    assert.deepEqual(sheet.company_match.by_website_name, { count: 1, names: [nameOf(NYORONMEDICAL)], shared_by: 1 }, `get_company ${company}`);
  }
  // Nyoron alone is the brand, as it was; a text with another word next to it that no site of the brand has is refused
  const brand = json(await call(service, 'filter_jobs', { company: 'Nyoron', limit: 25 }));
  assert.ok(companiesOf(brand).includes(nameOf(NYORON)), 'Nyoron is still Nyoron Inc.');
  for (const company of ['Nyoron Medicine', 'Nyoron Medical Imaging']) assert.equal(errorKindOf(await call(service, 'get_company', { company })), 'no_company', company);
});

t('KVX is the name of a group, and ＫＶＸＲＸネットワークス (kvxrx is one Latin word of its name, and its reading says K V X first) is one of its companies: it is searched with the others and flagged as a part of a name; the list of get_company gives the candidates to ask about (the rule of a mark, which a review asked for)', async () => {
  const service = await open({ db: (await cast()).path });
  const DATA = KVX_SYS, both = [nameOf(KVXRX), 'ＫＶＸ情報システム株式会社'];
  for (const [tool, args] of searchers('KVX')) {
    const body = json(await call(service, tool, { ...args, limit: 25 }));
    assert.deepEqual(sorted(companiesOf(body)), sorted(both), `${tool}: both, not one silent pick`);
    const match = body.company_match;
    assert.equal(match.exact, false, tool);
    assert.equal(match.searched, 2, tool);
    assert.ok(!('named_exactly' in match), `${tool}: no company is called KVX in this file`);
    assert.equal(match.part_of_name.count, 2, tool);
    assert.deepEqual(sorted(match.part_of_name.names), sorted(both), tool);
    assert.match(match.note, /^No company is named exactly "KVX"\. 2 companies have it as a part of a name \(part_of_name\)\. All of them were searched: this is not an exact match\./, tool);
  }
  const list = json(await call(service, 'get_company', { company: 'KVX' }));
  assert.equal(list.matches, 2);
  assert.deepEqual(sorted(list.candidates.map((c) => c.hojin_bango)), sorted([DATA, KVXRX]), 'the candidates to ask the user about');
  assert.deepEqual(list.candidates.map((c) => c.matched_by), ['part_of_name', 'part_of_name']);
  assert.match(list.hint, /None of them is named exactly "KVX"/);
  assert.deepEqual(companiesOf(json(await call(service, 'filter_jobs', { company: 'KVXRX', limit: 25 }))), [nameOf(KVXRX)]);
  assert.deepEqual(companiesOf(json(await call(service, 'filter_jobs', { company: KVXRX, limit: 25 }))), [nameOf(KVXRX)]);
  // a partial word of an acronym that no reading says is still no name: the refusal, with the names that look like it to ask about
  for (const company of ['kov', 'kvy', 'kvxr']) {
    const refused = await call(service, 'filter_jobs', { company });
    assert.equal(errorKindOf(refused), 'no_company', company);
  }
});


// A review of the rule of a mark (2026-10-24): "vgk" also searches ＶＧＫＳ株式会社 since the rule for KVX (the name starts the Latin word vgks, and its reading says V G K first). Kept, because nothing
// is silent: the company that is called ＶＧＫ is named as the exact one, ＶＧＫＳ is flagged as a part of a name and 虹橋無線 (whose website is called vgk) as the name of a website, search_jobs and
// filter_jobs tell the user which companies were searched, and get_company gives the four to ask about. The old answer had the same shape for the website names.
t('vgk: the company called ＶＧＫ, a company whose name starts the word VGKS, and a website name are all searched and each is flagged for what it is; get_company lists them to ask about', async () => {
  const VGK = '0999000003036', VGKS = '0999000003037', MUSEN = '0999000003038';
  const extra = [[VGK, '株式会社ＶＧＫ', 27], [VGKS, 'ＶＧＫＳ株式会社', 16], [MUSEN, '虹橋無線株式会社', 347]].map(([id, name, employees]) => [id, name, employees, null, null, null, null]);
  const path = (await cast('trio', {
    companies: [...COMPANIES, ...CAST, ...extra],
    jobs: [...JOBS, ...extra.map(([id], n) => posting(id, 200 + n, `WORDVGK${n}`))],
    aliases: [...ALIASES, [VGK, 'ブイジーケー', 'kana'], [VGKS, 'ブイジーケーエス', 'kana'], [MUSEN, 'ニジハシムセン', 'kana'], [MUSEN, 'vgk', 'site']],
  })).path;
  const service = await open({ db: path });
  const names = ['株式会社ＶＧＫ', 'ＶＧＫＳ株式会社', '虹橋無線株式会社'];
  for (const company of ['vgk', 'VGK', 'ＶＧＫ']) {
    for (const [tool, args] of searchers(company)) {
      const body = json(await call(service, tool, { ...args, limit: 25 }));
      assert.deepEqual(sorted(companiesOf(body)), sorted(names), `${company} ${tool}: all three, each with its flag`);
      const match = body.company_match;
      assert.equal(match.exact, false, `${company} ${tool}`);
      assert.deepEqual(match.named_exactly.companies, [{ name: '株式会社ＶＧＫ', matched_by: 'name' }], `${company} ${tool}`);
      assert.deepEqual(match.part_of_name, { count: 1, names: ['ＶＧＫＳ株式会社'] }, `${company} ${tool}: ＶＧＫＳ is flagged as a part of a name`);
      assert.deepEqual(match.by_website_name, { count: 1, names: ['虹橋無線株式会社'], shared_by: 1 }, `${company} ${tool}`);
      assert.match(match.note, /All of them were searched: this is not an exact match\. Tell the user which companies were searched; the 13-digit 法人番号 of a company searches that company only\./, `${company} ${tool}: the user is told`);
    }
    const list = json(await call(service, 'get_company', { company }));
    assert.deepEqual(sorted(list.candidates.map((c) => c.hojin_bango)), sorted([VGK, VGKS, MUSEN]), `${company}: the candidates to ask the user about`);
    assert.match(list.hint, /3 companies fit this text\. Ask the user which one they mean/, company);
    assert.ok(list.hint.includes('株式会社ＶＧＫ (法人番号 0999000003036) is named exactly'), `${company}: the list says which one is named so`);
  }
  assert.deepEqual(companiesOf(json(await call(service, 'filter_jobs', { company: VGK, limit: 25 }))), ['株式会社ＶＧＫ'], 'the 法人番号 searches one company only');
});
