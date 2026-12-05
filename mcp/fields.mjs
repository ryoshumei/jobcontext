// What the server knows of a posting beyond its text: the fields of the table job_fields (the field build and the extraction make it, steps of the operator's pipeline; one row per posting, keyed like jobs) and the conditions on
// them that narrow a search. Today that is the employment types of a posting and whether it offers nothing but part-time work. This is the one place to read before adding
// another field (salary, language, visa, location, remote: later columns of job_fields).
//
// A CONDITION is one test on the fields of a posting, written once and used by every way a posting is found or read:
//   sql(outer, bind)   a SQL condition that is true for the postings that pass, for a statement in which `outer` names the jobs table (an alias, or `jobs`); every value is
//                      given to bind(value), which returns the placeholder to splice in. Fixed text and placeholders only: nothing a model wrote is ever SQL. It looks the
//                      posting up in job_fields, which is cheap for a few candidates: the paths that work without the search index and the statistics at start ask it.
//   bulk(bind, outer)  the same test for a statement that looks at every posting of `jobs` (the `where` of the vector search; `outer` is the name of the table in that statement, jobs unless it is aliased): the postings that pass (or fail) are listed once
//                      and each row of jobs is only looked for in that list, which costs half of looking every posting up (35 ms against 70 for 113,000).
//   inBulk             (some conditions) the bulk form is the cheaper one for a statement that lists or counts every match, and store.mjs uses it there (liveWhere, countEach). Measured on the 128,000 postings of the
//                      serving file 2026-10-27a-restricted, one condition at a time: the conditions on the extracted fields take 17 to 33 ms in bulk against 39 to 56 ms as lookups; the employment types, the
//                      prefectures and the types of the companies are in between (a rare value is faster in bulk, a common one and every "not stated" slower), and a test on the text of the place is as slow in both.
//   index              how the search index is asked, so that no posting is read for this: {any: [tokens]} (the posting has one of them) or {none: [tokens]} (it has none).
//                      The tokens are made when the index is built (fold.mjs metaTokens).
//   accepts(row)       the same test on a posting that has been read (its employment_types and part_time_only come with it, store.mjs). Every posting that is shown is tested
//                      once more with this, whatever found it: the table is the truth, an index or a vector set may be a little older.
//
// To add a field: its columns to FIELD_COLUMNS (a file that lacks them is then served without job_fields, and the server says so), its condition below (its argument in
// tools.mjs fieldArguments, its value in summary() and get_job), its tokens in fold.mjs metaTokens and build-index.mjs (with a new FORMAT there: an index made before has not got
// them), and its columns in fieldsFingerprint (search-index.mjs), which tells a server that the index no longer fits the table. A condition that cannot be a token (a range
// of salaries, say) is not supported by the index path yet: indexParts refuses it, so that no filter is ever silently dropped; store.mjs fromIndex would have to join the rows.
import { EMPLOYMENT_TYPES } from '../fields/employment.mjs';
import { ToolError } from './errors.mjs';
import { LANGUAGE_STATUS, LLM_COLUMNS, MAX_FIXED_OVERTIME_HOURS, REMOTE, SALARY_PERIODS, WORK_AUTH } from '../fields/llm-columns.mjs';
import { employmentToken, fold, PART_TIME_ONLY_TOKEN } from './fold.mjs';
import { NAMES as PREFECTURE_NAMES, PREFECTURES, prefectureName } from './prefectures.mjs';

export { EMPLOYMENT_TYPES };
export const FIELDS_TABLE = 'job_fields';
export const FIELD_COLUMNS = ['employment_types', 'part_time_only']; // what the server reads of the table, beside its key (hojin_bango, final_url)

// -> the employment types a job_fields row says, in the order of EMPLOYMENT_TYPES; [] for a posting that does not say, and for anything that is not a JSON list of types
export function typesOf(value) {
  if (typeof value !== 'string' || value === '') return [];
  let parsed;
  try { parsed = JSON.parse(value); } catch { return []; }
  return Array.isArray(parsed) ? EMPLOYMENT_TYPES.filter((type) => parsed.includes(type)) : [];
}

// -> {available, reason}: does the file have the table with the columns the server reads?
export function fieldsInfo(db) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(FIELDS_TABLE).map((c) => c.name);
  if (!columns.length) return { available: false, reason: `the file has no table ${FIELDS_TABLE}` };
  const lacking = ['hojin_bango', 'final_url', ...FIELD_COLUMNS].filter((c) => !columns.includes(c));
  return lacking.length ? { available: false, reason: `table ${FIELDS_TABLE} has no column ${lacking.join(', ')}` } : { available: true, reason: null };
}

const KEY = (outer) => `f.hojin_bango = ${outer}.hojin_bango AND f.final_url = ${outer}.final_url`;
// the rowids of the postings of jobs whose job_fields row satisfies `test` (a condition on f), listed in one pass over job_fields
const ROWIDS = (test) => `SELECT j2.rowid FROM ${FIELDS_TABLE} f JOIN jobs j2 ON j2.hojin_bango = f.hojin_bango AND j2.final_url = f.final_url WHERE ${test}`;
// does a row of job_fields say what a posting offers? (the ones that do not are those that include_unstated adds to a condition on employment)
const SAYS_TYPES = 'CASE WHEN json_valid(f.employment_types) THEN json_array_length(f.employment_types) ELSE 0 END > 0';
const TYPE_TEST = (list) => `CASE WHEN json_valid(f.employment_types) THEN EXISTS (SELECT 1 FROM json_each(f.employment_types) WHERE value IN (${list})) ELSE 0 END`;

// Postings that offer something besides part-time work, or do not say: the ones the operator keeps in (--part-time-only hide, the default)
export const notPartTimeOnly = Object.freeze({
  name: 'not part-time only',
  sql: (outer) => `NOT EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND f.part_time_only = 1)`,
  bulk: (_bind, outer = 'jobs') => `${outer}.rowid NOT IN (${ROWIDS('f.part_time_only = 1')})`,
  index: Object.freeze({ none: Object.freeze([PART_TIME_ONLY_TOKEN]) }),
  accepts: (row) => Number(row.part_time_only) !== 1,
});

// Postings that offer at least one of `types` (a posting that does not say offers none; with includeUnstated those that do not say pass as well). A posting that offers part-time
// work and something else is one of those that offer part_time, also where part-time-only postings are hidden.
export function offersAny(types, { includeUnstated = false } = {}) {
  const wanted = [...new Set(types)];
  if (!wanted.length || wanted.some((type) => !EMPLOYMENT_TYPES.includes(type))) throw new RangeError(`employment is a list of ${EMPLOYMENT_TYPES.join(', ')}`);
  const name = `offers ${wanted.join(' or ')}`;
  if (includeUnstated) {
    return Object.freeze({
      name: `${name} or says nothing`,
      sql: (outer, bind) => `NOT EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${SAYS_TYPES} AND NOT ${TYPE_TEST(wanted.map((type) => bind(type)).join(', '))})`,
      bulk: (bind, outer = 'jobs') => `${outer}.rowid NOT IN (${ROWIDS(`${SAYS_TYPES} AND NOT ${TYPE_TEST(wanted.map((type) => bind(type)).join(', '))}`)})`,
      index: null, // "or says nothing" is not a token
      accepts: (row) => { const have = typesOf(row.employment_types); return !have.length || have.some((type) => wanted.includes(type)); },
    });
  }
  return Object.freeze({
    name,
    sql: (outer, bind) => `EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${TYPE_TEST(wanted.map((type) => bind(type)).join(', '))})`,
    bulk: (bind, outer = 'jobs') => `${outer}.rowid IN (${ROWIDS(TYPE_TEST(wanted.map((type) => bind(type)).join(', ')))})`,
    index: Object.freeze({ any: Object.freeze(wanted.map(employmentToken)) }),
    accepts: (row) => typesOf(row.employment_types).some((type) => wanted.includes(type)),
  });
}

// The postings that do not say what they offer (no known type in their list: what typesOf reads, and so what the results show): what a condition on employment leaves out by default, and include_unstated
// adds (notStating: 'employment' in conditionsOf)
const KNOWN_TYPES = EMPLOYMENT_TYPES.map((type) => `'${type}'`).join(', '); // our own constants
export const saysNoEmploymentType = Object.freeze({
  name: 'employment not stated',
  sql: (outer) => `NOT EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${TYPE_TEST(KNOWN_TYPES)})`,
  bulk: (_bind, outer = 'jobs') => `${outer}.rowid NOT IN (${ROWIDS(TYPE_TEST(KNOWN_TYPES))})`,
  index: null,
  accepts: (row) => !typesOf(row.employment_types).length,
});

// ---- the extracted fields (Layer 4: the extraction, a step of the operator's pipeline, writes them to job_fields) ---------------------------------------------------------
// A model read these out of the text of single-posting pages (not part-time only, not ai_restricted): a posting not looked at has NULL in every column, and one that was looked at
// has NULL or 'unspecified' where its text says nothing. A condition on one of them passes the postings that STATE the field and match; with includeUnstated also those that do not
// state it (no row, not looked at, said nothing); the years of experience always do (UNSTATED_PASSES below). A condition is written once here as `stated` and `match` (SQL on f, and the same on a row read) and becomes the three forms of a
// condition above; the index holds no token of them, so they are asked in SQL: store.mjs joins them to the search (measured at 113,588 postings: under 150 ms).
// The extraction has had columns added since its first version. A file made before them is served all the same: those columns are not required (layer4Info), and the conditions on
// them are left out of the tools when the file has not got them.
export const EXPERIENCE_COLUMN = 'required_experience_years'; // INTEGER: the years of experience that are a must (0: the posting says none is needed), NULL: not stated
export const ENGAGEMENT_COLUMN = 'engagement'; // TEXT: who the work is done for, ENGAGEMENT_CHOICES or 'unspecified', NULL: not extracted
export const OPTIONAL_COLUMNS = [EXPERIENCE_COLUMN, ENGAGEMENT_COLUMN];
// Columns that came later and are shown (SHOWN_COLUMNS): the field build writes them by rules, for every posting whose text it read. The average overtime that the posting STATES, in whole
// hours (a range gives its upper end), apart from the fixed overtime the pay includes: 0 when the posting says there is none (a hedge, ほぼなし, is no statement), NULL when it says nothing; and its scope,
// 'company' when the figure is the average of the whole company (全社平均), NULL otherwise. The average is also asked, by the condition average_overtime {max_hours} (the tools offer it only where the file has the SCOPE column, which came with
// the rule that a hedge is no statement: before it a hedge is a 0, and max_hours 0 would return it). A file made before them is served all the same: the results then have no average_overtime_hours (or no scope), and nothing else is missing.
export const OVERTIME_COLUMN = 'monthly_overtime_hours';
export const OVERTIME_SCOPE_COLUMN = 'monthly_overtime_scope';
export const SHOWN_COLUMNS = [OVERTIME_COLUMN, OVERTIME_SCOPE_COLUMN];
export const LAYER4_COLUMNS = LLM_COLUMNS.map(([name]) => name).filter((name) => !OPTIONAL_COLUMNS.includes(name));
export const ENGAGEMENT_CHOICES = ['in_house', 'client_site', 'client_project'];
export const MAX_REQUIRED_YEARS = 50;
export const SALARY_BASES = ['min', 'max']; // which end of the stated range must reach the amount asked for; min is the default
export const SALARY_UNITS = SALARY_PERIODS.filter((period) => period !== 'unspecified');
export const LANGUAGE_CHOICES = LANGUAGE_STATUS.filter((status) => status !== 'unspecified');
export const REMOTE_CHOICES = REMOTE.filter((choice) => choice !== 'unspecified');
export { MAX_FIXED_OVERTIME_HOURS };
export const MAX_SALARY_ALTERNATIVES = 4;
const AUTH_STATED = WORK_AUTH.filter((value) => value !== 'unspecified');

// -> {available, reason, optional, shown, provenance}: does job_fields have every column the extraction writes, which of the columns that came later does it have besides (optional: the ones
// that carry conditions, OPTIONAL_COLUMNS; shown: the ones that are only shown, SHOWN_COLUMNS), and does it say when a posting was processed (llm_at)? A posting that was processed has llm_at; without that column the enum columns tell the same (a processed posting has
// 'unspecified' where its page says nothing, a posting nobody processed has NULL).
export function layer4Info(db) {
  const have = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(FIELDS_TABLE).map((c) => c.name));
  if (!have.size) return { available: false, reason: `the file has no table ${FIELDS_TABLE}`, optional: [], shown: [], provenance: false };
  const lacking = LAYER4_COLUMNS.filter((column) => !have.has(column));
  return lacking.length ? { available: false, reason: `table ${FIELDS_TABLE} has no column ${lacking.join(', ')}`, optional: [], shown: [], provenance: false } : { available: true, reason: null, optional: OPTIONAL_COLUMNS.filter((column) => have.has(column)), shown: SHOWN_COLUMNS.filter((column) => have.has(column)), provenance: have.has('llm_at') };
}
// the column that says a posting was processed, and the same on a row that was read
export const processedColumn = (layer4) => (layer4.provenance ? 'llm_at' : 'salary_period');
export const wasProcessed = (layer4, row) => row[processedColumn(layer4)] != null;

// does `text`, folded as the search folds, contain the folded `term`? (registered in SQLite as folded_has, for the location condition)
export const foldedHas = (text, term) => (typeof text === 'string' && fold(text).includes(term) ? 1 : 0);

const quote = (values) => values.map((v) => `'${v}'`).join(', '); // our own constants only, never a value of a call
const choose = (name, values, allowed) => {
  if (!Array.isArray(values) || !values.length || values.some((v) => !allowed.includes(v))) throw new RangeError(`${name} is a list of ${allowed.join(', ')}`);
  return [...new Set(values)];
};
const whole = (name, value, low, high) => {
  if (!Number.isInteger(value) || value < low || value > high) throw new RangeError(`${name} is a whole number from ${low} to ${high}`);
  return value;
};
const language = (column, name) => (values) => {
  const wanted = choose(name, values, LANGUAGE_CHOICES);
  return {
    stated: () => `f.${column} IN (${quote(LANGUAGE_CHOICES)})`,
    match: (bind) => `f.${column} IN (${wanted.map((v) => bind(v)).join(', ')})`,
    rowStated: (row) => LANGUAGE_CHOICES.includes(row[column]),
    rowMatch: (row) => wanted.includes(row[column]),
  };
};
// name -> (value) => {stated(), match(bind), rowStated(row), rowMatch(row)}
const MAKERS = {
  location(value) {
    // folded like the search; control characters (NUL above all: SQLite cuts a text at it, and the term would be empty there) and lone surrogates are no part of a place name and are
    // taken away, then the blanks at both ends. What is left must be 1 to 60 characters: a tool error says what to change.
    const term = fold(typeof value === 'string' ? value : '').replace(/[\p{Cc}\p{Cs}]/gu, '').trim();
    if (!term) throw new ToolError('The location has no characters left once control characters and blanks are taken away. Give a place name such as 東京, 大阪市 or 神奈川県.');
    if (term.length > 60) throw new ToolError(`The location is ${term.length} characters long once folded (㍿ is 株式会社, four characters); at most 60 are accepted. Give the distinctive part of the place name.`);
    return {
      stated: () => "f.work_location IS NOT NULL AND f.work_location <> ''",
      match: (bind) => `folded_has(f.work_location, ${bind(term)}) = 1`,
      rowStated: (row) => typeof row.work_location === 'string' && row.work_location !== '',
      rowMatch: (row) => foldedHas(row.work_location, term) === 1,
    };
  },
  // One {at_least, period, basis} or up to MAX_SALARY_ALTERNATIVES of them (any one may hold: "5,000,000 a year or 350,000 a month"). Each is compared within its own period only. The
  // basis says which end of the stated range must reach `at_least`: min (the default: at_least reads as a floor) the bottom, max the top; where only one figure is stated it is both.
  salary(value) {
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || list.length > MAX_SALARY_ALTERNATIVES) throw new RangeError(`salary is one {at_least, period, basis} or a list of 1 to ${MAX_SALARY_ALTERNATIVES} of them`);
    const alternatives = list.map((one) => ({
      period: choose('salary.period', [one?.period], SALARY_UNITS)[0],
      atLeast: whole('salary.at_least', one?.at_least, 1, 1_000_000_000),
      basis: choose('salary.basis', [one?.basis === undefined ? 'min' : one.basis], SALARY_BASES)[0],
    }));
    const figure = (basis) => (basis === 'min' ? 'COALESCE(f.salary_min_jpy, f.salary_max_jpy)' : 'COALESCE(f.salary_max_jpy, f.salary_min_jpy)');
    const rowFigure = (basis, row) => (basis === 'min' ? row.salary_min_jpy ?? row.salary_max_jpy : row.salary_max_jpy ?? row.salary_min_jpy);
    return {
      applied: { salary: alternatives.map(({ atLeast, period, basis }) => ({ at_least: atLeast, period, basis })) }, // how it was read, which the answer tells
      stated: () => `f.salary_period IN (${quote(SALARY_UNITS)})`,
      match: (bind) => `(${alternatives.map((a) => `(f.salary_period = ${bind(a.period)} AND COALESCE(${figure(a.basis)} >= ${bind(a.atLeast)}, 0))`).join(' OR ')})`,
      rowStated: (row) => SALARY_UNITS.includes(row.salary_period),
      rowMatch: (row) => alternatives.some((a) => row.salary_period === a.period && rowFigure(a.basis, row) >= a.atLeast),
    };
  },
  japanese: language('ja_requirement', 'japanese'),
  english: language('en_requirement', 'english'),
  remote(values) {
    const wanted = choose('remote', values, REMOTE_CHOICES);
    return {
      stated: () => `f.remote IN (${quote(REMOTE_CHOICES)})`,
      match: (bind) => `f.remote IN (${wanted.map((v) => bind(v)).join(', ')})`,
      rowStated: (row) => REMOTE_CHOICES.includes(row.remote),
      rowMatch: (row) => wanted.includes(row.remote),
    };
  },
  visa(value) {
    if (value !== true) throw new RangeError('visa is true (visa sponsorship stated)');
    return {
      stated: () => `f.work_auth IN (${quote(AUTH_STATED)})`,
      match: () => "f.work_auth = 'visa_provided'",
      rowStated: (row) => AUTH_STATED.includes(row.work_auth),
      rowMatch: (row) => row.work_auth === 'visa_provided',
    };
  },
  // the years of experience a posting requires as a must: at most max_years (0 is "explicitly none needed", a posting that says nothing has NULL). max_years leaves out the postings that state more, and is
  // for a user who asks for that (the guidance of 2026-10-24). years is the years the user has: it makes no condition (null) and leaves nothing out; the tools show each posting's experience_gap against it (yearsNamed)
  experience(value) {
    if (value?.years !== undefined) whole('experience.years', value.years, 0, MAX_REQUIRED_YEARS);
    if (value?.max_years === undefined) {
      if (value?.years === undefined) throw new RangeError('experience is {years: N} (the years the user has), {max_years: N} (leave out the postings that state more) or both');
      return null;
    }
    const years = whole('experience.max_years', value.max_years, 0, MAX_REQUIRED_YEARS);
    return {
      stated: () => `f.${EXPERIENCE_COLUMN} IS NOT NULL`,
      match: (bind) => `f.${EXPERIENCE_COLUMN} <= ${bind(years)}`,
      rowStated: (row) => Number.isInteger(row[EXPERIENCE_COLUMN]),
      rowMatch: (row) => row[EXPERIENCE_COLUMN] <= years,
    };
  },
  // who the work is done for, as the posting itself states it: any of ENGAGEMENT_CHOICES ('unspecified' and NULL state nothing)
  engagement(values) {
    const wanted = choose('engagement', values, ENGAGEMENT_CHOICES);
    return {
      stated: () => `f.${ENGAGEMENT_COLUMN} IN (${quote(ENGAGEMENT_CHOICES)})`,
      match: (bind) => `f.${ENGAGEMENT_COLUMN} IN (${wanted.map((v) => bind(v)).join(', ')})`,
      rowStated: (row) => ENGAGEMENT_CHOICES.includes(row[ENGAGEMENT_COLUMN]),
      rowMatch: (row) => wanted.includes(row[ENGAGEMENT_COLUMN]),
    };
  },
  // the average overtime a posting states, hours a month (job_fields.monthly_overtime_hours, read by rules): at most max_hours; 0 is a posting that says there is none, NULL one that states no average
  // (a hedge, ほぼなし or 少なめ, is not a statement); a company-wide average counts, and is marked in the results (extractedOf)
  average_overtime(value) {
    const hours = whole('average_overtime.max_hours', value?.max_hours, 0, MAX_FIXED_OVERTIME_HOURS);
    return {
      stated: () => `f.${OVERTIME_COLUMN} IS NOT NULL`,
      match: (bind) => `f.${OVERTIME_COLUMN} <= ${bind(hours)}`,
      rowStated: (row) => Number.isInteger(row[OVERTIME_COLUMN]),
      rowMatch: (row) => row[OVERTIME_COLUMN] <= hours,
    };
  },
  // fixed overtime in hours a month: 0 is "explicitly none", a posting that says nothing has NULL
  overtime(value) {
    const hours = whole('overtime.max_hours', value?.max_hours, 0, MAX_FIXED_OVERTIME_HOURS);
    return {
      stated: () => 'f.fixed_overtime_hours IS NOT NULL',
      match: (bind) => `f.fixed_overtime_hours <= ${bind(hours)}`,
      rowStated: (row) => Number.isInteger(row.fixed_overtime_hours),
      rowMatch: (row) => row.fixed_overtime_hours <= hours,
    };
  },
};
export const LAYER4_CONDITIONS = Object.keys(MAKERS);

// The conditions that let a posting through which does not state the field, whatever include_unstated says. The years of experience are a soft criterion: a posting that states none
// has no hard barrier, so an experience condition leaves out only the postings that state more years than were asked for. Every result says whether the years were stated
// (tools.mjs: extracted.experience_years, or experience_not_stated), so that the model can tell the user which of the postings it was shown only passed because they say nothing.
const UNSTATED_PASSES = new Set(['experience']);
// ... and, by default, what an employer asks of an applicant in languages (the guidance of 2026-10-24: recall first): a posting that says nothing about Japanese or English is not left out for saying nothing, because "the
// AI cannot judge what it never sees" and one posting more is better than one fewer. include_unstated: false asks for the strict reading (only the postings that state the field and match); include_unstated: true is
// lenient for every condition, as it always was. The results show what a posting states (extracted.japanese ...) and the answer counts the postings that state nothing (not_stated, with included: true for these),
// so the model can tell the user which postings only passed because they say nothing.
// The owner (2026-10-28) took two things out of that: visa (sponsorship needed) is strict by default, and so is japanese when the call asks for not_required, the user who cannot work in Japanese (a posting
// that says nothing about Japanese is not shown to them as a fit; any other level of japanese stays lenient, and so does english).
// THE RULE IS TWO CONSTANTS. LENIENT_BY_DEFAULT: the conditions that let a posting that states nothing through (take a name out to make that condition strict; [] makes all of them strict). STRICT_WHEN_ASKED: for a
// condition in that list, the values that make a call strict all the same (a call that has one of them among the values it asks). The behaviour, the `included: true` of the answer's not_stated, the sentences of the
// listing and the sentences of the guide all follow these two (tools.mjs builds them with lenient-text.mjs); what is left to change is the pins of the tests that hold the default (lenient-text.test.mjs shows the
// sentences of other rules) and the documents.
export const LENIENT_BY_DEFAULT = Object.freeze(['japanese', 'english']);
export const STRICT_WHEN_ASKED = Object.freeze({ japanese: Object.freeze(['not_required']) });
const UNSTATED_PASSES_BY_DEFAULT = new Set(LENIENT_BY_DEFAULT);
const asksStrict = (name, asked) => (STRICT_WHEN_ASKED[name] ?? []).some((value) => (Array.isArray(asked) ? asked.includes(value) : asked === value));
// does a condition, as the call asks it (`asked`: the values of the filter), let a posting that states nothing through when include_unstated is not said?
export const passesUnstatedByDefault = (name, asked) => UNSTATED_PASSES_BY_DEFAULT.has(name) && !asksStrict(name, asked);
// The conditions of a call that leave out, by default, the postings that state nothing for the field, and so have a count of them (filter_jobs not_stated): employment, the prefecture, the type of
// the company, and the extracted fields but the years of experience (which let such postings through). exclude_company_type and new_grad leave out nothing for stating nothing.
export const NOT_STATED_FIELDS = Object.freeze(['employment', 'prefecture', 'company_type', ...LAYER4_CONDITIONS.filter((name) => !UNSTATED_PASSES.has(name))]);

// -> the conditions of `filter` ({location, salary, japanese, english, remote, visa, overtime, experience, engagement, prefecture}; what is not there is not asked), each one a condition
// as above. `applied`, where a condition has it, is how the call was read, for the answer to tell (the basis of a salary).
// notStating names one of the conditions of the filter that is in it (the extracted fields, prefecture, company_type): it is then replaced by "the posting does not state that field" (no row,
// not looked at, said nothing), whatever was asked of it, and the others are as they would be. That counts what a default leaves out: the postings that match everything else but state no pay.
// flags: the file has the flags (flags.mjs): new_grad can be asked for. (max_years: 0 used to leave out the postings that ask for experience too; since the guidance of 2026-10-24 asks_experience is a fact of the result and never a cut.)
// estimates: the file has the estimate of the place (job_fields.estimated_prefecture): include_unstated adds a posting that names no place to the prefectures it is estimated in.
export function layer4Conditions(filter = {}, { includeUnstated, notStating, flags = false, estimates = false } = {}) {
  if (notStating !== undefined && (![...LAYER4_CONDITIONS, 'prefecture', 'company_type'].includes(notStating) || filter[notStating] === undefined)) throw new RangeError(`notStating is the name of a condition of the filter that is in it (${[...LAYER4_CONDITIONS, 'prefecture', 'company_type'].join(', ')})`);
  return Object.entries(filter).filter(([, value]) => value !== undefined).map(([name, value]) => {
    if (name === 'prefecture') return name === notStating ? prefectureNotStated(value, { estimates }) : prefectureCondition(value, { includeUnstated, estimates });
    if (name === 'company_type' || name === 'exclude_company_type') return name === notStating ? companyTypeNotStated(value) : companyTypeCondition(name, value, { includeUnstated });
    if (name === 'new_grad') {
      if (value !== true) throw new RangeError('new_grad is true (only postings aimed at new graduates)');
      if (!flags) throw new RangeError('new_grad needs the flags, which this file has not got');
      return newGradCondition();
    }
    const make = MAKERS[name];
    if (!make) throw new RangeError(`${name} is not a condition of the extracted fields`);
    const made = make(value);
    if (made === null) return null; // it names something that is no condition (experience: {years}: the years the user has, for the gap in the results)
    const { stated, match, rowStated, rowMatch, applied } = made;
    if (name === notStating) {
      return Object.freeze({
        name: `${name} not stated`,
        sql: (outer) => `NOT EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${stated()})`,
        bulk: (_bind, outer = 'jobs') => `${outer}.rowid NOT IN (${ROWIDS(stated())})`,
        inBulk: name !== 'location',
        index: null,
        accepts: (row) => !rowStated(row),
      });
    }
    const lenient = includeUnstated === true || UNSTATED_PASSES.has(name) || (includeUnstated === undefined && passesUnstatedByDefault(name, value)); // does a posting that does not state the field pass?
    const condition = Object.freeze({
      ...(applied ? { applied } : {}),
      name: `${name}${lenient ? ' or unstated' : ''}`,
      sql: (outer, bind) => (lenient
        ? `NOT EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${stated()} AND NOT COALESCE(${match(bind)}, 0))`
        : `EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND ${stated()} AND ${match(bind)})`),
      bulk: (bind, outer = 'jobs') => (lenient
        ? `${outer}.rowid NOT IN (${ROWIDS(`${stated()} AND NOT COALESCE(${match(bind)}, 0)`)})`
        : `${outer}.rowid IN (${ROWIDS(`${stated()} AND ${match(bind)}`)})`),
      inBulk: name !== 'location', // see the header: the list of the postings that pass is cheaper than the lookup for each posting, except where the test is a function of the text (folded_has)
      index: null,
      accepts: (row) => (lenient ? !(rowStated(row) && !rowMatch(row)) : rowStated(row) && rowMatch(row)),
    });
    return condition;
  }).filter((condition) => condition !== null);
}

// the years of experience the user has, as a call names them (experience: {years} or {max_years}), or undefined: what the results compare each posting's must-have years with (experience_gap)
export const yearsNamed = (experience) => (Number.isInteger(experience?.years) ? experience.years : Number.isInteger(experience?.max_years) ? experience.max_years : undefined);

// ---- the flags (flags.mjs): who the title is aimed at, and whether a posting that states no years asks for experience ------------------------------------------------------------
// The table job_flags is sparse (a row for a posting that has a flag). new_grad: true keeps the postings aimed at new graduates. asks_experience is a fact of the result and nothing more
// (the guidance of 2026-10-24): the postings that state no years pass the experience condition, whether or not their text asks for experience, because a posting is not left out on an inference.
const FLAGS = 'job_flags'; // flags.mjs FLAGS_TABLE (a test holds the two together)
const FLAGGED = (outer) => `g.hojin_bango = ${outer}.hojin_bango AND g.final_url = ${outer}.final_url`;

function newGradCondition() {
  return Object.freeze({
    name: 'new_grad',
    sql: (outer) => `EXISTS (SELECT 1 FROM ${FLAGS} g WHERE ${FLAGGED(outer)} AND g.new_grad IS NOT NULL)`,
    bulk: (_bind, outer = 'jobs') => `${outer}.rowid IN (SELECT j2.rowid FROM ${FLAGS} g JOIN jobs j2 ON j2.hojin_bango = g.hojin_bango AND j2.final_url = g.final_url WHERE g.new_grad IS NOT NULL)`,
    index: null,
    accepts: (row) => row.new_grad != null,
  });
}

// -> the stated extracted fields of a row read, compact, or undefined when it states none (a model read them out of the text: usually right, not always)
export function extractedOf(row) {
  const out = {};
  if (typeof row.work_location === 'string' && row.work_location !== '') out.location = row.work_location;
  if (SALARY_UNITS.includes(row.salary_period)) {
    out.salary = { ...(row.salary_min_jpy != null && { min: row.salary_min_jpy }), ...(row.salary_max_jpy != null && { max: row.salary_max_jpy }), period: row.salary_period };
  }
  if (Number.isInteger(row.fixed_overtime_hours)) out.overtime_hours = row.fixed_overtime_hours;
  if (Number.isInteger(row[OVERTIME_COLUMN])) out.average_overtime_hours = row[OVERTIME_COLUMN]; // the overtime that is worked, not the hours the pay includes
  if (Number.isInteger(row[OVERTIME_COLUMN]) && row[OVERTIME_SCOPE_COLUMN] === 'company') out.average_overtime_scope = 'company'; // ... and the figure is the average of the whole company, not of the job
  for (const [key, status, level] of [['japanese', row.ja_requirement, row.ja_level], ['english', row.en_requirement, row.en_level]]) {
    if (LANGUAGE_CHOICES.includes(status)) out[key] = level ? `${status} (${level})` : status;
  }
  if (AUTH_STATED.includes(row.work_auth)) out.work_authorization = row.work_auth;
  if (REMOTE_CHOICES.includes(row.remote)) out.remote = row.remote;
  if (Number.isInteger(row.onsite_days_per_week)) out.office_days = row.onsite_days_per_week;
  if (Number.isInteger(row[EXPERIENCE_COLUMN])) out.experience_years = row[EXPERIENCE_COLUMN];
  if (ENGAGEMENT_CHOICES.includes(row[ENGAGEMENT_COLUMN])) out.engagement = row[ENGAGEMENT_COLUMN];
  return Object.keys(out).length ? out : undefined;
}

// ---- the prefecture: the normalised place ------------------------------------------------------------------------------------------------------------------------------------
// The field build writes, for every posting it looked at, job_fields.prefectures (a JSON list of canonical names: [] when it looked and found none, NULL when it did not look),
// job_fields.location_scope (a JSON list of flags) and the table job_prefectures, a row for each posting and prefecture with the primary key on all three. The condition asks the
// table (a lookup of the key); a posting that has been read is tested on its prefectures column. Like the extracted fields it has no token in the search index.
//   - a posting is IN a prefecture when it names it. A nationwide, remote or place-less posting names no prefecture, so it is found only with include_unstated; one that names some and
//     is also nationwide is in the ones it names only.
//   - include_unstated lets through the postings that name none (no row, not looked at, none found, nationwide, remote), never one that names another prefecture or is overseas.
// Two columns came later (the field build; retrieval pilot 2026-10-21):
//   - location_source says where the places came from; 'text' is the workplace section of the text of the posting, read by rules, which counts as a stated place and is shown as place_from;
//   - estimated_prefecture is the prefecture of the head office of the company, for a posting that names no prefecture and no flag: an ESTIMATE (right for about two in three), never a place.
//     With it, include_unstated no longer adds such a posting to every prefecture: it adds it to the prefecture it is estimated in only (a posting that has none is still added to all).
//     A file without the column is served as before.
export const PLACES_TABLE = 'job_prefectures';
export const PLACE_COLUMNS = ['prefectures', 'location_scope']; // of job_fields
export const PLACE_LATER_COLUMNS = ['location_source', 'estimated_prefecture']; // ... the ones that came later
export const LOCATION_SCOPES = ['overseas', 'nationwide', 'remote'];

// -> {available, reason, source, estimates}: does the file have the columns, the table, and a primary key that makes the lookup of one posting a seek? source: and the column that says
// where a place came from; estimates: and the column of the head office as an estimate
export function placesInfo(db) {
  const columnsOf = (table) => db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
  const no = (reason) => ({ available: false, reason, source: false, estimates: false });
  const fieldColumns = columnsOf(FIELDS_TABLE);
  if (!fieldColumns.length) return no(`the file has no table ${FIELDS_TABLE}`);
  const lacking = PLACE_COLUMNS.filter((column) => !fieldColumns.includes(column));
  if (lacking.length) return no(`table ${FIELDS_TABLE} has no column ${lacking.join(', ')}`);
  const placeColumns = columnsOf(PLACES_TABLE);
  if (!placeColumns.length) return no(`the file has no table ${PLACES_TABLE}`);
  const missing = ['hojin_bango', 'final_url', 'prefecture'].filter((column) => !placeColumns.includes(column));
  if (missing.length) return no(`table ${PLACES_TABLE} has no column ${missing.join(', ')}`);
  const seeks = db.prepare('SELECT name FROM pragma_index_list(?)').all(PLACES_TABLE).some(({ name }) => {
    const leading = db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno LIMIT 2').all(name).map((c) => c.name);
    return leading[0] === 'hojin_bango' && leading[1] === 'final_url';
  });
  return seeks
    ? { available: true, reason: null, source: fieldColumns.includes('location_source'), estimates: fieldColumns.includes('estimated_prefecture') }
    : no(`table ${PLACES_TABLE} has no index on (hojin_bango, final_url, prefecture): looking a posting up would read the whole table`);
}

const listOf = (value, known) => {
  if (typeof value !== 'string' || value === '') return [];
  let parsed;
  try { parsed = JSON.parse(value); } catch { return []; }
  return Array.isArray(parsed) ? known.filter((name) => parsed.includes(name)) : [];
};
// -> the canonical prefectures a job_fields.prefectures says, north to south, and the flags a location_scope says; [] for NULL and for anything that is not a JSON list
export const prefecturesOf = (value) => listOf(value, PREFECTURE_NAMES);
export const scopeOf = (value) => listOf(value, LOCATION_SCOPES);

const AT = (outer) => `p.hojin_bango = ${outer}.hojin_bango AND p.final_url = ${outer}.final_url`;
const inAny = (outer, bind, names) => `EXISTS (SELECT 1 FROM ${PLACES_TABLE} p WHERE ${AT(outer)} AND p.prefecture IN (${names.map((name) => bind(name)).join(', ')}))`;
const namesPlace = (outer) => `(EXISTS (SELECT 1 FROM ${PLACES_TABLE} p WHERE ${AT(outer)}) OR EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND instr(f.location_scope, 'overseas') > 0))`;

// the prefectures asked for, as the canonical names (the names as the model writes them: with or without the suffix, or in English; a ToolError says which is none)
function wantedPrefectures(given) {
  if (!Array.isArray(given) || !given.length || given.length > PREFECTURES.length) throw new RangeError(`prefecture is a list of 1 to ${PREFECTURES.length} prefectures`);
  return [...new Set(given.map((one) => {
    const name = prefectureName(one);
    if (!name) throw new ToolError(`${JSON.stringify(String(one).slice(0, 40))} is not a prefecture. Give each as the name with its suffix (東京都, 大阪府, 北海道), without it (東京, 大阪) or in English (Tokyo, Osaka).`);
    return name;
  }))];
}
// the posting is estimated in a prefecture that is none of these (its head office is elsewhere): include_unstated does not add it
const estimatedElsewhere = (outer, bind, names) => `EXISTS (SELECT 1 FROM ${FIELDS_TABLE} f WHERE ${KEY(outer)} AND f.estimated_prefecture IS NOT NULL AND f.estimated_prefecture NOT IN (${names.map((name) => bind(name)).join(', ')}))`;
const overseas = (row) => scopeOf(row.location_scope).includes('overseas');

// -> the condition "in any of these prefectures". With include_unstated, a posting that names no place passes too, unless the file estimates it in another prefecture (estimates).
function prefectureCondition(given, { includeUnstated, estimates = false }) {
  const wanted = wantedPrefectures(given);
  const names = (row) => prefecturesOf(row.prefectures);
  if (includeUnstated) {
    return Object.freeze({
      name: 'prefecture or unstated',
      sql: (outer, bind) => (estimates
        ? `(${inAny(outer, bind, wanted)} OR (NOT ${namesPlace(outer)} AND NOT ${estimatedElsewhere(outer, bind, wanted)}))`
        : `(${inAny(outer, bind, wanted)} OR NOT ${namesPlace(outer)})`),
      bulk: (bind, outer = 'jobs') => (estimates
        ? `${outer}.rowid NOT IN (SELECT j2.rowid FROM jobs j2 WHERE ${namesPlace('j2')} AND NOT ${inAny('j2', bind, wanted)} UNION ALL SELECT j2.rowid FROM jobs j2 WHERE NOT ${namesPlace('j2')} AND ${estimatedElsewhere('j2', bind, wanted)})`
        : `${outer}.rowid NOT IN (SELECT j2.rowid FROM jobs j2 WHERE ${namesPlace('j2')} AND NOT ${inAny('j2', bind, wanted)})`),
      index: null,
      accepts: (row) => {
        const have = names(row);
        if (have.some((name) => wanted.includes(name))) return true;
        if (have.length || overseas(row)) return false;
        return !estimates || !row.estimated_prefecture || wanted.includes(row.estimated_prefecture);
      },
    });
  }
  return Object.freeze({
    name: 'prefecture',
    sql: (outer, bind) => inAny(outer, bind, wanted),
    bulk: (bind, outer = 'jobs') => `${outer}.rowid IN (SELECT j2.rowid FROM ${PLACES_TABLE} p JOIN jobs j2 ON j2.hojin_bango = p.hojin_bango AND j2.final_url = p.final_url WHERE p.prefecture IN (${wanted.map((name) => bind(name)).join(', ')}))`,
    index: null,
    accepts: (row) => names(row).some((name) => wanted.includes(name)),
  });
}

// the postings that name no prefecture and are not overseas (no row, not looked at, none found, nationwide, remote), and, where the file estimates the place, are not estimated in another
// prefecture than the ones asked for: the ones include_unstated adds to a condition on the prefecture
function prefectureNotStated(given, { estimates = false }) {
  const wanted = wantedPrefectures(given);
  return Object.freeze({
    name: 'prefecture not stated',
    sql: (outer, bind) => (estimates ? `(NOT ${namesPlace(outer)} AND NOT ${estimatedElsewhere(outer, bind, wanted)})` : `NOT ${namesPlace(outer)}`),
    bulk: (bind, outer = 'jobs') => (estimates
      ? `${outer}.rowid NOT IN (SELECT j2.rowid FROM jobs j2 WHERE ${namesPlace('j2')} UNION ALL SELECT j2.rowid FROM jobs j2 WHERE NOT ${namesPlace('j2')} AND ${estimatedElsewhere('j2', bind, wanted)})`
      : `${outer}.rowid NOT IN (SELECT j2.rowid FROM jobs j2 WHERE ${namesPlace('j2')})`),
    index: null,
    accepts: (row) => !prefecturesOf(row.prefectures).length && !overseas(row) && (!estimates || !row.estimated_prefecture || wanted.includes(row.estimated_prefecture)),
  });
}

// ---- the company type: what kind of business the employer is ------------------------------------------------------------------------------------------------------------------------
// The company types (a step of the operator's pipeline, not in this repository) write one row per company to company_tags: tag (product, si_contract, staffing, other_industry, unknown), secondary (a second type or NULL) and the
// evidence. A model judged it once per company from the registry data and the postings. Both conditions match on the tag only, never on the secondary, which is a hint.
//   company_type          the postings of companies whose tag is any of these. A company with no row fails it, and so does one tagged unknown; with includeUnstated both pass.
//   exclude_company_type  the postings of companies whose tag is none of these. A company with no row passes it (nothing is known against it).
export const COMPANY_TAGS = ['product', 'si_contract', 'staffing', 'other_industry', 'unknown'];
export const COMPANY_TAGS_TABLE = 'company_tags';
const STATED_TAGS = COMPANY_TAGS.filter((tag) => tag !== 'unknown'); // 'unknown' is a company the model could not place: it states nothing

// -> {available, reason, secondary}: does the file have the table with the columns the server reads, and the secondary besides?
export function companyTagsInfo(db) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(COMPANY_TAGS_TABLE).map((c) => c.name);
  if (!columns.length) return { available: false, reason: `the file has no table ${COMPANY_TAGS_TABLE}`, secondary: false };
  const lacking = ['hojin_bango', 'tag'].filter((column) => !columns.includes(column));
  if (lacking.length) return { available: false, reason: `table ${COMPANY_TAGS_TABLE} has no column ${lacking.join(', ')}`, secondary: false };
  return { available: true, reason: null, secondary: columns.includes('secondary') };
}

const TAGGED = (outer, test) => `SELECT 1 FROM ${COMPANY_TAGS_TABLE} t WHERE t.hojin_bango = ${outer}.hojin_bango AND ${test}`;
const TAGGED_JOBS = (test) => `SELECT j2.rowid FROM jobs j2 JOIN ${COMPANY_TAGS_TABLE} t ON t.hojin_bango = j2.hojin_bango WHERE ${test}`;

// the postings of a company that is not judged (no row, or tagged unknown): the ones include_unstated adds to a condition on the type. A tag that was asked for is not among them: a company
// tagged unknown matches company_type: ['unknown'], and a posting that matches is not one the condition left out.
function companyTypeNotStated(given) {
  const asked = choose('company_type', given, COMPANY_TAGS);
  const judged = [...new Set([...STATED_TAGS, ...asked])];
  const stated = quote(judged);
  return Object.freeze({
    name: 'company_type not stated',
    sql: (outer) => `NOT EXISTS (${TAGGED(outer, `t.tag IN (${stated})`)})`,
    bulk: (_bind, outer = 'jobs') => `${outer}.rowid NOT IN (${TAGGED_JOBS(`t.tag IN (${stated})`)})`,
    index: null,
    accepts: (row) => !judged.includes(row.company_tag),
  });
}

function companyTypeCondition(name, given, { includeUnstated }) {
  if (!Array.isArray(given) || !given.length || given.length > COMPANY_TAGS.length) throw new RangeError(`${name} is a list of 1 to ${COMPANY_TAGS.length} of ${COMPANY_TAGS.join(', ')}`);
  const wanted = choose(name, given, COMPANY_TAGS);
  const list = (bind) => wanted.map((tag) => bind(tag)).join(', ');
  const stated = quote(STATED_TAGS);
  if (name === 'exclude_company_type') {
    return Object.freeze({
      name,
      sql: (outer, bind) => `NOT EXISTS (${TAGGED(outer, `t.tag IN (${list(bind)})`)})`,
      bulk: (bind, outer = 'jobs') => `${outer}.rowid NOT IN (${TAGGED_JOBS(`t.tag IN (${list(bind)})`)})`,
      index: null,
      accepts: (row) => !wanted.includes(row.company_tag),
    });
  }
  if (includeUnstated) {
    return Object.freeze({
      name: `${name} or unstated`,
      sql: (outer, bind) => `(EXISTS (${TAGGED(outer, `t.tag IN (${list(bind)})`)}) OR NOT EXISTS (${TAGGED(outer, `t.tag IN (${stated})`)}))`,
      bulk: (bind, outer = 'jobs') => `${outer}.rowid NOT IN (${TAGGED_JOBS(`t.tag IN (${stated}) AND t.tag NOT IN (${list(bind)})`)})`,
      index: null,
      accepts: (row) => wanted.includes(row.company_tag) || !STATED_TAGS.includes(row.company_tag),
    });
  }
  return Object.freeze({
    name,
    sql: (outer, bind) => `EXISTS (${TAGGED(outer, `t.tag IN (${list(bind)})`)})`,
    bulk: (bind, outer = 'jobs') => `${outer}.rowid IN (${TAGGED_JOBS(`t.tag IN (${list(bind)})`)})`,
    index: null,
    accepts: (row) => wanted.includes(row.company_tag),
  });
}

// -> the conditions of one call: the operator's (hidePartTimeOnly) and the model's (employment, a list of types; filter, the extracted fields). includeUnstated: true lets the postings
// that do not state a field through its condition, false does not (also for japanese, english and visa), and left out (undefined) leaves it to the default of each condition (passesUnstatedByDefault);
// employment follows it only where unstatedEmployment says so (filter_jobs: all the conditions are one list there). notStating: see layer4Conditions.
export function conditionsOf({ hidePartTimeOnly = false, employment, unstatedEmployment = false, filter, includeUnstated, notStating, flags = false, estimates = false } = {}) {
  // In the order SQL should test them: each one is a lookup in job_fields for the postings that got this far, so the cheap and the selective ones go first, the location (a function
  // call for every text) after them, and the operator's own condition, which most postings pass, last
  const list = [];
  if (notStating === 'employment' && employment === undefined) throw new RangeError('notStating employment needs the condition on employment to be in the call');
  const ofFilter = notStating === 'employment' ? undefined : notStating; // employment is not in the filter: it is replaced below
  if (filter !== undefined || ofFilter !== undefined) list.push(...layer4Conditions(filter ?? {}, { includeUnstated, notStating: ofFilter, flags, estimates }));
  if (employment !== undefined) list.push(notStating === 'employment' ? saysNoEmploymentType : offersAny(employment, { includeUnstated: unstatedEmployment }));
  list.sort((a, b) => (a.name.startsWith('location') ? 1 : 0) - (b.name.startsWith('location') ? 1 : 0));
  if (hidePartTimeOnly) list.push(notPartTimeOnly);
  return list;
}

export const acceptsAll = (conditions, row) => conditions.every((condition) => condition.accepts(row));

// -> {anyOf: [[token]], noneOf: [token]} for fold.mjs matchExpression
export function indexParts(conditions) {
  const anyOf = [], noneOf = [];
  for (const { index } of conditions) {
    if (!index) throw new RangeError('a condition that the index cannot be asked cannot be given to it');
    if (index.any) anyOf.push([...index.any]);
    if (index.none) noneOf.push(...index.none);
  }
  return { anyOf, noneOf };
}

// -> {sql, params} for the `where` of the vector search (vectors/search.mjs: SQL on the jobs table, which it runs for every posting; values bound by position), or null
// when there is no condition
export function whereOf(conditions) {
  if (!conditions.length) return null;
  const params = [];
  const bind = (value) => { params.push(value); return '?'; };
  return { sql: conditions.map((condition) => `(${condition.bulk(bind)})`).join(' AND '), params };
}

// The columns of job_fields that the server reads, in the order of the table: the key, the employment types and the part-time-only mark, the extracted fields and the ones that came
// later, the mark that says a posting was processed (llm_at), and the prefectures. The serving file (build-serving.mjs) keeps these columns of the table and no others; a test
// holds this list to the columns the SQL of the server names.
export const JOB_FIELDS_READ = Object.freeze(['hojin_bango', 'final_url', ...FIELD_COLUMNS, ...LAYER4_COLUMNS, ...OPTIONAL_COLUMNS, ...SHOWN_COLUMNS, 'llm_at', ...PLACE_COLUMNS, ...PLACE_LATER_COLUMNS]);
