// Run: node --test mcp/build-serving-closed.test.mjs
// What build-serving.mjs adds for the notices in the text of the pages (retrieval pilot 2026-10-20: a posting whose page says that applications are closed must not look open), at what an operator sees: the table job_closed_text of the file that comes out, its count
// in serving_meta, the line of progress, and the check that a serving file passes before it takes its name (the table is what the rules of valid-through.mjs say of the texts of the file).
// The expected rows are written out by hand from the made-up postings below.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { buildServing, verifyServing } = await import('./build-serving.mjs');
const { readServingMeta } = await import('./serving.mjs');
const tmp = tempDir('jc-serving-closed');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const PEVLO = '0999000002001';
const EXTRA = [
  [PEVLO, 'https://ct.example/jobcan', 'jobcan', '経理（受付停止）', '東京都', '正社員', null, 'CTWORD 経理\n設立\n1987年\nただいま応募を受け付けておりません'],
  [PEVLO, 'https://ct.example/hrmos', 'hrmos', '施工管理', '東京都', '正社員', null, 'CTWORD 施工\n会社名\n株式会社テスト\n・募集終了'],
  [PEVLO, 'https://ct.example/condition', 'html', '条件付き', '東京都', '正社員', null, 'CTWORD 定員になった時点で受付を終了する予定です。\n応募方法'],
  [PEVLO, 'https://ct.example/open', 'html', '募集中', '東京都', '正社員', null, 'CTWORD 経理の仕事です。\n応募資格'],
  [PEVLO, 'https://ct.example/list', 'html', '採用情報', null, null, null, 'CTWORD 募集職種一覧\nただいま応募を受け付けておりません', { page_type: 'jd_list' }],
  [PEVLO, 'https://ct.example/restricted', 'engage', '限定', '東京都', '正社員', null, 'CTWORD restricted\n募集停止中\n', { ai_restricted: 1 }],
];
const source = skip ? null : await makeFixtureDb(join(tmp.dir, 'main'), { jobs: [...FIXTURE_JOBS, ...EXTRA], withIndex: true });
const open = (path) => new DatabaseSync(path, { readOnly: true });
const rows = (db, sql, ...args) => db.prepare(sql).all(...args).map((row) => ({ ...row }));
let n = 0;
const build = async (options = {}) => {
  const out = join(tmp.dir, `out-${n++}`, 'serving.sqlite');
  const lines = [];
  await buildServing({ source: source.path, out, log: () => {}, progress: (line) => lines.push(line), ...options });
  return { out, lines };
};

t('the table holds a row for each posting of the file whose text has a notice, with the line; not a page that lists openings, not a condition, not a posting that is not in the file; serving_meta counts it', async () => {
  const { out, lines } = await build();
  const db = open(out);
  try {
    assert.deepEqual(rows(db, 'SELECT name FROM pragma_table_info(?)', 'job_closed_text').map((c) => c.name), ['hojin_bango', 'final_url', 'notice']);
    assert.deepEqual(rows(db, 'SELECT hojin_bango, final_url, notice FROM job_closed_text ORDER BY final_url'), [
      { hojin_bango: PEVLO, final_url: 'https://ct.example/hrmos', notice: '募集終了' },
      { hojin_bango: PEVLO, final_url: 'https://ct.example/jobcan', notice: 'ただいま応募を受け付けておりません' },
    ]);
    assert.equal(readServingMeta(db).job_closed_text, '2');
    assert.ok(lines.some((line) => /^copied job_closed_text: 2 rows in [\d.]+ s$/.test(line)), lines.join('\n'));
  } finally { db.close(); }
});

t('a file that keeps the restricted postings has the notices of theirs too (the server serves them in that mode)', async () => {
  const { out } = await build({ keepRestricted: true });
  const db = open(out);
  try {
    assert.deepEqual(rows(db, 'SELECT final_url, notice FROM job_closed_text ORDER BY final_url').map((r) => [r.final_url.replace('https://ct.example/', ''), r.notice]), [['hrmos', '募集終了'], ['jobcan', 'ただいま応募を受け付けておりません'], ['restricted', '募集停止中']]);
    assert.equal(readServingMeta(db).job_closed_text, '3');
  } finally { db.close(); }
});

t('the checks before the file takes its name find the table damaged: a count that is not what serving_meta says, a notice of a posting that is not in the file, a notice that the rules do not give, a notice that is missing, a table that is gone', async () => {
  const { out } = await build();
  const damaged = (change) => {
    const path = join(tmp.dir, `damaged-${n++}.sqlite`);
    copyFileSync(out, path);
    const rw = new DatabaseSync(path);
    try { change(rw); } finally { rw.close(); }
    return path;
  };
  const kept = (path) => { const db = open(path); try { return db.prepare('SELECT count(*) AS n FROM jobs').get().n; } finally { db.close(); } };
  const rejects = (path, pattern) => { const db = open(path); try { assert.throws(() => verifyServing(db, kept(path)), pattern); } finally { db.close(); } };
  const good = open(out);
  try { assert.doesNotThrow(() => verifyServing(good, kept(out))); } finally { good.close(); }
  rejects(damaged((rw) => rw.exec("DELETE FROM job_closed_text WHERE final_url LIKE '%hrmos'")), /job_closed_text has 1 rows, serving_meta says 2/);
  rejects(damaged((rw) => rw.exec("INSERT INTO job_closed_text (hojin_bango, final_url, notice) VALUES ('0999000002001', 'https://nowhere.example/', '募集終了'); UPDATE serving_meta SET value = 3 WHERE key = 'job_closed_text'")), /job_closed_text holds notices of postings that are not in the file/);
  rejects(damaged((rw) => rw.exec("INSERT INTO job_closed_text (hojin_bango, final_url, notice) VALUES ('0999000002001', 'https://ct.example/open', '募集終了'); UPDATE serving_meta SET value = 3 WHERE key = 'job_closed_text'")), /job_closed_text is not what the rules say of the texts of the file \(1 differ/);
  rejects(damaged((rw) => rw.exec("UPDATE job_closed_text SET notice = '募集停止中' WHERE final_url LIKE '%hrmos'")), /job_closed_text is not what the rules say of the texts of the file \(1 differ/);
  rejects(damaged((rw) => rw.exec("DELETE FROM job_closed_text WHERE final_url LIKE '%hrmos'; INSERT INTO job_closed_text (hojin_bango, final_url, notice) VALUES ('0999000002001', 'https://ct.example/condition', '募集終了')")), /job_closed_text is not what the rules say of the texts of the file \(2 differ/);
  rejects(damaged((rw) => rw.exec('DROP TABLE job_closed_text')), /serving_meta says 2 rows of job_closed_text, the file has no such table/);
});

t('a main file whose texts have no notice gives an empty table (and the server reads it as a table that is there)', async () => {
  const plain = await makeFixtureDb(join(tmp.dir, 'plain'), { jobs: FIXTURE_JOBS, withIndex: true });
  const out = join(tmp.dir, `out-${n++}`, 'serving.sqlite');
  await buildServing({ source: plain.path, out, log: () => {}, progress: () => {} });
  const db = open(out);
  try {
    assert.equal(rows(db, 'SELECT count(*) AS n FROM job_closed_text')[0].n, 0);
    assert.equal(readServingMeta(db).job_closed_text, '0');
  } finally { db.close(); }
});
