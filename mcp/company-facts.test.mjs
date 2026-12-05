// Run: node --test mcp/company-facts.test.mjs
// company-facts.mjs: the table company_facts that the server reads (what a company's data says, by source, with its dates) and the table that describes it. Tested at the way the
// server uses it: rows put into a made-up database, and read back by company; a file that has no table, a table of another version or a table that lacks a column, which is not used and
// says why; the catalogue of the sources, which holds what a block of facts is credited with.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { DatabaseSync, skip, tempDir } from './testdb.mjs';
import { addCompanyFacts } from './testdb-company.mjs';

const facts = await import('./company-facts.mjs');
const { COMPANY_FACTS_META_TABLE, COMPANY_FACTS_TABLE, FACTS_VERSION, FACT_ITEMS, FACT_KINDS, FACT_SOURCES, companyFactsInfo, openCompanyFacts, putCompanyFacts } = facts;
const tmp = tempDir('jc-facts');
after(() => tmp.remove());
const t = (name, fn) => test(name, { skip }, fn);

let n = 0;
const open = () => new DatabaseSync(join(tmp.dir, `facts-${n++}.sqlite`));
const A = '1000000000001', B = '1000000000002';
const ROWS = [
  { hojin_bango: B, source: 'gbiz_basic', as_of: '2026-10-09', updated: '2025-01-02', items: { employees: { total: 120 } } },
  { hojin_bango: A, source: 'leader', as_of: '2026-10-15', updated: '2025-03-01', items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } },
  { hojin_bango: A, source: 'shokuba', as_of: '2026-10-07', updated: '2026-04-23', items: { average_age: { years: 40 } } },
  { hojin_bango: A, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { capital: { yen: 100000000 } } },
];

t('put and read back: a company has a block for each source it has rows for, in the order of FACT_SOURCES, with the items as they were put in (a JSON object per source)', () => {
  const db = open();
  try {
    putCompanyFacts(db, ROWS, { rows: ROWS.length });
    const reader = openCompanyFacts(db);
    assert.equal(reader.available, true, reader.reason);
    assert.deepEqual(reader.get(A), [
      { source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { capital: { yen: 100000000 } } },
      { source: 'shokuba', as_of: '2026-10-07', updated: '2026-04-23', items: { average_age: { years: 40 } } },
      { source: 'leader', as_of: '2026-10-15', updated: '2025-03-01', items: { representative: { title: '代表取締役社長', name: '見本 太郎' } } },
    ]);
    assert.deepEqual(reader.get(B).map((block) => block.source), ['gbiz_basic']);
    assert.deepEqual(reader.get('0999000002109'), [], 'a company with no rows has no blocks');
    assert.deepEqual(Object.keys(FACT_SOURCES), ['gbiz_basic', 'gbiz_workplace', 'gbiz_certification', 'shokuba', 'leader'], 'the order of the blocks');
  } finally { db.close(); }
});

t('the representative can be kept out at the reader: with leaders: false the block of the source leader is not read at all', () => {
  const db = open();
  try {
    putCompanyFacts(db, ROWS, {});
    const reader = openCompanyFacts(db, { leaders: false });
    assert.deepEqual(reader.get(A).map((block) => block.source), ['gbiz_basic', 'shokuba']);
    assert.ok(!JSON.stringify(reader.get(A)).includes('見本'));
  } finally { db.close(); }
});

t('the representative is hidden everywhere, not only as a block: with leaders: false a business summary that names a person is not read either (the other items of the block are), and a block with nothing left is not given; with leaders: true everything is shown as it was put in', () => {
  const C = '1000000000003', D = '1000000000004';
  const rows = [
    { hojin_bango: A, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { employees: { total: 120 }, business_summary: { text: '自動車部品の製造販売。\n代表取締役　見本　太郎\n本社は東京都。' } } },
    { hojin_bango: B, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { business_summary: { text: '学校法人の運営\n理事長　模擬　次郎' } } },
    { hojin_bango: C, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { business_summary: { text: '食品製造業、代表的な生産品目は、パン、焼き菓子。', truncated: true } } },
    { hojin_bango: D, source: 'gbiz_basic', as_of: '2026-10-09', updated: null, items: { business_summary: { text: `${'あ'.repeat(390)}。\n代表取締役　見本`, truncated: true } } },
    { hojin_bango: A, source: 'shokuba', as_of: '2026-10-07', updated: null, items: { average_age: { years: 40 } } },
  ];
  const db = open();
  try {
    putCompanyFacts(db, rows, {});
    const hidden = openCompanyFacts(db, { leaders: false });
    assert.deepEqual(hidden.get(A).map((block) => [block.source, Object.keys(block.items)]), [['gbiz_basic', ['employees']], ['shokuba', ['average_age']]], 'the summary goes, the employees stay');
    assert.deepEqual(hidden.get(B), [], 'a block with nothing left is not given');
    assert.deepEqual(hidden.get(C)[0].items, rows[2].items, 'words that are not a person are text');
    assert.deepEqual(hidden.get(D), [], 'half a name at the cut is a name');
    assert.ok(!JSON.stringify([A, B, C, D].map((id) => hidden.get(id))).includes('見本'), 'no name of a person in what the hidden reader gives');
    assert.ok(!JSON.stringify([A, B, C, D].map((id) => hidden.get(id))).includes('模擬'));
    const shown = openCompanyFacts(db);
    assert.deepEqual(shown.get(A)[0].items, rows[0].items, 'by default the summary is as the company wrote it');
    assert.deepEqual(shown.get(B)[0].items, rows[1].items);
    assert.deepEqual(openCompanyFacts(db, { leaders: true }).get(A)[0].items, rows[0].items);
  } finally { db.close(); }
});

t('the tables: company_facts has the primary key on the company and the source and holds JSON only; company_facts_meta says the version, and what put it there', () => {
  const db = open();
  try {
    putCompanyFacts(db, ROWS, { built_at: '2026-10-16T00:00:00.000Z', rows: 4 });
    assert.deepEqual(db.prepare('SELECT name FROM pragma_table_info(?)').all(COMPANY_FACTS_TABLE).map((c) => c.name), ['hojin_bango', 'source', 'as_of', 'updated', 'items']);
    assert.deepEqual(db.prepare('SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk').all(COMPANY_FACTS_TABLE).map((c) => ({ ...c })), [{ name: 'hojin_bango', pk: 1 }, { name: 'source', pk: 2 }]);
    assert.doesNotMatch(db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(COMPANY_FACTS_TABLE).sql, /WITHOUT ROWID/, 'a plain table: the rows of 1 to 4 KB would each spill into a page of their own in a WITHOUT ROWID table (14.8 MB against 11.6 MB, measured)');
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT source, as_of, updated, items FROM ${COMPANY_FACTS_TABLE} WHERE hojin_bango = ?`).all(A).map((r) => r.detail).join(' | ');
    assert.match(plan, /SEARCH .*USING INDEX/, 'a company is found by its key, not by a scan');
    assert.throws(() => db.exec(`INSERT INTO ${COMPANY_FACTS_TABLE} (hojin_bango, source, as_of, updated, items) VALUES ('x', 'shokuba', NULL, NULL, 'not json')`), /constraint|CHECK/i);
    assert.throws(() => db.exec(`INSERT INTO ${COMPANY_FACTS_TABLE} (hojin_bango, source, as_of, updated, items) VALUES ('${A}', 'shokuba', NULL, NULL, '{}')`), /UNIQUE|constraint/i, 'a company has a source once');
    const meta = Object.fromEntries(db.prepare(`SELECT key, value FROM ${COMPANY_FACTS_META_TABLE}`).all().map((r) => [r.key, r.value]));
    assert.deepEqual(meta, { version: String(FACTS_VERSION), built_at: '2026-10-16T00:00:00.000Z', rows: '4' });
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${COMPANY_FACTS_TABLE}`).get().n, 4);
  } finally { db.close(); }
});

t('putCompanyFacts replaces everything in one transaction: the old rows and the old description are gone, and a row that cannot be written leaves the old table as it was', () => {
  const db = open();
  try {
    putCompanyFacts(db, ROWS, { rows: 4 });
    putCompanyFacts(db, [ROWS[0]], { rows: 1 });
    assert.deepEqual(openCompanyFacts(db).get(A), []);
    assert.equal(db.prepare(`SELECT value FROM ${COMPANY_FACTS_META_TABLE} WHERE key = 'rows'`).get().value, '1');
    assert.throws(() => putCompanyFacts(db, [ROWS[1], { hojin_bango: A, source: 'shokuba', as_of: null, updated: null, items: undefined }], { rows: 2 }));
    assert.equal(db.isTransaction, false);
    assert.deepEqual(openCompanyFacts(db).get(B).map((block) => block.source), ['gbiz_basic'], 'the table of before');
    assert.deepEqual(openCompanyFacts(db).get(A), []);
  } finally { db.close(); }
});

t('a file without the table, with a table made by other rules (another version), or with a table that lacks a column is not used, and the reason says what to do', () => {
  const none = open();
  try {
    const info = companyFactsInfo(none);
    assert.equal(info.available, false);
    assert.match(info.reason, /no table company_facts/);
    assert.match(info.reason, /build-company-facts\.mjs/);
    const reader = openCompanyFacts(none);
    assert.equal(reader.available, false);
    assert.deepEqual(reader.get(A), [], 'a reader that is not available gives no blocks');
  } finally { none.close(); }
  const old = open();
  try {
    putCompanyFacts(old, ROWS, {});
    old.exec(`UPDATE ${COMPANY_FACTS_META_TABLE} SET value = '0' WHERE key = 'version'`);
    const info = companyFactsInfo(old);
    assert.equal(info.available, false);
    assert.match(info.reason, new RegExp(`made by version 0 of the facts, this server reads version ${FACTS_VERSION}`));
    assert.match(info.reason, /build-company-facts\.mjs/);
    old.exec(`DELETE FROM ${COMPANY_FACTS_META_TABLE}`);
    assert.match(companyFactsInfo(old).reason, /version unknown/);
    old.exec(`DROP TABLE ${COMPANY_FACTS_META_TABLE}`);
    assert.equal(companyFactsInfo(old).available, false);
  } finally { old.close(); }
  const lacking = open();
  try {
    lacking.exec(`CREATE TABLE ${COMPANY_FACTS_TABLE} (hojin_bango TEXT, source TEXT, items TEXT)`);
    const info = companyFactsInfo(lacking);
    assert.equal(info.available, false);
    assert.match(info.reason, /no column as_of, updated/);
  } finally { lacking.close(); }
});

t('the catalogue: each source says where it came from and what it must be credited with; the しょくばらぼ credit is the one its terms ask for and says the data was processed, the gBizINFO credit is the processed-content form of its terms (CC BY 4.0), and every source says the data was processed', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(FACT_SOURCES).map(([key, source]) => [key, source.kind])), {
    gbiz_basic: 'reported', gbiz_workplace: 'statutory disclosure', gbiz_certification: 'certification', shokuba: 'statutory disclosure', leader: 'reported',
  });
  assert.equal(FACT_SOURCES.gbiz_basic.url(A), `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${A}`);
  assert.equal(FACT_SOURCES.leader.url(A), FACT_SOURCES.gbiz_basic.url(A));
  assert.equal(FACT_SOURCES.shokuba.url(A), 'https://shokuba.mhlw.go.jp/');
  assert.match(FACT_SOURCES.shokuba.credit, /出典：職場情報総合サイト（しょくばらぼ）/);
  assert.match(FACT_SOURCES.shokuba.credit, /加工/);
  assert.equal(FACT_SOURCES.gbiz_basic.name, 'gBizINFO');
  for (const source of ['gbiz_basic', 'gbiz_workplace', 'gbiz_certification', 'leader']) {
    assert.equal(FACT_SOURCES[source].credit, '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成', `${source}: the form for edited content, 加工して作成, so that edited data does not look as if the government made it`);
  }
  for (const [source, info] of Object.entries(FACT_SOURCES)) assert.match(info.credit, /^出典：.*を加工して作成$/, `${source}: no value is shown without the words that say it was processed`);
});

t('the kinds of fact: only the address, the legal form and the closing come from the registry; what gBizINFO lists from filings and registrations is "reported", with the words that say it is not the register; what a company enters or writes itself is "self-description"', () => {
  assert.deepEqual(Object.keys(FACT_KINDS).sort(), ['certification', 'registry', 'reported', 'self-description', 'statutory disclosure']);
  assert.equal(FACT_KINDS.reported, 'gBizINFO掲載値。各府省への申請・届出や法人の登録による。登記簿の値ではない');
  for (const [kind, description] of Object.entries(FACT_KINDS)) assert.ok(typeof description === 'string' && description.length > 8, `${kind} is described`);
  const kindOf = (kind) => Object.entries(FACT_ITEMS).filter(([, item]) => item.kind === kind).map(([id]) => id).sort();
  assert.deepEqual(kindOf('registry'), ['address', 'closed', 'legal_form']);
  assert.deepEqual(kindOf('reported'), ['capital', 'employees', 'employees_by_sex', 'established', 'founded', 'industry', 'name_en', 'name_kana', 'representative']);
  assert.deepEqual(kindOf('self-description'), ['business_summary', 'securities'], 'the securities code is entered by the company');
  assert.deepEqual(kindOf('certification'), ['certifications']);
  assert.deepEqual(kindOf('statutory disclosure'), ['average_age', 'overtime', 'overtime_scheduled', 'paid_leave', 'pay_gap', 'tenure', 'women_managers', 'women_officers', 'women_share']);
  for (const [id, item] of Object.entries(FACT_ITEMS)) {
    assert.ok(item.label && typeof item.label === 'string', `${id} has a label`);
    assert.ok(FACT_KINDS[item.kind], `${id} has a kind that is described`);
  }
  assert.match(FACT_ITEMS.employees_by_sex.note, /合計と一致しないことがある/);
  assert.match(FACT_ITEMS.representative.note, /updated/, 'the date of the record is what tells that a representative may have changed since');
  assert.equal(FACT_ITEMS.securities.label.includes('市場'), false, 'no market any more');
});

t('the fixture helper of the tests writes the tables the reader reads (the shape of the table is held by this test and not only by the module that makes it), and a version of its own makes a table the reader refuses', () => {
  const db = open();
  try {
    addCompanyFacts(db, ROWS, { meta: { rows: 4 } });
    const reader = openCompanyFacts(db);
    assert.equal(reader.available, true, reader.reason);
    assert.deepEqual(reader.get(B), [{ source: 'gbiz_basic', as_of: '2026-10-09', updated: '2025-01-02', items: { employees: { total: 120 } } }]);
    assert.equal(reader.meta.rows, '4');
  } finally { db.close(); }
  const other = open();
  try {
    addCompanyFacts(other, ROWS, { version: 99 });
    assert.equal(companyFactsInfo(other).available, false);
  } finally { other.close(); }
});
