// Run: node --test mcp/not-a-posting.test.mjs
// The list and search pages of recruiting sites are not served as postings, and a client that asks for one is told so, with the notice of a posting taken out of service. The loader's quality gate
// (jobs/quality.mjs, screenRow) keeps such pages out of the database as they are collected, but the main file, collected before the gate knew them, held 2,399 of them (1.3% of its rows, all
// search_page; 47 companies, 327 rows, had nothing else). This file holds the tests of the whole change:
//   - not-a-posting.mjs screenJobs: the gate is asked, row by row, and is the only judge (nothing of its rules is copied here)
//   - exclude-jobs.mjs --screen: the verdict goes into the table job_exclusions of the main file with the reason not_a_posting, and every reader of that table applies it at once (the server, build-serving.mjs,
//     the paid steps), so that the main-file server answers as the serving file does
//   - build-serving.mjs: the serving file leaves out every page the gate drops, whether or not the main file lists it, writes it into job_removals (id, reason and day, nothing of the page), and
//     verifyServing finds a page that got into the file all the same
//   - at the tools: such a page is in no search, count, facet, similar_jobs or get_company figure; get_job, similar_jobs (removed_seeds) and the lists that name a company say what it was; the main file and
//     the serving file say it in the same bytes (a check of the operator that compares the two files, not in this repository, holds them to it)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';
import { screenRow } from '../jobs/quality.mjs';

const { screenJobs } = await import('./not-a-posting.mjs');
const tmp = tempDir('jc-not-a-posting');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const ACME = '0999000002005', PEVLO = '0999000002001', TORUMI = '0999000002002';
// a company all of whose pages are lists (47 of the real file's companies are; 327 rows)
const LIST_ONLY = ['9999999999995', '一覧だけ株式会社', 50, 'https://listonly.example/', null, 'https://listonly.bizpla.example/', 'https://listonly.bizpla.example/'];
const COMPANIES_WITH_LISTS = [...COMPANIES, LIST_ONLY];
// [hojin_bango, url, source, title, location, employment_type, date_posted, text, extra]
const LIST_PEVLO = [PEVLO, 'https://pevlo.bizpla.example/job/index/slist/?area=13', 'html', '求人情報一覧 | 架空建設', '東京都', null, null, '募集職種の一覧です。LISTWORD 経理 / 施工管理 / 営業\n'];
const LIST_ONLY_1 = [LIST_ONLY[0], 'https://listonly.bizpla.example/job/index/slist/', 'html', '求人情報一覧', '東京都', null, null, '募集職種の一覧です。LISTWORD 営業 / 経理\n'];
const LIST_ONLY_2 = [LIST_ONLY[0], 'https://listonly.bizpla.example/job/index/slist/?page=2', 'html', '求人情報一覧 2ページ目', '東京都', null, null, '募集職種の一覧です。LISTWORD 企画 / 総務\n'];
// a posting page of the same site (kept), and a page at a list address whose JSON-LD says that it is one posting (the gate believes the site: kept, and the serving file, which has no JSON-LD, is told)
const DETAIL_PEVLO = [PEVLO, 'https://pevlo.bizpla.example/job/index/detail/1/', 'html', '経理スタッフ DETAILWORD', '東京都', '正社員', null, 'DETAILWORD 月次決算を担当します。\n'];
const JOB_POSTING = JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Accountant', description: 'Monthly closing.' });
const VOUCHED = [ACME, 'https://acme.bizpla.example/job/index/slist/?id=7', 'html', 'Accountant VOUCHEDWORD', '東京都', '正社員', null, 'VOUCHEDWORD Monthly closing in Tokyo.\n', { json_ld: JOB_POSTING }];
// the three other rules of the gate: a blank page, a template nobody filled in, a capture made before the script of the page had run
const BLANK = [TORUMI, 'https://careers.torumi.example/jobs/blank', 'html', '空白のページ', '長野県', null, null, ''];
const PLACEHOLDER = [TORUMI, 'https://careers.torumi.example/jobs/template', 'html', '募集要項', '長野県', null, null, '項目名1を入力してください\n内容1を入力してください\n'];
const BROKEN = [TORUMI, 'https://careers.torumi.example/jobs/broken', 'html', "' + title + '", '長野県', null, null, '$(document).ready(function () { render(); });\n'];
const KEY = (job) => `${job[0]} ${job[1]}`;

const unitJobs = [...FIXTURE_JOBS, LIST_PEVLO, LIST_ONLY_1, LIST_ONLY_2, DETAIL_PEVLO, VOUCHED, BLANK, PLACEHOLDER, BROKEN];
const unit = skip ? null : await makeFixtureDb(join(tmp.dir, 'unit'), { companies: COMPANIES_WITH_LISTS, jobs: unitJobs, withVectors: false });
const open = (path) => new DatabaseSync(path, { readOnly: true });

// ---- screenJobs: the gate is asked about every row, and its answer is taken as it is --------------------------------------------------------------------------------------------------
t('screenJobs asks the quality gate about every row of jobs and gives the rows it drops, with the rules that dropped them: the list pages, a blank page, a template nobody filled in, a broken capture', () => {
  const db = open(unit.path);
  try {
    const found = screenJobs(db);
    assert.equal(found.scanned, unitJobs.length, 'every row was looked at');
    // the truth, written out by hand: one row for each rule of the gate that drops
    assert.deepEqual(found.dropped.map((row) => [row.final_url, row.rules]).sort(), [
      [BLANK[1], ['no_text']],
      [BROKEN[1], ['broken_capture']],
      [LIST_ONLY_1[1], ['search_page']],
      [LIST_ONLY_2[1], ['search_page']],
      [LIST_PEVLO[1], ['search_page']],
      [PLACEHOLDER[1], ['placeholder_page']],
    ].sort());
    assert.deepEqual(found.byRule, { search_page: 3, no_text: 1, placeholder_page: 1, broken_capture: 1 });
    assert.ok(found.dropped.every((row) => typeof row.hojin_bango === 'string' && Object.keys(row).sort().join() === 'final_url,hojin_bango,rules'), 'a key and the rules, and nothing of the page');
    // ... and the gate itself, row by row, on the same rows: whatever it says, this says, so that a rule added to quality.mjs (a platform, a template) is a rule here at once
    const rows = db.prepare('SELECT hojin_bango, url, final_url, page_type, title, text, json_ld FROM jobs').all();
    const gate = rows.filter((row) => !screenRow(row).keep).map((row) => `${row.hojin_bango} ${row.final_url}`).sort();
    assert.deepEqual(found.dropped.map((row) => `${row.hojin_bango} ${row.final_url}`).sort(), gate);
    assert.equal(gate.length, 6);
  } finally { db.close(); }
});

t('a page at a list address whose JSON-LD says that it is one posting is kept, as the gate keeps it, and is reported as vouched for: the serving file has no JSON-LD and has to be told', () => {
  const db = open(unit.path);
  try {
    const found = screenJobs(db);
    assert.ok(!found.dropped.some((row) => row.final_url === VOUCHED[1]), 'kept');
    assert.deepEqual(found.vouched, [{ hojin_bango: ACME, final_url: VOUCHED[1] }], 'the one row that the JSON-LD saved; a row with no JSON-LD is never one');
    assert.equal(screenRow({ url: VOUCHED[1], final_url: VOUCHED[1], page_type: 'jd', title: 'x', text: 'x', json_ld: JOB_POSTING }).keep, true);
    assert.equal(screenRow({ url: VOUCHED[1], final_url: VOUCHED[1], page_type: 'jd', title: 'x', text: 'x', json_ld: null }).keep, false, 'the gate would drop it without the JSON-LD');
  } finally { db.close(); }
});

t('the postings of the fixtures of this folder are no list pages: nothing is dropped from them, so that no other test is changed by the screen', async () => {
  const { makeFullFixtureDb, makeRealSizedFixtureDb } = await import('./testdb.mjs');
  for (const [name, made] of [['fixture', await makeFixtureDb(join(tmp.dir, 'plain'), { withVectors: false })], ['full', await makeFullFixtureDb(join(tmp.dir, 'full'))], ['real-sized', await makeRealSizedFixtureDb(join(tmp.dir, 'real'))]]) {
    const db = open(made.path);
    try {
      const found = screenJobs(db);
      assert.deepEqual(found.dropped, [], name);
      assert.ok(found.scanned >= 31, name);
    } finally { db.close(); }
  }
});

t('a file with fewer columns (the jobs of a serving file have no url and no json_ld) is screened on the columns it has; a schema is a plain name; a table without a key is refused', () => {
  const path = join(tmp.dir, 'narrow.sqlite');
  const rw = new DatabaseSync(path);
  rw.exec('CREATE TABLE jobs (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, page_type TEXT, title TEXT, text TEXT)');
  const put = rw.prepare('INSERT INTO jobs (hojin_bango, final_url, page_type, title, text) VALUES (?, ?, ?, ?, ?)');
  put.run(PEVLO, LIST_PEVLO[1], 'jd', 'x', 'LISTWORD');
  put.run(PEVLO, DETAIL_PEVLO[1], 'jd', 'x', 'DETAILWORD');
  rw.close();
  const db = open(path);
  try {
    const found = screenJobs(db);
    assert.deepEqual(found.dropped.map((row) => row.final_url), [LIST_PEVLO[1]]);
    assert.deepEqual(found.vouched, [], 'with no JSON-LD to read, nobody is vouched for');
    assert.throws(() => screenJobs(db, { schema: 'main; DROP TABLE jobs' }), RangeError);
  } finally { db.close(); }
  const keyless = new DatabaseSync(':memory:');
  keyless.exec('CREATE TABLE jobs (title TEXT, text TEXT)');
  try { assert.throws(() => screenJobs(keyless), /no column hojin_bango, final_url/); } finally { keyless.close(); }
  const attached = new DatabaseSync(':memory:');
  attached.exec(`ATTACH DATABASE '${unit.path}' AS src`);
  try { assert.equal(screenJobs(attached, { schema: 'src' }).dropped.length, 6, 'the other schema of a connection, as build-serving.mjs reads the main file'); } finally { attached.close(); }
});

// ---- exclude-jobs.mjs --screen: the verdict of the gate, written into the main file ------------------------------------------------------------------------------------------------------
const { main: excludeJobs } = await import('./exclude-jobs.mjs');
const { readExclusions } = await import('./exclusions.mjs');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const DAY = '2026-10-17T05:00:00.000Z';
let copies = 0;
const copyOf = (source = unit.path) => { const path = join(tmp.dir, `copy-${copies++}.sqlite`); copyFileSync(source, path); return path; };
const run = async (argv) => {
  const out = [], err = [];
  const code = await excludeJobs(argv, { log: (line) => out.push(line), err: (line) => err.push(line), now: () => DAY });
  return { code, out, err };
};
const rowsOf = (path) => { const db = open(path); try { return db.prepare('SELECT hojin_bango, final_url, reason, added_at FROM job_exclusions ORDER BY final_url').all().map((row) => ({ ...row })); } finally { db.close(); } };
const DROPPED = [LIST_ONLY_1, LIST_ONLY_2, LIST_PEVLO, BLANK, PLACEHOLDER, BROKEN].map((job) => ({ hojin_bango: job[0], final_url: job[1], reason: 'not_a_posting', added_at: DAY })).sort((a, b) => (a.final_url < b.final_url ? -1 : 1));

t('--screen --dry-run says what the gate would have kept out and writes nothing, not a byte: the file is opened read-only', async () => {
  const path = copyOf();
  const before = sha(path);
  const { code, out, err } = await run(['--db', path, '--screen', '--dry-run']);
  assert.equal(code, 0, err.join('\n'));
  assert.equal(out.length, 1);
  assert.equal(out[0], `dry run: screened ${unitJobs.length} postings: 6 are no postings (search_page 3, broken_capture 1, no_text 1, placeholder_page 1); would exclude 6 (not_a_posting): careers.torumi.example 3, listonly.bizpla.example 2, pevlo.bizpla.example 1; 0 are excluded already; nothing was written`);
  assert.equal(sha(path), before);
});

t('--screen writes the pages the gate drops into job_exclusions with the reason not_a_posting and the time it ran, once: a second run adds nothing, and a posting excluded for another reason keeps its reason and its time', async () => {
  const path = copyOf();
  // the operator had excluded one of the list pages before, for another reason, and a posting that is no list at all
  const rw = new DatabaseSync(path);
  rw.exec('CREATE TABLE job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
  rw.prepare('INSERT INTO job_exclusions VALUES (?, ?, ?, ?)').run(PEVLO, LIST_PEVLO[1], 'robots_opt_out', '2026-10-01T00:00:00.000Z');
  rw.prepare('INSERT INTO job_exclusions VALUES (?, ?, ?, ?)').run(PEVLO, DETAIL_PEVLO[1], 'company_request', '2026-10-02T00:00:00.000Z');
  rw.close();
  const first = await run(['--db', path, '--screen']);
  assert.equal(first.code, 0, first.err.join('\n'));
  assert.equal(first.out.length, 1);
  assert.equal(first.out[0], `screened ${unitJobs.length} postings: 6 are no postings (search_page 3, broken_capture 1, no_text 1, placeholder_page 1); excluded 5 (not_a_posting): careers.torumi.example 3, listonly.bizpla.example 2; 1 was excluded already; job_exclusions has 7 rows now`);
  const kept = { hojin_bango: PEVLO, final_url: LIST_PEVLO[1], reason: 'robots_opt_out', added_at: '2026-10-01T00:00:00.000Z' };
  assert.deepEqual(rowsOf(path), [...DROPPED.filter((row) => row.final_url !== LIST_PEVLO[1]), kept, { hojin_bango: PEVLO, final_url: DETAIL_PEVLO[1], reason: 'company_request', added_at: '2026-10-02T00:00:00.000Z' }].sort((a, b) => (a.final_url < b.final_url ? -1 : 1)));
  const again = await run(['--db', path, '--screen']);
  assert.equal(again.out[0], `screened ${unitJobs.length} postings: 6 are no postings (search_page 3, broken_capture 1, no_text 1, placeholder_page 1); nothing new to exclude: all 6 are excluded already; job_exclusions still has 7 rows`);
  assert.equal(rowsOf(path).length, 7);
});

t('on a file with no table job_exclusions --screen makes it; the main-file server then leaves the pages out and says why, and --list shows them by reason and host; --remove does not take them back', async () => {
  const path = copyOf();
  assert.equal((await run(['--db', path, '--screen'])).code, 0);
  assert.deepEqual(rowsOf(path), DROPPED);
  const db = open(path);
  try {
    const excluded = readExclusions(db);
    assert.equal(excluded.present, true);
    assert.deepEqual(excluded.byReason, { not_a_posting: 6 });
    assert.equal(excluded.rowids.length, 6);
  } finally { db.close(); }
  const listed = await run(['--db', path, '--list']);
  assert.equal(listed.out[0], 'job_exclusions: 6 rows');
  assert.equal(listed.out[1], 'not_a_posting: 6 pages', 'a list page is no posting: the list says pages');
  assert.ok(listed.out.includes('  listonly.bizpla.example 2') && listed.out.includes('  careers.torumi.example 3') && listed.out.includes('  pevlo.bizpla.example 1'));
  // There is no way back from the command (found in a review): --remove takes back the rows of one reason and refuses this one, because --screen and the build exclude the pages again; and without
  // a reason it takes back nothing, so that it can never undo another reason of the same host
  const before = sha(path);
  const bare = await run(['--db', path, '--remove', '--host', 'listonly.bizpla.example']);
  assert.equal(bare.code, 2);
  assert.match(bare.err[0], /--reason is required to take postings back into service/);
  const refused = await run(['--db', path, '--remove', '--reason', 'not_a_posting', '--host', 'listonly.bizpla.example']);
  assert.equal(refused.code, 2);
  assert.match(refused.err[0], /--remove cannot take back pages excluded as not_a_posting: --screen and build-serving\.mjs exclude them again, so they come back only by taking the screen back out of the code/);
  assert.equal(sha(path), before, 'not a byte');
  assert.equal(rowsOf(path).length, 6);
});

t('--screen is alone: it takes no reason, host or URL, no --remove and no --list, and the refusals write nothing', async () => {
  const path = copyOf();
  const before = sha(path);
  for (const extra of [['--reason', 'robots_opt_out'], ['--host', 'pevlo.bizpla.example'], ['--url', LIST_PEVLO[1]], ['--remove'], ['--list']]) {
    const refused = await run(['--db', path, '--screen', ...extra]);
    assert.equal(refused.code, 2, extra.join(' '));
    assert.match(refused.err[0], /--screen goes alone \(with --dry-run\)/, extra.join(' '));
  }
  assert.equal(sha(path), before, 'not a byte');
});

t('a file with no page to keep out says so and still gets no table it does not need; a serving file is refused, as it is for every exclusion; a file with no table jobs is told what it lacks', async () => {
  const clean = await makeFixtureDb(join(tmp.dir, 'clean'), { withVectors: false });
  const before = sha(clean.path);
  const none = await run(['--db', clean.path, '--screen']);
  assert.equal(none.code, 0, none.err.join('\n'));
  assert.equal(none.out[0], `screened ${FIXTURE_JOBS.length} postings: none is a list or search page, nothing to exclude`);
  assert.equal(sha(clean.path), before, 'and no table is made for nothing');
  // a serving file
  const { buildServing } = await import('./build-serving.mjs');
  const slim = join(tmp.dir, 'screen-slim', 'serving.sqlite');
  await buildServing({ source: (await makeFixtureDb(join(tmp.dir, 'for-slim'), { withVectors: false, withIndex: true })).path, out: slim, log: () => {} });
  const refused = await run(['--db', slim, '--screen']);
  assert.equal(refused.code, 2);
  assert.match(refused.err[0], /is a serving file/);
  // no jobs
  const bare = join(tmp.dir, 'bare.sqlite');
  new DatabaseSync(bare).close();
  const noJobs = await run(['--db', bare, '--screen']);
  assert.equal(noJobs.code, 2);
  assert.match(noJobs.err[0], /has no table jobs/);
});

// ---- build-serving.mjs: the serving file leaves the pages out, lists them in job_removals, and checks that none got in ------------------------------------------------------------------------
// A main file with everything the tools read and with pages of every kind the gate drops (the list pages are of a company that has other postings and of one that has nothing else)
const { buildServing, verifyServing } = await import('./build-serving.mjs');
const { readRemovalList } = await import('./removals.mjs');
const { jobId } = await import('./ids.mjs');
const { readServingMeta } = await import('./serving.mjs');
const { buildIndex } = await import('./build-index.mjs');
const MAIN_JOBS = [...FIXTURE_JOBS, LIST_PEVLO, LIST_ONLY_1, LIST_ONLY_2, DETAIL_PEVLO, VOUCHED, BLANK, PLACEHOLDER, BROKEN];
const LISTS = [LIST_PEVLO, LIST_ONLY_1, LIST_ONLY_2, BLANK, PLACEHOLDER, BROKEN]; // what the gate drops, in the order of the rows
const PLACES = Object.fromEntries([DETAIL_PEVLO, VOUCHED, LIST_PEVLO, LIST_ONLY_1, LIST_ONLY_2].map((job) => [job[1], { prefectures: ['東京都'] }]));
const TAGS = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', null], [LIST_ONLY[0]]: ['staffing', null] };
// (the extracted fields are in it, as in the real file: without them the description of filter_jobs names the path of the database it is read from, and the main file and the serving file made from it would describe it differently, a difference that is none)
const LAYER4 = {
  [FIXTURE_JOBS[0][1]]: { work_location: '東京都練馬区', salary_period: 'month', salary_min_jpy: 300000, remote: 'hybrid', required_experience_years: 3, engagement: 'in_house' },
  [DETAIL_PEVLO[1]]: { work_location: '東京都', salary_period: 'year', salary_min_jpy: 5000000, remote: 'full', required_experience_years: 0, engagement: 'in_house' },
};
const main = skip ? null : await makeFixtureDb(join(tmp.dir, 'main'), { companies: COMPANIES_WITH_LISTS, jobs: MAIN_JOBS, fields: {}, layer4: LAYER4, places: PLACES, companyTags: TAGS, withIndex: true });
const BUILT = new Date('2026-10-18T03:00:00.000Z'); // the day the serving files of these tests are made
let built = 0;
const build = async (source, options = {}) => {
  const out = join(tmp.dir, `slim-${built++}`, 'serving.sqlite');
  const lines = [];
  const result = await buildServing({ source, out, log: (line) => lines.push(line), now: () => BUILT, ...options });
  return { out, result, lines };
};
const idsOf = (jobs) => jobs.map((job) => jobId(job[0], job[1])).sort();
const urlsIn = (path) => { const db = open(path); try { return db.prepare('SELECT final_url AS u FROM jobs ORDER BY rowid').all().map((row) => row.u); } finally { db.close(); } };
const removalsOf = (path) => { const db = open(path); try { return db.prepare('SELECT id, hojin_bango, reason, removed_at FROM job_removals ORDER BY id').all().map((row) => ({ ...row })); } finally { db.close(); } };
const SERVED_RESTRICTED = 2; // the two restricted postings of FIXTURE_JOBS (one with no verdict) are not in a default file either

t('the serving file leaves out every page the gate drops, the main file being as it was made (no job_exclusions): job_removals lists each by id, reason and the day of the build, and the counts say how many', async () => {
  const { out, result, lines } = await build(main.path);
  const urls = urlsIn(out);
  assert.equal(urls.length, MAIN_JOBS.length - LISTS.length - SERVED_RESTRICTED);
  for (const job of LISTS) assert.ok(!urls.includes(job[1]), `${job[1]} is not in the file`);
  for (const job of [DETAIL_PEVLO, VOUCHED]) assert.ok(urls.includes(job[1]), `${job[1]} is: a posting page of the same site, and a page whose JSON-LD says it is one posting`);
  assert.deepEqual(removalsOf(out), LISTS.map((job) => ({ id: jobId(job[0], job[1]), hojin_bango: job[0], reason: 'not_a_posting', removed_at: '2026-10-18' })).sort((a, b) => (a.id < b.id ? -1 : 1)), 'id, company, reason and the day of the build: nothing of the page');
  assert.deepEqual(result.leftOut, { restricted: SERVED_RESTRICTED, partTimeOnly: 0, both: 0, excluded: 0, notAPosting: 6, total: SERVED_RESTRICTED + 6 });
  assert.equal(result.kept, MAIN_JOBS.length - SERVED_RESTRICTED - 6);
  const db = open(out);
  try {
    const meta = readServingMeta(db);
    assert.equal(meta.left_out_not_a_posting, '6');
    assert.equal(meta.left_out_excluded, '0');
    assert.equal(meta.left_out_total, String(SERVED_RESTRICTED + 6));
    assert.equal(meta.job_removals, '6');
    assert.deepEqual(db.prepare('SELECT name FROM pragma_table_info(?)').all('job_removals').map((column) => column.name), ['id', 'hojin_bango', 'reason', 'removed_at'], 'the table is what it was');
    assert.equal(db.prepare('SELECT count(*) AS n FROM companies').get().n, COMPANIES_WITH_LISTS.length, 'every company is still in, the one whose pages were all lists too (get_company answers for it, and the notice links its site)');
  } finally { db.close(); }
  assert.match(lines.join('\n'), /kept 31 of 39 postings \(left out: 2 restricted, 0 part-time only, 0 both, 6 not postings\)/);
});

t('the day of a page that the build found is the day in Japan, like every other day a person reads: a build at 05:00 on the 18th in Japan (20:00 UTC of the 17th) dates it the 18th', async () => {
  const evening = await build(main.path, { now: () => new Date('2026-10-17T20:00:00.000Z') });
  assert.ok(removalsOf(evening.out).filter((row) => row.reason === 'not_a_posting').every((row) => row.removed_at === '2026-10-18'));
  assert.equal(removalsOf(evening.out).length, 6);
  const morning = await build(main.path, { now: () => new Date('2026-10-17T14:59:59.999Z') });
  assert.ok(removalsOf(morning.out).every((row) => row.removed_at === '2026-10-17'), 'the last millisecond of the 17th in Japan');
  // a screen at 07:05 on the 17th in Japan (the time a screen of the real file was made in a rehearsal) is dated the 17th in the notice of the main file and of the serving file
  const screened = copyOf(main.path);
  const errs = [];
  assert.equal(await excludeJobs(['--db', screened, '--screen'], { log: () => {}, err: (line) => errs.push(line), now: () => '2026-10-16T22:05:11.000Z' }), 0, errs.join('\n'));
  const { out } = await build(screened);
  assert.ok(removalsOf(out).every((row) => row.removed_at === '2026-10-17'), JSON.stringify(removalsOf(out)));
});

t('nothing of a page that is left out is in the file: not its address, its title or its text, not a chunk of it, not a word of the search index; and what it was is a row of job_removals and no more', async () => {
  const { out } = await build(main.path);
  const bytes = readFileSync(out).toString('latin1');
  const utf8 = readFileSync(out).toString('utf8');
  // (the page at a list address that the JSON-LD vouches for is in the file, and so is its address: the addresses looked for here are those of the pages that are left out)
  const LEFT_OUT = ['pevlo.bizpla.example/job/index/slist/', 'listonly.bizpla.example/job/index/slist/', 'careers.torumi.example/jobs/blank', 'careers.torumi.example/jobs/template', 'careers.torumi.example/jobs/broken'];
  for (const word of [...LEFT_OUT, 'LISTWORD', '求人情報一覧', '募集職種の一覧', '項目名1', '空白のページ']) assert.ok(!utf8.includes(word) && !bytes.includes(word), `${word} is nowhere in the file`);
  const db = open(out);
  try {
    for (const table of ['jobs', 'job_chunks', 'job_fields', 'job_prefectures', 'job_valid_through', 'job_flags']) {
      for (const fragment of LEFT_OUT) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE final_url LIKE ?`).get(`%${fragment}%`).n, 0, `${table}: ${fragment}`);
    }
  } finally { db.close(); }
});

t('a main file that was screened (exclude-jobs.mjs --screen) gives the same serving file but for the day: the pages are listed by job_exclusions, with the day of the screen and its own reason, and the build adds none of its own', async () => {
  const screened = copyOf(main.path);
  assert.equal((await run(['--db', screened, '--screen'])).code, 0);
  const { out, result } = await build(screened);
  assert.deepEqual(removalsOf(out), LISTS.map((job) => ({ id: jobId(job[0], job[1]), hojin_bango: job[0], reason: 'not_a_posting', removed_at: '2026-10-17' })).sort((a, b) => (a.id < b.id ? -1 : 1)), 'the day of the screen, as for every other reason: the day of the exclusion');
  assert.deepEqual(result.leftOut, { restricted: SERVED_RESTRICTED, partTimeOnly: 0, both: 0, excluded: 6, notAPosting: 0, total: SERVED_RESTRICTED + 6 }, 'counted once: the main file lists them, so they are excluded; the build found none of its own');
  assert.deepEqual(urlsIn(out), urlsIn((await build(main.path)).out), 'the same postings, in the same order');
  const db = open(out);
  try { assert.equal(readServingMeta(db).left_out_excluded, '6'); assert.equal(readServingMeta(db).left_out_not_a_posting, '0'); } finally { db.close(); }
});

t('a page that job_exclusions lists for another reason keeps that reason and that day; every file, --keep-restricted and --keep-hidden too, leaves the pages out', async () => {
  const other = copyOf(main.path);
  const rw = new DatabaseSync(other);
  rw.exec('CREATE TABLE job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
  rw.prepare('INSERT INTO job_exclusions VALUES (?, ?, ?, ?)').run(PEVLO, LIST_PEVLO[1], 'robots_opt_out', '2026-10-01T00:00:00.000Z');
  rw.close();
  const { out, result } = await build(other);
  const removals = removalsOf(out);
  assert.equal(removals.length, 6);
  assert.deepEqual(removals.find((row) => row.id === jobId(PEVLO, LIST_PEVLO[1])), { id: jobId(PEVLO, LIST_PEVLO[1]), hojin_bango: PEVLO, reason: 'robots_opt_out', removed_at: '2026-10-01' }, 'the operator said it first');
  assert.equal(removals.filter((row) => row.reason === 'not_a_posting').length, 5);
  assert.deepEqual([result.leftOut.excluded, result.leftOut.notAPosting], [1, 5], 'a page is counted under one of the two, not both');
  assert.equal(result.leftOut.total, SERVED_RESTRICTED + 6);
  for (const options of [{ keepRestricted: true }, { keepHidden: true }]) {
    const wide = await build(main.path, options);
    const urls = urlsIn(wide.out);
    for (const job of LISTS) assert.ok(!urls.includes(job[1]), `${job[1]} ${JSON.stringify(options)}`);
    assert.equal(wide.result.leftOut.notAPosting, 6);
    assert.equal(removalsOf(wide.out).length, 6);
  }
});

t('verifyServing finds a list page that got into the serving file all the same, and says what it is; a page the gate keeps for its JSON-LD (which the file does not hold) is accepted when the build says it vouched for it', async () => {
  const { out, result } = await build(main.path);
  const VOUCHED_KEY = { hojin_bango: ACME, final_url: VOUCHED[1] }; // the one page of this file that the gate keeps for its JSON-LD
  const good = open(out);
  try { assert.doesNotThrow(() => verifyServing(good, result.kept, { vouched: [VOUCHED_KEY] })); } finally { good.close(); }
  // a file that a build which forgot the screen would have made: a posting at the address of a list page, with the search index made for the rows it has (so that the index fits, as it would)
  const leaked = async (change) => {
    const path = join(tmp.dir, `leaked-${copies++}.sqlite`);
    copyFileSync(out, path);
    const rw = new DatabaseSync(path);
    change(rw);
    await buildIndex(rw);
    rw.close();
    return path;
  };
  const path = await leaked((rw) => rw.prepare("UPDATE jobs SET final_url = 'https://leak.bizpla.example/job/index/slist/?area=13' WHERE rowid = 5").run());
  const db = open(path);
  try {
    assert.throws(() => verifyServing(db, result.kept, { vouched: [VOUCHED_KEY] }), /the serving file holds 1 page that the quality gate of the loader \(jobs\/quality\.mjs\) would not have loaded as a posting, for example .*leak\.bizpla\.example\/job\/index\/slist.*: a list or search page would be served as a posting/);
    // the build knows that the JSON-LD of a page vouches for it; the file cannot
    const row = db.prepare('SELECT hojin_bango, final_url FROM jobs WHERE rowid = 5').get();
    assert.doesNotThrow(() => verifyServing(db, result.kept, { vouched: [VOUCHED_KEY, { ...row }] }));
  } finally { db.close(); }
});

t('a serving file made from a main file that holds a page at a list address with a JSON-LD JobPosting keeps it, as the gate does, and passes its own check', async () => {
  const { out } = await build(main.path);
  assert.ok(urlsIn(out).includes(VOUCHED[1]), 'kept: the site says it is one posting');
  const db = open(out);
  try { assert.doesNotThrow(() => verifyServing(db, urlsIn(out).length, { vouched: [{ hojin_bango: ACME, final_url: VOUCHED[1] }] })); assert.throws(() => verifyServing(db, urlsIn(out).length), /would not have loaded as a posting/, 'without being told, the file alone cannot know'); } finally { db.close(); }
});

t('the server on a serving file says how many pages that are no postings are not in it, next to the excluded ones, and says nothing of them when there are none; a main file that was screened says it as excluded postings', async () => {
  const { openService } = await import('./service.mjs');
  const startLine = async (path) => {
    const logs = [];
    const service = await openService({ db: path, http: 0 }, { embedder: main.embedder, log: (line) => logs.push(line) });
    service.close();
    return logs.find((line) => line.startsWith('serving file: '));
  };
  assert.match(await startLine((await build(main.path)).out), /^serving file: only the postings served by default \(31 of 39\); 2 restricted and 0 part-time-only postings are not in it \(0 are both\); 6 pages that are no postings \(not_a_posting\) are not in it either; built /);
  const screened = copyOf(main.path);
  await run(['--db', screened, '--screen']);
  assert.match(await startLine((await build(screened)).out), /\(0 are both\); 6 excluded postings \(job_exclusions\) are not in it either; built /);
  assert.match(await startLine((await build(main.path, { keepHidden: true })).out), /^serving file: every posting of the main file \(33\); 6 pages that are no postings \(not_a_posting\) are not in it either; built 2026-10-18T03:00:00\.000Z /);
  const clean = (await makeFixtureDb(join(tmp.dir, 'clean-log'), { withVectors: false, withIndex: true })).path;
  assert.doesNotMatch(await startLine((await build(clean)).out), /no postings|not_a_posting/);
});

// ---- at the tools: the main-file server (screened) and the serving file answer alike, and neither serves a page as a posting ---------------------------------------------------------------------
const { createHarness } = await import('./harness.mjs');
const { ONLY_HERE, REASON_TEXT } = await import('./removals.mjs');
const h = await createHarness();
const ask = async (service, tool, args) => h.json(await h.call(service, tool, args));
const PEVLO_NAME = '架空建設株式会社';
const WHY = "this page lists several openings (or holds no posting) instead of being one posting, so jobContext does not serve it as a posting; the company's openings are on its official site";
const NOTE = 'Removed from jobContext only: that does not mean the company closed the job or stopped hiring. Check the official site before telling the user anything about it.';
// the main file as it is made (screen: false) and after exclude-jobs.mjs --screen (the files of a run are made in its own directory: a test runs twice, with the index and without)
const listy = async (name, { screen = false } = {}) => {
  const made = await makeFixtureDb(join(h.tmp.dir, name), { companies: COMPANIES_WITH_LISTS, jobs: MAIN_JOBS, fields: {}, places: PLACES, companyTags: TAGS, companyFacts: [] }); // the facts tables, empty, as the step makes them for a file with no raw layers: the serving file has them too
  if (screen) assert.equal((await run(['--db', made.path, '--screen'])).code, 0);
  return made.path;
};
const noticeOf = (job, company, link, day = '2026-10-17') => ({
  id: jobId(job[0], job[1]), removed_from_jobcontext: true, reason: 'not_a_posting', why: WHY, removed_at: day,
  company: { name: company, hojin_bango: job[0] }, official_link: link, note: NOTE,
});

h.t('the words of the notice are the words of REASON_TEXT and of ONLY_HERE, written out here by hand', () => {
  assert.equal(REASON_TEXT.not_a_posting, WHY);
  assert.equal(ONLY_HERE, NOTE);
});

h.t('once the main file is screened, a list page is in no search, no count, no facet and no similar_jobs and get_company figure; before, it was in all of them (the tests would not be telling otherwise)', async () => {
  const before = await h.open({ db: await listy('before') });
  const after = await h.open({ db: await listy('after', { screen: true }) });
  // keyword search, by the text and by the title
  for (const query of ['LISTWORD', '求人情報一覧']) {
    assert.equal((await ask(before, 'search_jobs', { query })).total, 3, `before: ${query} finds the three list pages`);
    const none = await ask(after, 'search_jobs', { query });
    assert.deepEqual([none.total, none.results], [0, []], `after: ${query}`);
  }
  assert.equal((await ask(after, 'search_jobs', { query: 'VOUCHEDWORD' })).total, 1, 'the page whose JSON-LD says that it is a posting is still found');
  assert.equal((await ask(after, 'search_jobs', { query: 'DETAILWORD' })).total, 1, 'and the posting page of the same site');
  // counts by conditions, and the facets (the list pages name Tokyo, and the company of two of them is judged a staffing firm)
  const counted = (service) => ask(service, 'filter_jobs', { limit: 0, facets: ['prefecture', 'company_type'] });
  const [was, now] = [await counted(before), await counted(after)];
  assert.equal(was.total - now.total, 6, 'the three list pages, the blank page, the template and the broken capture were served as postings');
  assert.equal(was.facets.prefecture['東京都'] - now.facets.prefecture['東京都'], 3, 'the prefectures of the three list pages');
  assert.equal(was.facets.company_type.staffing, 2, 'the two list pages of the company that has nothing else');
  assert.equal(now.facets.company_type.staffing, undefined, 'and none now');
  // the companies: the one that had nothing but lists has no posting, and the other lost one
  const gone = await ask(after, 'get_company', { company: '一覧だけ' });
  assert.equal((await ask(before, 'get_company', { company: '一覧だけ' })).postings.served, 2);
  assert.equal(gone.postings.served, 0);
  assert.equal((await ask(before, 'get_company', { company: '架空' })).postings.served - (await ask(after, 'get_company', { company: '架空' })).postings.served, 1, 'the list page of Pevlo');
  // similar_jobs: the list pages are neighbours of a posting before, and are not after
  const dropped = new Set(LISTS.map((job) => jobId(job[0], job[1])));
  const seed = jobId(PEVLO, DETAIL_PEVLO[1]);
  const near = (service) => ask(service, 'similar_jobs', { ids: [seed], scope: 'any', limit: 25 });
  assert.ok((await near(before)).results.some((r) => dropped.has(r.id)), 'before: some list page is among the neighbours (the vectors of the fixture are made of the text)');
  assert.deepEqual((await near(after)).results.filter((r) => dropped.has(r.id)), [], 'after: none');
});

h.t('get_job of the id of a list page answers with the notice of a posting taken out of service, with its day and the official link of the company, and with nothing of the page; the page whose JSON-LD vouches for it is read as a posting', async () => {
  const before = await h.open({ db: await listy('before') });
  const after = await h.open({ db: await listy('after', { screen: true }) });
  assert.equal((await ask(before, 'get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) })).title, '求人情報一覧 | 架空建設', 'before: a posting');
  const notice = await ask(after, 'get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) });
  assert.deepEqual(notice, noticeOf(LIST_PEVLO, PEVLO_NAME, 'http://www.pevlo-kensetsu.example/'));
  assert.deepEqual(await ask(after, 'get_job', { id: jobId(LIST_ONLY[0], LIST_ONLY_1[1]) }), noticeOf(LIST_ONLY_1, LIST_ONLY[1], 'https://listonly.example/'), 'the company that had nothing else: its own link');
  assert.deepEqual(await ask(after, 'get_job', { id: jobId(TORUMI, BLANK[1]) }), noticeOf(BLANK, 'トルミ自動車株式会社', 'https://torumi.example/'), 'every rule of the gate gives the notice, not only the list pages');
  assert.ok(!JSON.stringify(notice).match(/LISTWORD|slist|求人情報一覧|"text"|"title"|"url"|"snippet"/), 'nothing of the page');
  assert.equal((await ask(after, 'get_job', { id: jobId(ACME, VOUCHED[1]) })).title, 'Accountant VOUCHEDWORD');
  assert.equal((await ask(after, 'get_job', { id: jobId(PEVLO, DETAIL_PEVLO[1]) })).title, '経理スタッフ DETAILWORD');
});

h.t('similar_jobs tells a seed that is a list page what get_job tells; a list that names a company counts the pages among its removed postings, by reason and day, with the caution and the official link; a company with nothing else is empty and says why', async () => {
  const after = await h.open({ db: await listy('after', { screen: true }) });
  const notice = await ask(after, 'get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) });
  assert.deepEqual(await ask(after, 'similar_jobs', { ids: [jobId(PEVLO, LIST_PEVLO[1])] }), { seeds: [], removed_seeds: [notice], results: [] });
  const mixed = await ask(after, 'similar_jobs', { ids: [jobId(PEVLO, DETAIL_PEVLO[1]), jobId(PEVLO, LIST_PEVLO[1])], scope: 'any', limit: 25 });
  assert.deepEqual(mixed.seeds.map((seed) => seed.id), [jobId(PEVLO, DETAIL_PEVLO[1])]);
  assert.deepEqual(mixed.removed_seeds, [notice]);
  // the company that had nothing but lists
  const empty = await ask(after, 'filter_jobs', { company: '一覧だけ' });
  assert.deepEqual([empty.total, empty.results], [0, []]);
  assert.deepEqual(empty.removed_from_jobcontext, {
    n: 2,
    by_reason: { not_a_posting: { n: 2, removed_at: '2026-10-17', why: WHY } },
    official_link: 'https://listonly.example/',
    note: `2 postings of the company named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched. ${NOTE}`,
  });
  assert.equal((await ask(after, 'search_jobs', { query: 'LISTWORD', company: '一覧だけ' })).removed_from_jobcontext.n, 2);
  const pevlo = (await ask(after, 'search_jobs', { query: '経理', company: '架空' })).removed_from_jobcontext;
  assert.deepEqual(pevlo.by_reason, { not_a_posting: { n: 1, removed_at: '2026-10-17', why: WHY } }, 'one list page of Pevlo');
  const company = await ask(after, 'get_company', { company: '一覧だけ' });
  assert.equal(company.removed_from_jobcontext.n, 2);
  assert.equal(company.removed_from_jobcontext.official_link, 'https://listonly.example/');
  assert.equal(company.removed_from_jobcontext.by_reason.not_a_posting.n, 2);
});

h.t.index('a serving file made from the screened main file answers in the same bytes as the main file does: the notice of get_job, the removed seeds, the lines of the lists, get_company, the counts and the facets', async () => {
  const mainPath = await listy('serve-main', { screen: true });
  const out = join(h.tmp.dir, 'serve-out', 'serving.sqlite');
  await buildServing({ source: mainPath, out, log: () => {}, now: () => BUILT });
  // both are opened as the operator's check of the two files opens them: in the settings of the HTTP mode (public: the restricted postings are not served, and the serving file holds none), without the flags, which are in the serving file only
  const served = await h.open({ db: mainPath, http: 0 }, { tuning: { flags: false } });
  const serving = await h.open({ db: out, http: 0 }, { tuning: { flags: false } });
  const asked = [
    ['get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) }], ['get_job', { id: jobId(LIST_ONLY[0], LIST_ONLY_2[1]) }], ['get_job', { id: jobId(TORUMI, PLACEHOLDER[1]) }],
    ['get_job', { id: jobId(ACME, VOUCHED[1]) }], ['get_job', { id: jobId(PEVLO, DETAIL_PEVLO[1]) }],
    ['similar_jobs', { ids: [jobId(PEVLO, LIST_PEVLO[1])] }], ['similar_jobs', { ids: [jobId(PEVLO, DETAIL_PEVLO[1]), jobId(LIST_ONLY[0], LIST_ONLY_1[1])], scope: 'any', limit: 25 }],
    ['filter_jobs', { company: '一覧だけ' }], ['filter_jobs', { company: '架空' }], ['filter_jobs', { limit: 0, facets: ['prefecture', 'company_type', 'employment'] }],
    ['search_jobs', { query: 'LISTWORD' }], ['search_jobs', { query: '経理', company: '架空' }],
    ['get_company', { company: '一覧だけ' }], ['get_company', { company: '架空' }],
  ];
  for (const [tool, args] of asked) assert.equal(h.text(await h.call(serving, tool, args)), h.text(await h.call(served, tool, args)), `${tool} ${JSON.stringify(args)}`);
  assert.equal((await ask(serving, 'get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) })).removed_at, '2026-10-17', 'the day of the screen, in both: the serving file takes the day of the main file for a page the main file lists');
});

h.t.index('a serving file made from a main file that was NOT screened leaves the pages out all the same and tells the same notice, but for the day (the day of the build); the main-file server, which has no verdict to read, still serves them', async () => {
  const mainPath = await listy('unscreened-main');
  const out = join(h.tmp.dir, 'unscreened-out', 'serving.sqlite');
  await buildServing({ source: mainPath, out, log: () => {}, now: () => BUILT });
  const serving = await h.open({ db: out }, { tuning: { flags: false } });
  const notice = await ask(serving, 'get_job', { id: jobId(PEVLO, LIST_PEVLO[1]) });
  assert.deepEqual(notice, noticeOf(LIST_PEVLO, PEVLO_NAME, 'http://www.pevlo-kensetsu.example/', '2026-10-18'));
  assert.equal((await ask(serving, 'search_jobs', { query: 'LISTWORD' })).total, 0);
  const main = await h.open({ db: mainPath }, { tuning: { flags: false } });
  assert.equal((await ask(main, 'search_jobs', { query: 'LISTWORD' })).total, 3, 'the main file says nothing until exclude-jobs.mjs --screen has been run on it: the check of the two files says what to run');
});

// ---- what a model is told about the new reason: the descriptions of the tools that speak of removals, and the notices topic of the guide ---------------------------------------------------------------
h.t('the reason is named where the removals are: briefly in the descriptions of search_jobs and get_job, and in full in the notices topic of the guide; a file that knows of no removal promises none', async () => {
  const service = await h.open({ db: await listy('after', { screen: true }) });
  assert.match(service.tools.get_job.description, /An id taken out of service answers removed_from_jobcontext \(why, when, the official link\): removed from jobContext only, not necessarily closed\. A list or search page is one \(reason not_a_posting\)\./);
  assert.match(service.tools.search_jobs.description, /With a company named, removed_from_jobcontext \(in every list but similar_jobs\) counts its postings removed from jobContext only, which are not in the results; it may still be hiring\. List and search pages are among them \(not_a_posting\)\./);
  const notices = h.text(await h.call(service, 'job_search_guide', { topic: 'notices' }));
  assert.match(notices, /not_a_posting \(a list or search page of several openings, or a page with nothing on it, not one posting: the company's openings are on its official site\)/);
  const plain = await h.open({ db: (await makeFixtureDb(join(h.tmp.dir, 'plain'), {})).path });
  assert.doesNotMatch(JSON.stringify(Object.values(plain.tools).map((tool) => tool.description)), /not_a_posting|removed_from_jobcontext/, 'a file that knows of no removal does not promise a notice');
});

t('a screen that finds many hosts names the biggest ten and counts the rest, so that its one line stays a line (the main file of 2026-10-16 had 502 companies with a list page)', async () => {
  const jobs = Array.from({ length: 13 }, (_, n) => [PEVLO, `https://tenant${n}.bizpla.example/job/index/slist/`, 'html', '求人情報一覧', '東京都', null, null, `一覧 MANYWORD${n}\n`]);
  const many = await makeFixtureDb(join(tmp.dir, 'many-hosts'), { jobs: [...FIXTURE_JOBS, ...jobs, [PEVLO, 'https://tenant0.bizpla.example/job/index/slist/?page=2', 'html', '求人情報一覧', '東京都', null, null, '一覧 MANYWORD\n']], withVectors: false });
  const { out } = await run(['--db', many.path, '--screen', '--dry-run']);
  assert.match(out[0], /would exclude 14 \(not_a_posting\): tenant0\.bizpla\.example 2, tenant\d+\.bizpla\.example 1, .*, and 3 more hosts \(3 postings\); 0 are excluded already; nothing was written$/);
  assert.equal(out[0].split('tenant').length - 1, 10, 'ten hosts are named');
});

test('the server never imports the screen or the gate: it needs the gate of jobs/quality.mjs, and the server imports nothing outside its own folder and those of the vectors and the fields (the files that go into the container of a server are the ones it imports); it reads job_exclusions and job_removals', () => {
  for (const file of ['server.mjs', 'service.mjs', 'store.mjs', 'tools.mjs', 'removals.mjs', 'exclusions.mjs']) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source.split('\n').filter((line) => /^\s*(?:import|export)\b.*from\b|^\s*(?:const|let)\b.*await import\(/.test(line)).join('\n'), /not-a-posting|\/jobs\/quality/, `${file} imports neither`);
  }
  for (const file of ['exclude-jobs.mjs', 'build-serving.mjs']) assert.match(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8'), /from '\.\/not-a-posting\.mjs'/, `${file}, an operator's tool, does`);
});
