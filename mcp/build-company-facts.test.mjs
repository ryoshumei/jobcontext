// Run: node --test mcp/build-company-facts.test.mjs
// build-company-facts.mjs: what gBizINFO, しょくばらぼ and the table of the representatives say about each company, worked out into the rows of company_facts. Tested at what an operator
// sees: the rows that come out of a made-up database (testdb-company.mjs) whose companies have the cases the real data has (the cells of しょくばらぼ as they are written, the sections of
// gBizINFO as the API answers them, a corporation that is closed, a figure that both sources have), the tables that are written, the files that are left alone, and the command.
// The inputs and the expected rows are spelled out by hand: the keys of しょくばらぼ are the real ones (one row of the data of 2026-10-07), the names, the figures and the notes are made up,
// and the persons are named from one list of plainly fictional names (見本, 架空, 試験, 模擬 ...: sample, fictional, test, mock).
//
// A rule for this file, as for build-aliases.test.mjs: nothing here is given a path that is not inside the directory tempDir() made. The command writes tables into the file it is given,
// so it is only ever given a file made here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';
import { addGbizSections, addLeaders, addRemovedLeaders, addShokuba, gbizBasic, gbizCertification, gbizWorkplace } from './testdb-company.mjs';

const { countCompanyFacts, deriveCompanyFacts, main, writeCompanyFacts } = await import('./build-company-facts.mjs');
const { FACTS_VERSION, FACT_ITEMS, FACT_KINDS, FACT_SOURCES, companyFactsInfo, openCompanyFacts } = await import('./company-facts.mjs');
const { buildServing } = await import('./build-serving.mjs');
const tmp = tempDir('jc-company-facts');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const A = '0999000003751', B = '0999000003752', C = '0999000003753', D = '0999000003754', E = '0999000003755', F = '0999000003756', G = '0999000003757';

// A database in memory with the companies given and what the sources say of them.
function database({ companies = [A, B, C, D, E, F, G], gbiz, shokuba, shokubaSource, leaders, leadersOptions, removed, removedOptions } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT, employee_number INTEGER, company_url TEXT, shokuba_url TEXT, location TEXT, gbiz_as_of TEXT)');
  for (const id of companies) db.prepare('INSERT INTO companies (hojin_bango, name) VALUES (?, ?)').run(id, `会社${id.slice(-1)}`);
  if (gbiz) addGbizSections(db, gbiz);
  if (shokuba) addShokuba(db, shokuba, shokubaSource ? { source: shokubaSource } : {});
  if (leaders) addLeaders(db, leaders, leadersOptions);
  if (removed) addRemovedLeaders(db, removed, removedOptions);
  return db;
}
const blocks = (rows, id) => rows.filter((row) => row.hojin_bango === id);
const block = (rows, id, source) => blocks(rows, id).find((row) => row.source === source);
const itemsOf = (rows, id, source) => block(rows, id, source)?.items;
const fingerprint = (text) => createHash('sha256').update(text, 'utf8').digest('hex'); // the SHA-256 of a text, worked out here and not by the code under test

// ---- gbiz_basic ------------------------------------------------------------------------------------------------------------------------------------------
t('gbiz_basic: the employees, the capital, the dates, the industry, the legal form, the address and the summary of the company, dated by the day the section was read and by the update of the record', () => {
  const db = database({ gbiz: { [A]: { basic: gbizBasic(A, {
    name: 'ザムロス建設株式会社', kana: 'ザムロスケンセツ', name_en: 'ZAMROS CONSTRUCTION CO., LTD.', postal_code: '1239999', location: '東京都足立区西新井９丁目９番９号', kind: '301', capital_stock: 1357924680, employee_number: 380, company_size_male: 296, company_size_female: 84,
    business_summary: '橋と道路の工事', founding_year: 1987, industry: ['D'], date_of_establishment: '1987-10-03', update_date: '2024-09-17T00:00:00+09:00',
  }), as_of: '2026-10-09' } } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(blocks(rows, A).map((row) => row.source), ['gbiz_basic']);
    assert.deepEqual(block(rows, A, 'gbiz_basic'), {
      hojin_bango: A, source: 'gbiz_basic', as_of: '2026-10-09', updated: '2024-09-17',
      items: {
        employees: { total: 380 }, employees_by_sex: { men: 296, women: 84 }, capital: { yen: 1357924680 }, established: { date: '1987-10-03' }, founded: { year: 1987 },
        industry: { codes: ['D'], names: ['建設業'] }, legal_form: { code: '301', name: '株式会社' }, name_kana: { text: 'ザムロスケンセツ' }, name_en: { text: 'ZAMROS CONSTRUCTION CO., LTD.' },
        address: { text: '東京都足立区西新井９丁目９番９号', postal_code: '1239999' }, business_summary: { text: '橋と道路の工事' },
      },
    });
  } finally { db.close(); }
});

t('gbiz_basic: the reading and the English name are facts of the block that carries the credit; a blank one, or none, is left out', () => {
  const db = database({ gbiz: {
    [A]: { basic: gbizBasic(A, { kana: ' ペルティ ', name_en: 'perti, Inc.', employee_number: 260 }) },
    [B]: { basic: gbizBasic(B, { kana: '   ', name_en: '', employee_number: 41 }) },
    [C]: { basic: gbizBasic(C, { kana: 'ナマエダケ' }) },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic'), { employees: { total: 260 }, name_kana: { text: 'ペルティ' }, name_en: { text: 'perti, Inc.' } }, 'trimmed, as they are matched');
    assert.deepEqual(itemsOf(rows, B, 'gbiz_basic'), { employees: { total: 41 } });
    assert.deepEqual(itemsOf(rows, C, 'gbiz_basic'), { name_kana: { text: 'ナマエダケ' } }, 'a reading is a fact; a block with only that is still a block');
  } finally { db.close(); }
});

t('gbiz_basic: what the source does not give is left out, not written as null; a company with nothing in the section has no row', () => {
  const db = database({ gbiz: {
    [A]: { basic: gbizBasic(A, { employee_number: 87, location: '見本県架空市', update_date: '2024-09-12T00:00:00+09:00' }) }, // no split by sex, no capital, no industry
    [B]: { basic: gbizBasic(B, { company_size_female: 13 }), as_of: '2026-10-11' }, // only a part of the split
    [C]: { basic: gbizBasic(C, { name: '名前だけ' }) }, // nothing that is a fact
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic'), { employees: { total: 87 }, address: { text: '見本県架空市' } });
    assert.equal(block(rows, A, 'gbiz_basic').updated, '2024-09-12');
    assert.deepEqual(itemsOf(rows, B, 'gbiz_basic'), { employees_by_sex: { women: 13 } });
    assert.equal(block(rows, B, 'gbiz_basic').as_of, '2026-10-11');
    assert.equal(block(rows, B, 'gbiz_basic').updated, null, 'no date of update in the record');
    assert.deepEqual(blocks(rows, C), []);
    assert.deepEqual(blocks(rows, D), [], 'a company that is in no table');
  } finally { db.close(); }
});

t('gbiz_basic: the industry codes are the divisions of the Japan Standard Industrial Classification and a code that is none is kept as the code; the legal form is named from the code of the registry', () => {
  const divisions = {
    A: '農業，林業', B: '漁業', C: '鉱業，採石業，砂利採取業', D: '建設業', E: '製造業', F: '電気・ガス・熱供給・水道業', G: '情報通信業', H: '運輸業，郵便業', I: '卸売業，小売業', J: '金融業，保険業',
    K: '不動産業，物品賃貸業', L: '学術研究，専門・技術サービス業', M: '宿泊業，飲食サービス業', N: '生活関連サービス業，娯楽業', O: '教育，学習支援業', P: '医療，福祉', Q: '複合サービス事業',
    R: 'サービス業（他に分類されないもの）', S: '公務（他に分類されるものを除く）', T: '分類不能の産業',
  };
  const forms = { 101: '国の機関', 201: '地方公共団体', 301: '株式会社', 302: '有限会社', 303: '合名会社', 304: '合資会社', 305: '合同会社', 399: 'その他の設立登記法人', 401: '外国会社等', 499: 'その他' };
  const formId = (code) => `099900000${3920 + Object.keys(forms).indexOf(code)}`; // the company of each legal form, in the order of the codes
  const codes = Object.keys(divisions);
  const db = database({
    companies: [A, B, C, ...Object.keys(forms).map((code) => formId(code))],
    gbiz: {
      [A]: { basic: gbizBasic(A, { industry: codes }) }, [B]: { basic: gbizBasic(B, { industry: ['G', 'I'] }) }, [C]: { basic: gbizBasic(C, { industry: ['Z', 'E'] }) },
      ...Object.fromEntries(Object.keys(forms).map((code) => [formId(code), { basic: gbizBasic(formId(code), { kind: code }) }])),
    },
  });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic').industry, { codes, names: Object.values(divisions) });
    assert.deepEqual(itemsOf(rows, B, 'gbiz_basic').industry, { codes: ['G', 'I'], names: ['情報通信業', '卸売業，小売業'] });
    assert.deepEqual(itemsOf(rows, C, 'gbiz_basic').industry, { codes: ['Z', 'E'], names: ['製造業'] }, 'a code that is none has no name');
    for (const [code, name] of Object.entries(forms)) assert.deepEqual(itemsOf(rows, formId(code), 'gbiz_basic').legal_form, { code, name }, code);
    assert.deepEqual(itemsOf(deriveCompanyFacts(database({ companies: [A], gbiz: { [A]: { basic: gbizBasic(A, { kind: '999' }) } } })), A, 'gbiz_basic').legal_form, { code: '999' });
  } finally { db.close(); }
});

t('gbiz_basic: the summary is what the company says of itself, cut to its first 400 characters (and marked as cut); a corporation that is closed says so, with the date and the cause', () => {
  const long = '事'.repeat(400);
  const db = database({ gbiz: {
    [A]: { basic: gbizBasic(A, { business_summary: `${long}あ` }) }, // 401 characters
    [B]: { basic: gbizBasic(B, { business_summary: long }) }, // 400: whole
    [C]: { basic: gbizBasic(C, { business_summary: '　\n ' }) }, // blank
    [D]: { basic: gbizBasic(D, { business_summary: '𠮷見屋の😀事業\r\n弁当の販売' }) }, // characters outside the BMP count as one
    [E]: { basic: gbizBasic(E, { name: '旧会社（閉鎖）', status: '閉鎖', close_date: '2024-11-08', close_cause: '合併による解散等', employee_number: 73 }) },
    [F]: { basic: gbizBasic(F, { status: '-', close_date: '2023-07-19', employee_number: 6 }) }, // a date of closing, whatever the status says
    [G]: { basic: gbizBasic(G, { status: '閉鎖', close_cause: '清算の結了等' }) }, // no date
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic').business_summary, { text: long, truncated: true });
    assert.deepEqual(itemsOf(rows, B, 'gbiz_basic').business_summary, { text: long });
    assert.equal(itemsOf(rows, C, 'gbiz_basic'), undefined);
    assert.deepEqual(itemsOf(rows, D, 'gbiz_basic').business_summary, { text: '𠮷見屋の😀事業\n弁当の販売' });
    assert.deepEqual(itemsOf(rows, E, 'gbiz_basic'), { employees: { total: 73 }, closed: { date: '2024-11-08', cause: '合併による解散等' } });
    assert.deepEqual(itemsOf(rows, F, 'gbiz_basic'), { employees: { total: 6 }, closed: { date: '2023-07-19' } });
    assert.deepEqual(itemsOf(rows, G, 'gbiz_basic'), { closed: { cause: '清算の結了等' } });
  } finally { db.close(); }
});

t('gbiz_basic: a summary that names the representative keeps the name: representatives are public business leaders and what a company says of itself is shown as it is; only a removal on request (by the pipeline of the operator) takes a name out', () => {
  const texts = [
    '自動車部品の製造販売。\n代表取締役　見本　太郎\n本社は東京都。', '■代表者　　代表取締役社長　架空　花子', '1　代表取締役　　試験　一郎\n医療用機器の製造', '学校法人の運営\n理事長　模擬　次郎',
    '当社は食品を製造する。代表取締役 例示 三郎 が創業した。海外にも展開している。', 'IT関連\n代表取締役\n仮置　四郎\n東京都', '食品\n創業者　無名　六郎',
  ];
  const companies = [A, B, C, D, E, F, G];
  const db = database({ gbiz: Object.fromEntries(texts.map((text, i) => [companies[i], { basic: gbizBasic(companies[i], { business_summary: text }) }])) });
  try {
    const rows = deriveCompanyFacts(db);
    texts.forEach((text, i) => assert.equal(itemsOf(rows, companies[i], 'gbiz_basic').business_summary.text, text, text));
  } finally { db.close(); }
});

t('gbiz_basic: with leaders: false (build-serving.mjs --drop-leaders) a summary that names a person (a title, then a name set apart as the registry sets it) is left out whole, because a file without the names has to show them nowhere; text that only uses the words is kept; the rest of the company is as it was', () => {
  const summary = (text) => ({ basic: gbizBasic(A, { business_summary: text, employee_number: 37 }) });
  const dropped = (text) => itemsOf(deriveCompanyFacts(database({ companies: [A], gbiz: { [A]: summary(text) } }), { leaders: false }), A, 'gbiz_basic');
  // the shapes the real summaries have (4 of 7,532 on 2026-10-15), with plainly fictional names
  for (const names of [
    '自動車部品の製造販売。\n代表取締役　見本　太郎\n本社は東京都。', '■代表者　　代表取締役社長　架空　花子', '1　代表取締役　　試験　一郎\n医療用機器の製造', '学校法人の運営\n理事長　模擬　次郎',
    '当社は食品を製造する。代表取締役 例示 三郎 が創業した。海外にも展開している。', 'IT関連サービス\n代表取締役　模擬茂', '輸入販売\n代表取締役　ジョン・ドウ', '設計\n理事長　架　空　次　郎',
    '事業内容は物流。\n名誉会長 名無 四郎\n拠点は全国。', '事業内容は物流。\n従業員代表 名無 四郎\n拠点は全国。', '食品\n創業者　見本　太郎',
    'IT関連\n代表取締役\n見本　太郎\n東京都', 'IT関連\n代表者\n\n代表取締役社長\n\n架空　花子\n東京都', 'IT関連\r\n代表取締役　見本　太郎\r\n',
  ]) assert.deepEqual(dropped(names), { employees: { total: 37 } }, `the summary is left out whole: ${JSON.stringify(names)}`);
  // text that merely uses the words stays
  for (const kept of [
    '食品製造業、代表的な生産品目は、パン、焼き菓子、惣菜など。', '１）ISO9001に代表される品質の規格に沿った検査', 'XRに代表される映像技術を展開',
    '代表取締役社長の方針のもと各部門が連携する。', '社長室の下に取締役会事務局を置く。', '代表取締役社長 直属の部署が安全を監督する。', '理事長 指針に沿った経営', '会長職は置いていない。',
    '社長\n総合企画部', '社長\n技術本部長', '代表取締役\n事業計画を定める', '取締役 5名\n監査役 1名', '代表取締役 秘書室 経理部', '代表者\n大阪府', '社長 直属 の部署が安全を監督する。', '理事長 指針 に沿った経営',
  ]) assert.equal(dropped(kept).business_summary?.text, kept, kept);
  // what is shown is what counts: a name beyond the 400 characters is not shown, and half a name at the cut is
  assert.deepEqual(dropped(`${'あ'.repeat(405)}\n代表取締役　見本　太郎`).business_summary, { text: 'あ'.repeat(400), truncated: true }, 'the name is not within the 400 characters');
  assert.equal(dropped(`${'あ'.repeat(390)}。\n代表取締役　見本　太郎`).business_summary, undefined, 'the cut falls inside the name: the text ends in 代表取締役　見本');
  // a company with nothing but the summary has no row of the source at all
  const only = deriveCompanyFacts(database({ companies: [A], gbiz: { [A]: { basic: gbizBasic(A, { business_summary: '学校法人の運営\n理事長　模擬　次郎' }) } } }), { leaders: false });
  assert.deepEqual(only, [], 'nothing is left of the source, so there is no row');
});

t('gbiz_basic: the same summaries are shown with the names when the representatives are shown (the default), and in the file that keeps them', () => {
  const db = database({ companies: [A], gbiz: { [A]: { basic: gbizBasic(A, { business_summary: '学校法人の運営\n理事長　模擬　次郎', employee_number: 37 }) } } });
  try {
    assert.equal(itemsOf(deriveCompanyFacts(db), A, 'gbiz_basic').business_summary.text, '学校法人の運営\n理事長　模擬　次郎');
    assert.equal(itemsOf(deriveCompanyFacts(db, { leaders: true }), A, 'gbiz_basic').business_summary.text, '学校法人の運営\n理事長　模擬　次郎');
  } finally { db.close(); }
});

t('gbiz_basic: the summary of a company whose representative was taken out on request is kept while it is the text that the request cleared (its fingerprint is in company_leaders_removed), and is left out once it is another text, because the name that was cleared is not kept and cannot be looked for', () => {
  const cleared = '菓子の卸売。\n代表取締役';
  const loadedAgain = '菓子の卸売。\n代表取締役　見本　太郎';
  const db = database({
    gbiz: {
      [A]: { basic: gbizBasic(A, { business_summary: cleared, employee_number: 37 }) }, // asked for; the text is the cleared one
      [B]: { basic: gbizBasic(B, { business_summary: loadedAgain, employee_number: 37 }) }, // asked for; the source was loaded again, with the name
      [C]: { basic: gbizBasic(C, { business_summary: cleared, employee_number: 37 }) }, // asked for; the request found no summary to clear
      [D]: { basic: gbizBasic(D, { business_summary: cleared, employee_number: 37 }) }, // not asked for
      [E]: { basic: gbizBasic(E, { business_summary: loadedAgain, employee_number: 37 }) }, // not asked for, and the name is in the summary: shown as it is
    },
    removed: [[A, undefined, fingerprint(cleared)], [B, undefined, fingerprint(cleared)], [C, undefined, null], [G, undefined, null]],
  });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic').business_summary, { text: cleared });
    assert.equal(itemsOf(rows, B, 'gbiz_basic').business_summary, undefined, 'the text is not the one that was cleared');
    assert.equal(itemsOf(rows, B, 'gbiz_basic').employees.total, 37, 'and the rest of the company is as it was');
    assert.equal(itemsOf(rows, C, 'gbiz_basic').business_summary, undefined, 'a request that cleared nothing vouches for no text');
    assert.deepEqual(itemsOf(rows, D, 'gbiz_basic').business_summary, { text: cleared }, 'a company nobody asked about is as it was');
    assert.deepEqual(itemsOf(rows, E, 'gbiz_basic').business_summary, { text: loadedAgain });
    // the request does not depend on the names of the representatives being read; and without them a summary that names a person is left out whoever asked (E)
    const withoutNames = deriveCompanyFacts(db, { leaders: false });
    assert.deepEqual(withoutNames.filter((row) => row.source === 'gbiz_basic').map((row) => [row.hojin_bango, row.items.business_summary !== undefined]), [[A, true], [B, false], [C, false], [D, true], [E, false]]);
  } finally { db.close(); }
  // a table of the first version has no fingerprint: whatever the summary is, it is left out
  const old = database({ gbiz: { [A]: { basic: gbizBasic(A, { business_summary: cleared, employee_number: 37 }) } }, removed: [[A]], removedOptions: { summary_sha: false } });
  try { assert.equal(itemsOf(deriveCompanyFacts(old), A, 'gbiz_basic').business_summary, undefined); } finally { old.close(); }
  // through a file attached to another, which is how build-serving.mjs reads the main file
  const path = join(tmp.dir, `removed-${Math.random().toString(36).slice(2)}.sqlite`);
  const source = new DatabaseSync(path);
  source.exec('CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT)');
  for (const id of [A, B]) source.prepare('INSERT INTO companies (hojin_bango, name) VALUES (?, ?)').run(id, 'x');
  addGbizSections(source, { [A]: { basic: gbizBasic(A, { business_summary: cleared, employee_number: 37 }) }, [B]: { basic: gbizBasic(B, { business_summary: loadedAgain, employee_number: 52 }) } });
  addRemovedLeaders(source, [[A, undefined, fingerprint(cleared)], [B, undefined, fingerprint(cleared)]]);
  source.close();
  const attached = new DatabaseSync(':memory:');
  attached.exec(`ATTACH DATABASE 'file:${path}?mode=ro' AS src`);
  try { assert.deepEqual(deriveCompanyFacts(attached, { schema: 'src' }).map((row) => [row.hojin_bango, row.items.business_summary !== undefined]), [[A, true], [B, false]]); } finally { attached.close(); }
});

t('gbiz_basic: the employees and the split by sex are two facts: the split is gBizINFO\'s own data and need not add up to the total, so it is not made to, and the catalogue says so; 0 employees is a gap in the data, not a number', () => {
  const db = database({ gbiz: {
    [A]: { basic: gbizBasic(A, { kind: '301', employee_number: 840, company_size_male: 255, company_size_female: 170 }) }, // the parts make 425, the total says 840
    [B]: { basic: gbizBasic(B, { kind: '301', employee_number: 70, company_size_male: 610, company_size_female: 330 }) }, // the parts make more than the total
    [C]: { basic: gbizBasic(C, { kind: '301', employee_number: 0, location: '長崎県' }) }, // 0 of an active 株式会社
    [D]: { basic: gbizBasic(D, { kind: '301', employee_number: 18, location: '山形県' }) },
    [E]: { basic: gbizBasic(E, { kind: '301', employee_number: 0, company_size_male: 8, company_size_female: 3 }) }, // 0 as the total, and a split that says otherwise
    [F]: { basic: gbizBasic(F, { kind: '305', employee_number: 0, location: '高知県' }) }, // the same for another legal form: the companies of this database were chosen for having hundreds of employees
    [G]: { basic: gbizBasic(G, { kind: '301', employee_number: 0, status: '閉鎖', close_date: '2024-12-02' }) }, // and for one that is closed, which says so
  } });
  try {
    const rows = deriveCompanyFacts(db);
    const company = { code: '301', name: '株式会社' }; // every fixture is one
    assert.deepEqual(itemsOf(rows, A, 'gbiz_basic'), { employees: { total: 840 }, employees_by_sex: { men: 255, women: 170 }, legal_form: company });
    assert.deepEqual(itemsOf(rows, B, 'gbiz_basic'), { employees: { total: 70 }, employees_by_sex: { men: 610, women: 330 }, legal_form: company });
    assert.deepEqual(itemsOf(rows, C, 'gbiz_basic'), { legal_form: company, address: { text: '長崎県' } }, 'unknown, not 0');
    assert.deepEqual(itemsOf(rows, D, 'gbiz_basic').employees, { total: 18 });
    assert.deepEqual(itemsOf(rows, E, 'gbiz_basic'), { employees_by_sex: { men: 8, women: 3 }, legal_form: company });
    assert.deepEqual(itemsOf(rows, F, 'gbiz_basic'), { legal_form: { code: '305', name: '合同会社' }, address: { text: '高知県' } });
    assert.deepEqual(itemsOf(rows, G, 'gbiz_basic'), { legal_form: company, closed: { date: '2024-12-02' } });
    assert.match(FACT_ITEMS.employees_by_sex.note, /合計と一致しないことがある/, 'the reader of the catalogue is told that the two need not agree');
  } finally { db.close(); }
});

// ---- gbiz_workplace --------------------------------------------------------------------------------------------------------------------------------------
t('gbiz_workplace: the tenure, the average age, the overtime beyond the scheduled hours, the share of women among the workers, the managers and the officers (with the share worked out from the numbers); the numbers about childcare leave are not carried', () => {
  const db = database({ gbiz: {
    [A]: { workplace: gbizWorkplace(A, {
      base_infos: { average_continuous_service_years_type: '正社員', average_continuous_service_years_Male: 16.4, average_continuous_service_years_Female: 13.8, average_age: 35.4, month_average_predetermined_overtime_hours: 18.9 },
      women_activity_infos: { female_workers_proportion_type: '正社員', female_workers_proportion: 41, female_share_of_manager: 47, gender_total_of_manager: 862, female_share_of_officers: 4, gender_total_of_officers: 31 },
      compatibility_of_childcare_and_work: { number_of_paternity_leave: 7, number_of_maternity_leave: 2, paternity_leave_acquisition_num: 5, maternity_leave_acquisition_num: 1 },
    }), as_of: '2026-10-15' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(block(rows, A, 'gbiz_workplace'), {
      hojin_bango: A, source: 'gbiz_workplace', as_of: '2026-10-15', updated: null,
      items: {
        tenure: [{ scope: '正社員', men: 16.4, women: 13.8 }], overtime_scheduled: [{ hours: 18.9 }], women_share: [{ scope: '正社員', percent: 41 }],
        women_managers: { percent: 5.5, women: 47, total: 862 }, women_officers: { percent: 12.9, women: 4, total: 31 }, average_age: { years: 35.4 },
      },
    });
  } finally { db.close(); }
});

t('gbiz_workplace: a figure the section does not give is left out, a share is not worked out from a total of nothing, and a section with nothing in it, or with a workplace_info that is empty, has no row', () => {
  const db = database({ gbiz: {
    [A]: { workplace: gbizWorkplace(A, { base_infos: { average_continuous_service_years: 11.2, average_continuous_service_years_type: '対象とする労働者すべて' } }) },
    [B]: { workplace: gbizWorkplace(B, { women_activity_infos: { female_share_of_manager: 0, gender_total_of_manager: 0, female_share_of_officers: 3 } }) },
    [C]: { workplace: gbizWorkplace(C, { women_activity_infos: { female_workers_proportion: 23 } }) }, // no word for the group of workers
    [D]: { workplace: gbizWorkplace(D) }, // workplace_info is {}
    [E]: { workplace: gbizWorkplace(E, {}) }, // every field null
    [F]: { workplace: gbizWorkplace(F, { base_infos: { average_age: -7, month_average_predetermined_overtime_hours: -4 }, women_activity_infos: { female_workers_proportion: 163 } }) }, // numbers that cannot be
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_workplace'), { tenure: [{ scope: '正社員', all: 11.2 }] }, 'the overall figure is the 正社員\'s, whatever group the figures by sex are for');
    assert.deepEqual(itemsOf(rows, B, 'gbiz_workplace'), { women_managers: { women: 0, total: 0 }, women_officers: { women: 3 } });
    assert.deepEqual(itemsOf(rows, C, 'gbiz_workplace'), { women_share: [{ percent: 23 }] });
    for (const id of [D, E, F, G]) assert.deepEqual(blocks(rows, id), [], id);
  } finally { db.close(); }
});

t('gbiz_workplace: the average tenure of gBizINFO is the 正社員\'s: it joins the entry of the 正社員 when the figures by sex are for them, and is an entry of its own when they are for another group', () => {
  const tenure = (id, base) => gbizWorkplace(id, { base_infos: base });
  const db = database({ gbiz: {
    [A]: { workplace: tenure(A, { average_continuous_service_years_type: '正社員', average_continuous_service_years_Male: 25.3, average_continuous_service_years_Female: 15.2, average_continuous_service_years: 12.4 }) },
    [B]: { workplace: tenure(B, { average_continuous_service_years_type: 'その他', average_continuous_service_years_Male: 6.5, average_continuous_service_years_Female: 4.5, average_continuous_service_years: 12.4 }) },
    [C]: { workplace: tenure(C, { average_continuous_service_years_type: '対象とする労働者すべて', average_continuous_service_years_Male: 7.3 }) },
    [D]: { workplace: tenure(D, { average_continuous_service_years: 5.8 }) },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_workplace').tenure, [{ scope: '正社員', men: 25.3, women: 15.2, all: 12.4 }]);
    assert.deepEqual(itemsOf(rows, B, 'gbiz_workplace').tenure, [{ scope: 'その他', men: 6.5, women: 4.5 }, { scope: '正社員', all: 12.4 }]);
    assert.deepEqual(itemsOf(rows, C, 'gbiz_workplace').tenure, [{ scope: '対象とする労働者すべて', men: 7.3 }], 'no overall figure, none made up');
    assert.deepEqual(itemsOf(rows, D, 'gbiz_workplace').tenure, [{ scope: '正社員', all: 5.8 }]);
  } finally { db.close(); }
});

// ---- gbiz_certification ----------------------------------------------------------------------------------------------------------------------------------
t('gbiz_certification: the newest entry of each title, newest first, those without a date after them; the grades of the Digital Agency and 競争参加資格 are procurement, not what the company is, and are left out', () => {
  const db = database({ gbiz: {
    [A]: { certification: gbizCertification(A, [
      { date_of_approval: '2022-08-03', title: '競争参加資格', target: '企業', government_departments: '法務省', category: '会計課用度係' },
      { date_of_approval: '2020-09-14', title: 'ＤＸ認定制度', government_departments: '経済産業省' },
      { date_of_approval: '2024-02-19', title: 'ＤＸ認定制度', government_departments: '経済産業省' },
      { date_of_approval: '2023-06-08', title: '事業継続力強化計画認定', government_departments: '中小企業庁' },
      { title: '銀行免許', government_departments: '金融庁' },
      { title: '広域的処理認定', target: '複写機', government_departments: '環境省' },
      { date_of_approval: '2021-10-26', title: '広域的処理認定', target: '照明器具', government_departments: '環境省' },
      { title: '物品の製造：C\n物品の販売：C\n役務の提供等：D\n物品の買受け：A', government_departments: 'デジタル庁' },
      { title: '  経営力向上計画認定 ', category: '製造業', government_departments: '経済産業省' },
      { date_of_approval: '2018-05-22', government_departments: '省' }, // no title
    ]), as_of: '2026-10-15' },
    [B]: { certification: gbizCertification(B, [{ date_of_approval: '2022-08-03', title: '競争参加資格', government_departments: '法務省' }, { title: '役務の提供等：B', government_departments: 'デジタル庁' }, { title: '物品の買受け：D' }]) },
    [C]: { certification: gbizCertification(C, []) },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(block(rows, A, 'gbiz_certification'), {
      hojin_bango: A, source: 'gbiz_certification', as_of: '2026-10-15', updated: null,
      items: { certifications: [
        { name: 'ＤＸ認定制度', date: '2024-02-19', department: '経済産業省' },
        { name: '事業継続力強化計画認定', date: '2023-06-08', department: '中小企業庁' },
        { name: '広域的処理認定', date: '2021-10-26', department: '環境省', target: '照明器具' },
        { name: '経営力向上計画認定', department: '経済産業省', category: '製造業' },
        { name: '銀行免許', department: '金融庁' },
      ] },
    });
    assert.deepEqual(blocks(rows, B), [], 'nothing but procurement');
    assert.deepEqual(blocks(rows, C), []);
  } finally { db.close(); }
});

// ---- shokuba: the figures --------------------------------------------------------------------------------------------------------------------------------
// One row of しょくばらぼ as the data has it: the keys are the real ones, the cells have the shapes of a row of 2026-10-07, with the names, the numbers and the notes made up.
// The statutory names that the keys are made of (the items that the 女性活躍推進法 has companies publish), the basis of the overtime and the name of a certificate: the law's wording, spelled once.
const WOMEN_SHARE = '労働者に占める女性労働者の割合', OVERTIME_BY_GROUP = '雇用管理区分ごとの一月当たりの労働者の平均残業時間', BASIS = '法定時間外労働＋法定休日労働', MONISU = '障害者雇用優良中小事業主認定';
const NOTE = '対象期間:2025年度\r\n賃金:基本給と賞与を含み、退職金を除く。';
const SHOKUBA_A = {
  企業名: '会社1', 業種: 'I:卸売業，小売業', 更新日時: '2026-02-16 10:41:38', 登録日時: '2026-02-16 10:41:38',
  [`${WOMEN_SHARE}-範囲（一覧）`]: '2:正社員', [`${WOMEN_SHARE}-女性（一覧）`]: '27.4%', [`${WOMEN_SHARE}-注記（一覧）`]: '女性 211名、男女計 770名',
  [`${WOMEN_SHARE}-雇用管理区分1（詳細）`]: '正社員', [`${WOMEN_SHARE}-女性1（詳細）`]: '27.4%', [`${WOMEN_SHARE}-注記（詳細）`]: '女性 211名、男女計 770名',
  '男女の平均継続勤務年数の差異-種別（一覧）': '1:(1)男女の平均継続勤務年数の差異', '男女の平均継続勤務年数の差異-範囲（一覧）': '2:正社員', '男女の平均継続勤務年数の差異-男性（一覧）': '19.3年', '男女の平均継続勤務年数の差異-女性（一覧）': '9.6年',
  '男女の平均継続勤務年数の差異-雇用管理区分1（詳細）': '正社員', '男女の平均継続勤務年数の差異-男性1（詳細）': '19.3年', '男女の平均継続勤務年数の差異-女性1（詳細）': '9.6年',
  '男女の平均継続勤務年数の差異-雇用管理区分2（詳細）': '契約社員', '男女の平均継続勤務年数の差異-男性2（詳細）': '8.4年', '男女の平均継続勤務年数の差異-女性2（詳細）': '10.9年',
  [`${OVERTIME_BY_GROUP}-雇用管理区分１`]: '正社員', [`${OVERTIME_BY_GROUP}-平均残業時間１`]: '23.6時間', [`${OVERTIME_BY_GROUP}-注記`]: '法定時間外労働',
  '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計-範囲（詳細）': '2:正社員', '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計-平均残業時間（詳細）': '23.6時間',
  '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計-取組内容（詳細）': '毎週の時間外労働を確認し、基準を超えた社員には面談を実施', '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計-注記（詳細）': '法定時間外労働',
  '男女の賃金の差異-全労働者': '71.4%', '男女の賃金の差異-うち正規雇用労働者': '75.9%', '男女の賃金の差異-うち非正規雇用労働者': '48.3%', '男女の賃金の差異-対象期間': '2024年7月1日～2025年6月30日', '男女の賃金の差異-注釈・説明': NOTE,
  '年次有給休暇取得率（雇用管理区分）-範囲（一覧）': '2:正社員', '年次有給休暇取得率（雇用管理区分）-取得率（一覧）': '44.0%', '年次有給休暇取得率（雇用管理区分）-注記(一覧)': '2023年4月～2024年3月の実績',
  '年次有給休暇取得率（雇用管理区分）-雇用管理区分1（詳細）': '正社員', '年次有給休暇取得率（雇用管理区分）-取得率1（詳細）': '44.0%', '年次有給休暇取得率（雇用管理区分）-注記（詳細）': '2023年4月～2024年3月の実績',
  '年次有給休暇取得率（全体）-取得率': '78.5%', '年次有給休暇取得率（全体）-注記': '2023年4月～2024年3月の実績',
  管理職に占める女性の割合: '11.3%', 女性管理職人数: '31人', '管理職全体人数（男女計）': '274人', 役員に占める女性の割合: '0.0%', 女性役員人数: '0人', '役員全体人数（男女計）': '9人',
};

t('shokuba: the figures of a company, each with the group of workers it is for, the note of the company and the period; the same figure said twice (the overtime of the 正社員 in two places) is one entry', () => {
  const db = database({ shokuba: { [A]: SHOKUBA_A } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(blocks(rows, A).map((row) => row.source), ['shokuba']);
    assert.deepEqual(block(rows, A, 'shokuba'), {
      hojin_bango: A, source: 'shokuba', as_of: '2026-10-07', updated: '2026-02-16',
      items: {
        tenure: [{ scope: '正社員', men: 19.3, women: 9.6 }, { scope: '契約社員', men: 8.4, women: 10.9 }],
        overtime: [{ scope: '正社員', hours: 23.6, basis: BASIS, note: '法定時間外労働' }],
        paid_leave: [{ scope: '全体', percent: 78.5, note: '2023年4月～2024年3月の実績' }, { scope: '正社員', percent: 44, note: '2023年4月～2024年3月の実績' }],
        women_share: [{ scope: '正社員', percent: 27.4, note: '女性 211名、男女計 770名' }],
        women_managers: { percent: 11.3, women: 31, total: 274 },
        women_officers: { percent: 0, women: 0, total: 9 },
        pay_gap: { all: 71.4, regular: 75.9, non_regular: 48.3, period: '2024年7月1日～2025年6月30日', note: NOTE.replace('\r\n', '\n') },
      },
    });
  } finally { db.close(); }
});

t('shokuba: the three kinds of overtime stay apart: the legal overtime and the work on legal holidays of all the workers (with its basis), the figure by group of workers (where it is not the same figure), and the hours beyond the scheduled hours, which is another measure', () => {
  const TOTAL = '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計';
  const BY = OVERTIME_BY_GROUP;
  const db = database({ shokuba: {
    // by group only, two groups
    [A]: { [`${BY}-雇用管理区分１`]: 'ラインスタッフ', [`${BY}-平均残業時間１`]: '26.1時間', [`${BY}-雇用管理区分２`]: 'コーポレートスタッフ', [`${BY}-平均残業時間２`]: '5.7時間', [`${BY}-注記`]: '2024年度の実績。嘱託の社員を含まない' },
    // both, and they differ: the overall figure first
    [B]: { [`${TOTAL}-範囲（詳細）`]: '2:正社員', [`${TOTAL}-平均残業時間（詳細）`]: '21.2時間', [`${BY}-雇用管理区分１`]: 'ラインスタッフ', [`${BY}-平均残業時間１`]: '26.1時間' },
    // the scope "other", explained in the note of the company
    [C]: { [`${TOTAL}-範囲（詳細）`]: '3:その他', [`${TOTAL}-平均残業時間（詳細）`]: '8.6時間', [`${TOTAL}-注記（詳細）`]: 'パート社員には残業がない' },
    // the hours beyond the scheduled hours, alone and beside the other
    [D]: { 月平均所定外労働時間: '13.0時間' },
    [E]: { 月平均所定外労働時間: '13.0時間', [`${TOTAL}-範囲（詳細）`]: '1:基幹的な職種', [`${TOTAL}-平均残業時間（詳細）`]: '6.5時間' },
    // the same group and the same hours in both places: once; the same group with other hours: both
    [F]: { [`${TOTAL}-範囲（詳細）`]: '2:正社員', [`${TOTAL}-平均残業時間（詳細）`]: '23.6時間', [`${BY}-雇用管理区分１`]: '正社員', [`${BY}-平均残業時間１`]: '23.6時間', [`${BY}-雇用管理区分２`]: '正社員', [`${BY}-平均残業時間２`]: '29.4時間' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba'), { overtime: [
      { scope: 'ラインスタッフ', hours: 26.1, basis: BASIS, note: '2024年度の実績。嘱託の社員を含まない' },
      { scope: 'コーポレートスタッフ', hours: 5.7, basis: BASIS, note: '2024年度の実績。嘱託の社員を含まない' },
    ] });
    assert.deepEqual(itemsOf(rows, B, 'shokuba').overtime, [{ scope: '正社員', hours: 21.2, basis: BASIS }, { scope: 'ラインスタッフ', hours: 26.1, basis: BASIS }]);
    assert.deepEqual(itemsOf(rows, C, 'shokuba').overtime, [{ scope: 'その他', hours: 8.6, basis: BASIS, note: 'パート社員には残業がない' }]);
    assert.deepEqual(itemsOf(rows, D, 'shokuba'), { overtime_scheduled: [{ hours: 13 }] });
    assert.deepEqual(itemsOf(rows, E, 'shokuba'), { overtime: [{ scope: '基幹的な職種', hours: 6.5, basis: BASIS }], overtime_scheduled: [{ hours: 13 }] });
    assert.deepEqual(itemsOf(rows, F, 'shokuba').overtime, [{ scope: '正社員', hours: 23.6, basis: BASIS }, { scope: '正社員', hours: 29.4, basis: BASIS }]);
  } finally { db.close(); }
});

t('shokuba: a cell is a figure only when it is exactly a number and the unit of its column (full-width digits and signs are read, thousands separators too); "-" is a figure that does not apply, and what cannot be a figure is left out', () => {
  const db = database({ shokuba: {
    [A]: { '年次有給休暇取得率（全体）-取得率': '４３．５％', '管理職全体人数（男女計）': '2,618人', 女性管理職人数: '２７名', 従業員の平均年齢: '３５．０歳' },
    [B]: { '男女の賃金の差異-全労働者': '71.4%', '男女の賃金の差異-うち正規雇用労働者': '-', '男女の賃金の差異-うち非正規雇用労働者': '－' },
    [C]: { '年次有給休暇取得率（全体）-取得率': '48日', 管理職に占める女性の割合: '135%', '管理職全体人数（男女計）': '約250人', 従業員の平均年齢: 'abc', 月平均所定外労働時間: '-3.2時間' }, // a wrong unit, above 100, not a number, below 0
    [D]: { 従業員の平均年齢: '45.0年', 月平均所定外労働時間: '21時間', [`${WOMEN_SHARE}-雇用管理区分1（詳細）`]: 'パート', [`${WOMEN_SHARE}-女性1（詳細）`]: '' },
    [E]: { 管理職に占める女性の割合: '' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba'), { paid_leave: [{ scope: '全体', percent: 43.5 }], women_managers: { women: 27, total: 2618 }, average_age: { years: 35 } });
    assert.deepEqual(itemsOf(rows, B, 'shokuba'), { pay_gap: { all: 71.4 } });
    assert.equal(itemsOf(rows, C, 'shokuba'), undefined, 'nothing that can be a figure');
    assert.deepEqual(itemsOf(rows, D, 'shokuba'), { overtime_scheduled: [{ hours: 21 }], average_age: { years: 45 } });
    assert.deepEqual(blocks(rows, E), []);
  } finally { db.close(); }
});

t('shokuba: the groups of workers come in the order of the data, up to five, a group with no figure is skipped, a group with no name has no scope; the note is the one of the detail, else the one of the overview, cut at 200 characters', () => {
  const long = '注'.repeat(250);
  const P = WOMEN_SHARE;
  const db = database({ shokuba: {
    [A]: {
      [`${P}-雇用管理区分1（詳細）`]: '正社員', [`${P}-女性1（詳細）`]: '22.6%', [`${P}-雇用管理区分2（詳細）`]: '期間社員', [`${P}-女性2（詳細）`]: '0.0%', [`${P}-雇用管理区分3（詳細）`]: 'パート社員',
      [`${P}-雇用管理区分4（詳細）`]: '派遣社員', [`${P}-女性4（詳細）`]: '29.1%', [`${P}-女性5（詳細）`]: '18.4%', [`${P}-雇用管理区分5（詳細）`]: '', [`${P}-注記（詳細）`]: '25年9月', [`${P}-注記（一覧）`]: '一覧の注記',
    },
    [B]: { [`${P}-雇用管理区分1（詳細）`]: '正社員', [`${P}-女性1（詳細）`]: '14.0%', [`${P}-注記（一覧）`]: 'only the overview' },
    [C]: { [`${P}-雇用管理区分1（詳細）`]: '正社員', [`${P}-女性1（詳細）`]: '14.0%', [`${P}-注記（詳細）`]: long },
    [D]: { [`${P}-雇用管理区分1（詳細）`]: '正社員', [`${P}-女性1（詳細）`]: '14.0%', [`${P}-注記（詳細）`]: '-', [`${P}-注記（一覧）`]: ' ' },
    [E]: { [`${P}-雇用管理区分1（詳細）`]: '正社員', [`${P}-女性1（詳細）`]: '14.0%', [`${P}-注記（詳細）`]: '1行目\r\n2行目\r\n\r\n' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba').women_share, [
      { scope: '正社員', percent: 22.6, note: '25年9月' }, { scope: '期間社員', percent: 0, note: '25年9月' }, { scope: '派遣社員', percent: 29.1, note: '25年9月' }, { percent: 18.4, note: '25年9月' },
    ]);
    assert.deepEqual(itemsOf(rows, B, 'shokuba').women_share, [{ scope: '正社員', percent: 14, note: 'only the overview' }]);
    assert.deepEqual(itemsOf(rows, C, 'shokuba').women_share, [{ scope: '正社員', percent: 14, note: `${'注'.repeat(200)}…` }]);
    assert.deepEqual(itemsOf(rows, D, 'shokuba').women_share, [{ scope: '正社員', percent: 14 }], 'a note that is "-" or blank is none');
    assert.deepEqual(itemsOf(rows, E, 'shokuba').women_share, [{ scope: '正社員', percent: 14, note: '1行目\n2行目' }]);
  } finally { db.close(); }
});

t('shokuba: of the two notes of a figure (the detail and the overview) the detail is the one shown, the overview when there is no other; the same for the tenure and the paid leave as for the share of women', () => {
  const T = '男女の平均継続勤務年数の差異', V = '年次有給休暇取得率（雇用管理区分）';
  const db = database({ shokuba: {
    [A]: { [`${T}-雇用管理区分1（詳細）`]: '正社員', [`${T}-男性1（詳細）`]: '11.0年', [`${T}-注記（詳細）`]: 'detail', [`${T}-注記(一覧)`]: 'overview', [`${V}-雇用管理区分1（詳細）`]: '正社員', [`${V}-取得率1（詳細）`]: '35.0%', [`${V}-注記（詳細）`]: 'detail', [`${V}-注記(一覧)`]: 'overview' },
    [B]: { [`${T}-雇用管理区分1（詳細）`]: '正社員', [`${T}-男性1（詳細）`]: '11.0年', [`${T}-注記(一覧)`]: 'overview', [`${V}-雇用管理区分1（詳細）`]: '正社員', [`${V}-取得率1（詳細）`]: '35.0%', [`${V}-注記(一覧)`]: 'overview' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual([itemsOf(rows, A, 'shokuba').tenure[0].note, itemsOf(rows, A, 'shokuba').paid_leave[0].note], ['detail', 'detail']);
    assert.deepEqual([itemsOf(rows, B, 'shokuba').tenure[0].note, itemsOf(rows, B, 'shokuba').paid_leave[0].note], ['overview', 'overview']);
  } finally { db.close(); }
});

t('shokuba: the average tenure of the 正社員 and the days of paid leave of the 正社員 join the entry of the 正社員 if there is one, and are an entry of their own if there is not; the ratio of women among the managers and officers, and the pay gap, are carried as far as they are given', () => {
  const db = database({ shokuba: {
    [A]: { '男女の平均継続勤務年数の差異-雇用管理区分1（詳細）': '正社員', '男女の平均継続勤務年数の差異-男性1（詳細）': '18.2年', '男女の平均継続勤務年数の差異-女性1（詳細）': '12.9年', 正社員の平均継続勤務年数: '16.6年', 正社員の有給休暇取得日数: '9.5日' },
    [B]: { 正社員の平均継続勤務年数: '6.0年', '男女の平均継続勤務年数の差異-雇用管理区分1（詳細）': '契約社員', '男女の平均継続勤務年数の差異-男性1（詳細）': '4.5年', '年次有給休暇取得率（全体）-取得率': '58.0%', 正社員の有給休暇取得日数: '11日' },
    [C]: { 役員に占める女性の割合: '18.2%', 管理職に占める女性の割合: '4.6%', '男女の賃金の差異-うち非正規雇用労働者': '64.3%', '男女の賃金の差異-対象期間': '2024年7月1日～2025年6月30日' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba'), { tenure: [{ scope: '正社員', men: 18.2, women: 12.9, all: 16.6 }], paid_leave: [{ scope: '正社員', days: 9.5 }] });
    assert.deepEqual(itemsOf(rows, B, 'shokuba'), { tenure: [{ scope: '契約社員', men: 4.5 }, { scope: '正社員', all: 6 }], paid_leave: [{ scope: '全体', percent: 58 }, { scope: '正社員', days: 11 }] });
    assert.deepEqual(itemsOf(rows, C, 'shokuba'), { women_managers: { percent: 4.6 }, women_officers: { percent: 18.2 }, pay_gap: { non_regular: 64.3, period: '2024年7月1日～2025年6月30日' } });
  } finally { db.close(); }
});

// ---- shokuba: certificates and the securities code --------------------------------------------------------------------------------------------------------
t('shokuba: the certificates a company has, and only those, with the level of えるぼし, the years of the 銘柄 and the note of the data; "0:無", an empty cell and a column that is not in the row are no certificate', () => {
  const db = database({ shokuba: {
    [A]: {
      'くるみん-認定有無': '1:有', 'くるみん-認定状況': '2024年認定',
      'プラチナくるみん-認定有無': '1:有', 'プラチナくるみん-認定年': '2021年認定', 'くるみんプラス-認定有無': '1:有', 'プラチナくるみんプラス-認定有無': '1:有', 'トライくるみん-認定有無': '1:有', 'トライくるみんプラス-認定有無': '1:有',
      'えるぼし認定-認定有無': '1:有', 'えるぼし認定-認定段階': '2', 'プラチナえるぼし認定-認定有無': '1:有',
      '健康経営銘柄-認定有無': '1:有', '健康経営銘柄-選定年': '2019,2021,2023', 'なでしこ銘柄-認定有無': '1:有', 'なでしこ銘柄-選定年': '2014',
      'ユースエール認定-認定有無': '1:有', [`もにす（${MONISU}表彰）-表彰有無`]: '1:有',
    },
    [B]: {
      'くるみん-認定有無': '0:無', 'くるみん-認定状況': '2017年認定', 'プラチナくるみん-認定有無': '', 'えるぼし認定-認定有無': '1:有', 'えるぼし認定-認定段階': '0', 'プラチナえるぼし認定-認定有無': '0:無',
      '健康経営銘柄-認定有無': '1:有', '健康経営銘柄-選定年': '2020、2022,20x9', 'なでしこ銘柄-認定有無': '0:無', 'なでしこ銘柄-選定年': '2023',
    },
    [C]: { 'えるぼし認定-認定有無': '0:無', 'えるぼし認定-認定段階': '1', 'ユースエール認定-認定有無': '1:有' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba').certifications, [
      { name: 'くるみん', note: '2024年認定' }, { name: 'プラチナくるみん', note: '2021年認定' },
      { name: 'くるみんプラス' }, { name: 'プラチナくるみんプラス' }, { name: 'トライくるみん' }, { name: 'トライくるみんプラス' },
      { name: 'えるぼし', level: 2 }, { name: 'プラチナえるぼし' }, { name: '健康経営銘柄', years: [2019, 2021, 2023] }, { name: 'なでしこ銘柄', years: [2014] },
      { name: 'ユースエール認定' }, { name: `${MONISU}（もにす認定）` },
    ]);
    assert.deepEqual(itemsOf(rows, B, 'shokuba'), { certifications: [{ name: 'えるぼし' }, { name: '健康経営銘柄', years: [2020, 2022] }] }, 'level 0 is no level; a certificate the data denies has no note, no level, no years');
    assert.deepEqual(itemsOf(rows, C, 'shokuba'), { certifications: [{ name: 'ユースエール認定' }] });
  } finally { db.close(); }
});

t('shokuba: the securities code, as the company entered it; the market (市場区分) is not carried, its codes (13, 14, 12 ...) are not explained anywhere we have checked; a code that is none is left out', () => {
  const db = database({ shokuba: {
    [A]: { 証券コード: '0471', 市場区分: '13' }, [B]: { 証券コード: '092Z' }, [C]: { 市場区分: '14' }, [D]: { 証券コード: '-', 市場区分: '' }, [E]: { 証券コード: '０４７１' }, [F]: { 証券コード: '12', 市場区分: '54321' },
  } });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'shokuba'), { securities: { code: '0471' } });
    assert.deepEqual(itemsOf(rows, B, 'shokuba'), { securities: { code: '092Z' } });
    assert.deepEqual(blocks(rows, C), [], 'the market alone is nothing');
    assert.deepEqual(blocks(rows, D), []);
    assert.deepEqual(itemsOf(rows, E, 'shokuba'), { securities: { code: '0471' } }, 'full-width digits');
    assert.deepEqual(blocks(rows, F), [], 'not a code of 4 or 5 characters');
    assert.ok(!JSON.stringify(rows).includes('market'), 'no market in any row');
  } finally { db.close(); }
});

// ---- the representative ----------------------------------------------------------------------------------------------------------------------------------
t('leader: the representative of the company as company_leaders has it, with its date and the date of the record; without a title there is the name only; leaders: false does not read the table at all', () => {
  const db = database({ leaders: [[A, '代表取締役社長　見本　太郎', '代表取締役社長', '見本 太郎', '2026-10-15', '2024-08-19'], [B, '試験　一郎', null, '試験 一郎', '2026-10-15', null]] });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(block(rows, A, 'leader'), { hojin_bango: A, source: 'leader', as_of: '2026-10-15', updated: '2024-08-19', items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } });
    assert.deepEqual(block(rows, B, 'leader'), { hojin_bango: B, source: 'leader', as_of: '2026-10-15', updated: null, items: { representative: { name: '試験 一郎' } } });
    assert.deepEqual(blocks(rows, C), []);
    const without = deriveCompanyFacts(db, { leaders: false });
    assert.deepEqual(without, []);
    assert.ok(!JSON.stringify(without).includes('見本'));
  } finally { db.close(); }
});

t('leader: a file without the table has no representatives; a table of the first plan, without the column updated, is read all the same', () => {
  const none = database({ gbiz: { [A]: { basic: gbizBasic(A, { employee_number: 8 }) } } });
  try { assert.deepEqual(deriveCompanyFacts(none).map((row) => row.source), ['gbiz_basic']); } finally { none.close(); }
  const old = database({ leaders: [[A, '代表取締役　見本　太郎', '代表取締役', '見本 太郎', '2026-10-15']], leadersOptions: { updated: false } });
  try { assert.deepEqual(block(deriveCompanyFacts(old), A, 'leader'), { hojin_bango: A, source: 'leader', as_of: '2026-10-15', updated: null, items: { representative: { title: '代表取締役', name: '見本 太郎' } } }); } finally { old.close(); }
});

// ---- the sources together ---------------------------------------------------------------------------------------------------------------------------------
t('a figure both sources have is shown from しょくばらぼ only (it names the group of workers, the period and the note): gbiz_workplace keeps the figures しょくばらぼ does not have, and has no row when it has none left', () => {
  const workplace = (id) => gbizWorkplace(id, {
    base_infos: { average_continuous_service_years_type: '正社員', average_continuous_service_years_Male: 16.4, average_continuous_service_years_Female: 13.8, average_age: 35.4, month_average_predetermined_overtime_hours: 18.9 },
    women_activity_infos: { female_workers_proportion_type: '正社員', female_workers_proportion: 41, female_share_of_manager: 47, gender_total_of_manager: 862, female_share_of_officers: 4, gender_total_of_officers: 31 },
  });
  const db = database({
    gbiz: { [A]: { workplace: workplace(A) }, [B]: { workplace: workplace(B) }, [C]: { workplace: workplace(C) } },
    shokuba: {
      [A]: { '男女の平均継続勤務年数の差異-雇用管理区分1（詳細）': '正社員', '男女の平均継続勤務年数の差異-男性1（詳細）': '18.6年', [`${WOMEN_SHARE}-雇用管理区分1（詳細）`]: '正社員', [`${WOMEN_SHARE}-女性1（詳細）`]: '24.8%', 管理職に占める女性の割合: '6.1%' },
      [B]: { // everything the workplace section has, said again
        '男女の平均継続勤務年数の差異-雇用管理区分1（詳細）': '正社員', '男女の平均継続勤務年数の差異-男性1（詳細）': '18.6年', [`${WOMEN_SHARE}-雇用管理区分1（詳細）`]: '正社員', [`${WOMEN_SHARE}-女性1（詳細）`]: '24.8%',
        管理職に占める女性の割合: '6.1%', 役員に占める女性の割合: '0.0%', 従業員の平均年齢: '34.0歳', 月平均所定外労働時間: '15.0時間',
      },
      [C]: { // overtime of the other measure: the hours beyond the scheduled hours of the workplace section stay
        '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計-平均残業時間（詳細）': '22.4時間',
      },
    },
  });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(itemsOf(rows, A, 'gbiz_workplace'), { overtime_scheduled: [{ hours: 18.9 }], women_officers: { percent: 12.9, women: 4, total: 31 }, average_age: { years: 35.4 } });
    assert.deepEqual(Object.keys(itemsOf(rows, A, 'shokuba')), ['tenure', 'women_share', 'women_managers']);
    assert.equal(itemsOf(rows, B, 'gbiz_workplace'), undefined, 'nothing is left of it');
    assert.deepEqual(blocks(rows, B).map((row) => row.source), ['shokuba']);
    assert.deepEqual(Object.keys(itemsOf(rows, C, 'gbiz_workplace')), ['tenure', 'overtime_scheduled', 'women_share', 'women_managers', 'women_officers', 'average_age']);
  } finally { db.close(); }
});

t('the rows of a company come in the order of the sources, and the companies in the order of their numbers; the same file gives the same rows every time', () => {
  const db = database({
    gbiz: {
      [B]: { basic: gbizBasic(B, { employee_number: 37 }) },
      [A]: { basic: gbizBasic(A, { employee_number: 260, update_date: '2024-06-03T00:00:00+09:00' }), workplace: gbizWorkplace(A, { base_infos: { average_age: 46 } }), certification: gbizCertification(A, [{ title: '銀行免許', government_departments: '金融庁' }]) },
    },
    shokuba: { [A]: { 従業員の平均年齢: '47.0歳', 更新日時: '2025-11-24 16:08:52' }, [B]: { 証券コード: '0471' } },
    leaders: [[B, '代表取締役　見本　太郎', '代表取締役', '見本 太郎', '2026-10-15', null], [A, '代表取締役　試験　一郎', '代表取締役', '試験 一郎', '2026-10-15', null]],
  });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(rows.map((row) => `${row.hojin_bango.slice(-1)}:${row.source}`), ['1:gbiz_basic', '1:gbiz_certification', '1:shokuba', '1:leader', '2:gbiz_basic', '2:shokuba', '2:leader']);
    assert.equal(itemsOf(rows, A, 'gbiz_workplace'), undefined, 'the age of the workplace section gives way to the one of しょくばらぼ');
    assert.equal(JSON.stringify(deriveCompanyFacts(db)), JSON.stringify(rows));
  } finally { db.close(); }
});

t('the date of しょくばらぼ is the one in the name of the file the row came from, the update is the one of the row; a row from a file with no date in its name, or with no source, has no date of the data', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT)');
    for (const id of [A, B, C, D]) db.prepare('INSERT INTO companies (hojin_bango, name) VALUES (?, ?)').run(id, 'x');
    db.exec('CREATE TABLE shokuba_raw (hojin_bango TEXT PRIMARY KEY, json TEXT, source TEXT)');
    const put = db.prepare('INSERT INTO shokuba_raw (hojin_bango, json, source) VALUES (?, ?, ?)');
    put.run(A, JSON.stringify({ 従業員の平均年齢: '34.0歳', 更新日時: '2025-08-31 23:59:59' }), 'shokuba_20250901.csv');
    put.run(B, JSON.stringify({ 従業員の平均年齢: '34.0歳' }), 'shokuba.csv');
    put.run(C, JSON.stringify({ 従業員の平均年齢: '34.0歳', 更新日時: 'last week' }), null);
    put.run(D, JSON.stringify({ 従業員の平均年齢: '34.0歳' }), 'shokuba_99999999.csv'); // eight digits that are no date
    const rows = deriveCompanyFacts(db);
    assert.deepEqual([A, B, C, D].map((id) => [block(rows, id, 'shokuba').as_of, block(rows, id, 'shokuba').updated]), [['2025-09-01', '2025-08-31'], [null, null], [null, null], [null, null]]);
  } finally { db.close(); }
});

t('a section that is not JSON, a row that is not an object and a file without the tables of the sources cost the facts of that source and nothing else', () => {
  const db = database({
    gbiz: { [A]: { basic: 'this is not JSON', workplace: 'null', certification: '{"hojin-infos": "x"}' }, [B]: { basic: gbizBasic(B, { employee_number: 19 }), workplace: '[1,2]' } },
    shokuba: { [A]: 'broken', [B]: '[1]', [C]: '"text"', [D]: { 従業員の平均年齢: '34.0歳' } },
  });
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(rows.map((row) => `${row.hojin_bango.slice(-1)}:${row.source}`), ['2:gbiz_basic', '4:shokuba']);
  } finally { db.close(); }
  const bare = database();
  try { assert.deepEqual(deriveCompanyFacts(bare), [], 'a file with companies and nothing else'); } finally { bare.close(); }
});

t('the rows are the same whether the file is the one that is open or one that is attached read-only to another, which is how build-serving.mjs reads the main file; the name of the schema is checked', () => {
  const path = join(tmp.dir, 'attach-source.sqlite');
  const source = new DatabaseSync(path);
  source.exec('CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT)');
  for (const id of [A, B]) source.prepare('INSERT INTO companies (hojin_bango, name) VALUES (?, ?)').run(id, 'x');
  addGbizSections(source, { [A]: { basic: gbizBasic(A, { employee_number: 8 }) } });
  addShokuba(source, { [B]: { 従業員の平均年齢: '34.0歳' } });
  addLeaders(source, [[A, '代表取締役　見本　太郎', '代表取締役', '見本 太郎', '2026-10-15', '2024-04-15']]);
  const direct = deriveCompanyFacts(source);
  source.close();
  const attached = new DatabaseSync(join(tmp.dir, 'attach-target.sqlite'));
  attached.exec(`ATTACH DATABASE 'file:${path}?mode=ro' AS src`);
  try {
    assert.equal(direct.length, 3);
    assert.deepEqual(deriveCompanyFacts(attached, { schema: 'src' }), direct);
    assert.deepEqual(deriveCompanyFacts(attached, { schema: 'src', leaders: false }).map((row) => row.source), ['gbiz_basic', 'shokuba']);
    assert.throws(() => deriveCompanyFacts(attached, { schema: 'src; DROP TABLE x' }), /schema/);
  } finally { attached.close(); }
});

t('the catalogue of company-facts.mjs and the builder agree: the facts of each source are the ones the catalogue of the header names, and every fact the builder can make has a label and a kind there (and the catalogue holds no fact that nothing makes)', () => {
  const db = database({
    gbiz: {
      [A]: {
        basic: gbizBasic(A, { kana: 'エー', name_en: 'A CO.', kind: '301', capital_stock: 3, employee_number: 5, company_size_male: 3, company_size_female: 2, location: '見本', business_summary: '事業', founding_year: 1963, industry: ['E'], date_of_establishment: '1963-09-02', update_date: '2024-06-03T00:00:00+09:00' }),
        certification: gbizCertification(A, [{ title: '銀行免許', government_departments: '金融庁' }]),
      },
      [B]: { workplace: gbizWorkplace(B, {
        base_infos: { average_continuous_service_years_Male: 3, average_age: 46, month_average_predetermined_overtime_hours: 7 },
        women_activity_infos: { female_workers_proportion: 22, female_share_of_manager: 2, gender_total_of_manager: 6, female_share_of_officers: 2, gender_total_of_officers: 6 },
      }) },
      [E]: { basic: gbizBasic(E, { status: '閉鎖', close_date: '2024-12-02' }) },
    },
    shokuba: { [A]: { ...SHOKUBA_A, 月平均所定外労働時間: '15.0時間', 従業員の平均年齢: '34.0歳', 'くるみん-認定有無': '1:有', 証券コード: '0471' } },
    leaders: [[A, '代表取締役　見本　太郎', '代表取締役', '見本 太郎', '2026-10-15', null]],
  });
  try {
    const rows = deriveCompanyFacts(db);
    const bySource = {};
    for (const row of rows) for (const id of Object.keys(row.items)) (bySource[row.source] ??= new Set()).add(id);
    const sorted = (set) => [...set].sort();
    assert.deepEqual(Object.fromEntries(Object.entries(bySource).map(([source, ids]) => [source, sorted(ids)])), {
      gbiz_basic: sorted(['employees', 'employees_by_sex', 'capital', 'established', 'founded', 'industry', 'legal_form', 'name_kana', 'name_en', 'address', 'business_summary', 'closed']),
      gbiz_workplace: sorted(['tenure', 'overtime_scheduled', 'women_share', 'women_managers', 'women_officers', 'average_age']),
      gbiz_certification: ['certifications'],
      shokuba: sorted(['tenure', 'overtime', 'overtime_scheduled', 'paid_leave', 'women_share', 'women_managers', 'women_officers', 'pay_gap', 'average_age', 'certifications', 'securities']),
      leader: ['representative'],
    });
    assert.deepEqual(sorted(Object.keys(bySource)), sorted(Object.keys(FACT_SOURCES)), 'every source of the catalogue is made, and no other');
    assert.deepEqual(sorted(new Set(Object.values(bySource).flatMap((ids) => [...ids]))), sorted(Object.keys(FACT_ITEMS)));
    for (const [id, item] of Object.entries(FACT_ITEMS)) assert.ok(FACT_KINDS[item.kind], `${id} is of a kind that is described`);
  } finally { db.close(); }
});

// ---- the tables and the command -----------------------------------------------------------------------------------------------------------------------------
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
let n = 0;
// a file with the companies and the sources of the case above, on disk
function fileWith(options = {}) {
  const path = join(tmp.dir, `main-${n++}.sqlite`);
  const db = database(options);
  db.exec(`VACUUM INTO '${path}'`);
  db.close();
  return path;
}
const CASE = {
  gbiz: { [A]: { basic: gbizBasic(A, { employee_number: 260, industry: ['E'], update_date: '2024-06-03T00:00:00+09:00' }), workplace: gbizWorkplace(A, { base_infos: { average_age: 46 } }) }, [B]: { basic: gbizBasic(B, { employee_number: 64 }) } },
  shokuba: { [A]: { 従業員の平均年齢: '47.0歳', 証券コード: '0471' } },
  leaders: [[A, '代表取締役　見本　太郎', '代表取締役', '見本 太郎', '2026-10-15', null]],
};
const storedRows = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare('SELECT hojin_bango, source, as_of, updated, items FROM company_facts ORDER BY hojin_bango, source').all().map((r) => ({ ...r })); } finally { db.close(); }
};
const metaOf = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Object.fromEntries(db.prepare('SELECT key, value FROM company_facts_meta').all().map((r) => [r.key, r.value])); } finally { db.close(); }
};
const run = async (argv) => { const out = { lines: [], errs: [] }; const code = await main(argv, { log: (line) => out.lines.push(line), err: (line) => out.errs.push(line) }); return { code, log: out.lines.join('\n'), err: out.errs.join('\n') }; };

t('the command writes company_facts and company_facts_meta into the file it is given, says what it made, and the server\'s reader finds the facts there; nothing else in the file changes', async () => {
  const path = fileWith(CASE);
  const before = new DatabaseSync(path, { readOnly: true });
  const tablesBefore = before.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  const companiesBefore = JSON.stringify(before.prepare('SELECT * FROM companies ORDER BY hojin_bango').all());
  const leadersBefore = JSON.stringify(before.prepare('SELECT * FROM company_leaders').all());
  before.close();
  const done = await run(['--db', path]);
  assert.equal(done.code, 0, done.err);
  assert.match(done.log, /^company_facts: 4 rows for 2 of the 7 companies \(gbiz_basic 2, gbiz_workplace 0, gbiz_certification 0, shokuba 1, leader 1\)$/m);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name), [...tablesBefore, 'company_facts', 'company_facts_meta'].sort());
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM companies ORDER BY hojin_bango').all()), companiesBefore);
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM company_leaders').all()), leadersBefore, 'the representatives are read, not written');
    const reader = openCompanyFacts(db);
    assert.equal(reader.available, true, reader.reason);
    assert.deepEqual(reader.get(A).map((block) => block.source), ['gbiz_basic', 'shokuba', 'leader']);
    assert.deepEqual(reader.get(A).find((block) => block.source === 'shokuba').items, { average_age: { years: 47 }, securities: { code: '0471' } });
    assert.deepEqual(reader.get(A).find((block) => block.source === 'gbiz_basic').items, { employees: { total: 260 }, industry: { codes: ['E'], names: ['製造業'] } });
    assert.deepEqual(storedRows(path).map((r) => `${r.hojin_bango.slice(-1)}:${r.source}`), ['1:gbiz_basic', '1:leader', '1:shokuba', '2:gbiz_basic']);
    const meta = metaOf(path);
    assert.equal(meta.version, String(FACTS_VERSION));
    assert.match(meta.built_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual([meta.rows, meta.companies, meta.rows_gbiz_basic, meta.rows_gbiz_workplace, meta.rows_gbiz_certification, meta.rows_shokuba, meta.rows_leader], ['4', '2', '2', '0', '0', '1', '1']);
  } finally { db.close(); }
});

t('the command is idempotent and replaces what was there: a second run gives the same rows, and a company whose data is gone has no row any more', async () => {
  const path = fileWith(CASE);
  await run(['--db', path]);
  const first = storedRows(path);
  await run(['--db', path]);
  assert.deepEqual(storedRows(path), first);
  const db = new DatabaseSync(path);
  try {
    db.exec(`DELETE FROM shokuba_raw WHERE hojin_bango = '${A}'; DELETE FROM company_leaders; UPDATE gbiz_raw SET json = replace(json, '"employee_number":64,', '"employee_number":71,') WHERE hojin_bango = '${B}' AND section = 'basic'`);
  } finally { db.close(); }
  await run(['--db', path]);
  assert.deepEqual(storedRows(path).map((r) => `${r.hojin_bango.slice(-1)}:${r.source}`), ['1:gbiz_basic', '1:gbiz_workplace', '2:gbiz_basic'], 'with no row of しょくばらぼ the age of gBizINFO is shown again; no representative any more');
  assert.equal(JSON.parse(storedRows(path).find((r) => r.hojin_bango === B).items).employees.total, 71);
  assert.equal(metaOf(path).rows, '3');
});

t('writeCompanyFacts and countCompanyFacts give the tables and the counts of the rows that deriveCompanyFacts made', () => {
  const db = database(CASE);
  try {
    const rows = deriveCompanyFacts(db);
    assert.deepEqual(countCompanyFacts(rows), { rows: 4, companies: 2, bySource: { gbiz_basic: 2, gbiz_workplace: 0, gbiz_certification: 0, shokuba: 1, leader: 1 } });
    assert.deepEqual(countCompanyFacts([]), { rows: 0, companies: 0, bySource: { gbiz_basic: 0, gbiz_workplace: 0, gbiz_certification: 0, shokuba: 0, leader: 0 } });
    const counts = writeCompanyFacts(db);
    assert.deepEqual(counts, countCompanyFacts(rows));
    assert.equal(companyFactsInfo(db).available, true);
    assert.equal(db.prepare('SELECT count(*) AS n FROM company_facts').get().n, 4);
  } finally { db.close(); }
});

t('the command writes into the main file only: it needs --db, will not make a file, will not write into a serving file or into a file that is not a database of ours, and each of them leaves the file as it was', async () => {
  const path = fileWith(CASE);
  assert.equal((await run([])).code, 2);
  assert.match((await run([])).err, /--db <file> is required/);
  assert.equal((await run(['--db', path, '--bogus'])).code, 2);
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.log, /--db <file>/);
  // a file that is not there is not made
  const missing = join(tmp.dir, 'nowhere', 'x.sqlite');
  const gone = await run(['--db', missing]);
  assert.equal(gone.code, 2);
  assert.match(gone.err, /does not exist/);
  assert.equal(existsSync(join(tmp.dir, 'nowhere')), false);
  // a database without the companies of ours
  const bare = join(tmp.dir, `bare-${n++}.sqlite`);
  const rw = new DatabaseSync(bare);
  rw.exec('CREATE TABLE t (x)');
  rw.close();
  const bareBefore = sha(bare);
  assert.match((await run(['--db', bare])).err, /has no table companies/);
  assert.equal(sha(bare), bareBefore);
  // a serving file: its facts are made when it is made
  const slim = join(tmp.dir, `slim-${n++}`, 'serving.sqlite');
  const { path: full } = await makeFixtureDb(join(tmp.dir, `full-${n++}`), { jobs: FIXTURE_JOBS, withVectors: false });
  await buildServing({ source: full, out: slim, log: () => {} });
  const slimBefore = sha(slim);
  const refused = await run(['--db', slim]);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /is a serving file/);
  assert.match(refused.err, /build-serving\.mjs/);
  assert.equal(sha(slim), slimBefore);
  assert.deepEqual(readdirSync(tmp.dir).filter((name) => /\.lock$|-journal$/.test(name)), [], 'nothing is left beside the files');
});
