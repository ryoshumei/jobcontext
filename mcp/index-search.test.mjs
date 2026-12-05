// Run: node --test mcp/index-search.test.mjs
// search_jobs over the search index (build-index.mjs), at the tool-handler boundary: when the server uses the index and when it does not (and says so), and what only the
// index can do: a term in any width finds a posting in any width, a mix of widths inside one word included, and the other forms Japanese pages write the same thing in.
// The searches every test of tools.test.mjs and search.test.mjs makes run over the index as well (harness.mjs); this file is about the index itself.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createJobFieldsTable, employmentUpsert } from '../fields/db.mjs';
import { DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { openService } = await import('./service.mjs');
const { jobId } = await import('./ids.mjs');
const { buildIndex } = await import('./build-index.mjs');
const tmp = tempDir();
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const opened = [];
after(() => { for (const s of opened) s.close(); });
const open = async (path, settings = {}, deps = {}) => {
  const logs = [];
  // no cap on the results of one company: these tests are about how postings are found (collapse.test.mjs is about the caps)
  const service = await openService({ db: path, searchPerCompany: 0, matchPerCompany: 0, ...settings }, { embedder: null, log: (m) => logs.push(m), ...deps });
  opened.push(service);
  return Object.assign(service, { logs });
};
const call = async (service, args, name = 'search_jobs') => JSON.parse((await service.tools[name].handler(args)).content[0].text);
const titles = (found) => found.results.map((r) => r.title);
let n = 0;
const fresh = async (options = {}) => (await makeFixtureDb(join(tmp.dir, `db-${n++}`), { withVectors: false, ...options })).path;

// Postings that say the same thing in different forms (the 法人番号 and source of a company in testdb.mjs)
const VOICED = String.fromCodePoint(0x3099); // the combining voiced mark: ウ + it is ヴ
const WAVE = String.fromCodePoint(0x301c), EN_DASH = String.fromCodePoint(0x2013);
const FORMS = [
  ['勤務時間A', '勤務時間は10:00～19:00です。休憩は12：00〜13：00。'],
  ['勤務時間B', '勤務時間は１０：００~１９：００です。'],
  ['勤務時間C', '勤務時間は10:00-19:00です。'],
  ['ｄＸ推進', '【ｄXコンサルティング】の求人です。'],
  ['ハードウェア開発', 'ﾊｰﾄﾞｳｪｱの設計。ｶｰﾄﾞ決済端末の開発。'],
  ['ハートフル接客', 'ハートのこもった接客。カートの管理。'],
  ['架空食品', '架空食品㈱　関西工場。①日本、②米国で勤務。'],
  ['架空食品2', '架空食品（株）関西工場。1日本は誤り。'],
  ['音楽講師', `ウ${VOICED}ァイオリンの講師。ｳﾞｧｲｵﾘﾝ教室も。`],
  ['Kubernetes運用', 'ＫＵＢＥＲＮＥＴＥＳで運用。Kubernetes経験、ｋｕｂｅｒｎｅｔｅｓ歓迎。'],
  ['長い前置き', `${'㈱'.repeat(100)}${'あ'.repeat(300)}目的のキーワード登場。${'い'.repeat(300)}`], // folded, each ㈱ is three characters: the term is 200 characters further in than it is in the text
  ['勤務時間D', `勤務時間は10:00${String.fromCodePoint(0x2013)}19:00（休憩あり）。`], // an en dash
  ['シフト', `シフトは9:00${String.fromCodePoint(0x2014)}17:00または9:00${String.fromCodePoint(0x2212)}17:00です。`], // an em dash, a minus sign
  ['コンピュータ', 'コンピュータの保守。'], // the long vowel mark ー is not a dash
  ['勤務時間E', `勤務時間は10:00${String.fromCodePoint(0x301c)}19:00です。`], // the wave dash U+301C
].map(([title, text], k) => ['0999000002001', `https://forms.example/${k}`, 'hrmos', title, null, null, null, `${text}\n`]);
const formsDb = await (async () => (await makeFixtureDb(join(tmp.dir, 'forms'), { withVectors: false, withIndex: true, jobs: [...FIXTURE_JOBS, ...FORMS] })).path)();
const formId = (k) => jobId('0999000002001', `https://forms.example/${k}`);

t('a file with the index in it is searched through the index, and the server says so; a file without one is searched the old way, and the notice names the command that makes it', async () => {
  const withIndex = await open(await fresh({ withIndex: true }));
  assert.equal(withIndex.search.mode, 'index');
  assert.match(withIndex.logs.join('\n'), /search index: using it \(31 postings, built \d{4}-\d{2}-\d{2}/);
  assert.ok(!withIndex.logs.some((l) => /not used/.test(l)));

  const path = await fresh();
  const without = await open(path);
  assert.equal(without.search.mode, 'legacy');
  assert.match(without.logs.join('\n'), /search index: not used \(the file has none\)/);
  assert.match(without.logs.join('\n'), /node mcp\/build-index\.mjs --db /);
  assert.match(without.logs.join('\n'), /slower/);
  assert.ok((await call(without, { query: '経理' })).results.length > 0, 'it works all the same');
});

t('an index that does not fit the postings is not used and the notice says how: other postings, other flags, an unfinished or foreign build, a partial one', async () => {
  const changes = [
    ['postings were added', (db) => db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, source, title, text, ai_restricted) VALUES ('0999000002001', 'https://n.example/1', 'https://n.example/1', 'hrmos', 'x', 'y', 0)").run(), /31 postings.*32|32.*31/],
    ['a posting was removed', (db) => db.prepare('DELETE FROM jobs WHERE rowid = 31').run(), /31 postings.*30|30.*31/],
    ['the last posting is another one (the same number of postings, the same last rowid)', (db) => { db.prepare('DELETE FROM jobs WHERE rowid = 31').run(); db.prepare("INSERT INTO jobs (hojin_bango, url, final_url, source, title, text, ai_restricted) VALUES ('0999000002001', 'https://n.example/1', 'https://n.example/1', 'hrmos', 'x', 'y', 0)").run(); }, /postings changed/],
    ['a source changed', (db) => db.prepare("UPDATE jobs SET source = 'workday' WHERE rowid = 1").run(), /sources changed/],
    ['a flag changed', (db) => db.prepare('UPDATE jobs SET ai_restricted = 1 WHERE rowid = 1').run(), /ai_restricted/],
    ['the flag of one posting was set and that of another cleared (the same number of visible postings)', (db) => { db.prepare('UPDATE jobs SET ai_restricted = 1 WHERE rowid = 1').run(); db.prepare('UPDATE jobs SET ai_restricted = 0 WHERE rowid = 10').run(); }, /ai_restricted/],
    ['a text was edited', (db) => db.prepare("UPDATE jobs SET text = text || 'ご応募をお待ちしております。' WHERE rowid = 5").run(), /texts changed/],
    ['it was built before the wave dash and the dashes were folded (format 1)', (db) => db.prepare("UPDATE jobs_fold_meta SET value = '1' WHERE key = 'format'").run(), /version/],
    ['the build was not finished', (db) => db.prepare("UPDATE jobs_fold_meta SET value = 'building' WHERE key = 'status'").run(), /not finished/],
    ['another version made it', (db) => db.prepare("UPDATE jobs_fold_meta SET value = '99' WHERE key = 'format'").run(), /version/],
    ['it covers the first postings only', (db) => db.prepare("INSERT INTO jobs_fold_meta (key, value) VALUES ('limit', '12')").run(), /first 12/],
    ['the table is gone', (db) => db.exec('DROP TABLE jobs_fold_fts'), /no table/],
  ];
  for (const [what, change, reason] of changes) {
    const path = await fresh({ withIndex: true });
    const db = new DatabaseSync(path);
    change(db);
    db.close();
    const service = await open(path);
    assert.equal(service.search.mode, 'legacy', what);
    assert.match(service.logs.join('\n'), /search index: not used/, what);
    assert.match(service.logs.join('\n'), reason, what);
    assert.match(service.logs.join('\n'), /build-index\.mjs --db/, what);
    assert.ok((await call(service, { query: 'エンジニア' })).results.length > 0, `${what}: the server still searches`);
  }
});

t('an index that does not fit the table job_fields is not used either: the table was added, changed or dropped since the index was built', async () => {
  const types = { [FIXTURE_JOBS[0][1]]: ['regular'], [FIXTURE_JOBS[1][1]]: ['part_time'], [FIXTURE_JOBS[2][1]]: ['regular', 'part_time'] };
  const cases = [
    ['the table was added after the index was built', {}, (db) => { createJobFieldsTable(db); employmentUpsert(db).run(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1], '["regular"]', 'raw', 'x', 0); }, /job_fields was added/],
    ['a posting became part-time only (job_fields was written again)', { fields: types }, (db) => db.prepare('UPDATE job_fields SET part_time_only = 1 WHERE final_url = ?').run(FIXTURE_JOBS[0][1]), /employment types changed.*the field build/],
    ['a posting offers another type', { fields: types }, (db) => db.prepare(`UPDATE job_fields SET employment_types = '["contract"]' WHERE final_url = ?`).run(FIXTURE_JOBS[0][1]), /employment types changed/],
    ['a row is gone', { fields: types }, (db) => db.prepare('DELETE FROM job_fields WHERE final_url = ?').run(FIXTURE_JOBS[1][1]), /employment types changed/],
    ['the table is gone', { fields: types }, (db) => db.exec('DROP TABLE job_fields'), /job_fields is gone/],
  ];
  for (const [what, options, change, reason] of cases) {
    const path = await fresh({ withIndex: true, ...options });
    const db = new DatabaseSync(path);
    change(db);
    db.close();
    const service = await open(path);
    assert.equal(service.search.mode, 'legacy', what);
    assert.match(service.logs.join('\n'), reason, what);
    assert.match(service.logs.join('\n'), /build-index\.mjs --db/, what);
    assert.ok((await call(service, { query: 'エンジニア' })).results.length > 0, `${what}: the server still searches`);
  }
  const fits = await open(await fresh({ withIndex: true, fields: types }));
  assert.equal(fits.search.mode, 'index', 'and an index built over the table as it is now is used');
  const evidence = await fresh({ withIndex: true, fields: types });
  const rw = new DatabaseSync(evidence);
  rw.prepare("UPDATE job_fields SET employment_evidence = 'another line', employment_source = 'text'").run();
  rw.close();
  assert.equal((await open(evidence)).search.mode, 'index', 'where an answer came from is not something the index holds');
});

t('an index built with another Unicode version still serves, with a warning; --search-index off turns it off', async () => {
  const path = await fresh({ withIndex: true });
  const db = new DatabaseSync(path);
  db.prepare("UPDATE jobs_fold_meta SET value = '1.0' WHERE key = 'unicode'").run();
  db.close();
  const service = await open(path);
  assert.equal(service.search.mode, 'index');
  assert.match(service.logs.join('\n'), /Unicode 1\.0.*rebuild|rebuild.*Unicode/);

  const off = await open(await fresh({ withIndex: true }), { searchIndex: 'off' });
  assert.equal(off.search.mode, 'legacy');
  assert.match(off.logs.join('\n'), /search index: not used \(turned off/);
  await assert.rejects(openService({ db: path, searchIndex: 'sometimes' }), /search-index/);
});

t('a term in any width finds a posting in any width, and so do the forms of one word: 10:00~19:00, ｄX, ㈱, ①, a kana and its voiced mark written apart, Python in four spellings', async () => {
  const service = await open(formsDb);
  const ids = async (query) => (await call(service, { query, limit: 25 })).results.map((r) => r.id).sort();
  const same = (...ks) => ks.map(formId).sort();
  for (const q of ['10:00~19:00', '10:00～19:00', '１０：００～１９：００', '10：00~19：00', `10:00${WAVE}19:00`]) assert.deepEqual(await ids(q), same(0, 1, 14), `${q}: the tilde ~, the full-width tilde ～ and the wave dash 〜, and the width of digits and colons, are one thing`);
  for (const q of ['12:00〜13:00', '12:00~13:00', '12：00～13：00']) assert.deepEqual(await ids(q), same(0), q);
  for (const q of ['10:00-19:00', `10:00${EN_DASH}19:00`, '10:00－19:00']) assert.deepEqual(await ids(q), same(2, 11), `${q}: the hyphen, the en dash and the full-width hyphen are one sign`);
  for (const q of ['9:00-17:00', `9:00${String.fromCodePoint(0x2014)}17:00`, `9:00${String.fromCodePoint(0x2212)}17:00`, `9:00${String.fromCodePoint(0x2015)}17:00`]) assert.deepEqual(await ids(q), same(12), `${q}: an em dash, a minus sign and a horizontal bar too`);
  assert.deepEqual(await ids('コンピュータ'), same(13));
  assert.deepEqual(await ids('コンピュ-タ'), [], 'the long vowel mark ー is a letter: a hyphen does not stand for it');
  for (const q of ['ｄX', 'DX', 'dx', 'ＤＸ', 'ｄｘ', 'dＸ']) assert.deepEqual(await ids(q), same(3), q);
  for (const q of ['ハード', 'ﾊｰﾄﾞ', 'ハードウェア', 'ﾊｰﾄﾞｳｪｱ']) assert.deepEqual(await ids(q), same(4), `${q}: kana with a voiced mark, in both widths`);
  assert.deepEqual(await ids('ハート'), same(5), 'ハート is not the beginning of ハード (ﾊｰﾄﾞ): the voiced mark belongs to the kana before it');
  assert.deepEqual(await ids('カート'), same(5));
  for (const q of ['カード', 'ｶｰﾄﾞ']) assert.deepEqual(await ids(q), same(4), q);
  for (const q of ['㈱', '(株)', '（株）']) assert.deepEqual(await ids(q), same(6, 7, 10), `${q}: ㈱ is (株)`);
  assert.deepEqual(await ids('架空食品㈱'), same(6, 7));
  assert.deepEqual(await ids('①日本'), same(6, 7), '① is 1, so 1日本 is written both ways');
  assert.deepEqual(await ids('1日本'), same(6, 7));
  for (const q of ['ヴァイオリン', 'ｳﾞｧｲｵﾘﾝ', `ウ${VOICED}ァイオリン`]) assert.deepEqual(await ids(q), same(8), `${q}: composed, decomposed and half-width are one`);
  for (const q of ['kubernetes', 'KUBERNETES', 'Ｋｕｂｅｒｎｅｔｅｓ', 'ｋｕｂｅｒｎｅｔｅｓ', 'Ｋubernetes']) assert.deepEqual(await ids(q), same(9), q);
  assert.deepEqual(await ids('ぬるぽ'), []);
});

t('the snippet is cut around the term in the text as the posting writes it, in whatever width that is', async () => {
  const service = await open(formsDb);
  const snippet = async (query, k) => (await call(service, { query })).results.find((r) => r.id === formId(k)).snippet;
  assert.match(await snippet('10:00~19:00', 0), /10:00～19:00/);
  assert.match(await snippet('dx', 3), /ｄXコンサルティング/);
  assert.match(await snippet('㈱', 6), /架空食品㈱ 関西工場/); // the ideographic space after it is one blank in a snippet, as in every snippet
  assert.match(await snippet('キーワード', 10), /目的のキーワード登場/, 'the position in the folded text is not the position in the text: ㈱ is one character written and three folded');
  assert.match(await snippet('ヴァイオリン', 8), new RegExp(`ウ${VOICED}ァイオリンの講師`));
});

t('in public mode the index shows nothing the postings table would not, even when the flags changed after it was built', async () => {
  const path = await fresh({ withIndex: true });
  const db = new DatabaseSync(path);
  db.prepare("UPDATE jobs SET ai_restricted = 1 WHERE final_url = 'https://example.test/jobs/1'").run(); // posting 1 was visible when the index was built
  db.close();
  const stale = await open(path, { aiRestricted: 'exclude' }, { tuning: { trustIndex: true } }); // as if the server had not noticed that the index is out of date
  assert.equal(stale.search.mode, 'index');
  const found = await call(stale, { query: '経理' });
  assert.ok(!found.results.some((r) => r.title === '経理スタッフ（月次決算）' && r.location === '東京都 練馬区'), 'the posting that is restricted now is not shown');
  assert.ok(found.results.length > 0);
  const honest = await open(path, { aiRestricted: 'exclude' });
  assert.equal(honest.search.mode, 'legacy', 'and the server that does look, notices');
});

t('the company and the source of every posting shown are checked again on the posting itself: a file that changed after the build cannot show a posting under a company or a source it no longer has', async () => {
  const path = await fresh({ withIndex: true });
  const db = new DatabaseSync(path);
  db.prepare("UPDATE jobs SET source = 'workday' WHERE final_url = 'https://example.test/jobs/1'").run(); // posting 1 was an hrmos posting when the index was built
  db.prepare("UPDATE jobs SET hojin_bango = '0999000002005' WHERE final_url = 'https://recruit.pevlo.example/jobs/2'").run(); // posting 2 was Pevlo's
  db.close();
  const service = await open(path, {}, { tuning: { trustIndex: true } }); // the index is out of date and the server has not noticed
  assert.equal(service.search.mode, 'index');
  const urls = async (args) => (await call(service, args)).results.map((r) => r.url);
  assert.ok((await urls({ query: '経理' })).includes('https://example.test/jobs/1'), 'without a filter it is there');
  assert.ok(!(await urls({ query: '経理', sources: ['hrmos'] })).includes('https://example.test/jobs/1'), 'it is not an hrmos posting any more');
  assert.ok(!(await urls({ query: '経理', company: '架空建設' })).includes('https://recruit.pevlo.example/jobs/2'), 'and posting 2 is not Pevlo\'s any more');
  assert.ok((await urls({ query: '経理', company: '架空建設' })).includes('https://example.test/jobs/1'), 'what still fits is shown');
  const honest = await open(path);
  assert.equal(honest.search.mode, 'legacy', 'a server that checks at start sees both changes');
});

t('the index finds what is in the file now: a posting that was changed after the build is checked against its text, so it is not shown for a term it no longer has', async () => {
  const path = await fresh({ withIndex: true });
  const db = new DatabaseSync(path);
  db.prepare("UPDATE jobs SET text = '全く別の内容です。' WHERE rowid = 2").run(); // posting 2 had 溶接 in its text
  db.close();
  const service = await open(path, {}, { tuning: { trustIndex: true } });
  assert.equal(service.search.mode, 'index');
  const found = await call(service, { query: '溶接' });
  assert.ok(!found.results.some((r) => r.id === jobId(FIXTURE_JOBS[1][0], FIXTURE_JOBS[1][1])), 'not shown for a word it no longer holds');
  assert.equal(found.partial, undefined);
});

t('the index asks only for what may be shown: public mode, the companies and the sources are part of the question, so that nothing else uses up the budget of a search', async () => {
  const path = await fresh({ withIndex: true });
  const { openStore } = await import('./store.mjs');
  const { resolveConfig } = await import('./config.mjs');
  const { parseQuery } = await import('./search.mjs');
  const rowids = async (settings, filters = {}) => {
    const store = await openStore(resolveConfig({ db: path, ...settings }));
    try { return [...store.candidates({ terms: parseQuery('経理'), ...filters })].sort((a, b) => a - b); } finally { store.close(); }
  };
  assert.deepEqual(await rowids({}), [1, 2, 10, 15, 16], 'by default: J1, J2, J10 (restricted, served by default), J15 and J16 have 経理');
  assert.deepEqual(await rowids({ aiRestricted: 'exclude' }), [1, 2, 15, 16], 'public mode: the index does not even list the restricted one');
  assert.deepEqual(await rowids({}, { companyIds: ['0999000002001'] }), [1, 2, 15, 16]);
  assert.deepEqual(await rowids({}, { companyIds: ['0999000002004', '0999000002003'] }), [10]);
  assert.deepEqual(await rowids({}, { sources: ['engage'] }), [10]);
  assert.deepEqual(await rowids({ aiRestricted: 'exclude' }, { sources: ['engage'] }), []);
  assert.deepEqual(await rowids({}, { companyIds: ['0999000002001'], sources: ['engage'] }), [], 'both filters apply');
});

t('the paths without the index make their one-time table at start, not in the first search; with the index there is no such table', async () => {
  const { openStore } = await import('./store.mjs');
  const { resolveConfig } = await import('./config.mjs');
  const tailRows = async (path) => {
    const store = await openStore(resolveConfig({ db: path }));
    try { return store.db.prepare("SELECT count(*) AS n FROM sqlite_temp_master WHERE name = 'tails'").get().n === 0 ? null : store.db.prepare('SELECT count(*) AS n FROM temp.tails').get().n; } finally { store.close(); }
  };
  assert.equal(await tailRows(await fresh()), 31, 'one row for every posting, before any search has been made');
  assert.equal(await tailRows(await fresh({ withIndex: true })), null);
});

t('a running server notices that the index was swapped: a good one is used from the next search on (also one built for a server that had none), one that does not fit makes it fall back with a notice, and it looks at most once in a while', async () => {
  const path = await fresh();
  const service = await open(path, {}, { tuning: { recheckMs: 0 } });
  assert.equal(service.search.mode, 'legacy');
  const rw = new DatabaseSync(path);
  await buildIndex(rw); // the operator builds the index while the server runs
  assert.equal((await call(service, { query: '経理' })).results.length, 5);
  assert.equal(service.search.mode, 'index');
  assert.match(service.logs.join('\n'), /search index: found one while running, using it \(31 postings, built /);
  const said = () => service.logs.filter((l) => /^search index:/.test(l)).length;
  const before = said();
  for (let i = 0; i < 3; i++) await call(service, { query: '経理' });
  assert.equal(said(), before, 'nothing is said, and the index is not checked again, while nothing has changed');

  const insert = "INSERT INTO jobs (hojin_bango, url, final_url, source, page_type, title, text, ai_restricted) VALUES ('0999000002001', 'https://n.example/1', 'https://n.example/1', 'hrmos', 'jd', 'ぬるぽ担当', 'ぬるぽの求人', 0)";
  rw.prepare(insert).run(); // a posting is added, and the index is built again
  await buildIndex(rw);
  assert.deepEqual((await call(service, { query: 'ぬるぽ' })).results.map((r) => r.title), ['ぬるぽ担当'], 'the new index is used at once');
  assert.match(service.logs.join('\n'), /search index: reloaded, a new one was built \(32 postings/);

  rw.prepare("UPDATE jobs_fold_meta SET value = '99' WHERE key = 'format'").run(); // another index is swapped in: one this server cannot read
  rw.prepare("UPDATE jobs_fold_meta SET value = '2000-01-01T00:00:00.000Z' WHERE key = 'built_at'").run();
  assert.equal((await call(service, { query: '経理' })).results.length, 5, 'it still answers');
  assert.equal(service.search.mode, 'legacy');
  assert.match(service.logs.join('\n'), /search index: not used any more \(it was made by another version.*build-index\.mjs --db /);
  assert.deepEqual((await call(service, { query: 'ぬるぽ' })).results.map((r) => r.title), ['ぬるぽ担当'], 'by the paths without the index');

  await buildIndex(rw, { limit: 5 }); // a test index (the file has no complete one now: the one in it has a format nobody reads)
  await call(service, { query: '経理' });
  assert.equal(service.search.mode, 'legacy', 'a test index that covers 5 postings is not used');
  assert.match(service.logs.join('\n'), /search index: still not used \(it covers only the first 5 postings\)/);
  rw.close();
});

t('a server looks for a new index only every few seconds, and never when it was told not to use one', async () => {
  const path = await fresh();
  const slow = await open(path, {}, { tuning: { recheckMs: 3_600_000 } });
  const off = await open(path, { searchIndex: 'off' }, { tuning: { recheckMs: 0 } });
  const rw = new DatabaseSync(path);
  await buildIndex(rw);
  rw.close();
  await call(slow, { query: '経理' });
  await call(off, { query: '経理' });
  assert.equal(slow.search.mode, 'legacy', 'it has not looked yet: it looks once an hour here');
  assert.equal(off.search.mode, 'legacy', 'and this one never looks');
  assert.doesNotMatch(off.logs.join('\n'), /found one/);
});

t('the file is not written to by searching', async () => {
  const path = await fresh({ withIndex: true });
  const sha = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const before = sha();
  const service = await open(path);
  assert.equal(service.search.mode, 'index');
  for (const query of ['経理', 'AI', '月次決算 東京', 'ぬるぽ', '"data engineer"']) await call(service, { query });
  await call(service, { id: jobId(FIXTURE_JOBS[0][0], FIXTURE_JOBS[0][1]) }, 'get_job');
  service.close();
  assert.equal(sha(), before, 'the file is byte for byte what it was');
});
