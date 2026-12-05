// The read-only side of the database file (the loader of the main database makes it, a step of the operator's pipeline): every SQL statement of the server is in this file (the check of the search index at start is in
// search-index.mjs, and the read of the table company_aliases in company-names.mjs: fixed statements, no values; the conditions on job_fields are fixed fragments of fields.mjs,
// which this file and the vector search run with their values bound), every value reaches SQLite as a bound parameter, and the only text that is spliced into SQL is made from fixed fragments (a list of `$name` placeholders, the
// ai_restricted condition, the conditions of fields.mjs). Nothing a model sends is ever SQL, and none of it is FTS5 syntax either: what is bound to MATCH is made by fold.mjs
// from quoted tokens of hex digits, whatever the model wrote.
//
// A file can be marked as invented: every company, posting and figure in it is made up (the fictional sample of this repository, which anyone can build and serve). The mark is a table:
//   dataset_meta  key TEXT PRIMARY KEY, value TEXT (WITHOUT ROWID, as serving_meta): the row ('fictional', 'true') marks the file, ('fictional', 'false') says that it is not marked; other
//                 keys are the builder's (a name, a licence) and are not read. A file without the table is not marked; no file of the live service has one.
// A builder marks a file with: CREATE TABLE dataset_meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID; INSERT INTO dataset_meta (key, value) VALUES ('fictional', 'true').
// A table that is there and does not say 'true' or 'false' for fictional (another value, no such row, other columns) stops the start (readDataset): a mark that cannot be read is no reason to serve
// invented data as real. build-serving.mjs copies the table into a serving file.
// A marked file is served as any other, except that the server says so: its title, the last sentence of its instructions, a line of its start log, and the first key or line of every answer of a
// tool (tools.mjs FICTIONAL, server.mjs). A request that the protocol layer rejects before a tool runs (an argument that fails the input schema) gets the SDK's error, which has none.
// And get_company and get_job show no credit line and no page of gBizINFO or しょくばらぼ, and every name of one in a sheet, its note on a company with no facts and the guide is followed by
// "(fictional sample)", as is every explanation of a kind of fact (company-sheet.mjs, tools.mjs): an invented figure never stands under the name of a real source.
import { openCompanyFacts } from './company-facts.mjs';
import { ALIAS_TABLE, MIN_ALIAS_CHARS, NAMED_EXACTLY_BY, createCompanyNames, readAliases, squash } from './company-names.mjs';
import { StartupError, ToolError, isHotJournal, journalStartupMessage } from './errors.mjs';
import { EXCLUSION_TABLE, readExclusions } from './exclusions.mjs';
import { countFacets, facetsAvailable, loadFacets } from './facets.mjs';
import { EXPERIENCE_COLUMN, LAYER4_COLUMNS, OVERTIME_COLUMN, OVERTIME_SCOPE_COLUMN, companyTagsInfo, fieldsInfo, foldedHas, indexParts, layer4Info, notPartTimeOnly, placesInfo, prefecturesOf, processedColumn, typesOf } from './fields.mjs';
import { flagsInfo } from './flags.mjs';
import { matchExpression } from './fold.mjs';
import { idSources, parseJobId, urlHash } from './ids.mjs';
import { pageKind } from '../fields/page-kind.mjs';
import { FLAGS_VERSION, LIST_PAGE, orderPostings } from './posting-rules.mjs';
import { readRemovalList } from './removals.mjs';
import { INDEX_TABLE, META_TABLE, checkIndex } from './search-index.mjs';
import { wordIn } from './search.mjs';
import { SERVING_TABLE, readServingMeta } from './serving.mjs';
import { namesPerson } from './summary-names.mjs';
import { closedTextInfo, jstDay, passed, validThroughInfo } from './valid-through.mjs';

const REQUIRED = {
  jobs: 'the loader of the main database loads the postings, from the output of Layer 3',
  companies: 'the loader of the main database loads the companies',
  careers: 'the loader of the main database loads the careers sites',
};
// ... and the trigram index of the main file, which a serving file (build-serving.mjs) is made without: it has the search index and nothing else to search with
const TRIGRAM_INDEX = { jobs_fts: 'the loader of the main database makes it together with jobs' };

// The columns the tools read; a database that lacks one was made by an older loader of the main database and is refused at start (a missing column would otherwise show up as a
// confusing SQL error in the middle of a conversation).
export const COLUMNS = {
  jobs: ['hojin_bango', 'final_url', 'source', 'page_type', 'title', 'location', 'employment_type', 'date_posted', 'text', 'fetched_at', 'text_truncated', 'ai_restricted'],
  companies: ['hojin_bango', 'name', 'employee_number', 'company_url', 'shokuba_url'],
  careers: ['hojin_bango', 'site_url', 'site_final_url'],
};
// the employment types and the part-time-only mark of the posting come with it when the file has job_fields (fields.mjs), the extracted fields when it has their columns (and the
// ones that came later, those that carry conditions and those that are only shown, when it has those), and the prefectures when it has theirs; they are NULL (and 0) when it has not
const jobColumns = (fields, layer4, places, flags, valid = false) => `j.rowid AS rid, ${COLUMNS.jobs.map((c) => `j.${c}`).join(', ')}, ${fields ? 'f.employment_types, f.part_time_only' : 'NULL AS employment_types, 0 AS part_time_only'}${layer4.available ? `, ${[...LAYER4_COLUMNS, ...layer4.optional, ...layer4.shown, ...(layer4.provenance ? ['llm_at'] : [])].map((c) => `f.${c}`).join(', ')}` : ''}${places.available ? ', f.prefectures, f.location_scope' : ''}${places.available && places.source ? ', f.location_source' : ''}${places.available && places.estimates ? ', f.estimated_prefecture' : ''}${flags.available ? ', g.new_grad AS new_grad, g.asks_experience AS asks_experience' : ''}${valid ? ', vt.valid_through AS valid_through' : ''}`; // ... and the day the page gives as validThrough, when the file has the table (valid-through.mjs)
const validJoin = (valid) => (valid ? ' LEFT JOIN job_valid_through vt ON vt.hojin_bango = j.hojin_bango AND vt.final_url = j.final_url' : '');
const fieldsJoin = (fields) => (fields ? ' LEFT JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url' : '');
const flagsJoin = (flags) => (flags.available ? ' LEFT JOIN job_flags g ON g.hojin_bango = j.hojin_bango AND g.final_url = j.final_url' : '');
export const MAX_EXAMINED = 5_000; // how many candidate postings one search reads before it stops; stopping with fewer results than asked for is reported as `partial`
export const SCAN_WINDOW = 1_000; // a scan of texts reads this many rows of jobs at a time and looks at the clock between two windows
export const MAX_SCAN_ROWS = 100_000; // ... and gives up after this many rows (`partial`) ...
export const MAX_SCAN_MS = 300; // ... or this many milliseconds: a search is one thread of a server that also answers other calls
const TITLE_WEIGHT = 5; // bm25 weight of a hit in the title against one in the text (the trigram index of the postings)
const INDEX_TITLE_WEIGHT = 50; // ... and in the search index. Measured on 113,000 postings: at 5 a common term (東京) has the term in the title of 3 of its first 12 results and a text that
// mentions it many times beats a title that has it once; at 50 the first results are those that have it in the title, as they were before the index, and the rest follow by bm25
export const MAX_GRAMS = 500; // a 2-character term that starts more trigrams than this is too common to be looked up through them
// ... and one whose trigrams are listed in more postings than this (summed over the trigrams) is found sooner by reading texts until enough turn up. Measured on 46,000
// postings: ranking by bm25 costs about 10 ms per 1,000 listed postings, while reading texts costs about 9 ms to find ten postings of a term that 1% of them have; below
// 1,000 the index wins and, above all, a term that no text has is answered at once instead of after reading every text (350 ms).
export const MAX_FTS_DOCS = 1_000;
export const MAX_COMPANIES = 100; // a company filter that names more companies than this is refused: it is a typo or a word that is in every name

// ---- the mark of a file whose data are invented (see the top of this file) -------------------------------------------------------------------------------------------------
export const DATASET_TABLE = 'dataset_meta';
// -> {fictional}: is the file marked as invented? Throws an Error that says what is wrong when the table is there and does not say 'true' or 'false' for fictional.
export function readDataset(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(DATASET_TABLE)) return { fictional: false };
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(DATASET_TABLE).map((c) => c.name));
  const shaped = columns.has('key') && columns.has('value');
  const row = shaped ? db.prepare(`SELECT value FROM ${DATASET_TABLE} WHERE key = 'fictional'`).get() : undefined;
  if (row?.value === 'true' || row?.value === 'false') return { fictional: row.value === 'true' };
  const wrong = !shaped ? 'has no columns key and value' : row ? `says fictional ${JSON.stringify(row.value)}` : 'has no row fictional';
  throw new Error(`the table ${DATASET_TABLE} ${wrong}: a file whose data are invented is marked with the row ('fictional', 'true'), and ('fictional', 'false') says that it is not; a mark that cannot be read is not served`);
}

// ---- pieces of SQL for the search ----------------------------------------------------------------------------------------------------------------------------------
// A term is looked for in every spelling it can have (search.mjs spellings()). lower() of SQLite folds ASCII only, so a spelling that holds full-width capitals is compared
// in both cases; everything else is compared after lower() of the column, or without it where the spelling has no ASCII letter that lower() could matter for.
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const needles = (spelling) => [...new Set([asciiLower(spelling), asciiLower(spelling.toUpperCase())])];
const phrase = (text) => `"${text.replaceAll('"', '""')}"`; // one FTS5 string: quotes doubled, so that nothing in it is syntax
const group = (spellings) => (spellings.length === 1 ? phrase(spellings[0]) : `(${spellings.map(phrase).join(' OR ')})`);
const codePoints = (s) => [...s].length;

// A statement under construction. node:sqlite refuses a named parameter that the statement does not mention, so every placeholder is used exactly once: a fragment that
// needs the same value in two places binds it twice.
function builder() {
  const params = {};
  let n = 0;
  return { params, bind(value) { const name = `p${n++}`; params[name] = value; return `$${name}`; } };
}

// Is the term in the title? Exact: for a 2-letter word the stand-alone rule is applied here, in SQL (word_in, see openStore), in every spelling of it, so no other word that
// holds its letters is ever a candidate. The cheap test for the letters (instr, LIKE) goes first and rejects the titles and texts that do not even hold them.
function titleHit(term, q) {
  const parts = [];
  for (const spelling of term.variants) {
    const holds = needles(spelling).map((n) => `instr(${/[a-z]/.test(n) ? 'lower(j.title)' : 'j.title'}, ${q.bind(n)}) > 0`);
    parts.push(term.word ? `(CASE WHEN ${holds.join(' OR ')} THEN word_in(j.title, ${q.bind(spelling)}) ELSE 0 END)` : holds.join(' OR '));
  }
  return `(${parts.join(' OR ')})`;
}

// Is the term in the text? Exact in the same way. LIKE folds ASCII case without copying the text, which makes it the cheapest test for letters and digits.
function textHit(term, q) {
  const parts = [];
  for (const spelling of term.variants) {
    const holds = needles(spelling).map((n) => (/^[a-z0-9]+$/.test(n) ? `j.text LIKE ${q.bind(`%${n}%`)}` : /[a-z]/.test(n) ? `instr(lower(j.text), ${q.bind(n)}) > 0` : `instr(j.text, ${q.bind(n)}) > 0`));
    parts.push(term.word ? `(CASE WHEN ${holds.join(' OR ')} THEN word_in(j.text, ${q.bind(spelling)}) ELSE 0 END)` : holds.join(' OR '));
  }
  return `(${parts.join(' OR ')})`;
}

export async function openStore(config, tuning = {}, log = () => {}, now = () => new Date()) {
  const maxGrams = tuning.maxGrams ?? MAX_GRAMS, maxFtsDocs = tuning.maxFtsDocs ?? MAX_FTS_DOCS, maxExamined = tuning.maxExamined ?? MAX_EXAMINED;
  const scanWindow = tuning.scanWindow ?? SCAN_WINDOW, maxScanRows = tuning.maxScanRows ?? MAX_SCAN_ROWS, maxScanMs = tuning.maxScanMs ?? MAX_SCAN_MS;
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { throw new StartupError('node:sqlite is not available on this Node (this server needs Node 24 or later)'); }
  let db;
  try {
    db = new DatabaseSync(config.db, { readOnly: true, timeout: 30_000 });
  } catch (e) {
    throw new StartupError(`cannot open ${config.db} read-only: ${e.message}`);
  }
  let excluded = { rowids: [], byReason: {} }; // the postings the operator has taken out of service (exclusions.mjs): their rowids, found once at start
  let visibleRows = ''; // ... and the condition that leaves them out
  let servedSql = ''; // what is served at all, as a condition on jobs under the name j (restricted, excluded, part-time only: the operator's settings): for the vector index to tell which served postings it cannot rank
  let companies, names, aliases, sources, jobCount, employers, datedCount = 0, collected = null, newGradCount = 0, asksCount = 0, fields, partTimeOnlyCount = 0, extractedCount = 0, placedCount = 0, estimatedCount = 0, textCount = 0, serving = null, trigram = true;
  let restrictedHeld = 0; // the restricted postings a serving file made with --keep-restricted holds (public mode does not serve them)
  let listPageRowids = []; // the careers pages that list several openings (page_type jd_list) that are served and are not one posting by a mark of a detail page: the tools that rank put them after every other result and count them (posting-rules.mjs isListPage)
  let listPagesTyped = 0, listPagesSingle = 0; // ... how many rows are typed jd_list, and how many of them are one posting after all (fields/page-kind.mjs); the latter are postings for every purpose
  const singlesByCompany = new Map(); // hojin_bango -> how many of those a company has (postingCounts)
  let layer4 = { available: false, reason: 'the file has no table job_fields', optional: [], shown: [], provenance: false }, places = { available: false, reason: 'the file has no table job_fields' };
  let companyTags = { available: false, reason: 'the file has no table company_tags', secondary: false }, taggedCount = 0;
  let flags = { available: false, reason: 'the file has no table job_flags' };
  let validThrough = { available: false, reason: 'the file has no table job_valid_through' }, validCount = 0, validPassedNow = 0; // the days the pages give as validThrough (valid-through.mjs), how many postings served have one, how many have passed
  let closedText = { available: false, reason: 'the file has no table job_closed_text' }; // the pages whose own text says that applications are closed (valid-through.mjs closedNoticeOf): their notice by rowid, for the postings that are served
  const closedByRowid = new Map();
  let removalList = { present: false, source: null, rows: [] }; // the postings taken out of service (removals.mjs): job_removals of a serving file, or job_exclusions of a main file
  let companyFacts = { available: false, reason: 'the file has no table company_facts', meta: null, get: () => [] }; // what the data says of a company (company-facts.mjs), for get_company
  let dataset = { fictional: false }; // the mark of a file whose data are invented (dataset_meta: readDataset)
  const tagOf = new Map(); // hojin_bango -> {tag, secondary}: a company is judged once, there are a few thousand
  try {
    // word_in(text, word): is the 2-letter word in the text with no letter or digit next to it? (search.mjs wordIn; faster than a pattern of SQLite's, which has to try every position)
    db.function('word_in', { deterministic: true }, wordIn);
    db.function('folded_has', { deterministic: true }, foldedHas); // the location condition of fields.mjs: the text as the search folds it contains the term
    const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    serving = have.has(SERVING_TABLE) ? readServingMeta(db) : null;
    dataset = readDataset(db);
    trigram = have.has('jobs_fts');
    if (serving && serving.kept === 'restricted') restrictedHeld = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE +ai_restricted IS NOT 0').get().n;
    const required = { ...REQUIRED, ...(serving ? {} : TRIGRAM_INDEX) }; // only a serving file may lack the trigram index
    const missing = Object.keys(required).filter((t) => !have.has(t));
    if (missing.length) throw new StartupError(`${config.db} has no ${missing.map((t) => `table ${t}`).join(', ')} (${required[missing[0]]})`);
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const have = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name));
      const lacking = columns.filter((c) => !have.has(c));
      if (lacking.length) throw new StartupError(`${config.db}: table ${table} has no column ${lacking.join(', ')}; the file was made by an older loader of the main database, run the current one on it`);
    }
    // The companies are few (a few thousand) and every result shows a name: they live in memory, which also makes the company filter independent of how SQLite compares text.
    companies = new Map(db.prepare(`SELECT c.hojin_bango, c.name, c.employee_number, c.company_url, c.shokuba_url, a.site_final_url, a.site_url
      FROM companies c LEFT JOIN careers a ON a.hojin_bango = c.hojin_bango`).all().map((r) => [r.hojin_bango, {
      name: r.name ?? null,
      hojin_bango: r.hojin_bango,
      employees: r.employee_number ?? null,
      // the registered homepage (gBizINFO, then しょくばらぼ); failing both, the site the careers finder resolved, which may be a recruiting site
      site_url: r.company_url || r.shokuba_url || r.site_final_url || r.site_url || null,
    }]));
    // ... and so are the names they are found by: the registered name, and the other names of the table company_aliases (company-names.mjs) when the file has it
    const read = readAliases(db);
    names = createCompanyNames([...companies.values()], read.rows);
    aliases = !read.available ? { available: false, reason: read.reason } : names.used.companies ? { available: true, reason: null, ...names.used } : { available: false, reason: `no row of ${ALIAS_TABLE} fits a company of this file` };
    // the facts of the companies (company-facts.mjs): the representatives are read unless the operator hides them, and then the business summaries that name a person are not read either
    companyFacts = openCompanyFacts(db, { leaders: config.leaders === 'show' });
    validThrough = tuning.validThrough === false ? { available: false, reason: 'switched off' } : validThroughInfo(db);
    closedText = tuning.closedText === false ? { available: false, reason: 'switched off' } : closedTextInfo(db);
    removalList = readRemovalList(db); // read once, at start, as the exclusions are (a change of the table is seen after a restart)
    // what the tools can serve: not the postings that public mode withholds, nor (unless the operator says otherwise) those that offer nothing but part-time work
    fields = fieldsInfo(db);
    if (fields.available) partTimeOnlyCount = db.prepare('SELECT COUNT(*) AS n FROM job_fields WHERE part_time_only = 1').get().n; // in a serving file: the ones that are in it
    // The postings of the table job_exclusions are in no answer, whatever the mode: their rowids are listed in the condition (a handful of integers of our own; a condition on the table itself
    // costs 80 ms on every count of 123,000 postings, this one 5 ms) and a change of the table is seen after a restart
    excluded = readExclusions(db);
    const notExcluded = excluded.rowids.length ? ` AND j.rowid NOT IN (${excluded.rowids.join(', ')})` : '';
    visibleRows = notExcluded;
    const visibleNow = `${config.servesRestricted ? '' : ' AND j.ai_restricted = 0'}${notExcluded}${config.hidesPartTimeOnly && fields.available ? ` AND ${notPartTimeOnly.sql('j')}` : ''}`;
    servedSql = visibleNow;
    // Their rowids are listed once, here: a ranked list is put in three groups (the postings, those whose page says that applications are closed, the pages) by asking this set, not the table (a set of 5,500
    // rowids against a read of every row of a list of 125,000). The pages are rows like any other for every count and every filter.
    // A page typed jd_list is one posting after all when its title, its address or its first lines say so (fields/page-kind.mjs: of 100 rows read at random 48 were; the marks found 1,487 of the 5,545 rows of the
    // serving file 2026-10-19a, and of 100 of those read, 100 were): it is a posting here, not ranked last, not labelled, not counted as a page. The others are as the crawler typed them.
    for (const r of db.prepare(`SELECT j.rowid AS rid, j.hojin_bango AS company, j.final_url, j.title, j.text FROM jobs j WHERE j.page_type = '${LIST_PAGE}'${visibleNow} ORDER BY j.rowid`).iterate()) {
      listPagesTyped++;
      if (pageKind(r).kind === 'single') { listPagesSingle++; singlesByCompany.set(r.company, (singlesByCompany.get(r.company) ?? 0) + 1); } else listPageRowids.push(r.rid);
    }
    // the extracted fields (Layer 4): looked at postings have a salary_period (the enum columns are 'unspecified' where the text says nothing), the others NULL
    if (fields.available) layer4 = layer4Info(db);
    if (layer4.available) extractedCount = db.prepare(`SELECT COUNT(*) AS n FROM jobs j WHERE 1 = 1${visibleNow} AND EXISTS (SELECT 1 FROM job_fields f WHERE f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url AND f.${processedColumn(layer4)} IS NOT NULL)`).get().n;
    // the prefectures (a builder of its own): a posting it looked at has a list in job_fields.prefectures, possibly empty, the others NULL
    if (fields.available) places = placesInfo(db);
    if (places.available) {
      placedCount = db.prepare(`SELECT COUNT(*) AS n FROM jobs j WHERE 1 = 1${visibleNow} AND EXISTS (SELECT 1 FROM job_fields f WHERE f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url AND f.prefectures IS NOT NULL)`).get().n;
      // the columns and the table are made by the first run of the field build, before anything is written to them: a condition that can find nothing is not offered
      if (!placedCount) places = { available: false, reason: 'the columns and the table are there, but no posting that is served has been looked at yet' };
      else if (places.source || places.estimates) {
        // the two columns that came later are used when the file has values in them: the table of today has the columns from the first run, and a file without companies has no head office
        const counted = db.prepare(`SELECT ${places.source ? "COALESCE(SUM(f.location_source = 'text'), 0)" : '0'} AS text, ${places.estimates ? 'COALESCE(SUM(f.estimated_prefecture IS NOT NULL), 0)' : '0'} AS estimated
          FROM jobs j JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url WHERE 1 = 1${visibleNow}`).get();
        textCount = counted.text;
        estimatedCount = counted.estimated;
        places = { ...places, source: textCount > 0, estimates: estimatedCount > 0 };
      }
    }
    // the type of each company (a model judged it once, in a step of the operator's pipeline); the conditions on it ask the table, the results show it from memory
    companyTags = companyTagsInfo(db);
    if (companyTags.available) {
      for (const r of db.prepare(`SELECT hojin_bango, tag${companyTags.secondary ? ', secondary' : ''} FROM company_tags`).all()) tagOf.set(r.hojin_bango, { tag: r.tag, secondary: r.secondary ?? null });
      taggedCount = db.prepare(`SELECT COUNT(DISTINCT j.hojin_bango) AS n FROM jobs j JOIN company_tags t ON t.hojin_bango = j.hojin_bango WHERE 1 = 1${visibleNow}`).get().n;
      if (!taggedCount) { companyTags = { available: false, reason: 'the table company_tags is there, but no company that has postings is tagged yet', secondary: false }; tagOf.clear(); }
    }
    // the flags of the postings (flags.mjs): who the title is aimed at, and which postings that state no years ask for experience; the caller may switch them off (the oracle)
    flags = tuning.flags === false ? { available: false, reason: 'switched off', off: true } : flagsInfo(db);
    if (flags.available) {
      const statesYears = layer4.optional.includes('required_experience_years') ? ' AND NOT EXISTS (SELECT 1 FROM job_fields f WHERE f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url AND f.required_experience_years IS NOT NULL)' : '';
      ({ newGrad: newGradCount, asks: asksCount } = db.prepare(`SELECT COALESCE(SUM(g.new_grad IS NOT NULL), 0) AS newGrad, COALESCE(SUM(g.asks_experience = 1${statesYears}), 0) AS asks FROM job_flags g JOIN jobs j ON j.hojin_bango = g.hojin_bango AND j.final_url = g.final_url WHERE 1 = 1${visibleNow}`).get());
    }
    // the days the pages give as validThrough, of the postings that are served: how many, and how many have passed today (in Japan)
    if (validThrough.available) {
      ({ n: validCount, passed: validPassedNow } = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(vt.valid_through < ?), 0) AS passed FROM job_valid_through vt JOIN jobs j ON j.hojin_bango = vt.hojin_bango AND j.final_url = vt.final_url WHERE 1 = 1${visibleNow}`).get(jstDay(now())));
    }
    // the notices that the texts of the pages print (a few hundred in a hundred thousand): read once, of the postings that are served, so that a ranking can put them last without reading a row
    if (closedText.available) {
      for (const r of db.prepare(`SELECT j.rowid AS rid, c.notice AS notice FROM job_closed_text c JOIN jobs j ON j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url WHERE 1 = 1${visibleNow}`).iterate()) closedByRowid.set(r.rid, r.notice);
    }
    sources = db.prepare(`SELECT DISTINCT j.source FROM jobs j WHERE j.source IS NOT NULL${visibleNow} ORDER BY j.source`).all().map((r) => r.source);
    ({ jobs: jobCount, companies: employers } = db.prepare(`SELECT COUNT(*) AS jobs, COUNT(DISTINCT j.hojin_bango) AS companies FROM jobs j WHERE 1 = 1${visibleNow}`).get());
    // the postings that say when they were posted (sort newest): a date as posting-rules.mjs reads it, YYYY-MM-DD and not after the day the posting was fetched; and, in the same pass over the
    // file (the day of the fetch is read from every row either way), the first and the last day any of the postings that are served was fetched
    const DAY = "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'";
    const scan = db.prepare(`SELECT COALESCE(SUM(j.date_posted GLOB ${DAY} AND NOT (COALESCE(j.fetched_at GLOB ${DAY}, 0) AND substr(j.date_posted, 1, 10) > substr(j.fetched_at, 1, 10))), 0) AS dated,
      MIN(CASE WHEN j.fetched_at GLOB ${DAY} THEN substr(j.fetched_at, 1, 10) END) AS first, MAX(CASE WHEN j.fetched_at GLOB ${DAY} THEN substr(j.fetched_at, 1, 10) END) AS last FROM jobs j WHERE 1 = 1${visibleNow}`).get();
    datedCount = scan.dated;
    collected = scan.first ? { from: scan.first, to: scan.last } : null;
  } catch (e) {
    db.close();
    throw e instanceof StartupError ? e : isHotJournal(e) ? new StartupError(journalStartupMessage(config.db)) : new StartupError(`cannot read ${config.db}: ${e.message}`);
  }
  const listPageSet = new Set(listPageRowids); // the rowids as a set (made once, not at every call)

  // ai_restricted = 0 in a public deployment: a row with no verdict (NULL) counts as restricted, as it does for the vector index.
  // The unary + keeps SQLite from choosing the jobs_ai_restricted index for this test: nearly every row passes it, and the index would turn a search that starts from
  // the full-text index or from a rowid range into a walk over every row (measured: the same search took 2.5 times as long in public mode).
  const visible = `${config.servesRestricted ? '' : ' AND +j.ai_restricted = 0'}${visibleRows}`;
  // ... for a statement that lists or counts every match, with the snapshot of orderData at hand: the rows that the mode does not serve (restricted, or with no verdict) are the list that the snapshot holds, empty for
  // a file made without restricted postings, and the clause is then left out. On the serving file 2026-10-28b a call that looks the postings up in job_fields took 150 ms with the test of ai_restricted and 73 ms without.
  const visibleBy = (q, snapshot) => {
    if (snapshot === null || snapshot.hiddenJson === null) return visible;
    return `${snapshot.hiddenCount === 0 ? '' : ` AND j.rowid NOT IN (SELECT value FROM json_each(${q.bind(snapshot.hiddenJson)}))`}${visibleRows}`;
  };
  const keysOfCompany = db.prepare(`SELECT rowid AS rid, final_url FROM jobs j WHERE hojin_bango = ?${visible}`); // only what may be served takes part in resolving an id: a hidden posting is not counted
  // Reading a posting is never refused for being part-time only (get_job answers for any id that may be served); the tools test the conditions of the call on the row.
  const jobByRowid = db.prepare(`SELECT ${jobColumns(fields.available, layer4, places, flags, validThrough.available)} FROM jobs j${fieldsJoin(fields.available)}${flagsJoin(flags)}${validJoin(validThrough.available)} WHERE j.rowid = ?${visible}`);
  const jobByKey = db.prepare(`SELECT ${jobColumns(fields.available, layer4, places, flags, validThrough.available)} FROM jobs j${fieldsJoin(fields.available)}${flagsJoin(flags)}${validJoin(validThrough.available)} WHERE j.hojin_bango = ? AND j.final_url = ?${visible}`);
  const companyType = (hojinBango) => { const t = companyTags.available ? tagOf.get(hojinBango) : undefined; return t ? { company_type: t.tag, ...(companyTags.secondary && t.secondary ? { company_type_secondary: t.secondary } : {}) } : {}; };
  // The refusal of a company text that no company is called and that is no part of a name (a fix after the data audit of 2026-10-23): it says that nothing was searched, names up to MAX_SUGGESTIONS companies whose names look like the
  // text, with their 法人番号 and the other name they look like, for the model to ask the user about (it must not take one itself), and what to try.
  const LOOKS_LIKE = { name_en: 'English name', site: 'website name', kana: 'reading' };
  const noCompanyMessage = (asked, given, aliased) => {
    const similar = names.suggest(given).map(({ id, via }) => `${companies.get(id).name} (${via ? `${LOOKS_LIKE[via.kind]} ${JSON.stringify(via.text)}; ` : ''}法人番号 ${id})`);
    const tried = !aliases.available ? 'no registered name is the same as it or has it as a part'
      : aliased ? 'no registered name, reading, English name or website name is the same as it or has it as a part'
        : `no registered name is the same as it or has it as a part (a reading, English name or website name is looked up only from ${MIN_ALIAS_CHARS} characters)`;
    const distinctive = 'Try the distinctive part of the Japanese name without 株式会社 (トルミ rather than トルミ自動車株式会社)';
    const others = aliases.available ? ', its reading in katakana, the name its website uses (torumi), or the 13-digit 法人番号' : ', or the 13-digit 法人番号';
    return `No company in jobContext is called ${JSON.stringify(asked)}: ${tried}. Nothing was searched.${similar.length ? ` Names that look like it, none of them the same: ${similar.join('; ')}. Ask the user whether one of them is the company they mean; do not use one without asking.` : ' No name in jobContext looks like it either.'} ${distinctive}${others}. The company may not be in jobContext at all.`;
  };
  // the type of the company comes with the posting that was read: the last word of the conditions on it
  // ... and whether the page's own deadline has passed (today in Japan, by the clock of the server): the day, or null. Such a posting is flagged and not left out (the owner's rule of 2026-10-17).
  const decorate = (row) => {
    if (row && companyTags.available) { const t = tagOf.get(row.hojin_bango); row.company_tag = t?.tag ?? null; row.company_secondary = t?.secondary ?? null; }
    if (row && validThrough.available) row.valid_through_passed = passed(row.valid_through, jstDay(now())) ? row.valid_through : null;
    if (row && closedText.available) row.closed_text = closedByRowid.get(row.rid) ?? null; // the notice the page prints, or null: such a posting is labelled and ranked after the rest, never left out
    if (row && row.page_type === LIST_PAGE && !listPageSet.has(row.rid)) row.page_type = 'jd'; // typed jd_list, and one posting by a mark of a detail page: a posting (fields/page-kind.mjs)
    return row;
  };
  const removalById = new Map(removalList.rows.map((row) => [row.id, row]));
  const removalsByCompany = new Map();
  for (const row of removalList.rows) removalsByCompany.set(row.hojin_bango, [...(removalsByCompany.get(row.hojin_bango) ?? []), row]);
  // ---- get_company: what is read of one company ------------------------------------------------------------------------------------------------------------------------------
  // The postings of a company that are served NOW (servedSql: the operator's settings, part-time-only ones included in the rule), without their texts, with the columns that company-sheet.mjs
  // counts. A company has a few hundred at the most (810 for the largest of the real file), so a statement on the key is enough.
  const sheetColumns = [
    'j.rowid AS rid', 'j.hojin_bango', 'j.final_url', 'j.page_type', 'j.date_posted', 'j.fetched_at',
    ...(fields.available ? ['f.employment_types'] : []),
    ...(layer4.available ? [`f.${processedColumn(layer4)} AS processed_mark`, 'f.salary_period', 'f.salary_min_jpy', 'f.salary_max_jpy', 'f.remote', 'f.fixed_overtime_hours',
      ...layer4.optional.filter((column) => column === EXPERIENCE_COLUMN).map((column) => `f.${column}`), ...layer4.shown.filter((column) => column === OVERTIME_COLUMN).map((column) => `f.${column}`)] : []),
    ...(places.available ? ['f.prefectures'] : []),
    ...(flags.available ? ['g.new_grad'] : []),
  ];
  const postingsOfCompany = db.prepare(`SELECT ${sheetColumns.join(', ')} FROM jobs j${fieldsJoin(fields.available)}${flagsJoin(flags)} WHERE j.hojin_bango = ?${servedSql}`);
  // what the model who judged the type of a company quoted, and when (the columns that came with the table; a serving file made before them has none of them)
  const tagColumns = companyTags.available ? new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('company_tags').map((c) => c.name)) : new Set();
  const tagDetailColumns = ['evidence', 'model', 'tagged_at'].filter((column) => tagColumns.has(column));
  const tagDetail = tagDetailColumns.length ? db.prepare(`SELECT ${tagDetailColumns.join(', ')} FROM company_tags WHERE hojin_bango = ?`) : null;
  if (serving) {
    const built = `built ${serving.built_at ?? 'at an unknown time'} from ${serving.source ?? 'a main file'}`;
    // postings that the operator took out of service (exclude-jobs.mjs) are in no serving file, whatever it keeps: the text says so only when there are some
    const out = Number(serving.left_out_excluded) || 0;
    // ... and so are the pages that are no postings (list and search pages) that the main file did not list when the file was made; the ones it lists are counted as excluded
    const pages = Number(serving.left_out_not_a_posting) || 0;
    const pagesAlso = pages ? `; ${pages} ${pages === 1 ? 'page that is' : 'pages that are'} no ${pages === 1 ? 'posting' : 'postings'} (not_a_posting) ${pages === 1 ? 'is' : 'are'} not in it either` : '';
    const outAlso = `${out ? `; ${out} excluded ${out === 1 ? 'posting' : 'postings'} (${EXCLUSION_TABLE}) ${out === 1 ? 'is' : 'are'} not in it either` : ''}${pagesAlso}`;
    if (serving.kept === 'all') log(out ? `serving file: every posting of the main file but the ${out} excluded (${serving.jobs})${pagesAlso}; ${built}` : `serving file: every posting of the main file (${serving.jobs})${pagesAlso}; ${built}`);
    else if (serving.kept === 'restricted') {
      const pto = serving.left_out_part_time_only;
      log(`serving file: the postings served by default and the restricted ones (${serving.jobs} of ${serving.source_jobs}); ${pto} part-time-only ${pto === '1' ? 'posting is' : 'postings are'} not in it, ${serving.left_out_both} of them restricted${outAlso}; ${built}`);
      if (!config.servesRestricted && restrictedHeld) log(`note: this serving file holds ${restrictedHeld} restricted ${restrictedHeld === 1 ? 'posting' : 'postings'} that public mode does not serve: --ai-restricted serve (JC_MCP_AI_RESTRICTED=serve) serves ${restrictedHeld === 1 ? 'it' : 'them'}`);
      if (!config.hidesPartTimeOnly) log('note: this serving file has no part-time-only postings, so --part-time-only show adds nothing to it (make it with --keep-hidden for that)');
    } else {
      log(`serving file: only the postings served by default (${serving.jobs} of ${serving.source_jobs}); ${serving.left_out_restricted} restricted and ${serving.left_out_part_time_only} part-time-only postings are not in it (${serving.left_out_both} ${serving.left_out_both === '1' ? 'is' : 'are'} both)${outAlso}; ${built}`);
      const asks = [config.servesRestricted && '--ai-restricted serve', !config.hidesPartTimeOnly && '--part-time-only show'].filter(Boolean);
      if (asks.length) log(`note: this serving file holds only the postings served by default, so ${asks.join(' and ')} ${asks.length === 1 ? 'adds' : 'add'} nothing to it (make it with ${config.hidesPartTimeOnly ? '--keep-restricted' : '--keep-hidden'} for that)`);
    }
  }
  if (fields.available) {
    log(serving && serving.kept !== 'all'
      ? `employment types: from job_fields; ${partTimeOnlyCount} postings in this file offer nothing but part-time work (${serving.left_out_part_time_only} were left out when it was made), and search_jobs and match_resume leave them out`
      : `employment types: from job_fields; ${partTimeOnlyCount} postings offer nothing but part-time work, and search_jobs and match_resume ${config.hidesPartTimeOnly ? 'leave them out (--part-time-only show serves them)' : 'serve them (--part-time-only hide leaves them out)'}`);
  } else {
    log(`employment types: not available (${fields.reason}); no posting is left out as part-time only, no employment types are shown and search has no employment argument. Make the table with the field build (a step of the operator's pipeline) on ${config.db}`);
  }
  log(layer4.available
    ? `extracted fields: from job_fields; ${extractedCount} of the ${jobCount} postings served have them (filter_jobs, and the filter argument of search_jobs and match_resume)`
    : `extracted fields: not available (${layer4.reason}); filter_jobs says so when it is asked for them. Make them with the extraction (a step of the operator's pipeline) on ${config.db}`);
  log(companyTags.available
    ? `company types: from company_tags; ${taggedCount} of the ${employers} companies served are tagged (company_type and exclude_company_type, in filter_jobs and in the filter argument)`
    : `company types: not available (${companyTags.reason}); company_type is left out of the tools until the table is filled (restart the server after it is)`);
  if (layer4.available && layer4.optional.length < 2) log(`extracted fields: this file was made before the column${layer4.optional.length ? '' : 's'} ${['required_experience_years', 'engagement'].filter((c) => !layer4.optional.includes(c)).join(' and ')} existed, so the condition${layer4.optional.length ? '' : 's'} on ${layer4.optional.length ? 'it' : 'them'} (experience, engagement) ${layer4.optional.length ? 'is' : 'are'} left out`);
  // A cap on the results of one company (config.mjs) leaves the postings over it out of every page: they are counted in folded.company_cap and no offset reaches them.
  for (const [flag, cap, lists] of [['--search-per-company', config.searchPerCompany, 'search_jobs and filter_jobs'], ['--match-per-company', config.matchPerCompany, 'match_resume, similar_jobs and search_by_meaning']]) {
    if (cap > 0) log(`warning: ${flag} ${cap} leaves the postings over the cap out of the lists of ${lists}: no page lists them (they are only counted, in folded.company_cap), so they are unreachable except by naming the company; leave the cap at 0 to reach every posting`);
  }
  if (layer4.available && !layer4.shown.includes(OVERTIME_COLUMN)) log(`extracted fields: this file was made before the column ${OVERTIME_COLUMN} existed, so average_overtime_hours is left out of the results. ${serving ? 'Make the serving file again with: node mcp/build-serving.mjs' : `Make the column with the field build (a step of the operator's pipeline) on ${config.db}`}`);
  if (layer4.available && layer4.shown.includes(OVERTIME_COLUMN) && !layer4.shown.includes(OVERTIME_SCOPE_COLUMN)) log(`extracted fields: this file has no column ${OVERTIME_SCOPE_COLUMN}: it was made before the rule that a hedge (ほぼなし) is no statement, so a 0 of average_overtime_hours can be a hedge, the condition average_overtime is not offered, and a company-wide average is not marked as one. ${serving ? 'Make the serving file again with: node mcp/build-serving.mjs' : `Make the column with the field build (a step of the operator's pipeline) on ${config.db}`}`);
  if (excluded.rowids.length) log(`excluded postings: ${excluded.rowids.length} postings are left out (${EXCLUSION_TABLE}: ${Object.entries(excluded.byReason).map(([reason, n]) => `${reason} ${n}`).join(', ')}); they stay in the file and are served nowhere`);
  log(aliases.available
    ? `company aliases: from ${ALIAS_TABLE}; ${aliases.kana} readings, ${aliases.name_en} English names and ${aliases.site} website names of ${aliases.companies} companies (the company argument matches them as well as names)`
    : `company aliases: not available (${aliases.reason}); the company argument matches names only. ${serving ? 'Make the serving file again with: node mcp/build-serving.mjs' : `Make them with: node mcp/build-aliases.mjs --db ${config.db}`}`);
  log(validThrough.available
    ? `valid_through: from job_valid_through; ${validCount} postings carry a day of their pages, ${validPassedNow} of them have passed (valid_through_passed); they are flagged and not left out`
    : `valid_through: not available (${validThrough.reason}); no posting is flagged for a deadline that has passed${serving ? '. Make the serving file again with: node mcp/build-serving.mjs' : ''}`);
  log(closedText.available
    ? `closed_text: from job_closed_text; ${closedByRowid.size} of the ${jobCount} postings served say in their text that applications are closed (closed_in_text); they are labelled and ranked after the others, not left out`
    : `closed_text: not available (${closedText.reason}); no posting is labelled for a notice in its text${serving ? '. Make the serving file again with: node mcp/build-serving.mjs' : ''}`);
  log(removalList.rows.length
    ? `removals: ${removalList.rows.length} postings were taken out of service (${removalList.source}); get_job of their ids, and the lists that name their company, say so (removed from jobContext only)`
    : `removals: none known${removalList.reason ? ` (${removalList.reason})` : ''}; an id that is not served answers no_posting`);
  log(companyFacts.available
    ? `company facts: from company_facts; ${companyFacts.meta.rows ?? 'some'} rows for ${companyFacts.meta.companies ?? 'some'} companies (get_company); the representatives are ${config.leaders === 'show' ? 'shown' : 'hidden (--leaders hide), and so is a business summary that names a person'}`
    : `company facts: not available (${companyFacts.reason}); get_company counts the postings of a company and says that its facts are not in this file. ${serving ? 'Make the serving file again with: node mcp/build-serving.mjs' : `Make them with: node mcp/build-company-facts.mjs --db ${config.db}`}`);
  log(flags.available
    ? `flags: from job_flags${flags.older ? `, made by version ${flags.older} of the rules (this server's are version ${FLAGS_VERSION})` : ''}; ${newGradCount} of the ${jobCount} postings served are aimed at new graduates (the new_grad switch), ${asksCount} that state no years ask for experience (asks_experience, a fact in the results that leaves nothing out)${flags.older ? '; the table is used as it is until the serving file is made again with node mcp/build-serving.mjs' : ''}`
    : flags.off ? 'flags: not used (switched off)'
      : `flags: not available (${flags.reason}); the new_grad switch is not offered, and no result carries new_grad_kind or asks_experience`);
  if (listPagesTyped) log(`page types: ${listPagesTyped} careers pages (page_type jd_list) are served; ${listPagesSingle} of them are one posting by their address or title (fields/page-kind.mjs) and rank as postings; ${listPagesTyped - listPagesSingle} rank last, labelled`);
  log(places.available
    ? `prefectures: from job_fields and job_prefectures; ${placedCount} of the ${jobCount} postings served were looked at (the prefecture argument of filter_jobs, and the filter argument of search_jobs and match_resume); ${places.source ? `${textCount} of them have the place read from the text of the page (place_from: text); ` : ''}${places.estimates ? `head office as an estimate for ${estimatedCount} of the ${jobCount} postings served (used only by include_unstated, and shown as place_estimated)` : `no estimate of the place of a posting that names none (include_unstated adds all of them to every prefecture${serving ? '; make the serving file again with node mcp/build-serving.mjs after the field build of the operator\'s pipeline' : '; run the field build of the operator\'s pipeline'})`}`
    : `prefectures: not available (${places.reason}); the prefecture condition is left out of the tools until the file has job_fields.prefectures, job_fields.location_scope and the table job_prefectures (restart the server after they are made)`);

  // How search_jobs finds postings: through the search index (build-index.mjs) when the file has a good one, otherwise by the paths below, which work on the postings as
  // they are stored and are slower and miss what is written in a mix of widths. Said at start, so that the operator knows which it is, and again whenever it changes: an
  // index that is built or swapped in while the server runs is noticed (look) and used if it fits the postings; if it does not, the server falls back and says so.
  const instead = `; searches take the slower paths that work without it. Build the index with: node mcp/build-index.mjs --db ${config.db}`;
  let search; // {mode, reason, builtAt}: mode 'index', 'legacy' (the paths without the index) or 'unavailable' (a file with no trigram index, and an index that cannot be used); builtAt describes the index that was looked at, used or not
  function decide(was) { // was: what search was before, or undefined at start
    if (config.searchIndex === 'off') {
      if (!trigram) throw new StartupError(`--search-index off cannot be used with ${config.db}: it is a serving file, which has the search index and no trigram index (jobs_fts) to search without it. Leave --search-index at auto.`);
      search = { mode: 'legacy', reason: 'turned off by --search-index off', builtAt: null };
      if (!was) log(`search index: not used (${search.reason})`);
      return;
    }
    const check = checkIndex(db, { trust: tuning.trustIndex });
    const builtAt = check.meta?.built_at ?? null;
    if (check.usable) {
      search = { mode: 'index', reason: null, builtAt };
      const what = `${check.meta.jobs} postings, built ${check.meta.built_at}`;
      log(!was ? `search index: using it (${what})` : was.mode === 'index' ? `search index: reloaded, a new one was built (${what})` : `search index: found one while running, using it (${what})`);
      if (check.warning) log(`search index: ${check.warning}`);
    } else if (!trigram) { // a serving file: there is no other way to search
      if (!was) throw new StartupError(`${config.db} has no table jobs_fts and its search index is not usable (${check.reason}): make the serving file again with node mcp/build-serving.mjs`);
      search = { mode: 'unavailable', reason: check.reason, builtAt };
      log(`search index: ${was.mode === 'index' ? 'not used any more' : 'still not used'} (${check.reason}); this file has no other way to search, so search_jobs and filter_jobs with a query are unavailable until it is replaced`);
    } else {
      search = { mode: 'legacy', reason: check.reason, builtAt };
      log(!was ? `search index: not used (${check.reason})${instead}` : was.mode === 'index' ? `search index: not used any more (${check.reason})${instead}` : `search index: still not used (${check.reason})`);
    }
  }
  try { decide(undefined); } catch (e) { db.close(); throw e; }

  // ... and the look: at most every recheckMs, one read of the description's date. A build swaps the whole index in one step, so the date is enough to know that it is another.
  const recheckMs = tuning.recheckMs ?? 2000;
  let looked = performance.now();
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const builtAtNow = () => (hasMeta.get(META_TABLE) ? db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = 'built_at'`).get()?.value ?? null : null);
  function look() {
    if (config.searchIndex === 'off') return;
    const now = performance.now();
    if (now - looked < recheckMs) return;
    looked = now;
    if (builtAtNow() === search.builtAt) return;
    const was = { ...search };
    decide(was);
    if (search.mode === 'legacy' && was.mode === 'index') ensureTails(); // the paths that work without the index need it, and a search is waiting
  }

  // The trigrams of the index that START with a 2-character spelling, and how many postings list them: every occurrence of the spelling that has a character after it is the
  // start of one of them. The index lists its trigrams in order, so this is a range read, not a scan. A spelling at the very end of a text has no trigram that starts at it:
  // those texts are found through `tails` below. -> {grams, docs}, or null when there are too many to be worth it or the index cannot be listed (older SQLite).
  let gramRange;
  function gramsOf(spelling, word) {
    if (gramRange === undefined) {
      try {
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.jobs_fts_vocab USING fts5vocab(main, jobs_fts, 'row')"); // temp: the file itself stays untouched and read-only
        gramRange = db.prepare('SELECT term, doc FROM temp.jobs_fts_vocab WHERE term >= $from AND term < $to LIMIT $max');
      } catch { gramRange = null; }
    }
    if (!gramRange) return null;
    const rows = gramRange.all({ from: spelling, to: spelling + String.fromCodePoint(0x10ffff), max: maxGrams + 1 });
    if (rows.length > maxGrams) return null;
    // a 2-letter word has to stand alone: of "ai?" only the trigrams whose third character is not a letter or digit (of either width) can hold it ("ail" is "available", "ain" "maintain")
    const kept = (word ? rows.filter((r) => !/^[a-z0-9\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]$/.test([...r.term][2] ?? '')) : rows).filter((r) => !r.term.includes('\0'));
    return { grams: kept.map((r) => r.term), docs: kept.reduce((sum, r) => sum + r.doc, 0) };
  }

  // The last two characters of every text, in lower case, in a temporary table made the first time a search needs it (one pass over the texts, about half a second for
  // 46,000 postings). The file is not written: the table lives in the connection's temp schema. It is how a 2-character term that only ends a text is found.
  let tailsReady = false;
  function ensureTails() {
    if (tailsReady) return;
    db.exec('CREATE TEMP TABLE IF NOT EXISTS tails (rid INTEGER PRIMARY KEY, tail TEXT)');
    db.exec('INSERT OR IGNORE INTO temp.tails SELECT rowid, lower(substr(text, -2)) FROM main.jobs WHERE text IS NOT NULL');
    db.exec('CREATE INDEX IF NOT EXISTS temp.tails_tail ON tails (tail)');
    tailsReady = true;
  }

  // How to find the postings that have a short term (fewer than 3 characters in some spelling) in their text, through the index:
  //   fts    FTS5 strings: the trigrams that start with each 2-character spelling, and each longer spelling as a phrase
  //   tails  what the text ends with when it ends with a 2-character spelling
  //   docs   how many postings list those trigrams, summed (an upper bound of how many have the term)
  // null when a spelling cannot be looked up through the index (too many trigrams).
  function textPlan(term) {
    const fts = [], tails = [];
    let docs = 0;
    for (const spelling of term.variants) {
      if (codePoints(spelling) !== 2) { fts.push(phrase(spelling)); continue; }
      const found = gramsOf(spelling, term.word);
      if (!found) return null;
      fts.push(...found.grams.map(phrase));
      docs += found.docs;
      tails.push(...needles(spelling));
    }
    return { fts, tails: [...new Set(tails)], docs };
  }

  // The postings that have all the terms, best first, from the search index: one query, ranked by bm25 with a hit in the title counting INDEX_TITLE_WEIGHT times. The terms are
  // asked for as folded text; public mode, the companies and the sources are tokens of the same index (fold.mjs). The index may be out of date in a way the check at start
  // cannot see (a text edited to the length it had), so every posting is read and checked against its text as it is now before it is shown (tools.mjs), and a posting that
  // may not be shown in public mode is never read: jobByRowid applies the live ai_restricted clause, whatever the index says.
  function* fromIndex({ terms, companyIds, sources: sourceList, conditions }, cap) {
    const tokens = conditions.filter((condition) => condition.index), inSql = conditions.filter((condition) => !condition.index); // the extracted fields have no token: they are joined
    const expression = matchExpression(terms, { visibleOnly: !config.servesRestricted, companies: companyIds, sources: sourceList, ...indexParts(tokens) });
    if (!inSql.length) {
      const query = db.prepare(`SELECT rowid AS rid FROM ${INDEX_TABLE} WHERE ${INDEX_TABLE} MATCH ? ORDER BY bm25(${INDEX_TABLE}, ${INDEX_TITLE_WEIGHT}.0, 1.0, 0.0), rowid LIMIT ?`);
      for (const r of query.iterate(expression, cap)) yield r.rid;
      return;
    }
    const q = builder();
    const sql = `SELECT ${INDEX_TABLE}.rowid AS rid FROM ${INDEX_TABLE} JOIN jobs j ON j.rowid = ${INDEX_TABLE}.rowid WHERE ${INDEX_TABLE} MATCH ${q.bind(expression)}${inSql.map((condition) => ` AND ${condition.sql('j', (value) => q.bind(value))}`).join('')}
      ORDER BY bm25(${INDEX_TABLE}, ${INDEX_TITLE_WEIGHT}.0, 1.0, 0.0), ${INDEX_TABLE}.rowid LIMIT ${q.bind(cap)}`;
    for (const r of db.prepare(sql).iterate(q.params)) yield r.rid;
  }

  // The clauses of a call as the file says them NOW: what may be served in this mode, the companies and sources asked for, the conditions of fields.mjs. The search index can be older.
  // A call is SMALL when it names a company, or sources that hold few postings in all (LOOKUP_ROWS): the postings to look at are few, and for them a lookup in job_fields is cheaper by far than the list of every posting of
  // the file that passes (measured in a review: a company and visa 1.4 ms, 21 in bulk; a company, japanese and english 5 and 82; a company, salary and remote 0.8 and 101). The break-even is about 20,000 postings. On the
  // serving file 2026-10-28b the largest company has 1,200 and the sources 56 to 41,287: airwork, jposting, jobcan, engage and the smaller are looked up, hrmos, json_ld and html are asked in bulk.
  const LOOKUP_ROWS = tuning.lookupRows ?? 20_000;
  let sourceRows; // source -> how many postings it holds (all of them, served or not: it only decides the form of a test)
  const smallCall = ({ companyIds, sources: sourceList }) => {
    if (companyIds) return true;
    if (!sourceList) return false;
    sourceRows ??= new Map(db.prepare('SELECT source, COUNT(*) AS n FROM jobs GROUP BY source').all().map((r) => [r.source, r.n]));
    return sourceList.reduce((sum, name) => sum + (sourceRows.get(name) ?? 0), 0) <= LOOKUP_ROWS;
  };
  // bulk: the conditions that say so (inBulk) as a test of "is this row of jobs in the list of the postings that pass" (fields.mjs bulk) and not as a lookup in job_fields for each row (sql): the lists are made once and
  // the rows only looked for in them, which for the whole file costs a half to a third (17 against 56 ms for a language on 128,000 postings, and 115 against 228 ms for the counts of a call with two conditions); the
  // answers are the same, conditions.test.mjs holds the two forms together. A small call (smallCall) asks its conditions by lookup.
  // snapshot (orderData): the postings that the mode does not serve are left out by the list it holds and not by a test of ai_restricted on every row, which is stored behind the text of the posting (visibleBy).
  const liveWhere = (q, { companyIds, sources: sourceList, conditions = [] }, { bulk = false, snapshot = null } = {}) => {
    const inBulk = bulk && !smallCall({ companyIds, sources: sourceList });
    return `${visibleBy(q, snapshot)}${companyIds ? ` AND j.hojin_bango IN (${companyIds.map((v) => q.bind(v)).join(', ')})` : ''}${sourceList ? ` AND j.source IN (${sourceList.map((v) => q.bind(v)).join(', ')})` : ''}${conditions.map((condition) => ` AND ${inBulk && condition.inBulk ? condition.bulk((value) => q.bind(value), 'j') : condition.sql('j', (value) => q.bind(value))}`).join('')}`;
  };

  // What the order of a list needs of a posting (posting-rules.mjs orderPostings): its company, URL and dates, and for the sorts that use them the pay or the years (`o` is job_fields
  // again, under a name the conditions do not use). The default order and newest read jobs alone: the join of job_fields costs a third of the time of the list.
  const withYears = layer4.available && layer4.optional.includes(EXPERIENCE_COLUMN);
  const orderSql = (sort) => {
    const pay = sort === 'salary' && layer4.available, years = sort === 'experience_fit' && withYears;
    const sortColumns = `${pay ? ', o.salary_period, o.salary_min_jpy, o.salary_max_jpy' : ''}${years ? `, o.${EXPERIENCE_COLUMN}` : ''}`;
    return {
      columns: `j.rowid AS rid, j.hojin_bango, j.final_url, j.date_posted, j.fetched_at${sortColumns}`,
      light: `j.rowid AS rid${sortColumns}`, // what is left when the company, the URL and the dates come from the snapshot below
      join: pay || years ? ' LEFT JOIN job_fields o ON o.hojin_bango = j.hojin_bango AND o.final_url = j.final_url' : '',
    };
  };

  // The company, the URL and the two dates of every posting, in memory. The order of a list needs them for every match, and date_posted and fetched_at are stored behind the text of the posting, whose pages SQLite
  // walks to reach them: on the serving file 2026-10-27a-restricted (128,666 postings) a scan with the two dates took 290 ms and the same scan without them 95 ms, and the speed gate (p95 of filter_jobs under
  // 1,000 ms at concurrency 4) was within 5% of failing. They are read once, at the first list or at start (preloadOrder, in the HTTP mode), 24 MB for 124,000 postings (the size in memory is counted and logged: stringBytes), and used only while the file is the one they
  // were read from: PRAGMA data_version changes when another connection changes the file, and from then on the order is read from jobs as before. The postings that match are still found by SQL, and the order
  // is made by orderPostings from the same values, so the list is the list it was. tuning.orderSnapshot: false keeps the old way (the tests compare the two).
  const dataVersion = db.prepare('PRAGMA data_version');
  const readOrderRows = db.prepare(`SELECT rowid AS rid, hojin_bango, final_url, date_posted, fetched_at${config.servesRestricted ? '' : ', (+ai_restricted = 0) AS shown'} FROM jobs`); // (shown is what the clause of visible says of the row: 1, or 0, or NULL)
  const NOT_LATIN1 = /[^\x00-\xff]/;
  // what a string takes in memory in V8: a header of 16 bytes and its characters, one byte each (two when one is beyond Latin-1), up to a multiple of 8
  const stringBytes = (text) => (text === null ? 0 : 16 + Math.ceil((NOT_LATIN1.test(text) ? 2 * text.length : text.length) / 8) * 8);
  const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`);
  let orderSnapshot; // undefined: not made yet; else the arrays (orderData hands them out while the file is the one they were read from)
  function orderData() {
    if (tuning.orderSnapshot === false) return null;
    if (orderSnapshot === undefined) {
      const started = performance.now();
      const version = dataVersion.get().data_version; // read before the rows: a change while they are read is a change
      const size = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM jobs').get().n + 1;
      const company = new Array(size), url = new Array(size), datePosted = new Array(size), fetchedAt = new Array(size);
      const hidden = []; // the rowids of the postings that the mode does not serve
      let rows = 0, bytes = 4 * (16 + 8 * size); // (the four arrays: a header and a slot of 8 bytes each)
      for (const r of readOrderRows.iterate()) {
        const rid = r.rid;
        company[rid] = r.hojin_bango; url[rid] = r.final_url; datePosted[rid] = r.date_posted; fetchedAt[rid] = r.fetched_at;
        rows++;
        bytes += stringBytes(r.hojin_bango) + stringBytes(r.final_url) + stringBytes(r.date_posted) + stringBytes(r.fetched_at);
        if (!config.servesRestricted && r.shown !== 1) hidden.push(rid);
      }
      const hiddenJson = config.servesRestricted ? null : JSON.stringify(hidden);
      bytes += stringBytes(hiddenJson);
      orderSnapshot = { version, size, company, url, datePosted, fetchedAt, hiddenJson, hiddenCount: hidden.length, rows, bytes, ms: performance.now() - started };
      log(`order: ${rows} postings held in memory, ${sizeText(bytes)}${hiddenJson === null ? '' : `, ${hidden.length} of them not served here`}, read in ${Math.round(orderSnapshot.ms)} ms`);
    }
    return orderSnapshot !== null && orderSnapshot.version === dataVersion.get().data_version ? orderSnapshot : null;
  }

  // The postings that satisfy the conditions of a call, with no keyword (filter_jobs). ordered(options) is all of them, as rowids in the neutral order of posting-rules.mjs (companies take
  // turns, newest first within a company) or in the sort asked for ({sort, years}): the list itself, whose length is the total, so that a page of it (an offset) and the counts of the facets are
  // read from the one array and cannot disagree with it. count() is how many there are, without the list: the counts of what a call leaves out (not_stated). Plain SQL on jobs and job_fields:
  // the extracted fields have no token in the search index, and counting them this way takes about 100 ms for 113,000 postings. The order needs the matches themselves (a few light columns
  // of each, about 100 ms for 75,000), so a list is not lazy.
  function filtered(call) {
    return {
      count() { const q = builder(); return db.prepare(`SELECT COUNT(*) AS n FROM jobs j WHERE 1 = 1${liveWhere(q, call, { bulk: true, snapshot: orderData() })}`).get(q.params).n; },
      ordered(options) {
        const { columns, light, join } = orderSql(options?.sort), snapshot = orderData();
        if (snapshot !== null) {
          const q = builder();
          const found = db.prepare(`SELECT ${light} FROM jobs j${join} WHERE 1 = 1${liveWhere(q, call, { bulk: true, snapshot })}`).all(q.params);
          const { company, url, datePosted, fetchedAt, size } = snapshot;
          const withSortColumns = light !== 'j.rowid AS rid'; // the pay or the years of a sort come with the rowid and are kept
          const rows = new Array(found.length);
          let held = true;
          for (let i = 0; i < found.length; i++) {
            const row = found[i], rid = row.rid;
            if (rid >= size || company[rid] === undefined) { held = false; break; }
            rows[i] = withSortColumns ? { ...row, hojin_bango: company[rid], final_url: url[rid], date_posted: datePosted[rid], fetched_at: fetchedAt[rid] } : { rid, hojin_bango: company[rid], final_url: url[rid], date_posted: datePosted[rid], fetched_at: fetchedAt[rid] };
          }
          if (held) return orderPostings(rows, options);
        }
        const q = builder();
        return orderPostings(db.prepare(`SELECT ${columns} FROM jobs j${join} WHERE 1 = 1${liveWhere(q, call, { bulk: true })}`).all(q.params), options);
      },
    };
  }

  // How many postings satisfy each of several sets of conditions (and the company and the sources of the call, and what the mode serves), counted in ONE pass over jobs: the rows are read once
  // for all the sets and not once for each. Nine conditions took 1.98 s as nine counts on the real serving file (the reviewer's probe); the same nine SQL texts timed with sqlite3 -readonly on the
  // 2026-10-16b file, warm: about 1.85 s apart, 1.15 s in one pass. (Evaluating each condition once per row into a materialized table and combining the flags took 0.8 s; the code is longer
  // and was not taken.) filter_jobs asks it for the counts of what its conditions leave out (not_stated): one set for each condition, which is the conditions of the call with that one turned
  // into "the field is not stated". -> [n, ...] in the order of `sets`.
  function countEach({ companyIds, sources: sourceList } = {}, sets) {
    if (!sets.length) return [];
    const q = builder(), bulk = !smallCall({ companyIds, sources: sourceList }); // (a small call asks its conditions by lookup: see smallCall)
    const columns = sets.map((conditions, i) => `COALESCE(SUM(CASE WHEN ${conditions.length ? conditions.map((condition) => `(${bulk && condition.inBulk ? condition.bulk((value) => q.bind(value), 'j') : condition.sql('j', (value) => q.bind(value))})`).join(' AND ') : '1'} THEN 1 END), 0) AS n${i}`);
    const row = db.prepare(`SELECT ${columns.join(', ')} FROM jobs j WHERE 1 = 1${liveWhere(q, { companyIds, sources: sourceList }, { snapshot: orderData() })}`).get(q.params);
    return sets.map((_, i) => row[`n${i}`]);
  }

  // The rowids of a list that is ranked already (the matches of a keyword search), put in the sort asked for; postings that tie stay in the order of the ranking.
  const orderRows = new Map(); // the statement of each sort, made when it is first asked for
  function sorted(rowids, options) {
    if (!orderRows.has(options.sort)) { const { columns, join } = orderSql(options.sort); orderRows.set(options.sort, db.prepare(`SELECT ${columns} FROM jobs j${join} WHERE j.rowid IN (SELECT value FROM json_each($ids))`)); }
    const rows = new Map(orderRows.get(options.sort).all({ ids: JSON.stringify(rowids) }).map((row) => [row.rid, row]));
    return orderPostings(rowids.map((rid) => rows.get(rid)).filter(Boolean), { ...options, keepOrder: true });
  }

  // -> (rowid) => does the posting satisfy the call now? The same clauses as filtered(), asked of one row: the candidates of a search come from an index that may have been made before
  // the posting was restricted, became part-time only, or changed company or source, and a count of them must not include what the mode hides.
  function stillServed(call) {
    const q = builder();
    const statement = db.prepare(`SELECT 1 AS ok FROM jobs j WHERE j.rowid = $rowid${liveWhere(q, call)}`);
    return (rowid) => statement.get({ ...q.params, rowid }) !== undefined;
  }

  // The snapshot of the facets (facets.mjs): made by the first call that asks for facets, or by preloadFacets at start, and then kept; it is not renewed while the server runs
  let facetSnapshot = null;
  const facetData = () => {
    if (!facetSnapshot) {
      facetSnapshot = loadFacets(db, { fields, layer4, places, tagOf });
      log(`facets: counted from memory: ${facetSnapshot.rows} postings, ${(facetSnapshot.bytes / 1024).toFixed(0)} KB, read in ${Math.round(facetSnapshot.ms)} ms`);
    }
    return facetSnapshot;
  };
  const facetNames = facetsAvailable({ fields, layer4, places, companyTags });

  if (search.mode === 'legacy') ensureTails(); // once, now: the first search that needs it would otherwise stop the conversation for a second or more

  // A company filter as the model writes it (a 13-digit 法人番号, or a name, a reading, an English name or a website name, or a part of a name: company-names.mjs) -> {ids, by, exact, kind, asked,
  // shared}: the 法人番号 it stands for, how each is matched (by: {id: number, name, english, reading, site or part}), those of them that it names exactly (exact: name, english or reading), and
  // kind: number (a 法人番号), exact (every one of them is named exactly so) or inexact (some are only the website of the text, or have it as a part of a name: the answer must say that this
  // was not an exact match); shared: how many companies have the text as the name of their website. Throws ToolError when it stands for none (with the names that look like it, for the model
  // to ask the user about: they are never taken) or for too many.
  const companyMatchOf = (input) => {
    const asked = String(input).trim(), given = asked.normalize('NFKC');
    if (/^\d{13}$/.test(given)) {
      if (!companies.has(given)) throw new ToolError(`No company has the 法人番号 ${given}.`, 'no_company');
      return { ids: [given], by: { [given]: 'number' }, exact: [given], kind: 'number', asked, shared: 0 };
    }
    if (!squash(given)) throw new ToolError(`The company ${JSON.stringify(asked)} has no name once 株式会社 and blanks are taken away. Give the distinctive part of the name (トルミ, not 株式会社) or the 13-digit 法人番号.`, 'no_company');
    const found = names.find(given);
    // What the names alone stood for keeps being the answer: a text that stands for 1 to 100 companies by name and for more than 100 once the readings and the rest are added (ホールディングス:
    // 99 by name) is answered with those by name, as it was before the other names, and is not turned into an error by them
    const ids = found.ids.length > MAX_COMPANIES && found.byName.length >= 1 && found.byName.length <= MAX_COMPANIES ? found.byName : found.ids;
    if (!ids.length) throw new ToolError(noCompanyMessage(asked, given, found.aliased), 'no_company');
    if (ids.length > MAX_COMPANIES) throw new ToolError(`${ids.length} companies match ${JSON.stringify(asked)}; give a longer part of the name or the 13-digit 法人番号.`, 'too_many_companies');
    const by = Object.fromEntries(ids.map((id) => [id, found.by[id]]));
    const exact = ids.filter((id) => NAMED_EXACTLY_BY.includes(by[id]));
    return { ids, by, exact, kind: exact.length === ids.length ? 'exact' : 'inexact', asked, shared: found.shared };
  };
  return {
    db, // for the vector layer's own helpers (vectors.mjs); the SQL of this server is in this file
    get search() { return { mode: search.mode, reason: search.reason }; }, // it can change while the server runs (look)
    maxExamined,
    servedSql, // ' AND ...' for a query on `jobs j`: the postings that are served
    isListPage: (rowid) => listPageSet.has(rowid), // is the served posting with this rowid a careers page that lists several openings (page_type jd_list)? A ranked list puts such a page after the other results (a ranking asks it of every posting it holds)
    excludedRowids: excluded.rowids, // the rowids of the postings of job_exclusions (exclusions.mjs): in no answer, so in no ranking either (vectors.mjs leaves them out before it ranks)
    stats: { jobs: jobCount, companies: employers, sources, dated: datedCount, collected: collected && `${collected.from}..${collected.to}` }, // what can be served (companies: those that have postings; dated: those that say when they were posted; collected: the first and the last day any was fetched, or null)
    fields: { available: fields.available, reason: fields.reason, partTimeOnly: partTimeOnlyCount }, // job_fields: is it there (else nothing is left out as part-time only), how many postings offer nothing else
    layer4: { available: layer4.available, reason: layer4.reason, extracted: extractedCount, optional: layer4.optional, shown: layer4.shown, provenance: layer4.provenance }, // the extracted fields: are the columns there (and which of those that came later), for how many of the postings served
    places: { available: places.available, reason: places.reason, placed: placedCount, source: !!places.source, estimates: !!places.estimates, readFromText: textCount, estimated: estimatedCount }, // the prefectures: are the columns and the table there, for how many of the postings served, and the columns that came later
    flags: { available: flags.available, reason: flags.reason, newGrad: newGradCount, asksExperience: asksCount, ...(flags.older ? { older: flags.older } : {}) }, // job_flags: is the table there (made by these rules), how many postings served are aimed at new graduates, how many that state no years ask for experience
    companyTags: { available: companyTags.available, reason: companyTags.reason, tagged: taggedCount, secondary: companyTags.secondary }, // the types of the companies: is the table there, for how many of the companies served
    companyAliases: aliases, // the other names of the companies (company-names.mjs): {available, reason} and, when available, how many readings, English names and website names of how many companies
    hasRemovals: removalList.rows.length > 0, // does the file know of postings taken out of service (job_removals, or job_exclusions)? Then the results can carry removed_from_jobcontext (the two kinds of file give the same descriptions: an empty table says nothing)
    validThrough: { available: validThrough.available, reason: validThrough.reason }, // the days the pages give as validThrough (valid-through.mjs): is the table there
    closedText: { available: closedText.available, reason: closedText.reason }, // the notices that the texts of the pages print (valid-through.mjs): is the table there
    closedNotice: (rowid) => closedByRowid.get(rowid), // the notice the page of the posting with this rowid prints to say that applications are closed, or undefined (a ranking asks it of every posting it holds)
    companyFacts: { available: companyFacts.available, reason: companyFacts.reason, meta: companyFacts.meta }, // what the data says of the companies (company-facts.mjs), for get_company
    dataset, // the mark of a file whose data are invented (dataset_meta: readDataset): {fictional}
    companyType, // (hojin_bango) -> {company_type, company_type_secondary} of a company that is judged, else {}
    // -> the removal of a posting that was taken out of service, {id, hojin_bango, reason, removed_at}, or undefined; the id as get_job takes it
    removal(id) {
      const parsed = parseJobId(id);
      return parsed ? removalById.get(`${parsed.hojin_bango}-${parsed.hash}`) : undefined;
    },
    // -> the removals of the postings of these companies, [{id, hojin_bango, reason, removed_at}]
    removalsOf: (hojinBangos) => hojinBangos.flatMap((hojinBango) => removalsByCompany.get(hojinBango) ?? []),
    // -> the blocks of facts of a company, [{source, as_of, updated, items}] in the order of the sources; [] for a company with none, and for a file without the table (company-facts.mjs)
    factsOf: (hojinBango) => companyFacts.get(hojinBango),
    today: () => jstDay(now()), // the day in Japan by the server's clock (the one that valid_through is compared with): get_company calls a representative's record outdated by it
    // -> {rows, have}: the postings of a company that are served now, as company-sheet.mjs counts them, and which parts of the data the file has
    companyPostings(hojinBango) {
      const rows = postingsOfCompany.all(hojinBango).map((r) => ({
        hojin_bango: r.hojin_bango, final_url: r.final_url, page_type: r.page_type === LIST_PAGE && !listPageSet.has(r.rid) ? 'jd' : r.page_type, date_posted: r.date_posted, fetched_at: r.fetched_at,
        types: typesOf(r.employment_types), processed: layer4.available && r.processed_mark != null, prefectures: places.available ? prefecturesOf(r.prefectures) : [],
        remote: r.remote, salary_period: r.salary_period, salary_min_jpy: r.salary_min_jpy, salary_max_jpy: r.salary_max_jpy, fixed_overtime_hours: r.fixed_overtime_hours,
        monthly_overtime_hours: r[OVERTIME_COLUMN], required_experience_years: r[EXPERIENCE_COLUMN], new_grad: r.new_grad ?? null,
      }));
      return { rows, have: { employment: fields.available, extracted: layer4.available, overtime: layer4.shown.includes(OVERTIME_COLUMN), experience: layer4.optional.includes(EXPERIENCE_COLUMN), places: places.available, flags: flags.available } };
    },
    // -> Map: hojin_bango -> how many postings of the company are served (a careers page that lists several openings is not one), for each of `ids`
    postingCounts(ids) {
      const q = builder();
      const counts = new Map(db.prepare(`SELECT j.hojin_bango AS id, COUNT(*) AS n FROM jobs j WHERE j.hojin_bango IN (${ids.map((id) => q.bind(id)).join(', ')}) AND j.page_type IS NOT 'jd_list'${servedSql} GROUP BY j.hojin_bango`).all(q.params).map((r) => [r.id, r.n]));
      return new Map(ids.map((id) => [id, (counts.get(id) ?? 0) + (singlesByCompany.get(id) ?? 0)])); // ... and the pages that are one posting after all
    },
    // -> {tag, secondary, evidence, model, tagged_at} of a company whose type was judged (what the file has of those), else null.
    // The quote is a piece of the company's own text that the model copied, and a company may write its representative into its text (company-facts.mjs does the same with the business summary):
    // when the representatives are hidden (--leaders hide) a quote that names a person is not shown, whoever copied it; the type, the model and the day stay (summary-names.mjs says what names one)
    companyTagDetail(hojinBango) {
      const type = companyType(hojinBango);
      if (!type.company_type) return null;
      const more = tagDetail?.get(hojinBango) ?? {};
      const hidden = config.leaders !== 'show' && namesPerson(more.evidence);
      return { tag: type.company_type, ...(type.company_type_secondary ? { secondary: type.company_type_secondary } : {}), ...more, ...(hidden ? { evidence: null } : {}) };
    },
    filtered,
    countEach,
    sorted,
    stillServed,
    facetNames, // the facets this file can count (facets.mjs)
    facetCounts: (rowids, names) => countFacets(facetData(), rowids, names), // {facet: counts} of the postings `rowids` (the matches of a call)
    preloadFacets() { const { rows, ms, bytes } = facetData(); return { rows, ms, bytes }; }, // makes the snapshot now instead of at the first call that asks for facets
    preloadOrder() { orderData(); return orderSnapshot ? { rows: orderSnapshot.rows, ms: orderSnapshot.ms, bytes: orderSnapshot.bytes } : { rows: 0, ms: 0, bytes: 0 }; }, // the same for the order of a list (orderData)
    // id -> the posting row, null when there is none (or it is out of bounds in a public deployment); throws ToolError when the id is not one.
    job(id) {
      const parsed = parseJobId(id);
      if (!parsed) throw new ToolError(`${JSON.stringify(String(id).slice(0, 80))} is not a job id; ids look like 0999000002001-dd671a3c2e34 and come from the results of ${idSources(config)}`, 'invalid_id');
      const same = keysOfCompany.all(parsed.hojin_bango).filter((r) => urlHash(r.final_url) === parsed.hash);
      if (same.length > 1) throw new ToolError(`the id ${id} fits ${same.length} postings; it cannot be told apart`, 'invalid_id');
      return same.length ? decorate(jobByRowid.get(same[0].rid) ?? null) : null;
    },
    jobByRowid: (rid) => decorate(jobByRowid.get(rid) ?? null),
    jobByKey: (hojinBango, finalUrl) => decorate(jobByKey.get(hojinBango, finalUrl) ?? null),
    company(hojinBango) {
      const c = companies.get(hojinBango);
      if (!c) return null;
      const type = companyType(hojinBango);
      return { name: c.name, hojin_bango: c.hojin_bango, employees: c.employees, site_url: c.site_url, ...(type.company_type ? { type: type.company_type, ...(type.company_type_secondary ? { type_secondary: type.company_type_secondary } : {}) } : {}) };
    },
    companyMatch: companyMatchOf, // a company filter as the model writes it -> {ids, by, exact, kind, asked, shared}; throws ToolError (see above)
    // Source names as the model writes them (any case) -> the names the database uses; throws ToolError for one it has not got.
    sourceNames(given) {
      return [...new Set(given.map((name) => {
        const found = sources.find((s) => s.toLowerCase() === String(name).trim().toLowerCase());
        if (!found) throw new ToolError(`Unknown source ${JSON.stringify(name)}. The sources of this database are: ${sources.join(', ')}.`, 'unknown_source');
        return found;
      }))];
    },
    // The rowids of the postings that match all `terms` (search.mjs parseQuery output), best first. Lazy: stop reading and the database stops working. The caller still confirms
    // each posting against its text (search.mjs term.in), which also catches a database whose index no longer fits its rows. `budget.stopped` is set when this gave up
    // before it had looked everywhere (a scan out of rows or time); a stop because the caller read maxExamined candidates is the caller's to notice (it asked for one more).
    // With the search index (fromIndex) that is all there is to it: one query. Without it, the paths below, which work on the postings as they are stored:
    //  - With a term that has only spellings of 3+ characters the trigram index finds the postings, ranked by bm25 (a hit in the title counts TITLE_WEIGHT times); the terms
    //    that have a spelling of fewer characters are checked on those rows.
    //  - With only short terms there is no trigram to ask for, so two passes. First the postings whose TITLE has a term: a scan of the titles (short, so fast), the ones with
    //    more of the terms first and then the shortest title. Then those that only have the terms in the text: asked of the index through the trigrams that start with the
    //    rarest term, and through the texts that end with it (textPlan), ranked by bm25; or, when every term is too common for that, by reading texts a window of rows at a time
    //    until the caller has enough or the budget is spent.
    * candidates({ terms, companyIds, sources: sourceList, conditions = [] }, budget = { stopped: false }) {
      look();
      const cap = maxExamined + 1; // one more than the caller will read, so that it can tell the cap from the end of the matches
      if (search.mode === 'unavailable') throw new ToolError('Keyword search is not available on this server right now: its search index does not fit its postings, and the file has no other way to search. Tell the operator. Counting and listing by conditions without a query, get_job and match_resume still work.', 'unavailable');
      if (search.mode === 'index') { yield* fromIndex({ terms, companyIds, sources: sourceList, conditions }, cap); return; }
      const inList = (q, column, values) => (values ? ` AND ${column} IN (${values.map((v) => q.bind(v)).join(', ')})` : '');
      const fieldConditions = (q) => conditions.map((condition) => ` AND ${condition.sql('j', (value) => q.bind(value))}`).join('');
      const restrict = (q) => `${visible}${inList(q, 'j.hojin_bango', companyIds)}${inList(q, 'j.source', sourceList)}${fieldConditions(q)}`;
      const long = terms.filter((t) => !t.short), short = terms.filter((t) => t.short);

      if (long.length) {
        const q = builder();
        const filters = short.map((t) => ` AND (${titleHit(t, q)} OR ${textHit(t, q)})`).join('');
        const sql = `SELECT jobs_fts.rowid AS rid FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid WHERE jobs_fts MATCH ${q.bind(long.map((t) => group(t.variants)).join(' AND '))}${restrict(q)}${filters}
          ORDER BY bm25(jobs_fts, ${TITLE_WEIGHT}.0, 1.0), jobs_fts.rowid LIMIT ${q.bind(cap)}`;
        for (const r of db.prepare(sql).iterate(q.params)) yield r.rid;
        return;
      }

      // the rarest term first, so that a chain of ANDs is cut short as early as possible
      const plans = new Map(short.map((t) => [t, textPlan(t)]));
      const ordered = [...short].sort((a, b) => (plans.get(a)?.docs ?? Infinity) - (plans.get(b)?.docs ?? Infinity));
      const anyTitle = (q) => ordered.map((t) => titleHit(t, q)).join(' OR ');
      const allText = (q) => ordered.map((t) => textHit(t, q)).join(' AND ');
      const textOnly = (q) => `CASE WHEN ${anyTitle(q)} THEN 0 ELSE ${allText(q)} END`; // no term in the title (the first pass has those), every term in the text

      {
        const q = builder();
        const hits = ordered.map((t) => `(CASE WHEN ${titleHit(t, q)} THEN 1 ELSE 0 END)`).join(' + ');
        const all = ordered.map((t) => `(${titleHit(t, q)} OR ${textHit(t, q)})`).join(' AND ');
        const sql = `SELECT j.rowid AS rid FROM jobs j WHERE 1 = 1${restrict(q)} AND CASE WHEN ${anyTitle(q)} THEN ${all} ELSE 0 END ORDER BY ${hits} DESC, length(j.title), j.rowid LIMIT ${q.bind(cap)}`;
        for (const r of db.prepare(sql).iterate(q.params)) yield r.rid;
      }

      const driver = ordered.length ? plans.get(ordered[0]) : null;
      if (driver && driver.docs <= maxFtsDocs) {
        const seen = new Set();
        if (driver.fts.length) {
          const q = builder();
          const sql = `SELECT jobs_fts.rowid AS rid FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid WHERE jobs_fts MATCH ${q.bind(driver.fts.join(' OR '))}${restrict(q)} AND ${textOnly(q)}
            ORDER BY bm25(jobs_fts, ${TITLE_WEIGHT}.0, 1.0), jobs_fts.rowid LIMIT ${q.bind(cap)}`;
          for (const r of db.prepare(sql).iterate(q.params)) { seen.add(r.rid); yield r.rid; }
        }
        if (driver.tails.length) {
          ensureTails();
          const q = builder();
          const sql = `SELECT j.rowid AS rid FROM temp.tails t JOIN jobs j ON j.rowid = t.rid WHERE t.tail IN (${driver.tails.map((k) => q.bind(k)).join(', ')})${restrict(q)} AND ${textOnly(q)}
            ORDER BY j.rowid LIMIT ${q.bind(cap)}`;
          for (const r of db.prepare(sql).iterate(q.params)) if (!seen.has(r.rid)) yield r.rid;
        }
        return;
      }

      const { lo, hi } = db.prepare('SELECT MIN(rowid) AS lo, MAX(rowid) AS hi FROM jobs').get();
      if (lo === null) return;
      const q = builder();
      const scan = db.prepare(`SELECT j.rowid AS rid FROM jobs j WHERE j.rowid BETWEEN $lo AND $hi${restrict(q)} AND ${textOnly(q)}`);
      const started = performance.now();
      let rows = 0;
      for (let from = lo; from <= hi; from += scanWindow) {
        if (rows > 0 && (rows >= maxScanRows || performance.now() - started >= maxScanMs)) { budget.stopped = true; return; }
        for (const r of scan.iterate({ ...q.params, lo: from, hi: from + scanWindow - 1 })) yield r.rid;
        rows += scanWindow;
      }
    },
    close() { facetSnapshot = null; orderSnapshot = null; db.close(); },
  };
}
