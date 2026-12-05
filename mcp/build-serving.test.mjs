// Run: node --test mcp/build-serving.test.mjs
// The serving file (build-serving.mjs): the copy of the database that a server needs and nothing else, for the postings it serves by default. It is tested on the made-up
// database of testdb.mjs with every part in it (fields, extracted fields, prefectures, company types, vectors, the search index), at the places an operator sees: the file that
// comes out, what is left of the main file (nothing changed), and the table of sizes it prints.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, closeSync, copyFileSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { buildServing, main, verifyServing } = await import('./build-serving.mjs');
const { BuildStopped } = await import('./build-index.mjs');
const { checkIndex } = await import('./search-index.mjs');
const { SERVING_TABLE, readServingMeta } = await import('./serving.mjs');
const { COLUMNS } = await import('./store.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const ACME = '0999000002005', PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004';
const pt = (n, extra) => [ACME, `https://pt.example/${n}`, 'html', `パート求人 PTWORD${n}`, '東京都', 'アルバイト', null, `PTWORD${n} 販売のパートです。\n`, extra];
const JOBS = [...FIXTURE_JOBS, pt(1), pt(2, { ai_restricted: 1 })]; // pt 1: part-time only; pt 2: part-time only and restricted
const FIRST = FIXTURE_JOBS[0][1], SECOND = FIXTURE_JOBS[1][1];
const FIELDS = { 'https://pt.example/1': ['part_time'], 'https://pt.example/2': ['part_time'], [FIRST]: ['regular'], [SECOND]: ['regular', 'part_time'] }; // SECOND offers both: it is served
const LAYER4 = { [FIRST]: { work_location: '東京都練馬区', salary_period: 'month', salary_min_jpy: 300000, remote: 'hybrid', required_experience_years: 3, engagement: 'in_house', monthly_overtime_hours: 20 }, 'https://pt.example/1': { work_location: '東京都' } };
const PLACES = { [FIRST]: { prefectures: ['東京都'] }, 'https://pt.example/1': { prefectures: ['東京都'] }, 'https://pt.example/2': { prefectures: ['東京都'] } };
const TAGS = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', 'si_contract'], [SELMINA]: ['staffing', null] };
// what the server does not serve by default, written out: the restricted postings of the fixture (one has no verdict at all), and the two that offer part-time work only
const RESTRICTED = ['https://en-gage.example/selmina/10', 'https://careers.kvxsys.example/jobs/11', 'https://pt.example/2'];
const PART_TIME_ONLY = ['https://pt.example/1', 'https://pt.example/2'];
const HIDDEN = new Set([...RESTRICTED, ...PART_TIME_ONLY]);
const SERVED = JOBS.map((job) => job[1]).filter((url) => !HIDDEN.has(url)).sort();

const full = skip ? null : await makeFixtureDb(join(tmp.dir, 'full'), { jobs: JOBS, fields: FIELDS, layer4: LAYER4, places: PLACES, companyTags: TAGS, withIndex: true });
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const open = (path) => new DatabaseSync(path, { readOnly: true });
const names = (db, type = 'table') => db.prepare('SELECT name FROM sqlite_master WHERE type = ? ORDER BY name').all(type).map((r) => r.name);
const urls = (db) => db.prepare('SELECT final_url AS u FROM jobs ORDER BY rowid').all().map((r) => r.u);
const count = (db, sql) => db.prepare(sql).get().n;
let n = 0;
const slim = async (options = {}) => {
  const out = join(tmp.dir, `slim-${n++}`, 'serving.sqlite');
  const result = await buildServing({ source: full.path, out, log: () => {}, ...options });
  return { out, result };
};

t('the serving file holds the postings served by default, in the order of the main file, with the tables the server reads and none of the others', async () => {
  assert.equal(SERVED.length, 29, 'the fixture: 33 postings, three restricted (one with no verdict), two that offer part-time work only');
  const { out, result } = await slim();
  const db = open(out);
  try {
    assert.deepEqual(urls(db).sort(), SERVED);
    const main = open(full.path);
    try {
      const kept = new Set(SERVED);
      assert.deepEqual(urls(db), main.prepare('SELECT final_url AS u FROM jobs ORDER BY rowid').all().map((r) => r.u).filter((u) => kept.has(u)), 'the order of the rowids of the main file');
    } finally { main.close(); }
    const tables = names(db);
    for (const wanted of ['jobs', 'job_fields', 'job_prefectures', 'companies', 'careers', 'company_tags', 'chunk_vectors', 'job_chunks', 'vector_sets', 'jobs_fold_fts', 'jobs_fold_meta', 'job_flags', 'job_flags_meta', SERVING_TABLE]) assert.ok(tables.includes(wanted), `${wanted} is there`);
    assert.deepEqual(tables.filter((name) => /^jobs_fts/.test(name)), [], 'no trigram index');
    assert.deepEqual(names(db, 'trigger'), [], 'and nothing that keeps one up to date');
    for (const dropped of ['careers_ats', 'careers_entries', 'gbiz_raw', 'shokuba_raw', 'job_llm_raw', 'job_llm_batches', 'job_llm_batch_items', 'job_site_owner', 'site_search', 'company_tag_batches']) assert.ok(!tables.includes(dropped), `${dropped} is not`);
    const columns = (table) => db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name);
    assert.deepEqual(columns('jobs'), COLUMNS.jobs, 'only the columns of jobs that the server reads');
    assert.deepEqual(columns('companies'), COLUMNS.companies);
    assert.deepEqual(columns('careers'), COLUMNS.careers);
    assert.deepEqual(columns('company_tags'), ['hojin_bango', 'tag', 'secondary', 'evidence', 'model', 'tagged_at'], 'with the quote, the model and the day, which get_company shows');
    for (const read of ['employment_types', 'part_time_only', 'work_location', 'salary_period', 'remote', 'llm_at', 'prefectures', 'location_scope', 'location_source', 'estimated_prefecture', 'required_experience_years', 'engagement', 'monthly_overtime_hours']) assert.ok(columns('job_fields').includes(read), `job_fields.${read}`);
    for (const notRead of ['employment_evidence', 'employment_source', 'llm_model', 'llm_prompt_version']) assert.ok(!columns('job_fields').includes(notRead), `job_fields.${notRead} is not read by the server`);
    assert.equal(count(db, 'SELECT count(*) AS n FROM companies'), 5, 'every company, with or without postings: the company filter resolves names against all of them');
    assert.equal(count(db, 'SELECT count(*) AS n FROM company_tags'), 3);
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_fields'), SERVED.length, 'the fields of the postings that are in it');
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_prefectures'), 1, 'the prefectures of the postings that are in it');
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_fields WHERE part_time_only = 1'), 0);
    assert.equal(count(db, 'SELECT count(*) AS n FROM jobs WHERE ai_restricted IS NOT 0'), 0);
    assert.equal(count(db, "SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name IN ('jobs_source', 'jobs_ai_restricted', 'company_tags_tag', 'job_prefectures_prefecture', 'job_chunks_recipe_hash')"), 5, 'the indexes the plans were made for');
    assert.deepEqual([result.kept, result.total, result.leftOut], [SERVED.length, 33, { restricted: 3, partTimeOnly: 2, both: 1, excluded: 0, notAPosting: 0, total: 4 }]);
  } finally { db.close(); }
});

t('the serving file has the flags of the postings it holds, worked out by the rules: a hidden posting is flagged only in a file that keeps it, and a file whose flags are not what the rules say is refused', async () => {
  const { checkFlags, putFlags } = await import('./flags.mjs');
  const url = (name) => `https://flags-build.example/${name}`;
  const jobs = [
    [PEVLO, url('grad'), 'hrmos', '【27卒】総合職', '東京都', null, null, '【応募資格】\n実務経験3年以上の方\n'],
    [PEVLO, url('plain'), 'hrmos', '経理スタッフ', '東京都', null, null, '未経験歓迎！\n'],
    [SELMINA, url('asks'), 'hrmos', '経理スタッフ', '東京都', null, null, '【応募資格】\n実務経験3年以上の方\n'],
    [SELMINA, url('hidden'), 'hrmos', 'インターンシップ', '東京都', null, null, '未経験歓迎！\n', { ai_restricted: 1 }],
  ];
  const source = await makeFixtureDb(join(tmp.dir, 'flags-source'), { jobs, fields: Object.fromEntries(jobs.map((j) => [j[1], ['regular']])), layer4: Object.fromEntries(jobs.map((j) => [j[1], {}])), withVectors: false });
  const flagsOf = (db) => Object.fromEntries(db.prepare('SELECT final_url, new_grad, asks_experience FROM job_flags ORDER BY final_url').all().map((r) => [r.final_url.replace('https://flags-build.example/', ''), { new_grad: r.new_grad, asks_experience: r.asks_experience }]));
  const lines = [];
  const out = join(tmp.dir, 'flags-out', 'serving.sqlite');
  await buildServing({ source: source.path, out, log: () => {}, progress: (line) => lines.push(line) });
  assert.ok(lines.some((line) => /^flags: 2 postings flagged, 1 aimed at new graduates and 1 that state no years ask for experience, in [\d.]+ s$/.test(line)), lines.join('\n'));
  const db = open(out);
  try {
    assert.deepEqual(flagsOf(db), { asks: { new_grad: null, asks_experience: 1 }, grad: { new_grad: 'new_grad', asks_experience: null } }, 'the hidden internship is not in the file, so it has no flag; the text of the one aimed at students asks, and nothing asks of a person with no experience there');
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_flags_meta WHERE key = \'version\''), 1);
    assert.equal(checkFlags(db).count, 0);
  } finally { db.close(); }
  const all = join(tmp.dir, 'flags-all', 'serving.sqlite');
  await buildServing({ source: source.path, out: all, keepHidden: true, log: () => {} });
  const everything = open(all);
  try {
    assert.deepEqual(Object.keys(flagsOf(everything)).sort(), ['asks', 'grad', 'hidden'], 'a file that keeps the hidden postings flags them');
    assert.equal(flagsOf(everything).hidden.new_grad, 'internship');
  } finally { everything.close(); }
  // the check the builder runs before the file takes its name: the table must be there and say what the rules say
  const rw = new DatabaseSync(out);
  rw.exec("UPDATE job_flags SET new_grad = 'internship' WHERE final_url LIKE '%/grad'");
  rw.close();
  const wrong = open(out);
  try {
    assert.throws(() => verifyServing(wrong, 3), /the flags of the serving file are not what the rules say of its postings \(1 differ, for example \{"key":"0999000002001 https:\/\/flags-build\.example\/grad"/);
  } finally { wrong.close(); }
  const bare = new DatabaseSync(out);
  bare.exec('DROP TABLE job_flags');
  bare.close();
  const none = open(out);
  try {
    assert.throws(() => verifyServing(none, 3), /the serving file has no usable flags \(the file has no table job_flags\)/);
  } finally { none.close(); }
  // putFlags is what the builder and the tests use to write a table by hand
  assert.equal(typeof putFlags, 'function');
});

t('rowids are 1 to N in the order of the main file, and the search index of the serving file fits it after the final VACUUM', async () => {
  const { out } = await slim();
  const db = open(out);
  try {
    assert.deepEqual({ ...db.prepare('SELECT min(rowid) AS lo, max(rowid) AS hi, count(*) AS n FROM jobs').get() }, { lo: 1, hi: SERVED.length, n: SERVED.length });
    const check = checkIndex(db);
    assert.equal(check.usable, true, check.reason);
    assert.equal(check.meta.jobs, String(SERVED.length));
    assert.equal(check.meta.texts, 'none', 'there is no trigram index to take the fingerprint of the texts from');
    assert.equal(db.prepare('PRAGMA freelist_count').get().freelist_count, 0, 'vacuumed');
    assert.equal(db.prepare('SELECT rowid AS rid FROM jobs_fold_fts WHERE jobs_fold_fts MATCH \'"mv"\'').all().length, SERVED.length, 'every posting of the file is in the index, under the rowid it has in jobs');
  } finally { db.close(); }
});

t('a main file whose rowids have gaps (rows deleted, as after a reload) gives a serving file with none, and an index that fits', async () => {
  const gapped = await makeFixtureDb(join(tmp.dir, 'gapped'), { jobs: JOBS, fields: FIELDS, withIndex: false, withVectors: false });
  const rw = new DatabaseSync(gapped.path);
  rw.exec("DELETE FROM jobs WHERE final_url LIKE 'https://careers.selmina.example/%'");
  rw.exec('DELETE FROM jobs WHERE rowid % 5 = 0');
  const remaining = rw.prepare('SELECT rowid AS rid FROM jobs ORDER BY rowid').all().map((r) => r.rid);
  assert.ok(remaining.at(-1) > remaining.length, 'the rowids have gaps');
  rw.close();
  const out = join(tmp.dir, 'gapped-out', 'serving.sqlite');
  await buildServing({ source: gapped.path, out, log: () => {} });
  const db = open(out);
  try {
    const rows = db.prepare('SELECT count(*) AS n, max(rowid) AS hi FROM jobs').get();
    assert.equal(rows.n, rows.hi, 'dense');
    assert.equal(checkIndex(db).usable, true);
  } finally { db.close(); }
});

t('the main file is not written: not a byte, not a new file beside it, and a read-only file is enough', async () => {
  const dir = join(tmp.dir, 'readonly');
  const copy = await makeFixtureDb(dir, { jobs: JOBS, fields: FIELDS, layer4: LAYER4, places: PLACES, companyTags: TAGS, withIndex: true });
  const before = { hash: sha(copy.path), listing: readdirSync(dir).sort(), mtime: statSync(copy.path).mtimeMs, size: statSync(copy.path).size };
  chmodSync(copy.path, 0o444);
  try {
    await buildServing({ source: copy.path, out: join(tmp.dir, 'readonly-out', 'serving.sqlite'), log: () => {} });
  } finally { chmodSync(copy.path, 0o644); }
  assert.deepEqual({ hash: sha(copy.path), listing: readdirSync(dir).sort(), mtime: statSync(copy.path).mtimeMs, size: statSync(copy.path).size }, before);
});

t('it will not write over the main file, however it is named, nor over another file unless it is told to; and it leaves nothing behind when it fails', async () => {
  const dir = join(tmp.dir, 'refuse');
  const copy = await makeFixtureDb(dir, { jobs: JOBS, fields: FIELDS, withIndex: false, withVectors: false });
  const hash = sha(copy.path);
  const link = join(dir, 'link.sqlite'), hard = join(dir, 'hard.sqlite');
  symlinkSync(copy.path, link);
  linkSync(copy.path, hard);
  for (const out of [copy.path, link, hard, join(dir, '.', 'fixture.sqlite')]) {
    await assert.rejects(buildServing({ source: copy.path, out, force: true, log: () => {} }), /is the main file/, out);
  }
  assert.equal(sha(copy.path), hash);
  const other = join(dir, 'other.sqlite');
  await buildServing({ source: copy.path, out: other, log: () => {} }); // a serving file that is there already
  await assert.rejects(buildServing({ source: copy.path, out: other, log: () => {} }), /already exists.*--force/);
  const earlier = sha(other);
  await buildServing({ source: copy.path, out: other, force: true, log: () => {} });
  assert.notEqual(sha(other), earlier, '--force replaces a serving file');
  const db = open(other);
  try { assert.equal(count(db, 'SELECT count(*) AS n FROM jobs'), SERVED.length); } finally { db.close(); }
  // a source that is no database of ours: no output, no half-made file
  const bad = join(dir, 'bad.sqlite');
  const rw = new DatabaseSync(bad);
  rw.exec('CREATE TABLE t (x)');
  rw.close();
  const out = join(dir, 'bad-out', 'serving.sqlite');
  await assert.rejects(buildServing({ source: bad, out, log: () => {} }), /no table jobs/);
  assert.equal(existsSync(out), false);
  assert.deepEqual(existsSync(join(dir, 'bad-out')) ? readdirSync(join(dir, 'bad-out')) : [], [], 'no temporary file either');
  await assert.rejects(buildServing({ source: join(dir, 'missing.sqlite'), out: join(dir, 'missing-out.sqlite'), log: () => {} }), /does not exist/);
  assert.equal(existsSync(join(dir, 'missing-out.sqlite')), false);
});

t('a target that is refused is refused by what it is, before the lock of its name is asked for: with that lock held by a live process the message is still about the target, and the lock is left alone', async () => {
  const { acquireLock } = await import('../vectors/lock.mjs');
  const dir = join(tmp.dir, 'refuse-first');
  const main1 = await makeFixtureDb(join(dir, 'data'), { jobs: JOBS, fields: FIELDS, withIndex: true });
  const slimPath = join(dir, 'out', 'serving.sqlite');
  assert.equal(await main(['--db', main1.path, '--out', slimPath, '--quiet'], { log: () => {}, err: () => {} }), 0);
  const lockPath = `${main1.path}.lock`;
  const release = acquireLock(lockPath); // as a build that is running on the main file would hold it
  try {
    const lines = [];
    assert.equal(await main(['--db', slimPath, '--out', main1.path, '--force', '--quiet'], { log: () => {}, err: (line) => lines.push(line) }), 2);
    assert.match(lines.join('\n'), /exists and is not a serving file/);
    assert.doesNotMatch(lines.join('\n'), /another build/, 'not the lock');
    assert.equal(existsSync(lockPath), true, 'the lock of the build that holds it is still there');
  } finally { release(); }
  assert.equal(existsSync(lockPath), false);
});

t('--force replaces a serving file and nothing else: an --out that is not one (the main file when --db and --out are swapped, a copy of it, a file that is no database, a directory, a database with an empty serving_meta) is refused and left as it was', async () => {
  const dir = join(tmp.dir, 'swap');
  const main1 = await makeFixtureDb(join(dir, 'data'), { jobs: JOBS, fields: FIELDS, withIndex: true }); // stands for the operator's main database
  const slimPath = join(dir, 'out', 'serving.sqlite');
  const quiet = { log: () => {}, err: () => {} };
  assert.equal(await main(['--db', main1.path, '--out', slimPath, '--quiet'], quiet), 0);
  const before = { main: sha(main1.path), slim: sha(slimPath), data: readdirSync(join(dir, 'data')).sort(), out: readdirSync(join(dir, 'out')).sort() };
  // the command of the operator's deployment notes with --db and --out the wrong way round, and --force
  const lines = [];
  assert.equal(await main(['--db', slimPath, '--out', main1.path, '--force', '--quiet'], { log: () => {}, err: (line) => lines.push(line) }), 2);
  assert.match(lines.join('\n'), /fixture\.sqlite exists and is not a serving file \(it has no serving_meta\); it is not replaced, even with --force/);
  assert.equal(sha(main1.path), before.main, 'the main file is as it was');
  assert.deepEqual(readdirSync(join(dir, 'data')).sort(), before.data, 'nothing was made beside it: no lock file, no half-built file');
  assert.equal(sha(slimPath), before.slim, 'the serving file is as it was');
  await assert.rejects(buildServing({ source: slimPath, out: main1.path, force: true, log: () => {} }), /is not a serving file/);
  assert.equal(sha(main1.path), before.main);
  // the same for a copy of the main file under another name, a file that is no database, a directory and an empty serving_meta
  const copy = join(dir, 'data', 'copy.sqlite');
  copyFileSync(main1.path, copy);
  const junk = join(dir, 'data', 'junk.sqlite');
  writeFileSync(junk, 'not a database');
  const folder = join(dir, 'data', 'folder');
  mkdirSync(folder);
  writeFileSync(join(folder, 'kept.txt'), 'kept');
  const hollow = join(dir, 'data', 'hollow.sqlite');
  copyFileSync(slimPath, hollow);
  const rw = new DatabaseSync(hollow);
  rw.exec(`DELETE FROM ${SERVING_TABLE}`);
  rw.close();
  const hashes = Object.fromEntries([copy, junk, hollow].map((file) => [file, sha(file)]));
  for (const out of [copy, junk, folder, hollow]) {
    await assert.rejects(buildServing({ source: main1.path, out, force: true, log: () => {} }), /exists and is not a serving file/, out);
    assert.equal(await main(['--db', main1.path, '--out', out, '--force', '--quiet'], quiet), 2, out);
  }
  for (const [file, hash] of Object.entries(hashes)) assert.equal(sha(file), hash, `${file} is as it was`);
  assert.deepEqual(readdirSync(folder), ['kept.txt']);
  assert.equal(sha(main1.path), before.main);
  assert.deepEqual(readdirSync(join(dir, 'data')).sort(), [...before.data, 'copy.sqlite', 'folder', 'hollow.sqlite', 'junk.sqlite'].sort(), 'and nothing was made beside any of them');
  // a serving file, with --force, is replaced
  assert.equal(await main(['--db', main1.path, '--out', slimPath, '--force', '--quiet'], quiet), 0);
  assert.deepEqual(readdirSync(join(dir, 'out')).sort(), before.out);
});

t('every company is whole in the file, one that has no posting in it too (get_company answers for all of them, and a notice of a removal gives the official link of a company whose postings are all out): its name, its employee count, its URLs and its careers row (before a change of the builder they were kept only for a company with a posting)', async () => {
  const hidden = ['9999999999991', '隠れ株式会社', 5000, 'https://hidden.example/', 'https://hidden.example/shokuba', 'https://hidden.example/careers', 'https://hidden.example/careers/final']; // its only posting offers part-time work only
  const empty = ['9999999999992', '求人なし株式会社', 83, 'https://nojobs.example/', 'https://nojobs.example/shokuba', 'https://nojobs.example/c', null]; // no posting at all
  const jobs = [...JOBS, [hidden[0], 'https://hidden.example/pt', 'html', 'パート 隠れ', '東京都', 'アルバイト', null, 'HIDDENWORD パートの仕事です。\n']];
  const source = await makeFixtureDb(join(tmp.dir, 'companies'), { companies: [...COMPANIES, hidden, empty], jobs, fields: { ...FIELDS, 'https://hidden.example/pt': ['part_time'] }, withIndex: true });
  for (const keepHidden of [false, true]) {
    const out = join(tmp.dir, `companies-out-${keepHidden}`, 'serving.sqlite');
    await buildServing({ source: source.path, out, keepHidden, log: () => {} });
    const db = open(out), main2 = open(source.path);
    try {
      const rows = (handle, sql, ...args) => handle.prepare(sql).all(...args).map((row) => ({ ...row }));
      assert.equal(count(db, 'SELECT count(*) AS n FROM companies'), COMPANIES.length + 2, 'every company is there: the company filter resolves a name against all of them');
      const columns = 'hojin_bango, name, employee_number, company_url, shokuba_url';
      assert.deepEqual(rows(db, `SELECT ${columns} FROM companies ORDER BY hojin_bango`), rows(main2, `SELECT ${columns} FROM companies ORDER BY hojin_bango`), 'each as in the main file, with or without a posting in this file');
      assert.deepEqual(rows(db, 'SELECT hojin_bango, site_url, site_final_url FROM careers ORDER BY hojin_bango'), rows(main2, 'SELECT hojin_bango, site_url, site_final_url FROM careers ORDER BY hojin_bango'), 'and every careers row');
      const withoutPosting = [empty[0], ...(keepHidden ? [] : [hidden[0]])];
      for (const id of withoutPosting) assert.equal(count(db, `SELECT count(*) AS n FROM jobs WHERE hojin_bango = '${id}'`), 0, `${id} has no posting in this file`);
      assert.deepEqual(rows(db, 'SELECT employee_number, company_url, shokuba_url FROM companies WHERE hojin_bango = ?', empty[0]), [{ employee_number: 83, company_url: 'https://nojobs.example/', shokuba_url: 'https://nojobs.example/shokuba' }]);
      assert.deepEqual(rows(db, 'SELECT site_url FROM careers WHERE hojin_bango = ?', empty[0]), [{ site_url: 'https://nojobs.example/c' }]);
    } finally { db.close(); main2.close(); }
  }
});

t('what stops a build leaves nothing behind: a signal at the end of a step, or a stop asked for in code, removes the half-made files and writes nothing at --out', async () => {
  const dir = join(tmp.dir, 'stopped');
  const out = join(dir, 'serving.sqlite');
  await assert.rejects(buildServing({ source: full.path, out, log: () => {}, shouldStop: () => true }), (e) => e instanceof BuildStopped);
  assert.deepEqual(readdirSync(dir), [], 'no .build, .vacuum or journal file, and no --out');
  // the same through the command: SIGINT is held until the end of the step, the exit code is 130, and the lock is released
  const signals = new EventEmitter();
  const errLines = [];
  const running = main(['--db', full.path, '--out', out, '--quiet'], { log: () => {}, err: (line) => errLines.push(line), signals });
  signals.emit('SIGINT');
  assert.equal(await running, 130);
  assert.match(errLines.join('\n'), /SIGINT: stopping at the end of this step; nothing is written to --out/);
  assert.match(errLines.join('\n'), /stopped by SIGINT; nothing was written to --out/);
  assert.deepEqual(readdirSync(dir), [], 'nothing was left: the lock file is gone too');
  assert.equal(await main(['--db', full.path, '--out', out, '--quiet'], { log: () => {}, err: () => {}, signals: new EventEmitter() }), 0, 'and the next run is not blocked by the one that was stopped');
});

t('the checks a serving file passes before it takes its name each find what they are for: an index that does not fit, rowids that are not 1 to N, pages that are not whole', async () => {
  const { out } = await slim();
  const good = open(out);
  try { assert.doesNotThrow(() => verifyServing(good, SERVED.length)); } finally { good.close(); }
  const damaged = (change) => {
    const path = join(tmp.dir, `damaged-${n++}.sqlite`);
    copyFileSync(out, path);
    change(path);
    return path;
  };
  const rejects = (path, kept, pattern) => {
    const db = open(path);
    try { assert.throws(() => verifyServing(db, kept), pattern); } finally { db.close(); }
  };
  rejects(out, SERVED.length + 1, /the serving file has 29 postings under rowids 1 to 29, expected 30 under 1 to 30/); // the count is not what was made
  rejects(damaged((path) => { const rw = new DatabaseSync(path); rw.exec('DELETE FROM jobs WHERE rowid = 5'); rw.close(); }), SERVED.length - 1, /the search index does not fit the postings of the serving file/); // a posting the index lists is gone
  rejects(damaged((path) => { const rw = new DatabaseSync(path); rw.exec('UPDATE jobs SET ai_restricted = 1 WHERE rowid = 5'); rw.close(); }), SERVED.length, /the search index does not fit the postings of the serving file after the VACUUM \(/); // a flag the index holds as a token changed
  // the pages: a page of a table that nothing above reads, with the start of its list of free blocks pointing outside the page (quick_check says so; a worse tear makes SQLite throw)
  const torn = damaged((path) => {
    const rw = new DatabaseSync(path);
    const { pageno } = rw.prepare("SELECT pageno FROM dbstat WHERE name = 'chunk_vectors' AND pagetype = 'leaf' ORDER BY pageno DESC LIMIT 1").get();
    const { page_size: size } = rw.prepare('PRAGMA page_size').get();
    rw.close();
    const fd = openSync(path, 'r+');
    writeSync(fd, Buffer.from([0xff, 0xf0]), 0, 2, (pageno - 1) * size + 1);
    closeSync(fd);
  });
  rejects(torn, SERVED.length, /PRAGMA quick_check of the serving file: /);
});

t('--keep-hidden keeps every posting, restricted and part-time only ones included, for an operator who wants --part-time-only show or the serve mode later', async () => {
  const { out, result } = await slim({ keepHidden: true });
  const db = open(out);
  try {
    assert.equal(count(db, 'SELECT count(*) AS n FROM jobs'), JOBS.length);
    assert.equal(count(db, 'SELECT count(*) AS n FROM jobs WHERE ai_restricted IS NOT 0'), 3);
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_fields WHERE part_time_only = 1'), 2);
    assert.equal(checkIndex(db).usable, true);
    assert.equal(readServingMeta(db).kept, 'all');
    assert.equal(result.kept, JOBS.length);
  } finally { db.close(); }
});

t('the vectors: the chunks and vectors of the postings that are in the file, shared vectors once, and a model can be named to leave the others out', async () => {
  const { out } = await slim();
  const db = open(out);
  const main = open(full.path);
  try {
    const wanted = new Set(SERVED);
    const expected = main.prepare('SELECT final_url AS u FROM job_chunks').all().filter((r) => wanted.has(r.u)).length;
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_chunks'), expected);
    assert.ok(expected > 0);
    const hashes = new Set(db.prepare('SELECT hash FROM job_chunks').all().map((r) => r.hash));
    const stored = db.prepare('SELECT hash FROM chunk_vectors').all().map((r) => r.hash);
    assert.deepEqual([...new Set(stored)].sort(), [...hashes].sort(), 'a vector for every chunk that is kept, and no other');
    assert.equal(stored.length, new Set(stored).size, 'a vector that several chunks share is kept once');
    assert.ok(count(main, 'SELECT count(*) AS n FROM chunk_vectors') > stored.length, 'the vectors of the postings that were left out are not in it');
    assert.equal(count(db, 'SELECT count(*) AS n FROM chunk_vectors WHERE length(vec) <> dim * 4'), 0);
  } finally { db.close(); main.close(); }
  // a second set (another model) in the main file
  const two = await makeFixtureDb(join(tmp.dir, 'two-sets'), { jobs: JOBS, fields: FIELDS, withIndex: false });
  const rw = new DatabaseSync(two.path);
  rw.exec("INSERT INTO chunk_vectors (model, dim, recipe, hash, vec, tokens) SELECT 'other-model', dim, recipe, hash, vec, tokens FROM chunk_vectors");
  rw.close();
  const all = join(tmp.dir, 'two-out', 'all.sqlite'), one = join(tmp.dir, 'two-out', 'one.sqlite');
  await buildServing({ source: two.path, out: all, log: () => {} });
  await buildServing({ source: two.path, out: one, vectorModel: 'fake-hash', log: () => {} });
  const models = (file) => { const d = open(file); try { return d.prepare('SELECT DISTINCT model FROM chunk_vectors ORDER BY model').all().map((r) => r.model); } finally { d.close(); } };
  assert.deepEqual(models(all), ['fake-hash', 'other-model']);
  assert.deepEqual(models(one), ['fake-hash']);
});

t('it says what it is: the serving table has the counts of what was left out, from which main file and when, with no path in it', async () => {
  const { out } = await slim();
  const db = open(out);
  try {
    const meta = readServingMeta(db);
    assert.equal(meta.kept, 'default');
    assert.deepEqual([meta.jobs, meta.source_jobs, meta.left_out_restricted, meta.left_out_part_time_only, meta.left_out_both, meta.left_out_total], [String(SERVED.length), '33', '3', '2', '1', '4']);
    assert.match(meta.built_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(meta.source, 'fixture.sqlite', 'the name of the main file, not its path');
    assert.ok(!JSON.stringify(meta).includes(tmp.dir));
    assert.equal(meta.format, '1');
  } finally { db.close(); }
});

t('a main file without the optional parts (no job_fields, no company types, no prefectures, no vectors) gives a serving file without them; only the restricted postings are left out then', async () => {
  const bare = await makeFixtureDb(join(tmp.dir, 'bare'), { withVectors: false });
  const out = join(tmp.dir, 'bare-out', 'serving.sqlite');
  const result = await buildServing({ source: bare.path, out, log: () => {} });
  const db = open(out);
  try {
    const tables = names(db);
    for (const absent of ['job_fields', 'job_prefectures', 'company_tags', 'chunk_vectors', 'job_chunks']) assert.ok(!tables.includes(absent), `${absent} is not made up`);
    assert.equal(count(db, 'SELECT count(*) AS n FROM jobs'), 29, '31 postings, 2 restricted (one with no verdict)');
    assert.equal(result.leftOut.partTimeOnly, 0);
    assert.equal(checkIndex(db).usable, true);
  } finally { db.close(); }
});

t('the sizes it prints add up: one line for each table with its indexes and the shadow tables of the search index, and the total is the size of the file', async () => {
  const lines = [];
  const out = join(tmp.dir, 'sizes', 'serving.sqlite');
  const result = await buildServing({ source: full.path, out, log: (line) => lines.push(line) });
  const text = lines.join('\n');
  assert.equal(result.bytes, statSync(out).size);
  assert.equal(result.tables.reduce((sum, table) => sum + table.bytes, 0) + result.unlisted, result.bytes, 'the tables, and what belongs to none (the lock-byte page, free pages)');
  const byName = Object.fromEntries(result.tables.map((table) => [table.name, table]));
  assert.ok(byName.jobs.bytes > 0 && byName.jobs_fold_fts.bytes > 0 && byName.chunk_vectors.bytes > 0);
  assert.ok(!('jobs_fold_fts_data' in byName) && !('sqlite_autoindex_jobs_1' in byName), 'indexes and shadow tables are counted with their table');
  assert.equal(byName.jobs.rows, SERVED.length);
  assert.match(text, /^\s*jobs\s+29\s+[\d.]+ MB/m);
  assert.match(text, /^\s*jobs_fold_fts\s+[\d.]+ MB/m);
  assert.match(text, /^\s*total\s+[\d.]+ MB \(\d+ bytes\)/m);
  assert.match(text, /crc32c [A-Za-z0-9+/]{6}==/, 'the checksum of the file, for comparing with the object after the upload');
  assert.match(text, /kept 29 of 33 postings/);
});

t('the command line: --db and --out are required, --help says what it does, and the exit codes are 0 done and 2 for a mistake', async () => {
  const outLines = [], errLines = [];
  const io = { log: (line) => outLines.push(line), err: (line) => errLines.push(line) };
  assert.equal(await main(['--help'], io), 0);
  assert.match(outLines.join('\n'), /--db <file>[\s\S]*--out <file>[\s\S]*--keep-hidden/);
  assert.equal(await main([], io), 2);
  assert.match(errLines.join('\n'), /--db <file> is required/);
  assert.equal(await main(['--db', full.path], io), 2);
  assert.match(errLines.join('\n'), /--out <file> is required/);
  assert.equal(await main(['--db', full.path, '--out', join(tmp.dir, 'cli', 'x.sqlite'), '--bogus'], io), 2);
  for (const bad of [['--batch', '0'], ['--batch', 'many'], ['--vector-dim', '0'], ['--vector-dim', '1.5']]) {
    errLines.length = 0;
    assert.equal(await main(['--db', full.path, '--out', join(tmp.dir, 'cli', 'bad.sqlite'), ...bad], io), 2, bad.join(' '));
    assert.match(errLines.join('\n'), new RegExp(`${bad[0]} must be a whole number of at least 1`));
  }
  assert.equal(existsSync(join(tmp.dir, 'cli', 'bad.sqlite')), false);
  const out = join(tmp.dir, 'cli', 'serving.sqlite');
  assert.equal(await main(['--db', full.path, '--out', out, '--quiet'], io), 0);
  const db = open(out);
  try { assert.equal(count(db, 'SELECT count(*) AS n FROM jobs'), SERVED.length); } finally { db.close(); }
  assert.equal(await main(['--db', full.path, '--out', out], io), 2, 'it exists');
  assert.equal(await main(['--db', full.path, '--out', out, '--force', '--keep-hidden', '--quiet'], io), 0);
  const all = open(out);
  try { assert.equal(count(all, 'SELECT count(*) AS n FROM jobs'), JOBS.length); } finally { all.close(); }
});

// ---- the other names of the companies (company_aliases): derived from the main file's data, for every company
const ZORVI_ROW = ['0999000002105', '株式会社ＺＯＲＶＩ', 224, 'https://zorvi.example/about/', null, 'https://saiyo.zorvi.example/', 'https://saiyo.zorvi.example/']; // has a posting below
const QUORNA_ROW = ['0999000002106', 'クオルナ株式会社', 241, null, null, 'https://corp.quorna.example/company/', 'https://corp.quorna.example/company/']; // has none: its name, its reading and its website name are in the file all the same
const ALIASED_JOBS = [...JOBS, ['0999000002105', 'https://zorvi.example/1', 'html', 'ZORVIWORD スタッフ', '東京都', '正社員', null, 'ZORVIWORD の仕事です。\n']];
const GBIZ = { '0999000002105': { kana: 'ゾルヴィ' }, '0999000002106': { kana: 'クオルナ' }, [PEVLO]: { kana: 'カクウケンセツ', name_en: 'PEVLO KENSETSU CO.,LTD.' } };
const aliased = skip ? null : await makeFixtureDb(join(tmp.dir, 'aliased'), { companies: [...COMPANIES, ZORVI_ROW, QUORNA_ROW], jobs: ALIASED_JOBS, fields: FIELDS, gbiz: GBIZ, withIndex: true });
const ALIASED_SERVED = SERVED.length + 1;
const aliasRows = (db) => db.prepare('SELECT hojin_bango, alias, kind FROM company_aliases ORDER BY hojin_bango, kind, alias').all().map((r) => ({ ...r }));

t('the serving file has the other names of every company, a company without a posting in the file included, worked out from the main file as build-aliases.mjs works them out, and serving_meta counts them', async () => {
  const { deriveAliases } = await import('./build-aliases.mjs');
  const out = join(tmp.dir, 'aliases-out', 'serving.sqlite');
  const lines = [];
  const result = await buildServing({ source: aliased.path, out, log: () => {}, progress: (line) => lines.push(line) });
  const main = open(aliased.path), db = open(out);
  try {
    const expected = deriveAliases(main);
    assert.ok(expected.length > 8);
    assert.deepEqual(aliasRows(db), expected.map((r) => ({ ...r })).sort((a, b) => (`${a.hojin_bango}\n${a.kind}\n${a.alias}` < `${b.hojin_bango}\n${b.kind}\n${b.alias}` ? -1 : 1)));
    assert.deepEqual(db.prepare('SELECT hojin_bango, alias, kind FROM company_aliases WHERE hojin_bango = ? ORDER BY kind').all('0999000002106').map((r) => `${r.kind}:${r.alias}`), ['kana:クオルナ', 'site:quorna'], 'quorna has no posting in the file; its other names are in it');
    assert.equal(count(db, "SELECT count(*) AS n FROM jobs WHERE hojin_bango = '0999000002106'"), 0);
    assert.deepEqual(db.prepare('SELECT name FROM pragma_table_info(?)').all('company_aliases').map((c) => c.name), ['hojin_bango', 'alias', 'kind']);
    assert.equal(readServingMeta(db).company_aliases, String(expected.length));
    assert.equal(result.tables.find((table) => table.name === 'company_aliases').rows, expected.length, 'in the table of sizes too');
    assert.ok(lines.some((line) => new RegExp(`^copied company_aliases: ${expected.length} rows \\(\\d+ readings, \\d+ English names, \\d+ website names\\) of \\d+ companies in [\\d.]+ s$`).test(line)), lines.join('\n'));
  } finally { db.close(); main.close(); }
});

t('the other names are made again from the data of the main file every time, not copied from a table the main file has: a stale table of the main file does not get into the serving file', async () => {
  const stale = await makeFixtureDb(join(tmp.dir, 'stale-aliases'), { companies: [...COMPANIES, ZORVI_ROW], jobs: ALIASED_JOBS, fields: FIELDS, gbiz: GBIZ, aliases: [['0999000002105', 'ふるいなまえ', 'kana'], ['0999000002105', 'oldname', 'site']], withIndex: true });
  const out = join(tmp.dir, 'stale-aliases-out', 'serving.sqlite');
  await buildServing({ source: stale.path, out, log: () => {} });
  const db = open(out);
  try {
    assert.deepEqual(aliasRows(db).filter((r) => r.hojin_bango === '0999000002105').map((r) => `${r.kind}:${r.alias}`), ['kana:ゾルヴィ', 'site:zorvi']);
  } finally { db.close(); }
});

t('a main file with no gbiz_raw (no readings to take) still gives the names of the websites', async () => {
  const out = join(tmp.dir, 'no-gbiz-out', 'serving.sqlite');
  await buildServing({ source: full.path, out, log: () => {} });
  const db = open(out);
  try {
    const rows = aliasRows(db);
    assert.ok(rows.length >= 4 && rows.every((r) => r.kind === 'site'));
    assert.ok(rows.some((r) => r.hojin_bango === PEVLO && r.alias === 'pevlo-kensetsu'));
    assert.equal(readServingMeta(db).company_aliases, String(rows.length));
  } finally { db.close(); }
});

t('the check before the file takes its name finds a table of other names that is not what serving_meta says it wrote (rows lost, or the table gone)', async () => {
  const out = join(tmp.dir, 'aliases-verify', 'serving.sqlite');
  await buildServing({ source: aliased.path, out, log: () => {} });
  const good = open(out);
  try { assert.doesNotThrow(() => verifyServing(good, ALIASED_SERVED)); } finally { good.close(); }
  const damaged = (sql) => {
    const path = join(tmp.dir, `aliases-damaged-${n++}.sqlite`);
    copyFileSync(out, path);
    const rw = new DatabaseSync(path);
    rw.exec(sql);
    rw.close();
    return path;
  };
  for (const [sql, pattern] of [["DELETE FROM company_aliases WHERE kind = 'site'", /company_aliases has \d+ rows, serving_meta says \d+/], ['DROP TABLE company_aliases', /serving_meta says \d+ rows of company_aliases, the file has no such table/]]) {
    const db = open(damaged(sql));
    try { assert.throws(() => verifyServing(db, ALIASED_SERVED), pattern, sql); } finally { db.close(); }
  }
});

t('the server on a serving file resolves a reading and the name of a website, for a company with postings and for one without, and says what it has', async () => {
  const out = join(tmp.dir, 'aliases-server', 'serving.sqlite');
  await buildServing({ source: aliased.path, out, log: () => {} });
  const { openService } = await import('./service.mjs');
  const logs = [];
  const service = await openService({ db: out, http: 0 }, { embedder: aliased.embedder, log: (line) => logs.push(line) });
  try {
    const run = async (args) => { const r = await service.tools.filter_jobs.handler(args); return { error: r.isError === true, body: JSON.parse(r.content[0].text.startsWith('{') ? r.content[0].text : '{}'), text: r.content[0].text }; };
    const zorvi = await run({ company: 'ゾルヴィ' });
    assert.deepEqual([zorvi.error, zorvi.body.total, zorvi.body.results.map((r) => r.company)], [false, 1, ['株式会社ＺＯＲＶＩ']]);
    assert.equal((await run({ company: 'zorvi' })).body.total, 1);
    const quorna = await run({ company: 'quorna' });
    assert.deepEqual([quorna.error, quorna.body.total], [false, 0], 'a company with no posting in the file: found, and no postings');
    assert.equal((await run({ company: 'quorn' })).error, true);
    assert.match(logs.join('\n'), /company aliases: from company_aliases; \d+ readings, \d+ English names and \d+ website names of \d+ companies/);
    assert.match(service.tools.get_company.inputSchema.shape.company.description, /katakana reading or website name/);
    assert.match(service.tools.search_jobs.inputSchema.shape.company.description, /reading in katakana/);
  } finally { service.close(); }
});

// ---- postings taken out of service (job_exclusions) and the restricted postings (--keep-restricted)
const RESTRICTED_ONLY = ['https://en-gage.example/selmina/10', 'https://careers.kvxsys.example/jobs/11']; // restricted (one with no verdict), not part-time only
const KEY = (url) => [JOBS.find((job) => job[1] === url)[0], url];
const SERVED_URL = FIXTURE_JOBS[2][1], EXCLUDED = [SERVED_URL, 'https://en-gage.example/selmina/10', 'https://pt.example/1']; // a posting that is served, a restricted one, a part-time-only one
const excludedMain = skip ? null : await makeFixtureDb(join(tmp.dir, 'excluded-main'), { jobs: JOBS, fields: FIELDS, layer4: LAYER4, places: PLACES, companyTags: TAGS, exclusions: EXCLUDED.map(KEY), withIndex: true });
const urlsOf = (out) => { const db = open(out); try { return urls(db).sort(); } finally { db.close(); } };

t('a posting of job_exclusions is not in the serving file, whatever is kept: the default file, --keep-restricted and --keep-hidden each leave it out, and the counts say how many', async () => {
  const gone = new Set(EXCLUDED);
  const lines = [];
  const normal = join(tmp.dir, 'ex-default', 'serving.sqlite');
  const result = await buildServing({ source: excludedMain.path, out: normal, log: (line) => lines.push(line) });
  assert.deepEqual(urlsOf(normal), SERVED.filter((url) => !gone.has(url)), 'the served postings but the excluded one');
  assert.deepEqual(result.leftOut, { restricted: 3, partTimeOnly: 2, both: 1, excluded: 3, notAPosting: 0, total: 5 }, 'restricted 3 (one of them excluded too), part-time-only 2 (one of them excluded too), the served excluded one adds 1');
  assert.equal(result.kept, SERVED.length - 1);
  assert.match(lines.join('\n'), /kept 28 of 33 postings \(left out: 3 restricted, 2 part-time only, 1 both, 3 excluded\)/);
  const hidden = join(tmp.dir, 'ex-hidden', 'serving.sqlite');
  const all = await buildServing({ source: excludedMain.path, out: hidden, keepHidden: true, log: () => {} });
  assert.deepEqual(urlsOf(hidden), JOBS.map((job) => job[1]).filter((url) => !gone.has(url)).sort(), 'everything but the excluded');
  assert.deepEqual(all.leftOut, { restricted: 0, partTimeOnly: 0, both: 0, excluded: 3, notAPosting: 0, total: 3 });
  const restricted = join(tmp.dir, 'ex-restricted', 'serving.sqlite');
  await buildServing({ source: excludedMain.path, out: restricted, keepRestricted: true, log: () => {} });
  assert.deepEqual(urlsOf(restricted), [...SERVED, ...RESTRICTED_ONLY].filter((url) => !gone.has(url)).sort());
  for (const file of [normal, hidden, restricted]) {
    const db = open(file);
    try {
      assert.equal(count(db, `SELECT count(*) AS n FROM jobs WHERE final_url IN (${EXCLUDED.map((u) => `'${u}'`).join(', ')})`), 0, 'not in jobs');
      assert.equal(count(db, `SELECT count(*) AS n FROM job_fields WHERE final_url IN (${EXCLUDED.map((u) => `'${u}'`).join(', ')})`), 0, 'nor in job_fields');
      assert.equal(count(db, `SELECT count(*) AS n FROM job_chunks WHERE final_url IN (${EXCLUDED.map((u) => `'${u}'`).join(', ')})`), 0, 'nor in the chunks');
      assert.ok(!names(db).includes('job_exclusions'), 'and the table itself is not in the file: what it names is not');
      assert.equal(readServingMeta(db).left_out_excluded, '3');
    } finally { db.close(); }
  }
});

t('the server on a serving file made with postings excluded says how many are not in it, in each kind of file, and says nothing of them when there are none', async () => {
  const { openService } = await import('./service.mjs');
  let asked = 0;
  const startLine = async (source, options) => {
    const out = join(tmp.dir, `ex-log-${asked++}`, 'serving.sqlite');
    await buildServing({ source, out, log: () => {}, ...options });
    const logs = [];
    const service = await openService({ db: out, http: 0 }, { embedder: excludedMain.embedder, log: (line) => logs.push(line) });
    service.close();
    return logs.find((line) => line.startsWith('serving file: '));
  };
  assert.match(await startLine(excludedMain.path, {}), /^serving file: only the postings served by default \(28 of 33\); 3 restricted and 2 part-time-only postings are not in it \(1 is both\); 3 excluded postings \(job_exclusions\) are not in it either; built /);
  assert.match(await startLine(excludedMain.path, { keepRestricted: true }), /^serving file: the postings served by default and the restricted ones \(29 of 33\); 2 part-time-only postings are not in it, 1 of them restricted; 3 excluded postings \(job_exclusions\) are not in it either; built /);
  assert.match(await startLine(excludedMain.path, { keepHidden: true }), /^serving file: every posting of the main file but the 3 excluded \(30\); built /);
  // one excluded posting, and none
  const one = join(tmp.dir, 'ex-one');
  const { path } = await makeFixtureDb(one, { jobs: JOBS, fields: FIELDS, exclusions: [KEY(SERVED_URL)], withIndex: true });
  assert.match(await startLine(path, {}), /; 1 excluded posting \(job_exclusions\) is not in it either; built /);
  assert.doesNotMatch(await startLine(full.path, {}), /excluded/);
});

t('--keep-restricted keeps the postings of sites that bar AI crawlers (ai_restricted, one of them with no verdict) and still leaves out those that offer part-time work only; serving_meta says which file it is', async () => {
  const lines = [];
  const out = join(tmp.dir, 'keep-restricted', 'serving.sqlite');
  const result = await buildServing({ source: full.path, out, keepRestricted: true, log: (line) => lines.push(line) });
  const db = open(out);
  try {
    assert.deepEqual(urls(db).sort(), [...SERVED, ...RESTRICTED_ONLY].sort(), 'the served postings and the restricted ones that are not part-time only');
    assert.ok(!urls(db).includes('https://pt.example/2'), 'restricted and part-time only: not in it');
    assert.equal(count(db, 'SELECT count(*) AS n FROM jobs WHERE ai_restricted IS NOT 0'), 2);
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_fields WHERE part_time_only = 1'), 0);
    const meta = readServingMeta(db);
    assert.deepEqual([meta.kept, meta.jobs, meta.source_jobs, meta.left_out_restricted, meta.left_out_part_time_only, meta.left_out_both, meta.left_out_excluded, meta.left_out_total], ['restricted', String(SERVED.length + 2), '33', '1', '2', '1', '0', '2']);
    assert.deepEqual(result.leftOut, { restricted: 1, partTimeOnly: 2, both: 1, excluded: 0, notAPosting: 0, total: 2 });
    assert.match(lines.join('\n'), /kept 31 of 33 postings \(left out: 1 restricted, 2 part-time only, 1 both\)/);
    assert.equal(checkIndex(db).usable, true, 'the search index is for this set of postings');
    assert.equal(count(db, "SELECT count(*) AS n FROM jobs_fold_fts WHERE jobs_fold_fts MATCH '\"mv\"'"), SERVED.length, 'the index marks the postings that public mode may show');
    assert.ok(count(db, 'SELECT count(*) AS n FROM job_chunks WHERE final_url IN (\'https://en-gage.example/selmina/10\')') > 0, 'the vectors of a restricted posting come with it');
    assert.equal(count(db, 'SELECT count(*) AS n FROM job_flags') > 0, true);
  } finally { db.close(); }
});

t('the server on a --keep-restricted file serves the restricted postings in the mode that serves them and says what to do in the mode that does not: JC_MCP_AI_RESTRICTED=serve', async () => {
  const out = join(tmp.dir, 'keep-restricted-server', 'serving.sqlite');
  await buildServing({ source: full.path, out, keepRestricted: true, log: () => {} });
  const { openService } = await import('./service.mjs');
  const serve = async (settings) => {
    const logs = [];
    const service = await openService({ db: out, http: 0, ...settings }, { embedder: full.embedder, log: (line) => logs.push(line) });
    return Object.assign(service, { logs: logs.join('\n') });
  };
  const opened = [];
  try {
    const pub = await serve({}); opened.push(pub);
    assert.equal(pub.config.aiRestricted, 'exclude', 'the HTTP mode is public unless it is told otherwise');
    assert.equal(pub.stats.jobs, SERVED.length, 'the postings it serves are the default ones');
    assert.match(pub.logs, /serving file: the postings served by default and the restricted ones \(31 of 33\); 2 part-time-only postings are not in it, 1 of them restricted; built /);
    assert.match(pub.logs, /note: this serving file holds 2 restricted postings that public mode does not serve: --ai-restricted serve \(JC_MCP_AI_RESTRICTED=serve\) serves them/);
    assert.match(pub.logs, /employment types: from job_fields; 0 postings in this file offer nothing but part-time work \(2 were left out when it was made\), and search_jobs and match_resume leave them out/);
    const open2 = await serve({ aiRestricted: 'serve' }); opened.push(open2);
    assert.equal(open2.stats.jobs, SERVED.length + 2);
    assert.doesNotMatch(open2.logs, /note: this serving file holds/);
    const found = JSON.parse((await open2.tools.search_jobs.handler({ query: 'ZETAUNIQUETWO' })).content[0].text);
    assert.equal(found.results.length, 1, 'a restricted posting is found');
    assert.equal(JSON.parse((await pub.tools.search_jobs.handler({ query: 'ZETAUNIQUETWO' })).content[0].text).results.length, 0, 'and not in public mode');
    const more = await serve({ aiRestricted: 'serve', partTimeOnly: 'show' }); opened.push(more);
    assert.match(more.logs, /note: this serving file has no part-time-only postings, so --part-time-only show adds nothing to it/);
    assert.doesNotMatch(more.logs, /--ai-restricted serve and|holds only the postings served by default/);
  } finally { for (const service of opened) service.close(); }
});

t('a table job_exclusions that lacks a column stops the build before anything is written: the postings it should leave out would be in the file', async () => {
  const bad = join(tmp.dir, 'malformed-exclusions-main');
  const { path } = await makeFixtureDb(bad, { jobs: JOBS, fields: FIELDS, exclusions: [], withIndex: true });
  const rw = new DatabaseSync(path);
  rw.exec('DROP TABLE job_exclusions; CREATE TABLE job_exclusions (hojin_bango TEXT, reason TEXT)');
  rw.close();
  const out = join(tmp.dir, 'malformed-exclusions', 'serving.sqlite');
  await assert.rejects(buildServing({ source: path, out, log: () => {} }), /table job_exclusions has no column final_url: the postings it should leave out would be served; make it again with node mcp\/exclude-jobs\.mjs/);
  assert.equal(existsSync(out), false);
  assert.deepEqual(existsSync(join(tmp.dir, 'malformed-exclusions')) ? readdirSync(join(tmp.dir, 'malformed-exclusions')) : [], [], 'and nothing is left beside it');
});

t('--keep-hidden and --keep-restricted are not given together: the first keeps the restricted postings too', async () => {
  const lines = [], errs = [];
  const io = { log: (line) => lines.push(line), err: (line) => errs.push(line) };
  const out = join(tmp.dir, 'both-flags', 'serving.sqlite');
  assert.equal(await main(['--db', full.path, '--out', out, '--keep-hidden', '--keep-restricted', '--quiet'], io), 2);
  assert.match(errs.join('\n'), /--keep-hidden and --keep-restricted are not given together: --keep-hidden keeps the restricted postings too/);
  assert.equal(existsSync(out), false);
  assert.equal(await main(['--help'], io), 0);
  assert.match(lines.join('\n'), /--keep-restricted\s+keep the postings of sites that bar AI crawlers \(ai_restricted\) too, but not those that offer nothing but part-time work/);
  assert.equal(await main(['--db', full.path, '--out', out, '--keep-restricted', '--quiet'], io), 0);
  const db = open(out);
  try { assert.equal(readServingMeta(db).kept, 'restricted'); } finally { db.close(); }
});
