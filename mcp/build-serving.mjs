#!/usr/bin/env node
// Writes the serving file: the database cut down to what the MCP server reads, for the postings it serves by default. It is what a container downloads at start (cloudrun.mjs)
// instead of the main file (7.4 GB on disk, 6.0 GB of it in use) with its pipeline.
//
//   node mcp/build-serving.mjs --db <main database> --out <serving file> [--keep-restricted | --keep-hidden] [--force] [--vector-model M] [--quiet]
//
// What is in it. The postings that the server serves by default (not ai_restricted, not part-time only: the same rule as the server's), under rowids 1 to N in the order they have
// in the main file, with the columns of jobs and job_fields that the server reads and no others; their prefectures, the company types, the companies (all of them by name: the company
// filter resolves a name against every company; the employee count, the URLs and the careers row only for a company that has a posting in the file), their other names (company_aliases:
// the reading, the English name and the name of the website, for every company, worked out from the main file's own data by build-aliases.mjs deriveAliases and not copied from a table
// the main file may have) and the vector tables for the chunks of those postings. The search index (jobs_fold_fts) is built again for exactly this set. What
// is not in it: the old trigram index (jobs_fts, 1.8 GB of the main file), every raw or pipeline table (the answers of the language models, the batches, gbiz_raw, shokuba_raw,
// the careers finder's tables), the columns the server never reads (json_ld, robots, redactions, the original URL), and the postings it would not show. serving_meta says what it
// is and how many postings were left out.
//
// What get_company and the notices about companies read: company_facts and company_facts_meta, worked out from the raw layers of the main file for EVERY company by deriveCompanyFacts (the
// step build-company-facts.mjs uses the same function, so the two cannot disagree; the owner asked for facts for every company, one with no posting too) with the representatives, or without them and
// without the business summaries that name a person under --drop-leaders (and without the quotes of the company types that name a person: a quote is a piece of the company's own text, and
// a file that is not asked to hold names holds none; verifyServing checks both); the companies whole (the employee count, the URLs and the careers row for all of them: get_company answers for a company
// with no posting, and a notice of a removal gives the official link of a company whose postings are all out); the type of a company with the quote the model gave, its name and the day;
// job_removals (the id, the reason and the day of each posting taken out of service, read from job_exclusions by readRemovalList, and no content); and job_valid_through (the validThrough
// of the postings that are in the file, from the raw JSON-LD, not HRMOS's: valid-through.mjs) and job_closed_text (the notice that the text of a posting prints to say that applications are closed, if it
// prints one, for the postings that are in the file: valid-through.mjs closedNoticeOf, worked out from the texts of the file itself).
//
// The main file is never written: it is attached read-only (mode=ro in the URI, so that SQLite itself refuses a write), in one read transaction, which is released before the
// index is built. The file is made beside --out under a temporary name, VACUUMed into a second one (VACUUM INTO: the optimize of the index leaves a third of the file free), checked
// (the index must fit the postings, PRAGMA quick_check) and renamed to --out at the end: --out is whole or it is not there. The rowids are dense, so a VACUUM that renumbers
// them (the manual says it may) numbers them as they are; the check after it would stop the build if they moved.
//
// --keep-restricted keeps the postings of sites that bar AI crawlers (ai_restricted) as well, but still not those that offer nothing but part-time work: the file for a server that serves the
// restricted postings (--ai-restricted serve, or JC_MCP_AI_RESTRICTED=serve on Cloud Run; the HTTP mode is public unless it is told so). serving_meta says kept = restricted.
// --keep-hidden keeps the hidden postings too (restricted, part-time only), for an operator who wants --part-time-only show or --ai-restricted serve on this file later; it cannot be given with
// --keep-restricted, which it includes.
// Whatever is kept, the postings of the table job_exclusions (exclusions.mjs; exclude-jobs.mjs makes it) are left out: a site's opt-out holds in every file, and the counts say how many.
// So are the pages that are no postings: the list and search pages of recruiting sites, blank pages, templates nobody filled in, captures made before the script of the page had run. The gate of
// the loader (jobs/quality.mjs, screenRow) is asked about EVERY row of the main file (not-a-posting.mjs), whether or not job_exclusions lists the page: the main file held 2,399 of them from before the
// gate was added, and a serving file must never hold one, whatever the state of the main file. A page that job_exclusions lists keeps the reason and the day it has there; one that it does not list goes into
// job_removals with the reason not_a_posting and the day of the build (the day it left the answers), and serving_meta counts them in left_out_not_a_posting. The operator's oracle (a check that two files answer
// alike, not in this repository) says so when the main file has not been screened (node mcp/exclude-jobs.mjs --db <main> --screen), because then the main-file server still serves them and the two files do not answer alike. verifyServing asks the gate again about the
// rows of the file it made.
// --vector-model M (and --vector-dim D) leaves out the vector sets of other models; by default every set in the main file is kept.
// Do not run it while something writes to the main file: it holds a read lock for the time of the copy (about a minute for 118,000 postings).
//
// Exit code: 0 done, 2 usage or error, 129 / 130 / 143 stopped by SIGHUP / SIGINT / SIGTERM (nothing written at --out).
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createVectorTables } from '../vectors/db.mjs';
import { acquireLock } from '../vectors/lock.mjs';
import { countAliases, createAliasesTable, deriveAliases, insertAliases } from './build-aliases.mjs';
import { countCompanyFacts, deriveCompanyFacts } from './build-company-facts.mjs';
import { BuildStopped, buildIndex } from './build-index.mjs';
import { COMPANY_FACTS_TABLE, createCompanyFactsTables, companyFactsInfo, insertCompanyFacts, writeCompanyFactsMeta } from './company-facts.mjs';
import { crc32cOfFile, crc32cToBase64 } from './crc32c.mjs';
import { isHotJournal, journalStartupMessage } from './errors.mjs';
import { EXCLUSION_TABLE, NOT_A_POSTING } from './exclusions.mjs';
import { checkFlags, flagsInfo, writeFlags } from './flags.mjs';
import { JOB_FIELDS_READ } from './fields.mjs';
import { jobId } from './ids.mjs';
import { refuseNode } from './node-version.mjs';
import { screenJobs } from './not-a-posting.mjs';
import { REMOVAL_TABLE, createRemovalTable, insertRemovals, readRemovalList } from './removals.mjs';
import { INDEX_TABLE, checkIndex } from './search-index.mjs';
import { SERVING_FORMAT, SERVING_TABLE, readServingMeta, writeServingMeta } from './serving.mjs';
import { COLUMNS, DATASET_TABLE, readDataset } from './store.mjs';
import { namesPerson } from './summary-names.mjs';
import { CLOSED_TEXT_TABLE, VALID_THROUGH_TABLE, createClosedTextTable, createValidThroughTable, deriveClosedText, deriveValidThrough, jstDay } from './valid-through.mjs';

export const USAGE = `usage: node mcp/build-serving.mjs --db <file> --out <file> [--keep-restricted | --keep-hidden] [--drop-leaders] [--force] [--vector-model M] [--vector-dim D] [--batch N] [--quiet]
  --db <file>          the main database (the loader and the later steps of the operator's pipeline make it); opened read-only, never written
  --out <file>         the serving file to write; it must not exist unless --force is given, and it is never the main file
  --keep-restricted    keep the postings of sites that bar AI crawlers (ai_restricted) too, but not those that offer nothing but part-time work
  --keep-hidden        keep the postings the server does not serve by default (restricted, part-time only) too; not together with --keep-restricted
                       (postings of job_exclusions, the operator's opt-outs, are left out of every file)
  --drop-leaders       leave the representatives out of the company facts, and the business summaries and the quotes of the company types that name a person (a file that is not asked to hold names does not)
  --vector-model M     keep only the vector sets of this model (and --vector-dim D: of this dimension); default: every set
  --batch N            postings written to the search index in one transaction (default 2000)
  --quiet              no progress lines
  --help
Writes the file the container of a server downloads at start. Exit code: 0 done, 2 usage or error, 130 stopped.`;

const TAG_DETAIL = ['evidence', 'model', 'tagged_at'];
const quietly = (fn) => { try { fn(); } catch { /* nothing to undo */ } };
const q = (name) => `"${name}"`; // names that come from this file only, never from a caller
const MB = (bytes) => (bytes / 1e6).toFixed(1);
const seconds = (since) => ((performance.now() - since) / 1000).toFixed(1);

// -> the columns of `table` in the main file as {name, type, notnull, dflt}, in the order of the table; [] when there is no such table
function columnsOf(db, schema, table) {
  return db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info(?, ?)`).all(table, schema).map((c) => ({ name: c.name, type: c.type, notnull: c.nn === 1, dflt: c.dflt }));
}
const definition = (c) => `${q(c.name)} ${c.type}${c.notnull ? ' NOT NULL' : ''}${c.dflt === null ? '' : ` DEFAULT ${c.dflt}`}`.replace(/ +/g, ' ');

// What the main file has, and what the serving file will be made of. Throws the errors of a file that is not ours.
function describe(source, db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const need = (table, wanted) => {
    if (!tables.has(table)) throw new Error(`the main file has no table ${table} (${table === 'jobs' ? 'the loader of the main database makes it from the output of Layer 3' : 'the loader of the main database makes it'})`);
    const have = columnsOf(db, 'main', table);
    const lacking = wanted.filter((name) => !have.some((c) => c.name === name));
    if (lacking.length) throw new Error(`table ${table} has no column ${lacking.join(', ')}; the file was made by an older loader of the main database, run the current one on it`);
    return wanted.map((name) => have.find((c) => c.name === name));
  };
  const plan = { tables, jobs: need('jobs', COLUMNS.jobs), companies: need('companies', COLUMNS.companies), careers: need('careers', COLUMNS.careers) };
  const fields = tables.has('job_fields') ? columnsOf(db, 'main', 'job_fields') : [];
  plan.fields = fields.filter((c) => JOB_FIELDS_READ.includes(c.name));
  plan.partTime = fields.some((c) => c.name === 'part_time_only') && fields.some((c) => c.name === 'hojin_bango') && fields.some((c) => c.name === 'final_url');
  plan.prefectures = tables.has('job_prefectures') && ['hojin_bango', 'final_url', 'prefecture'].every((name) => columnsOf(db, 'main', 'job_prefectures').some((c) => c.name === name));
  plan.tags = tables.has('company_tags') && ['hojin_bango', 'tag'].every((name) => columnsOf(db, 'main', 'company_tags').some((c) => c.name === name));
  plan.secondary = plan.tags && columnsOf(db, 'main', 'company_tags').some((c) => c.name === 'secondary');
  plan.tagDetail = plan.tags ? TAG_DETAIL.filter((name) => columnsOf(db, 'main', 'company_tags').some((c) => c.name === name)) : []; // the quote, the model and the day (get_company shows them)
  plan.leaders = tables.has('company_leaders');
  if (tables.has(EXCLUSION_TABLE)) { // a table that names what must not be served and that cannot be read is a reason to stop, not to serve it
    const lacking = ['hojin_bango', 'final_url'].filter((name) => !columnsOf(db, 'main', EXCLUSION_TABLE).some((c) => c.name === name));
    if (lacking.length) throw new Error(`table ${EXCLUSION_TABLE} has no column ${lacking.join(', ')}: the postings it should leave out would be served; make it again with node mcp/exclude-jobs.mjs`);
  }
  plan.exclusions = tables.has(EXCLUSION_TABLE);
  plan.vectors = tables.has('chunk_vectors') && tables.has('job_chunks');
  plan.vectorSets = plan.vectors && tables.has('vector_sets');
  plan.dataset = tables.has(DATASET_TABLE) ? readDataset(db) : null; // the mark of a file whose data are invented (store.mjs); one that cannot be read stops the build, as it stops the server
  return plan;
}

// Where --out may be: a name that is free, or a serving file (with --force). Never the main file, however it is named, and never anything else that is there: a copy of the main file, a
// file that is no database, a directory, a database without serving_meta. --force says "replace the serving file", not "replace whatever is there": with --db and --out the wrong way
// round it would otherwise write the main file's name with a copy of a copy. Checked before anything is made (main() asks before it takes the lock), and again by buildServing.
export async function checkOutTarget({ source, out, force = false }) {
  if (!existsSync(out) || !existsSync(source)) return; // a source that is not there is buildServing's message
  const a = statSync(source), b = statSync(out);
  if (a.dev === b.dev && a.ino === b.ino) throw new Error(`${out} is the main file (the same file as --db): the main file is never written`);
  if (!force) throw new Error(`${out} already exists; --force replaces it`);
  const { DatabaseSync } = await import('node:sqlite');
  let meta = null;
  try {
    const probe = new DatabaseSync(out, { readOnly: true });
    try { meta = readServingMeta(probe); } finally { probe.close(); }
  } catch { /* not a database at all: it has no serving_meta */ }
  if (!meta) throw new Error(`${out} exists and is not a serving file (it has no ${SERVING_TABLE}); it is not replaced, even with --force. Check that --db and --out are not the wrong way round`);
}

// The tables of the company facts and the removals, held to what serving_meta says was written: the facts (as many rows as it counts, only for companies that are in the file, readable by this server, and with no
// representative and no business summary that names a person when the file was made with --drop-leaders), the list of removals (as many rows, and none of a posting that is in the file), and the
// days of validThrough (as many, and only for postings that are in the file). A file made before them has no such key in serving_meta and is not asked.
function verifyCompanyTables(db) {
  const meta = readServingMeta(db) ?? {};
  const hasTable = (name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
  const count = (name) => db.prepare(`SELECT count(*) AS n FROM ${name}`).get().n;
  for (const [key, table] of [['company_facts', COMPANY_FACTS_TABLE], [REMOVAL_TABLE, REMOVAL_TABLE], [VALID_THROUGH_TABLE, VALID_THROUGH_TABLE], [CLOSED_TEXT_TABLE, CLOSED_TEXT_TABLE]]) {
    if (meta[key] !== undefined && !hasTable(table)) throw new Error(`serving_meta says ${meta[key]} rows of ${table}, the file has no such table`);
  }
  if (meta.company_facts !== undefined) {
    const info = companyFactsInfo(db);
    if (!info.available) throw new Error(`the facts of the serving file are not usable (${info.reason})`);
    if (String(count(COMPANY_FACTS_TABLE)) !== meta.company_facts) throw new Error(`${COMPANY_FACTS_TABLE} has ${count(COMPANY_FACTS_TABLE)} rows, serving_meta says ${meta.company_facts}`);
    const orphan = db.prepare(`SELECT f.hojin_bango AS id FROM ${COMPANY_FACTS_TABLE} f WHERE NOT EXISTS (SELECT 1 FROM companies c WHERE c.hojin_bango = f.hojin_bango) LIMIT 1`).get();
    if (orphan) throw new Error(`${COMPANY_FACTS_TABLE} holds rows of a company that is not in the file (${orphan.id}): the facts are of the companies of the file`);
    if (meta.company_leaders === 'dropped' || meta.company_leaders === 'absent') {
      if (db.prepare(`SELECT 1 FROM ${COMPANY_FACTS_TABLE} WHERE source = 'leader' LIMIT 1`).get()) throw new Error(`serving_meta says the representatives are ${meta.company_leaders === 'dropped' ? 'dropped (--drop-leaders)' : 'absent'}, and ${COMPANY_FACTS_TABLE} holds a representative`);
    }
    if (meta.company_leaders === 'dropped') {
      for (const row of db.prepare(`SELECT hojin_bango, items FROM ${COMPANY_FACTS_TABLE} WHERE source = 'gbiz_basic'`).iterate()) {
        if (namesPerson(JSON.parse(row.items).business_summary?.text)) throw new Error(`serving_meta says --drop-leaders, and ${COMPANY_FACTS_TABLE} holds a business summary that names a person (${row.hojin_bango})`);
      }
    }
  }
  // the quote of the company type is a text of the company as much as the summary is: a file made without the representatives holds no quote that names a person either
  if (meta.company_leaders === 'dropped' && hasTable('company_tags') && db.prepare("SELECT 1 FROM pragma_table_info('company_tags') WHERE name = 'evidence'").get()) {
    for (const row of db.prepare('SELECT hojin_bango, evidence FROM company_tags WHERE evidence IS NOT NULL').iterate()) {
      if (namesPerson(row.evidence)) throw new Error(`serving_meta says --drop-leaders, and company_tags holds a quote that names a person (${row.hojin_bango})`);
    }
  }
  if (meta[REMOVAL_TABLE] !== undefined) {
    if (String(count(REMOVAL_TABLE)) !== meta[REMOVAL_TABLE]) throw new Error(`${REMOVAL_TABLE} has ${count(REMOVAL_TABLE)} rows, serving_meta says ${meta[REMOVAL_TABLE]}`);
    // a posting that is in the file is served, and is not removed: the id of a removal is the id of no posting of the file (ids are worked out for the companies that have a removal only)
    const ids = new Set(db.prepare(`SELECT id FROM ${REMOVAL_TABLE}`).all().map((row) => row.id));
    for (const row of db.prepare(`SELECT hojin_bango, final_url FROM jobs WHERE hojin_bango IN (SELECT hojin_bango FROM ${REMOVAL_TABLE})`).iterate()) {
      if (ids.has(jobId(row.hojin_bango, row.final_url))) throw new Error(`${REMOVAL_TABLE} names a posting that is in the file (${jobId(row.hojin_bango, row.final_url)}): a posting is served or removed, not both`);
    }
  }
  if (meta[VALID_THROUGH_TABLE] !== undefined) {
    if (String(count(VALID_THROUGH_TABLE)) !== meta[VALID_THROUGH_TABLE]) throw new Error(`${VALID_THROUGH_TABLE} has ${count(VALID_THROUGH_TABLE)} rows, serving_meta says ${meta[VALID_THROUGH_TABLE]}`);
    if (db.prepare(`SELECT 1 FROM ${VALID_THROUGH_TABLE} v WHERE NOT EXISTS (SELECT 1 FROM jobs j WHERE j.hojin_bango = v.hojin_bango AND j.final_url = v.final_url) LIMIT 1`).get()) throw new Error(`${VALID_THROUGH_TABLE} holds days of postings that are not in the file`);
  }
  if (meta[CLOSED_TEXT_TABLE] !== undefined) {
    if (String(count(CLOSED_TEXT_TABLE)) !== meta[CLOSED_TEXT_TABLE]) throw new Error(`${CLOSED_TEXT_TABLE} has ${count(CLOSED_TEXT_TABLE)} rows, serving_meta says ${meta[CLOSED_TEXT_TABLE]}`);
    if (db.prepare(`SELECT 1 FROM ${CLOSED_TEXT_TABLE} c WHERE NOT EXISTS (SELECT 1 FROM jobs j WHERE j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url) LIMIT 1`).get()) throw new Error(`${CLOSED_TEXT_TABLE} holds notices of postings that are not in the file`);
    // the table is what the rules say of the texts of the file: the notices are worked out from the file's own rows, so the rules of this version can be held to them
    const key = (row) => `${row.hojin_bango}\n${row.final_url}`;
    const want = new Map(deriveClosedText(db).map((row) => [key(row), row.notice]));
    const have = new Map(db.prepare(`SELECT hojin_bango, final_url, notice FROM ${CLOSED_TEXT_TABLE}`).all().map((row) => [key(row), row.notice]));
    const differing = [...new Set([...want.keys(), ...have.keys()])].filter((k) => want.get(k) !== have.get(k));
    if (differing.length) throw new Error(`${CLOSED_TEXT_TABLE} is not what the rules say of the texts of the file (${differing.length} differ, for example ${JSON.stringify({ posting: differing[0].replace('\n', ' '), table: have.get(differing[0]) ?? null, rules: want.get(differing[0]) ?? null })})`);
  }
}

// What a serving file has to pass before it takes its name (db: the file, opened read-only; kept: the number of postings it was made of). Throws an Error that says which check failed:
// the search index fits the postings (the VACUUM may have moved the rowids that it follows), the rowids are 1 to N, no row is a page that the quality gate of the loader would not have loaded, the
// flags are what the rules say of the postings, the table of the other names of the companies has the rows that serving_meta says were written, and the pages are whole.
// vouched: [{hojin_bango, final_url}], the rows that the gate kept only because of their JSON-LD, which the file does not hold (not-a-posting.mjs): the build, which read the main file, says which.
export function verifyServing(db, kept, { vouched = [] } = {}) {
  const fit = checkIndex(db);
  if (!fit.usable) throw new Error(`the search index does not fit the postings of the serving file after the VACUUM (${fit.reason}): the rowids moved, or the file is broken`);
  const rows = db.prepare('SELECT count(*) AS n, min(rowid) AS lo, max(rowid) AS hi FROM jobs').get();
  if (rows.n !== kept || (kept > 0 && (rows.lo !== 1 || rows.hi !== kept))) throw new Error(`the serving file has ${rows.n} postings under rowids ${rows.lo} to ${rows.hi}, expected ${kept} under 1 to ${kept}`);
  // A list or search page is no posting, and a serving file never holds one: the rows of the file are asked of the gate again, apart from those the build vouched for. This is what finds a build that forgot, or a
  // gate that gained a rule after the main file was loaded, before a client is told that a page of results is a job.
  const vouchedKeys = new Set(vouched.map((row) => `${row.hojin_bango}\n${row.final_url}`));
  const leaked = screenJobs(db).dropped.filter((row) => !vouchedKeys.has(`${row.hojin_bango}\n${row.final_url}`));
  if (leaked.length) throw new Error(`the serving file holds ${leaked.length} ${leaked.length === 1 ? 'page' : 'pages'} that the quality gate of the loader (jobs/quality.mjs) would not have loaded as ${leaked.length === 1 ? 'a posting' : 'postings'}, for example ${JSON.stringify(leaked[0])}: a list or search page would be served as a posting`);
  const flags = flagsInfo(db, { current: true }); // a file that takes its name carries the rules of this version
  if (!flags.available) throw new Error(`the serving file has no usable flags (${flags.reason})`);
  const flagged = checkFlags(db);
  if (flagged.count) throw new Error(`the flags of the serving file are not what the rules say of its postings (${flagged.count} differ, for example ${JSON.stringify(flagged.differing[0])})`);
  const written = readServingMeta(db)?.company_aliases;
  if (written !== undefined) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'company_aliases'").get()) throw new Error(`serving_meta says ${written} rows of company_aliases, the file has no such table`);
    const have = db.prepare('SELECT count(*) AS n FROM company_aliases').get().n;
    if (String(have) !== written) throw new Error(`company_aliases has ${have} rows, serving_meta says ${written}`);
  }
  verifyCompanyTables(db);
  const quick = db.prepare('PRAGMA quick_check').all().map((r) => Object.values(r)[0]);
  if (quick.length !== 1 || quick[0] !== 'ok') throw new Error(`PRAGMA quick_check of the serving file: ${quick.slice(0, 3).join('; ')}`);
}

// -> {out, bytes, kept, total, leftOut: {restricted, partTimeOnly, both, excluded, notAPosting, total}, tables: [{name, rows, bytes}], unlisted, crc32c, seconds}
// now: the clock of the build (a function that gives a Date), whose day is the day of a removal that the main file does not list (the pages that are no postings) and the time in serving_meta
// log gets the lines of the summary, progress the lines that say what it is doing; shouldStop() is asked between the steps and while the index is built.
export async function buildServing({ source, out, keepHidden = false, keepRestricted = false, dropLeaders = false, force = false, vectorModel, vectorDim, batch, log = () => {}, progress = () => {}, shouldStop = () => false, now = () => new Date() } = {}) {
  const started = performance.now();
  if (keepHidden && keepRestricted) throw new Error('--keep-hidden and --keep-restricted are not given together: --keep-hidden keeps the restricted postings too');
  const mode = keepHidden ? 'all' : keepRestricted ? 'restricted' : 'default'; // what is kept: default (what the server serves by default), restricted (and the restricted postings), all (and the part-time-only ones)
  source = resolve(source);
  out = resolve(out);
  if (!existsSync(source)) throw new Error(`cannot open ${source}: it does not exist`);
  await checkOutTarget({ source, out, force });
  const { DatabaseSync } = await import('node:sqlite');
  let plan;
  const probe = new DatabaseSync(source, { readOnly: true, timeout: 30_000 });
  try {
    plan = describe(source, probe);
  } catch (e) {
    throw isHotJournal(e) ? new Error(journalStartupMessage(source)) : e;
  } finally {
    probe.close();
  }

  const work = `${out}.build`, vacuumed = `${out}.vacuum`;
  const leftovers = [work, `${work}-journal`, vacuumed, `${vacuumed}-journal`];
  for (const file of leftovers) rmSync(file, { force: true });
  mkdirSync(dirname(out), { recursive: true });
  let db = null;
  const stop = () => { if (shouldStop()) throw new BuildStopped(); };
  try {
    db = new DatabaseSync(work, { timeout: 60_000 });
    db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; PRAGMA cache_size = -262144; PRAGMA temp_store = MEMORY');
    db.prepare('ATTACH DATABASE ? AS src').run(`${pathToFileURL(source).href}?mode=ro`); // mode=ro: SQLite refuses every write to it

    // ---- 1. the tables, and the postings to keep (one read transaction on the main file, for a copy that is of one moment)
    let step = performance.now();
    const notPartTimeOnly = plan.partTime ? ' AND NOT EXISTS (SELECT 1 FROM src.job_fields f WHERE f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url AND f.part_time_only = 1)' : '';
    const notExcluded = plan.exclusions ? ` AND NOT EXISTS (SELECT 1 FROM src.${EXCLUSION_TABLE} x WHERE x.hojin_bango = j.hojin_bango AND x.final_url = j.final_url)` : '';
    const notScreened = ' AND NOT EXISTS (SELECT 1 FROM temp.screened s WHERE s.hojin_bango = j.hojin_bango AND s.final_url = j.final_url)'; // the pages the gate drops, found below, before this is used
    const keep = `${mode === 'default' ? 'j.ai_restricted = 0' : '1'}${mode === 'all' ? '' : notPartTimeOnly}${notExcluded}${notScreened}`;
    const copied = (what, rows) => progress(`copied ${what}: ${rows} rows in ${seconds(step)} s`);
    db.exec('BEGIN');
    db.exec(`CREATE TABLE main.jobs (${plan.jobs.map(definition).join(', ')}, PRIMARY KEY (hojin_bango, final_url));
      CREATE INDEX main.jobs_source ON jobs (source);
      CREATE INDEX main.jobs_ai_restricted ON jobs (ai_restricted)`);
    // The pages that are no postings, asked of the gate of the loader for every row of the main file in this read transaction, so that the rows judged are the rows copied. They are in a temporary table,
    // which the condition above reads, the counts below read and the list of removals is made from; the file keeps none of it.
    const screening = performance.now();
    const screen = screenJobs(db, { schema: 'src' });
    db.exec('CREATE TEMP TABLE screened (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID');
    const putScreened = db.prepare('INSERT INTO temp.screened (hojin_bango, final_url) VALUES (?, ?)');
    for (const row of screen.dropped) putScreened.run(row.hojin_bango, row.final_url);
    progress(`screened ${screen.scanned} postings in ${seconds(screening)} s: ${screen.dropped.length} ${screen.dropped.length === 1 ? 'is' : 'are'} no ${screen.dropped.length === 1 ? 'posting' : 'postings'}${screen.dropped.length ? ` (${Object.entries(screen.byRule).map(([rule, n]) => `${rule} ${n}`).join(', ')})` : ''}`);
    stop();
    db.exec('CREATE TEMP TABLE kept (rid INTEGER PRIMARY KEY)');
    db.exec(`INSERT INTO temp.kept SELECT j.rowid FROM src.jobs j WHERE ${keep} ORDER BY j.rowid`);
    const jobColumns = COLUMNS.jobs.map(q).join(', ');
    // rowids 1..N in the order of the main file's rowids
    db.exec(`INSERT INTO main.jobs (${jobColumns}) SELECT ${COLUMNS.jobs.map((c) => `j.${q(c)}`).join(', ')} FROM temp.kept k JOIN src.jobs j ON j.rowid = k.rid ORDER BY k.rid`);
    const kept = db.prepare('SELECT count(*) AS n FROM main.jobs').get().n;
    copied('jobs', kept);
    // What is left out, counted another way than the condition above makes it: every posting of the main file is of one of sixteen kinds (restricted or not, part-time only or not, excluded or not,
    // a page that is no posting that job_exclusions does not list or not), the rule of the file says which kinds are out, and the two must agree. restricted, partTimeOnly and both count the postings that the
    // rule of the file leaves out (restricted ones in the default file, part-time-only ones in the default and the restricted file, none in the one that keeps everything) by what they are; excluded counts
    // the excluded postings, which are out in every file, whatever else they are; notAPosting counts the pages the gate drops that job_exclusions does not list (the ones it lists are excluded: a page is
    // counted under one of the two, so that a main file that was screened and one that was not give the same total), out in every file as well; total counts the postings that are out, each once.
    const exists = (table, extra = '') => `EXISTS (SELECT 1 FROM src.${table} t WHERE t.hojin_bango = j.hojin_bango AND t.final_url = j.final_url${extra})`;
    const screenedSql = 'EXISTS (SELECT 1 FROM temp.screened t WHERE t.hojin_bango = j.hojin_bango AND t.final_url = j.final_url)';
    const groups = db.prepare(`SELECT (j.ai_restricted IS NOT 0) AS r, ${plan.partTime ? exists('job_fields', ' AND t.part_time_only = 1') : '0'} AS p, ${plan.exclusions ? exists(EXCLUSION_TABLE) : '0'} AS e,
      (${screenedSql} AND NOT ${plan.exclusions ? exists(EXCLUSION_TABLE) : '0'}) AS s, count(*) AS n FROM src.jobs j GROUP BY 1, 2, 3, 4`).all();
    const byRule = (g) => (mode !== 'all' && g.p === 1) || (mode === 'default' && g.r === 1);
    const sumOf = (test) => groups.filter(test).reduce((sum, g) => sum + g.n, 0);
    const total = sumOf(() => true);
    const leftOut = {
      restricted: sumOf((g) => byRule(g) && g.r === 1), partTimeOnly: sumOf((g) => byRule(g) && g.p === 1), both: sumOf((g) => byRule(g) && g.r === 1 && g.p === 1),
      excluded: sumOf((g) => g.e === 1), notAPosting: sumOf((g) => g.s === 1), total: sumOf((g) => g.e === 1 || g.s === 1 || byRule(g)),
    };
    if (total - kept !== leftOut.total) throw new Error(`the postings left out (${total - kept}) are not the ones that the rule of the file says (${leftOut.total}: ${mode === 'all' ? 'the excluded ones and the pages that are no postings' : mode === 'restricted' ? 'the part-time-only, the excluded ones and the pages that are no postings' : 'the restricted, the part-time-only, the excluded ones and the pages that are no postings'}): the rule of this file and the server's differ`);

    step = performance.now();
    if (plan.fields.length) {
      db.exec(`CREATE TABLE main.job_fields (${plan.fields.map(definition).join(', ')}, PRIMARY KEY (hojin_bango, final_url))`);
      const names = plan.fields.map((c) => q(c.name));
      db.exec(`INSERT INTO main.job_fields (${names.join(', ')}) SELECT ${names.map((c) => `f.${c}`).join(', ')} FROM src.job_fields f
        WHERE EXISTS (SELECT 1 FROM main.jobs j WHERE j.hojin_bango = f.hojin_bango AND j.final_url = f.final_url) ORDER BY f.hojin_bango, f.final_url`);
      copied('job_fields', db.prepare('SELECT count(*) AS n FROM main.job_fields').get().n);
    }
    if (plan.prefectures) {
      step = performance.now();
      db.exec(`CREATE TABLE main.job_prefectures (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, prefecture TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url, prefecture)) WITHOUT ROWID;
        CREATE INDEX main.job_prefectures_prefecture ON job_prefectures (prefecture)`);
      db.exec(`INSERT INTO main.job_prefectures (hojin_bango, final_url, prefecture) SELECT p.hojin_bango, p.final_url, p.prefecture FROM src.job_prefectures p
        WHERE EXISTS (SELECT 1 FROM main.jobs j WHERE j.hojin_bango = p.hojin_bango AND j.final_url = p.final_url)`);
      copied('job_prefectures', db.prepare('SELECT count(*) AS n FROM main.job_prefectures').get().n);
    }
    step = performance.now();
    db.exec(`CREATE TABLE main.companies (${plan.companies.map(definition).join(', ').replace('"hojin_bango" TEXT', '"hojin_bango" TEXT PRIMARY KEY')});
      CREATE TABLE main.careers (${plan.careers.map(definition).join(', ').replace('"hojin_bango" TEXT', '"hojin_bango" TEXT PRIMARY KEY')})`);
    // Every company is whole: its name and number (the company filter resolves a name against all of them), its employee count and URLs, and its careers row. At first these were kept only for
    // a company with a posting in the file, because the tools never mentioned the others; get_company answers for every company (the owner asked for facts for every company, one with no posting too),
    // and the notice of a removal gives the official link of a company whose postings are all taken out of service.
    db.exec(`INSERT INTO main.companies (${COLUMNS.companies.map(q).join(', ')}) SELECT ${COLUMNS.companies.map((column) => `c.${q(column)}`).join(', ')} FROM src.companies c`);
    db.exec(`INSERT INTO main.careers (${COLUMNS.careers.map(q).join(', ')}) SELECT ${COLUMNS.careers.map((column) => `c.${q(column)}`).join(', ')} FROM src.careers c`);
    copied('companies and careers', `${db.prepare('SELECT count(*) AS n FROM main.companies').get().n} companies, ${db.prepare('SELECT count(*) AS n FROM main.careers').get().n} careers rows`);
    if (plan.tags) {
      const detail = plan.tagDetail.map((name) => `, ${name} TEXT`).join(''); // the quote, the model and the day: get_company shows what a model judged and when
      db.exec(`CREATE TABLE main.company_tags (hojin_bango TEXT PRIMARY KEY, tag TEXT NOT NULL${plan.secondary ? ', secondary TEXT' : ''}${detail}); CREATE INDEX main.company_tags_tag ON company_tags (tag)`);
      const tagColumns = ['hojin_bango', 'tag', ...(plan.secondary ? ['secondary'] : []), ...plan.tagDetail].join(', ');
      if (dropLeaders && plan.tagDetail.includes('evidence')) {
        // The quote is a piece of the company's own text, which may name its representative (a business summary does, and is left out whole for it below): a file that is not asked to hold names
        // does not hold a quote that names a person (summary-names.mjs). The row is written without it, and not written and blanked afterwards, so that the name is not in the bytes of the file.
        const columns = tagColumns.split(', ');
        const put = db.prepare(`INSERT INTO main.company_tags (${tagColumns}) VALUES (${columns.map(() => '?').join(', ')})`);
        let blanked = 0;
        for (const row of db.prepare(`SELECT ${tagColumns} FROM src.company_tags ORDER BY hojin_bango`).iterate()) {
          const namesOne = namesPerson(row.evidence);
          if (namesOne) blanked++;
          put.run(...columns.map((column) => (column === 'evidence' && namesOne ? null : row[column])));
        }
        progress(`company_tags: ${blanked} ${blanked === 1 ? 'quote that names' : 'quotes that name'} a person left out`);
      } else {
        db.exec(`INSERT INTO main.company_tags (${tagColumns}) SELECT ${tagColumns} FROM src.company_tags`);
      }
      copied('company_tags', db.prepare('SELECT count(*) AS n FROM main.company_tags').get().n);
    }
    // The other names of every company, from the main file's own data (a table the main file may have is not copied: it may be older than its companies and its gBizINFO rows).
    step = performance.now();
    const aliases = deriveAliases(db, { schema: 'src' });
    createAliasesTable(db);
    insertAliases(db, aliases);
    const named = countAliases(aliases);
    progress(`copied company_aliases: ${aliases.length} rows (${named.kana} readings, ${named.name_en} English names, ${named.site} website names) of ${named.companies} companies in ${seconds(step)} s`);
    // The facts of every company (company-facts.mjs), worked out from the raw layers of the main file by the function that build-company-facts.mjs works out the main file's own table with
    // (a table the main file may have is not copied: it may be older than its raw layers). Without the representatives (--drop-leaders) nothing of a person is read, and a business summary that names
    // one is left out whole.
    step = performance.now();
    const factRows = deriveCompanyFacts(db, { schema: 'src', leaders: !dropLeaders });
    const factCounts = countCompanyFacts(factRows);
    createCompanyFactsTables(db);
    insertCompanyFacts(db, factRows);
    writeCompanyFactsMeta(db, { built_at: new Date().toISOString(), rows: factCounts.rows, companies: factCounts.companies, ...Object.fromEntries(Object.entries(factCounts.bySource).map(([name, k]) => [`rows_${name}`, k])) });
    const leadersState = dropLeaders ? 'dropped' : plan.leaders ? 'kept' : 'absent';
    progress(`copied company_facts: ${factRows.length} rows of ${factCounts.companies} companies (${dropLeaders ? 'representatives dropped' : plan.leaders ? 'representatives kept' : 'no representatives in the main file'}) in ${seconds(step)} s`);
    // The postings taken out of service: the id, the reason and the day of each, from job_exclusions; none of them is in this file, and nothing of their content is kept. And the pages that are no postings
    // that job_exclusions does not list: the reason not_a_posting, and the day of this build in Japan, which is the day they left the answers (the day the page was fetched would say that it was removed long
    // before; a main file that was screened gives the day of the screen, as every other reason gives the day of its exclusion). The id is all that is kept of such a page, as of any other.
    step = performance.now();
    const removals = readRemovalList(db, { schema: 'src' });
    const listed = new Set(removals.rows.map((row) => row.id));
    const buildDay = jstDay(now()); // the day in Japan, like every day of a notice (removals.mjs japanDay): a build at 05:00 on the 18th there is dated the 18th, not the 17th of UTC
    const found = screen.dropped.map((row) => ({ id: jobId(row.hojin_bango, row.final_url), hojin_bango: row.hojin_bango, reason: NOT_A_POSTING, removed_at: buildDay })).filter((row) => !listed.has(row.id));
    const removalRows = [...removals.rows, ...found].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    createRemovalTable(db);
    insertRemovals(db, removalRows);
    progress(`copied ${REMOVAL_TABLE}: ${removalRows.length} rows${found.length ? ` (${found.length} of them pages that are no postings, which the main file does not list: node mcp/exclude-jobs.mjs --db <the main file> --screen lists them)` : ''} in ${seconds(step)} s`);
    // The day each page gives as validThrough, for the postings that are in this file (the raw JSON-LD is read here and never by the server).
    step = performance.now();
    createValidThroughTable(db);
    const putDay = db.prepare(`INSERT INTO main.${VALID_THROUGH_TABLE} (hojin_bango, final_url, valid_through) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM main.jobs j WHERE j.hojin_bango = ?1 AND j.final_url = ?2)`);
    for (const day of deriveValidThrough(db, { schema: 'src' })) putDay.run(day.hojin_bango, day.final_url, day.valid_through);
    const dayCount = db.prepare(`SELECT count(*) AS n FROM main.${VALID_THROUGH_TABLE}`).get().n;
    progress(`copied ${VALID_THROUGH_TABLE}: ${dayCount} rows in ${seconds(step)} s`);
    // The notice that the text of each posting prints to say that applications are closed (a risk that the retrieval pilot found: such a posting reads as open), read from the texts of this file: they are the texts the server serves.
    step = performance.now();
    createClosedTextTable(db);
    const putNotice = db.prepare(`INSERT INTO main.${CLOSED_TEXT_TABLE} (hojin_bango, final_url, notice) VALUES (?, ?, ?)`);
    for (const row of deriveClosedText(db, { schema: 'main' })) putNotice.run(row.hojin_bango, row.final_url, row.notice);
    const noticeCount = db.prepare(`SELECT count(*) AS n FROM main.${CLOSED_TEXT_TABLE}`).get().n;
    progress(`copied ${CLOSED_TEXT_TABLE}: ${noticeCount} rows in ${seconds(step)} s`);
    // The mark of a file whose data are invented (store.mjs), every row as it is: a serving file of the fictional sample says what its main file says. A main file without it gives a file without it.
    if (plan.dataset) {
      db.exec(`CREATE TABLE main.${DATASET_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID; INSERT INTO main.${DATASET_TABLE} (key, value) SELECT key, value FROM src.${DATASET_TABLE}`);
      progress(`copied ${DATASET_TABLE}: ${db.prepare(`SELECT count(*) AS n FROM main.${DATASET_TABLE}`).get().n} rows (fictional: ${plan.dataset.fictional})`);
    }
    if (plan.vectors) {
      step = performance.now();
      createVectorTables(db); // the schema of vectors/db.mjs: the three tables and the index on (recipe, hash)
      db.exec('CREATE TEMP TABLE sets (model TEXT, dim INTEGER, recipe TEXT)');
      db.prepare(`INSERT INTO temp.sets SELECT DISTINCT model, dim, recipe FROM src.chunk_vectors WHERE (?1 IS NULL OR model = ?1) AND (?2 IS NULL OR dim = ?2)`).run(vectorModel ?? null, vectorDim === undefined ? null : Number(vectorDim));
      db.exec(`INSERT INTO main.job_chunks (hojin_bango, final_url, recipe, chunk_idx, start_char, end_char, hash)
        SELECT c.hojin_bango, c.final_url, c.recipe, c.chunk_idx, c.start_char, c.end_char, c.hash FROM src.job_chunks c
        WHERE c.recipe IN (SELECT recipe FROM temp.sets) AND EXISTS (SELECT 1 FROM main.jobs j WHERE j.hojin_bango = c.hojin_bango AND j.final_url = c.final_url)`);
      db.exec(`INSERT INTO main.chunk_vectors (model, dim, recipe, hash, vec, tokens)
        SELECT v.model, v.dim, v.recipe, v.hash, v.vec, v.tokens FROM src.chunk_vectors v
        WHERE EXISTS (SELECT 1 FROM temp.sets s WHERE s.model = v.model AND s.dim = v.dim AND s.recipe = v.recipe)
          AND EXISTS (SELECT 1 FROM main.job_chunks c WHERE c.recipe = v.recipe AND c.hash = v.hash)`);
      if (plan.vectorSets) {
        db.exec(`INSERT INTO main.vector_sets (model, dim, recipe, completed_at) SELECT s.model, s.dim, s.recipe, s.completed_at FROM src.vector_sets s
          WHERE EXISTS (SELECT 1 FROM temp.sets t WHERE t.model = s.model AND t.dim = s.dim AND t.recipe = s.recipe)`);
      }
      copied('job_chunks and chunk_vectors', `${db.prepare('SELECT count(*) AS n FROM main.job_chunks').get().n} chunks, ${db.prepare('SELECT count(*) AS n FROM main.chunk_vectors').get().n} vectors`);
    }
    db.exec('COMMIT');
    db.exec('DETACH DATABASE src'); // the read lock on the main file ends here, long before the index is built
    stop();

    // ---- 1b. the flags of the postings in this file (flags.mjs): who the title is aimed at, and which postings that state no years ask for experience, by the rules of posting-rules.mjs
    step = performance.now();
    const flagged = writeFlags(db);
    progress(`flags: ${flagged.rows} postings flagged, ${flagged.newGrad} aimed at new graduates and ${flagged.asksExperience} that state no years ask for experience, in ${seconds(step)} s`);
    stop();

    // ---- 2. the search index for this set of postings, and the description of the file
    step = performance.now();
    let lastLine = -Infinity;
    const indexed = await buildIndex(db, {
      batch,
      shouldStop,
      progress: ({ done, total: of }) => {
        if (performance.now() - lastLine < 5000 && done < of) return;
        lastLine = performance.now();
        progress(`indexing ${done}/${of} postings (${Math.round((100 * done) / of)}%)`);
      },
    });
    progress(`search index: ${indexed.postings} postings in ${seconds(step)} s`);
    writeServingMeta(db, {
      format: SERVING_FORMAT, kept: mode, jobs: kept, source: basename(source), source_jobs: total, built_at: now().toISOString(), node: process.version,
      left_out_restricted: leftOut.restricted, left_out_part_time_only: leftOut.partTimeOnly, left_out_both: leftOut.both, left_out_excluded: leftOut.excluded, left_out_not_a_posting: leftOut.notAPosting, left_out_total: leftOut.total, company_aliases: aliases.length,
      company_facts: factRows.length, company_leaders: leadersState, [REMOVAL_TABLE]: removalRows.length, [VALID_THROUGH_TABLE]: dayCount, [CLOSED_TEXT_TABLE]: noticeCount,
    });
    stop();

    // ---- 3. VACUUM INTO a second file (the free pages the index build leaves are gone), then check it before it takes its name
    step = performance.now();
    db.prepare('VACUUM main INTO ?').run(vacuumed);
    db.close();
    db = null;
    rmSync(work, { force: true });
    progress(`vacuumed in ${seconds(step)} s`);
    stop();
    step = performance.now();
    const check = new DatabaseSync(vacuumed, { readOnly: true, timeout: 30_000 });
    let sizes;
    try {
      verifyServing(check, kept, { vouched: screen.vouched });
      progress(`checked in ${seconds(step)} s (the search index fits, no page is a posting that the gate drops, quick_check ok)`);
      sizes = sizesOf(check, statSync(vacuumed).size);
    } finally {
      check.close();
    }
    stop();
    const checksum = crc32cToBase64(await crc32cOfFile(vacuumed));
    renameSync(vacuumed, out);
    const result = { out, bytes: sizes.bytes, kept, total, leftOut, tables: sizes.tables, unlisted: sizes.unlisted, crc32c: checksum, seconds: (performance.now() - started) / 1000 };
    for (const line of summary(result)) log(line);
    return result;
  } finally {
    quietly(() => db?.close());
    for (const file of leftovers) rmSync(file, { force: true });
  }
}

const COUNTED = ['jobs', 'job_fields', 'job_prefectures', 'companies', 'careers', 'company_tags', 'company_aliases', COMPANY_FACTS_TABLE, REMOVAL_TABLE, VALID_THROUGH_TABLE, CLOSED_TEXT_TABLE, 'job_flags', 'job_chunks', 'chunk_vectors', 'vector_sets'];

// The size of each table in the file, indexes and the shadow tables of the search index counted with their table; from the pages (dbstat), so that the total is the file.
function sizesOf(db, fileBytes) {
  const owner = new Map(db.prepare('SELECT name, tbl_name FROM sqlite_master').all().map((r) => [r.name, r.tbl_name]));
  const groups = new Map();
  for (const r of db.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name').all()) {
    let group = owner.get(r.name) ?? r.name;
    if (group.startsWith(`${INDEX_TABLE}_`)) group = INDEX_TABLE;
    if (group === 'sqlite_schema' || group === 'sqlite_master') group = '(schema)';
    groups.set(group, (groups.get(group) ?? 0) + Number(r.bytes));
  }
  const tables = [...groups].map(([name, bytes]) => ({ name, bytes, ...(COUNTED.includes(name) ? { rows: db.prepare(`SELECT count(*) AS n FROM ${q(name)}`).get().n } : {}) })).sort((a, b) => b.bytes - a.bytes);
  return { bytes: fileBytes, tables, unlisted: fileBytes - tables.reduce((sum, t) => sum + t.bytes, 0) };
}

function summary(result) {
  const lines = [`kept ${result.kept} of ${result.total} postings${result.leftOut.total ? ` (left out: ${result.leftOut.restricted} restricted, ${result.leftOut.partTimeOnly} part-time only, ${result.leftOut.both} both${result.leftOut.excluded ? `, ${result.leftOut.excluded} excluded` : ''}${result.leftOut.notAPosting ? `, ${result.leftOut.notAPosting} not postings` : ''})` : ''}`];
  lines.push('size per table (indexes and the pages of the search index counted with their table):');
  for (const t of result.tables) lines.push(`  ${t.name.padEnd(24)} ${t.rows === undefined ? ''.padStart(9) : String(t.rows).padStart(9)} ${MB(t.bytes).padStart(10)} MB`);
  if (result.unlisted) lines.push(`  ${'(not in a table)'.padEnd(24)} ${''.padStart(9)} ${MB(result.unlisted).padStart(10)} MB`);
  lines.push(`  ${'total'.padEnd(24)} ${''.padStart(9)} ${MB(result.bytes).padStart(10)} MB (${result.bytes} bytes)`);
  lines.push(`${result.out}: crc32c ${result.crc32c}, ${result.bytes} bytes, made in ${result.seconds.toFixed(0)} s`);
  return lines;
}

const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export async function main(argv, { log = console.log, err = console.error, signals = process, exit = (code) => process.exit(code) } = {}) {
  let release = null, stopSignal = null;
  const listeners = Object.keys(SIGNAL_CODES).map((signal) => [signal, () => {
    if (stopSignal) { exit(SIGNAL_CODES[signal]); return; }
    stopSignal = signal;
    err(`build-serving: ${signal}: stopping at the end of this step; nothing is written to --out (another ${signal} quits at once)`);
  }]);
  for (const [signal, listener] of listeners) signals.on(signal, listener);
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: {
      db: { type: 'string' }, out: { type: 'string' }, 'keep-hidden': { type: 'boolean' }, 'keep-restricted': { type: 'boolean' }, 'drop-leaders': { type: 'boolean' }, force: { type: 'boolean' }, 'vector-model': { type: 'string' }, 'vector-dim': { type: 'string' },
      batch: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean' },
    } });
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required');
    if (!values.out) throw new Error('--out <file> is required');
    const whole = (flag, text) => {
      if (text === undefined) return undefined;
      const n = Number(text);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--${flag} must be a whole number of at least 1, not ${JSON.stringify(text)}`);
      return n;
    };
    const batch = whole('batch', values.batch), vectorDim = whole('vector-dim', values['vector-dim']);
    await checkOutTarget({ source: resolve(values.db), out: resolve(values.out), force: values.force });
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    try { release = acquireLock(`${resolve(values.out)}.lock`); } catch (e) { throw new Error(e.message); }
    await buildServing({
      source: values.db, out: values.out, keepHidden: values['keep-hidden'], keepRestricted: values['keep-restricted'], dropLeaders: values['drop-leaders'] === true, force: values.force, vectorModel: values['vector-model'], vectorDim, batch,
      log, progress: values.quiet ? undefined : (line) => err(`build-serving: ${line}`), shouldStop: () => stopSignal !== null,
    });
    return 0;
  } catch (e) {
    if (e instanceof BuildStopped) { err(`build-serving: stopped by ${stopSignal}; nothing was written to --out`); return SIGNAL_CODES[stopSignal]; }
    err(`build-serving: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  } finally {
    for (const [signal, listener] of listeners) signals.off(signal, listener);
    release?.();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) && !refuseNode('build-serving')) { // only on a Node that hands back a text that holds a NUL whole: the probe of node-version.mjs decides
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
