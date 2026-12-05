#!/usr/bin/env node
// Makes the tables company_facts and company_facts_meta of a database file: what the data says about each company, by source, with the dates, for get_company (company-facts.mjs says what the
// tables are and how the items of a row look; the server reads them with its fixed SQL).
//
//   node mcp/build-company-facts.mjs --db <main file>
//
// What it reads, for every company of `companies` (a company with nothing from any source gets no row, one that has something gets a row for each source):
//   gbiz_basic          gbiz_raw, section 'basic': the employees, and the split by sex as a fact of its own (gBizINFO's two figures do not agree: see company-facts.mjs), the capital, the date of
//                       establishment, the founding year, the industry (the letter of the Japan Standard Industrial Classification, with its name), the legal form (the code of the corporate number
//                       registry, with its name), the address, the business summary (what the company says of itself, the first 400 characters) and, for a
//                       corporation that is closed, the date and cause; dated by the day the section was read (gbiz_raw.as_of) and by the update of the record (update_date). Only the address, the
//                       legal form and the closing are the register's; the rest is what gBizINFO lists from filings and registrations (the kind "reported") and what the company says itself.
//   gbiz_workplace      gbiz_raw, section 'workplace': the tenure, the age, the overtime beyond the scheduled hours, the share of women among the workers, the managers and the officers; of these
//                       only what shokuba does not have (see below); the numbers about childcare leave are not carried (they are counts of people, 47 companies)
//   gbiz_certification  gbiz_raw, section 'certification': the certificates, licences and registrations, the newest entry of each title; not the Digital Agency's grades of 全省庁統一資格 and not
//                       競争参加資格, which say what a company may sell to the state
//   shokuba             shokuba_raw: the figures the companies publish under the 女性活躍推進法 and the 若者雇用促進法 (tenure, overtime, paid leave, women among the workers, managers and officers,
//                       the pay gap, the age), each with the group of workers it is for, the note and the period the company wrote; the certificates (くるみん, えるぼし, 健康経営銘柄 ...); the
//                       securities code (not the market: its codes are unexplained). This is where the labour certificates come from: gBizINFO's 届出・認定情報 has almost none (健康経営銘柄 for 9 companies, もにす 4, ユースエール
//                       3 of 9,358). Dated by the file the row came from (shokuba_raw.source: shokuba_20261007.csv) and by the 更新日時 of the row. It is a cut of the data of the Ministry of Health,
//                       Labour and Welfare, processed here, and has to be credited so (FACT_SOURCES.shokuba.credit)
//   leader              company_leaders (a step of the operator's pipeline loads it from gBizINFO, not in this repository): the representative, with its title
// A figure that gBizINFO and しょくばらぼ both have is shown from しょくばらぼ only: it names the group of workers, the period and the note, and the two disagree often enough for a second
// number to mislead. The figures are of two kinds that must not be set against each other: the overtime of the 女性活躍推進法 (the legal overtime and the work on legal holidays together,
// basis in the entry) and the hours beyond the scheduled hours of the 若者雇用促進法 (overtime_scheduled), which gBizINFO also has. A cell that is not exactly a number and the unit of its
// column is left out; "-" (does not apply) is left out; nothing is guessed. Whatever is left out is simply not in the row, and get_company says what it does not know. Both overtimes
// carry the basis (the legal overtime and the work on legal holidays together), the company's own note says more. The average tenure of gBizINFO's workplace section is the 正社員's
// (average_continuous_service_years) and joins the entry of the 正社員; the figures by sex next to it are for the group of workers it names.
//
// Why a step, and not something the server works out when it starts: the server opens its file read-only and imports nothing from outside its own folder and those of the vectors and the fields, and the facts
// need a pass over 28,000 sections and 4,400 rows of the raw layers. One function makes the rows for the main file and, attached read-only as `src`, for the file build-serving.mjs reads, so that the
// two cannot disagree (deriveAliases is made the same way); the server reads a table, as it does the types of the companies and the flags.
// deriveCompanyFacts(db, {leaders: false}) does not read company_leaders at all: the names of persons are not put into a file that is not asked to hold them. The step sets PRAGMA
// secure_delete = ON before it drops its tables: a removal on request cannot clear a page that the rebuild has freed.
// The business summary is shown as the company wrote it, even when it names the representative. Except for a company whose representative was taken out on request (the step of the operator's
// pipeline that does it, not in this repository, cuts the name out of the summary in gbiz_raw and notes the company in company_leaders_removed with the SHA-256 of the cleared text): every build checks that table
// (leader-removals.mjs) and makes the summary of such a company into a fact only while the text of gbiz_raw is the one that was cleared, so that a rebuild never brings the name back and a
// raw layer that was loaded again with the name does not put it into a fact. A file made without the representatives (leaders: false) shows them nowhere, so a summary that names a person with
// a title in front of the name is left out of it whole (summary-names.mjs; 4 of 7,532 on 2026-10-15), whoever asked; the server's switch that hides the representatives does the same when it reads.
//
// Make it again after the operator's pipeline (not in this repository) has loaded gBizINFO, the data of しょくばらぼ or the representatives (the table is DROPped and made again in one transaction).
// Exit code: 0 done, 2 usage or error. It writes the file it is given (it is told so by the name of the command) and nothing else: it will not make a file, and it will not write into a serving file.
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FACT_SOURCES, putCompanyFacts } from './company-facts.mjs';
import { readRemovals, summaryMayBeUsed } from './leader-removals.mjs';
import { SERVING_TABLE } from './serving.mjs';
import { namesPerson } from './summary-names.mjs';

// ---- reading the cells -------------------------------------------------------------------------------------------------------------------------------
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const text = (x) => (typeof x === 'string' && x.trim() !== '' ? x.trim() : null);
const isoDay = (x) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x) ? x.slice(0, 10) : null);
// the object with the keys whose value is not null, or null when there are none
const present = (object) => { const kept = Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined)); return Object.keys(kept).length ? kept : null; };
const parseJson = (json) => { try { return typeof json === 'string' ? JSON.parse(json) : null; } catch { return null; } };
// free text as the source wrote it, with the line breaks of any system made \n and the blanks at its ends taken off
const clean = (value) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '');

// a figure that can be what it is called: a number, not below 0, not above `max`; a share of part in whole, in percent with one decimal
const amount = (x, max = Infinity) => (num(x) !== null && x >= 0 && x <= max ? x : null);
const share = (part, whole) => (part !== null && whole !== null && whole > 0 && part <= whole ? Math.round((part / whole) * 1000) / 10 : null);

// 日本標準産業分類の大分類, the letters gBizINFO gives (事業種目) and しょくばらぼ writes with the name (業種: "E:製造業")
export const JSIC_DIVISIONS = Object.freeze({
  A: '農業，林業', B: '漁業', C: '鉱業，採石業，砂利採取業', D: '建設業', E: '製造業', F: '電気・ガス・熱供給・水道業', G: '情報通信業', H: '運輸業，郵便業', I: '卸売業，小売業', J: '金融業，保険業',
  K: '不動産業，物品賃貸業', L: '学術研究，専門・技術サービス業', M: '宿泊業，飲食サービス業', N: '生活関連サービス業，娯楽業', O: '教育，学習支援業', P: '医療，福祉', Q: '複合サービス事業',
  R: 'サービス業（他に分類されないもの）', S: '公務（他に分類されるものを除く）', T: '分類不能の産業',
});
// 法人種別 of the corporate number registry (組織種別 of gBizINFO)
export const LEGAL_FORMS = Object.freeze({
  101: '国の機関', 201: '地方公共団体', 301: '株式会社', 302: '有限会社', 303: '合名会社', 304: '合資会社', 305: '合同会社', 399: 'その他の設立登記法人', 401: '外国会社等', 499: 'その他',
});
const SUMMARY_CHARS = 400;

// ---- gBizINFO: 基本情報 ------------------------------------------------------------------------------------------------------------------------------------
// summary: false leaves the business summary out (the company asked for its representative to be taken out, and the text is not the one that was cleared: see leader-removals.mjs).
// hidePersons: true leaves it out too when it names a person, as it is shown (summary-names.mjs): the file is made without the names of the representatives.
function gbizBasicItems(info, { summary: withSummary = true, hidePersons = false } = {}) {
  const items = {};
  const closed = (text(info.status) && info.status.trim() !== '-') || text(info.close_date);
  // The total and the split by sex are two facts of gBizINFO and they do not agree (2,988 of the 6,201 companies that have all three, 471 by more than a fifth), so neither is made from the
  // other. gBizINFO fills 0 where it does not know the employees (2 active 株式会社 on 2026-10-15); the companies of this database were chosen for having hundreds, so a 0 is a gap in the
  // data and not a number, whatever the legal form, and a corporation that is closed says so in `closed`.
  const total = num(info.employee_number) === 0 ? null : num(info.employee_number);
  if (total !== null) items.employees = { total };
  const bySex = present({ men: num(info.company_size_male), women: num(info.company_size_female) });
  if (bySex) items.employees_by_sex = bySex;
  if (num(info.capital_stock) !== null) items.capital = { yen: info.capital_stock };
  if (/^\d{4}-\d{2}-\d{2}$/.test(info.date_of_establishment ?? '')) items.established = { date: info.date_of_establishment };
  if (Number.isInteger(info.founding_year)) items.founded = { year: info.founding_year };
  const codes = Array.isArray(info.industry) ? info.industry.filter((code) => typeof code === 'string' && code !== '') : [];
  if (codes.length) {
    const names = codes.map((code) => JSIC_DIVISIONS[code]).filter(Boolean);
    items.industry = names.length ? { codes, names } : { codes };
  }
  if (text(info.kind)) items.legal_form = present({ code: info.kind.trim(), name: LEGAL_FORMS[info.kind.trim()] ?? null });
  // the reading and the English name: gBizINFO's values, which build-aliases.mjs also makes names of (the company argument matches them); shown here, with the credit of the block
  if (text(info.kana)) items.name_kana = { text: info.kana.trim() };
  if (text(info.name_en)) items.name_en = { text: info.name_en.trim() };
  if (text(info.location)) items.address = present({ text: info.location.trim(), postal_code: text(info.postal_code) });
  const summary = withSummary ? [...clean(info.business_summary)] : [];
  if (summary.length) items.business_summary = summary.length > SUMMARY_CHARS ? { text: summary.slice(0, SUMMARY_CHARS).join(''), truncated: true } : { text: summary.join('') };
  if (hidePersons && items.business_summary && namesPerson(items.business_summary.text)) delete items.business_summary;
  if (closed) items.closed = present({ date: isoDay(info.close_date), cause: text(info.close_cause) }) ?? {};
  return items;
}

// ---- gBizINFO: 職場情報 ------------------------------------------------------------------------------------------------------------------------------------
// info: workplace_info of the section. The figures are the ones しょくばらぼ has under the same ids (the lists of entries and the single objects of company-facts.mjs).
function gbizWorkplaceItems(info) {
  const base = info.base_infos ?? {}, women = info.women_activity_infos ?? {};
  const items = {};
  const entry = (scope, measures) => (measures ? [present({ scope, ...measures })] : null);
  // men and women are for the group of workers that average_continuous_service_years_type names; average_continuous_service_years is the 正社員's, whatever that group is
  const tenure = addToRegular(entry(text(base.average_continuous_service_years_type), present({ men: amount(base.average_continuous_service_years_Male), women: amount(base.average_continuous_service_years_Female) })) ?? [],
    present({ all: amount(base.average_continuous_service_years) }));
  if (tenure.length) items.tenure = tenure;
  const scheduled = entry(null, present({ hours: amount(base.month_average_predetermined_overtime_hours) }));
  if (scheduled) items.overtime_scheduled = scheduled;
  const workers = entry(text(women.female_workers_proportion_type), present({ percent: amount(women.female_workers_proportion, 100) }));
  if (workers) items.women_share = workers;
  const group = (part, whole) => present({ percent: share(amount(part), amount(whole)), women: amount(part), total: amount(whole) });
  const managers = group(women.female_share_of_manager, women.gender_total_of_manager);
  if (managers) items.women_managers = managers;
  const officers = group(women.female_share_of_officers, women.gender_total_of_officers);
  if (officers) items.women_officers = officers;
  if (amount(base.average_age) !== null) items.average_age = { years: base.average_age };
  return items;
}

// ---- gBizINFO: 届出・認定情報 ------------------------------------------------------------------------------------------------------------------------------
// list: certification of the section. The Digital Agency's entry for the grades of 全省庁統一資格 (the title lines 物品の製造：A ...) and 競争参加資格 are procurement, what the company may sell to
// the state and not what it is; the others are certificates, licences and registrations. Of a title that comes more than once the newest is kept (an entry with a date beats one without,
// and of two the first in the data is kept); the entries are newest first, those without a date after them, then by title.
const PROCUREMENT = /^(?:物品の(?:製造|販売|買受)|役務の提供等)/;
function gbizCertificationItems(list) {
  const newest = new Map();
  for (const e of list) {
    const name = text(e?.title);
    if (!name || name === '競争参加資格' || PROCUREMENT.test(name)) continue;
    const entry = present({ name, date: /^\d{4}-\d{2}-\d{2}$/.test(e.date_of_approval ?? '') ? e.date_of_approval : null, department: text(e.government_departments), target: text(e.target), category: text(e.category) });
    const earlier = newest.get(name);
    if (!earlier || (entry.date ?? '') > (earlier.date ?? '')) newest.set(name, entry);
  }
  const certifications = [...newest.values()].sort((a, b) => ((b.date ?? '') < (a.date ?? '') ? -1 : (b.date ?? '') > (a.date ?? '') ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return certifications.length ? { certifications } : {};
}

// ---- しょくばらぼ ------------------------------------------------------------------------------------------------------------------------------------------
// record: the row of shokuba_raw (the cells of the CSV by the name of the column, the empty ones left out). The cells are written by the companies: "57.0%", "15.7年", "17.8時間", "19人",
// "40.0歳", "-" for a figure that does not apply. A cell that is not exactly a number and the unit of its column is left out, and so is a number that cannot be what the column is.
const NOTE_CHARS = 200;
// the names of two items that the 女性活躍推進法 has companies publish (the columns of しょくばらぼ are named after them) and the basis of its overtime: the law's wording, spelled once
const WOMEN_SHARE = '労働者に占める女性労働者の割合', OVERTIME_BY_GROUP = '雇用管理区分ごとの一月当たりの労働者の平均残業時間', BASIS_LEGAL = '法定時間外労働＋法定休日労働';
const CLASSES = [1, 2, 3, 4, 5]; // a figure comes for up to five groups of workers (雇用管理区分1 ... 5), each in columns of its own
const wide = (k) => '１２３４５'[k - 1]; // the overtime by group numbers its columns with full-width digits
const label = (cell) => (text(cell) ? text(cell).replace(/^\d+:/, '') : null); // "2:正社員" -> 正社員 (the code before the colon is the code of the data)

function figure(cell, units, max = Infinity) {
  if (typeof cell !== 'string') return null;
  const m = /^(\d+(?:\.\d+)?)\s*(\D*)$/.exec(cell.normalize('NFKC').replace(/,/g, '').trim());
  if (!m || (m[2] && !units.includes(m[2]))) return null;
  return Number(m[1]) <= max ? Number(m[1]) : null;
}
// the note of a figure as the company wrote it, cut at NOTE_CHARS characters; the first cell of `cells` that has one
function noteOf(...cells) {
  const note = [...clean(cells.find((cell) => clean(cell) !== '' && clean(cell) !== '-'))];
  return note.length === 0 ? null : note.length > NOTE_CHARS ? `${note.slice(0, NOTE_CHARS).join('')}…` : note.join('');
}

// The entries of a figure that comes for groups of workers: one for each group that has a value. values: [[field, key(k), units, max]]; scope: key(k) of the name of the group.
function entries(record, { scope, values, notes }) {
  const note = noteOf(...notes.map((key) => record[key]));
  const out = [];
  for (const k of CLASSES) {
    const measures = present(Object.fromEntries(values.map(([field, key, units, max]) => [field, figure(record[key(k)], units, max)])));
    if (measures) out.push(present({ scope: text(record[scope(k)]), ...measures, note }));
  }
  return out;
}
// adds `measures` to the entry for the 正社員 if there is one, else as an entry of its own
function addToRegular(list, measures) {
  if (!measures) return list;
  const entry = list.find((e) => e.scope === '正社員');
  if (entry) Object.assign(entry, measures); else list.push({ scope: '正社員', ...measures });
  return list;
}

function shokubaFigures(record) {
  const items = {};
  const set = (id, value) => { if (value && (!Array.isArray(value) || value.length)) items[id] = value; };

  set('tenure', addToRegular(entries(record, {
    scope: (k) => `男女の平均継続勤務年数の差異-雇用管理区分${k}（詳細）`, notes: ['男女の平均継続勤務年数の差異-注記（詳細）', '男女の平均継続勤務年数の差異-注記(一覧)'],
    values: [['men', (k) => `男女の平均継続勤務年数の差異-男性${k}（詳細）`, ['年']], ['women', (k) => `男女の平均継続勤務年数の差異-女性${k}（詳細）`, ['年']]],
  }), present({ all: figure(record['正社員の平均継続勤務年数'], ['年']) })));

  // the overtime, both of them the legal overtime and the work on legal holidays together: the average of all the workers in scope, then the figure by group of workers where it differs
  const total = '対象労働者全体の月平均の法定時間外労働時間と法定休日労働時間の合計';
  const overtime = [];
  const hours = figure(record[`${total}-平均残業時間（詳細）`], ['時間']);
  if (hours !== null) overtime.push(present({ scope: label(record[`${total}-範囲（詳細）`]), hours, basis: BASIS_LEGAL, note: noteOf(record[`${total}-注記（詳細）`]) }));
  for (const byGroup of entries(record, {
    scope: (k) => `${OVERTIME_BY_GROUP}-雇用管理区分${wide(k)}`, notes: [`${OVERTIME_BY_GROUP}-注記`],
    values: [['hours', (k) => `${OVERTIME_BY_GROUP}-平均残業時間${wide(k)}`, ['時間']]],
  })) if (!overtime.some((e) => e.scope === byGroup.scope && e.hours === byGroup.hours)) overtime.push({ ...byGroup, basis: BASIS_LEGAL });
  set('overtime', overtime);
  const scheduled = figure(record['月平均所定外労働時間'], ['時間']);
  if (scheduled !== null) set('overtime_scheduled', [{ hours: scheduled }]);

  const leave = [];
  const overall = figure(record['年次有給休暇取得率（全体）-取得率'], ['%']);
  if (overall !== null) leave.push(present({ scope: '全体', percent: overall, note: noteOf(record['年次有給休暇取得率（全体）-注記']) }));
  leave.push(...entries(record, {
    scope: (k) => `年次有給休暇取得率（雇用管理区分）-雇用管理区分${k}（詳細）`, notes: ['年次有給休暇取得率（雇用管理区分）-注記（詳細）', '年次有給休暇取得率（雇用管理区分）-注記(一覧)'],
    values: [['percent', (k) => `年次有給休暇取得率（雇用管理区分）-取得率${k}（詳細）`, ['%']]],
  }));
  set('paid_leave', addToRegular(leave, present({ days: figure(record['正社員の有給休暇取得日数'], ['日']) })));

  set('women_share', entries(record, {
    scope: (k) => `${WOMEN_SHARE}-雇用管理区分${k}（詳細）`, notes: [`${WOMEN_SHARE}-注記（詳細）`, `${WOMEN_SHARE}-注記（一覧）`],
    values: [['percent', (k) => `${WOMEN_SHARE}-女性${k}（詳細）`, ['%'], 100]],
  }));
  set('women_managers', present({ percent: figure(record['管理職に占める女性の割合'], ['%'], 100), women: figure(record['女性管理職人数'], ['人', '名']), total: figure(record['管理職全体人数（男女計）'], ['人', '名']) }));
  set('women_officers', present({ percent: figure(record['役員に占める女性の割合'], ['%'], 100), women: figure(record['女性役員人数'], ['人', '名']), total: figure(record['役員全体人数（男女計）'], ['人', '名']) }));
  const gap = present({
    all: figure(record['男女の賃金の差異-全労働者'], ['%']), regular: figure(record['男女の賃金の差異-うち正規雇用労働者'], ['%']), non_regular: figure(record['男女の賃金の差異-うち非正規雇用労働者'], ['%']),
  });
  if (gap) set('pay_gap', present({ ...gap, period: text(record['男女の賃金の差異-対象期間']), note: noteOf(record['男女の賃金の差異-注釈・説明']) }));
  const age = figure(record['従業員の平均年齢'], ['歳', '年']);
  if (age !== null) set('average_age', { years: age });
  return items;
}

// The certificates, in this order: [name, column of the flag, column of the level (a number), column of the years, column of the note]. A flag is "1:有" or "0:無" (empty: the company has not said).
const CERTIFICATES = [
  ['くるみん', 'くるみん-認定有無', null, null, 'くるみん-認定状況'],
  ['プラチナくるみん', 'プラチナくるみん-認定有無', null, null, 'プラチナくるみん-認定年'],
  ['くるみんプラス', 'くるみんプラス-認定有無'],
  ['プラチナくるみんプラス', 'プラチナくるみんプラス-認定有無'],
  ['トライくるみん', 'トライくるみん-認定有無'],
  ['トライくるみんプラス', 'トライくるみんプラス-認定有無'],
  ['えるぼし', 'えるぼし認定-認定有無', 'えるぼし認定-認定段階'],
  ['プラチナえるぼし', 'プラチナえるぼし認定-認定有無'],
  ['健康経営銘柄', '健康経営銘柄-認定有無', null, '健康経営銘柄-選定年'],
  ['なでしこ銘柄', 'なでしこ銘柄-認定有無', null, 'なでしこ銘柄-選定年'],
  ['ユースエール認定', 'ユースエール認定-認定有無'],
  ['障害者雇用優良中小事業主認定（もにす認定）', 'もにす（障害者雇用優良中小事業主認定表彰）-表彰有無'],
];
const yes = (cell) => typeof cell === 'string' && /^(?:1(?::.*)?|有)$/.test(cell.normalize('NFKC').trim());
function shokubaCertificates(record) {
  const out = [];
  for (const [name, flag, levelKey, yearsKey, noteKey] of CERTIFICATES) {
    if (!yes(record[flag])) continue;
    const level = levelKey ? figure(record[levelKey], []) : null;
    const years = yearsKey && typeof record[yearsKey] === 'string' ? record[yearsKey].normalize('NFKC').split(/[,、\s]+/).filter((year) => /^\d{4}$/.test(year)).map(Number) : [];
    out.push(present({ name, level: level || null, years: years.length ? years : null, note: noteKey ? noteOf(record[noteKey]) : null }));
  }
  return out;
}
// 証券コード: four characters (digits, or digits and a letter since 2024) or five, as the company entered it. The 市場区分 (13, 14, 12, 01, 07, 04) is not carried: what its codes mean is
// written in the field definitions of しょくばらぼ, which nobody has checked, and a reader would guess.
function shokubaSecurities(record) {
  const code = typeof record['証券コード'] === 'string' ? record['証券コード'].normalize('NFKC').trim().toUpperCase() : '';
  return /^[0-9A-Z]{4,5}$/.test(code) ? { code } : null;
}

function shokubaItems(record) {
  const items = shokubaFigures(record);
  const certifications = shokubaCertificates(record);
  if (certifications.length) items.certifications = certifications;
  const securities = shokubaSecurities(record);
  if (securities) items.securities = securities;
  return items;
}
// the day of the file shokuba_raw says the row came from (shokuba_20261007.csv -> 2026-10-07)
const fileDay = (source) => { const m = /(\d{4})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.exec(source ?? ''); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

// ---- the rows ---------------------------------------------------------------------------------------------------------------------------------------------
// -> [{hojin_bango, source, as_of, updated, items}] for every company of `schema` (main, or src when the file is attached to another) that has something from a source, in the order of
// hojin_bango and then of FACT_SOURCES. `db` is read only here. A file without gbiz_raw, shokuba_raw or company_leaders has no facts from them; a section that is not JSON is not read.
// leaders: false does not read company_leaders at all (build-serving.mjs --drop-leaders: the names of persons are not put into a file that is not asked to hold them), and leaves out
// the business summary of a company that names a person (summary-names.mjs): hidden is shown nowhere.
export function deriveCompanyFacts(db, { schema = 'main', leaders = true } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const has = (table) => db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;
  const gbiz = has('gbiz_raw'), shokuba = has('shokuba_raw'), leader = leaders && has('company_leaders');
  const leaderColumns = leader ? new Set(db.prepare('SELECT name FROM pragma_table_info(?, ?)').all('company_leaders', schema).map((c) => c.name)) : new Set();
  const section = (alias, name) => (gbiz ? `LEFT JOIN ${schema}.gbiz_raw ${alias} ON ${alias}.hojin_bango = c.hojin_bango AND ${alias}.section = '${name}'` : '');
  const pick = (on, alias, column, as) => `${on ? `${alias}.${column}` : 'NULL'} AS ${as}`;
  const sql = `SELECT c.hojin_bango AS id, ${pick(gbiz, 'b', 'json', 'basic')}, ${pick(gbiz, 'b', 'as_of', 'basic_as_of')}, ${pick(gbiz, 'w', 'json', 'workplace')}, ${pick(gbiz, 'w', 'as_of', 'workplace_as_of')},
      ${pick(gbiz, 'k', 'json', 'certification')}, ${pick(gbiz, 'k', 'as_of', 'certification_as_of')}, ${pick(shokuba, 's', 'json', 'shokuba')}, ${pick(shokuba, 's', 'source', 'shokuba_source')},
      ${pick(leader, 'l', 'title', 'leader_title')}, ${pick(leader, 'l', 'name', 'leader_name')}, ${pick(leader, 'l', 'as_of', 'leader_as_of')}, ${leader && leaderColumns.has('updated') ? 'l.updated' : 'NULL'} AS leader_updated
    FROM ${schema}.companies c ${section('b', 'basic')} ${section('w', 'workplace')} ${section('k', 'certification')}
    ${shokuba ? `LEFT JOIN ${schema}.shokuba_raw s ON s.hojin_bango = c.hojin_bango` : ''}
    ${leader ? `LEFT JOIN ${schema}.company_leaders l ON l.hojin_bango = c.hojin_bango AND l.role = 'representative'` : ''}
    ORDER BY c.hojin_bango`;
  const removals = readRemovals(db, { schema }); // companies whose representative was taken out on request, and the fingerprints of their texts as they were cleared
  const rows = [];
  for (const r of db.prepare(sql).iterate()) {
    const found = {};
    const basic = parseJson(r.basic)?.['hojin-infos']?.[0];
    if (basic && typeof basic === 'object') {
      // the summary of such a company is shown only while it is the cleared text; a text loaded again may have the name back in it, and the name is not kept to look for
      const vouched = summaryMayBeUsed(removals, r.id, basic.business_summary);
      found.gbiz_basic = { as_of: r.basic_as_of, updated: isoDay(basic.update_date), items: gbizBasicItems(basic, { summary: vouched, hidePersons: !leaders }) };
    }
    const workplace = parseJson(r.workplace)?.['hojin-infos']?.[0]?.workplace_info;
    if (workplace && typeof workplace === 'object') found.gbiz_workplace = { as_of: r.workplace_as_of, updated: null, items: gbizWorkplaceItems(workplace) };
    const certification = parseJson(r.certification)?.['hojin-infos']?.[0]?.certification;
    if (Array.isArray(certification)) found.gbiz_certification = { as_of: r.certification_as_of, updated: null, items: gbizCertificationItems(certification) };
    const record = parseJson(r.shokuba);
    if (record && typeof record === 'object' && !Array.isArray(record)) found.shokuba = { as_of: fileDay(r.shokuba_source), updated: isoDay(text(record['更新日時'])), items: shokubaItems(record) };
    // a figure that both have is shown from しょくばらぼ, which names the group of workers, the period and the note of the company; gBizINFO keeps what しょくばらぼ does not have
    if (found.gbiz_workplace && found.shokuba) for (const id of Object.keys(found.shokuba.items)) delete found.gbiz_workplace.items[id];
    if (text(r.leader_name)) found.leader = { as_of: r.leader_as_of, updated: r.leader_updated, items: { representative: present({ title: text(r.leader_title), name: r.leader_name.trim() }) } };
    for (const source of Object.keys(FACT_SOURCES)) {
      const row = found[source];
      if (row && Object.keys(row.items).length) rows.push({ hojin_bango: r.id, source, as_of: row.as_of ?? null, updated: row.updated ?? null, items: row.items });
    }
  }
  return rows;
}

// -> {rows, companies, bySource: {gbiz_basic, ...}} for rows made by deriveCompanyFacts
export function countCompanyFacts(rows) {
  const bySource = Object.fromEntries(Object.keys(FACT_SOURCES).map((source) => [source, rows.filter((row) => row.source === source).length]));
  return { rows: rows.length, companies: new Set(rows.map((row) => row.hojin_bango)).size, bySource };
}

// Works out the facts of the file and writes the tables (the file must be open for writing), in one transaction. -> countCompanyFacts of the rows
export function writeCompanyFacts(db, { now = () => new Date().toISOString() } = {}) {
  // The tables are dropped and made again, and what is dropped is the pages that hold the names of the representatives. SQLite does not clear a page it frees unless it is told to, and a
  // removal on request (by the operator's pipeline) can only clear what is still in a table: the copy that an earlier run of this step freed would stay in the file.
  db.exec('PRAGMA secure_delete = ON');
  const rows = deriveCompanyFacts(db);
  const counts = countCompanyFacts(rows);
  putCompanyFacts(db, rows, { built_at: now(), rows: counts.rows, companies: counts.companies, ...Object.fromEntries(Object.entries(counts.bySource).map(([source, k]) => [`rows_${source}`, k])) });
  return counts;
}

// ---- the command line ---------------------------------------------------------------------------------------------------------------------------------------
export const USAGE = `usage: node mcp/build-company-facts.mjs --db <file>
  --db <file>   the main database (a step of the operator's pipeline makes it, not in this repository); the tables company_facts and company_facts_meta are made again in it
  --help
Works out what gBizINFO, しょくばらぼ and the representatives (the table company_leaders) say about each company. Exit code: 0 done, 2 usage or error.`;

const n = (x) => Number(x).toLocaleString('en-US');

export async function main(argv, { log = console.log, err = console.error } = {}) {
  let db = null;
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: { db: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required (there is no default)');
    const path = resolve(values.db);
    if (!existsSync(path)) throw new Error(`cannot open ${path}: it does not exist (this step writes tables into a database that is there; a step of the operator's pipeline makes it, not in this repository)`);
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path, { timeout: 30_000 });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (tables.has(SERVING_TABLE)) throw new Error(`${path} is a serving file (it has ${SERVING_TABLE}): its facts are made with it, by mcp/build-serving.mjs. Give this step the main file`);
    if (!tables.has('companies')) throw new Error(`${path} has no table companies (a step of the operator's pipeline makes it, not in this repository)`);
    const counts = writeCompanyFacts(db);
    const companies = db.prepare('SELECT count(*) AS n FROM companies').get().n;
    log(`company_facts: ${n(counts.rows)} rows for ${n(counts.companies)} of the ${n(companies)} companies (${Object.entries(counts.bySource).map(([source, k]) => `${source} ${n(k)}`).join(', ')})`);
    return 0;
  } catch (e) {
    err(`build-company-facts: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  } finally {
    try { db?.close(); } catch { /* nothing to undo */ }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
