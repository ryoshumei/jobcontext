// Run: node --test mcp/exclude-jobs.test.mjs
// exclude-jobs.mjs: the operator's way to take postings out of service (the table job_exclusions, exclusions.mjs) without deleting them: by the host they are served from (the tenants of a
// recruiting service that opts out of being read) or by their URL, with the reason, listed and taken back. It writes the file it is given, which has no default, and nothing but that table.
//
// A rule for this file: the command writes a table into the file it is given, so every path it is given lies inside the directory tempDir() made, and is a copy made there.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { main } = await import('./exclude-jobs.mjs');
const { buildServing } = await import('./build-serving.mjs');
const { openService } = await import('./service.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const A = '0999000004001', B = '0999000004002', C = '0999000004003';
const post = (company, url, title = `求人 ${url.slice(8, 30)}`) => [company, url, 'html', title, '東京都', '正社員', null, `${title} の募集です。EXCLWORD\n`];
const JOBS = [
  post(A, 'https://kakuya.saiyo.example/41qk/recruit/'), post(A, 'https://kakuya.saiyo.example/csaiyo/41qk/pc_job/show/qolo/862'),
  post(B, 'https://dining-kakuu.saiyo.example/qrmt/recruit/'), post(B, 'https://www.dining-kakuu.example/saiyo/career/entry/1/'), // the same company, its own site
  post(C, 'https://other.saiyo.example/x/recruit/'), post(C, 'https://OTHER.example.com/Jobs/1'),
];
const COMPANIES = [[A, '架空屋株式会社', 100, null, null, null, null], [B, '株式会社架空ダイニング', 100, null, null, null, null], [C, '架空オートワークス株式会社', 100, null, null, null, null]];
let n = 0;
const made = async (extra = {}) => (await makeFixtureDb(join(tmp.dir, `main-${n++}`), { companies: COMPANIES, jobs: JOBS, withVectors: false, ...extra })).path;
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const io = () => { const lines = [], errs = []; return { lines, errs, log: (line) => lines.push(line), err: (line) => errs.push(line), now: () => '2026-10-16T01:02:03.000Z' }; };
const rows = (path) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare('SELECT hojin_bango, final_url, reason, added_at FROM job_exclusions ORDER BY final_url').all().map((r) => ({ ...r })); } finally { db.close(); } };
const jobsOf = (path) => { const db = new DatabaseSync(path, { readOnly: true }); try { return JSON.stringify(db.prepare('SELECT * FROM jobs ORDER BY hojin_bango, final_url').all()); } finally { db.close(); } };

t('--host takes out every posting served from that host (only that host: not the company\'s own site, not another tenant, not the parent domain), with the reason and the time, and writes nothing else', async () => {
  const path = await made();
  const before = jobsOf(path);
  const run = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'DINING-KAKUU.saiyo.example'], run), 0, run.errs.join('\n'));
  assert.deepEqual(rows(path), [ // in the order of the URL
    { hojin_bango: B, final_url: 'https://dining-kakuu.saiyo.example/qrmt/recruit/', reason: 'robots_opt_out', added_at: '2026-10-16T01:02:03.000Z' },
    { hojin_bango: A, final_url: 'https://kakuya.saiyo.example/41qk/recruit/', reason: 'robots_opt_out', added_at: '2026-10-16T01:02:03.000Z' },
    { hojin_bango: A, final_url: 'https://kakuya.saiyo.example/csaiyo/41qk/pc_job/show/qolo/862', reason: 'robots_opt_out', added_at: '2026-10-16T01:02:03.000Z' },
  ]);
  assert.equal(jobsOf(path), before, 'the postings stay in jobs, as they were');
  assert.match(run.lines.join('\n'), /^excluded 3 postings \(robots_opt_out\): kakuya\.saiyo\.example 2, dining-kakuu\.saiyo\.example 1; 0 were excluded already; job_exclusions has 3 rows now$/m);
  // the parent domain is not a host of any posting
  const parent = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'saiyo.example'], parent), 2);
  assert.match(parent.errs.join('\n'), /no posting is served from the host saiyo\.example; nothing was written/);
  assert.equal(rows(path).length, 3);
});

t('--url takes out the postings with exactly that URL; running it again changes nothing and says so', async () => {
  const path = await made();
  const run = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--url', 'https://www.dining-kakuu.example/saiyo/career/entry/1/'], run), 0, run.errs.join('\n'));
  assert.deepEqual(rows(path).map((r) => r.final_url), ['https://www.dining-kakuu.example/saiyo/career/entry/1/']);
  const again = io();
  again.now = () => '2027-01-01T00:00:00.000Z';
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--url', 'https://www.dining-kakuu.example/saiyo/career/entry/1/', '--host', 'other.saiyo.example'], again), 0);
  assert.match(again.lines.join('\n'), /^excluded 1 postings \(robots_opt_out\): other\.saiyo\.example 1; 1 were excluded already; job_exclusions has 2 rows now$/m);
  assert.equal(rows(path).find((r) => r.final_url.includes('dining-kakuu.example')).added_at, '2026-10-16T01:02:03.000Z', 'the first time it was excluded stays');
});

t('when nothing is new the line says so in words (no empty list of hosts), for the command and for the dry run, and the singular is a singular', async () => {
  const path = await made();
  await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example', '--url', 'https://www.dining-kakuu.example/saiyo/career/entry/1/'], io());
  const before = rows(path);
  const same = io();
  same.now = () => '2027-01-01T00:00:00.000Z';
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example'], same), 0, same.errs.join('\n'));
  assert.deepEqual(same.lines, ['nothing new to exclude (robots_opt_out): all 3 postings are excluded already (kakuya.saiyo.example 2, dining-kakuu.saiyo.example 1); job_exclusions still has 4 rows']);
  assert.deepEqual(rows(path), before, 'not a row changed, not a time');
  const dry = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--dry-run'], dry), 0);
  assert.deepEqual(dry.lines, ['dry run: nothing to exclude: all 2 postings are excluded already (kakuya.saiyo.example 2); nothing was written']);
  const one = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--url', 'https://www.dining-kakuu.example/saiyo/career/entry/1/'], one), 0);
  assert.deepEqual(one.lines, ['nothing new to exclude (robots_opt_out): the posting is excluded already (www.dining-kakuu.example 1); job_exclusions still has 4 rows']);
  assert.ok(!same.lines.concat(dry.lines, one.lines).join('\n').includes('): ;'), 'no empty list');
});

t('--dry-run says what would be excluded and writes nothing, not even the table; --list reads and cannot write', async () => {
  const path = await made();
  const before = sha(path);
  const run = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--dry-run'], run), 0, run.errs.join('\n'));
  assert.match(run.lines.join('\n'), /^dry run: would exclude 2 postings \(robots_opt_out\): kakuya\.saiyo\.example 2; 0 are excluded already; nothing was written$/m);
  assert.equal(sha(path), before, 'not a byte of the file');
  const none = io();
  assert.equal(await main(['--db', path, '--list'], none), 0);
  assert.match(none.lines.join('\n'), /^job_exclusions: no table, nothing is excluded$/m);
  await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example'], io());
  const listed = io();
  assert.equal(await main(['--db', path, '--list'], listed), 0);
  assert.deepEqual(listed.lines, ['job_exclusions: 3 rows', 'robots_opt_out: 3 postings', '  kakuya.saiyo.example 2', '  dining-kakuu.saiyo.example 1']);
});

t('--remove takes postings back into service (by host or URL) for ONE reason, and says what it removed; a selector that matches no row of that reason is refused and nothing is removed', async () => {
  const path = await made();
  await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example'], io());
  const refused = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'nobody.example'], refused), 2);
  assert.match(refused.errs.join('\n'), /no row of job_exclusions with the reason robots_opt_out is for the host nobody\.example; nothing was removed/);
  assert.equal(rows(path).length, 3);
  const run = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example'], run), 0, run.errs.join('\n'));
  assert.match(run.lines.join('\n'), /^removed 2 rows \(robots_opt_out: kakuya\.saiyo\.example 2\); job_exclusions has 1 rows now$/m);
  assert.deepEqual(rows(path).map((r) => r.final_url), ['https://dining-kakuu.saiyo.example/qrmt/recruit/']);
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--url', 'https://dining-kakuu.saiyo.example/qrmt/recruit/'], io()), 0);
  assert.deepEqual(rows(path), []);
});

// Found in a review (2026-10-17): --remove --host used to delete every row of a host, whatever its reason. A fixture showed it serving a posting again that the company had asked to be
// taken out (company_request), and it would have undone a robots_opt_out, which is a hard line (the site does not allow the collection). A host can hold rows of several reasons (a tenant that opted out,
// a page of it that is a list, a posting of it that the company asked to be taken out), so a row is taken back for the reason it was given for, and for no other.
const when = (day) => ({ added_at: `${day}T01:02:03.000Z` });
const KAKUYA_ROOT = 'https://kakuya.saiyo.example/41qk/recruit/', KAKUYA_SHOW = 'https://kakuya.saiyo.example/csaiyo/41qk/pc_job/show/qolo/862';
const rowOf = (path, url) => rows(path).find((r) => r.final_url === url);
// one host, three reasons: the tenant opted out (the root), the company asked for a posting (the show page), a third page was excluded for the gate (and has its own host below)
async function severalReasons() {
  const path = await made();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--url', KAKUYA_ROOT], io()), 0);
  assert.equal(await main(['--db', path, '--reason', 'company_request', '--url', KAKUYA_SHOW], io()), 0);
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'dining-kakuu.saiyo.example'], io()), 0);
  return path;
}

t('--remove --reason R --host H takes back the rows of H that have the reason R and keeps the others: a host with rows of several reasons loses one reason at a time, and the log says what stayed', async () => {
  const path = await severalReasons();
  assert.deepEqual(rows(path).map((r) => [r.final_url, r.reason]), [
    ['https://dining-kakuu.saiyo.example/qrmt/recruit/', 'robots_opt_out'], [KAKUYA_ROOT, 'robots_opt_out'], [KAKUYA_SHOW, 'company_request'],
  ]);
  // the company asked for the show page: taking back the host for that reason gives that page back and nothing else
  const first = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'company_request', '--host', 'kakuya.saiyo.example'], first), 0, first.errs.join('\n'));
  assert.match(first.lines.join('\n'), /^removed 1 rows \(company_request: kakuya\.saiyo\.example 1\); kept 1 rows of the same hosts or URLs for other reasons \(robots_opt_out 1\); job_exclusions has 2 rows now$/m);
  assert.deepEqual(rows(path).map((r) => [r.final_url, r.reason]), [['https://dining-kakuu.saiyo.example/qrmt/recruit/', 'robots_opt_out'], [KAKUYA_ROOT, 'robots_opt_out']], 'the opt-out of the tenant stays');
  // the other way round: a company_request is not touched by a command about robots_opt_out
  const again = await severalReasons();
  const second = io();
  assert.equal(await main(['--db', again, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example'], second), 0, second.errs.join('\n'));
  assert.match(second.lines.join('\n'), /removed 1 rows \(robots_opt_out: kakuya\.saiyo\.example 1\); kept 1 rows of the same hosts or URLs for other reasons \(company_request 1\)/);
  assert.deepEqual(rows(again).map((r) => [r.final_url, r.reason]), [['https://dining-kakuu.saiyo.example/qrmt/recruit/', 'robots_opt_out'], [KAKUYA_SHOW, 'company_request']], 'the company\'s request stays');
  assert.equal(rowOf(again, KAKUYA_SHOW).added_at, '2026-10-16T01:02:03.000Z', 'a row that stays is not touched, its time included');
});

t('a host with rows of three reasons (an opt-out, a company\'s request, a page of the gate) loses only the reason it is asked about, and the log counts the two that stay', async () => {
  const LIST = 'https://kakuya.saiyo.example/job/index/slist/';
  const path = await made({ jobs: [...JOBS, post(A, LIST, '求人一覧')] });
  for (const [reason, url] of [['robots_opt_out', KAKUYA_ROOT], ['company_request', KAKUYA_SHOW], ['not_a_posting', LIST]]) assert.equal(await main(['--db', path, '--reason', reason, '--url', url], io()), 0);
  const run = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example'], run), 0, run.errs.join('\n'));
  assert.match(run.lines.join('\n'), /^removed 1 rows \(robots_opt_out: kakuya\.saiyo\.example 1\); kept 2 rows of the same hosts or URLs for other reasons \(company_request 1, not_a_posting 1\); job_exclusions has 2 rows now$/m);
  assert.deepEqual(rows(path).map((r) => [r.final_url, r.reason]), [[LIST, 'not_a_posting'], [KAKUYA_SHOW, 'company_request']].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  const listed = io();
  assert.equal(await main(['--db', path, '--list'], listed), 0);
  assert.deepEqual(listed.lines.slice(0, 2), ['job_exclusions: 2 rows', 'company_request: 1 postings'], 'what --list shows by reason');
  assert.ok(listed.lines.includes('not_a_posting: 1 pages'), 'and the pages of the gate are pages');
});

t('a command for a reason that the host has no rows of is refused, nothing is removed, and the message says which reasons the host does have; the same for a URL', async () => {
  const path = await severalReasons();
  const before = rows(path);
  const refused = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'gone_from_source', '--host', 'kakuya.saiyo.example'], refused), 2);
  assert.match(refused.errs.join('\n'), /^exclude-jobs: no row of job_exclusions with the reason gone_from_source is for the host kakuya\.saiyo\.example \(it has rows of company_request and robots_opt_out, which this does not touch\); nothing was removed$/m);
  const byUrl = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--url', KAKUYA_SHOW], byUrl), 2);
  assert.match(byUrl.errs.join('\n'), /no row of job_exclusions with the reason robots_opt_out is for the URL https:\/\/kakuya\.saiyo\.example\/csaiyo\/41qk\/pc_job\/show\/qolo\/862 \(it has a row of company_request, which this does not touch\); nothing was removed/);
  // one selector that matches and one that does not: nothing at all is removed
  const half = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'dining-kakuu.saiyo.example', '--url', KAKUYA_SHOW], half), 2);
  assert.deepEqual(rows(path), before, 'not a row');
});

t('--remove without --reason is refused, and says why: a host can hold rows of several reasons, and only the rows of the reason given are taken back', async () => {
  const path = await severalReasons();
  const before = sha(path);
  const run = io();
  assert.equal(await main(['--db', path, '--remove', '--host', 'kakuya.saiyo.example'], run), 2);
  assert.match(run.errs.join('\n'), /--reason is required to take postings back into service \(robots_opt_out, company_request, gone_from_source, bot_blocked, deadline_passed, company_closed, wrong_company\): a host can hold rows of several reasons, and only the rows of the reason given are taken back/);
  assert.equal(sha(path), before, 'not a byte');
});

t('--remove --reason not_a_posting is refused with the way back: --screen and build-serving.mjs exclude those pages again, so they come back only by taking the screen back out of the code, or, for a page that is a posting after all, by changing the URL patterns of the gate', async () => {
  const path = await made();
  assert.equal(await main(['--db', path, '--screen'], io()), 0); // nothing in this fixture is a list page: the table is not made
  const rw = new DatabaseSync(path);
  rw.exec('CREATE TABLE IF NOT EXISTS job_exclusions (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
  rw.prepare('INSERT INTO job_exclusions VALUES (?, ?, ?, ?)').run(A, KAKUYA_ROOT, 'not_a_posting', '2026-10-16T01:02:03.000Z');
  rw.close();
  const before = sha(path);
  for (const selector of [['--host', 'kakuya.saiyo.example'], ['--url', KAKUYA_ROOT]]) {
    const run = io();
    assert.equal(await main(['--db', path, '--remove', '--reason', 'not_a_posting', ...selector], run), 2, selector.join(' '));
    assert.match(run.errs.join('\n'), /^exclude-jobs: --remove cannot take back pages excluded as not_a_posting: --screen and build-serving\.mjs exclude them again, so they come back only by taking the screen back out of the code \(or, for a page that is a posting after all, by changing the URL patterns of the gate in jobs\/quality\.mjs\)$/m, selector.join(' '));
  }
  assert.equal(sha(path), before, 'not a byte');
  assert.equal(rows(path).length, 1, 'the row is there');
});

t('--remove and the server: a posting of a tenant that opted out stays out of the answers when a company_request of the same host is taken back, and comes back when its own reason is', async () => {
  const path = await severalReasons();
  const search = async () => { const service = await openService({ db: path, searchPerCompany: 0, matchPerCompany: 0 }, { embedder: null, log: () => {} }); try { return JSON.parse((await service.tools.search_jobs.handler({ query: 'EXCLWORD', limit: 25 })).content[0].text).results.map((r) => r.url); } finally { service.close(); } };
  assert.ok(!(await search()).includes(KAKUYA_SHOW) && !(await search()).includes(KAKUYA_ROOT));
  await main(['--db', path, '--remove', '--reason', 'company_request', '--host', 'kakuya.saiyo.example'], io());
  const afterRequest = await search();
  assert.ok(afterRequest.includes(KAKUYA_SHOW), 'the page the company had asked about is served again');
  assert.ok(!afterRequest.includes(KAKUYA_ROOT), 'the page of the tenant that opted out is not');
  await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example'], io());
  assert.ok((await search()).includes(KAKUYA_ROOT), 'and when the opt-out itself is taken back, it is');
});

t('the server leaves out what the command excluded (and serves it again when it is taken back): the command and the server agree on what the table is', async () => {
  const path = await made();
  const search = async () => { const service = await openService({ db: path, searchPerCompany: 0, matchPerCompany: 0 }, { embedder: null, log: () => {} }); try { return JSON.parse((await service.tools.search_jobs.handler({ query: 'EXCLWORD', limit: 25 })).content[0].text).results.map((r) => r.url).sort(); } finally { service.close(); } };
  const all = await search();
  assert.equal(all.length, JOBS.length);
  await main(['--db', path, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example'], io());
  assert.deepEqual(await search(), all.filter((url) => !/kakuya\.saiyo\.example|dining-kakuu\.saiyo\.example/.test(url)));
  await main(['--db', path, '--remove', '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example', '--host', 'dining-kakuu.saiyo.example'], io());
  assert.deepEqual(await search(), all);
});

t('mistakes are refused with exit code 2 and nothing is written: no --db (there is no default), a file that is not there (it is not made), a serving file, a database without postings, no reason, a reason that is not one, no selector, a host that is a URL, two modes at once', async () => {
  const path = await made();
  const before = sha(path);
  const refuse = async (args, pattern) => { const run = io(); assert.equal(await main(args, run), 2, args.join(' ')); assert.match(run.errs.join('\n'), pattern, args.join(' ')); };
  await refuse([], /--db <file> is required/);
  await refuse(['--reason', 'robots_opt_out', '--host', 'x.example'], /--db <file> is required/);
  const missing = join(tmp.dir, 'missing', 'x.sqlite');
  await refuse(['--db', missing, '--list'], /does not exist/);
  assert.equal(existsSync(join(tmp.dir, 'missing')), false);
  await refuse(['--db', path, '--host', 'kakuya.saiyo.example'], /--reason is required/);
  await refuse(['--db', path, '--reason', 'because', '--host', 'kakuya.saiyo.example'], /--reason must be one of robots_opt_out, company_request, gone_from_source, bot_blocked, deadline_passed, not_a_posting, company_closed, wrong_company, not "because"/);
  await refuse(['--db', path, '--reason', 'robots_opt_out'], /give at least one --host or --url/);
  await refuse(['--db', path, '--reason', 'robots_opt_out', '--host', 'https://kakuya.saiyo.example/'], /--host is a host name such as [a-z0-9.-]+, not "https:\/\/kakuya\.saiyo\.example\/"/);
  await refuse(['--db', path, '--reason', 'robots_opt_out', '--url', 'kakuya'], /--url is the address of a posting, as jobs\.final_url has it, not "kakuya"/);
  await refuse(['--db', path, '--list', '--remove'], /--list and --remove cannot be given together/);
  await refuse(['--db', path, '--remove', '--reason', 'because', '--host', 'kakuya.saiyo.example'], /--reason must be one of robots_opt_out, company_request, gone_from_source, bot_blocked, deadline_passed, not_a_posting, company_closed, wrong_company, not "because"/);
  await refuse(['--db', path, '--reason', 'robots_opt_out', '--host', 'x.example', '--bogus'], /Unknown option/);
  await refuse(['--db', path, '--reason', 'robots_opt_out', '--url', 'https://no-such.example/1'], /no posting has the URL https:\/\/no-such\.example\/1; nothing was written/);
  assert.equal(sha(path), before, 'not a byte');
  // a database without the postings of ours
  const bare = join(tmp.dir, `bare-${n++}.sqlite`);
  const rw = new DatabaseSync(bare);
  rw.exec('CREATE TABLE t (x)');
  rw.close();
  const bareBefore = sha(bare);
  await refuse(['--db', bare, '--reason', 'robots_opt_out', '--host', 'x.example'], /has no table jobs/);
  assert.equal(sha(bare), bareBefore);
  // a serving file: the postings that are excluded are not in it, and the table is not written there
  const slim = join(tmp.dir, `slim-${n++}`, 'serving.sqlite');
  await buildServing({ source: await made(), out: slim, log: () => {} });
  const slimBefore = sha(slim);
  await refuse(['--db', slim, '--reason', 'robots_opt_out', '--host', 'kakuya.saiyo.example'], /is a serving file/);
  assert.equal(sha(slim), slimBefore);
  assert.deepEqual(readdirSync(tmp.dir).filter((name) => /\.lock$|-journal$/.test(name)), []);
});

t('--help says what it does, in particular that --db has no default', async () => {
  const run = io();
  assert.equal(await main(['--help'], run), 0);
  assert.match(run.lines.join('\n'), /--db <file>[^\n]*no default/);
  assert.match(run.lines.join('\n'), /--reason robots_opt_out/);
  assert.match(run.lines.join('\n'), /--host/);
  assert.match(run.lines.join('\n'), /--remove/);
});

// ---- --closed-companies (2026-10-24, the last part of the work against showing a posting under the wrong company). gBizINFO marks a corporation that the register has closed (merged into another company, or dissolved) with the words （閉鎖）
// behind its name; 11 of them still had 672 postings on the file of 2026-10-23, 399 of them served ("Never show a live posting under a company that no longer exists"). The command takes every
// posting of a closed company out of service, as --screen does for the pages that are no postings: alone (with --dry-run), safe to run again, and only ever adding rows.
const D = '0999000004004', E = '0999000004005', F = '0999000004006', G = '0999000004007';
const CLOSED_COMPANIES = [
  ...COMPANIES, [D, '旧架空電機株式会社（閉鎖）', 100, null, null, null, null], [E, '株式会社元架空教育（閉鎖）', 100, null, null, null, null],
  [F, '閉鎖されていない株式会社', 100, null, null, null, null], [G, '株式会社何もない(閉鎖)', 100, null, null, null, null], // G is closed and has no posting
];
const CLOSED_JOBS = [
  ...JOBS, post(D, 'https://hrmos.example/old/1'), post(D, 'https://hrmos.example/old/2'), post(E, 'https://hrmos.example/old/3'), post(F, 'https://live.example/1'),
];
const closedMade = (extra = {}) => made({ companies: CLOSED_COMPANIES, jobs: CLOSED_JOBS, ...extra });

t('--closed-companies takes every posting of a closed company out of service (reason company_closed, the time), leaves the others, and keeps the reason of a posting that was out already; --dry-run says it and writes nothing', async () => {
  const path = await closedMade({ exclusions: [[E, 'https://hrmos.example/old/3', 'gone_from_source']] });
  const before = jobsOf(path), rowsBefore = rows(path);
  const dry = io();
  assert.equal(await main(['--db', path, '--closed-companies', '--dry-run'], dry), 0, dry.errs.join('\n'));
  assert.deepEqual(dry.lines, ['dry run: would exclude 2 postings of 1 closed company (company_closed): 旧架空電機株式会社（閉鎖） 2; 1 is excluded already; nothing was written']);
  assert.deepEqual(rows(path), rowsBefore, 'nothing was written');
  const run = io();
  assert.equal(await main(['--db', path, '--closed-companies'], run), 0, run.errs.join('\n'));
  assert.deepEqual(run.lines, ['excluded 2 postings of 1 closed company (company_closed): 旧架空電機株式会社（閉鎖） 2; 1 was excluded already; job_exclusions has 3 rows now']);
  assert.deepEqual(rows(path).map((r) => [r.hojin_bango, r.final_url, r.reason, r.added_at]), [
    [D, 'https://hrmos.example/old/1', 'company_closed', '2026-10-16T01:02:03.000Z'],
    [D, 'https://hrmos.example/old/2', 'company_closed', '2026-10-16T01:02:03.000Z'],
    [E, 'https://hrmos.example/old/3', 'gone_from_source', rowsBefore[0].added_at],
  ], 'the posting that was out for another reason keeps it, and its time; the live company and the one with no posting have no row');
  assert.equal(jobsOf(path), before, 'the postings stay in jobs, as they were');
});

t('--closed-companies can be run again after every load: a second run adds nothing and says so, and a posting of a closed company that arrived since is the one new row', async () => {
  const path = await closedMade();
  await main(['--db', path, '--closed-companies'], io());
  const again = io();
  again.now = () => '2027-01-01T00:00:00.000Z';
  assert.equal(await main(['--db', path, '--closed-companies'], again), 0);
  assert.deepEqual(again.lines, ['nothing new to exclude: all 3 postings of the closed companies are excluded already; job_exclusions still has 3 rows']);
  const db = new DatabaseSync(path);
  db.prepare('INSERT INTO jobs (hojin_bango, url, final_url, source, title, text) VALUES (?, ?, ?, ?, ?, ?)').run(E, 'https://hrmos.example/new/9', 'https://hrmos.example/new/9', 'html', '新しい求人', '本文');
  db.close();
  const later = io();
  later.now = () => '2027-01-01T00:00:00.000Z';
  assert.equal(await main(['--db', path, '--closed-companies'], later), 0);
  assert.deepEqual(later.lines, ['excluded 1 posting of 1 closed company (company_closed): 株式会社元架空教育（閉鎖） 1; 3 were excluded already; job_exclusions has 4 rows now']);
  assert.deepEqual(rows(path).find((r) => r.final_url.endsWith('/9')), { hojin_bango: E, final_url: 'https://hrmos.example/new/9', reason: 'company_closed', added_at: '2027-01-01T00:00:00.000Z' });
  assert.equal(rows(path).find((r) => r.final_url.endsWith('/1')).added_at, '2026-10-16T01:02:03.000Z', 'the first time stays');
});

t('--closed-companies with no closed company that has a posting says so and writes nothing; it makes the table when the file has none; it goes alone, like --screen', async () => {
  const none = await made();
  const run = io();
  assert.equal(await main(['--db', none, '--closed-companies'], run), 0, run.errs.join('\n'));
  assert.deepEqual(run.lines, ['no closed company (閉鎖) has a posting: nothing to exclude']);
  const fresh = await closedMade();
  const db = new DatabaseSync(fresh);
  db.exec('DROP TABLE IF EXISTS job_exclusions');
  db.close();
  assert.equal(await main(['--db', fresh, '--closed-companies'], io()), 0);
  assert.equal(rows(fresh).length, 3, 'the table is made');
  const before = sha(fresh);
  for (const extra of [['--reason', 'company_closed'], ['--host', 'hrmos.example'], ['--url', 'https://live.example/1'], ['--remove'], ['--list'], ['--screen']]) {
    const refused = io();
    assert.equal(await main(['--db', fresh, '--closed-companies', ...extra], refused), 2, extra.join(' '));
    assert.match(refused.errs.join('\n'), /--closed-companies goes alone \(with --dry-run\)/, extra.join(' '));
  }
  assert.equal(sha(fresh), before, 'not a byte');
  const noCompanies = join(tmp.dir, `nocompanies-${n++}.sqlite`);
  const bare = new DatabaseSync(noCompanies);
  bare.exec('CREATE TABLE jobs (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url))');
  bare.close();
  const missing = io();
  assert.equal(await main(['--db', noCompanies, '--closed-companies'], missing), 2);
  assert.match(missing.errs.join('\n'), /has no table companies/);
});

t('--remove --reason company_closed takes the postings of a host back (the rows of that reason only), and isClosedName reads the words gBizINFO puts behind the name of a closed corporation', async () => {
  const { isClosedName } = await import('./exclusions.mjs');
  for (const name of ['旧架空電機株式会社（閉鎖）', '株式会社何もない(閉鎖)', 'ＫＡＫＵ架空‐関信越（閉鎖） ']) assert.equal(isClosedName(name), true, name);
  for (const name of ['閉鎖されていない株式会社', '（閉鎖）株式会社', '架空電機株式会社', '', null, undefined]) assert.equal(isClosedName(name), false, String(name));
  const path = await closedMade();
  await main(['--db', path, '--closed-companies'], io());
  const back = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'company_closed', '--host', 'hrmos.example'], back), 0, back.errs.join('\n'));
  assert.equal(rows(path).length, 0);
});

// ---- --urls-file (the weekly refresh of the operator's pipeline): the postings that a refresh finds gone are thousands, and one --url a process (a scan of jobs each, an address of 255 bytes that the xargs of macOS skips) is not a way to say so
const urlsFile = (lines, name = `urls-${n++}.txt`) => { const f = join(tmp.dir, name); writeFileSync(f, lines.join('\n') + '\n'); return f; };
const DINING_OWN = 'https://www.dining-kakuu.example/saiyo/career/entry/1/', OTHER_ROOT = 'https://other.saiyo.example/x/recruit/';

t('--urls-file is --url for a list: one address a line, empty lines and # lines left out, CRLF and blanks around an address tolerated; it excludes the postings with exactly those URLs, says the same words, and joins --url and --host', async () => {
  const path = await made();
  const file = urlsFile(['# gone at the last check', '', `  ${DINING_OWN}  `, `${OTHER_ROOT}\r`, '   ', KAKUYA_ROOT, DINING_OWN]);
  const run = io();
  assert.equal(await main(['--db', path, '--reason', 'gone_from_source', '--urls-file', file], run), 0, run.errs.join('\n'));
  assert.deepEqual(rows(path).map((r) => [r.final_url, r.reason]), [[KAKUYA_ROOT, 'gone_from_source'], [OTHER_ROOT, 'gone_from_source'], [DINING_OWN, 'gone_from_source']], 'in the order of the address');
  assert.match(run.lines.join('\n'), /^excluded 3 postings \(gone_from_source\): kakuya\.saiyo\.example 1, other\.saiyo\.example 1, www\.dining-kakuu\.example 1; 0 were excluded already; job_exclusions has 3 rows now$/m);
  // together with --url and --host, an address that is in two of them once; what is out already keeps its reason and its time
  const more = io();
  assert.equal(await main(['--db', path, '--reason', 'robots_opt_out', '--urls-file', urlsFile([KAKUYA_ROOT]), '--url', KAKUYA_ROOT, '--host', 'dining-kakuu.saiyo.example'], more), 0, more.errs.join('\n'));
  assert.match(more.lines.join('\n'), /^excluded 1 postings \(robots_opt_out\): dining-kakuu\.saiyo\.example 1; 1 were excluded already; job_exclusions has 4 rows now$/m);
  assert.equal(rowOf(path, KAKUYA_ROOT).reason, 'gone_from_source');
});

t('--urls-file: a list of 60 addresses (one scan of the table) excludes exactly what the same 60 --url do (one lookup each)', async () => {
  const jobs = Array.from({ length: 90 }, (_, i) => post(A, `https://bulk.example/${'x'.repeat(260)}/${i}`)); // addresses of 280 bytes: past what the xargs of macOS takes
  const viaFile = await made({ jobs: [...JOBS, ...jobs] }), viaUrls = await made({ jobs: [...JOBS, ...jobs] });
  const chosen = jobs.filter((_, i) => i % 3 !== 1).slice(0, 60).map((j) => j[1]);
  assert.equal(chosen.length, 60);
  assert.equal(await main(['--db', viaFile, '--reason', 'gone_from_source', '--urls-file', urlsFile(chosen)], io()), 0);
  assert.equal(await main(['--db', viaUrls, '--reason', 'gone_from_source', ...chosen.flatMap((u) => ['--url', u])], io()), 0);
  assert.deepEqual(rows(viaFile).map((r) => [r.hojin_bango, r.final_url, r.reason]), rows(viaUrls).map((r) => [r.hojin_bango, r.final_url, r.reason]));
  assert.equal(rows(viaFile).length, 60);
});

t('--urls-file: an address no posting has, a line that is no address, an empty file and a file that is not there are refused (the lines named, the file never read as a list of nothing) and nothing is written', async () => {
  const path = await made();
  const before = sha(path);
  const refuse = async (args, pattern) => { const run = io(); assert.equal(await main(args, run), 2, args.join(' ')); assert.match(run.errs.join('\n'), pattern, args.join(' ')); };
  await refuse(['--db', path, '--reason', 'gone_from_source', '--urls-file', urlsFile([KAKUYA_ROOT, 'https://no-such.example/1', 'https://no-such.example/2'])], /no posting has the URL https:\/\/no-such\.example\/1, no posting has the URL https:\/\/no-such\.example\/2; nothing was written/);
  await refuse(['--db', path, '--reason', 'gone_from_source', '--urls-file', urlsFile([KAKUYA_ROOT, 'kakuya', '', 'ftp://x.example/1'])], /--urls-file .*: line 2 is not the address of a posting \("kakuya"\), line 4 is not the address of a posting \("ftp:\/\/x\.example\/1"\)/);
  await refuse(['--db', path, '--reason', 'gone_from_source', '--urls-file', urlsFile(['# nothing', '', '  '])], /--urls-file .*: lists no address \(a list of nothing excludes nothing, and that is a mistake to stop on\)/);
  await refuse(['--db', path, '--reason', 'gone_from_source', '--urls-file', join(tmp.dir, 'nowhere.txt')], /--urls-file: cannot read .*nowhere\.txt/);
  await refuse(['--db', path, '--reason', 'gone_from_source', '--urls-file', ''], /--urls-file: names no file/);
  assert.equal(sha(path), before, 'not a byte');
});

t('--urls-file with --dry-run writes nothing; with --remove --reason R it takes back the rows of that reason at those addresses and keeps the others (the way back of a refresh)', async () => {
  const path = await made();
  const file = urlsFile([KAKUYA_ROOT, KAKUYA_SHOW, DINING_OWN]);
  const before = sha(path);
  const dry = io();
  assert.equal(await main(['--db', path, '--reason', 'gone_from_source', '--urls-file', file, '--dry-run'], dry), 0, dry.errs.join('\n'));
  assert.match(dry.lines.join('\n'), /^dry run: would exclude 3 postings \(gone_from_source\): kakuya\.saiyo\.example 2, www\.dining-kakuu\.example 1; 0 are excluded already; nothing was written$/m);
  assert.equal(sha(path), before);
  assert.equal(await main(['--db', path, '--reason', 'gone_from_source', '--urls-file', file], io()), 0);
  assert.equal(await main(['--db', path, '--reason', 'company_request', '--url', OTHER_ROOT], io()), 0);
  const back = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'gone_from_source', '--urls-file', urlsFile([KAKUYA_ROOT, DINING_OWN, OTHER_ROOT])], back), 2, 'OTHER_ROOT has no row of that reason: refused whole');
  assert.match(back.errs.join('\n'), /no row of job_exclusions with the reason gone_from_source is for the URL https:\/\/other\.saiyo\.example\/x\/recruit\/ \(it has a row of company_request, which this does not touch\); nothing was removed/);
  assert.equal(rows(path).length, 4);
  const ok = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'gone_from_source', '--urls-file', urlsFile([KAKUYA_ROOT, DINING_OWN])], ok), 0, ok.errs.join('\n'));
  assert.match(ok.lines.join('\n'), /^removed 2 rows \(gone_from_source: kakuya\.saiyo\.example 1, www\.dining-kakuu\.example 1\); job_exclusions has 2 rows now$/m);
  assert.deepEqual(rows(path).map((r) => r.reason).sort(), ['company_request', 'gone_from_source']);
});

t('--urls-file goes with excluding and --remove: --screen, --closed-companies and --list refuse it; --help names it', async () => {
  const path = await made();
  const file = urlsFile([KAKUYA_ROOT]);
  const refuse = async (args, pattern) => { const run = io(); assert.equal(await main(args, run), 2, args.join(' ')); assert.match(run.errs.join('\n'), pattern, args.join(' ')); };
  await refuse(['--db', path, '--screen', '--urls-file', file], /--screen goes alone/);
  await refuse(['--db', path, '--closed-companies', '--urls-file', file], /--closed-companies goes alone/);
  await refuse(['--db', path, '--list', '--urls-file', file], /--list goes alone: it takes no --urls-file/);
  const help = io();
  assert.equal(await main(['--help'], help), 0);
  assert.match(help.lines.join('\n'), /--urls-file <file>/);
});

t('--company <法人番号> limits --url, --urls-file and --host to the rows of that company: an address that two companies hold goes out under the named one only (wrong_company: the posting is the other\'s, which keeps it); the dry run says what it would write per company and host; --remove is scoped the same way', async () => {
  const SHARED = 'https://recruit.jobcan.example/kakuurecruit/show/k042/1', SHARED_2 = 'https://recruit.jobcan.example/kakuurecruit/show/k042/2';
  const path = await made({ jobs: [...JOBS, post(A, SHARED), post(B, SHARED), post(A, SHARED_2), post(B, SHARED_2)] });
  const before = sha(path);
  const dry = io();
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', A, '--urls-file', urlsFile([SHARED, SHARED_2]), '--dry-run'], dry), 0, dry.errs.join('\n'));
  assert.match(dry.lines.join('\n'), /^dry run: would exclude 2 postings \(wrong_company\) of 0999000004001 架空屋株式会社 \(recruit\.jobcan\.example 2\); 0 are excluded already; nothing was written$/m);
  assert.equal(sha(path), before, 'nothing was written');
  const run = io();
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', A, '--url', SHARED], run), 0, run.errs.join('\n'));
  assert.match(run.lines.join('\n'), /^excluded 1 postings \(wrong_company\) of 0999000004001 架空屋株式会社 \(recruit\.jobcan\.example 1\); 0 were excluded already; job_exclusions has 1 rows now$/m);
  assert.deepEqual(rows(path).map((r) => [r.hojin_bango, r.final_url, r.reason]), [[A, SHARED, 'wrong_company']], 'the company it belongs to keeps its row in service');
  // --host, scoped: the rows of that host under that company only
  const host = io();
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', A, '--host', 'recruit.jobcan.example'], host), 0, host.errs.join('\n'));
  assert.deepEqual(rows(path).map((r) => [r.hojin_bango, r.final_url.slice(-1)]), [[A, '1'], [A, '2']]);
  // --remove, scoped: B's row of the same address is out too (scoped to B), and only A's comes back
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', B, '--url', SHARED], io()), 0);
  const back = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'wrong_company', '--company', A, '--url', SHARED], back), 0, back.errs.join('\n'));
  assert.match(back.lines.join('\n'), /^removed 1 rows \(wrong_company\) of 0999000004001 架空屋株式会社 \(recruit\.jobcan\.example 1\); job_exclusions has 2 rows now$/m);
  assert.deepEqual(rows(path).map((r) => [r.hojin_bango, r.final_url.slice(-1)]), [[B, '1'], [A, '2']]);
  // a selector that names no row of the company is an error, and nothing is written; a company is a 法人番号
  const none = io();
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', C, '--url', SHARED], none), 2);
  assert.match(none.errs.join('\n'), /no posting of 0999000004003 has the URL https:\/\/recruit\.jobcan\.example\/kakuurecruit\/show\/k042\/1; nothing was written/);
  const noneBack = io();
  assert.equal(await main(['--db', path, '--remove', '--reason', 'wrong_company', '--company', C, '--url', SHARED], noneBack), 2);
  assert.match(noneBack.errs.join('\n'), /no row of job_exclusions of the company 0999000004003 with the reason wrong_company is for the URL https:\/\/recruit\.jobcan\.example\/kakuurecruit\/show\/k042\/1; nothing was removed/);
  assert.equal(rows(path).length, 2);
  const named = io();
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', '架空工業', '--url', SHARED], named), 2);
  assert.match(named.errs.join('\n'), /--company is the 法人番号 of one company \(13 digits\), not "架空工業"/);
  assert.equal(await main(['--db', path, '--reason', 'wrong_company', '--company', A, '--company', B, '--url', SHARED], io()), 2, 'one company a command');
  for (const alone of [['--screen'], ['--closed-companies'], ['--list']]) assert.equal(await main(['--db', path, ...alone, '--company', A], io()), 2, `${alone} takes no --company`);
  assert.equal(rows(path).length, 2, 'nothing was written by the refused commands');
});
