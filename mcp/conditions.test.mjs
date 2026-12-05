// Run: node --test mcp/conditions.test.mjs
// The conditions on the fields of a posting (fields.mjs): one rule, written three ways (SQL for the paths without the index and for the vector search, tokens for the search
// index, a test on a row that was read), which must never disagree; and what reaches SQL and the index from them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createJobFieldsTable } from '../fields/db.mjs';
import { DatabaseSync, ensureColumn, skip } from './testdb.mjs';

const { EMPLOYMENT_TYPES, conditionsOf, fieldsInfo, indexParts, notPartTimeOnly, offersAny, saysNoEmploymentType, typesOf, whereOf } = await import('./fields.mjs');
const { employmentToken, matchExpression } = await import('./fold.mjs');
const t = (name, fn) => test(name, { skip }, fn);

t('typesOf reads a JSON list of the known types in their own order, and nothing else is a type', () => {
  assert.deepEqual(typesOf('["regular"]'), ['regular']);
  assert.deepEqual(typesOf('["part_time","regular"]'), ['regular', 'part_time'], 'the order of EMPLOYMENT_TYPES, not the order written');
  assert.deepEqual(typesOf('["regular","regular","intern"]'), ['regular', 'intern'], 'once each');
  assert.deepEqual(typesOf('["regular","bogus","Regular"]'), ['regular'], 'a name that is not one of the types is not a type');
  for (const unspecified of ['[]', null, undefined, '', 'not json', '{"regular":1}', '"regular"', 'null', '12', 7, ['regular']]) assert.deepEqual(typesOf(unspecified), [], String(unspecified));
  assert.deepEqual(EMPLOYMENT_TYPES, ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other'], 'the types of fields/employment.mjs, which the tool schema offers');
});

t('fieldsInfo says whether the file has the table with the columns the server reads, and what is missing if not', () => {
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(fieldsInfo(db), { available: false, reason: 'the file has no table job_fields' });
  db.exec('CREATE TABLE job_fields (hojin_bango TEXT, final_url TEXT, employment_source TEXT)');
  assert.deepEqual(fieldsInfo(db), { available: false, reason: 'table job_fields has no column employment_types, part_time_only' });
  db.exec('DROP TABLE job_fields');
  createJobFieldsTable(db);
  assert.deepEqual(fieldsInfo(db), { available: true, reason: null });
  db.close();
});

// postings of a table job_fields in every state it can be in: [final_url, employment_types as stored, part_time_only as stored], or null for a posting with no row at all
const ROWS = [
  ['u/none', null], ['u/null', [null, 0]], ['u/empty', ['[]', 0]], ['u/regular', ['["regular"]', 0]], ['u/part', ['["part_time"]', 1]], ['u/mixed', ['["regular","part_time"]', 0]],
  ['u/contract', ['["contract","dispatch"]', 0]], ['u/intern', ['["intern"]', 0]], ['u/bogus', ['["bogus"]', 0]], ['u/broken', ['not json', 0]], ['u/object', ['{"regular":true}', 0]],
  ['u/marked-no-types', ['[]', 1]], ['u/marked-null', [null, 1]], ['u/part-unmarked', ['["part_time"]', 0]], ['u/null-mark', ['["regular"]', null]],
];
const database = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  createJobFieldsTable(db);
  db.exec('DROP TABLE job_fields'); // the real table has part_time_only NOT NULL; this one allows the NULL a foreign table could have
  db.exec('CREATE TABLE job_fields (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, employment_types TEXT, employment_source TEXT, employment_evidence TEXT, part_time_only INTEGER, PRIMARY KEY (hojin_bango, final_url))');
  for (const [url, fields] of ROWS) {
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run('1', url);
    if (fields) db.prepare('INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only) VALUES (?, ?, ?, ?)').run('1', url, fields[0], fields[1]);
  }
  return db;
};
const asRow = (fields) => ({ employment_types: fields ? fields[0] : null, part_time_only: fields ? fields[1] : null }); // what store.mjs reads of a posting: NULLs without a row

t('the SQL of a condition (as the store asks it of a few candidates and as the vector search asks it of every posting) and its test on a row that was read keep the same postings, for every state of the table', () => {
  const db = database();
  const lists = [undefined, ['regular'], ['part_time'], ['regular', 'part_time'], ['contract'], ['dispatch', 'intern'], ['outsourcing'], ['other'], [...EMPLOYMENT_TYPES]];
  let compared = 0;
  for (const hide of [false, true]) {
    for (const employment of lists) {
      const conditions = conditionsOf({ hidePartTimeOnly: hide, employment });
      const expected = ROWS.filter(([, fields]) => conditions.every((c) => c.accepts(asRow(fields)))).map(([url]) => url).sort();
      const params = [];
      const bind = (v) => { params.push(v); return '?'; };
      const via = (form) => {
        params.length = 0;
        const sql = conditions.map((c) => `(${form(c)})`).join(' AND ') || '1';
        return db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${sql.replaceAll('jobs.', 'j.')}`).all(...params).map((r) => r.url).sort();
      };
      assert.deepEqual(via((c) => c.sql('j', bind)), expected, `store: ${JSON.stringify({ hide, employment })}`);
      params.length = 0;
      const sqlOfSearch = whereOf(conditions);
      const bulk = sqlOfSearch ? db.prepare(`SELECT final_url AS url FROM jobs WHERE (${sqlOfSearch.sql})`).all(...sqlOfSearch.params).map((r) => r.url).sort() : ROWS.map(([url]) => url).sort();
      assert.deepEqual(bulk, expected, `vector search: ${JSON.stringify({ hide, employment })}`);
      compared++;
    }
  }
  assert.equal(compared, 18);
  // pin the rule itself, so that the two ways do not agree on something wrong
  const pass = (conditions) => ROWS.filter(([, fields]) => conditions.every((c) => c.accepts(asRow(fields)))).map(([url]) => url);
  assert.deepEqual(pass([notPartTimeOnly]), ROWS.map(([url]) => url).filter((url) => !['u/part', 'u/marked-no-types', 'u/marked-null'].includes(url)), 'only the mark decides, not the types: a posting that is not marked is kept, one that has no row is kept');
  assert.deepEqual(pass([offersAny(['part_time'])]), ['u/part', 'u/mixed', 'u/part-unmarked']);
  assert.deepEqual(pass([offersAny(['regular', 'dispatch'])]), ['u/regular', 'u/mixed', 'u/contract', 'u/null-mark']);
  assert.deepEqual(pass([notPartTimeOnly, offersAny(['part_time'])]), ['u/mixed', 'u/part-unmarked']);
  db.close();
});

t('employment not stated (what a condition on employment leaves out by default): SQL for a few candidates, SQL for every posting and the test on a row read keep the same postings, for every state of the table; a type that is not one of ours says nothing', () => {
  const db = database();
  const conditions = conditionsOf({ employment: ['regular'], notStating: 'employment' });
  assert.deepEqual(conditions.map((c) => c.name), ['employment not stated'], 'it replaces the condition on employment, whatever was asked of it');
  const expected = ROWS.filter(([, fields]) => conditions.every((c) => c.accepts(asRow(fields)))).map(([url]) => url).sort();
  assert.deepEqual(expected, ['u/broken', 'u/bogus', 'u/empty', 'u/marked-no-types', 'u/marked-null', 'u/none', 'u/null', 'u/object'].sort(), 'no row, no list, a list with none of the known types, text that is no list');
  const params = [];
  const bind = (v) => { params.push(v); return '?'; };
  const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
  const bulk = whereOf(conditions);
  assert.deepEqual(store, expected, 'store');
  assert.deepEqual(db.prepare(`SELECT final_url AS url FROM jobs WHERE (${bulk.sql})`).all(...bulk.params).map((r) => r.url).sort(), expected, 'vector search');
  assert.ok(conditions.every((c) => c.index === null), 'asked in SQL');
  assert.equal(saysNoEmploymentType.accepts({ employment_types: '["regular"]' }), false);
  assert.throws(() => conditionsOf({ notStating: 'employment' }), RangeError, 'a call with no condition on employment has none to turn');
  // what the default leaves out and what the types asked for leave out together are every posting once
  const offered = conditionsOf({ employment: [...EMPLOYMENT_TYPES] });
  const both = ROWS.filter(([, fields]) => offered.every((c) => c.accepts(asRow(fields)))).map(([url]) => url).concat(expected).sort();
  assert.deepEqual(both, ROWS.map(([url]) => url).sort(), 'a posting offers a type of ours or it says nothing');
  db.close();
});

t('what reaches SQL is fixed text and placeholders: the types are bound, never spliced, and a value that is not a type is refused before it gets anywhere', () => {
  const conditions = conditionsOf({ hidePartTimeOnly: true, employment: ['regular', 'dispatch'] });
  const where = whereOf(conditions);
  assert.deepEqual(where.params, ['regular', 'dispatch']);
  assert.doesNotMatch(where.sql, /regular|dispatch|part_time_only = '|"/, 'no value in the text');
  assert.equal((where.sql.match(/\?/g) ?? []).length, 2);
  assert.match(where.sql, /^\(jobs\.rowid IN \(SELECT j2\.rowid FROM job_fields f JOIN jobs j2 ON .*\)\) AND \(jobs\.rowid NOT IN \(SELECT j2\.rowid FROM job_fields f JOIN jobs j2 ON j2\.hojin_bango = f\.hojin_bango AND j2\.final_url = f\.final_url WHERE f\.part_time_only = 1\)\)$/, 'asked of every posting at once: the postings that are marked are listed once, not looked up for every posting; the operator\'s own condition last');
  const store = conditionsOf({ hidePartTimeOnly: true })[0].sql('j', () => '?');
  assert.match(store, /^NOT EXISTS \(SELECT 1 FROM job_fields f WHERE f\.hojin_bango = j\.hojin_bango AND f\.final_url = j\.final_url AND f\.part_time_only = 1\)$/, 'asked of a few candidates: looked up for each');
  assert.equal(whereOf([]), null, 'no condition, no where');
  assert.equal(whereOf(conditionsOf({ hidePartTimeOnly: true })).params.length, 0);
  for (const bad of [[], ['full_time'], ['regular', "x') OR 1=1 --"], ['REGULAR'], [''], [undefined], ['regular\u0000']]) assert.throws(() => offersAny(bad), RangeError, JSON.stringify(bad));
  assert.throws(() => conditionsOf({ employment: ['bogus'] }), RangeError);
  assert.deepEqual(conditionsOf({}), [], 'nothing asked, nothing to test');
  assert.equal(conditionsOf({ hidePartTimeOnly: false, employment: undefined }).length, 0);
});

t('the index is asked with tokens of ours: any of the types asked for, and none of the part-time-only mark', () => {
  assert.deepEqual(indexParts(conditionsOf({ hidePartTimeOnly: true, employment: ['regular', 'intern'] })), { anyOf: [[employmentToken('regular'), employmentToken('intern')]], noneOf: ['mt'] });
  assert.deepEqual(indexParts([]), { anyOf: [], noneOf: [] });
  const terms = [{ folded: '経理', word: false }];
  const expression = matchExpression(terms, indexParts(conditionsOf({ hidePartTimeOnly: true, employment: ['regular', 'intern'] })));
  assert.match(expression, /^\(\("[0-9a-f ]+"\) AND \("me[0-9a-f]+" OR "me[0-9a-f]+"\)\) NOT \("mt"\)$/);
  assert.equal(matchExpression(terms, indexParts([])), matchExpression(terms), 'no condition, the expression of before');
  assert.throws(() => matchExpression(terms, { anyOf: [[]] }), RangeError);
  assert.throws(() => indexParts([{ sql: () => '1', bulk: () => '1', index: null, accepts: () => true }]), RangeError, 'a condition the index cannot be asked cannot be given to it');
  assert.notEqual(employmentToken('regular'), employmentToken('contract'));
  assert.match(employmentToken('part_time'), /^me[0-9a-f]+$/);
});

// ---- the extracted fields (Layer 4: the extraction of the operator's pipeline) -------------------------------------------------------------------------------------------------------------------
const { layer4Conditions, layer4Info, foldedHas, extractedOf } = await import('./fields.mjs');
const { addColumns } = await import('../fields/db.mjs');
const { LLM_COLUMNS } = await import('../fields/llm-columns.mjs');
const BLANK = { work_location: null, salary_min_jpy: null, salary_max_jpy: null, salary_period: 'unspecified', fixed_overtime_hours: null, ja_requirement: 'unspecified', ja_level: null, en_requirement: 'unspecified', en_level: null, work_auth: 'unspecified', remote: 'unspecified', onsite_days_per_week: null, required_experience_years: null, engagement: 'unspecified' };
// postings in every state: no row, a row nobody looked at (all NULL), one looked at that says nothing, and ones that state some fields
const L4_ROWS = [
  ['u/none', null], ['u/unseen', {}], ['u/blank', BLANK],
  ['u/tokyo-month', { ...BLANK, work_location: '東京都港区', salary_min_jpy: 300000, salary_max_jpy: 500000, salary_period: 'month', fixed_overtime_hours: 30, ja_requirement: 'required', ja_level: 'business', en_requirement: 'not_required', remote: 'hybrid', onsite_days_per_week: 3, required_experience_years: 3, engagement: 'in_house' }],
  ['u/osaka-year', { ...BLANK, work_location: '大阪府大阪市', salary_min_jpy: 6000000, salary_period: 'year', fixed_overtime_hours: 0, ja_requirement: 'either', en_requirement: 'either', work_auth: 'visa_provided', remote: 'full', required_experience_years: 0, engagement: 'client_site' }],
  ['u/wide', { ...BLANK, work_location: 'ＴＯＫＹＯ　Minato', salary_min_jpy: 1500, salary_max_jpy: 2000, salary_period: 'hour', work_auth: 'existing_required', remote: 'onsite', onsite_days_per_week: 5, en_requirement: 'required', en_level: 'conversational', required_experience_years: 8, engagement: 'client_project' }],
  ['u/day', { ...BLANK, work_location: '福岡県', salary_min_jpy: 12000, salary_max_jpy: 15000, salary_period: 'day', fixed_overtime_hours: 45 }],
  ['u/month-low', { ...BLANK, work_location: '', salary_min_jpy: 200000, salary_period: 'month', fixed_overtime_hours: 0, ja_requirement: 'not_required', required_experience_years: 1 }],
];
const l4Db = () => {
  const db = new DatabaseSync(':memory:');
  db.function('folded_has', { deterministic: true }, foldedHas); // the server registers it on its connections
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  createJobFieldsTable(db);
  addColumns(db, LLM_COLUMNS);
  ensureColumn(db, 'job_fields', 'required_experience_years', 'INTEGER'); // the extraction adds these two over time; the file here has them
  ensureColumn(db, 'job_fields', 'engagement', 'TEXT');
  for (const [url, columns] of L4_ROWS) {
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run('1', url);
    if (!columns) continue;
    db.prepare('INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only) VALUES (?, ?, ?, 0)').run('1', url, '[]');
    for (const [name, value] of Object.entries(columns)) db.prepare(`UPDATE job_fields SET ${name} = ? WHERE final_url = ?`).run(value, url);
  }
  return db;
};
const FILTERS_TO_TRY = [
  { location: '東京' }, { location: 'tokyo' }, { location: 'ｔｏｋｙｏ' }, { location: 'x' },
  { salary: { at_least: 400000, period: 'month' } }, { salary: { at_least: 5000000, period: 'year' } }, { salary: { at_least: 1800, period: 'hour' } }, { salary: { at_least: 500000, period: 'day' } },
  { japanese: ['required'] }, { japanese: ['either', 'not_required'] }, { english: ['required', 'either'] }, { english: ['not_required'] },
  { remote: ['hybrid'] }, { remote: ['full', 'onsite'] }, { visa: true }, { overtime: { max_hours: 0 } }, { overtime: { max_hours: 40 } },
  { salary: [{ at_least: 5000000, period: 'year' }, { at_least: 350000, period: 'month' }] }, { salary: [{ at_least: 1800, period: 'hour' }, { at_least: 14000, period: 'day' }, { at_least: 6000000, period: 'year' }, { at_least: 100000, period: 'month' }] }, { salary: [{ at_least: 400000, period: 'month' }] },
  { location: '東京', salary: { at_least: 300000, period: 'month' }, remote: ['hybrid', 'full'] }, { japanese: ['required'], english: ['not_required'], overtime: { max_hours: 30 } },
  { salary: { at_least: 400000, period: 'month', basis: 'min' } }, { salary: { at_least: 400000, period: 'month', basis: 'max' } }, { salary: { at_least: 1600, period: 'hour', basis: 'min' } }, { salary: { at_least: 1600, period: 'hour', basis: 'max' } },
  { salary: [{ at_least: 6000000, period: 'year', basis: 'min' }, { at_least: 400000, period: 'month', basis: 'max' }, { at_least: 13000, period: 'day' }] },
  { experience: { max_years: 0 } }, { experience: { max_years: 3 } }, { experience: { max_years: 50 } }, { engagement: ['in_house'] }, { engagement: ['client_site', 'client_project'] }, { engagement: ['in_house', 'client_site', 'client_project'] },
  { experience: { max_years: 3 }, engagement: ['in_house', 'client_site'], remote: ['hybrid', 'full'] },
];

test('the extracted fields: a condition passes the postings that state the field and match; with include_unstated also those that do not state it; SQL for a few candidates, SQL for every posting and the test on a row read agree', () => {
  const db = l4Db();
  const rowOf = (columns) => (columns ? { ...Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null])), ...columns } : Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null]))); // what store.mjs reads: NULLs without a row
  for (const includeUnstated of [false, true]) {
    for (const filter of FILTERS_TO_TRY) {
      const conditions = layer4Conditions(filter, { includeUnstated });
      const expected = L4_ROWS.filter(([, columns]) => conditions.every((c) => c.accepts(rowOf(columns)))).map(([url]) => url).sort();
      const params = [];
      const bind = (v) => { params.push(v); return '?'; };
      const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      params.length = 0;
      const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
      assert.ok(conditions.every((c) => c.index === null), 'no token in the search index: they are asked in SQL');
    }
  }
  // the rule itself, so that the three do not agree on something wrong
  const pass = (filter, includeUnstated = false) => L4_ROWS.filter(([, columns]) => layer4Conditions(filter, { includeUnstated }).every((c) => c.accepts(rowOf(columns)))).map(([url]) => url);
  assert.deepEqual(pass({ location: '東京' }), ['u/tokyo-month'], '東京 is not tokyo: nothing is translated');
  assert.deepEqual(pass({ location: 'tokyo' }), ['u/wide'], 'folded: full-width letters (ＴＯＫＹＯ) and case are what NFKC and lower case make of them');
  assert.deepEqual(pass({ location: 'tokyo minato' }), ['u/wide'], 'and the ideographic space is a plain one');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month', basis: 'max' } }), ['u/tokyo-month'], 'basis max: the top of the range counts, 300,000 to 500,000 reaches 400,000');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' } }), [], 'the default is basis min: the bottom of 300,000 to 500,000 does not reach 400,000');
  assert.deepEqual(pass({ salary: { at_least: 300000, period: 'month', basis: 'min' } }), ['u/tokyo-month'], 'the bottom reaches 300,000');
  assert.deepEqual(pass({ salary: { at_least: 1600, period: 'hour' } }), [], 'an hourly 1,500 to 2,000 does not start at 1,600');
  assert.deepEqual(pass({ salary: { at_least: 1600, period: 'hour', basis: 'max' } }), ['u/wide']);
  assert.deepEqual(pass({ salary: { at_least: 6000000, period: 'year' } }), ['u/osaka-year'], 'a single figure is the bottom as well');
  assert.deepEqual(pass({ salary: { at_least: 6000000, period: 'year', basis: 'max' } }), ['u/osaka-year'], 'and the top');
  // the years of experience are a soft criterion: a posting that states none has no hard barrier, so it passes whatever include_unstated says
  assert.deepEqual(pass({ experience: { max_years: 3 } }), ['u/none', 'u/unseen', 'u/blank', 'u/tokyo-month', 'u/osaka-year', 'u/day', 'u/month-low'], 'a requirement of at most 3 years (0, none needed, included) and every posting that states none; only the 8 years are out');
  assert.deepEqual(pass({ experience: { max_years: 0 } }), ['u/none', 'u/unseen', 'u/blank', 'u/osaka-year', 'u/day'], 'the posting that says that none is needed and those that say nothing; 1, 3 and 8 years are stated');
  assert.deepEqual(pass({ experience: { max_years: 2 } }), ['u/none', 'u/unseen', 'u/blank', 'u/osaka-year', 'u/day', 'u/month-low'], 'never the 3 and the 8 years');
  for (const years of [0, 2, 3, 50]) assert.deepEqual(pass({ experience: { max_years: years } }, true), pass({ experience: { max_years: years } }), `include_unstated changes nothing for experience (${years}): what is not stated passes already`);
  assert.deepEqual(pass({ experience: { max_years: 3 }, remote: ['hybrid'] }), ['u/tokyo-month'], 'the other conditions still need their field to be stated');
  assert.deepEqual(pass({ experience: { max_years: 3 }, remote: ['hybrid'] }, true), ['u/none', 'u/unseen', 'u/blank', 'u/tokyo-month', 'u/day', 'u/month-low'], 'and the flag works for them as before');
  assert.deepEqual(pass({ engagement: ['in_house'] }), ['u/tokyo-month']);
  assert.deepEqual(pass({ engagement: ['client_site', 'client_project'] }), ['u/osaka-year', 'u/wide']);
  assert.deepEqual(pass({ engagement: ['client_project'] }, true), ['u/none', 'u/unseen', 'u/blank', 'u/wide', 'u/day', 'u/month-low'], "unspecified and not extracted say nothing: they pass with the flag, in_house and client_site state something else");
  assert.deepEqual(pass({ salary: [{ at_least: 6000000, period: 'year' }, { at_least: 400000, period: 'month', basis: 'max' }] }), ['u/tokyo-month', 'u/osaka-year'], 'alternatives are OR, each with its own basis: a yearly pay of 6,000,000 or a monthly one that reaches 400,000');
  assert.deepEqual(pass({ salary: [{ at_least: 6000000, period: 'year' }, { at_least: 400000, period: 'month' }] }), ['u/osaka-year'], 'by default each alternative is a floor');
  assert.deepEqual(pass({ salary: [{ at_least: 6000000, period: 'year' }, { at_least: 1, period: 'hour' }, { at_least: 1, period: 'day' }] }), ['u/osaka-year', 'u/wide', 'u/day']);
  assert.deepEqual(pass({ salary: [{ at_least: 6000000, period: 'year' }, { at_least: 400000, period: 'month', basis: 'max' }] }, true), ['u/none', 'u/unseen', 'u/blank', 'u/tokyo-month', 'u/osaka-year'], 'with the flag also those that state no pay at all, not those whose pay is lower or of a period that was not asked');
  assert.deepEqual(pass({ salary: { at_least: 100, period: 'month' } }), ['u/tokyo-month', 'u/month-low'], 'only postings that state their pay by the month are compared: not the yearly, daily and hourly ones');
  assert.deepEqual(pass({ overtime: { max_hours: 0 } }), ['u/osaka-year', 'u/month-low'], '0 is explicitly none; a posting that says nothing is not "none"');
  assert.deepEqual(pass({ overtime: { max_hours: 30 } }), ['u/tokyo-month', 'u/osaka-year', 'u/month-low']);
  assert.deepEqual(pass({ visa: true }), ['u/osaka-year'], 'existing_required states the field and is not sponsorship');
  assert.deepEqual(pass({ japanese: ['required', 'either'] }), ['u/tokyo-month', 'u/osaka-year']);
  assert.deepEqual(pass({ remote: ['hybrid'] }, true), ['u/none', 'u/unseen', 'u/blank', 'u/tokyo-month', 'u/day', 'u/month-low'], 'with include_unstated: hybrid, or nothing stated (no row, not looked at, said nothing), not full or onsite');
  assert.deepEqual(pass({}), L4_ROWS.map(([url]) => url), 'no condition, every posting');
  db.close();
});

test('english and japanese let the postings that state nothing for them through by default (a requirement that is not stated is a fact to report, not a reason to leave a posting out), japanese not when it asks not_required and visa never (a rule of the owner: those two are strict by default); include_unstated: false asks for the strict reading, true for it everywhere; every other condition still needs its field; the SQL for a few candidates, the SQL for every posting and the test on a row read agree', () => {
  const db = l4Db();
  const rowOf = (columns) => (columns ? { ...Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null])), ...columns } : Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null])));
  const threeWays = (conditions) => {
    const expected = L4_ROWS.filter(([, columns]) => conditions.every((c) => c.accepts(rowOf(columns)))).map(([url]) => url).sort();
    const params = [];
    const bind = (v) => { params.push(v); return '?'; };
    const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    params.length = 0;
    const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    return { expected, store, bulk };
  };
  const filters = [{ japanese: ['required'] }, { japanese: ['either', 'not_required'] }, { japanese: ['not_required'] }, { english: ['not_required'] }, { english: ['required', 'either'] }, { visa: true }, { japanese: ['required'], english: ['not_required'], visa: true }, { japanese: ['required'], remote: ['hybrid'] }, { visa: true, salary: { at_least: 400000, period: 'month' } }];
  for (const filter of filters) {
    for (const includeUnstated of [undefined, false, true]) {
      const { expected, store, bulk } = threeWays(layer4Conditions(filter, { includeUnstated }));
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
    }
  }
  const pass = (filter, options = {}) => L4_ROWS.filter(([, columns]) => layer4Conditions(filter, options).every((c) => c.accepts(rowOf(columns)))).map(([url]) => url);
  const nothing = ['u/none', 'u/unseen', 'u/blank']; // no row, a row nobody looked at, a row that says nothing
  // the default: the postings that state the language and meet the condition, and every posting that states none (also u/wide and u/day, which state no Japanese)
  assert.deepEqual(pass({ japanese: ['required'] }), [...nothing, 'u/tokyo-month', 'u/wide', 'u/day'], 'required Japanese, or nothing stated: not u/osaka-year (either) and not u/month-low (not_required)');
  assert.deepEqual(pass({ japanese: ['required'] }, { includeUnstated: false }), ['u/tokyo-month'], 'false: the strict reading of before');
  assert.deepEqual(pass({ japanese: ['required'] }, { includeUnstated: true }), pass({ japanese: ['required'] }), 'true changes nothing here: the default already lets them through');
  assert.deepEqual(pass({ english: ['not_required'] }), [...nothing, 'u/tokyo-month', 'u/day', 'u/month-low'], 'u/osaka-year (either) and u/wide (required) state something else');
  // The owner's rule of 2026-10-28: japanese asking not_required (the user who cannot work in Japanese) and visa (sponsorship needed) are the strict reading by default; the flag brings the postings that state nothing back
  assert.deepEqual(pass({ japanese: ['not_required'] }), ['u/month-low'], 'only the posting that states that Japanese is not required');
  assert.deepEqual(pass({ japanese: ['either', 'not_required'] }), ['u/osaka-year', 'u/month-low'], 'not_required among others is the same');
  assert.deepEqual(pass({ japanese: ['not_required'] }, { includeUnstated: false }), pass({ japanese: ['not_required'] }), 'false is what the default is');
  assert.deepEqual(pass({ japanese: ['not_required'] }, { includeUnstated: true }), [...nothing, 'u/wide', 'u/day', 'u/month-low'], 'true: also the postings that state no Japanese (not u/tokyo-month, which requires it, and not u/osaka-year, which says either)');
  assert.deepEqual(pass({ japanese: ['either'] }), ['u/none', 'u/unseen', 'u/blank', 'u/osaka-year', 'u/wide', 'u/day'], 'any other level stays lenient: either, or nothing stated (u/wide and u/day state no Japanese)');
  assert.deepEqual(pass({ visa: true }), ['u/osaka-year'], 'visa is strict by default: a posting that says that a visa is NOT provided (u/wide: existing_required) is out, and so is one that says nothing');
  assert.deepEqual(pass({ visa: true }, { includeUnstated: false }), ['u/osaka-year']);
  assert.deepEqual(pass({ visa: true }, { includeUnstated: true }), [...nothing, 'u/tokyo-month', 'u/osaka-year', 'u/day', 'u/month-low'], 'true: also the ones that say nothing, still not u/wide');
  // the other conditions are as they were: a posting must state the field, unless include_unstated: true says otherwise
  assert.deepEqual(pass({ remote: ['hybrid'] }), ['u/tokyo-month'], 'remote is not a requirement of the applicant: strict by default');
  assert.deepEqual(pass({ remote: ['hybrid'], japanese: ['required'] }), ['u/tokyo-month'], 'the strict one is still strict when it stands beside a lenient one');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' }, visa: true }), [], 'and so is the pay');
  assert.deepEqual(pass({ japanese: ['not_required'], english: ['not_required'] }), ['u/month-low'], 'strict japanese beside lenient english: the postings that state no Japanese are out, whatever English says');
  assert.deepEqual(pass({ remote: ['hybrid'], japanese: ['required'] }, { includeUnstated: true }), [...nothing, 'u/tokyo-month', 'u/day'], 'with true both are lenient: not u/wide (it states onsite work) and not u/month-low (it states that Japanese is not required)');
  // the count of what a condition leaves out is still of the postings that state nothing, however the condition is read
  for (const includeUnstated of [undefined, false]) assert.deepEqual(pass({ japanese: ['required'] }, { includeUnstated, notStating: 'japanese' }), [...nothing, 'u/wide', 'u/day'], `${includeUnstated}: u/wide and u/day state no Japanese`);
  db.close();
});

test('a condition can be turned into "the field is not stated" (to count what a default leaves out): SQL for a few candidates, SQL for every posting and the test on a row read agree, the other conditions are as they were, and a name that is not in the filter is refused', () => {
  const db = l4Db();
  const rowOf = (columns) => (columns ? { ...Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null])), ...columns } : Object.fromEntries(LLM_COLUMNS.map(([name]) => [name, null])));
  const threeWays = (conditions) => {
    const expected = L4_ROWS.filter(([, columns]) => conditions.every((c) => c.accepts(rowOf(columns)))).map(([url]) => url).sort();
    const params = [];
    const bind = (v) => { params.push(v); return '?'; };
    const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    params.length = 0;
    const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    return { expected, store, bulk };
  };
  for (const includeUnstated of [false, true]) {
    for (const filter of FILTERS_TO_TRY.filter((one) => 'salary' in one)) {
      const conditions = layer4Conditions(filter, { includeUnstated, notStating: 'salary' });
      const { expected, store, bulk } = threeWays(conditions);
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
      assert.ok(conditions.every((c) => c.index === null), 'asked in SQL, like the condition it replaces');
    }
  }
  const pass = (filter, notStating, includeUnstated = false) => L4_ROWS.filter(([, columns]) => layer4Conditions(filter, { includeUnstated, notStating }).every((c) => c.accepts(rowOf(columns)))).map(([url]) => url);
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' } }, 'salary'), ['u/none', 'u/unseen', 'u/blank'], 'no row, nobody looked, the page says nothing: no pay is stated; a pay below the floor, or in another period, is stated');
  assert.deepEqual(pass({ salary: [{ at_least: 1, period: 'year' }, { at_least: 1, period: 'hour' }] }, 'salary'), ['u/none', 'u/unseen', 'u/blank'], 'whatever amounts and periods were asked for: only whether a pay is stated');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' }, remote: ['hybrid'] }, 'salary'), [], 'the other conditions still need their field to be stated: none of the three states a remote setting');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' }, remote: ['hybrid'] }, 'salary', true), ['u/none', 'u/unseen', 'u/blank'], 'and the flag works for them as before');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' }, experience: { max_years: 0 } }, 'salary'), ['u/none', 'u/unseen', 'u/blank'], 'an experience condition lets them through, as it does');
  assert.deepEqual(pass({ salary: { at_least: 400000, period: 'month' }, location: '東京' }, 'salary'), [], 'and a location is still needed');
  const named = layer4Conditions({ salary: { at_least: 1, period: 'month' }, remote: ['full'] }, { notStating: 'salary' }).map((c) => c.name).sort();
  assert.deepEqual(named, ['remote', 'salary not stated']);
  assert.equal(layer4Conditions({ salary: { at_least: 1, period: 'month' } }, { notStating: 'salary' })[0].applied, undefined, 'nothing to tell: the amounts are not used');
  assert.equal(conditionsOf({ filter: { salary: { at_least: 1, period: 'month' } }, notStating: 'salary' }).length, 1, 'conditionsOf passes it on');
  assert.throws(() => conditionsOf({ notStating: 'salary' }), RangeError, 'and a call with no filter has no condition to turn');
  for (const [filter, name] of [[{ remote: ['full'] }, 'salary'], [{ salary: { at_least: 1, period: 'month' } }, 'remote'], [{ salary: { at_least: 1, period: 'month' } }, 'prefecture'], [{ salary: { at_least: 1, period: 'month' } }, 'bogus'], [{ salary: { at_least: 1, period: 'month' } }, ''], [{ salary: { at_least: 1, period: 'month' } }, 'company_type'], [{ exclude_company_type: ['staffing'] }, 'exclude_company_type'], [{ new_grad: true }, 'new_grad']]) {
    assert.throws(() => layer4Conditions(filter, { notStating: name }), RangeError, `${JSON.stringify(filter)} ${name}`);
  }
  db.close();
});

test('the flags: new_grad is written three ways that agree (SQL for a few candidates, SQL for every posting, the test on a row read) and needs the flags; max_years: 0 no longer leaves out the postings that ask for experience (asks_experience is a fact, never a cut)', async () => {
  const { createFlagsTables } = await import('./flags.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  createJobFieldsTable(db);
  ensureColumn(db, 'job_fields', 'required_experience_years', 'INTEGER');
  createFlagsTables(db);
  // [url, years in job_fields (undefined: no row), new_grad, asks_experience]
  const POSTINGS = [
    ['u/none', undefined, null, null], ['u/unstated', null, null, null], ['u/asks', null, null, 1], ['u/grad', null, 'new_grad', null], ['u/grad-asks', null, 'new_grad', 1], ['u/second', null, 'second_new_grad', null],
    ['u/zero', 0, null, null], ['u/zero-flagged', 0, null, 1], ['u/two', 2, null, null], ['u/two-intern', 2, 'internship', 1], ['u/norow-asks', undefined, null, 1],
  ];
  for (const [url, years, kind, asks] of POSTINGS) {
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run('1', url);
    if (years !== undefined) db.prepare('INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only, required_experience_years) VALUES (?, ?, ?, 0, ?)').run('1', url, '[]', years);
    if (kind || asks) db.prepare('INSERT INTO job_flags (hojin_bango, final_url, new_grad, asks_experience) VALUES (?, ?, ?, ?)').run('1', url, kind, asks);
  }
  const rowOf = ([url, years, kind, asks]) => ({ required_experience_years: years ?? null, new_grad: kind, asks_experience: asks }); // what store.mjs reads: NULLs for what is not there
  const threeWays = (conditions) => {
    const expected = POSTINGS.filter((posting) => conditions.every((c) => c.accepts(rowOf(posting)))).map(([url]) => url).sort();
    const params = [];
    const bind = (v) => { params.push(v); return '?'; };
    const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    params.length = 0;
    const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ') || '1'}`).all(...params).map((r) => r.url).sort();
    return { expected, store, bulk };
  };
  const filters = [{ new_grad: true }, { experience: { max_years: 0 } }, { experience: { max_years: 1 } }, { experience: { max_years: 2 } }, { new_grad: true, experience: { max_years: 0 } }, { new_grad: true, experience: { max_years: 2 } }];
  for (const filter of filters) {
    for (const includeUnstated of [false, true]) {
      const { expected, store, bulk } = threeWays(layer4Conditions(filter, { includeUnstated, flags: true }));
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
    }
  }
  const pass = (filter, flags = true) => POSTINGS.filter((posting) => layer4Conditions(filter, { flags }).every((c) => c.accepts(rowOf(posting)))).map(([url]) => url);
  assert.deepEqual(pass({ new_grad: true }), ['u/grad', 'u/grad-asks', 'u/second', 'u/two-intern'], 'every kind');
  // A posting is not left out on an inference. The flag asks_experience stays a fact of the result and never excludes: max_years: 0 leaves out only the postings that STATE more than 0 years.
  const unstatedOrZero = ['u/none', 'u/unstated', 'u/asks', 'u/grad', 'u/grad-asks', 'u/second', 'u/zero', 'u/zero-flagged', 'u/norow-asks'];
  assert.deepEqual(pass({ experience: { max_years: 0 } }), unstatedOrZero, 'states 0 (flagged or not) or states nothing, whether or not the text asks; only u/two and u/two-intern state 2 years');
  assert.deepEqual(pass({ experience: { max_years: 0 } }, false), unstatedOrZero, 'and the flags make no difference');
  assert.deepEqual(pass({ experience: { max_years: 1 } }), unstatedOrZero, 'for 1 year as for 0');
  assert.deepEqual(pass({ new_grad: true, experience: { max_years: 0 } }), ['u/grad', 'u/grad-asks', 'u/second']);
  for (const flags of [true, false]) assert.equal(layer4Conditions({ experience: { max_years: 0 } }, { flags })[0].applied, undefined, 'nothing is left out for asking: nothing to tell');
  assert.equal(layer4Conditions({ experience: { max_years: 3 } }, { flags: true })[0].applied, undefined);
  assert.ok(layer4Conditions({ new_grad: true }, { flags: true })[0].index === null, 'asked in SQL');
  // the switch needs the flags and a true
  assert.throws(() => layer4Conditions({ new_grad: true }), RangeError, 'a file without the flags');
  assert.throws(() => layer4Conditions({ new_grad: true }, { flags: false }), /needs the flags/);
  for (const bad of [false, 'true', 1, null, [true]]) assert.throws(() => layer4Conditions({ new_grad: bad }, { flags: true }), RangeError, JSON.stringify(bad));
  assert.equal(conditionsOf({ filter: { new_grad: true }, flags: true }).length, 1, 'conditionsOf passes the flags on');
  db.close();
});

test('salary takes one {at_least, period} or up to four of them; anything else is refused before it reaches SQL', () => {
  const one = { at_least: 1, period: 'year' };
  assert.equal(layer4Conditions({ salary: [one, one, one, one] }).length, 1, 'four alternatives are one condition');
  for (const bad of [[], [one, one, one, one, one], [one, { at_least: 1, period: 'week' }], [{ at_least: 0, period: 'year' }], [one, null], 'year', 5, [[one]], { ...one, basis: 'avg' }, { ...one, basis: 'MIN' }, [one, { ...one, basis: null }], { ...one, basis: ['min'] }]) assert.throws(() => layer4Conditions({ salary: bad }), RangeError, JSON.stringify(bad));
  const applied = (salary) => layer4Conditions({ salary })[0].applied;
  assert.deepEqual(applied({ at_least: 8000000, period: 'year' }), { salary: [{ at_least: 8000000, period: 'year', basis: 'min' }] }, 'the basis that was used is told, also when it is the default');
  assert.deepEqual(applied([{ at_least: 8000000, period: 'year', basis: 'max' }, { at_least: 350000, period: 'month' }]), { salary: [{ at_least: 8000000, period: 'year', basis: 'max' }, { at_least: 350000, period: 'month', basis: 'min' }] });
  assert.equal(layer4Conditions({ remote: ['full'] })[0].applied, undefined, 'only the salary has something to tell');
});

test('experience and engagement are refused unless they are whole numbers of years or a set of the three engagements, before they reach SQL', () => {
  for (const bad of [{}, { max_years: -1 }, { max_years: 51 }, { max_years: 1.5 }, { max_years: '3' }, { max_years: null }, 3, [3]]) assert.throws(() => layer4Conditions({ experience: bad }), RangeError, JSON.stringify(bad));
  for (const bad of [[], ['unspecified'], ['in_house', 'x'], ['IN_HOUSE'], 'in_house', [''], [undefined], ["in_house') OR 1=1 --"]]) assert.throws(() => layer4Conditions({ engagement: bad }), RangeError, JSON.stringify(bad));
  const where = whereOf(layer4Conditions({ experience: { max_years: 3 }, engagement: ['in_house', 'client_site'] }));
  assert.deepEqual(where.params, [3, 'in_house', 'client_site'], 'the values are bound');
  assert.equal((where.sql.match(/\?/g) ?? []).length, 3);
});

test('extractedOf shows the years of experience that are required and who the work is done for, and nothing for a posting that states neither', () => {
  assert.deepEqual(extractedOf({ required_experience_years: 3, engagement: 'client_site' }), { experience_years: 3, engagement: 'client_site' });
  assert.deepEqual(extractedOf({ required_experience_years: 0, engagement: 'in_house' }), { experience_years: 0, engagement: 'in_house' }, '0 is stated: none is needed');
  assert.equal(extractedOf({ required_experience_years: null, engagement: 'unspecified' }), undefined);
  assert.equal(extractedOf({ required_experience_years: undefined, engagement: null }), undefined, 'a file without the columns has neither');
  assert.equal(extractedOf({ required_experience_years: 2.5, engagement: 'other' }), undefined, 'not a whole number of years, not one of the engagements');
});

test('layer4Info needs the columns of the extraction as they were, and only notes the ones that came later (two that carry conditions, two that are shown: the average overtime, which a condition asks for as well, and its scope): a file without them is served, with what depends on them left out', () => {
  const db = new DatabaseSync(':memory:');
  createJobFieldsTable(db);
  addColumns(db, LLM_COLUMNS);
  for (const column of ['required_experience_years', 'engagement', 'monthly_overtime_hours', 'monthly_overtime_scope']) if (db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get('job_fields', column)) db.exec(`ALTER TABLE job_fields DROP COLUMN ${column}`);
  assert.deepEqual(layer4Info(db), { available: true, reason: null, optional: [], shown: [], provenance: false });
  ensureColumn(db, 'job_fields', 'engagement', 'TEXT');
  assert.deepEqual(layer4Info(db).optional, ['engagement']);
  ensureColumn(db, 'job_fields', 'required_experience_years', 'INTEGER');
  assert.deepEqual(layer4Info(db).optional, ['required_experience_years', 'engagement']);
  assert.deepEqual(layer4Info(db).shown, [], 'the average overtime is not there');
  ensureColumn(db, 'job_fields', 'monthly_overtime_hours', 'INTEGER');
  assert.deepEqual(layer4Info(db).shown, ['monthly_overtime_hours'], 'it is noted apart from the two that carry conditions: the hours are shown where it is, and nothing else is lost without it (the condition average_overtime waits for the scope column, tools.mjs SHOWN_KEYS)');
  assert.deepEqual(layer4Info(db).optional, ['required_experience_years', 'engagement']);
  ensureColumn(db, 'job_fields', 'monthly_overtime_scope', 'TEXT');
  assert.deepEqual(layer4Info(db).shown, ['monthly_overtime_hours', 'monthly_overtime_scope'], 'and its scope, which only labels a figure');
  db.exec('ALTER TABLE job_fields DROP COLUMN salary_period');
  assert.deepEqual(layer4Info(db), { available: false, reason: 'table job_fields has no column salary_period', optional: [], shown: [], provenance: false });
  db.close();
});

t('extractedOf shows the average overtime that the posting states, apart from the fixed overtime its pay includes: 0 is stated (none), a missing or odd value is not; an average of the whole company says so', () => {
  assert.deepEqual(extractedOf({ monthly_overtime_hours: 20 }), { average_overtime_hours: 20 });
  assert.deepEqual(extractedOf({ monthly_overtime_hours: 20, monthly_overtime_scope: 'company' }), { average_overtime_hours: 20, average_overtime_scope: 'company' });
  assert.deepEqual(extractedOf({ monthly_overtime_hours: 20, monthly_overtime_scope: null }), { average_overtime_hours: 20 });
  assert.equal(extractedOf({ monthly_overtime_hours: null, monthly_overtime_scope: 'company' }), undefined, 'a scope is the scope of a figure');
  assert.deepEqual(extractedOf({ monthly_overtime_hours: 0 }), { average_overtime_hours: 0 }, '残業なし: the posting says there is none');
  assert.deepEqual(Object.keys(extractedOf({ monthly_overtime_hours: 12, fixed_overtime_hours: 30, onsite_days_per_week: 2 })), ['overtime_hours', 'average_overtime_hours', 'office_days'], 'next to the fixed overtime, which it is not');
  assert.equal(extractedOf({ monthly_overtime_hours: null }), undefined, 'not stated');
  assert.equal(extractedOf({ work_location: '' }), undefined, 'a file without the column has no such key');
  assert.equal(extractedOf({ monthly_overtime_hours: 12.5 }), undefined, 'a whole number of hours');
  assert.equal(extractedOf({ monthly_overtime_hours: '12' }), undefined);
});

// ---- the prefecture: the normalised place (a step of the operator's pipeline writes job_fields.prefectures and location_scope, and the table job_prefectures) -------------------------------------
const { PREFECTURES } = await import('./prefectures.mjs');
const { ToolError } = await import('./errors.mjs');
const { placesInfo, prefecturesOf, scopeOf } = await import('./fields.mjs');
// postings in every state: no row, not looked at, looked at and no place found, one prefecture, two, only a flag, a prefecture and flags
const P_ROWS = [
  ['u/none', null], ['u/unseen', { prefectures: null, scope: null }], ['u/empty', { prefectures: [], scope: [] }],
  ['u/tokyo', { prefectures: ['東京都'], scope: [] }], ['u/osaka', { prefectures: ['大阪府'], scope: [] }], ['u/both', { prefectures: ['東京都', '大阪府'], scope: [] }],
  ['u/nationwide', { prefectures: [], scope: ['nationwide'] }], ['u/remote', { prefectures: [], scope: ['remote'] }], ['u/overseas', { prefectures: [], scope: ['overseas'] }],
  ['u/tokyo-overseas', { prefectures: ['東京都'], scope: ['overseas', 'remote'] }], ['u/kanto-nationwide', { prefectures: ['神奈川県', '埼玉県'], scope: ['nationwide'] }],
  ['u/hokkaido', { prefectures: ['北海道'], scope: [] }],
];
const placesDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  db.exec('CREATE TABLE job_fields (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, employment_types TEXT, part_time_only INTEGER, prefectures TEXT, location_scope TEXT, PRIMARY KEY (hojin_bango, final_url))');
  db.exec('CREATE TABLE job_prefectures (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, prefecture TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, prefecture))');
  for (const [url, place] of P_ROWS) {
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run('1', url);
    if (!place) continue;
    db.prepare('INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only, prefectures, location_scope) VALUES (?, ?, ?, 0, ?, ?)').run('1', url, '[]', place.prefectures && JSON.stringify(place.prefectures), place.scope && JSON.stringify(place.scope));
    for (const name of place.prefectures ?? []) db.prepare('INSERT INTO job_prefectures VALUES (?, ?, ?)').run('1', url, name);
  }
  return db;
};
const placeRow = (place) => ({ prefectures: place?.prefectures ? JSON.stringify(place.prefectures) : null, location_scope: place?.scope ? JSON.stringify(place.scope) : null }); // what store.mjs reads: NULLs without a row

test('placesInfo says whether the file has the columns, the table and the primary key that the prefecture condition needs, and what is missing if not; and whether it has the two columns that came later', () => {
  const db = new DatabaseSync(':memory:');
  const no = (reason) => ({ available: false, reason, source: false, estimates: false });
  assert.deepEqual(placesInfo(db), no('the file has no table job_fields'));
  db.exec('CREATE TABLE job_fields (hojin_bango TEXT, final_url TEXT, employment_types TEXT, part_time_only INTEGER)');
  assert.deepEqual(placesInfo(db), no('table job_fields has no column prefectures, location_scope'));
  db.exec('ALTER TABLE job_fields ADD COLUMN prefectures TEXT');
  assert.deepEqual(placesInfo(db), no('table job_fields has no column location_scope'));
  db.exec('ALTER TABLE job_fields ADD COLUMN location_scope TEXT');
  assert.deepEqual(placesInfo(db), no('the file has no table job_prefectures'));
  db.exec('CREATE TABLE job_prefectures (hojin_bango TEXT, final_url TEXT, pref TEXT)');
  assert.deepEqual(placesInfo(db), no('table job_prefectures has no column prefecture'));
  db.exec('DROP TABLE job_prefectures; CREATE TABLE job_prefectures (hojin_bango TEXT, final_url TEXT, prefecture TEXT)');
  assert.deepEqual(placesInfo(db), no('table job_prefectures has no index on (hojin_bango, final_url, prefecture): looking a posting up would read the whole table'));
  db.exec('CREATE INDEX by_prefecture ON job_prefectures (prefecture, hojin_bango, final_url)');
  assert.equal(placesInfo(db).available, false, 'an index that does not start with the posting is no help');
  db.exec('CREATE UNIQUE INDEX by_posting ON job_prefectures (hojin_bango, final_url, prefecture)');
  assert.deepEqual(placesInfo(db), { available: true, reason: null, source: false, estimates: false });
  db.exec('DROP TABLE job_prefectures; CREATE TABLE job_prefectures (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, prefecture TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, prefecture)) WITHOUT ROWID');
  assert.deepEqual(placesInfo(db), { available: true, reason: null, source: false, estimates: false }, 'a table without rowid has its key as the table');
  db.exec('ALTER TABLE job_fields ADD COLUMN location_source TEXT');
  assert.deepEqual(placesInfo(db), { available: true, reason: null, source: true, estimates: false }, 'where a place came from');
  db.exec('ALTER TABLE job_fields ADD COLUMN estimated_prefecture TEXT');
  assert.deepEqual(placesInfo(db), { available: true, reason: null, source: true, estimates: true }, 'and the head office as an estimate');
  db.close();
  const complete = placesDb();
  assert.deepEqual(placesInfo(complete), { available: true, reason: null, source: false, estimates: false });
  complete.close();
});

test('prefecturesOf and scopeOf read the JSON lists of job_fields: known names and flags only, once each, in the order of the tables; anything else says nothing', () => {
  assert.deepEqual(prefecturesOf('["大阪府","東京都"]'), ['東京都', '大阪府'], 'north to south, as PREFECTURES lists them');
  assert.deepEqual(prefecturesOf('["東京都","東京都","Atlantis","東京"]'), ['東京都'], 'a name that is not a canonical one is not a prefecture');
  for (const nothing of ['[]', null, undefined, '', 'not json', '{"東京都":1}', '"東京都"', '12', 7, ['東京都']]) assert.deepEqual(prefecturesOf(nothing), [], String(nothing));
  assert.deepEqual(scopeOf('["remote","overseas","remote","bogus"]'), ['overseas', 'remote'], 'overseas, nationwide, remote');
  for (const nothing of ['[]', null, undefined, '', 'nationwide', '{}']) assert.deepEqual(scopeOf(nothing), [], String(nothing));
});

test('the prefecture: SQL for a few candidates, SQL for every posting and the test on a row read keep the same postings; a nationwide, remote or place-less posting names no prefecture and passes only with include_unstated, an overseas one never', () => {
  const db = placesDb();
  const FILTERS = [{ prefecture: ['東京'] }, { prefecture: ['Tokyo', '大阪府'] }, { prefecture: ['神奈川'] }, { prefecture: ['hokkaido'] }, { prefecture: ['沖縄県'] }, { prefecture: PREFECTURES.map(([name]) => name) }, { prefecture: ['東京都', '東京', 'Tokyo'] }];
  for (const includeUnstated of [false, true]) {
    for (const filter of FILTERS) {
      const conditions = layer4Conditions(filter, { includeUnstated });
      const expected = P_ROWS.filter(([, place]) => conditions.every((c) => c.accepts(placeRow(place)))).map(([url]) => url).sort();
      const params = [];
      const bind = (v) => { params.push(v); return '?'; };
      const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      params.length = 0;
      const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
      assert.ok(conditions.every((c) => c.index === null), 'no token in the search index: asked in SQL, so the index made before stays good');
    }
  }
  const pass = (filter, includeUnstated = false) => P_ROWS.filter(([, place]) => layer4Conditions(filter, { includeUnstated }).every((c) => c.accepts(placeRow(place)))).map(([url]) => url);
  assert.deepEqual(pass({ prefecture: ['東京'] }), ['u/tokyo', 'u/both', 'u/tokyo-overseas']);
  assert.deepEqual(pass({ prefecture: ['Tokyo'] }), pass({ prefecture: ['東京都'] }));
  assert.deepEqual(pass({ prefecture: ['大阪', 'hokkaido'] }), ['u/osaka', 'u/both', 'u/hokkaido'], 'any of them');
  assert.deepEqual(pass({ prefecture: ['神奈川'] }), ['u/kanto-nationwide'], 'a nationwide posting that names prefectures is in them');
  assert.deepEqual(pass({ prefecture: ['沖縄'] }), [], 'a nationwide posting is not in a prefecture it does not name');
  assert.deepEqual(pass({ prefecture: ['東京'] }, true), ['u/none', 'u/unseen', 'u/empty', 'u/tokyo', 'u/both', 'u/nationwide', 'u/remote', 'u/tokyo-overseas'], 'with the flag also those that name no prefecture (no row, not looked at, none found, nationwide, remote); not osaka, hokkaido, kanto, nor the overseas posting');
  assert.deepEqual(pass({ prefecture: ['沖縄'] }, true), ['u/none', 'u/unseen', 'u/empty', 'u/nationwide', 'u/remote']);
  assert.equal(pass({ prefecture: PREFECTURES.map(([name]) => name) }).length, 6, 'every prefecture asked for: every posting that names one');
  assert.deepEqual(pass({}), P_ROWS.map(([url]) => url));
  db.close();
});

test('prefecture not stated (what a condition on the prefecture leaves out by default): the postings that name none and are not overseas, three ways that agree, whatever prefectures were asked for', () => {
  const db = placesDb();
  for (const filter of [{ prefecture: ['東京'] }, { prefecture: ['沖縄県'] }, { prefecture: PREFECTURES.map(([name]) => name) }]) {
    const conditions = layer4Conditions(filter, { notStating: 'prefecture' });
    assert.deepEqual(conditions.map((c) => c.name), ['prefecture not stated']);
    const expected = P_ROWS.filter(([, place]) => conditions.every((c) => c.accepts(placeRow(place)))).map(([url]) => url).sort();
    const params = [];
    const bind = (v) => { params.push(v); return '?'; };
    const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
    params.length = 0;
    const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
    assert.deepEqual(store, expected, `store ${JSON.stringify(filter)}`);
    assert.deepEqual(bulk, expected, `vector search ${JSON.stringify(filter)}`);
    assert.deepEqual(expected, ['u/empty', 'u/nationwide', 'u/none', 'u/remote', 'u/unseen'], 'no row, not looked at, none found, nationwide, remote: the ones include_unstated adds; not the overseas posting, which is placed');
    assert.ok(conditions.every((c) => c.index === null));
  }
  // what include_unstated adds to a condition on the prefecture is exactly these
  const matched = P_ROWS.filter(([, place]) => layer4Conditions({ prefecture: ['東京'] }).every((c) => c.accepts(placeRow(place)))).map(([url]) => url);
  const lenient = P_ROWS.filter(([, place]) => layer4Conditions({ prefecture: ['東京'] }, { includeUnstated: true }).every((c) => c.accepts(placeRow(place)))).map(([url]) => url);
  const unstated = P_ROWS.filter(([, place]) => layer4Conditions({ prefecture: ['東京'] }, { notStating: 'prefecture' }).every((c) => c.accepts(placeRow(place)))).map(([url]) => url);
  assert.deepEqual([...matched, ...unstated].sort(), lenient.sort());
  db.close();
});

// ---- the head office as an estimate (job_fields.estimated_prefecture; retrieval pilot 2026-10-21) ------------------------------------------------------------------------------
// The same rows with the column that came later, and postings that name no place and are estimated in a prefecture: include_unstated adds a posting that names none to the prefectures it is
// estimated in only (and to all when it has no estimate); a posting that names a place, or is overseas, is as before.
const E_ROWS = [...P_ROWS.map(([url, place]) => [url, place, null]), ['u/est-tokyo', { prefectures: [], scope: [] }, '東京都'], ['u/est-osaka', { prefectures: [], scope: [] }, '大阪府'], ['u/est-sapporo', { prefectures: [], scope: [] }, '北海道']];
const estimatesDb = () => {
  const db = placesDb();
  db.exec('ALTER TABLE job_fields ADD COLUMN estimated_prefecture TEXT');
  for (const [url, place, estimated] of E_ROWS.slice(P_ROWS.length)) {
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run('1', url);
    db.prepare('INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only, prefectures, location_scope, estimated_prefecture) VALUES (?, ?, ?, 0, ?, ?, ?)').run('1', url, '[]', JSON.stringify(place.prefectures), JSON.stringify(place.scope), estimated);
  }
  return db;
};
const eRow = (place, estimated) => ({ ...placeRow(place), estimated_prefecture: estimated });

test('with the estimates: include_unstated adds a posting that names no place to the prefecture it is estimated in only, three ways that agree; what it adds is what prefecture not stated counts', () => {
  const db = estimatesDb();
  const FILTERS = [{ prefecture: ['東京'] }, { prefecture: ['Tokyo', '大阪府'] }, { prefecture: ['北海道'] }, { prefecture: ['沖縄県'] }, { prefecture: PREFECTURES.map(([name]) => name) }];
  const check = (conditions, label) => {
    const expected = E_ROWS.filter(([, place, estimated]) => conditions.every((c) => c.accepts(eRow(place, estimated)))).map(([url]) => url).sort();
    const params = [];
    const bind = (v) => { params.push(v); return '?'; };
    const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
    params.length = 0;
    const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
    assert.deepEqual(store, expected, `store ${label}`);
    assert.deepEqual(bulk, expected, `vector search ${label}`);
    return expected;
  };
  for (const filter of FILTERS) {
    for (const includeUnstated of [false, true]) check(layer4Conditions(filter, { includeUnstated, estimates: true }), JSON.stringify({ filter, includeUnstated }));
    const stated = check(layer4Conditions(filter, { estimates: true }), 'stated');
    const lenient = check(layer4Conditions(filter, { includeUnstated: true, estimates: true }), 'lenient');
    const unstated = check(layer4Conditions(filter, { notStating: 'prefecture', estimates: true }), 'not stated');
    assert.deepEqual([...stated, ...unstated].sort(), lenient, `${JSON.stringify(filter)}: include_unstated adds exactly the postings that are counted as not stated`);
  }
  const lenient = (names) => E_ROWS.filter(([, place, estimated]) => layer4Conditions({ prefecture: names }, { includeUnstated: true, estimates: true }).every((c) => c.accepts(eRow(place, estimated)))).map(([url]) => url);
  assert.deepEqual(lenient(['東京']), ['u/none', 'u/unseen', 'u/empty', 'u/tokyo', 'u/both', 'u/nationwide', 'u/remote', 'u/tokyo-overseas', 'u/est-tokyo'], 'estimated in Tokyo: added; estimated in Osaka or Sapporo: not');
  assert.deepEqual(lenient(['沖縄']), ['u/none', 'u/unseen', 'u/empty', 'u/nationwide', 'u/remote'], 'estimated in no prefecture asked for: not added; no estimate: added as before');
  assert.deepEqual(lenient(['大阪', '北海道']), ['u/none', 'u/unseen', 'u/empty', 'u/osaka', 'u/both', 'u/nationwide', 'u/remote', 'u/hokkaido', 'u/est-osaka', 'u/est-sapporo']);
  // without the estimates (a file made before the column), nothing changes: every posting that names none is added to every prefecture
  const before = E_ROWS.filter(([, place, estimated]) => layer4Conditions({ prefecture: ['沖縄'] }, { includeUnstated: true }).every((c) => c.accepts(eRow(place, estimated)))).map(([url]) => url);
  assert.deepEqual(before, ['u/none', 'u/unseen', 'u/empty', 'u/nationwide', 'u/remote', 'u/est-tokyo', 'u/est-osaka', 'u/est-sapporo']);
  db.close();
});

test('prefecture takes 1 to 47 names in any of the three forms and refuses the rest with a tool error that shows the forms; what reaches SQL is only the canonical names, bound', () => {
  const asked = (names) => layer4Conditions({ prefecture: names });
  assert.equal(asked(['東京', 'Tokyo', '東京都']).length, 1);
  const where = whereOf(asked(['東京', 'Tokyo', '大阪', 'osaka-fu', 'Kyoto']));
  assert.deepEqual(where.params, ['東京都', '大阪府', '京都府'], 'once each, canonical');
  assert.equal((where.sql.match(/\?/g) ?? []).length, 3);
  assert.doesNotMatch(where.sql, /東京|大阪|京都/, 'no name in the text');
  for (const bad of [['Atlantis'], ['東京都千代田区'], ['東京', 'x'], ["東京' OR 1=1 --"], [''], [7], [null], ['東京\u0000']]) {
    assert.throws(() => asked(bad), (e) => e instanceof ToolError && /is not a prefecture/.test(e.message) && /東京都/.test(e.message) && /東京/.test(e.message) && /Tokyo/.test(e.message) && e.message.length < 400, JSON.stringify(bad));
  }
  for (const bad of [[], null, 'Tokyo', 5, {}, PREFECTURES.map(([name]) => name).concat('東京都')]) assert.throws(() => asked(bad), RangeError, JSON.stringify(bad)?.slice(0, 40));
  assert.equal(asked(PREFECTURES.map(([name]) => name)).length, 1, '47 is the most');
  assert.throws(() => asked(['x'.repeat(200)]), (e) => /^"x{40}" is not a prefecture/.test(e.message), 'the name is shown cut short');
});

// ---- the company type: what kind of business the employer is (a step of the operator's pipeline writes company_tags, one row per company) ----------------------------------------------
const { COMPANY_TAGS, companyTagsInfo } = await import('./fields.mjs');
// postings of companies in every state: no row, each tag, a secondary, a tag that is NULL-secondary
const C_JOBS = [['c1/none', 'NOROW'], ['c2/product', 'PROD'], ['c3/staffing', 'STAFF'], ['c4/si-with-staffing-secondary', 'SI'], ['c5/unknown', 'UNK'], ['c6/other', 'OTHER'], ['c7/product-two', 'PROD'], ['c8/staffing-with-si', 'STAFF2']];
const C_TAGS = { PROD: ['product', null], STAFF: ['staffing', null], SI: ['si_contract', 'staffing'], UNK: ['unknown', null], OTHER: ['other_industry', 'product'], STAFF2: ['staffing', 'si_contract'] };
const companyDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT)');
  db.exec('CREATE TABLE company_tags (hojin_bango TEXT PRIMARY KEY, tag TEXT NOT NULL, secondary TEXT, evidence TEXT)');
  for (const [url, company] of C_JOBS) db.prepare('INSERT INTO jobs VALUES (?, ?)').run(company, url);
  for (const [company, [tag, secondary]] of Object.entries(C_TAGS)) db.prepare('INSERT INTO company_tags (hojin_bango, tag, secondary, evidence) VALUES (?, ?, ?, ?)').run(company, tag, secondary, 'quote');
  return db;
};
const taggedRow = (url) => { const company = C_JOBS.find(([u]) => u === url)[1]; const [tag, secondary] = C_TAGS[company] ?? [null, null]; return { hojin_bango: company, company_tag: tag, company_secondary: secondary }; }; // what store.mjs reads of a posting

test('companyTagsInfo says whether the file has the table of company types, and whether it has the secondary', () => {
  assert.deepEqual(COMPANY_TAGS, ['product', 'si_contract', 'staffing', 'other_industry', 'unknown']);
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(companyTagsInfo(db), { available: false, reason: 'the file has no table company_tags', secondary: false });
  db.exec('CREATE TABLE company_tags (hojin_bango TEXT PRIMARY KEY, kind TEXT)');
  assert.deepEqual(companyTagsInfo(db), { available: false, reason: 'table company_tags has no column tag', secondary: false });
  db.exec('DROP TABLE company_tags; CREATE TABLE company_tags (hojin_bango TEXT PRIMARY KEY, tag TEXT NOT NULL)');
  assert.deepEqual(companyTagsInfo(db), { available: true, reason: null, secondary: false }, 'a file without the secondary is served without it');
  db.exec('DROP TABLE company_tags; CREATE TABLE company_tags (hojin_bango TEXT PRIMARY KEY, tag TEXT NOT NULL, secondary TEXT, evidence TEXT, model TEXT)');
  assert.deepEqual(companyTagsInfo(db), { available: true, reason: null, secondary: true });
  db.close();
});

test('company_type keeps the postings of companies of the types asked for and exclude_company_type leaves out those of the types it names, on the tag only; a company with no row fails the one and passes the other, unless include_unstated lets it through the first', () => {
  const db = companyDb();
  const FILTERS = [{ company_type: ['product'] }, { company_type: ['staffing'] }, { company_type: ['product', 'si_contract'] }, { company_type: ['unknown'] }, { company_type: [...COMPANY_TAGS] }, { exclude_company_type: ['staffing'] }, { exclude_company_type: ['staffing', 'unknown'] },
    { exclude_company_type: [...COMPANY_TAGS] }, { company_type: ['product', 'other_industry'], exclude_company_type: ['other_industry'] }, { company_type: ['staffing'], exclude_company_type: ['staffing'] }];
  for (const includeUnstated of [false, true]) {
    for (const filter of FILTERS) {
      const conditions = layer4Conditions(filter, { includeUnstated });
      const expected = C_JOBS.filter(([url]) => conditions.every((c) => c.accepts(taggedRow(url)))).map(([url]) => url).sort();
      const params = [];
      const bind = (v) => { params.push(v); return '?'; };
      const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      params.length = 0;
      const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
      assert.deepEqual(store, expected, `store ${JSON.stringify({ filter, includeUnstated })}`);
      assert.deepEqual(bulk, expected, `vector search ${JSON.stringify({ filter, includeUnstated })}`);
      assert.ok(conditions.every((c) => c.index === null), 'no token in the search index: asked in SQL');
    }
  }
  const pass = (filter, includeUnstated = false) => C_JOBS.filter(([url]) => layer4Conditions(filter, { includeUnstated }).every((c) => c.accepts(taggedRow(url)))).map(([url]) => url);
  assert.deepEqual(pass({ company_type: ['product'] }), ['c2/product', 'c7/product-two'], 'the secondary of c6 (product) does not count');
  assert.deepEqual(pass({ company_type: ['staffing'] }), ['c3/staffing', 'c8/staffing-with-si'], 'nor does the secondary of c4');
  assert.deepEqual(pass({ exclude_company_type: ['staffing'] }), ['c1/none', 'c2/product', 'c4/si-with-staffing-secondary', 'c5/unknown', 'c6/other', 'c7/product-two'], 'a company with no row passes; one with staffing as its secondary only does too');
  assert.deepEqual(pass({ company_type: ['product'] }, true), ['c1/none', 'c2/product', 'c5/unknown', 'c7/product-two'], 'with the flag also the companies that have no tag, or have the tag unknown; not the other types');
  assert.deepEqual(pass({ exclude_company_type: ['staffing'] }, true), pass({ exclude_company_type: ['staffing'] }), 'the flag changes nothing for an exclusion: a company with no row passes it anyway');
  assert.deepEqual(pass({ company_type: ['unknown'] }), ['c5/unknown'], 'unknown can be asked for by name');
  assert.deepEqual(pass({ company_type: ['staffing'], exclude_company_type: ['staffing'] }), []);
  assert.deepEqual(pass({ company_type: ['product', 'other_industry'], exclude_company_type: ['other_industry'] }), ['c2/product', 'c7/product-two']);
  db.close();
});

test('company_type not stated (what a condition on the type leaves out by default): the postings of a company with no tag or tagged unknown, three ways that agree; exclude_company_type has none', () => {
  const db = companyDb();
  for (const filter of [{ company_type: ['product'] }, { company_type: ['staffing'], exclude_company_type: ['other_industry'] }, { company_type: [...COMPANY_TAGS] }]) {
    const conditions = layer4Conditions(filter, { notStating: 'company_type' });
    assert.ok(conditions.some((c) => c.name === 'company_type not stated'));
    assert.equal(conditions.length, Object.keys(filter).length, 'the other condition is as it was');
    if ('exclude_company_type' in filter) assert.ok(conditions.some((c) => c.name === 'exclude_company_type'));
  }
  const conditions = layer4Conditions({ company_type: ['product'] }, { notStating: 'company_type' });
  const expected = C_JOBS.filter(([url]) => conditions.every((c) => c.accepts(taggedRow(url)))).map(([url]) => url).sort();
  assert.deepEqual(expected, ['c1/none', 'c5/unknown'], 'a company with no row, and one the model could not place');
  const params = [];
  const bind = (v) => { params.push(v); return '?'; };
  const store = db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${conditions.map((c) => `(${c.sql('j', bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
  params.length = 0;
  const bulk = db.prepare(`SELECT final_url AS url FROM jobs WHERE ${conditions.map((c) => `(${c.bulk(bind)})`).join(' AND ')}`).all(...params).map((r) => r.url).sort();
  assert.deepEqual(store, expected, 'store');
  assert.deepEqual(bulk, expected, 'vector search');
  assert.ok(conditions.every((c) => c.index === null));
  // what include_unstated adds to company_type is exactly these
  const matched = C_JOBS.filter(([url]) => layer4Conditions({ company_type: ['product'] }).every((c) => c.accepts(taggedRow(url)))).map(([url]) => url);
  const lenient = C_JOBS.filter(([url]) => layer4Conditions({ company_type: ['product'] }, { includeUnstated: true }).every((c) => c.accepts(taggedRow(url)))).map(([url]) => url);
  assert.deepEqual([...matched, ...expected].sort(), lenient.sort());
  // a tag that was asked for is not "not stated": a company tagged unknown matches company_type: ['unknown'] and is not counted among the postings the condition left out (review of slices 4 to 6)
  for (const [filter, left] of [[{ company_type: ['unknown'] }, ['c1/none']], [{ company_type: ['unknown', 'product'] }, ['c1/none']], [{ company_type: ['product'] }, ['c1/none', 'c5/unknown']]]) {
    const turned = layer4Conditions(filter, { notStating: 'company_type' });
    const got = C_JOBS.filter(([url]) => turned.every((c) => c.accepts(taggedRow(url)))).map(([url]) => url).sort();
    assert.deepEqual(got, left, JSON.stringify(filter));
    const params2 = [];
    const bind2 = (v) => { params2.push(v); return '?'; };
    assert.deepEqual(db.prepare(`SELECT final_url AS url FROM jobs j WHERE ${turned.map((c) => `(${c.sql('j', bind2)})`).join(' AND ')}`).all(...params2).map((r) => r.url).sort(), left, `store ${JSON.stringify(filter)}`);
    params2.length = 0;
    assert.deepEqual(db.prepare(`SELECT final_url AS url FROM jobs WHERE ${turned.map((c) => `(${c.bulk(bind2)})`).join(' AND ')}`).all(...params2).map((r) => r.url).sort(), left, `vector search ${JSON.stringify(filter)}`);
    const asked = C_JOBS.filter(([url]) => layer4Conditions(filter).every((c) => c.accepts(taggedRow(url)))).map(([url]) => url);
    const lenientToo = C_JOBS.filter(([url]) => layer4Conditions(filter, { includeUnstated: true }).every((c) => c.accepts(taggedRow(url)))).map(([url]) => url);
    assert.deepEqual([...asked, ...got].sort(), lenientToo.sort(), `what the flag adds is what is counted: ${JSON.stringify(filter)}`);
  }
  db.close();
});

test('the types are a set of the five tags, once each at most; anything else is refused before it reaches SQL, and what reaches it is bound', () => {
  for (const name of ['company_type', 'exclude_company_type']) {
    for (const bad of [[], ['x'], ['product', 'Product'], 'staffing', [''], [undefined], ["product') OR 1=1 --"], [...COMPANY_TAGS, 'product'], null, 7]) assert.throws(() => layer4Conditions({ [name]: bad }), RangeError, `${name} ${JSON.stringify(bad)}`);
  }
  const where = whereOf(layer4Conditions({ company_type: ['product', 'staffing'], exclude_company_type: ['unknown'] }));
  assert.deepEqual(where.params, ['product', 'staffing', 'unknown']);
  assert.equal((where.sql.match(/\?/g) ?? []).length, 3);
});
