// Run: node --test mcp/order-snapshot.test.mjs
// filter_jobs lists every posting that matches, in the neutral order (companies take turns, newest first within a company) or in a sort, and takes a page of the list. The order needs of each posting its company, its URL
// and its two dates; the dates are stored behind the text of the posting, and SQLite walks the pages of the text to reach them, so reading them for the 128,000 postings of a call was most of its time (the speed gate
// of the operator: filter_jobs p95 over 1,000 ms at concurrency 4 on a serving file of 2026-10-27). store.mjs keeps the four values in memory, made at start in the HTTP mode or at the first list, and uses them
// while the file is the one they were read from (PRAGMA data_version); a file that changes under the server is read again, as it always was. The answers must not change: here the order with the snapshot is
// the order without it, for every sort and for several sets of conditions, and a changed file is read again.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { resolveConfig } from './config.mjs';
import { conditionsOf } from './fields.mjs';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openStore } = await import('./store.mjs');
const tmp = tempDir();
after(() => tmp.remove());

// companies A, B and C, with postings of every kind of date: a day, none, a day after the day it was fetched (it cannot have been posted then), and a posting that was never fetched
const COMPANIES = [['0999000002001', 'A社', 100, null, null, null, null], ['0999000002002', 'B社', 100, null, null, null, null], ['0999000002004', 'C社', 100, null, null, null, null]];
const job = (company, n, posted, extra = {}) => [company, `https://example.test/${company}/${n}`, 'hrmos', `title ${company} ${n}`, '東京都', '正社員', posted, `text ${n}`, extra];
const JOBS = [
  job('0999000002001', 1, '2026-09-01'), job('0999000002001', 2, '2026-09-03'), job('0999000002001', 3, null), job('0999000002001', 4, '2026-12-31'), job('0999000002001', 5, '2026-09-03'),
  job('0999000002002', 1, '2026-08-15'), job('0999000002002', 2, '2026-10-01'), job('0999000002002', 3, '2026-10-01T09:00:00+09:00'), job('0999000002002', 4, 'not a date'), job('0999000002002', 5, '2026-09-30', { fetched_at: null }),
  job('0999000002004', 1, '2026-09-10'), job('0999000002004', 2, '2026-09-11'), job('0999000002004', 3, null), job('0999000002004', 4, '2026-09-10'), job('0999000002004', 5, '2026-07-01'),
];
const urlOf = (company, n) => `https://example.test/${company}/${n}`;
const LAYER4 = {
  [urlOf('0999000002001', 1)]: { salary_period: 'month', salary_min_jpy: 300000, salary_max_jpy: 400000, ja_requirement: 'required', required_experience_years: 3 },
  [urlOf('0999000002001', 2)]: { salary_period: 'year', salary_min_jpy: 6000000, ja_requirement: 'either', required_experience_years: 0 },
  [urlOf('0999000002002', 1)]: { salary_period: 'month', salary_min_jpy: 450000, ja_requirement: 'required', required_experience_years: 5 },
  [urlOf('0999000002002', 2)]: { salary_period: 'hour', salary_min_jpy: 1500, ja_requirement: 'not_required' },
  [urlOf('0999000002004', 1)]: { salary_period: 'month', salary_max_jpy: 500000, ja_requirement: 'required', required_experience_years: 1 },
  [urlOf('0999000002004', 2)]: { salary_period: 'month', salary_min_jpy: 350000, required_experience_years: 2 },
};
const FIELDS = Object.fromEntries(JOBS.map(([, url], i) => [url, i % 4 === 3 ? ['part_time'] : ['regular']]));

const SORTS = [undefined, { sort: 'newest' }, { sort: 'salary' }, { sort: 'experience_fit', years: 2 }];
const CONDITIONS = {
  none: () => [],
  japanese: () => conditionsOf({ filter: { japanese: ['required'] } }),
  salary: () => conditionsOf({ filter: { salary: { at_least: 300000, period: 'month' } } }),
  strict: () => conditionsOf({ filter: { japanese: ['required', 'either'] }, includeUnstated: false }),
  employment: () => conditionsOf({ employment: ['regular'] }),
};

const open = (path, tuning = {}, settings = {}) => openStore(resolveConfig({ db: path, ...settings }), tuning, () => {});

test('the order of a list is the same with the snapshot of the dates and without it: every sort, several sets of conditions, the company and the sources of a call', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'same'), { companies: COMPANIES, jobs: JOBS, fields: FIELDS, layer4: LAYER4 });
  const fast = await open(path), slow = await open(path, { orderSnapshot: false });
  try {
    const made = fast.preloadOrder();
    assert.equal(made.rows, JOBS.length, 'the snapshot holds every posting of the file');
    assert.equal(slow.preloadOrder().rows, 0, 'switched off: nothing is held');
    for (const [name, conditions] of Object.entries(CONDITIONS)) {
      for (const sort of SORTS) {
        for (const call of [{}, { companyIds: ['0999000002002'] }, { companyIds: ['0999000002001', '0999000002004'] }, { sources: ['hrmos'] }]) {
          const label = `${name} ${JSON.stringify(sort)} ${JSON.stringify(call)}`;
          const one = fast.filtered({ ...call, conditions: conditions() }).ordered(sort), other = slow.filtered({ ...call, conditions: conditions() }).ordered(sort);
          assert.deepEqual(one, other, label);
        }
      }
    }
    const everything = fast.filtered({ conditions: [] }).ordered(undefined);
    assert.equal(everything.length, JOBS.length, 'the list is all there is');
    assert.equal(new Set(everything).size, JOBS.length, 'each posting once');
    assert.deepEqual(everything.slice(0, 3).map((rid) => fast.jobByRowid(rid).hojin_bango).sort(), ['0999000002001', '0999000002002', '0999000002004'], 'the first turn: one posting of each company');
  } finally { fast.close(); slow.close(); }
});

test('a file that changes under the server is read again: the snapshot is used only while the file is the one it was made from', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'changes'), { companies: COMPANIES, jobs: JOBS, fields: FIELDS, layer4: LAYER4 });
  const store = await open(path);
  try {
    store.preloadOrder();
    const before = store.filtered({ conditions: [] }).ordered({ sort: 'newest' });
    const writer = new DatabaseSync(path);
    writer.prepare('UPDATE jobs SET date_posted = ? WHERE final_url = ?').run('2026-10-05', urlOf('0999000002004', 5)); // the oldest posting becomes the newest (a day before the day it was fetched, 2026-10-10)
    writer.close();
    const after = store.filtered({ conditions: [] }).ordered({ sort: 'newest' });
    assert.notDeepEqual(after, before, 'the change is seen');
    const fresh = await open(path, { orderSnapshot: false });
    try { assert.deepEqual(after, fresh.filtered({ conditions: [] }).ordered({ sort: 'newest' }), 'and it is what a store that never had a snapshot says'); } finally { fresh.close(); }
    assert.equal(store.jobByRowid(after[0]).final_url, urlOf('0999000002004', 5), 'the posting that was changed is first in the newest order');
  } finally { store.close(); }
});

// ---- public mode: the postings that are not served, held in memory --------------------------------------------------------------------------------------------------------------
// In public mode every list and count asked of each row whether ai_restricted = 0, and ai_restricted is stored behind the text of the posting like the two dates: on the serving file 2026-10-28b a call with a condition that
// looks the posting up in job_fields took 150 ms with the test and 73 ms without it (the same call in the mode that serves restricted postings), and the speed gate of the public version was at 807 ms with a spike of
// 1,125 at concurrency 4. The snapshot holds the rows that are not served (restricted, or with no verdict: NULL counts as restricted) and the statements leave them out by that list, which is empty for a file made without
// restricted postings and then costs nothing.
const withExtra = (one, extra) => [...one.slice(0, 8), { ...one[8], ...extra }];
const PUBLIC_JOBS = JOBS.map((one, i) => (i === 2 || i === 12 ? withExtra(one, { ai_restricted: 1 }) : i === 7 ? withExtra(one, { ai_restricted: null }) : one));

test('public mode: lists, counts and the counts of what a call leaves out are the same with the snapshot as without it, and the postings that are not served (restricted, or with no verdict) are in none of them', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'public'), { companies: COMPANIES, jobs: PUBLIC_JOBS, fields: FIELDS, layer4: LAYER4 });
  const fast = await open(path, {}, { aiRestricted: 'exclude' }), slow = await open(path, { orderSnapshot: false }, { aiRestricted: 'exclude' }), serving = await open(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    const hidden = new Set(reader.prepare('SELECT rowid AS rid FROM jobs WHERE NOT COALESCE(+ai_restricted = 0, 0)').all().map((row) => row.rid));
    assert.equal(hidden.size, 3, 'two restricted and one with no verdict');
    assert.equal(fast.preloadOrder().rows, JOBS.length);
    assert.equal(serving.filtered({ conditions: [] }).ordered(undefined).length, JOBS.length, 'the mode that serves restricted postings lists all of them');
    for (const [name, conditions] of Object.entries(CONDITIONS)) {
      for (const sort of SORTS) {
        for (const call of [{}, { companyIds: ['0999000002002'] }, { companyIds: ['0999000002001', '0999000002004'] }, { sources: ['hrmos'] }]) {
          const label = `${name} ${JSON.stringify(sort)} ${JSON.stringify(call)}`;
          const one = fast.filtered({ ...call, conditions: conditions() }).ordered(sort);
          assert.deepEqual(one, slow.filtered({ ...call, conditions: conditions() }).ordered(sort), label);
          assert.ok(one.every((rid) => !hidden.has(rid)), `${label}: nothing that is not served`);
        }
      }
      assert.equal(fast.filtered({ conditions: conditions() }).count(), slow.filtered({ conditions: conditions() }).count(), `${name}: the count`);
    }
    assert.equal(fast.filtered({ conditions: [] }).ordered(undefined).length, JOBS.length - hidden.size, 'every posting that is served, once');
    const sets = Object.values(CONDITIONS).map((conditions) => conditions());
    for (const call of [{}, { companyIds: ['0999000002002'] }, { sources: ['hrmos'] }]) assert.deepEqual(fast.countEach(call, sets), slow.countEach(call, sets), `the counts of what a call leaves out ${JSON.stringify(call)}`);
  } finally { reader.close(); fast.close(); slow.close(); serving.close(); }
});

test('public mode: a posting that becomes restricted under the server is left out of the next list (the file is read again, as it always was)', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'public-changes'), { companies: COMPANIES, jobs: PUBLIC_JOBS, fields: FIELDS, layer4: LAYER4 });
  const store = await open(path, {}, { aiRestricted: 'exclude' });
  try {
    store.preloadOrder();
    const before = store.filtered({ conditions: [] }).ordered(undefined);
    const writer = new DatabaseSync(path);
    writer.prepare('UPDATE jobs SET ai_restricted = 1 WHERE final_url = ?').run(urlOf('0999000002001', 1));
    writer.close();
    const after = store.filtered({ conditions: [] }).ordered(undefined);
    assert.equal(after.length, before.length - 1);
    const fresh = await open(path, { orderSnapshot: false }, { aiRestricted: 'exclude' });
    try { assert.deepEqual(after, fresh.filtered({ conditions: [] }).ordered(undefined), 'and it is what a store with no snapshot says'); } finally { fresh.close(); }
  } finally { store.close(); }
});

// ---- a small call: a lookup for each of its few postings, not the list of every posting that passes ------------------------------------------------------------------------
// The bulk form of a condition makes the list of all the postings of the file that pass (17 to 33 ms), and is cheaper for the whole file; for the few postings of one company the lookup is 100 times cheaper (the review of
// e8c270e measured トルミ and visa at 1.4 ms, and 21 ms in bulk). So a call that names a company, or sources that hold at most LOOKUP_ROWS postings (20,000: the break-even), asks the conditions by lookup.
const spied = (conditions) => {
  const seen = { sql: 0, bulk: 0 };
  return { seen, conditions: conditions.map((condition) => ({ ...condition, sql: (...args) => { seen.sql++; return condition.sql(...args); }, bulk: (...args) => { seen.bulk++; return condition.bulk(...args); } })) };
};

test('the conditions of a call are asked by lookup when the call is small (a company, or sources of few postings) and in bulk when it is not: the list, the count and the counts of what a call leaves out', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'scope'), { companies: COMPANIES, jobs: JOBS, fields: FIELDS, layer4: LAYER4 });
  const store = await open(path), strict = await open(path, { lookupRows: 5 });
  try {
    const make = () => spied(CONDITIONS.japanese());
    const runs = (of) => [
      ['ordered', (conditions, call) => of.filtered({ ...call, conditions }).ordered(undefined)],
      ['count', (conditions, call) => of.filtered({ ...call, conditions }).count()],
      ['countEach', (conditions, call) => of.countEach(call, [conditions])],
    ];
    for (const [what, run] of runs(store)) {
      const wide = make(); run(wide.conditions, {});
      assert.ok(wide.seen.bulk > 0 && wide.seen.sql === 0, `${what}: no company, no source: in bulk (${JSON.stringify(wide.seen)})`);
      const company = make(); run(company.conditions, { companyIds: ['0999000002002'] });
      assert.ok(company.seen.sql > 0 && company.seen.bulk === 0, `${what}: a company: by lookup (${JSON.stringify(company.seen)})`);
      const small = make(); run(small.conditions, { sources: ['hrmos'] });
      assert.ok(small.seen.sql > 0 && small.seen.bulk === 0, `${what}: a source of 15 postings: by lookup (${JSON.stringify(small.seen)})`);
      const nowhere = make(); run(nowhere.conditions, { sources: ['no-such-source'] });
      assert.ok(nowhere.seen.sql > 0 && nowhere.seen.bulk === 0, `${what}: a source that holds nothing: by lookup (${JSON.stringify(nowhere.seen)})`);
    }
    for (const [what, run] of runs(strict)) {
      const large = make(); run(large.conditions, { sources: ['hrmos'] });
      assert.ok(large.seen.bulk > 0 && large.seen.sql === 0, `${what}: a source of more than 5 postings (lookupRows: 5): in bulk (${JSON.stringify(large.seen)})`);
      const company = make(); run(company.conditions, { companyIds: ['0999000002002'] });
      assert.ok(company.seen.sql > 0 && company.seen.bulk === 0, `${what}: a company is small whatever the limit (${JSON.stringify(company.seen)})`);
    }
    // and the answers are the same either way
    for (const call of [{}, { companyIds: ['0999000002002'] }, { sources: ['hrmos'] }, { sources: ['no-such-source'] }]) {
      assert.deepEqual(store.filtered({ ...call, conditions: CONDITIONS.japanese() }).ordered(undefined), strict.filtered({ ...call, conditions: CONDITIONS.japanese() }).ordered(undefined), JSON.stringify(call));
      assert.equal(store.filtered({ ...call, conditions: CONDITIONS.japanese() }).count(), strict.filtered({ ...call, conditions: CONDITIONS.japanese() }).count(), JSON.stringify(call));
      assert.deepEqual(store.countEach(call, [CONDITIONS.japanese(), CONDITIONS.salary()]), strict.countEach(call, [CONDITIONS.japanese(), CONDITIONS.salary()]), JSON.stringify(call));
    }
  } finally { store.close(); strict.close(); }
});

// ---- the size of the snapshot, as it is in memory ----------------------------------------------------------------------------------------------------------------------------
test('the log line and the answer of preloadOrder say the size the snapshot has in memory (a string is a header of 16 bytes and its characters rounded up to 8, an array 8 bytes a slot), not the number of characters', { skip }, async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'size'), { companies: COMPANIES, jobs: JOBS, fields: FIELDS, layer4: LAYER4 });
  const lines = [];
  const store = await openStore(resolveConfig({ db: path }), {}, (line) => lines.push(line));
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    const made = store.preloadOrder();
    const rows = reader.prepare('SELECT rowid AS rid, hojin_bango, final_url, date_posted, fetched_at FROM jobs').all();
    const size = Math.max(...rows.map((row) => row.rid)) + 1;
    const string = (text) => (text === null ? 0 : 16 + Math.ceil((/[^\x00-\xff]/.test(text) ? 2 * text.length : text.length) / 8) * 8);
    const expected = rows.reduce((sum, row) => sum + string(row.hojin_bango) + string(row.final_url) + string(row.date_posted) + string(row.fetched_at), 0) + 4 * (16 + 8 * size);
    assert.equal(made.bytes, expected, 'the strings and the four arrays');
    assert.ok(made.bytes > rows.reduce((sum, row) => sum + row.final_url.length + row.hojin_bango.length, 0) * 2, 'more than twice the characters of the URLs and the companies');
    const line = lines.find((one) => /^order: /.test(one));
    assert.ok(line, `a line about the order: ${lines.join(' | ')}`);
    const [, count, amount, unit] = /^order: (\d+) postings held in memory, ([\d.]+) (KB|MB), read in \d+ ms$/.exec(line) ?? [];
    assert.equal(Number(count), rows.length);
    assert.ok(Math.abs(Number(amount) * (unit === 'MB' ? 1048576 : 1024) - made.bytes) <= (unit === 'MB' ? 52429 : 52), `${amount} ${unit} is ${made.bytes} bytes`);
  } finally { reader.close(); store.close(); }
});
