// Run: node --test mcp/exclusions.test.mjs
// Postings that the operator has taken out of service. A site can opt out of being read (robots.txt of hitomgr.jp opts 271 tenants out, and the same tenants on saiyo-job.jp publish none): the
// posting stays in the table jobs, with the table job_exclusions (hojin_bango, final_url, reason, added_at) saying that it is not to be served. On the main file the server leaves such a posting
// out of everything it answers, at the handlers (search_jobs, filter_jobs, get_job, match_resume, what is folded into a result, the counts), with and without the search index and in whatever
// mode it is started. The table is read at start, as the others are.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, fx, open, call, text, json, t, idOf } = await createHarness();

const KEIRI = 0, ACME_ACCOUNTANT = 8; // the first posting of the fixture (経理スタッフ（月次決算）, 架空建設) and Acme's Accountant
const keyOf = (n) => [FIXTURE_JOBS[n][0], FIXTURE_JOBS[n][1]];
const excluded = (extra = {}) => makeFixtureDb(join(tmp.dir, 'excluded'), { exclusions: [keyOf(KEIRI), keyOf(ACME_ACCOUNTANT)], ...extra });
const ids = (found) => found.results.map((r) => r.id).sort();

t('a posting in job_exclusions is in no answer of the tools: not searched, not counted, not listed, not read by its id, not matched', async () => {
  const plain = await open();
  const service = await open({ db: (await excluded()).path });
  const gone = new Set([idOf(KEIRI), idOf(ACME_ACCOUNTANT)]);
  const before = json(await call(plain, 'search_jobs', { query: '経理', limit: 25 }));
  assert.ok(before.results.some((r) => r.id === idOf(KEIRI)), 'the posting is found without the table');
  const after = json(await call(service, 'search_jobs', { query: '経理', limit: 25 }));
  assert.deepEqual(ids(after), ids(before).filter((id) => !gone.has(id)));
  assert.equal(json(await call(plain, 'filter_jobs', {})).total - json(await call(service, 'filter_jobs', {})).total, 2, 'counted: two fewer');
  const listed = json(await call(service, 'filter_jobs', { limit: 25 }));
  assert.ok(listed.results.every((r) => !gone.has(r.id)));
  assert.equal(json(await call(service, 'filter_jobs', { company: 'Acme' })).results.some((r) => r.id === idOf(ACME_ACCOUNTANT)), false);
  for (const id of gone) {
    // not read: since removals.mjs the id of a posting taken out of service answers with a notice of what was removed, why and when, and nothing of the posting
    const read = json(await call(service, 'get_job', { id }));
    assert.deepEqual([read.id, read.removed_from_jobcontext, read.reason], [id, true, 'robots_opt_out'], id);
    assert.ok(!('title' in read) && !('text' in read) && !('url' in read), 'no content');
    assert.equal(json(await call(plain, 'get_job', { id })).id, id, 'and it is there without the table');
  }
  const matched = json(await call(service, 'match_resume', { resume: '前職では経理を五年担当し、毎月の締めと年に一度の決算、税金の書類づくりの手伝いをしてきました。', company: '架空', limit: 25 }));
  assert.ok(matched.results.length > 0 && matched.results.every((r) => !gone.has(r.id)));
  assert.deepEqual(service.stats, { ...plain.stats, jobs: plain.stats.jobs - 2, companies: plain.stats.companies, sources: plain.stats.sources, dated: plain.stats.dated - 1 }, 'two postings fewer in the numbers of the descriptions (one of them has a date)');
});

t('whatever the mode: restricted postings served, part-time-only ones shown, the posting stays out; so it does with a keyword that only it has', async () => {
  const service = await open({ db: (await excluded()).path, aiRestricted: 'serve', partTimeOnly: 'show' });
  const only = await call(service, 'search_jobs', { query: '圧力容器' }); // the long text of another posting: found as ever
  assert.equal(json(only).results.length, 1);
  assert.deepEqual(json(await call(service, 'search_jobs', { query: 'Accountant' })).results.map((r) => r.id).filter((id) => id === idOf(ACME_ACCOUNTANT)), []);
  assert.equal(json(await call(service, 'filter_jobs', { company: 'Acme' })).results.filter((r) => r.id === idOf(ACME_ACCOUNTANT)).length, 0);
});

t('what is folded into a result does not name an excluded posting: copies of a posting under several companies, and one position at several places', async () => {
  const COPY = (n, company) => [company, `https://copies-ex.example/${n}`, 'hrmos', '共通の経理スタッフ', '東京都', '正社員', null, 'COPYEXWORD 経理の共通求人です。月次決算を担当します。\n'];
  const STORE = (n) => ['0999000002005', `https://stores-ex.example/${n}`, 'html', '店舗スタッフ', `第${n}店`, '正社員', null, `STOREEXWORD 第${n}店で働く販売員の求人です。\n`];
  const jobs = [COPY(0, '0999000002001'), COPY(1, '0999000002002'), COPY(2, '0999000002004'), STORE(0), STORE(1), STORE(2)];
  const hidden = [[jobs[1][0], jobs[1][1]], [jobs[4][0], jobs[4][1]]]; // one copy and one store
  const mine = join(tmp.dir, 'folded');
  const { path } = await makeFixtureDb(mine, { jobs, exclusions: hidden, withVectors: false });
  const service = await open({ db: path });
  const copies = json(await call(service, 'search_jobs', { query: 'COPYEXWORD', limit: 25 }));
  assert.equal(copies.results.length, 1, 'the copies are one result');
  const named = JSON.stringify(copies);
  assert.ok(!named.includes(jobId(jobs[1][0], jobs[1][1])), 'the excluded copy is neither the result nor named in same_text');
  assert.equal(copies.results[0].same_text.length, 1, 'the other copy is');
  const stores = json(await call(service, 'search_jobs', { query: 'STOREEXWORD', limit: 25 }));
  assert.ok(!JSON.stringify(stores).includes(jobId(jobs[4][0], jobs[4][1])));
  assert.equal(stores.results.length, 1);
  assert.equal(stores.results[0].same_title.length, 1, 'one place of two others');
});

t('a posting is excluded by its key, the company and the address together: the same address under another company stays', async () => {
  const PEVLO = '0999000002001', TORUMI = '0999000002002', SHARED = 'https://group.example/recruit/1';
  const posting = (company) => [company, SHARED, 'html', 'グループ共通の経理 GROUPKEYWORD', '東京都', '正社員', null, 'GROUPKEYWORD グループ会社が共通のページで募集する経理の仕事です。\n'];
  const { path } = await makeFixtureDb(join(tmp.dir, 'same-address'), { jobs: [posting(PEVLO), posting(TORUMI)], exclusions: [[PEVLO, SHARED]], withVectors: false });
  const service = await open({ db: path });
  const found = json(await call(service, 'search_jobs', { query: 'GROUPKEYWORD', limit: 25 }));
  assert.deepEqual(found.results.map((r) => r.id), [jobId(TORUMI, SHARED)], 'only the other company\'s posting is found');
  assert.equal(found.results[0].same_text, undefined, 'and it has no copy to fold');
  assert.equal(json(await call(service, 'filter_jobs', {})).total, 1);
  assert.equal(json(await call(service, 'get_job', { id: jobId(TORUMI, SHARED) })).id, jobId(TORUMI, SHARED));
  const removed = json(await call(service, 'get_job', { id: jobId(PEVLO, SHARED) })); // the same address under the other company is a notice, not a posting
  assert.deepEqual([removed.id, removed.removed_from_jobcontext, 'text' in removed], [jobId(PEVLO, SHARED), true, false]);
});

t('the server says at start what is left out, and a table with no row, rows for postings that are not there, and a file without the table say nothing', async () => {
  const logs = [];
  await open({ db: (await excluded()).path }, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /excluded postings: 2 postings are left out \(job_exclusions: robots_opt_out 2\)/);
  const quiet = [];
  await open({}, { log: (m) => quiet.push(m) });
  assert.doesNotMatch(quiet.join('\n'), /excluded postings/);
  const empty = join(tmp.dir, 'empty-exclusions');
  const none = [];
  const emptied = await open({ db: (await makeFixtureDb(empty, { exclusions: [], withVectors: false })).path }, { log: (m) => none.push(m) });
  assert.doesNotMatch(none.join('\n'), /excluded postings/);
  assert.equal(json(await call(emptied, 'filter_jobs', {})).total, json(await call(await open(), 'filter_jobs', {})).total, 'a table with no row leaves nothing out');
  const ghosts = [];
  const gone = await open({ db: (await makeFixtureDb(join(tmp.dir, 'ghost-exclusions'), { exclusions: [['0999000004008', 'https://nowhere.example/x', 'something_else']], withVectors: false })).path }, { log: (m) => ghosts.push(m) });
  assert.doesNotMatch(ghosts.join('\n'), /excluded postings: [1-9]/, 'a row for a posting that is not in jobs leaves nothing out');
  assert.equal(json(await call(gone, 'filter_jobs', {})).total, json(await call(emptied, 'filter_jobs', {})).total);
});

t('a table job_exclusions that lacks a column stops the start with a message that names it: a server that does not know what to leave out must not serve', async () => {
  const { DatabaseSync } = await import('./testdb.mjs');
  for (const lacking of ['hojin_bango', 'final_url', 'reason']) {
    const path = (await makeFixtureDb(join(tmp.dir, `malformed-${lacking}`), { exclusions: [], withVectors: false })).path;
    const rw = new DatabaseSync(path);
    rw.exec(`DROP TABLE job_exclusions; CREATE TABLE job_exclusions (${['hojin_bango', 'final_url', 'reason'].filter((c) => c !== lacking).map((c) => `${c} TEXT`).join(', ')})`);
    rw.close();
    await assert.rejects(open({ db: path }), (e) => e.name === 'StartupError' && new RegExp(`table job_exclusions has no column ${lacking}: the postings it should leave out would be served; make it again with node mcp/exclude-jobs\\.mjs`).test(e.message), lacking);
  }
});
