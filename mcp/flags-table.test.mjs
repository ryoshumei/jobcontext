// Run: node --test mcp/flags-table.test.mjs
// The table of flags (flags.mjs): how it is made from a database file by the rules of posting-rules.mjs, what a server needs of it to use it, and the check that a table says what the
// rules say. The rules have their own tests; here they are used on postings whose answer no version of them could change.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { FLAGS_META_TABLE, FLAGS_TABLE, checkFlags, computeFlags, createFlagsTables, flagsInfo, putFlags, writeFlags } = await import('./flags.mjs');
const { FLAGS_VERSION, NEW_GRAD_KINDS } = await import('./posting-rules.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const PEVLO = '0999000002001', SELMINA = '0999000002004';
const ASKING = '【応募資格】\n実務経験3年以上の方\n'; // asks, whatever the rules are
const WELCOMING = '未経験歓迎！丁寧にお教えします。\n経験者優遇。\n'; // does not
const POSTING = (company, name, title, text) => [company, `https://flags-table.example/${name}`, 'hrmos', title, '東京都', null, null, text];
const POSTINGS = [
  POSTING(PEVLO, 'student', '【27卒】総合職', ASKING), // aimed at students; its text asks, but it states 3 years in job_fields below
  POSTING(PEVLO, 'second', '第二新卒歓迎の営業', WELCOMING),
  POSTING(PEVLO, 'intern', '夏のインターンシップ', WELCOMING),
  POSTING(SELMINA, 'asks', '経理スタッフ', ASKING),
  POSTING(SELMINA, 'beginner', '経理スタッフ', WELCOMING),
  POSTING(SELMINA, 'both', '新卒採用 経理', ASKING), // aimed at students and its text asks (for a track of people with experience, say): a person with none is who it is for, so nothing asks
  POSTING(SELMINA, 'plain', '経理スタッフ', 'ただの求人です。\n'),
  POSTING(SELMINA, 'senior', '開発リーダー', ASKING), // its text asks, and it states 5 years in job_fields below: the years are the fact, so nothing asks
  POSTING(SELMINA, 'recruiter', '新卒採用担当', ASKING), // the job of the person who hires new graduates, not one of them: it is aimed at nobody in particular, and its text asks
  POSTING(PEVLO, 'internstaff', 'インターンシップ運営担当', WELCOMING), // runs an internship: no flag at all
];
const LAYER4 = { student: { required_experience_years: 3 }, second: {}, intern: {}, asks: {}, beginner: {}, both: {}, plain: {}, senior: { required_experience_years: 5 }, recruiter: {}, internstaff: {} };
const fixture = async (name, { withFields = true } = {}) => {
  const { path } = await makeFixtureDb(join(tmp.dir, name), { jobs: POSTINGS, ...(withFields ? { fields: Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']])), layer4: Object.fromEntries(Object.entries(LAYER4).map(([short, columns]) => [`https://flags-table.example/${short}`, columns])) } : {}), withVectors: false });
  return path;
};
const short = (url) => url.replace('https://flags-table.example/', '');
const rows = (db) => Object.fromEntries(db.prepare(`SELECT final_url, new_grad, asks_experience FROM ${FLAGS_TABLE} ORDER BY final_url`).all().map((r) => [short(r.final_url), { new_grad: r.new_grad, asks_experience: r.asks_experience }]));

t('the table is named as fields.mjs names it, and its kinds are the kinds of the rules', () => {
  assert.equal(FLAGS_TABLE, 'job_flags');
  assert.match(readFileSync(new URL('./fields.mjs', import.meta.url), 'utf8'), /const FLAGS = 'job_flags'; \/\/ flags\.mjs FLAGS_TABLE/);
  assert.equal(FLAGS_META_TABLE, 'job_flags_meta');
  const db = new DatabaseSync(':memory:');
  createFlagsTables(db);
  createFlagsTables(db); // twice is fine
  const put = db.prepare(`INSERT INTO ${FLAGS_TABLE} (hojin_bango, final_url, new_grad, asks_experience) VALUES ('1', ?, ?, ?)`);
  for (const kind of NEW_GRAD_KINDS) put.run(`u/${kind}`, kind, null);
  assert.throws(() => put.run('u/bad', 'graduate', null), /CHECK/, 'a kind that is none of them');
  assert.throws(() => put.run('u/zero', null, 0), /CHECK/, 'asks_experience is 1 or NULL');
  put.run('u/ok', null, 1);
  assert.throws(() => put.run('u/ok', null, 1), /UNIQUE|PRIMARY/, 'a posting has one row');
  db.close();
});

t('putFlags replaces the content and the description in one go; a failure leaves the old table as it was', () => {
  const db = new DatabaseSync(':memory:');
  putFlags(db, [{ hojin_bango: '1', final_url: 'u/a', new_grad: 'new_grad' }, { hojin_bango: '1', final_url: 'u/b', asks_experience: 1 }], { built_at: 'then', rows: 2 });
  assert.deepEqual(db.prepare(`SELECT final_url, new_grad, asks_experience FROM ${FLAGS_TABLE} ORDER BY final_url`).all().map((r) => ({ ...r })), [{ final_url: 'u/a', new_grad: 'new_grad', asks_experience: null }, { final_url: 'u/b', new_grad: null, asks_experience: 1 }]);
  assert.deepEqual(Object.fromEntries(db.prepare(`SELECT key, value FROM ${FLAGS_META_TABLE}`).all().map((r) => [r.key, r.value])), { version: String(FLAGS_VERSION), built_at: 'then', rows: '2' });
  putFlags(db, [{ hojin_bango: '1', final_url: 'u/c', new_grad: 'internship' }], { built_at: 'now' });
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${FLAGS_TABLE}`).get().n, 1);
  assert.throws(() => putFlags(db, [{ hojin_bango: '1', final_url: 'u/d', new_grad: 'nonsense' }]), /CHECK/);
  assert.equal(db.prepare(`SELECT final_url FROM ${FLAGS_TABLE}`).get().final_url, 'u/c', 'the table of before is still there');
  assert.equal(db.prepare(`SELECT value FROM ${FLAGS_META_TABLE} WHERE key = 'built_at'`).get().value, 'now');
  db.close();
});

t('flagsInfo says whether a server may use the table: it must be there, have its columns and have been made by the rules of this version', () => {
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(flagsInfo(db), { available: false, reason: 'the file has no table job_flags', meta: null });
  db.exec('CREATE TABLE job_flags (hojin_bango TEXT, final_url TEXT)');
  assert.deepEqual(flagsInfo(db), { available: false, reason: 'table job_flags has no column new_grad, asks_experience', meta: null });
  db.exec('DROP TABLE job_flags');
  putFlags(db, []);
  const good = flagsInfo(db);
  assert.equal(good.available, true);
  assert.equal(good.reason, null);
  assert.equal(good.meta.version, String(FLAGS_VERSION));
  assert.ok(!('older' in good), 'a table of this version is not an older one');
  // the table of the version before (2): the same shape, and a server reads it as it was made until the serving file is made again; a file about to take its name must carry the rules of this version
  db.exec("UPDATE job_flags_meta SET value = '2' WHERE key = 'version'");
  const older = flagsInfo(db);
  assert.deepEqual([older.available, older.reason, older.older, older.meta.version], [true, null, 2, '2']);
  const strict = flagsInfo(db, { current: true });
  assert.equal(strict.available, false);
  assert.match(strict.reason, /^job_flags was made by version 2 of the rules, this server reads version \d+; make the serving file again with node mcp\/build-serving\.mjs$/);
  db.exec("UPDATE job_flags_meta SET value = '999' WHERE key = 'version'");
  const other = flagsInfo(db);
  assert.equal(other.available, false);
  assert.match(other.reason, /^job_flags was made by version 999 of the rules, this server reads version \d+; make the serving file again with node mcp\/build-serving\.mjs$/);
  db.exec('DROP TABLE job_flags_meta');
  assert.match(flagsInfo(db).reason, /made by version unknown of the rules/);
  db.close();
});

t('writeFlags marks the postings by the rules: who the title is aimed at; asks only where the posting states no years; and says how many it marked', async () => {
  const db = new DatabaseSync(await fixture('write'));
  const done = writeFlags(db, { now: () => '2026-10-15T00:00:00.000Z' });
  assert.deepEqual(rows(db), {
    student: { new_grad: 'new_grad', asks_experience: null }, // asks in its text, but states 3 years: the years are the fact
    second: { new_grad: 'second_new_grad', asks_experience: null },
    intern: { new_grad: 'internship', asks_experience: null },
    asks: { new_grad: null, asks_experience: 1 },
    both: { new_grad: 'new_grad', asks_experience: null },
    recruiter: { new_grad: null, asks_experience: 1 }, // the person who hires them is not a new graduate; the posting is an ordinary one that asks
  });
  assert.deepEqual({ rows: done.rows, newGrad: done.newGrad, asksExperience: done.asksExperience }, { rows: 6, newGrad: 4, asksExperience: 2 });
  assert.ok(done.seconds >= 0);
  const info = flagsInfo(db);
  assert.equal(info.available, true);
  assert.deepEqual(info.meta, { version: String(FLAGS_VERSION), built_at: '2026-10-15T00:00:00.000Z', rows: '6', new_grad: '4', asks_experience: '2' });
  writeFlags(db); // again: the same table, not twice the rows
  assert.deepEqual(Object.keys(rows(db)).sort(), ['asks', 'both', 'intern', 'recruiter', 'second', 'student']);
  assert.deepEqual(checkFlags(db), { rows: 6, count: 0, differing: [] });
  db.close();
});

t('a file with no job_fields, or without the column of years, is marked by the titles and the texts alone', async () => {
  const db = new DatabaseSync(await fixture('no-fields', { withFields: false }));
  writeFlags(db);
  assert.deepEqual(rows(db).asks, { new_grad: null, asks_experience: 1 }, 'no years to state: its text asks');
  assert.deepEqual(rows(db).student, { new_grad: 'new_grad', asks_experience: null }, 'a title aimed at students: nothing asks');
  assert.deepEqual(rows(db).plain, undefined);
  assert.deepEqual(rows(db).senior, { new_grad: null, asks_experience: 1 }, 'with no years in the file its text asks');
  db.close();
  const older = new DatabaseSync(await fixture('no-years'));
  older.exec('ALTER TABLE job_fields DROP COLUMN required_experience_years');
  writeFlags(older);
  assert.equal(rows(older).asks.asks_experience, 1);
  older.close();
});

t('checkFlags finds a table that says something else than the rules say: a flag added, one removed, one changed', async () => {
  const db = new DatabaseSync(await fixture('check'));
  writeFlags(db);
  assert.equal(checkFlags(db).count, 0);
  db.exec("UPDATE job_flags SET new_grad = 'internship' WHERE final_url LIKE '%/student'");
  db.exec("DELETE FROM job_flags WHERE final_url LIKE '%/asks'");
  db.exec("INSERT INTO job_flags (hojin_bango, final_url, asks_experience) VALUES ('0999000002004', 'https://flags-table.example/plain', 1)");
  const found = checkFlags(db);
  assert.equal(found.count, 3);
  assert.deepEqual(found.differing.map((d) => d.key.replace('https://flags-table.example/', '')).sort(), ['0999000002001 student', '0999000002004 asks', '0999000002004 plain']);
  const student = found.differing.find((d) => /student/.test(d.key));
  assert.deepEqual([student.table, student.rules], [{ new_grad: 'internship', asks_experience: null }, { new_grad: 'new_grad', asks_experience: null }]);
  db.close();
});

t('computeFlags reads the file and writes nothing: a file opened read-only gives its flags', async () => {
  const path = await fixture('read-only');
  const db = new DatabaseSync(path, { readOnly: true });
  const flags = computeFlags(db);
  assert.equal(flags.length, 6);
  assert.deepEqual(flags.map((r) => short(r.final_url)).sort(), ['asks', 'both', 'intern', 'recruiter', 'second', 'student']);
  db.close();
});
