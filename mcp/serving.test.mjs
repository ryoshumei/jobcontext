// Run: node --test mcp/serving.test.mjs
// The server on a serving file (build-serving.mjs): a file with no trigram index (jobs_fts) and none of the pipeline's tables. What it does at start (the checks that assumed
// jobs_fts), what it says about itself, what it does when the search index goes while it runs, and that the descriptions and counts are those of the main file.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { buildServing } = await import('./build-serving.mjs');
const { writeAliases } = await import('./build-aliases.mjs');
const { jobId } = await import('./ids.mjs');
const { StartupError } = await import('./errors.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const ACME = '0999000002005', PEVLO = '0999000002001', TORUMI = '0999000002002';
const pt = (n, extra) => [ACME, `https://pt.example/${n}`, 'html', `パート求人 PTWORD${n}`, '東京都', 'アルバイト', null, `PTWORD${n} 販売のパートです。\n`, extra];
const JOBS = [...FIXTURE_JOBS, pt(1), pt(2, { ai_restricted: 1 })];
const FIELDS = { 'https://pt.example/1': ['part_time'], 'https://pt.example/2': ['part_time'], [FIXTURE_JOBS[0][1]]: ['regular'] };
const LAYER4 = { [FIXTURE_JOBS[0][1]]: { work_location: '東京都練馬区', salary_period: 'month', salary_min_jpy: 300000, remote: 'hybrid', required_experience_years: 3, engagement: 'in_house' } };
const PLACES = { [FIXTURE_JOBS[0][1]]: { prefectures: ['東京都'] } };
const TAGS = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', null] };
const full = skip ? null : await makeFixtureDb(join(tmp.dir, 'full'), { jobs: JOBS, fields: FIELDS, layer4: LAYER4, places: PLACES, companyTags: TAGS, withIndex: true });
if (!skip) { const rw = new DatabaseSync(full.path); writeAliases(rw); rw.close(); } // the main file has the other names of its companies, as an operator makes them (build-aliases.mjs) before the serving file
let n = 0;
const slimFile = async (options = {}) => {
  const out = join(tmp.dir, `slim-${n++}`, 'serving.sqlite');
  await buildServing({ source: full.path, out, log: () => {}, ...options });
  return out;
};
const slim = skip ? null : await slimFile();
const opened = [];
after(() => { for (const s of opened) s.close(); });
const open = async (db, settings = {}, deps = {}) => {
  const logs = [];
  const service = await openService({ db, http: 0, ...settings }, { embedder: full.embedder, log: (m) => logs.push(m), ...deps });
  opened.push(service);
  return Object.assign(service, { logs });
};
// The main file has no flags (flags.mjs) and the serving file has: where the two are compared, the serving file is opened without them. The flags have their own tests.
const NO_FLAGS = { tuning: { flags: false, validThrough: false, closedText: false } }; // what only a serving file has (the flags of the postings, the days of their pages, the notices in their texts) is switched off, so that the two files are compared on what both have
const run = async (service, tool, args) => { const r = await service.tools[tool].handler(args); return { error: r.isError === true, body: r.content[0].text }; };
const json = async (service, tool, args) => { const r = await run(service, tool, args); assert.equal(r.error, false, r.body); return JSON.parse(r.body); };

t('a serving file starts: no jobs_fts is needed when the search index fits, and the server says what the file is', async () => {
  const service = await open(slim);
  assert.equal(service.search.mode, 'index');
  const log = service.logs.join('\n');
  assert.match(log, /search index: using it \(29 postings, built /);
  assert.match(log, /serving file: only the postings served by default \(29 of 33\); 3 restricted and 2 part-time-only postings are not in it \(1 is both\); built \d{4}-\d{2}-\d{2}.* from fixture\.sqlite/);
  assert.doesNotMatch(log, /search index: not used/);
  assert.match(log, /employment types: from job_fields; 0 postings in this file offer nothing but part-time work \(2 were left out when it was made\)/, 'not the zero of the file');
  assert.match(log, /extracted fields: this file was made before the column monthly_overtime_hours existed, so average_overtime_hours is left out of the results\. Make the serving file again with: node mcp\/build-serving\.mjs/, 'a file made before the average overtime was kept says how to have it');
  assert.deepEqual([service.stats.jobs, service.stats.companies], [29, 6], 'six companies have postings (one of them is in no registry)');
  assert.equal((await json(service, 'search_jobs', { query: '経理' })).results.length > 0, true);
});

t('a file with no trigram index cannot do without the search index: it is refused at start with a message that says what to do, when the index is off, missing or does not fit', async () => {
  await assert.rejects(open(slim, { searchIndex: 'off' }), (e) => e instanceof StartupError && /--search-index off.*jobs_fts/.test(e.message) && /serving file/.test(e.message));
  // no index at all
  const noIndex = join(tmp.dir, 'no-index.sqlite');
  copyFileSync(slim, noIndex);
  const rw = new DatabaseSync(noIndex);
  rw.exec('DROP TABLE jobs_fold_fts; DROP TABLE jobs_fold_meta');
  rw.close();
  await assert.rejects(open(noIndex), (e) => e instanceof StartupError && /no table jobs_fts/.test(e.message) && /search index is not usable \(the file has none\)/.test(e.message) && /build-serving\.mjs/.test(e.message));
  // an index that no longer fits the postings
  const stale = join(tmp.dir, 'stale.sqlite');
  copyFileSync(slim, stale);
  const rw2 = new DatabaseSync(stale);
  rw2.exec("DELETE FROM jobs WHERE rowid = 3");
  rw2.close();
  await assert.rejects(open(stale), (e) => e instanceof StartupError && /search index is not usable \(the postings changed since it was built: 29 postings then, 28 now\)/.test(e.message));
  // a main file without the trigram index is refused as well, with the old message
  const bare = join(tmp.dir, 'bare.sqlite');
  copyFileSync(full.path, bare);
  const rw3 = new DatabaseSync(bare);
  rw3.exec('DROP TABLE jobs_fts; DROP TABLE jobs_fold_fts; DROP TABLE jobs_fold_meta');
  rw3.close();
  await assert.rejects(open(bare), (e) => e instanceof StartupError && /has no table jobs_fts \(the loader of the main database makes it together with jobs\)/.test(e.message) && !/serving file/.test(e.message), 'the old message, which sends the operator to build-db.mjs and not to the serving file');
});

t('a main file still needs nothing new: with its trigram index it starts as before, with or without the search index', async () => {
  const withIndex = await open(full.path);
  assert.equal(withIndex.search.mode, 'index');
  assert.doesNotMatch(withIndex.logs.join('\n'), /serving file/);
  const off = await open(full.path, { searchIndex: 'off' });
  assert.equal(off.search.mode, 'legacy');
  assert.match(off.logs.join('\n'), /employment types: from job_fields; 2 postings offer nothing but part-time work, and search_jobs and match_resume leave them out/);
});

t('a search index that goes while the server runs leaves keyword search as a tool error the model can read (no other path exists), the other tools answer, and the search is back when the index is', async () => {
  const path = join(tmp.dir, 'running.sqlite');
  copyFileSync(slim, path);
  const service = await open(path, {}, { tuning: { recheckMs: 0 } });
  assert.equal((await json(service, 'search_jobs', { query: '経理' })).results.length > 0, true);
  const rw = new DatabaseSync(path);
  const was = rw.prepare("SELECT value FROM jobs_fold_meta WHERE key = 'built_at'").get().value;
  rw.exec("UPDATE jobs_fold_meta SET value = '99' WHERE key = 'format'; UPDATE jobs_fold_meta SET value = '2000-01-01T00:00:00.000Z' WHERE key = 'built_at'");
  const gone = await run(service, 'search_jobs', { query: '経理' });
  assert.equal(gone.error, true);
  assert.match(gone.body, /^Keyword search is not available on this server right now/);
  assert.match(gone.body, /Tell the operator/);
  assert.doesNotMatch(gone.body, /failed to answer|SQLITE|no such table|jobs_fts/);
  assert.equal(service.search.mode, 'unavailable');
  assert.match(service.logs.join('\n'), /search index: not used any more \(it was made by another version of build-index\.mjs: format 99.*\); this file has no other way to search, so search_jobs and filter_jobs with a query are unavailable until it is replaced/);
  assert.doesNotMatch(service.logs.join('\n'), /unexpected error/);
  const withQuery = await run(service, 'filter_jobs', { query: '経理' });
  assert.equal(withQuery.error, true);
  assert.match(withQuery.body, /^Keyword search is not available/);
  assert.equal((await json(service, 'filter_jobs', {})).total, 29, 'a count by conditions needs no index');
  assert.equal((await json(service, 'get_job', { id: jobId(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1]) })).title, FIXTURE_JOBS[0][3]);
  assert.equal((await json(service, 'match_resume', { resume: '経理の経験' })).results.length > 0, true);
  rw.exec(`UPDATE jobs_fold_meta SET value = '3' WHERE key = 'format'; UPDATE jobs_fold_meta SET value = '${was}' WHERE key = 'built_at'`);
  rw.close();
  assert.equal((await json(service, 'search_jobs', { query: '経理' })).results.length > 0, true);
  assert.equal(service.search.mode, 'index');
});

t('the descriptions and the counts of the tools are those of the main file, byte for byte, in the default settings of the HTTP mode', async () => {
  const a = await open(full.path), b = await open(slim, {}, NO_FLAGS);
  assert.deepEqual(Object.keys(b.tools), Object.keys(a.tools));
  for (const name of Object.keys(a.tools)) {
    assert.equal(b.tools[name].description, a.tools[name].description, `${name}: description`);
    assert.deepEqual(Object.keys(b.tools[name].inputSchema.shape), Object.keys(a.tools[name].inputSchema.shape), `${name}: arguments`);
    for (const argument of Object.keys(a.tools[name].inputSchema.shape)) assert.equal(b.tools[name].inputSchema.shape[argument].description, a.tools[name].inputSchema.shape[argument].description, `${name}.${argument}: description of the argument`);
  }
  assert.deepEqual(b.stats, a.stats, 'postings, companies and sources');
  assert.deepEqual([b.config.aiRestricted, b.config.partTimeOnly], ['exclude', 'hide']);
  const text = (service) => service.tools.search_jobs.description;
  assert.match(text(b), /\(29 postings from 6 companies\)/);
});

t('a serving file holds what the default settings serve: asked for more, the server says so once, and serves what the file has', async () => {
  const more = await open(slim, { aiRestricted: 'serve', partTimeOnly: 'show' });
  const log = more.logs.join('\n');
  assert.match(log, /note: this serving file holds only the postings served by default, so --ai-restricted serve and --part-time-only show add nothing to it \(make it with --keep-hidden for that\)/);
  const one = await open(slim, { aiRestricted: 'exclude', partTimeOnly: 'show' });
  assert.match(one.logs.join('\n'), /so --part-time-only show adds nothing to it/);
  const restricted = await open(slim, { aiRestricted: 'serve', partTimeOnly: 'hide' });
  assert.match(restricted.logs.join('\n'), /so --ai-restricted serve adds nothing to it \(make it with --keep-restricted for that\)/, 'a restricted posting alone is what --keep-restricted is for');
  assert.deepEqual([more.stats.jobs], [29]);
  const everything = await slimFile({ keepHidden: true });
  const all = await open(everything, { aiRestricted: 'serve', partTimeOnly: 'show' });
  assert.doesNotMatch(all.logs.join('\n'), /note: this serving file holds only/);
  assert.equal(all.stats.jobs, 33);
  assert.match(all.logs.join('\n'), /serving file: every posting of the main file \(33\)/);
  const hidden = await open(everything, { aiRestricted: 'exclude', partTimeOnly: 'hide' });
  assert.equal(hidden.stats.jobs, 29, 'the settings decide what is served from a file that has more');
});

t('get_job on a serving file: every posting that is in it opens as in the main file; the ones left out are not in it (the main file would open a part-time-only posting, and this one cannot)', async () => {
  const a = await open(full.path), b = await open(slim, {}, NO_FLAGS);
  for (const job of JOBS) {
    const id = jobId(job[0], job[1]);
    const left = await run(a, 'get_job', { id }), right = await run(b, 'get_job', { id });
    const restricted = job[8]?.ai_restricted !== undefined && job[8].ai_restricted !== 0; // 1, or no verdict at all (null)
    const partTimeOnly = job[1].startsWith('https://pt.example/');
    if (restricted) { assert.equal(left.error, true, job[1]); assert.equal(right.error, true, job[1]); assert.equal(right.body, left.body, 'the same refusal'); } else if (partTimeOnly) {
      assert.equal(left.error, false, 'the main file opens a part-time-only posting');
      assert.equal(right.error, true, 'the serving file has not got it');
      assert.match(right.body, /^No posting has the id /);
    } else { assert.equal(right.error, false, job[1]); assert.equal(right.body, left.body, `${job[1]}: the same answer`); }
  }
});

t('the company filter on a serving file whose companies are trimmed answers as the main file does: a name that belongs to a company without a posting in the file still resolves (to no postings), and a name that belongs to no company is refused in the same words', async () => {
  const hidden = ['9999999999991', '隠れ株式会社', 5000, 'https://hidden.example/', 'https://hidden.example/shokuba', 'https://hidden.example/careers', 'https://hidden.example/careers/final']; // its only posting offers part-time work only
  const empty = ['9999999999992', '求人なし株式会社', 777, 'https://nojobs.example/', 'https://nojobs.example/shokuba', 'https://nojobs.example/c', null]; // no posting at all
  const jobs = [...JOBS, [hidden[0], 'https://hidden.example/pt', 'html', 'パート 隠れ', '東京都', 'アルバイト', null, 'HIDDENWORD パートの仕事です。\n']];
  const source = await makeFixtureDb(join(tmp.dir, 'trimmed'), { companies: [...COMPANIES, hidden, empty], jobs, fields: { ...FIELDS, 'https://hidden.example/pt': ['part_time'] }, layer4: LAYER4, places: PLACES, companyTags: TAGS, gbiz: { [hidden[0]]: { kana: 'カクレ' }, [empty[0]]: { kana: 'キュウジンナシ' } }, withIndex: true });
  // the main file has the other names of its companies, as an operator makes them (build-aliases.mjs) before the serving file: both files then answer alike
  const rw = new DatabaseSync(source.path);
  writeAliases(rw);
  rw.close();
  const out = join(tmp.dir, 'trimmed-out', 'serving.sqlite');
  await buildServing({ source: source.path, out, log: () => {} });
  const a = await open(source.path), b = await open(out, {}, NO_FLAGS);
  // ... also by the reading and by the name of the website, which a company without a posting in the file keeps, though its URL is left out of the file
  const companies = ['隠れ', '求人なし', '9999999999991', '9999999999992', '架空', 'ありえない社名', '9999999999993', '株式会社', '隠れ,求人なし', 'カクレ', 'キュウジンナシ', 'nojobs', 'hidden', 'pevlo-kensetsu', 'nojob'];
  for (const company of companies) {
    for (const [tool, args] of [['search_jobs', { query: '経理', company }], ['search_jobs', { query: 'HIDDENWORD', company }], ['filter_jobs', { company }], ['filter_jobs', { company, query: '経理' }]]) {
      const left = await run(a, tool, args), right = await run(b, tool, args);
      assert.deepEqual(right, left, `${tool} ${JSON.stringify(args)}`);
    }
  }
  const unknown = await run(b, 'search_jobs', { query: '経理', company: 'ありえない社名' });
  assert.equal(unknown.error, true);
  assert.match(unknown.body, /^No company in jobContext is called "ありえない社名"/);
  const nothing = await run(b, 'filter_jobs', { company: '求人なし' });
  assert.equal(nothing.error, false, nothing.body);
  assert.equal(JSON.parse(nothing.body).total, 0);
  for (const company of ['キュウジンナシ', 'nojobs']) {
    const byOtherName = await run(b, 'filter_jobs', { company });
    assert.equal(byOtherName.error, false, `${company}: ${byOtherName.body}`);
    assert.equal(JSON.parse(byOtherName.body).total, 0, `${company}: found, with no postings in the file`);
  }
  const near = await run(b, 'filter_jobs', { company: 'nojob' });
  assert.equal(near.error, true, 'a part of the name of a website is not the name');
  assert.match(near.body, /no registered name, reading, English name or website name is the same as it or has it as a part/);
  assert.match(near.body, /求人なし株式会社 \(website name "nojobs"; 法人番号 9999999999992\)/, 'and the company whose website name it is the start of is offered, to ask the user about');
  assert.deepEqual(unknown, await run(a, 'search_jobs', { query: '経理', company: 'ありえない社名' }), 'the same refusal as the main file gives');
});

t('the flags written by the builder are used by the server: the new_grad switch and the facts in the results (a posting that asks for experience without stating years is flagged and never left out), on a serving file made from postings whose titles and texts decide them', async () => {
  const PEVLO = '0999000002001';
  const posting = (name, title, text) => [PEVLO, `https://flags-e2e.example/${name}`, 'hrmos', title, '東京都', null, null, text];
  const jobs = [
    posting('grad', '【27卒】総合職 E2EWORD', '新卒の募集です。\n'),
    posting('asks', '経理スタッフ E2EWORD', '【応募資格】\n実務経験3年以上の方\n'),
    posting('welcome', '営業スタッフ E2EWORD', '未経験歓迎！\n'),
    posting('senior', '開発リーダー E2EWORD', '開発の現場に五年より長くいた人に任せたい席です。\n'), // states 5 years: the column of years is in the file
  ];
  const source = await makeFixtureDb(join(tmp.dir, 'flags-e2e-source'), { jobs, fields: Object.fromEntries(jobs.map((j) => [j[1], ['regular']])), layer4: Object.fromEntries(jobs.map((j) => [j[1], j[1].endsWith('/senior') ? { required_experience_years: 5 } : {}])), withVectors: false });
  const out = join(tmp.dir, 'flags-e2e-out', 'serving.sqlite');
  await buildServing({ source: source.path, out, log: () => {} });
  const service = await open(out);
  assert.match(service.logs.join('\n'), /flags: from job_flags; 1 of the 4 postings served are aimed at new graduates \(the new_grad switch\), 1 that state no years ask for experience/);
  const names = (found) => found.results.map((r) => r.url.replace('https://flags-e2e.example/', '')).sort();
  const grads = await json(service, 'filter_jobs', { new_grad: true });
  assert.deepEqual([grads.total, names(grads), grads.results[0].new_grad_kind], [1, ['grad'], 'new_grad']);
  const zero = await json(service, 'filter_jobs', { experience: { max_years: 0 } });
  assert.deepEqual(names(zero), ['asks', 'grad', 'welcome'], 'only the one that states 5 years is left out: the posting that states no years and asks for experience stays');
  assert.deepEqual(names(await json(service, 'filter_jobs', { experience: { max_years: 1 } })), ['asks', 'grad', 'welcome'], 'and for 1 year as for 0');
  const all = await json(service, 'filter_jobs', {});
  assert.equal(all.results.find((r) => r.url.endsWith('/asks')).asks_experience, true);
  // the same file without the flags: the same postings pass (the flags change no condition, they are facts of the results)
  const plain = await open(out, {}, NO_FLAGS);
  assert.deepEqual(names(await json(plain, 'filter_jobs', { experience: { max_years: 0 } })), ['asks', 'grad', 'welcome']);
});
