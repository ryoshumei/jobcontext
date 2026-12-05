// Run: node --test mcp/build-serving-company.test.mjs
// What build-serving.mjs adds to the serving file for get_company and for the notices of removed postings, tested at what an operator sees: the tables of the file that comes out, what the main
// file has of the same, the counts in serving_meta, the checks a serving file passes before it takes its name, and the bytes of the file.
//   - company_facts and company_facts_meta, worked out from the raw layers of the main file for EVERY company (facts for all, a company with no posting too, as the owner asked), as the step
//     build-company-facts.mjs works them out for the main file; --drop-leaders leaves the representatives out of them, and the business summaries that name a person
//   - the companies are whole (the employee count, the URLs, the careers row) also when they have no posting in the file: get_company answers for them
//   - company_tags with the quote the model gave, its name and the day it judged (get_company shows them)
//   - job_removals: the id, the reason and the day of each posting taken out of service, and nothing of its content
//   - job_valid_through (2026-10-17): the day a page gives as validThrough, for the postings that are in the file; HRMOS's is none
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { COMPANIES, DatabaseSync, FIXTURE_JOBS, makeFixtureDb, skip, tempDir } from './testdb.mjs';
import { addGbizSections, addLeaders, gbizBasic } from './testdb-company.mjs';
import { jobId } from './ids.mjs';

const { buildServing, main, verifyServing } = await import('./build-serving.mjs');
const { deriveCompanyFacts } = await import('./build-company-facts.mjs');
const { FACTS_VERSION, companyFactsInfo } = await import('./company-facts.mjs');
const { readRemovalList } = await import('./removals.mjs');
const { readServingMeta } = await import('./serving.mjs');
const tmp = tempDir('jc-serving-company');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

const TORUMI = '0999000002002', PEVLO = '0999000002001';
const EMPTY = ['9999999999992', '求人なし株式会社', 83, 'https://nojobs.example/', 'https://nojobs.example/shokuba', 'https://nojobs.example/c', 'https://nojobs.example/c/final']; // no posting at all
const GONE = ['9999999999993', '全部撤去株式会社', 120, 'https://gone.example/', null, 'https://gone.example/careers', null]; // every posting it has was taken out of service
const jsonLd = (extra = {}) => JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'x', ...extra });
const GONE_1 = 'https://gone.example/1', GONE_2 = 'https://gone.example/2';
const PEVLO_EXCLUDED = 'https://excluded.pevlo.example/only-here-7731'; // a posting of a company that has others, excluded (its address is not the prefix of another)
const JOBS = [
  ...FIXTURE_JOBS,
  [GONE[0], GONE_1, 'html', '撤去された求人', '東京都', '正社員', null, 'GONEWORD 本文です。\n'],
  [GONE[0], GONE_2, 'html', '撤去された求人2', '東京都', '正社員', null, 'GONEWORD 本文2です。\n'],
  [PEVLO, PEVLO_EXCLUDED, 'hrmos', 'PEVLOEXCLUDED 施工管理', '東京都', '正社員', null, 'PEVLOEXCLUDED 本文です。\n'],
  [PEVLO, 'https://vt.example/past', 'jposting', '期限切れ', '東京都', '正社員', null, 'VTWORD past\n', { json_ld: jsonLd({ validThrough: '2026-03-31T23:59:59+09:00' }) }],
  [PEVLO, 'https://vt.example/hrmos', 'hrmos', 'HRMOS期限', '東京都', '正社員', null, 'VTWORD hrmos\n', { json_ld: jsonLd({ validThrough: '2031-10-09' }) }],
  [PEVLO, 'https://vt.example/none', 'html', '期限なし', '東京都', '正社員', null, 'VTWORD none\n', { json_ld: jsonLd() }],
  [PEVLO, 'https://vt.example/future', 'json_ld', '期限未来', '東京都', '正社員', null, 'VTWORD future\n', { json_ld: jsonLd({ validThrough: '2027-01-31' }) }],
  [PEVLO, 'https://vt.example/restricted', 'jposting', '制限', '東京都', '正社員', null, 'VTWORD restricted\n', { ai_restricted: 1, json_ld: jsonLd({ validThrough: '2026-04-01' }) }],
];
const EXCLUSIONS = [[GONE[0], GONE_1, 'company_request'], [GONE[0], GONE_2, 'robots_opt_out'], [PEVLO, PEVLO_EXCLUDED, 'bot_blocked']]; // added_at is 2026-10-10T03:43:36.246Z for all

const source = skip ? null : await makeFixtureDb(join(tmp.dir, 'main'), {
  companies: [...COMPANIES, EMPTY, GONE], jobs: JOBS, companyTags: { [TORUMI]: ['product', 'si_contract'], [EMPTY[0]]: ['other_industry', null] }, exclusions: EXCLUSIONS, withIndex: true,
});
if (!skip) { // the raw layers of the companies, as the main file has them (gBizINFO's sections, the representatives)
  const rw = new DatabaseSync(source.path);
  addGbizSections(rw, {
    [TORUMI]: { basic: gbizBasic(TORUMI, { name: 'トルミ自動車株式会社', location: '長野県松本市中央9-9-9', postal_code: '3909999', employee_number: 2980, business_summary: '小型の電動車の製造と販売。', update_date: '2025-07-22T00:00:00+09:00' }), as_of: '2026-10-09' },
    [EMPTY[0]]: { basic: gbizBasic(EMPTY[0], { name: EMPTY[1], location: '東京都中野区本町9-9-9', employee_number: 83, business_summary: 'クラウドの会社。\n代表取締役　模擬　花子', update_date: '2026-02-17T00:00:00+09:00' }), as_of: '2026-10-09' },
  });
  addLeaders(rw, [[TORUMI, '代表取締役社長　見本　太郎', '代表取締役社長', '見本 太郎', '2026-10-15', '2018-02-20'], [EMPTY[0], '代表取締役　模擬　花子', '代表取締役', '田中 花子', '2026-10-15', '2025-01-01']]);
  rw.close();
}
const open = (path) => new DatabaseSync(path, { readOnly: true });
const rows = (db, sql, ...args) => db.prepare(sql).all(...args).map((row) => ({ ...row }));
const bytes = (path, text) => readFileSync(path).includes(Buffer.from(text, 'utf8'));
let n = 0;
const build = async (options = {}, from = source.path) => {
  const out = join(tmp.dir, `out-${n++}`, 'serving.sqlite');
  const lines = [];
  const result = await buildServing({ source: from, out, log: () => {}, progress: (line) => lines.push(line), ...options });
  return { out, result, lines };
};

t('every company is whole in the serving file, a company with no posting in it too (get_company answers for all of them): its employee count, its URLs and its careers row', async () => {
  const { out } = await build();
  const db = open(out), mainDb = open(source.path);
  try {
    const columns = 'hojin_bango, name, employee_number, company_url, shokuba_url';
    assert.deepEqual(rows(db, `SELECT ${columns} FROM companies ORDER BY hojin_bango`), rows(mainDb, `SELECT ${columns} FROM companies ORDER BY hojin_bango`), 'the same companies, whole');
    assert.deepEqual(rows(db, 'SELECT * FROM careers ORDER BY hojin_bango').map((r) => r.hojin_bango), rows(mainDb, 'SELECT hojin_bango FROM careers ORDER BY hojin_bango').map((r) => r.hojin_bango), 'a careers row for every company that has one in the main file');
    assert.equal(rows(db, 'SELECT count(*) AS n FROM jobs WHERE hojin_bango = ?', EMPTY[0])[0].n, 0, 'no posting of this company is in the file');
    assert.deepEqual(rows(db, 'SELECT employee_number, company_url FROM companies WHERE hojin_bango = ?', EMPTY[0]), [{ employee_number: 83, company_url: 'https://nojobs.example/' }]);
    assert.deepEqual(rows(db, 'SELECT site_url, site_final_url FROM careers WHERE hojin_bango = ?', GONE[0]), [{ site_url: 'https://gone.example/careers', site_final_url: null }], 'the official link of a company whose postings were all taken out of service');
  } finally { db.close(); mainDb.close(); }
});

t('the types of the companies come with the quote the model gave, its name and the day it judged, which get_company shows', async () => {
  const { out } = await build();
  const db = open(out);
  try {
    assert.deepEqual(rows(db, 'SELECT name FROM pragma_table_info(?)', 'company_tags').map((c) => c.name), ['hojin_bango', 'tag', 'secondary', 'evidence', 'model', 'tagged_at']);
    assert.deepEqual(rows(db, 'SELECT * FROM company_tags WHERE hojin_bango = ?', TORUMI), [{ hojin_bango: TORUMI, tag: 'product', secondary: 'si_contract', evidence: 'a quote of the input', model: 'fixture', tagged_at: '2026-10-10T03:43:36.246Z' }]);
  } finally { db.close(); }
});

t('--drop-leaders: the quote that the model gave for the type of a company is not copied when it names a person (the type, the model and the day are), a quote that names none is, and the bytes of the file hold no name; a file that keeps the representatives keeps the quote as it is', async () => {
  const quoted = await makeFixtureDb(join(tmp.dir, 'quoted'), { companies: [...COMPANIES, EMPTY], jobs: FIXTURE_JOBS, companyTags: { [TORUMI]: ['product', 'si_contract'], [EMPTY[0]]: ['other_industry', null] }, withIndex: true });
  const rw = new DatabaseSync(quoted.path);
  rw.prepare('UPDATE company_tags SET evidence = ? WHERE hojin_bango = ?').run('小型の電動車の製造と販売。代表取締役　例示　一郎', TORUMI);
  rw.prepare('UPDATE company_tags SET evidence = ? WHERE hojin_bango = ?').run('クラウドの会社。代表的な製品はありません。', EMPTY[0]); // words that only look like a title
  rw.close();
  const dropped = await build({ dropLeaders: true }, quoted.path);
  const db = open(dropped.out);
  try {
    assert.deepEqual(rows(db, 'SELECT * FROM company_tags WHERE hojin_bango = ?', TORUMI), [{ hojin_bango: TORUMI, tag: 'product', secondary: 'si_contract', evidence: null, model: 'fixture', tagged_at: '2026-10-10T03:43:36.246Z' }], 'the quote goes, the judgment stays');
    assert.equal(rows(db, 'SELECT evidence FROM company_tags WHERE hojin_bango = ?', EMPTY[0])[0].evidence, 'クラウドの会社。代表的な製品はありません。', 'a quote that names nobody is copied');
    assert.ok(!bytes(dropped.out, '例示'), 'the name is not in the bytes of the file: the quote was not written and blanked afterwards');
    assert.doesNotThrow(() => verifyServing(db, rows(db, 'SELECT count(*) AS n FROM jobs')[0].n));
  } finally { db.close(); }
  const kept = await build({}, quoted.path);
  const withNames = open(kept.out);
  try {
    assert.equal(rows(withNames, 'SELECT evidence FROM company_tags WHERE hojin_bango = ?', TORUMI)[0].evidence, '小型の電動車の製造と販売。代表取締役　例示　一郎', 'the representatives are shown, so is the quote as the model gave it');
    assert.doesNotThrow(() => verifyServing(withNames, rows(withNames, 'SELECT count(*) AS n FROM jobs')[0].n), 'a file that keeps the representatives may have a name in a quote');
  } finally { withNames.close(); }
});

t('the facts of every company are worked out from the raw layers of the main file as build-company-facts.mjs works them out, the representatives and the companies with no posting included, and serving_meta counts them', async () => {
  const { out, result, lines } = await build();
  const db = open(out), mainDb = open(source.path);
  try {
    const expected = deriveCompanyFacts(mainDb);
    assert.ok(expected.some((row) => row.hojin_bango === EMPTY[0]) && expected.some((row) => row.source === 'leader'), 'the fixture has a company with no posting and the representatives');
    const stored = rows(db, 'SELECT hojin_bango, source, as_of, updated, items FROM company_facts ORDER BY hojin_bango, source').map((row) => ({ ...row, items: JSON.parse(row.items) }));
    assert.deepEqual(stored, expected.map((row) => ({ hojin_bango: row.hojin_bango, source: row.source, as_of: row.as_of, updated: row.updated, items: row.items })).sort((a, b) => (`${a.hojin_bango}\n${a.source}` < `${b.hojin_bango}\n${b.source}` ? -1 : 1)));
    assert.equal(companyFactsInfo(db).available, true, companyFactsInfo(db).reason);
    const meta = Object.fromEntries(rows(db, 'SELECT key, value FROM company_facts_meta').map((r) => [r.key, r.value]));
    assert.equal(meta.version, String(FACTS_VERSION));
    assert.equal(meta.rows, String(expected.length));
    assert.equal(meta.companies, String(new Set(expected.map((row) => row.hojin_bango)).size));
    assert.match(meta.built_at, /^\d{4}-\d{2}-\d{2}T/);
    const serving = readServingMeta(db);
    assert.equal(serving.company_facts, String(expected.length));
    assert.equal(serving.company_leaders, 'kept');
    assert.equal(result.tables.find((table) => table.name === 'company_facts').rows, expected.length, 'in the table of sizes');
    assert.ok(lines.some((line) => new RegExp(`^copied company_facts: ${expected.length} rows of \\d+ companies \\(representatives kept\\) in [\\d.]+ s$`).test(line)), lines.join('\n'));
    assert.ok(bytes(out, '見本 太郎'), 'the representative is in the file when they are kept');
    assert.equal(rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('company_leaders', 'company_leaders_removed', 'gbiz_raw', 'shokuba_raw')").length, 0, 'the raw layers and the table of the representatives themselves are not in it');
  } finally { db.close(); mainDb.close(); }
});

t('--drop-leaders: no representative in the file, and no business summary that names a person; serving_meta says so, and the bytes of the file hold no name', async () => {
  const { out, lines } = await build({ dropLeaders: true });
  const db = open(out), mainDb = open(source.path);
  try {
    const expected = deriveCompanyFacts(mainDb, { leaders: false });
    assert.ok(!expected.some((row) => row.source === 'leader'));
    const stored = rows(db, 'SELECT hojin_bango, source, items FROM company_facts ORDER BY hojin_bango, source').map((row) => ({ hojin_bango: row.hojin_bango, source: row.source, items: JSON.parse(row.items) }));
    assert.deepEqual(stored, expected.map((row) => ({ hojin_bango: row.hojin_bango, source: row.source, items: row.items })).sort((a, b) => (`${a.hojin_bango}\n${a.source}` < `${b.hojin_bango}\n${b.source}` ? -1 : 1)));
    assert.equal(rows(db, "SELECT count(*) AS n FROM company_facts WHERE source = 'leader'")[0].n, 0);
    assert.equal(readServingMeta(db).company_leaders, 'dropped');
    assert.ok(lines.some((line) => /^copied company_facts: \d+ rows of \d+ companies \(representatives dropped\) in [\d.]+ s$/.test(line)), lines.join('\n'));
    assert.deepEqual(stored.find((row) => row.hojin_bango === EMPTY[0]).items.business_summary, undefined, 'the summary that names 模擬 is left out whole');
    assert.ok(!bytes(out, '見本') && !bytes(out, '模擬'), 'no name of a representative anywhere in the file');
    assert.doesNotThrow(() => verifyServing(db, rows(db, 'SELECT count(*) AS n FROM jobs')[0].n));
  } finally { db.close(); mainDb.close(); }
});

t('a main file with no representatives at all says so: serving_meta has company_leaders absent, and the facts are those of the other sources', async () => {
  const bare = await makeFixtureDb(join(tmp.dir, 'bare'), { companies: [...COMPANIES, EMPTY], jobs: FIXTURE_JOBS, withIndex: true });
  const rw = new DatabaseSync(bare.path);
  addGbizSections(rw, { [EMPTY[0]]: { basic: gbizBasic(EMPTY[0], { employee_number: 83, location: '東京都品川区' }), as_of: '2026-10-09' } });
  rw.close();
  const { out } = await build({}, bare.path);
  const db = open(out);
  try {
    assert.equal(readServingMeta(db).company_leaders, 'absent');
    assert.deepEqual(rows(db, 'SELECT hojin_bango, source FROM company_facts'), [{ hojin_bango: EMPTY[0], source: 'gbiz_basic' }]);
  } finally { db.close(); }
});

t('a main file with no raw layers gives the tables all the same, with no row: get_company then says that the data has no facts for the company', async () => {
  const plain = await makeFixtureDb(join(tmp.dir, 'plain'), { jobs: FIXTURE_JOBS, withIndex: true });
  const { out } = await build({}, plain.path);
  const db = open(out);
  try {
    assert.equal(rows(db, 'SELECT count(*) AS n FROM company_facts')[0].n, 0);
    assert.equal(readServingMeta(db).company_facts, '0');
    assert.equal(readServingMeta(db).company_leaders, 'absent');
    assert.equal(companyFactsInfo(db).available, true);
  } finally { db.close(); }
});

t('the removal list: the id, the reason and the day of each posting taken out of service, and nothing of what the posting said; serving_meta counts the rows', async () => {
  const { out, lines } = await build();
  const db = open(out), mainDb = open(source.path);
  try {
    const expected = readRemovalList(mainDb);
    assert.equal(expected.rows.length, 3);
    assert.deepEqual(rows(db, 'SELECT name FROM pragma_table_info(?)', 'job_removals').map((c) => c.name), ['id', 'hojin_bango', 'reason', 'removed_at']);
    assert.deepEqual(rows(db, 'SELECT id, hojin_bango, reason, removed_at FROM job_removals ORDER BY id'), expected.rows);
    assert.deepEqual(rows(db, 'SELECT id, reason, removed_at FROM job_removals WHERE hojin_bango = ? ORDER BY reason', GONE[0]), [
      { id: jobId(GONE[0], GONE_1), reason: 'company_request', removed_at: '2026-10-10' },
      { id: jobId(GONE[0], GONE_2), reason: 'robots_opt_out', removed_at: '2026-10-10' },
    ]);
    assert.equal(rows(db, 'SELECT count(*) AS n FROM job_removals WHERE hojin_bango = ?', PEVLO)[0].n, 1, 'a posting of a company that has others is in the list too');
    assert.equal(readServingMeta(db).job_removals, '3');
    assert.equal(readServingMeta(db).left_out_excluded, '3');
    assert.equal(rows(db, 'SELECT count(*) AS n FROM jobs WHERE final_url IN (?, ?, ?)', GONE_1, GONE_2, PEVLO_EXCLUDED)[0].n, 0, 'and the postings themselves are not in the file');
    for (const content of ['GONEWORD', '撤去された求人', GONE_1, PEVLO_EXCLUDED, 'PEVLOEXCLUDED']) assert.ok(!bytes(out, content), `${content} is nowhere in the file: the list holds no content`);
    assert.ok(lines.some((line) => /^copied job_removals: 3 rows in [\d.]+ s$/.test(line)), lines.join('\n'));
  } finally { db.close(); mainDb.close(); }
});

t('a main file with no exclusions has an empty list; one with the table in another shape is read by the same rules as the server reads it', async () => {
  const plain = await makeFixtureDb(join(tmp.dir, 'noexcl'), { jobs: FIXTURE_JOBS, withIndex: true });
  const { out } = await build({}, plain.path);
  const db = open(out);
  try {
    assert.equal(rows(db, 'SELECT count(*) AS n FROM job_removals')[0].n, 0);
    assert.equal(readServingMeta(db).job_removals, '0');
  } finally { db.close(); }
});

t('the day each page gives as validThrough, for the postings that are in the file: not HRMOS, not a page without a day, not a posting that is not in this file; a file that keeps the restricted ones has theirs', async () => {
  const { out, lines } = await build();
  const db = open(out);
  try {
    assert.deepEqual(rows(db, 'SELECT name FROM pragma_table_info(?)', 'job_valid_through').map((c) => c.name), ['hojin_bango', 'final_url', 'valid_through']);
    assert.deepEqual(rows(db, 'SELECT hojin_bango, final_url, valid_through FROM job_valid_through ORDER BY final_url'), [
      { hojin_bango: PEVLO, final_url: 'https://vt.example/future', valid_through: '2027-01-31' },
      { hojin_bango: PEVLO, final_url: 'https://vt.example/past', valid_through: '2026-03-31' },
    ]);
    assert.equal(readServingMeta(db).job_valid_through, '2');
    assert.ok(lines.some((line) => /^copied job_valid_through: 2 rows in [\d.]+ s$/.test(line)), lines.join('\n'));
  } finally { db.close(); }
  const kept = await build({ keepRestricted: true });
  const withRestricted = open(kept.out);
  try {
    assert.deepEqual(rows(withRestricted, 'SELECT final_url, valid_through FROM job_valid_through ORDER BY final_url').map((r) => r.final_url), ['https://vt.example/future', 'https://vt.example/past', 'https://vt.example/restricted']);
  } finally { withRestricted.close(); }
});

t('the checks before the file takes its name find the new tables damaged: the facts that are not what serving_meta says, a company that is not in the file, a representative in a file that dropped them, a table of other rules; the removals and the days that are not what serving_meta says', async () => {
  const { out } = await build();
  const dropped = await build({ dropLeaders: true });
  const damaged = (from, change) => {
    const path = join(tmp.dir, `damaged-${n++}.sqlite`);
    copyFileSync(from, path);
    const rw = new DatabaseSync(path);
    try { change(rw); } finally { rw.close(); }
    return path;
  };
  const kept = (path) => { const db = open(path); try { return db.prepare('SELECT count(*) AS n FROM jobs').get().n; } finally { db.close(); } };
  const rejects = (path, pattern) => { const db = open(path); try { assert.throws(() => verifyServing(db, kept(path)), pattern); } finally { db.close(); } };
  const good = open(out);
  try { assert.doesNotThrow(() => verifyServing(good, kept(out))); } finally { good.close(); }
  rejects(damaged(out, (rw) => rw.exec("DELETE FROM company_facts WHERE source = 'gbiz_basic' AND hojin_bango = '0999000002002'")), /company_facts has \d+ rows, serving_meta says \d+/);
  rejects(damaged(out, (rw) => rw.exec("INSERT INTO company_facts (hojin_bango, source, as_of, updated, items) VALUES ('0999000002101', 'gbiz_basic', '2026-10-09', NULL, '{}'); UPDATE serving_meta SET value = value + 1 WHERE key = 'company_facts'")), /company_facts holds rows of a company that is not in the file/);
  rejects(damaged(dropped.out, (rw) => rw.exec("INSERT INTO company_facts (hojin_bango, source, as_of, updated, items) VALUES ('0999000002002', 'leader', '2026-10-15', NULL, '{\"representative\":{\"name\":\"x\"}}'); UPDATE serving_meta SET value = value + 1 WHERE key = 'company_facts'")), /--drop-leaders.*representative/);
  rejects(damaged(dropped.out, (rw) => rw.exec("UPDATE company_facts SET items = json_set(items, '$.business_summary', json('{\"text\":\"社長　例示　一郎\"}')) WHERE hojin_bango = '0999000002002' AND source = 'gbiz_basic'")), /--drop-leaders.*business summary that names a person/);
  rejects(damaged(dropped.out, (rw) => rw.exec("UPDATE company_tags SET evidence = '小型の電動車の製造と販売。代表取締役　例示　一郎' WHERE hojin_bango = '0999000002002'")), /--drop-leaders.*company_tags holds a quote that names a person \(0999000002002\)/);
  const named = damaged(out, (rw) => rw.exec("UPDATE company_tags SET evidence = '小型の電動車の製造と販売。代表取締役　例示　一郎' WHERE hojin_bango = '0999000002002'"));
  const kept2 = open(named);
  try { assert.doesNotThrow(() => verifyServing(kept2, kept(named)), 'a quote with a name in a file that keeps the representatives is as it should be'); } finally { kept2.close(); }
  rejects(damaged(out, (rw) => rw.exec("UPDATE company_facts_meta SET value = '1' WHERE key = 'version'")), /the facts of the serving file are not usable \(.*version 1/);
  rejects(damaged(out, (rw) => rw.exec('DROP TABLE company_facts')), /serving_meta says \d+ rows of company_facts, the file has no such table/);
  rejects(damaged(out, (rw) => rw.exec("DELETE FROM job_removals WHERE reason = 'bot_blocked'")), /job_removals has 2 rows, serving_meta says 3/);
  rejects(damaged(out, (rw) => rw.exec('DROP TABLE job_removals')), /serving_meta says 3 rows of job_removals, the file has no such table/);
  rejects(damaged(out, (rw) => rw.exec("DELETE FROM job_valid_through WHERE final_url LIKE '%past'")), /job_valid_through has 1 rows, serving_meta says 2/);
  rejects(damaged(out, (rw) => rw.exec("INSERT INTO job_valid_through (hojin_bango, final_url, valid_through) VALUES ('0999000002001', 'https://nowhere.example/', '2026-01-01'); UPDATE serving_meta SET value = 3 WHERE key = 'job_valid_through'")), /job_valid_through holds days of postings that are not in the file/);
  rejects(damaged(out, (rw) => {
    const served = rw.prepare('SELECT hojin_bango, final_url FROM jobs ORDER BY rowid LIMIT 1').get();
    rw.prepare("INSERT INTO job_removals (id, hojin_bango, reason, removed_at) VALUES (?, ?, 'bot_blocked', '2026-10-10')").run(jobId(served.hojin_bango, served.final_url), served.hojin_bango);
    rw.exec("UPDATE serving_meta SET value = 4 WHERE key = 'job_removals'");
  }), /job_removals names a posting that is in the file/);
});

t('the command line: --drop-leaders is a flag of the command, and --help says what it does', async () => {
  const lines = [], errors = [];
  const out = join(tmp.dir, `cli-${n++}`, 'serving.sqlite');
  assert.equal(await main(['--db', source.path, '--out', out, '--drop-leaders', '--quiet'], { log: (line) => lines.push(line), err: (line) => errors.push(line), signals: new (await import('node:events')).EventEmitter(), exit: () => {} }), 0, errors.join('\n'));
  const db = open(out);
  try { assert.equal(readServingMeta(db).company_leaders, 'dropped'); } finally { db.close(); }
  const help = [];
  assert.equal(await main(['--help'], { log: (line) => help.push(line), err: () => {}, signals: new (await import('node:events')).EventEmitter(), exit: () => {} }), 0);
  assert.match(help.join('\n'), /--drop-leaders\s+leave the representatives out of the company facts/);
});
