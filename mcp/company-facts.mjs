// What the data says about a company, in a side table of the database file: worked out once from gBizINFO and しょくばらぼ by build-company-facts.mjs (and by build-serving.mjs, for a
// serving file) and read by the server for get_company. One row for each source a company has something from, so that every fact is shown with where it came from and when:
//   company_facts       hojin_bango, source (a key of FACT_SOURCES), as_of (the day the data was taken from the source: the day of the download or of the API call, YYYY-MM-DD), updated (the day
//                       the source says its record changed, when it says so: gBizINFO's 更新年月日, the 更新日時 of しょくばらぼ), items (JSON, an object: see below)
//   company_facts_meta  key/value: version (FACTS_VERSION of the items below), built_at, and the counts
// The primary key is (hojin_bango, source), the table is a plain one (its rows are from a few hundred bytes to several KB, and in a WITHOUT ROWID table the larger ones spill into pages of their
// own: 14.8 MB against 11.6 MB for the 24,890 rows of 2026-10-15, 11.9 MB with today's items), and a company with nothing from a source has no row for it. A file without the table is served all the same (the
// tool says it has no facts); a table made by other rules (another version) is not used either: its items would mean something else. This is the pattern of flags.mjs.
//
// The items of a source are an object whose keys are fact ids (FACT_ITEMS says what each is called and what kind of thing it is). Numbers are numbers (the unit is in the id or the label), a
// value the source does not give is left out, never written as null, and text is the source's own words, cut where it says so:
//   gbiz_basic          employees {total}, employees_by_sex {men, women} (gBizINFO's own, and it need not add up to the total: 2,988 of the 6,201 companies that have all three do not, 471 of them by
//                       more than a fifth; they are two facts and are not made to agree), capital {yen}, established {date}, founded {year}, industry {codes: ['E'], names: ['製造業']} (日本標準産業分類の大分類),
//                       legal_form {code, name}, name_kana {text} (the reading in katakana) and name_en {text} (the English name) as gBizINFO has them (the names the company argument also matches: they
//                       are gBizINFO's values, so they are shown here, in the block that carries its credit, and nowhere else), address {text, postal_code}, business_summary {text, truncated} (the first 400 characters of what the company says of itself, as it wrote it; when its
//                       representative was taken out on request, only while the text is the one that was cleared of the name: leader-removals.mjs), closed {date, cause} (only for a corporation that is closed). A total of 0 is a gap in the source and is left out.
//   gbiz_workplace     tenure, average_age, overtime_scheduled, women_share, women_managers, women_officers: the figures below, of the workplace section of gBizINFO, except those that しょくばらぼ
//                       also has for the company (it wins: it names the group of workers, the period and the note of the company)
//   gbiz_certification certifications [{name, date, department, target, category}]: the certificates of the 届出・認定 section, the newest entry of each title (newest first); not the grades of the
//                       Digital Agency's 全省庁統一資格 and not 競争参加資格, which are procurement and not what the company is
//   shokuba            the figures below, certifications [{name, level, years, note}] (くるみん, プラチナくるみん, くるみんプラス, プラチナくるみんプラス, トライくるみん, トライくるみんプラス, えるぼし
//                       and its level, プラチナえるぼし, 健康経営銘柄, なでしこ銘柄, ユースエール, もにす: only those the company has), securities {code} (証券コード, as the company entered it; the
//                       市場区分 of the data is not carried: its codes are not explained anywhere that has been checked)
//   leader             representative {title, name}: the representative of the company as gBizINFO has it (company_leaders, which a step of the operator's pipeline loads); the one source that holds the name of a person
// The figures (the same ids in both sources) are lists of entries, one for each group of workers the company gave a figure for (scope: 正社員, 全体, パート, ... as the company wrote it; none when
// the source does not say), the first being the one the company put first, or single objects:
//   tenure [{scope, all, men, women}] (years; all is the average of the 正社員, men and women are for the group of workers named in scope), overtime [{scope, hours, basis, note}] (hours a month; basis: the legal overtime and the work on legal holidays together, on every entry; the
//   company's own note says more), overtime_scheduled [{hours}] (hours a month beyond the scheduled hours: another measure, not to be set against overtime), paid_leave [{scope, percent, days, note}],
//   women_share [{scope, percent, note}], women_managers {percent, women, total}, women_officers {percent, women, total}, pay_gap {all, regular, non_regular, period, note} (the women's pay as a
//   percentage of the men's, 100 being the same), average_age {years}. note is the company's own words (cut at 200 characters).
// Every fact has a kind (FACT_ITEMS; FACT_KINDS says what each kind means): the register, what gBizINFO lists from filings and registrations (reported), what a company is obliged to publish by
// law, certificates, and what a company writes or enters itself. A block of facts is not of one kind: gbiz_basic holds all of reported, registry and self-description.
// The server imports this file, so it imports nothing from outside the server's folder (what goes to a server is the import closure of server.mjs).
import { namesPerson } from './summary-names.mjs';

export const COMPANY_FACTS_TABLE = 'company_facts';
export const COMPANY_FACTS_META_TABLE = 'company_facts_meta';
export const FACTS_VERSION = 2; // 2: employees and employees_by_sex apart, the 正社員's tenure in its own entry, no market_code, the kind reported, a plain table
const COLUMNS = ['hojin_bango', 'source', 'as_of', 'updated', 'items'];
const HINT = 'make it with node mcp/build-company-facts.mjs';

// The sources, in the order a company's blocks come in. kind: what sort of data most of it is (FACT_ITEMS has the kind of each fact); name: how to call it; url: the page of the source for a
// company; credit: the words its terms ask to be shown with the data, wherever a value of the source is shown.
// short: the name of the source in a mark that goes with a sentence of the company's own words (企業自述（gBizINFO）：...), which is cut from its block and quoted alone (company-sheet.mjs, --source-text excerpt)
// gBizINFO: the terms of use (https://help.info.gbiz.go.jp/hc/ja/articles/4795140981406, updated 2025-12-22; the page answers tools with 403 and was read in a browser) are compatible with CC BY 4.0
// and allow commercial use; data that has been edited has to say so, in the form for processed content below, and must not look as if the government made it, so the 加工 wording goes with
// every value of gBizINFO that is shown, the representative included.
export const GBIZ_CREDIT = '出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成'; // also shown once by an answer that has a figure of gBizINFO outside the facts (a list of companies, get_job)
const gbizPage = (hojinBango) => `https://info.gbiz.go.jp/hojin/ichiran?hojinBango=${hojinBango}`;
export const FACT_SOURCES = Object.freeze({
  gbiz_basic: Object.freeze({ kind: 'reported', name: 'gBizINFO', short: 'gBizINFO', section: '基本情報', url: gbizPage, credit: GBIZ_CREDIT }),
  gbiz_workplace: Object.freeze({ kind: 'statutory disclosure', name: 'gBizINFO', short: 'gBizINFO', section: '職場情報', url: gbizPage, credit: GBIZ_CREDIT }),
  gbiz_certification: Object.freeze({ kind: 'certification', name: 'gBizINFO', short: 'gBizINFO', section: '届出・認定情報', url: gbizPage, credit: GBIZ_CREDIT }),
  // The page of the source is the top page of the site, not the company's own page: the raw data (shokuba_raw, 4,432 records of 491 columns, looked through on 2026-10-17) holds no id or address of
  // the company's page on the site. Its only keys are the 法人番号 and links of the company's own (企業ホームページ, the action plans, the Hello Work listings); a link built from a guess of the
  // site's address scheme would be a link nobody has checked. If the site is found to take the 法人番号 in an address, this is the one place to change.
  shokuba: Object.freeze({
    kind: 'statutory disclosure', name: '職場情報総合サイト（しょくばらぼ）', short: 'しょくばらぼ', section: null, url: () => 'https://shokuba.mhlw.go.jp/',
    credit: '出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成', // 政府標準利用規約2.0: the source, and a note that the data was processed
  }),
  leader: Object.freeze({ kind: 'reported', name: 'gBizINFO', short: 'gBizINFO', section: '基本情報', url: gbizPage, credit: GBIZ_CREDIT }),
});

// What each kind of fact means, for whoever has to say who stands behind a number (the answer to "who says so"). reported is the one that is easy to mistake for the register.
export const FACT_KINDS = Object.freeze({
  registry: '登記・法人番号の公的名簿に基づく値',
  reported: 'gBizINFO掲載値。各府省への申請・届出や法人の登録による。登記簿の値ではない',
  'statutory disclosure': '法令（女性活躍推進法、若者雇用促進法など）に基づき企業が公表した値',
  certification: '国などが行った認定・登録・届出',
  'self-description': '企業自身の記述・入力による値（第三者の確認を受けていない）',
});

// The facts, by id: how to call them, what kind of thing each is (a key of FACT_KINDS) and, where there is one, the caution to show with it.
export const FACT_ITEMS = Object.freeze({
  employees: { label: '従業員数', kind: 'reported' },
  employees_by_sex: { label: '従業員数の男女別', kind: 'reported', note: '男女別の人数は gBizINFO の別の項目で、従業員数の合計と一致しないことがある' },
  capital: { label: '資本金', kind: 'reported' },
  established: { label: '設立年月日', kind: 'reported' },
  founded: { label: '創業年', kind: 'reported' },
  industry: { label: '業種（日本標準産業分類の大分類）', kind: 'reported' },
  legal_form: { label: '法人種別', kind: 'registry' },
  name_kana: { label: '名称の読み（カタカナ）', kind: 'reported' },
  name_en: { label: '英語名称', kind: 'reported' },
  address: { label: '所在地（登記）', kind: 'registry' },
  business_summary: { label: '事業概要（企業自身の記述）', kind: 'self-description' },
  closed: { label: '登記記録の閉鎖', kind: 'registry' },
  tenure: { label: '平均継続勤務年数', kind: 'statutory disclosure' },
  overtime: { label: '月平均の法定時間外労働時間と法定休日労働時間の合計', kind: 'statutory disclosure' },
  overtime_scheduled: { label: '月平均所定外労働時間', kind: 'statutory disclosure' },
  paid_leave: { label: '年次有給休暇取得率', kind: 'statutory disclosure' },
  women_share: { label: '労働者に占める女性労働者の割合', kind: 'statutory disclosure' },
  women_managers: { label: '管理職に占める女性の割合', kind: 'statutory disclosure' },
  women_officers: { label: '役員に占める女性の割合', kind: 'statutory disclosure' },
  pay_gap: { label: '男女の賃金の差異（男性の賃金を100としたときの女性の賃金の割合）', kind: 'statutory disclosure' },
  average_age: { label: '従業員の平均年齢', kind: 'statutory disclosure' },
  certifications: { label: '認定・届出・表彰', kind: 'certification' },
  securities: { label: '証券コード（企業の入力）', kind: 'self-description' },
  representative: { label: '代表者', kind: 'reported', note: 'gBizINFOの記録が最後に更新された日（updated）が古い場合、現在の代表者と異なることがある' },
});

export function createCompanyFactsTables(db) {
  db.exec(`CREATE TABLE ${COMPANY_FACTS_TABLE} (
      hojin_bango TEXT NOT NULL, source TEXT NOT NULL, as_of TEXT, updated TEXT, items TEXT NOT NULL CHECK (json_valid(items)),
      PRIMARY KEY (hojin_bango, source)
    );
    CREATE TABLE ${COMPANY_FACTS_META_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
}

// rows: [{hojin_bango, source, as_of, updated, items}] with items an object
export function insertCompanyFacts(db, rows) {
  const put = db.prepare(`INSERT INTO ${COMPANY_FACTS_TABLE} (hojin_bango, source, as_of, updated, items) VALUES (?, ?, ?, ?, ?)`);
  for (const row of rows) put.run(row.hojin_bango, row.source, row.as_of ?? null, row.updated ?? null, JSON.stringify(row.items));
}

export function writeCompanyFactsMeta(db, meta = {}) {
  const put = db.prepare(`INSERT INTO ${COMPANY_FACTS_META_TABLE} (key, value) VALUES (?, ?)`);
  for (const [key, value] of Object.entries({ version: FACTS_VERSION, ...meta })) put.run(key, String(value));
}

// Makes the tables again with `rows` and the description `meta` (the version is added), in one transaction (the file must be open for writing).
export function putCompanyFacts(db, rows, meta = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`DROP TABLE IF EXISTS ${COMPANY_FACTS_TABLE}; DROP TABLE IF EXISTS ${COMPANY_FACTS_META_TABLE}`);
    createCompanyFactsTables(db);
    insertCompanyFacts(db, rows);
    writeCompanyFactsMeta(db, meta);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// -> {available, reason, meta}: does the file have the table, in the shape this server reads, made by the rules of this version?
export function companyFactsInfo(db) {
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  if (!have.has(COMPANY_FACTS_TABLE)) return { available: false, reason: `the file has no table ${COMPANY_FACTS_TABLE} (${HINT})`, meta: null };
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(COMPANY_FACTS_TABLE).map((c) => c.name));
  const lacking = COLUMNS.filter((column) => !columns.has(column));
  if (lacking.length) return { available: false, reason: `table ${COMPANY_FACTS_TABLE} has no column ${lacking.join(', ')} (${HINT})`, meta: null };
  const meta = have.has(COMPANY_FACTS_META_TABLE) ? Object.fromEntries(db.prepare(`SELECT key, value FROM ${COMPANY_FACTS_META_TABLE}`).all().map((r) => [r.key, r.value])) : {};
  if (meta.version !== String(FACTS_VERSION)) {
    return { available: false, reason: `${COMPANY_FACTS_TABLE} was made by version ${meta.version ?? 'unknown'} of the facts, this server reads version ${FACTS_VERSION} (${HINT})`, meta };
  }
  return { available: true, reason: null, meta };
}

// The reader of a server: {available, reason, meta, get(hojin_bango)}. get gives the blocks of a company, [{source, as_of, updated, items}] in the order of FACT_SOURCES, items as an object;
// [] for a company with no rows, and for a file whose table is not available. With leaders: false the rows of the source leader are not read (the server's switch that hides the names),
// and a business summary that names a person is not given either (summary-names.mjs; a block with nothing left is not given): hidden is shown nowhere, and the summaries are shown as the
// company wrote them, names and all, when the representatives are shown. The SQL is fixed: the company is the only thing that is bound.
export function openCompanyFacts(db, { leaders = true } = {}) {
  const info = companyFactsInfo(db);
  if (!info.available) return { ...info, get: () => [] };
  const select = db.prepare(`SELECT source, as_of, updated, items FROM ${COMPANY_FACTS_TABLE} WHERE hojin_bango = ?${leaders ? '' : " AND source <> 'leader'"}`);
  const order = Object.keys(FACT_SOURCES);
  const rank = (source) => (order.includes(source) ? order.indexOf(source) : order.length);
  const hidden = (items) => { // the items without the summary that names a person
    if (typeof items.business_summary?.text === 'string' && namesPerson(items.business_summary.text)) delete items.business_summary;
    return items;
  };
  return {
    ...info,
    get: (hojinBango) => select.all(hojinBango).sort((a, b) => rank(a.source) - rank(b.source))
      .map((r) => ({ source: r.source, as_of: r.as_of, updated: r.updated, items: leaders ? JSON.parse(r.items) : hidden(JSON.parse(r.items)) }))
      .filter((block) => leaders || Object.keys(block.items).length > 0),
  };
}
