// Test support for the tests of the server (not a test file: the name keeps `node --test` from running it): a small SQLite file with the real Layer 1-3 tables and the vector tables, filled
// with made-up postings that exercise the cases the tools have to get right (see FIXTURE_JOBS), and the helpers every test file shares.
// node:sqlite is missing or behind a flag on an old Node: without it `skip` says why and the tests that need it are skipped instead of failing to load.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addColumns, createJobFieldsTable, employmentUpsert } from '../fields/db.mjs';
import { isPartTimeOnly } from '../fields/employment.mjs';
import { LLM_COLUMNS, PROVENANCE_COLUMNS } from '../fields/llm-columns.mjs';
import { createJobsTables } from './jobs-table.mjs';
import { buildIndex } from './build-index.mjs';
import { buildVectors } from '../vectors/build.mjs';
import { putFlags } from './flags.mjs';
import { addCompanyFacts } from './testdb-company.mjs';
import { createClosedTextTable, createValidThroughTable } from './valid-through.mjs';
import { createFakeEmbedder } from '../vectors/fake.mjs';

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* not available */ }
export const skip = sqlite ? false : 'node:sqlite is not available on this Node (this project needs Node 24 or later)';
export const DatabaseSync = sqlite?.DatabaseSync;

// The tables of the loader of the main database that the tools read (same columns as there; Layer 1-2 columns nothing here uses are left out).
const LAYER_1_2 = `
  CREATE TABLE companies (hojin_bango TEXT PRIMARY KEY, name TEXT, employee_number INTEGER, company_url TEXT, shokuba_url TEXT, location TEXT, gbiz_as_of TEXT);
  CREATE TABLE careers (hojin_bango TEXT PRIMARY KEY, status TEXT, site_url TEXT, site_final_url TEXT, site_source TEXT, site_confidence TEXT, ai_bots_blocked_hosts TEXT, ai_restricted INTEGER);`;

// Made-up companies, with made-up figures and sites. Each 法人番号 has the one form of the made-up numbers of this repository, 0999, five zeros and four digits (no real
// one starts with 0: the first digit is a check digit, 1 to 9); the tests that sort by number or by companyHash (the neutral order, order.test.mjs) are pinned to the order of these.
export const COMPANIES = [
  // hojin_bango, name, employees, company_url (gBizINFO), shokuba_url, careers.site_url, careers.site_final_url
  ['0999000002001', '架空建設株式会社', 548, 'http://www.pevlo-kensetsu.example/', null, 'http://www.pevlo-kensetsu.example/', 'https://www.pevlo-kensetsu.example/'],
  ['0999000002002', 'トルミ自動車株式会社', 2980, 'https://torumi.example/', 'https://torumi.example/shokuba', null, null],
  ['0999000002004', 'セルミナグループ株式会社', 2510, null, 'https://www.selmina.example/ja/', null, null],
  ['0999000002003', 'ＫＶＸ情報システム株式会社', 2730, null, null, 'https://www.kvxsys.example/recruit/', 'https://www.kvxsys.example/recruit/top/'],
  ['0999000002005', 'Acme Japan K.K.', null, null, null, null, 'https://acme.example/'],
];

const NOW = '2026-10-10T03:43:36.246Z';
const LONG_LINES = Array.from({ length: 700 }, (_, n) => `行${String(n).padStart(3, '0')}: 工事の詳細を説明する文章がここに入ります。`);
LONG_LINES[500] = '圧力容器の溶接検査とX線透過試験の資格を持つ方を歓迎します。圧力容器の溶接検査とX線透過試験の資格。';
// A text of about 25,000 characters made of 700 short lines (paging has to cut at a line end), ending in a marker.
export const LONG_TEXT = `${LONG_LINES.join('\n')}\nEND-OF-LONG-TEXT\n`;

// [hojin_bango, url, source, title, location, employment_type, date_posted, text, extra]; extra: ai_restricted (default 0), page_type (default 'jd'), fetched_at (default NOW; null is none), text_truncated,
// json_ld (the raw JobPosting of the page, a text; the serving file reads its validThrough).
export const FIXTURE_JOBS = [
  ['0999000002001', 'https://example.test/jobs/1', 'hrmos', '経理スタッフ（月次決算）', '東京都 練馬区', '正社員', '2026-09-01',
    '【仕事内容】\n月次決算と年次決算、税務申告の補助を担当していただきます。\n経理部門の一員として、仕訳入力から決算書の作成までを担います。\n【応募資格】\n日商簿記2級以上、経理実務経験3年以上。\n【勤務地】\n東京都練馬区豊玉北9-9-9\n'],
  ['0999000002001', 'https://recruit.pevlo.example/jobs/2', 'hrmos', '施工管理（建築）', '東京都 練馬区', '正社員', null,
    '大型建築物件の施工管理。工程管理と安全管理、品質管理を行います。溶接部の検査も担当します。\nなお、経理部門との連携は不要です。\n勤務地：東京、大阪、名古屋\n'],
  ['0999000002002', 'https://careers.torumi.example/jobs/3', 'workday', '法人営業', '長野県 松本市', 'FULL_TIME', '2026-08-15',
    '法人向けのルート営業が中心の仕事。新規開拓と提案資料の作成、取引先の定期訪問。\n勤務地：長野県松本市、東京都千代田区\n'],
  ['0999000002002', 'https://careers.torumi.example/jobs/4', 'workday', '営業企画マネージャー', 'Tokyo', 'Full time', '2026-08-20',
    '営業戦略の立案と営業企画、データ分析。\nSQLとPythonを使った分析経験歓迎。\nAIを活用した需要予測プロジェクトを推進します。\n'],
  ['0999000002002', 'https://careers.torumi.example/jobs/5', 'greenhouse', 'Data Engineer', 'Tokyo Office', 'FULL_TIME', '2026-07-01',
    'We are looking for a Data Engineer to build pipelines with Python and SQL. You will maintain our data platform, answer email from stakeholders, and keep services available. Experience with AI/ML platforms is a plus.\n'],
  ['0999000002004', 'https://careers.selmina.example/jobs/6', 'workday', 'AIエンジニア', '東京都 江戸川区', '正社員', '2026-09-10',
    '生成AIを活用した会議録の要約機能をつくります。機械学習、自然言語処理の経験。\nPython, PyTorch。\n'],
  ['0999000002004', 'https://careers.selmina.example/jobs/7', 'workday', 'Backend Engineer', 'Tokyo', 'FULL_TIME', '2026-09-11',
    'Build and maintain backend services. We keep our email systems available, as our customers said.\n'],
  ['0999000002003', 'https://careers.kvxsys.example/jobs/8', 'jposting', 'ネットワークエンジニア', '東京都 板橋区', '正社員', '2026-05-05',
    'ネットワークの設計・構築・運用。お客様の営業担当と連携します。\n'],
  ['0999000002005', 'https://acme.example/careers/9', 'html', 'Accountant', null, null, null,
    'Acme Japan is hiring an Accountant. Handle monthly closing in Tokyo. Fluent English and Japanese required.\n'],
  ['0999000002004', 'https://en-gage.example/selmina/10', 'engage', 'ZETAUNIQUE エンジニア', 'Tokyo', 'FULL_TIME', null,
    'ZETAUNIQUE restricted posting. 経理の知識がある方。\n', { ai_restricted: 1 }],
  ['0999000002003', 'https://careers.kvxsys.example/jobs/11', 'html', 'クラウドアーキテクト', '東京都', null, null,
    'ZETAUNIQUETWO クラウド基盤の設計を担当します。\n', { ai_restricted: null }],
  ['0999000002001', 'https://recruit.pevlo.example/jobs/12', 'hrmos', '現場監督（長文）', '東京都', '正社員', null, LONG_TEXT, { text_truncated: 1 }],
  ['0999000002005', 'https://acme.example/careers/', 'html', '採用情報 | Acme', null, null, null,
    '募集職種一覧: Accountant / Sales Representative\n', { page_type: 'jd_list' }],
  ['0999000000000', 'https://orphan.example/jobs/14', 'html', '事務スタッフ', '大阪府', null, null, '事務全般の補助業務をお願いします。\n'],
  ['0999000002001', 'https://recruit.pevlo.example/jobs/15', 'hrmos', null, null, null, null, '経理補助のパート募集です。\n'],
  ['0999000002001', 'https://recruit.pevlo.example/jobs/16', 'hrmos', '経理スタッフ（大阪支店 月次決算）', '大阪府 大阪市', '正社員', '2026-09-02',
    '【仕事内容】\n大阪支店の月次決算を担当します。\n'],
  ['0999000002002', 'https://recruit.example.co.jp/jd?id=7&lang=ja#top', 'workday', 'Sales Manager', 'Tokyo', 'FULL_TIME', null,
    'Sales manager for the Japan market.\n'],
  ['0999000002002', 'https://careers.torumi.example/jobs/18', 'workday', '鋳造技術者', '長野県', '正社員', null,
    '鋳造プロセスの改善を担当します。\n'],
  ['0999000002003', 'https://careers.kvxsys.example/jobs/19', 'jposting', 'プロジェクトマネージャー', '東京都 板橋区', '正社員', null,
    'システム開発のプロジェクト全体をまとめます。エンジニアのマネジメント、エンジニアの採用、エンジニアの育成を担当。\n'],
  // a page that repeats its title before anything else, as the job boards do; the sentence that says something comes after 250 characters of company description
  ['0999000002002', 'https://careers.torumi.example/jobs/20', 'workday', 'データアナリスト', '東京都', '正社員', null,
    `データアナリスト\n・データアナリスト\n・正社員\n${'会社概要の説明文です。\n'.repeat(25)}私たちはデータ基盤を構築し、アナリストが意思決定を支える体制を作っています。\n`],
  // two postings that only have 検査 in the text: one mentions it once in a long page, the other six times in a short one (the weak one comes first in the database)
  ['0999000002002', 'https://careers.torumi.example/jobs/21', 'workday', 'ライン作業員', '長野県', '正社員', null,
    `製造ラインでの作業全般。${'組立と運搬の補助を行います。'.repeat(150)}最後にライン検査を行います。\n`],
  ['0999000002002', 'https://careers.torumi.example/jobs/22', 'workday', '品質管理スタッフ', '長野県', '正社員', null,
    '検査計画の立案、受入検査、工程内検査、出荷検査、検査記録の管理、検査員の教育。\n'],
  // Texts that END with the term and have no line break after it, as every real page does (the trigram index has no entry that starts at the last two characters)
  ['0999000002004', 'https://careers.selmina.example/jobs/23', 'workday', 'クロージング担当', '東京都', '正社員', null, 'この募集は本日で終了'],
  ['0999000002002', 'https://careers.torumi.example/jobs/24', 'workday', '品質保証スペシャリスト', '長野県', '正社員', null, 'テスト自動化の経験があり、担当領域はQA'],
  ['0999000002003', 'https://careers.kvxsys.example/jobs/25', 'jposting', '拠点長', '東京都', '正社員', null, 'オフィスは本社ビルの３階'],
  // Width: full-width digits, letters and symbols, a colon and a percent sign beside half-width digits, half-width katakana (the query is folded to one spelling, the text is not)
  ['0999000002001', 'https://recruit.pevlo.example/jobs/26', 'hrmos', '企業経験者募集', '大阪府', '正社員', null,
    '３年以上の企業経験が必要です。\n給与は月給の100％支給。\n勤務時間は9：00から18：00まで。\nＡＩとＩＴの知識があると望ましい。\nｺﾝｻﾙﾀﾝﾄ経験者、ｶﾞｲﾄﾞ経験者歓迎。\n'],
  ['0999000002002', 'https://careers.torumi.example/jobs/27', 'workday', 'コンサルタント募集', '長野県', '正社員', null, '手当は１００％支給。\nコンサルタントとして活躍。\n勤務時間は18:00まで。\n'],
  // A 2-letter word against words that merely hold its two letters (script, accept, receipt, ...)
  ['0999000002005', 'https://acme.example/careers/28', 'html', 'Docs Writer', null, null, null, 'Script and accept: the receipt is inept; adopt the concept.\n'],
  ['0999000002005', 'https://acme.example/careers/29', 'html', 'PT Coordinator', null, null, null, 'Support physical therapy staff.\n'],
  ['0999000002005', 'https://acme.example/careers/30', 'html', 'Clinic Staff', null, null, null, 'Handle PT scheduling for the clinic.\n'],
  // The same rule in full-width letters: ＯＪＴ and ＡＩＲ hold the words ＯＪ and ＡＩ without being them; Ｂ５判 is the word Ｂ５ (a kanji is no letter)
  ['0999000002005', 'https://acme.example/careers/31', 'html', '研修のご案内', null, null, null, 'ＯＪＴ研修と、Ｂ５判の冊子、ＡＩＲ便について。\n'],
];

// fields: undefined for a file without the table job_fields (the older files, and the default of the fixture); otherwise {final_url: [employment types]}, and every posting gets a row, as
// the field build makes it: the types listed for its URL, or none (unspecified), and part_time_only worked out by the rule of fields/employment.mjs.
// layer4: undefined (the file has not got the columns of the extraction), or {final_url: {column: value}}: the columns are added to job_fields and the postings listed are
// "looked at": the model's columns are as given, 'unspecified' for an enum column left out, NULL for the others; the postings not listed have NULL in every column.
// places: undefined (the file has not got what the prefecture builder writes), or {final_url: {prefectures: [names], scope: [flags], source, estimated}}: job_fields gets the columns
// prefectures and location_scope, the table job_prefectures is made (a row for each posting and prefecture, the primary key on all three), and the postings listed are "looked at" (a list,
// possibly empty, and the flags); the postings not listed have NULL in both columns and no row. source ('text', 'location' ...) and estimated (the prefecture of the head office of the company,
// an estimate) are the two columns that came later (location_source, estimated_prefecture): the file has them when any posting lists one of the two, as the builder of today makes it.
// The extraction adds columns of its own over time (required_experience_years, engagement): the fixture has the ones that a posting of `layer4` gives a value for, and no others, whatever
// the extraction makes of a new file today, so that a test knows which columns the file has.
const LOOKED_AT = { salary_period: 'unspecified', ja_requirement: 'unspecified', en_requirement: 'unspecified', work_auth: 'unspecified', remote: 'unspecified' };
export const OPTIONAL_LAYER4 = { required_experience_years: 'INTEGER', engagement: 'TEXT', monthly_overtime_hours: 'INTEGER', monthly_overtime_scope: 'TEXT' };
// adds `column` to `table` unless it is there (the builders that make these files add columns of their own as they are written)
export function ensureColumn(db, table, column, type) {
  if (!db.prepare('SELECT name FROM pragma_table_info(?)').all(table).some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
export function addPlaces(db, jobs, places) {
  ensureColumn(db, 'job_fields', 'prefectures', 'TEXT');
  ensureColumn(db, 'job_fields', 'location_scope', 'TEXT');
  if (Object.values(places).some((place) => 'source' in place || 'estimated' in place)) {
    ensureColumn(db, 'job_fields', 'location_source', 'TEXT');
    ensureColumn(db, 'job_fields', 'estimated_prefecture', 'TEXT');
  }
  const later = db.prepare("SELECT name FROM pragma_table_info('job_fields')").all().some((c) => c.name === 'estimated_prefecture');
  db.exec('CREATE TABLE IF NOT EXISTS job_prefectures (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, prefecture TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, prefecture))');
  for (const [url, { prefectures = [], scope = [], source = null, estimated = null }] of Object.entries(places)) {
    const posting = jobs.find((job) => job[1] === url);
    if (!posting) throw new Error(`no posting has the URL ${url}`);
    db.prepare('UPDATE job_fields SET prefectures = ?, location_scope = ? WHERE final_url = ?').run(JSON.stringify(prefectures), JSON.stringify(scope), url);
    if (later) db.prepare('UPDATE job_fields SET location_source = ?, estimated_prefecture = ? WHERE final_url = ?').run(source, estimated, url);
    for (const prefecture of prefectures) db.prepare('INSERT INTO job_prefectures (hojin_bango, final_url, prefecture) VALUES (?, ?, ?)').run(posting[0], url, prefecture);
  }
}
// companyTags: undefined (the file has not got the table of the company types), or {hojin_bango: [tag, secondary]}: the table as that step makes it, one row for each company listed
// flags: undefined (the file has not got job_flags), or {final_url: {new_grad, asks_experience}}: the table of flags.mjs with those rows
export function addCompanyTags(db, tags, { secondary = true } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_tags (
    hojin_bango TEXT PRIMARY KEY, tag TEXT NOT NULL${secondary ? ', secondary TEXT' : ''}, evidence TEXT,
    model TEXT NOT NULL, prompt_version TEXT NOT NULL, tagged_at TEXT NOT NULL, input_hash TEXT NOT NULL, raw TEXT, repaired TEXT, cost_usd REAL);
    CREATE INDEX IF NOT EXISTS company_tags_tag ON company_tags (tag)`);
  for (const [company, [tag, second = null]] of Object.entries(tags)) {
    db.prepare(`INSERT INTO company_tags (hojin_bango, tag${secondary ? ', secondary' : ''}, evidence, model, prompt_version, tagged_at, input_hash, cost_usd) VALUES (?, ?, ${secondary ? '?, ' : ''}?, 'fixture', 'ct-fixture', ?, 'hash', 0)`)
      .run(...[company, tag, ...(secondary ? [second] : []), 'a quote of the input', NOW]);
  }
}
// gbiz: undefined (the file has not got the table gbiz_raw), or {hojin_bango: {kana, name_en}}: the table of the loader of the main database with the section 'basic' of those companies as gBizINFO
// sends it, which is where the reading (kana) and the English name of a company are. A string stands for the text of the section itself (to put in what is not JSON).
export function addGbiz(db, gbiz) {
  db.exec('CREATE TABLE IF NOT EXISTS gbiz_raw (hojin_bango TEXT, section TEXT, json TEXT, as_of TEXT, PRIMARY KEY (hojin_bango, section))');
  const put = db.prepare('INSERT OR REPLACE INTO gbiz_raw (hojin_bango, section, json, as_of) VALUES (?, ?, ?, ?)');
  for (const [id, info] of Object.entries(gbiz)) {
    const company = db.prepare('SELECT name, company_url FROM companies WHERE hojin_bango = ?').get(id) ?? {};
    const basic = typeof info === 'string' ? info : JSON.stringify({ 'hojin-infos': [{ corporate_number: id, name: company.name ?? null, kana: info.kana ?? null, name_en: info.name_en ?? null, company_url: company.company_url ?? null }] });
    put.run(id, 'basic', basic, '2026-10-10');
    put.run(id, 'workplace', 'null', '2026-10-10');
  }
}
// aliases: undefined (the file has not got the table company_aliases), or [[hojin_bango, alias, kind]]: the table as mcp/build-aliases.mjs makes it, with those rows. It is written
// here by hand, not by that module, so that what the server reads does not depend on how the table was made.
export function addAliases(db, rows) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_aliases (hojin_bango TEXT NOT NULL, alias TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (hojin_bango, kind, alias)) WITHOUT ROWID`);
  const put = db.prepare('INSERT INTO company_aliases (hojin_bango, alias, kind) VALUES (?, ?, ?)');
  for (const row of rows) put.run(...row);
}
// exclusions: undefined (the file has not got the table job_exclusions), or [[hojin_bango, final_url, reason?]]: the table as mcp/exclude-jobs.mjs makes it, with those rows. Written
// here by hand, like the aliases, so that what the server reads does not depend on how the table was made.
export function addExclusions(db, rows) {
  db.exec('CREATE TABLE IF NOT EXISTS job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
  const put = db.prepare('INSERT INTO job_exclusions (hojin_bango, final_url, reason, added_at) VALUES (?, ?, ?, ?)');
  for (const [id, url, reason = 'robots_opt_out'] of rows) put.run(id, url, reason, NOW);
}
// validThrough: undefined (the file has not got the table job_valid_through that build-serving.mjs makes), or [[hojin_bango, final_url, 'YYYY-MM-DD']]: the table with those rows, written by hand
export function addValidThrough(db, rows) {
  createValidThroughTable(db);
  const put = db.prepare('INSERT INTO job_valid_through (hojin_bango, final_url, valid_through) VALUES (?, ?, ?)');
  for (const row of rows) put.run(...row);
}
// closedText: undefined (the file has not got the table job_closed_text that build-serving.mjs makes), or [[hojin_bango, final_url, notice]]: the table with those rows, written by hand
export function addClosedText(db, rows) {
  createClosedTextTable(db);
  const put = db.prepare('INSERT INTO job_closed_text (hojin_bango, final_url, notice) VALUES (?, ?, ?)');
  for (const row of rows) put.run(...row);
}
// companyFacts: undefined (the file has not got the tables company_facts and company_facts_meta of build-company-facts.mjs), or the rows [{hojin_bango, source, as_of, updated, items}], or {rows, meta,
// version}: the tables as company-facts.mjs describes them, written by hand (testdb-company.mjs addCompanyFacts)
export function insertFixture(db, { companies = COMPANIES, jobs = FIXTURE_JOBS, fields, layer4, places, companyTags, flags, gbiz, aliases, exclusions, companyFacts, validThrough, closedText } = {}) {
  db.exec(LAYER_1_2);
  createJobsTables(db);
  const addCompany = db.prepare('INSERT INTO companies (hojin_bango, name, employee_number, company_url, shokuba_url) VALUES (?, ?, ?, ?, ?)');
  const addCareers = db.prepare("INSERT INTO careers (hojin_bango, status, site_url, site_final_url) VALUES (?, 'found_page', ?, ?)");
  for (const [id, name, employees, url, shokuba, siteUrl, siteFinal] of companies) {
    addCompany.run(id, name, employees, url, shokuba);
    addCareers.run(id, siteUrl, siteFinal);
  }
  const add = db.prepare(`INSERT INTO jobs (hojin_bango, url, final_url, source, page_type, title, location, employment_type, date_posted, text, text_chars, fetched_at, http_status, ai_bots_blocked, ai_restricted, text_truncated, json_ld)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 200, ?, ?, ?, ?)`);
  for (const [id, url, source, title, location, employment, posted, text, extra = {}] of jobs) {
    const restricted = 'ai_restricted' in extra ? extra.ai_restricted : 0;
    add.run(id, url, url, source, extra.page_type ?? 'jd', title, location, employment, posted, text, text.length, 'fetched_at' in extra ? extra.fetched_at : NOW, restricted ? '["ClaudeBot"]' : '[]', restricted, extra.text_truncated ?? null, extra.json_ld ?? null);
  }
  if (fields) {
    createJobFieldsTable(db);
    const upsert = employmentUpsert(db);
    for (const [id, url, , , , , , , extra = {}] of jobs) {
      const types = fields[url] ?? [];
      upsert.run(id, url, JSON.stringify(types), types.length ? 'raw' : null, types.length ? types.join(', ') : null, isPartTimeOnly(types, extra.page_type ?? 'jd') ? 1 : 0);
    }
    if (layer4) {
      addColumns(db, [...LLM_COLUMNS, ...PROVENANCE_COLUMNS]);
      const given = new Set(Object.values(layer4).flatMap((columns) => Object.keys(columns)));
      const present = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('job_fields').map((c) => c.name));
      for (const [column, type] of Object.entries(OPTIONAL_LAYER4)) {
        if (given.has(column)) ensureColumn(db, 'job_fields', column, type);
        else if (present.has(column)) db.exec(`ALTER TABLE job_fields DROP COLUMN ${column}`);
      }
      for (const [url, columns] of Object.entries(layer4)) {
        const values = { ...LOOKED_AT, ...columns, llm_model: 'fixture', llm_prompt_version: 'l4-fixture', llm_at: NOW };
        db.prepare(`UPDATE job_fields SET ${Object.keys(values).map((name) => `${name} = ?`).join(', ')} WHERE final_url = ?`).run(...Object.values(values), url);
      }
    }
    if (places) addPlaces(db, jobs, places);
  }
  if (companyTags) addCompanyTags(db, companyTags);
  if (gbiz) addGbiz(db, gbiz);
  if (aliases) addAliases(db, aliases);
  if (exclusions) addExclusions(db, exclusions);
  if (validThrough) addValidThrough(db, validThrough);
  if (closedText) addClosedText(db, closedText);
  if (companyFacts) { const { rows, ...options } = Array.isArray(companyFacts) ? { rows: companyFacts } : companyFacts; addCompanyFacts(db, rows, options); }
  if (flags) { // {final_url: {new_grad, asks_experience}}: the table as build-serving.mjs makes it, with the rows given (not worked out by the rules, which have their own tests)
    putFlags(db, Object.entries(flags).map(([url, row]) => {
      const posting = jobs.find((job) => job[1] === url);
      if (!posting) throw new Error(`no posting has the URL ${url}`);
      return { hojin_bango: posting[0], final_url: url, ...row };
    }));
  }
}

// A fresh directory for one test file; remove() deletes it. The caller sets TMPDIR to keep these out of /tmp.
export function tempDir(label = 'jobcontext-test') {
  const dir = mkdtempSync(join(tmpdir(), `${label}-`));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

// Makes <dir>/fixture.sqlite: the tables, the fixture rows and (unless withVectors is false) fake-hash vectors for every posting, restricted ones included, so that what
// is served is decided by the tools and not by what happened to be embedded; with withIndex, also the search index (build-index.mjs).
// -> {path, embedder}; the embedder is the one the vectors were made with.
export async function makeFixtureDb(dir, { withVectors = true, withIndex = false, ...rows } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(path);
  insertFixture(db, rows);
  const embedder = createFakeEmbedder();
  if (withVectors) await buildVectors(db, { embedder, includeAiRestricted: true, log: () => {} });
  if (withIndex) await buildIndex(db);
  db.close();
  return { path, embedder };
}

// The rows of a made-up file that has EVERY optional table and column the server reads (see makeFullFixtureDb).
function fullFixtureRows() {
  const urls = FIXTURE_JOBS.map((job) => job[1]);
  const companies = [...new Set(FIXTURE_JOBS.map((job) => job[0]))];
  const removed = ['0999000002001', 'https://removed.example/full-fixture', 'hrmos', '撤去された求人', '東京都', '正社員', null, '撤去された求人の本文です。\n'];
  return {
    jobs: [...FIXTURE_JOBS, removed],
    exclusions: [[removed[0], removed[1], 'company_request']],
    validThrough: [['0999000002002', FIXTURE_JOBS[2][1], '2026-03-31']],
    closedText: [['0999000002002', FIXTURE_JOBS[3][1], 'ただいま応募を受け付けておりません']],
    companyFacts: [{ hojin_bango: '0999000002002', source: 'gbiz_basic', as_of: '2026-10-09', updated: '2025-07-22', items: { employees: { total: 2980 } } }],
    fields: Object.fromEntries(urls.map((url, i) => [url, i % 3 === 0 ? ['regular'] : i % 3 === 1 ? ['contract'] : []])),
    layer4: Object.fromEntries(urls.slice(0, 6).map((url, i) => [url, { work_location: '東京都', salary_period: 'month', salary_min_jpy: 300000 + i, remote: 'hybrid', required_experience_years: 3, engagement: 'in_house', monthly_overtime_hours: 20, ...(i === 0 ? { monthly_overtime_scope: 'company' } : {}) }])), // the scope column has a value too: it is what the condition average_overtime is offered on (a file made before the rule on hedges has no such column)
    // the first is a place read from the text of the page (location_source), the seventh names none and has the head office of its company as an estimate (estimated_prefecture): the two columns that
    // came later, with values, so that the descriptions say what the real file lets them say
    places: { ...Object.fromEntries(urls.slice(0, 6).map((url, i) => [url, { prefectures: ['東京都'], scope: [], ...(i === 0 ? { source: 'text' } : {}) }])), [urls[6]]: { estimated: '東京都' } },
    companyTags: Object.fromEntries(companies.map((id, i) => [id, [['product', 'staffing', 'si_contract', 'other_industry', 'unknown'][i % 5], null]])),
    flags: { [urls[0]]: { new_grad: 'new_grad' }, [urls[1]]: { new_grad: null, asks_experience: 1 } },
    aliases: companies.flatMap((id, i) => [[id, `カナ${i}`, 'kana'], [id, `english${i}`, 'name_en'], [id, `site${i}`, 'site']]),
  };
}

// A made-up file that has EVERY optional table and column the server reads, as the real serving file does: the employment types, the extracted fields with the columns that came later (the years of
// experience, who the work is done for, the average overtime), the prefectures, the types of the companies, the flags, the other names of the companies and the search index. The tools then offer
// everything, and so does the listing the model reads at every start: its size is held to a limit on this file (e2e.test.mjs), not on one that lacks half of what the real file has.
// Since the company data came it has the company facts, a posting taken out of service (the notice of removals is named in the descriptions where a file knows of one) and a day of validThrough (the flag), and
// since the retrieval pilot of 2026-10-20 a notice in the text of a posting that says that applications are closed (closed_in_text).
// The posting taken out of service is not served, so the counts the fixture's tests know (31 postings from 6 companies) stay.
export async function makeFullFixtureDb(dir) {
  return makeFixtureDb(dir, { ...fullFixtureRows(), withIndex: true });
}

// The figures that the descriptions of the tools spell out, as the real serving file has them (the file of 2026-10-17: build-serving.mjs --keep-restricted on the main file of 2026-10-16), and the
// collectors it holds postings from. They are only the magnitudes: a figure of 127,899 takes six characters of a description where the fixture's 31 take two, and a list of sixteen collectors takes
// more than a list of four, which is how the first limit on the listing (28,000, 29,897 measured) passed on a fixture and failed on the real file (30,033; found in a review).
export const REAL_SIZE = Object.freeze({
  postings: 127_899, companies: 7_653, extracted: 127_881, placed: 127_899, tagged: 7_504, dated: 88_668,
  sources: Object.freeze(['airwork', 'avature', 'eightfold', 'engage', 'greenhouse', 'herp', 'hrmos', 'html', 'i-web', 'jobcan', 'jposting', 'json_ld', 'smartrecruiters', 'talentio', 'workable', 'workday']),
});

// makeFullFixtureDb at the size of the real serving file: the same tables and the same 31 postings, and filler up to the figures of REAL_SIZE (the postings, the companies, the days, the
// extracted fields and the prefectures, the types of the companies, one collector for each of the sources), written by SQL in about a second; the search index is built over all of them (about a second:
// the filler's text is one letter), so that the server uses it as it does on the real file. The filler has no vectors, as many of the real postings have none. Only the figures that the descriptions
// spell out are scaled (the figure of extracted postings is as many digits as the real one, not the same: the 31 postings of the base have their own marks). Used to hold the size of the
// listing to its limit (e2e.test.mjs).
// -> {path, embedder}
export async function makeRealSizedFixtureDb(dir) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(path);
  insertFixture(db, fullFixtureRows());
  const embedder = createFakeEmbedder();
  await buildVectors(db, { embedder, includeAiRestricted: true, log: () => {} }); // the postings of the base only
  // what the base serves already (the counts the server reads: not excluded, not part-time only)
  const base = db.prepare(`SELECT count(*) AS postings, count(DISTINCT j.hojin_bango) AS companies, count(j.date_posted) AS dated FROM jobs j
    LEFT JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url
    WHERE COALESCE(f.part_time_only, 0) = 0 AND NOT EXISTS (SELECT 1 FROM job_exclusions x WHERE x.hojin_bango = j.hojin_bango AND x.final_url = j.final_url)`).get();
  const baseTagged = db.prepare('SELECT count(*) AS n FROM company_tags').get().n;
  const fillerPostings = REAL_SIZE.postings - base.postings, fillerCompanies = REAL_SIZE.companies - base.companies;
  db.exec('BEGIN');
  // the filler's numbers are 09 and eleven digits: none of them is a real 法人番号 (no real one starts with 0), and they are made here by SQL, never written in a file
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${fillerCompanies})
    INSERT INTO companies (hojin_bango, name, employee_number) SELECT '09' || printf('%011d', i), 'フィラー' || i || '株式会社', 1000 + i FROM n`);
  db.exec('CREATE TEMP TABLE filler_sources (k INTEGER PRIMARY KEY, name TEXT)');
  const putSource = db.prepare('INSERT INTO filler_sources (k, name) VALUES (?, ?)');
  REAL_SIZE.sources.forEach((name, k) => putSource.run(k, name));
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${fillerPostings})
    INSERT INTO jobs (hojin_bango, url, final_url, source, page_type, title, location, employment_type, date_posted, text, text_chars, fetched_at, http_status, ai_bots_blocked, ai_restricted)
    SELECT '09' || printf('%011d', 1 + (i % ${fillerCompanies})), 'https://filler.example/' || i, 'https://filler.example/' || i, (SELECT name FROM filler_sources WHERE k = i % ${REAL_SIZE.sources.length}),
      'jd', 'フィラー', '東京都', '正社員', CASE WHEN i <= ${REAL_SIZE.dated - base.dated} THEN '2026-09-01' END, 'x', 1, '${NOW}', 200, '[]', 0 FROM n`);
  db.exec(`INSERT INTO job_fields (hojin_bango, final_url, employment_types, employment_source, employment_evidence, part_time_only, salary_period, ja_requirement, en_requirement, work_auth, remote,
      llm_model, llm_prompt_version, llm_at, prefectures, location_scope)
    SELECT hojin_bango, final_url, '["regular"]', 'raw', 'regular', 0, 'unspecified', 'unspecified', 'unspecified', 'unspecified', 'unspecified', 'fixture', 'l4-fixture', '${NOW}', '["東京都"]', '[]'
    FROM jobs WHERE final_url LIKE 'https://filler.example/%'`);
  db.exec("INSERT INTO job_prefectures (hojin_bango, final_url, prefecture) SELECT hojin_bango, final_url, '東京都' FROM jobs WHERE final_url LIKE 'https://filler.example/%'");
  db.exec(`INSERT INTO company_tags (hojin_bango, tag, secondary, evidence, model, prompt_version, tagged_at, input_hash, cost_usd)
    SELECT hojin_bango, 'product', NULL, 'a quote of the input', 'fixture', 'ct-fixture', '${NOW}', 'hash', 0 FROM companies WHERE hojin_bango LIKE '09%' ORDER BY hojin_bango LIMIT ${REAL_SIZE.tagged - baseTagged}`);
  db.exec('COMMIT');
  await buildIndex(db);
  db.close();
  return { path, embedder };
}

// A copy of a fixture file whose vector set names the model of the live service (gemini-embedding-001) instead of the stand-in's: the vectors stay as they are, and a server started on it with no
// --fake embeds with Vertex AI (embedder.mjs), as the live service does, so that its listing is the live one; give it a stub VECTORS_PROJECT and call no tool that embeds, and nothing is sent.
// -> the path of the copy (dir/fixture.sqlite)
export const LIVE_MODEL = 'gemini-embedding-001';
export function liveModelCopy(source, dir, model = LIVE_MODEL) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'fixture.sqlite');
  copyFileSync(source, path);
  const db = new DatabaseSync(path);
  db.prepare('UPDATE chunk_vectors SET model = ?').run(model);
  db.prepare('UPDATE vector_sets SET model = ?').run(model);
  db.close();
  return path;
}

// A copy of a real database with postings in it (the sample of 1,531 postings the vector layer was developed on; the original is never touched): the companies its
// postings belong to are added (the sample was made with test ids, so it has none of them), and fake-hash vectors for the postings, as build.mjs --fake makes them.
export async function makeSampleCopy(dir, samplePath) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'sample.sqlite');
  copyFileSync(samplePath, path);
  const db = new DatabaseSync(path);
  const ids = db.prepare('SELECT DISTINCT hojin_bango FROM jobs ORDER BY 1').all().map((r) => r.hojin_bango);
  const add = db.prepare('INSERT OR REPLACE INTO companies (hojin_bango, name, employee_number, company_url) VALUES (?, ?, ?, ?)');
  ids.forEach((id, n) => add.run(id, `サンプル企業${id}株式会社`, 1000 + n, `https://sample-${id}.example/`));
  const embedder = createFakeEmbedder();
  await buildVectors(db, { embedder, log: () => {} });
  db.close();
  return { path, embedder, companies: ids };
}
