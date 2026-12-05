// Test support for the tests of the company data (not a test file: the name keeps `node --test` from running it): the tables that build-company-facts.mjs reads, filled with made-up
// companies in the shapes the real data has. gbiz_raw holds the three sections of gBizINFO as the REST API v2 answers them ({id, errors, message, "hojin-infos": [...]}), shokuba_raw
// the row of しょくばらぼ as the CSV has it (a JSON object keyed by the column names, empty cells left out), company_leaders what the step of the operator's pipeline that loads the representatives (not in this repository) writes. The helpers write the rows
// they are given and work nothing out: the tests spell out the keys and the values, so that what a parser makes of them is held against the data and not against itself.
// Like addAliases and addExclusions of testdb.mjs they are written here by hand, so that what a reader reads does not depend on how the table was made.
import { FACTS_VERSION } from './company-facts.mjs';

const api = (id, info) => JSON.stringify({ id, errors: null, message: '200 - OK.', 'hojin-infos': [{ corporate_number: id, ...info }] });

// -> the text of the section 'basic' for company `id`: the fields gBizINFO has (a field left out is null)
export function gbizBasic(id, info = {}) {
  return api(id, {
    name: null, kana: null, name_en: null, postal_code: null, location: null, process: '01', aggregated_year: null, status: '-', close_date: null, close_cause: null, kind: null, capital_stock: null,
    employee_number: null, company_size_male: null, company_size_female: null, business_summary: null, company_url: null, founding_year: null, industry: [], date_of_establishment: null,
    business_items: [], qualification_grade: null, update_date: null, ...info,
  });
}

// -> the text of the section 'workplace': base_infos, women_activity_infos and compatibility_of_childcare_and_work as gBizINFO has them; no argument, or null, is a company with no workplace data
export function gbizWorkplace(id, groups = null) {
  const empty = {
    base_infos: { average_continuous_service_years_type: null, average_continuous_service_years_Male: null, average_continuous_service_years_Female: null, average_continuous_service_years: null, average_age: null, month_average_predetermined_overtime_hours: null },
    women_activity_infos: { female_workers_proportion_type: null, female_workers_proportion: null, female_share_of_manager: null, gender_total_of_manager: null, female_share_of_officers: null, gender_total_of_officers: null },
    compatibility_of_childcare_and_work: { number_of_paternity_leave: null, number_of_maternity_leave: null, paternity_leave_acquisition_num: null, maternity_leave_acquisition_num: null },
  };
  const workplace = groups ? Object.fromEntries(Object.entries(empty).map(([group, fields]) => [group, { ...fields, ...(groups[group] ?? {}) }])) : {};
  return api(id, { name: null, location: null, workplace_info: workplace });
}

// -> the text of the section 'certification': entries [{date_of_approval, title, target, government_departments, category}] (a field left out is null)
export function gbizCertification(id, entries = []) {
  return api(id, { name: null, location: null, certification: entries.map((e) => ({ date_of_approval: null, title: null, target: null, government_departments: null, category: null, ...e })) });
}

// sections: {hojin_bango: {basic, workplace, certification, as_of}} with each section the text of the answer (or anything, to put in what is not JSON) or left out for no row
export function addGbizSections(db, sections) {
  db.exec('CREATE TABLE IF NOT EXISTS gbiz_raw (hojin_bango TEXT, section TEXT, json TEXT, as_of TEXT, PRIMARY KEY (hojin_bango, section))');
  const put = db.prepare('INSERT OR REPLACE INTO gbiz_raw (hojin_bango, section, json, as_of) VALUES (?, ?, ?, ?)');
  for (const [id, { as_of = '2026-10-09', ...texts }] of Object.entries(sections)) for (const [section, json] of Object.entries(texts)) put.run(id, section, json, as_of);
}

// rows: {hojin_bango: {column: value}}: the row of しょくばらぼ as the data has it (the cells that are empty are not in it). source: the file it came from, as shokuba_raw has it
export function addShokuba(db, rows, { source = 'shokuba_20261007.csv' } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS shokuba_raw (hojin_bango TEXT PRIMARY KEY, json TEXT, source TEXT)');
  const put = db.prepare('INSERT OR REPLACE INTO shokuba_raw (hojin_bango, json, source) VALUES (?, ?, ?)');
  for (const [id, record] of Object.entries(rows)) put.run(id, typeof record === 'string' ? record : JSON.stringify({ 法人番号: id, ...record }), source);
}

// rows: [[hojin_bango, raw, title, name, as_of, updated]]: the table that the step loading the representatives writes. updated: false makes the table without that column, as the plan first described it.
export function addLeaders(db, rows, { updated = true } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_leaders (hojin_bango TEXT NOT NULL, role TEXT NOT NULL, raw TEXT NOT NULL, title TEXT, name TEXT NOT NULL, source TEXT NOT NULL, as_of TEXT NOT NULL${updated ? ', updated TEXT' : ''},
    PRIMARY KEY (hojin_bango, role)) WITHOUT ROWID`);
  for (const [id, raw, title, name, asOf, upd = null] of rows) {
    if (updated) db.prepare("INSERT INTO company_leaders (hojin_bango, role, raw, title, name, source, as_of, updated) VALUES (?, 'representative', ?, ?, ?, 'gbiz_basic', ?, ?)").run(id, raw, title, name, asOf, upd);
    else db.prepare("INSERT INTO company_leaders (hojin_bango, role, raw, title, name, source, as_of) VALUES (?, 'representative', ?, ?, ?, 'gbiz_basic', ?)").run(id, raw, title, name, asOf);
  }
}

// rows: [{hojin_bango, source, as_of, updated, items}] with items an object: the tables company-facts.mjs describes, written by hand so that what the server reads does not depend on how
// they were made (the version is the only thing taken from the module). meta: more of company_facts_meta than the version. version: another one, for a table made by other rules.
export function addCompanyFacts(db, rows, { meta = {}, version = FACTS_VERSION } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_facts (hojin_bango TEXT NOT NULL, source TEXT NOT NULL, as_of TEXT, updated TEXT, items TEXT NOT NULL, PRIMARY KEY (hojin_bango, source));
    CREATE TABLE IF NOT EXISTS company_facts_meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
  const put = db.prepare('INSERT INTO company_facts (hojin_bango, source, as_of, updated, items) VALUES (?, ?, ?, ?, ?)');
  for (const row of rows) put.run(row.hojin_bango, row.source, row.as_of ?? null, row.updated ?? null, JSON.stringify(row.items));
  for (const [key, value] of Object.entries({ version, ...meta })) db.prepare('INSERT OR REPLACE INTO company_facts_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

// rows: [[hojin_bango, removed_at, summary_sha]]: the table that the step loading the representatives writes with --remove --company (a request to take the representative of a company out, and the SHA-256 of the
// summary of that company as it was after the name had been taken out of it, or null). Written by hand. summary_sha: false makes the table of the first version, without that column.
export function addRemovedLeaders(db, rows, { summary_sha = true } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_leaders_removed (hojin_bango TEXT PRIMARY KEY, removed_at TEXT NOT NULL${summary_sha ? ', summary_sha TEXT' : ''}) WITHOUT ROWID`);
  for (const [id, at = '2026-10-16T09:00:00.000Z', sha = null] of rows) {
    if (summary_sha) db.prepare('INSERT INTO company_leaders_removed (hojin_bango, removed_at, summary_sha) VALUES (?, ?, ?)').run(id, at, sha);
    else db.prepare('INSERT INTO company_leaders_removed (hojin_bango, removed_at) VALUES (?, ?)').run(id, at);
  }
}
