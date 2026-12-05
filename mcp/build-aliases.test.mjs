// Run: node --test mcp/build-aliases.test.mjs
// build-aliases.mjs: the other names of the companies (their reading, their English name, the name of their website) worked out from what the database has, and written to the
// table company_aliases. Tested at what an operator sees: the rows that come out of a made-up database (testdb.mjs) whose companies have the cases the real data has (a company and its
// recruiting subdomain, a site on a careers row only, a brand top-level domain, an ATS, job-gear.net, a reading that is too short), the table that is written, the file that is left alone,
// and the command.
//
// A rule for this file: nothing here is given a path that is not inside the directory tempDir() made, so that no test can touch a file of the operator. The command
// writes a table into the file it is given, so it is only ever given a copy made here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { BRAND_TLDS, NO_OWNER_DOMAINS, SOCIAL_DOMAINS, STRUCTURAL_AT_LEAST, deriveAliases, insertAliases, createAliasesTable, writeAliases, main } = await import('./build-aliases.mjs');
const { buildServing } = await import('./build-serving.mjs');
const { createCompanyNames } = await import('./company-names.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

// The brands of the cases: the reserved top-level domains .test and .invalid, given to the rule as its list (BRANDS) in the place of BRAND_TLDS, which names real brands (the list is
// pinned by its digest below). Every host of the cast is under a reserved name (.example, .test, .invalid), but where a rule needs a suffix of its own: a region of Japan
// (<registrant>.tokyo.jp, pref.<prefecture>.jp) and the services of NO_OWNER_DOMAINS and SOCIAL_DOMAINS, under which only the label of the registrant, or the page, is made up. The
// hosts on the brands have the label "example" in front, a word of structure in this file, as ssl.example needs.
const BRANDS = Object.freeze(['test', 'invalid']);
const derive = (db, options = {}) => deriveAliases(db, { brands: BRANDS, ...options });

// hojin_bango, name, employees, company_url (gBizINFO), shokuba_url, careers.site_url, careers.site_final_url
const PERTI = '0999000003001', KAVENDO = '0999000003002', TSUMUWA = '0999000003003', NYORON = '0999000003004', PERIKA = '0999000003005', RUGUNA = '0999000003006', ATS = '0999000003007',
  SHORT = '0999000003008', ODD = '0999000003009', TWO = '0999000003010', BARE = '0999000003011', BROKEN = '0999000003012', UPPER = '0999000003013', NOGBIZ = '0999000003014',
  WANTED = '0999000003015', DISC = '0999000003016', INOTE = '0999000003017', JIMDO = '0999000003018', SHINKIN = '0999000003019', REGION = '0999000003020', PREF = '0999000003021', SOCIAL = '0999000003022',
  MIXED = '0999000003023', RENESORA = '0999000003024', BRAND = '0999000003025', QVRMADV = '0999000003026', NYORON_MEDICAL = '0999000003027', NYORONSENDAI = '0999000003028', PELVOSPORTS = '0999000003029',
  WAVEPRINT = '0999000003030', ZAVERI = '0999000003031', SSL1 = '0999000003032', SSL2 = '0999000003033', SSL3 = '0999000003034', SSLCO = '0999000003035', ZETA1 = '0999000003036', ZETA2 = '0999000003037',
  ZETACO = '0999000003038', WAKWAK = '0999000003039', XJ = '0999000003040', IIJAN1 = '0999000003041', IIJAN2 = '0999000003042', QUELM = '0999000003043', QUELM2 = '0999000003044', GOLVE = '0999000003045',
  VORN = '0999000003046', MACHINERY = '0999000003047', NELFIMED = '0999000003048', ZEVLASENDAI = '0999000003049', VALTHOME = '0999000003050', ZOFRE = '0999000003051', ROBOCO = '0999000003052';
const CAST = [
  [PERTI, '株式会社ＰＥＲＴＩ', 177, 'https://perti.example/about/', null, 'https://saiyo.perti.example/', 'https://saiyo.perti.example/'],
  [KAVENDO, 'カヴェンド株式会社', 232, null, null, 'https://corp.kavendo.example/company/', 'https://corp.kavendo.example/company/'],
  [TSUMUWA, '紬輪物産株式会社', 603, 'https://www.tsumuwa.example/ja/', null, null, null],
  [NYORON, 'ニヨロン株式会社', 1272, 'https://example.global.test/ja/', null, null, 'https://www.example.global.test/ja/'], // a brand top-level domain: global.test is a site of the brand test, not of "global"
  [PERIKA, 'ペリカ株式会社', 603, null, null, 'https://example.corporate.jp.invalid/', null],
  [RUGUNA, '株式会社ルグナ商会', 27, null, null, 'https://job-gear.net/rugunashokai/', 'https://job-gear.net/jobclosed/'], // a page of a service that hosts many companies
  [ATS, 'アツ株式会社', 27, 'https://atsco.wd5.myworkdayjobs.com/jobs', null, 'https://hrmos.co/pages/atsco', 'https://hrmos.co/pages/atsco/jobs'], // an ATS names no company
  [SHORT, 'ゼットキュー株式会社', 27, 'https://www.zq.example/ja_jp', null, null, null], // a site name of two letters, and a reading of two characters
  [ODD, '変な株式会社', 27, 'not a url', null, 'http://localhost/', 'http://192.168.0.1/careers'], // nothing that is the name of a website
  [TWO, 'トルミ株式会社', 27, 'https://www.torumi.example/', null, 'https://torumi-recruit.example/saiyo/', 'https://torumi-recruit.example/saiyo/'], // the home page and a recruiting site with a name of its own
  [BARE, '無記録株式会社', 27, null, null, null, null],
  [BROKEN, '壊れ株式会社', 27, 'https://broken.example/', null, null, null], // its section of gBizINFO is not JSON
  [UPPER, '大文字株式会社', 27, 'HTTPS://WWW.Oomoji.EXAMPLE/Path', null, null, null],
  [NOGBIZ, '読みなし株式会社', 27, 'https://www.nogbiz.example/', null, null, null], // gbiz_raw has no row of it
  // sites that are no company's own: a recruiting service that hosts a page of the company, a disclosure service, a hosting service of small sites, a federation's portal, a social network
  [WANTED, 'ベルナ社株式会社', 27, 'https://www.wantedly.com/companies/example-berna', null, null, null],
  [DISC, 'ロゼム株式会社', 27, null, null, 'https://rozem.disclosure.site/', 'https://rozem.disclosure.site/jp/'],
  [INOTE, 'ナルヴォ株式会社', 27, 'https://narvo.i-note.jp/', null, null, null],
  [JIMDO, 'フェロン株式会社', 27, 'https://feron.jimdofree.com/', null, null, null],
  [SHINKIN, '例信用金庫', 27, 'https://reishin.shinkin.co.jp/', null, 'https://reishin.shinkin.co.jp/info/', null],
  [SOCIAL, 'セナリオ株式会社', 27, 'https://www.facebook.com/senario.official', null, 'https://x.com/senario_official', null],
  // regional domains: the registrant is the label in front of <prefecture>.jp, not the prefecture; a prefecture's own sites (pref.<prefecture>.jp) are nobody's
  [REGION, 'クモリン株式会社', 27, 'https://www.kumolin.tokyo.jp/', null, null, null],
  [PREF, '例県事業公社', 27, 'https://www.pref.shimane.jp/', null, null, null],
  [RENESORA, 'ルネソラ株式会社', 27, null, null, 'http://renesora.example/recruit/', null], // and a site over http, with a path, from the careers row
  [MIXED, '混在株式会社', 27, 'https://www.wantedly.com/companies/example-konzai', null, 'https://real-name.example/', null], // a site that is nobody's does not hide the one that is
  [BRAND, 'ジェルヴァ合同会社', 27, 'https://about.jelva.example/', null, null, null], // a brand's own site: jelva is the name of its website
  // the sites of the file of 2026-10-21 that gave a generic word as the name of a website (a review found them). A brand's own top-level domain (home.invalid, jp.medical.test, sendai.test,
  // sports.invalid) is the brand's whatever stands in front of it; a host that gives each customer a subdomain (on the domain of an ISP) names no company; and a label that
  // stands in front of the domains of three sites or more (ssl.orvane-a.example ...) is the structure of a site, found in the file itself, while zelko, in front of two, is a name
  [QVRMADV, 'ＱＶＲＭアドバイザリー株式会社', 27, 'https://example.home.invalid/jp/ja/home.html', null, 'https://example.home.invalid/jp/ja/home.html', null],
  [NYORON_MEDICAL, 'ニヨロンメディカル株式会社', 27, 'https://example.jp.medical.test/', null, 'https://example.jp.medical.test/', 'https://example.jp.medical.test/'],
  [NYORONSENDAI, '仙台ニヨロン株式会社', 27, 'https://example.sendai.test/ja/', null, null, null],
  [PELVOSPORTS, 'ペルヴォリアスポーツ株式会社', 27, null, null, null, 'https://example.sports.invalid/'],
  [WAVEPRINT, '霞見美術印刷株式会社', 27, 'https://hazmira.wave.jp/', null, 'https://hazmira.wave.jp/', null],
  [ZAVERI, 'ザヴェリ株式会社', 27, 'https://www.zaveri.dom.ne.jp/', null, null, null],
  [SSL1, 'オルヴァネ一株式会社', 27, 'https://ssl.orvane-a.example/', null, null, null],
  [SSL2, 'オルヴァネ二株式会社', 27, 'https://ssl.orvane-b.example/', null, null, null],
  [SSL3, 'オルヴァネ三株式会社', 27, 'https://ssl.orvane-c.example/', null, null, null],
  [SSLCO, 'オルヴァネ社株式会社', 27, 'https://ssl.example/', null, null, null],
  [ZETA1, 'ゼルコ一株式会社', 27, 'https://zelko.miravel-a.example/', null, null, null],
  [ZETA2, 'ゼルコ二株式会社', 27, 'https://zelko.miravel-b.example/', null, null, null],
  [ZETACO, 'ゼルコ社株式会社', 27, 'https://zelko.example/', null, null, null],
  // more hosts that are not a company's: an ISP's pages for its customers, a service that keeps the documents of many companies, a federation's portal with a subdomain for each cooperative
  [WAKWAK, 'ルミネア総合警備保障株式会社', 27, 'http://www.wakwak.com/~lumineah-security/', null, 'http://www.wakwak.com/~lumineah-security/', null],
  [XJ, 'ガルネオ株式会社', 27, 'https://www.xj-storage.jp/xcontents/00000/0000000a/document.pdf', null, null, null],
  [IIJAN1, 'ヴェルネ高原農業協同組合', 27, null, null, 'https://www.verne-kogen.iijan.or.jp/', 'https://www.verne-kogen.iijan.or.jp/'],
  [IIJAN2, 'ほのゆら農業協同組合', 27, null, null, 'https://honoyura.iijan.or.jp/', null],
  // a review found: the front label of a brand's domain stays a (flagged) website name when it is a coined name of a company of the brand (quelm.test, golve.test, vorn.invalid), and goes
  // when other companies use the same word (medical, home, sports, sendai in the hosts of others, robotics in an English name)
  [QUELM, 'ニヨロンクエルム株式会社', 27, 'https://example.quelm.test/', null, 'https://example.quelm.test/', 'https://example.quelm.test/'],
  [QUELM2, 'ニヨロンクエルム販売株式会社', 27, 'https://example.quelm.test/sales/', null, null, null], // another company on the same domain: its label is not "used by others"
  [GOLVE, 'ニヨロンゴルヴェ株式会社', 27, 'https://example.golve.test/', null, null, null],
  [VORN, 'ＶＯＲＮ株式会社', 27, 'https://example.vorn.invalid/', null, null, null],
  [MACHINERY, 'ニヨロンロボティクス株式会社', 27, 'https://example.robotics.test/', null, null, null],
  [NELFIMED, 'ネルフィ医療システム株式会社', 27, 'https://medical.nelfi.example/', null, null, null],
  [ZEVLASENDAI, 'ＺＥＶＬＡ仙台株式会社', 27, 'https://sendai.zevla.example/', null, null, null],
  [VALTHOME, 'ヴァルト設備株式会社', 27, 'https://home.valtnode.example/', null, null, null],
  [ZOFRE, 'ゾフレ商会株式会社', 27, 'https://sports.zofre.example/', null, null, null],
  [ROBOCO, 'オルデム株式会社', 27, 'https://www.ordem-robots.example/', null, null, null], // its English name has the word robotics
];
const GBIZ = {
  [PERTI]: { kana: 'ペルティ' }, [KAVENDO]: { kana: 'カヴェンド' }, [TSUMUWA]: { kana: 'ツムワブッサン', name_en: 'TSUMUWA & CO., LTD.' }, [NYORON]: { kana: 'ニヨロン', name_en: 'NYORON INC.' }, [PERIKA]: { kana: 'ペリカ' },
  [RUGUNA]: { kana: 'ルグナショウカイ' }, [ATS]: { kana: 'アツ会社' }, [SHORT]: { kana: 'ゼク', name_en: 'ZQ' }, [ODD]: { kana: 'ヘンナカイシャ' }, [TWO]: { kana: 'トルミ' }, [UPPER]: { kana: 'オオモジ' },
  [ROBOCO]: { name_en: 'Ordem Robotics Co., Ltd.' },
  [BROKEN]: 'this is not JSON',
};
const everything = [...COMPANIES, ...CAST];
const sorted = (rows) => rows.map((r) => [r.hojin_bango, r.kind, r.alias]).sort((a, b) => (a.join('\n') < b.join('\n') ? -1 : 1));
const byCompany = (rows, id) => rows.filter((r) => r.hojin_bango === id).map((r) => `${r.kind}:${r.alias}`).sort();

let n = 0;
const made = async (extra = {}) => (await makeFixtureDb(join(tmp.dir, `main-${n++}`), { companies: everything, jobs: [], gbiz: GBIZ, withVectors: false, ...extra })).path;
const open = (path, options = {}) => new DatabaseSync(path, options);
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

t('a company has its reading, its English name and the name of its website: the first label of the registrable domain of its URLs, a subdomain or a second URL on the same domain being one name', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    assert.deepEqual(byCompany(rows, PERTI), ['kana:ペルティ', 'site:perti'], 'saiyo.perti.example and perti.example are one site');
    assert.deepEqual(byCompany(rows, KAVENDO), ['kana:カヴェンド', 'site:kavendo'], 'corp.kavendo.example, from the careers row: the company has no registered URL');
    assert.deepEqual(byCompany(rows, TSUMUWA), ['kana:ツムワブッサン', 'name_en:TSUMUWA & CO., LTD.', 'site:tsumuwa']);
    assert.deepEqual(byCompany(rows, TWO), ['kana:トルミ', 'site:torumi', 'site:torumi-recruit'], 'a recruiting site with a name of its own is another name');
    assert.deepEqual(byCompany(rows, UPPER), ['kana:オオモジ', 'site:oomoji'], 'case does not matter');
    assert.deepEqual(byCompany(rows, NOGBIZ), ['site:nogbiz'], 'a company gBizINFO has no row of has its website only');
    assert.deepEqual(byCompany(rows, BARE), [], 'and one that has nothing has nothing');
    assert.deepEqual(byCompany(rows, '0999000002002'), ['site:torumi'], 'a company of the default fixture: torumi.example is both its company_url and its shokuba_url, and only company_url and the careers URLs are read');
    assert.ok(rows.every((r) => !/[/:]/.test(r.alias)), 'a label is stored, never a URL');
    assert.deepEqual(rows, [...rows].sort((a, b) => (`${a.hojin_bango}\n${a.kind}\n${a.alias}` < `${b.hojin_bango}\n${b.kind}\n${b.alias}` ? -1 : 1)), 'in a fixed order, so that two runs give the same table');
  } finally { db.close(); }
});

t('no name of a website comes from an ATS, a recruiting service, job-gear.net, a local or numeric host or something that is no URL; a brand top-level domain gives the brand, not "global"', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    assert.deepEqual(byCompany(rows, RUGUNA), ['kana:ルグナショウカイ'], 'job-gear.net/rugunashokai is a page of a service');
    assert.deepEqual(byCompany(rows, ATS), ['kana:アツ会社'], 'myworkdayjobs.com and hrmos.co are platforms');
    assert.deepEqual(byCompany(rows, ODD), ['kana:ヘンナカイシャ'], 'not a url, localhost, an IP address');
    assert.deepEqual(byCompany(rows, NYORON), ['kana:ニヨロン', 'name_en:NYORON INC.', 'site:test'], 'global.test: the top-level domain is the brand');
    assert.deepEqual(byCompany(rows, PERIKA), ['kana:ペリカ', 'site:invalid'], 'corporate.jp.invalid');
    const sites = new Set(rows.filter((r) => r.kind === 'site').map((r) => r.alias));
    for (const junk of ['global', 'jp', 'www', 'job-gear', 'hrmos', 'atsco', 'myworkdayjobs', 'localhost', '192', 'co', 'com']) assert.ok(!sites.has(junk), `${junk} is the name of nobody's website`);
  } finally { db.close(); }
});

t('no name of a website comes from a service that gives many companies a page or a site, from a portal that many share, or from a social network; a regional domain gives the label in front of it', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    for (const id of [WANTED, DISC, INOTE, JIMDO, SHINKIN, SOCIAL, PREF]) assert.deepEqual(byCompany(rows, id).filter((a) => a.startsWith('site:')), [], id);
    assert.deepEqual(byCompany(rows, REGION).filter((a) => a.startsWith('site:')), ['site:kumolin'], 'the regional domain is the site of kumolin, not of tokyo');
    assert.deepEqual(byCompany(rows, RENESORA).filter((a) => a.startsWith('site:')), ['site:renesora']);
    assert.deepEqual(byCompany(rows, MIXED).filter((a) => a.startsWith('site:')), ['site:real-name']);
    assert.deepEqual(byCompany(rows, BRAND).filter((a) => a.startsWith('site:')), ['site:jelva'], 'the site of the company that is called Jelva');
    const sites = new Set(rows.filter((r) => r.kind === 'site').map((r) => r.alias));
    for (const junk of ['wantedly', 'disclosure', 'i-note', 'jimdofree', 'shinkin', 'facebook', 'x', 'example', 'tokyo', 'shimane', 'pref', 'rozem', 'narvo', 'feron', 'reishin']) assert.ok(!sites.has(junk), `${junk} is the name of nobody's website`);
    assert.deepEqual([...NO_OWNER_DOMAINS].sort(), ['disclosure.site', 'dom.ne.jp', 'i-note.jp', 'iijan.or.jp', 'jimdofree.com', 'shinkin.co.jp', 'wakwak.com', 'wantedly.com', 'wave.jp', 'xj-storage.jp']);
    assert.ok(['facebook.com', 'x.com', 'instagram.com', 'line.me', 'note.com'].every((domain) => SOCIAL_DOMAINS.includes(domain)));
    assert.ok(!SOCIAL_DOMAINS.some((domain) => /google|amazon|apple|adobe/.test(domain)), 'a brand\'s own site is the site of the company of that name');
  } finally { db.close(); }
});

t('a domain on a brand\'s own top-level domain is the brand\'s, and the label in front of it stays a name of the website when it is a coined name of a company of the brand (quelm, golve, vorn) and goes when other companies use the same word (medical, home, sports, sendai, robotics)', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    // used by other companies: in the host of another site (medical.nelfi.example, home.valtnode.example ...) or as a word of an English name (Ordem Robotics); the brand and the label together
    // are a name of the website all the same (test medical: the brand and the label as a user writes the company, and no other company has the pair), the label alone is not
    assert.deepEqual(byCompany(rows, NYORON_MEDICAL), ['site:test', 'site:test medical']);
    assert.deepEqual(byCompany(rows, NYORONSENDAI), ['site:test', 'site:test sendai']);
    assert.deepEqual(byCompany(rows, QVRMADV), ['site:invalid', 'site:invalid home']);
    assert.deepEqual(byCompany(rows, PELVOSPORTS), ['site:invalid', 'site:invalid sports']);
    assert.deepEqual(byCompany(rows, MACHINERY), ['site:test', 'site:test robotics']);
    // coined: the brand, the name of the company's own site, and the two together
    assert.deepEqual(byCompany(rows, QUELM), ['site:quelm', 'site:test', 'site:test quelm']);
    assert.deepEqual(byCompany(rows, QUELM2), ['site:quelm', 'site:test', 'site:test quelm'], 'a second company on the same domain does not make the label a word that others use');
    assert.deepEqual(byCompany(rows, GOLVE), ['site:golve', 'site:test', 'site:test golve']);
    assert.deepEqual(byCompany(rows, VORN), ['site:invalid', 'site:invalid vorn', 'site:vorn']);
    assert.deepEqual(byCompany(rows, NYORON).filter((a) => a.startsWith('site:')), ['site:test'], 'global.test: global is a word of structure, as before');
    const sites = new Set(rows.filter((r) => r.kind === 'site').map((r) => r.alias));
    for (const generic of ['medical', 'sendai', 'home', 'sports', 'robotics']) assert.ok(!sites.has(generic), `${generic}: the front label of a brand's domain used by others`);
    for (const pair of ['test medical', 'test quelm', 'invalid vorn']) assert.ok(sites.has(pair), `${pair}: the brand and the label in front of its domain, together`);
    for (const none of ['test global', 'test jp', 'invalid jp', 'jp test']) assert.ok(!sites.has(none), `${none}: a word of the structure of a site makes no pair`);
    // BRAND_TLDS names real brands (the top-level domains of the root zone that the sites of the file of 2026-10-21 were on: 16 of its 68), so the cases here have brands
    // of their own (BRANDS, two reserved top-level domains); the real list is pinned by its digest, so that a change to it is made here too, on purpose
    assert.ok(Object.isFrozen(BRAND_TLDS) && BRAND_TLDS.length === 16 && BRAND_TLDS.every((tld) => /^[a-z]+$/.test(tld)), 'sixteen labels of letters, in a frozen list');
    assert.equal(createHash('sha256').update([...BRAND_TLDS].sort().join('\n')).digest('hex'), '1e857ae175f9643df9aac60c9239bee311c4121bb5e7682ae64ba78573bd429e', 'the list of brand top-level domains changed: pin it again here');
    assert.ok(!BRANDS.some((brand) => BRAND_TLDS.includes(brand)), 'no brand of the cases is a real one');
    // and the brands are what makes a brand: without them (BRAND_TLDS) .test is a top-level domain like any other, and the label in front of it is the registrant
    const plain = deriveAliases(db);
    assert.deepEqual(byCompany(plain, NYORON_MEDICAL), ['site:medical']);
    assert.deepEqual(byCompany(plain, QUELM), ['site:quelm']);
  } finally { db.close(); }
  // without the companies that use the words, they are coined names too: the front label of a brand's domain goes only when other companies use it
  const alone = open(await made({ companies: everything.filter(([id]) => ![NELFIMED, ZEVLASENDAI, VALTHOME, ZOFRE, ROBOCO].includes(id)) }), { readOnly: true });
  try {
    const rows = derive(alone);
    assert.deepEqual(byCompany(rows, NYORON_MEDICAL), ['site:medical', 'site:test', 'site:test medical']);
    assert.deepEqual(byCompany(rows, QVRMADV), ['site:home', 'site:invalid', 'site:invalid home']);
    assert.deepEqual(byCompany(rows, MACHINERY), ['site:robotics', 'site:test', 'site:test robotics']);
  } finally { alone.close(); }
});

t('the rows it makes are what the lookup needs: Test Medical finds the company of jp.medical.test by the name of its website, Test Quelm that of quelm.test, and nothing else does', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    const names = createCompanyNames(everything.map(([id, name]) => ({ hojin_bango: id, name })), rows);
    for (const text of ['Test Medical', 'test medical', 'TEST-MEDICAL']) assert.deepEqual(names.find(text).by, { [NYORON_MEDICAL]: 'site' }, text);
    assert.deepEqual(names.find('Test Quelm').by, { [QUELM]: 'site', [QUELM2]: 'site' }, 'the two companies on quelm.test share it');
    assert.deepEqual(names.find('Invalid VORN').by, { [VORN]: 'site' });
    for (const text of ['Test Global', 'Test Medicine', 'Medical Test']) assert.deepEqual(names.find(text).ids, [], text);
  } finally { db.close(); }
});

t('a host that gives each customer a subdomain or a page names no company: a page on the host of an ISP is no site of wave, dom or wakwak, a document on a service of documents no site of xj-storage, a cooperative on the portal of a federation no site of iijan (which two cooperatives would share)', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    for (const id of [WAVEPRINT, ZAVERI, WAKWAK, XJ, IIJAN1, IIJAN2]) assert.deepEqual(byCompany(rows, id), [], id);
    const sites = new Set(rows.filter((r) => r.kind === 'site').map((r) => r.alias));
    for (const generic of ['wave', 'dom', 'example', 'wakwak', 'xj-storage', 'iijan', 'hazmira', 'zaveri', 'verne-kogen', 'honoyura']) assert.ok(!sites.has(generic), `${generic} is the name of nobody's website`);
    for (const domain of ['wave.jp', 'dom.ne.jp', 'wakwak.com', 'xj-storage.jp', 'iijan.or.jp']) assert.ok(NO_OWNER_DOMAINS.includes(domain), domain);
  } finally { db.close(); }
});

t('a label that stands in front of the registrable domain of three sites or more is the structure of a site, found in the file itself: ssl is no name, zelko (in front of two) is', async () => {
  assert.equal(STRUCTURAL_AT_LEAST, 3);
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    for (const id of [SSL1, SSL2, SSL3]) assert.deepEqual(byCompany(rows, id).filter((a) => a.startsWith('site:')), [`site:${{ [SSL1]: 'orvane-a', [SSL2]: 'orvane-b', [SSL3]: 'orvane-c' }[id]}`], 'their own domains are names');
    assert.deepEqual(byCompany(rows, SSLCO), [], 'ssl.example: ssl is the structure of three sites in this file, and so is example (in front of the domains of the brands)');
    assert.deepEqual(byCompany(rows, ZETACO), ['site:zelko'], 'zelko stands in front of two domains only');
    assert.deepEqual(byCompany(rows, ZETA1), ['site:miravel-a']);
  } finally { db.close(); }
  // without those three sites, ssl.example is a name
  const few = open(await made({ companies: everything.filter(([id]) => ![SSL1, SSL2, SSL3].includes(id)) }), { readOnly: true });
  try { assert.deepEqual(byCompany(derive(few), SSLCO), ['site:ssl'], 'the same file without the three sites that have it in front: ssl.example is a name'); } finally { few.close(); }
});

t('an alias that cannot be looked up is not written: a reading or a name of fewer than three characters once folded, and an English name that is only a legal form', async () => {
  const db = open(await made(), { readOnly: true });
  try {
    const rows = derive(db);
    assert.deepEqual(byCompany(rows, SHORT), [], 'ゼク, ZQ and zq.example are two characters long');
    assert.ok(!rows.some((r) => r.kind === 'site' && r.alias.length < 3));
  } finally { db.close(); }
  const odd = await made({ gbiz: { [PERTI]: { kana: 'ペルティ', name_en: 'Co., Ltd.' }, [KAVENDO]: { kana: '  カヴェンド  ', name_en: '' } } });
  const db2 = open(odd, { readOnly: true });
  try {
    assert.deepEqual(byCompany(derive(db2), PERTI), ['kana:ペルティ', 'site:perti'], 'Co., Ltd. is nothing');
    assert.deepEqual(byCompany(derive(db2), KAVENDO), ['kana:カヴェンド', 'site:kavendo'], 'blanks around a reading are not part of it');
  } finally { db2.close(); }
});

t('a section of gBizINFO that is not JSON, and a file with no gbiz_raw at all, cost the readings and nothing else', async () => {
  const db = open(await made(), { readOnly: true });
  try { assert.deepEqual(byCompany(derive(db), BROKEN), ['site:broken'], 'the broken section is not read; the site is'); } finally { db.close(); }
  const bare = open(await made({ gbiz: undefined }), { readOnly: true });
  try {
    const rows = derive(bare);
    assert.deepEqual(byCompany(rows, PERTI), ['site:perti']);
    assert.ok(rows.every((r) => r.kind === 'site'), 'no readings and no English names without gbiz_raw');
  } finally { bare.close(); }
});

t('the rows are the same whether the file is the one that is open or one that is attached read-only to another, which is how build-serving.mjs reads the main file', async () => {
  const path = await made();
  const direct = open(path, { readOnly: true });
  const attached = open(join(tmp.dir, `attach-${n++}.sqlite`));
  attached.exec(`ATTACH DATABASE 'file:${path}?mode=ro' AS src`);
  try {
    assert.deepEqual(derive(attached, { schema: 'src' }), derive(direct));
    assert.throws(() => derive(attached, { schema: 'src; DROP TABLE x' }), /schema/);
  } finally { direct.close(); attached.close(); }
});

t('writeAliases makes the table company_aliases (a primary key on the three columns, only the three kinds) from the rows, replaces it when it runs again, and writes nothing else', async () => {
  const path = await made();
  const db = open(path);
  try {
    const before = JSON.stringify(db.prepare('SELECT * FROM companies ORDER BY hojin_bango').all()) + JSON.stringify(db.prepare('SELECT * FROM gbiz_raw ORDER BY hojin_bango, section').all()) + JSON.stringify(db.prepare('SELECT hojin_bango, site_url FROM careers ORDER BY hojin_bango').all());
    const tablesBefore = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
    const summary = writeAliases(db);
    const rows = db.prepare('SELECT hojin_bango, alias, kind FROM company_aliases ORDER BY hojin_bango, kind, alias').all();
    assert.deepEqual(sorted(rows), sorted(deriveAliases(db)));
    assert.deepEqual(Object.keys(rows[0]), ['hojin_bango', 'alias', 'kind']);
    assert.equal(summary.rows, rows.length);
    assert.deepEqual([summary.kana, summary.name_en, summary.site], ['kana', 'name_en', 'site'].map((kind) => rows.filter((r) => r.kind === kind).length));
    assert.equal(summary.companies, new Set(rows.map((r) => r.hojin_bango)).size);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name), [...tablesBefore, 'company_aliases'].sort(), 'one table more');
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM companies ORDER BY hojin_bango').all()) + JSON.stringify(db.prepare('SELECT * FROM gbiz_raw ORDER BY hojin_bango, section').all()) + JSON.stringify(db.prepare('SELECT hojin_bango, site_url FROM careers ORDER BY hojin_bango').all()), before, 'what it read is as it was');
    assert.throws(() => db.prepare("INSERT INTO company_aliases (hojin_bango, alias, kind) VALUES ('x', 'y', 'nickname')").run(), /CHECK|constraint/i, 'a kind it does not make is refused');
    assert.throws(() => db.prepare('INSERT INTO company_aliases (hojin_bango, alias, kind) SELECT hojin_bango, alias, kind FROM company_aliases LIMIT 1').run(), /UNIQUE|constraint/i, 'a company has an alias once');
    // again: a stale row is gone and a new fact is there
    db.exec("INSERT INTO company_aliases (hojin_bango, alias, kind) VALUES ('0999000002002', 'stalealias', 'kana')");
    db.exec("UPDATE companies SET company_url = 'https://www.newname.example/' WHERE hojin_bango = '0999000002002'");
    writeAliases(db);
    assert.deepEqual(db.prepare("SELECT kind, alias FROM company_aliases WHERE hojin_bango = '0999000002002' ORDER BY kind, alias").all().map((r) => `${r.kind}:${r.alias}`), ['site:newname'], 'the row that was put in is gone, and so is the name of the site it had');
  } finally { db.close(); }
});

// The modules a file loads, itself included, by the relative imports of each (static, re-exported or dynamic), as paths from this folder written the way an import writes them
// (./site-domain.mjs, ../jobs/recruiting-hosts.mjs), so that the test holds as well where this folder and its neighbours are published at the top of a repository of their own.
function closure(entry) {
  const here = dirname(fileURLToPath(import.meta.url));
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('.') && existsSync(resolve(dirname(file), spec))) visit(resolve(dirname(file), spec));
    }
  };
  visit(fileURLToPath(new URL(entry, import.meta.url)));
  return [...seen].map((file) => relative(here, file)).map((path) => (path.startsWith('..') ? path : `./${path}`)).sort();
}

test('build-aliases.mjs loads none of the crawlers\' code: besides modules of this folder, only the hosts of the recruiting systems (jobs/recruiting-hosts.mjs), which are published with it', () => {
  const loaded = closure('./build-aliases.mjs');
  assert.ok(loaded.includes('./site-domain.mjs'), 'the domain of a website comes from domainOf of site-domain.mjs');
  assert.deepEqual(loaded.filter((file) => !file.startsWith('./')), ['../jobs/recruiting-hosts.mjs']);
});

t('createAliasesTable and insertAliases are what build-serving.mjs uses to write the same table into a file of its own', async () => {
  const db = open(join(tmp.dir, `own-${n++}.sqlite`));
  try {
    createAliasesTable(db);
    insertAliases(db, [{ hojin_bango: 'A', alias: 'ペルティ', kind: 'kana' }, { hojin_bango: 'A', alias: 'perti', kind: 'site' }]);
    assert.deepEqual(db.prepare('SELECT hojin_bango, alias, kind FROM company_aliases ORDER BY kind').all().map((r) => ({ ...r })), [{ hojin_bango: 'A', alias: 'ペルティ', kind: 'kana' }, { hojin_bango: 'A', alias: 'perti', kind: 'site' }]);
  } finally { db.close(); }
});

t('the command writes the table into the file it is given and says what it made; it will not make a file, nor write into a serving file or into a file that is not a database of ours', async () => {
  const lines = [], errs = [];
  const io = { log: (line) => lines.push(line), err: (line) => errs.push(line) };
  const original = await made({ jobs: FIXTURE_JOBS });
  const originalHash = sha(original);
  const path = join(tmp.dir, `copy-${n++}.sqlite`);
  copyFileSync(original, path);
  assert.equal(await main(['--db', path], io), 0, errs.join('\n'));
  assert.equal(sha(original), originalHash, 'the file the copy was made from is as it was');
  assert.match(lines.join('\n'), new RegExp(`^company_aliases: \\d+ rows, \\d+ readings, \\d+ English names and \\d+ website names of \\d+ of the ${everything.length} companies$`, 'm'));
  const db = open(path, { readOnly: true });
  try { assert.ok(db.prepare('SELECT count(*) AS n FROM company_aliases').get().n > 10); } finally { db.close(); }
  // help, and the mistakes: exit code 2
  lines.length = 0; errs.length = 0;
  assert.equal(await main(['--help'], io), 0);
  assert.match(lines.join('\n'), /--db <file>/);
  assert.equal(await main([], io), 2);
  assert.match(errs.join('\n'), /--db <file> is required/);
  assert.equal(await main(['--db', path, '--bogus'], io), 2);
  // a file that is not there is not made
  const missing = join(tmp.dir, 'missing', 'x.sqlite');
  errs.length = 0;
  assert.equal(await main(['--db', missing], io), 2);
  assert.match(errs.join('\n'), /does not exist/);
  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(join(tmp.dir, 'missing')), false);
  // a database without the companies of ours
  const bare = join(tmp.dir, `bare-${n++}.sqlite`);
  const rw = new DatabaseSync(bare);
  rw.exec('CREATE TABLE t (x)');
  rw.close();
  const bareBefore = sha(bare);
  errs.length = 0;
  assert.equal(await main(['--db', bare], io), 2);
  assert.match(errs.join('\n'), /has no table companies/);
  assert.equal(sha(bare), bareBefore, 'and it is as it was');
  // a serving file: its aliases are written when it is made
  const slim = join(tmp.dir, `slim-${n++}`, 'serving.sqlite');
  await buildServing({ source: path, out: slim, log: () => {} });
  const slimBefore = sha(slim);
  errs.length = 0;
  assert.equal(await main(['--db', slim], io), 2);
  assert.match(errs.join('\n'), /is a serving file/);
  assert.match(errs.join('\n'), /build-serving\.mjs/);
  assert.equal(sha(slim), slimBefore, 'and it is as it was');
  assert.deepEqual(readdirSync(join(tmp.dir)).filter((name) => /\.lock$|-journal$/.test(name)), [], 'nothing is left beside the files');
});
