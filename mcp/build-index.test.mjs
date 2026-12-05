// Run: node --test mcp/build-index.test.mjs
// The operator's build of the search index (build-index.mjs) over the made-up database of testdb.mjs: what it writes, what it leaves alone, that a rerun replaces it and a
// failed run does not harm the one that is there, and that what it writes answers like a scan of the folded text.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync, FIXTURE_JOBS, insertFixture, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { BuildStopped, buildIndex } = await import('./build-index.mjs');
const { OVERRIDE } = await import('./node-version.mjs');
const { INDEX_TABLE, fieldsFingerprint, liveFingerprint, readIndexMeta, textFingerprint } = await import('./search-index.mjs');
const { employmentToken, fold, matchExpression } = await import('./fold.mjs');
const { conditionsOf, indexParts } = await import('./fields.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const fx = skip ? null : await makeFixtureDb(tmp.dir, { withVectors: false });
const t = (name, fn) => test(name, { skip }, fn);
// Started as a command, it refuses to run on a Node whose node:sqlite cuts a text at a NUL (node-version.mjs asks a probe, whatever the version), and these tests start it as a child process on
// whatever Node runs them, which may be such a Node. The environment variable is for them; the command does not advertise it (node-version.test.mjs holds that, and the refusal itself).
const asTest = { ...process.env, [OVERRIDE]: '1' };
let copies = 0;
const copyOfFixture = () => { const path = join(tmp.dir, `copy-${copies++}.sqlite`); copyFileSync(fx.path, path); return path; };
const BUILD_INDEX = join(import.meta.dirname, 'build-index.mjs');

// a digest of everything in the database except the tables the index is made of
const digest = (db) => {
  const hash = createHash('sha256');
  const mine = (name) => name.startsWith('jobs_fold_');
  for (const { name, sql } of db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') ORDER BY name").all()) {
    if (mine(name)) continue;
    hash.update(`${name}\n${sql}\n`);
    if (name.startsWith('sqlite_')) continue;
    try { for (const row of db.prepare(`SELECT rowid, * FROM "${name}"`).iterate()) hash.update(JSON.stringify(row, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v))); } catch { /* virtual table without rows to read */ }
  }
  return hash.digest('hex');
};
const ids = (db, expression) => db.prepare(`SELECT rowid AS rid FROM ${INDEX_TABLE} WHERE ${INDEX_TABLE} MATCH ? ORDER BY rowid`).all(expression).map((r) => r.rid);
const term = (text) => { const folded = fold(text); return { folded, word: /^[a-z0-9]{2}$/.test(folded) }; };
// the scan the index must agree with: every term in the title or the text of folded postings; a word stands alone
const scan = (db, terms, { visibleOnly = false, companies, sources } = {}) => db.prepare('SELECT rowid AS rid, hojin_bango, source, title, text, ai_restricted FROM jobs ORDER BY rowid').all()
  .filter((r) => (!visibleOnly || r.ai_restricted === 0) && (!companies || companies.includes(r.hojin_bango)) && (!sources || sources.includes(r.source)))
  .filter((r) => terms.every(({ folded, word }) => [fold(r.title), fold(r.text)].some((hay) => (word ? new RegExp(`(?<![a-z0-9])${folded}(?![a-z0-9])`).test(hay) : hay.includes(folded)))))
  .map((r) => r.rid);

t('the build writes the index and its description next to the postings, and says what it did', async () => {
  const db = new DatabaseSync(copyOfFixture());
  assert.equal(readIndexMeta(db), null, 'there is none yet');
  const done = await buildIndex(db, {});
  const meta = readIndexMeta(db);
  const live = liveFingerprint(db);
  const visible = db.prepare('SELECT count(*) n FROM jobs WHERE ai_restricted = 0').get().n;
  assert.equal(meta.status, 'complete');
  assert.equal(meta.format, '3', 'format 3 has the tokens of job_fields; an index of format 2 (or 1) is not used');
  assert.equal(meta.fold, 'nfkc+signs+lower');
  assert.equal(meta.fields, 'none', 'the fixture has no table job_fields, and the description says so');
  assert.equal(Number(meta.jobs), FIXTURE_JOBS.length);
  assert.equal(Number(meta.max_rowid), FIXTURE_JOBS.length);
  assert.equal(Number(meta.visible), visible);
  assert.ok(visible < FIXTURE_JOBS.length, 'the fixture has restricted postings, or the count above proves nothing');
  assert.match(meta.keys, /^[0-9a-f]{8}$/);
  assert.match(meta.flags, /^[0-9a-f]{8}$/);
  assert.match(meta.texts, /^[0-9a-f]{8}$/);
  assert.match(meta.srcs, /^[0-9a-f]{8}$/);
  assert.equal(meta.srcs, live.srcs);
  assert.equal(meta.texts, textFingerprint(db), 'the texts: what the full-text index of the postings counted in every posting, which it keeps up to date as postings change');
  assert.deepEqual({ keys: meta.keys, flags: meta.flags, visible: Number(meta.visible), jobs: Number(meta.jobs), max_rowid: Number(meta.max_rowid) },
    { keys: live.keys, flags: live.flags, visible: live.visible, jobs: live.jobs, max_rowid: live.maxRowid }, 'what the file says about itself now is what the description says');
  assert.equal(meta.unicode, process.versions.unicode);
  assert.match(meta.built_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(done.postings, FIXTURE_JOBS.length);
  assert.ok(done.chars > 20000 && done.seconds >= 0 && done.bytes > 0, JSON.stringify(done));
  assert.equal(db.prepare(`SELECT count(*) n FROM ${INDEX_TABLE}_docsize`).get().n, FIXTURE_JOBS.length, 'every posting is in it');
  db.close();
});

t('the fingerprint of the postings changes when a posting is added, removed or replaced, when the numbering changes, and when the flag of one posting is set while that of another is cleared', async () => {
  const db = new DatabaseSync(copyOfFixture());
  const base = liveFingerprint(db);
  assert.deepEqual(liveFingerprint(db), base, 'it is a function of the file');
  const changed = (change) => { const rw = new DatabaseSync(copyOfFixture()); change(rw); const f = liveFingerprint(rw); rw.close(); return f; };
  const insert = "INSERT INTO jobs (hojin_bango, url, final_url, source, title, text, ai_restricted) VALUES ('0999000002001', 'https://n.example/1', 'https://n.example/1', 'hrmos', 'x', 'y', 0)";
  assert.notEqual(changed((rw) => rw.prepare(insert).run()).keys, base.keys);
  assert.notEqual(changed((rw) => rw.prepare('DELETE FROM jobs WHERE rowid = 5').run()).keys, base.keys);
  assert.notEqual(changed((rw) => { rw.prepare('DELETE FROM jobs WHERE rowid = 31').run(); rw.prepare(insert).run(); }).keys, base.keys, 'one posting replaced by another: same count, same last rowid');
  assert.notEqual(changed((rw) => rw.prepare("UPDATE jobs SET final_url = final_url || 'x' WHERE rowid = 4").run()).keys, base.keys);
  assert.equal(changed((rw) => rw.prepare("UPDATE jobs SET text = 'edited' WHERE rowid = 4").run()).keys, base.keys, 'a text is not part of the keys');
  const source = changed((rw) => rw.prepare("UPDATE jobs SET source = 'workday' WHERE rowid = 1").run());
  assert.notEqual(source.srcs, base.srcs, 'a source changed');
  assert.equal(source.keys, base.keys, 'and the keys did not');
  assert.equal(changed((rw) => rw.prepare("UPDATE jobs SET text = 'edited' WHERE rowid = 4").run()).srcs, base.srcs);
  const flags = changed((rw) => { rw.prepare('UPDATE jobs SET ai_restricted = 1 WHERE rowid = 1').run(); rw.prepare('UPDATE jobs SET ai_restricted = 0 WHERE rowid = 10').run(); });
  assert.equal(flags.visible, base.visible, 'as many visible postings as before');
  assert.notEqual(flags.flags, base.flags);
  assert.equal(flags.keys, base.keys);
  assert.notEqual(changed((rw) => rw.prepare('UPDATE jobs SET ai_restricted = NULL WHERE rowid = 1').run()).flags, base.flags, 'no verdict is not 0');
  db.close();
});

// A copy of the fixture with the table job_fields: the types of some postings (by their index in FIXTURE_JOBS), the others unspecified.
const FIELD_TYPES = new Map([[0, ['regular']], [1, ['part_time']], [2, ['regular', 'part_time']], [3, ['contract']], [4, ['regular', 'contract']], [5, ['regular']], [14, ['part_time']], [15, ['regular']], [16, ['intern']], [18, ['dispatch', 'outsourcing']], [20, ['other']], [24, ['part_time']]]);
const fieldsFixture = skip ? null : await makeFixtureDb(join(tmp.dir, 'with-fields'), { withVectors: false, fields: Object.fromEntries([...FIELD_TYPES].map(([n, types]) => [FIXTURE_JOBS[n][1], types])) });
const copyWithFields = () => { const path = join(tmp.dir, `copy-${copies++}.sqlite`); copyFileSync(fieldsFixture.path, path); return path; };
// what the table says about each posting, read independently of the code under test: rowid -> {types, only}
const tableOf = (db) => new Map(db.prepare('SELECT j.rowid AS rid, f.employment_types AS types, f.part_time_only AS only FROM jobs j JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url').all()
  .map((r) => [r.rid, { types: JSON.parse(r.types), only: r.only === 1 }]));

t('the fingerprint of the fields changes with the employment types and the part-time-only mark of any posting, not with the evidence, and is \'none\' for a file without the table', async () => {
  const db = new DatabaseSync(copyWithFields());
  const base = fieldsFingerprint(db);
  assert.match(base, /^[0-9a-f]{8}$/);
  assert.equal(fieldsFingerprint(db), base, 'it is a function of the file');
  const changed = (sql) => { const rw = new DatabaseSync(copyWithFields()); rw.exec(sql); const f = fieldsFingerprint(rw); rw.close(); return f; };
  const row = "WHERE final_url = 'https://example.test/jobs/1'";
  assert.notEqual(changed(`UPDATE job_fields SET employment_types = '["contract"]' ${row}`), base, 'other types');
  assert.notEqual(changed(`UPDATE job_fields SET part_time_only = 1 ${row}`), base, 'the mark');
  assert.notEqual(changed(`DELETE FROM job_fields ${row}`), base, 'a row gone');
  assert.notEqual(changed("INSERT INTO job_fields (hojin_bango, final_url, employment_types, part_time_only) VALUES ('1', 'https://n.example/1', '[]', 0)"), base, 'a row more');
  assert.equal(changed(`UPDATE job_fields SET employment_evidence = 'another line', employment_source = 'text' ${row}`), base, 'where it came from is none of the index\'s business');
  const bare = new DatabaseSync(copyOfFixture());
  assert.equal(fieldsFingerprint(bare), 'none');
  bare.exec('CREATE TABLE job_fields (hojin_bango TEXT, final_url TEXT)');
  assert.equal(fieldsFingerprint(bare), 'none', 'a table without the columns the server reads is none as well');
  bare.close();
  db.close();
});

t('over a file with job_fields the build writes a token for every employment type a posting offers and one for the postings that offer nothing but part-time work, and says what the table was', async () => {
  const db = new DatabaseSync(copyWithFields());
  await buildIndex(db, {});
  const meta = readIndexMeta(db);
  assert.equal(meta.fields, fieldsFingerprint(db));
  const table = tableOf(db);
  assert.equal(table.size, FIXTURE_JOBS.length, 'the fixture table covers every posting, as the real one does');
  const where = (test) => [...table].filter(([, f]) => test(f)).map(([rid]) => rid).sort((a, b) => a - b);
  assert.deepEqual(ids(db, '"mt"'), where((f) => f.only), 'mt: part-time only');
  assert.deepEqual(where((f) => f.only), [2, 15, 25], 'the postings 1, 14 and 24 of the fixture (counting from 0)');
  for (const type of ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other']) {
    assert.deepEqual(ids(db, `"${employmentToken(type)}"`), where((f) => f.types.includes(type)), type);
  }
  assert.deepEqual(ids(db, `"${employmentToken('regular')}" AND "${employmentToken('part_time')}"`), [3], 'a posting that offers two types has both tokens');
  assert.deepEqual(db.prepare(`SELECT count(*) n FROM ${INDEX_TABLE}_docsize`).get().n, FIXTURE_JOBS.length);
  db.close();
});

t('the index agrees with the table: every combination of terms, the part-time-only mark and employment types finds what a scan of the table finds', async () => {
  const db = new DatabaseSync(copyWithFields());
  await buildIndex(db, {});
  const table = tableOf(db);
  const jobs = db.prepare('SELECT rowid AS rid, title, text FROM jobs ORDER BY rowid').all();
  const hits = (terms) => jobs.filter((r) => terms.every(({ folded, word }) => [fold(r.title), fold(r.text)].some((hay) => (word ? new RegExp(`(?<![a-z0-9])${folded}(?![a-z0-9])`).test(hay) : hay.includes(folded))))).map((r) => r.rid);
  const same = (words, { hide = false, employment } = {}) => {
    const terms = words.map(term);
    const expected = hits(terms).filter((rid) => (!hide || !table.get(rid).only) && (!employment || employment.some((type) => table.get(rid).types.includes(type))));
    const got = ids(db, matchExpression(terms, indexParts(conditionsOf({ hidePartTimeOnly: hide, employment }))));
    assert.deepEqual(got, expected, JSON.stringify({ words, hide, employment }));
    return got;
  };
  assert.ok(same(['経理']).length >= 4);
  const kept = same(['経理'], { hide: true });
  assert.ok(kept.length < same(['経理']).length, 'hiding takes something away, or this proves nothing');
  same(['経理'], { employment: ['regular'] });
  same(['経理'], { employment: ['part_time'] });
  same(['経理'], { employment: ['part_time'], hide: true });
  same(['経理'], { employment: ['regular', 'contract'], hide: true });
  same(['エンジニア'], { employment: ['intern', 'dispatch', 'other'] });
  same(['エンジニア', '東京'], { employment: ['regular'], hide: true });
  same(['ai'], { hide: true });
  same(['ぬるぽ'], { hide: true });
  for (const type of ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other']) same(['担当'], { employment: [type] });
  db.close();
});

t('a posting that has no row in job_fields is indexed all the same, with no token of the kind', async () => {
  const db = new DatabaseSync(copyWithFields());
  db.prepare('DELETE FROM job_fields WHERE final_url IN (?, ?)').run(FIXTURE_JOBS[0][1], FIXTURE_JOBS[1][1]);
  await buildIndex(db, {});
  assert.equal(db.prepare(`SELECT count(*) n FROM ${INDEX_TABLE}_docsize`).get().n, FIXTURE_JOBS.length, 'every posting is in the index');
  assert.ok(ids(db, matchExpression([term('経理')])).includes(1), 'and found by its words');
  assert.ok(!ids(db, `"${employmentToken('regular')}"`).includes(1), 'but not by a type');
  assert.ok(!ids(db, '"mt"').includes(2));
  assert.equal(readIndexMeta(db).fields, fieldsFingerprint(db));
  db.close();
});

t('the fixture without the table and the fixture with it differ only in the tokens of the fields: the postings are found alike', async () => {
  const [plain, withFields] = [new DatabaseSync(copyOfFixture()), new DatabaseSync(copyWithFields())];
  await buildIndex(plain, {});
  await buildIndex(withFields, {});
  for (const word of ['経理', 'エンジニア', 'ai', '溶接']) assert.deepEqual(ids(plain, matchExpression([term(word)])), ids(withFields, matchExpression([term(word)])), word);
  assert.deepEqual(ids(plain, '"mt"'), [], 'no table, no tokens');
  plain.close(); withFields.close();
});

t('the fingerprint of the texts changes when a text or a title is edited, and is absent (and no obstacle) when the file has no full-text index of the postings to ask', async () => {
  const edit = (sql) => { const rw = new DatabaseSync(copyOfFixture()); rw.exec(sql); const f = textFingerprint(rw); rw.close(); return f; };
  const db = new DatabaseSync(copyOfFixture());
  const base = textFingerprint(db);
  assert.match(base, /^[0-9a-f]{8}$/);
  assert.equal(textFingerprint(db), base);
  assert.notEqual(edit("UPDATE jobs SET text = text || 'ご応募をお待ちしております。' WHERE rowid = 5"), base);
  assert.notEqual(edit("UPDATE jobs SET title = title || 'x' WHERE rowid = 6"), base);
  assert.equal(edit('UPDATE jobs SET ai_restricted = 1 WHERE rowid = 1'), base, 'a flag is not a text');
  db.exec('DROP TRIGGER jobs_fts_ai; DROP TRIGGER jobs_fts_ad; DROP TRIGGER jobs_fts_au; DROP TABLE jobs_fts');
  assert.equal(textFingerprint(db), null);
  await buildIndex(db, {});
  assert.equal(readIndexMeta(db).texts, 'none', 'built all the same, and says there was nothing to fingerprint');
  db.close();
});

t('nothing but the index tables is written: postings, the full-text index of the postings, vectors and companies are as they were', async () => {
  const db = new DatabaseSync(copyOfFixture());
  const before = digest(db);
  await buildIndex(db, {});
  assert.equal(digest(db), before);
  await buildIndex(db, {});
  assert.equal(digest(db), before, 'also after a rerun');
  db.close();
});

t('the index agrees with a scan of folded text: single terms in every width, two-character terms, words, phrases, several terms, and the three filters', async () => {
  const db = new DatabaseSync(copyOfFixture());
  await buildIndex(db, {});
  const same = (terms, filters = {}) => assert.deepEqual(ids(db, matchExpression(terms, filters)), scan(db, terms, filters), JSON.stringify([terms.map((x) => x.folded), filters]));
  for (const text of ['経理', '営業', '溶接', '検査', 'エンジニア', '月次決算', '３年以上の企業経験', '100%', '100％', '18:00', '18：00', 'ｺﾝｻﾙﾀﾝﾄ', 'コンサルタント', 'ガイド', 'ｶﾞｲﾄﾞ', 'ハード', 'ハート',
    '終了', 'qa', 'AI', 'ＡＩ', 'ai', 'it', 'pt', 'ac', 'oj', 'ojt', 'b5', 'python', 'email', 'data engineer', '3階', 'ＯＪＴ', '株式会社', '(株)', 'ぬるぽ', '圧力容器', 'end-of-long-text']) same([term(text)]);
  same([term('経理'), term('東京')]);
  same([term('月次決算'), term('ai')]);
  same([term('ai'), term('python')]);
  same([term('ぬるぽ'), term('経理')]);
  same([term('エンジニア')], { visibleOnly: true });
  same([term('経理')], { visibleOnly: true });
  same([term('ai')], { visibleOnly: true });
  same([term('エンジニア')], { companies: ['0999000002004'] });
  same([term('エンジニア')], { companies: ['0999000002004', '0999000002003'] });
  same([term('経理')], { sources: ['hrmos'] });
  same([term('経理')], { sources: ['hrmos', 'engage'], companies: ['0999000002001', '0999000002004'], visibleOnly: true });
  assert.ok(ids(db, matchExpression([term('経理')])).length >= 5, 'the checks above find something');
  db.close();
});

t('a rerun replaces the index: postings added, changed and removed since are reflected, and no scratch table is left', async () => {
  const db = new DatabaseSync(copyOfFixture());
  await buildIndex(db, {});
  const first = readIndexMeta(db);
  assert.deepEqual(ids(db, matchExpression([term('ぬるぽ')])), []);
  db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, source, page_type, title, text, ai_restricted) VALUES ('0999000002001', 'https://new.example/1', 'https://new.example/1', 'hrmos', 'jd', 'ぬるぽ担当', '新しい求人', 0)").run();
  db.prepare("UPDATE jobs SET text = '塗装の求人です' WHERE rowid = 2").run();
  db.prepare('DELETE FROM jobs WHERE rowid = 3').run();
  await buildIndex(db, {});
  const second = readIndexMeta(db);
  assert.equal(Number(second.jobs), Number(first.jobs));
  assert.deepEqual(ids(db, matchExpression([term('ぬるぽ')])), [FIXTURE_JOBS.length + 1]);
  assert.ok(!ids(db, matchExpression([term('溶接')])).includes(2), 'the changed text is what is indexed');
  assert.ok(ids(db, matchExpression([term('塗装')])).includes(2));
  assert.ok(!ids(db, matchExpression([term('法人営業')])).includes(3), 'a posting that is gone is gone');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold_fts_next%'").all(), []);
  db.close();
});

t('a build that stops halfway leaves the index that was there untouched and working; the next build finishes the job and cleans up', async () => {
  const db = new DatabaseSync(copyOfFixture());
  await buildIndex(db, {});
  const before = readIndexMeta(db);
  assert.ok(ids(db, matchExpression([term('経理')])).includes(1));
  db.prepare("UPDATE jobs SET title = '総務スタッフ', text = 'ぬるぽ' WHERE rowid = 1").run(); // posting 1 no longer says 経理
  await assert.rejects(buildIndex(db, { batch: 5, progress: ({ done }) => { if (done >= 10) throw new Error('power cut'); } }), /power cut/);
  assert.deepEqual(readIndexMeta(db), before, 'the description is the old one');
  assert.ok(ids(db, matchExpression([term('経理')])).includes(1), 'the index is the old one');
  assert.deepEqual(ids(db, matchExpression([term('ぬるぽ')])), []);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold_fts_next%'").all(), [], 'what the failed build wrote is gone');
  // a build that was killed (no chance to clean up) leaves its scratch table behind, rows and all; the next build starts from nothing
  db.exec("CREATE VIRTUAL TABLE jobs_fold_fts_next USING fts5(title, text, meta, content='', tokenize='ascii', detail=full)");
  db.prepare('INSERT INTO jobs_fold_fts_next (rowid, title, text, meta) VALUES (999, ?, ?, ?)').run('', 'wnullpo', '');
  await buildIndex(db, { batch: 5 });
  assert.deepEqual(ids(db, matchExpression([term('ぬるぽ')])), [1]);
  assert.ok(!ids(db, matchExpression([term('経理')])).includes(1));
  assert.equal(db.prepare(`SELECT count(*) n FROM ${INDEX_TABLE}_docsize`).get().n, FIXTURE_JOBS.length, 'nothing of the leftover is in the new index');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold_fts_next%'").all(), []);
  db.close();
});

t('limit indexes the first postings only and says so; progress is reported once for every batch', async () => {
  const db = new DatabaseSync(copyOfFixture());
  const seen = [];
  const done = await buildIndex(db, { limit: 12, batch: 5, progress: (p) => seen.push(p.done) });
  assert.equal(done.postings, 12);
  assert.deepEqual(seen, [5, 10, 12]);
  const meta = readIndexMeta(db);
  assert.equal(meta.limit, '12');
  assert.equal(Number(meta.jobs), 12);
  assert.equal(ids(db, matchExpression([term('エンジニア')])).every((rid) => rid <= 12), true);
  db.close();
});

t('a build that is told to stop rolls back, drops what it made and leaves the index that was there as it was, with no journal', async () => {
  const path = copyOfFixture();
  const db = new DatabaseSync(path);
  await buildIndex(db, {});
  const before = readIndexMeta(db);
  const answer = ids(db, matchExpression([term('経理')]));
  db.prepare("UPDATE jobs SET text = 'ぬるぽ' WHERE rowid = 1").run();
  for (const stopAt of [1, 3, 8, 9]) { // asked after the first batch, after the third, before the merge (the 8th: 7 batches of 5), and before the swap, when the merge is done
    let asked = 0;
    const seen = [];
    await assert.rejects(buildIndex(db, { batch: 5, progress: ({ done }) => seen.push(done), shouldStop: () => ++asked >= stopAt }), (e) => e instanceof BuildStopped && /stopped/.test(e.message), `stop at ${stopAt}`);
    assert.deepEqual(readIndexMeta(db), before, 'the description is the old one');
    assert.deepEqual(ids(db, matchExpression([term('経理')])), answer, 'the index is the old one');
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold_fts_next%'").all(), [], 'what the build made is gone');
    assert.equal(existsSync(`${path}-journal`), false, 'and no journal is left');
    db.exec('BEGIN'); db.exec('ROLLBACK'); // no transaction is open
  }
  await buildIndex(db, { batch: 5 }); // and the next build is whole
  assert.deepEqual(ids(db, matchExpression([term('ぬるぽ')])), [1]);
  db.close();
});

t('limit never replaces a complete index: it is refused and the index stays as it was; an index that covers only some postings may be replaced by any other', async () => {
  const db = new DatabaseSync(copyOfFixture());
  await buildIndex(db, {});
  const before = readIndexMeta(db);
  const answer = ids(db, matchExpression([term('経理')]));
  await assert.rejects(buildIndex(db, { limit: 5 }), /complete search index.*copy/);
  assert.deepEqual(readIndexMeta(db), before, 'the description is the one of the complete index');
  assert.deepEqual(ids(db, matchExpression([term('経理')])), answer, 'and so is the index');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold_fts_next%'").all(), [], 'nothing is left of the refused build');
  db.close();
  const other = new DatabaseSync(copyOfFixture());
  await buildIndex(other, { limit: 5 }); // none there yet: a test index may be made
  await buildIndex(other, { limit: 8 }); // a test index is replaced by another
  assert.equal(readIndexMeta(other).limit, '8');
  await buildIndex(other, {}); // and by a complete one
  assert.equal(readIndexMeta(other).limit, undefined);
  assert.equal(Number(readIndexMeta(other).jobs), FIXTURE_JOBS.length);
  other.close();
});

// a file of `size` postings, enough to take a while to index, so that a signal can arrive in the middle
const bigFileOf = (size) => {
  const path = join(tmp.dir, `big-${size}.sqlite`);
  if (existsSync(path)) return path;
  const db = new DatabaseSync(path);
  const jobs = Array.from({ length: size }, (_, n) => ['0999000002001', `https://big.example/${n}`, 'hrmos', `求人${n}`, '東京都', '正社員', null, `${'募集要項。経験者歓迎。勤務地は東京。'.repeat(40)}番号${n}\n`]);
  insertFixture(db, { jobs });
  db.close();
  return path;
};
const bigFile = skip ? null : bigFileOf(4000);

// The command on a copy of a file of `size` postings, sent `signal` once its first line of progress is out (the handlers are in place by then). over: the build was done before the signal came,
// which a machine fast enough for the file does.
const interrupted = async (signal, size) => {
  const path = join(tmp.dir, `${signal}-${size}.sqlite`);
  copyFileSync(bigFileOf(size), path);
  const child = spawn(process.execPath, [BUILD_INDEX, '--db', path, '--batch', '50'], { stdio: ['ignore', 'pipe', 'pipe'], env: asTest });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const started = new Promise((resolve) => child.stderr.on('data', (chunk) => { stderr += chunk; if (/indexing \d+\/\d+/.test(stderr)) resolve(); }));
  const closed = new Promise((resolve) => child.on('close', (status, name) => resolve({ status, name })));
  await Promise.race([started, closed]);
  child.kill(signal);
  const { status, name } = await closed;
  return { path, status, name, stderr, over: /^indexed \d+ postings/m.test(stdout) };
};

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  t(`${signal} in the middle of a build undoes it: the table it was writing is dropped, no journal is left, the lock is released, the file is as it was, and the exit code is ${code}`, async () => {
    // what is tested is a build that the signal finds running: when the build was over first, the same again on a file four times bigger, at most twice, so that no machine is too fast for it
    let size = 4000, run = await interrupted(signal, size);
    for (let more = 0; run.over && more < 2; more++) run = await interrupted(signal, (size *= 4));
    const { path, status, name, stderr } = run;
    assert.deepEqual({ status, name }, { status: code, name: null }, stderr);
    assert.match(stderr, new RegExp(`${signal}: stopping`));
    assert.match(stderr, /stopped/);
    assert.equal(existsSync(`${path}-journal`), false, 'no journal');
    assert.equal(existsSync(`${path}.index.lock`), false, 'the lock is released');
    const db = new DatabaseSync(path, { readOnly: true }); // a reader can open the file at once
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fold%'").all(), [], 'nothing of the index is in the file');
    assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n, size);
    db.close();
    const again = spawnSync(process.execPath, [BUILD_INDEX, '--db', path, '--quiet'], { encoding: 'utf8', env: asTest });
    assert.equal(again.status, 0, again.stderr); // and the file can be built at once
  });
}

t('the first signal asks the build to stop, the second quits at once', async () => {
  const { EventEmitter } = await import('node:events');
  const { main } = await import('./build-index.mjs');
  const path = join(tmp.dir, 'twice.sqlite');
  copyFileSync(bigFile, path);
  const signals = new EventEmitter();
  const lines = [], exits = [];
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  const done = main(['--db', path, '--batch', '50'], { log: () => {}, err: (line) => { lines.push(line); if (/^indexing/.test(line)) started(); }, signals, exit: (code) => exits.push(code) });
  await running;
  signals.emit('SIGTERM');
  assert.deepEqual(exits, [], 'the first signal does not quit');
  assert.ok(lines.some((line) => /SIGTERM: stopping/.test(line)));
  signals.emit('SIGTERM');
  assert.deepEqual(exits, [143], 'the second does, with the code of the signal');
  assert.equal(await done, 143, 'the first one is still carried out: the build stops and undoes itself');
  assert.equal(signals.listenerCount('SIGTERM'), 0, 'the handlers are removed');
  assert.equal(signals.listenerCount('SIGINT'), 0);
});

t('a database without postings is refused, and the tables of one that an older loader of the operator made are named', async () => {
  const empty = new DatabaseSync(join(tmp.dir, 'empty.sqlite'));
  await assert.rejects(buildIndex(empty, {}), /no table jobs/);
  empty.exec('CREATE TABLE jobs (hojin_bango TEXT, final_url TEXT, title TEXT, text TEXT)');
  await assert.rejects(buildIndex(empty, {}), /no column .*ai_restricted/);
  empty.close();
});

t('the command line: --db, a summary with the size and the time, and a usage error for what it cannot do', async () => {
  const path = copyOfFixture();
  const run = (...args) => spawnSync(process.execPath, [BUILD_INDEX, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, [OVERRIDE]: '1' } });
  const ok = run('--db', path, '--quiet');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`${FIXTURE_JOBS.length} postings`));
  assert.match(ok.stdout, /MB/);
  assert.match(ok.stdout, /\d+(\.\d+)? s/);
  const db = new DatabaseSync(path, { readOnly: true });
  assert.equal(readIndexMeta(db).status, 'complete');
  db.close();
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--db/);
  const refused = run('--db', path, '--limit', '5', '--quiet');
  assert.equal(refused.status, 2, 'this file has a complete index');
  assert.match(refused.stderr, /complete search index/);
  assert.match(refused.stderr, /copy of the file/);
  const dbAfter = new DatabaseSync(path, { readOnly: true });
  assert.equal(readIndexMeta(dbAfter).limit, undefined, 'the complete index is still the one in the file');
  dbAfter.close();
  for (const bad of [[], ['--db'], ['--db', join(tmp.dir, 'absent.sqlite')], ['--db', path, '--nope'], ['--db', path, '--limit', 'x']]) {
    const r = run(...bad);
    assert.equal(r.status, 2, `${bad.join(' ')} -> ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /build-index|--db|limit|cannot open|unknown|option/i);
  }
});
