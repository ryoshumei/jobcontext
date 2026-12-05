#!/usr/bin/env node
// Builds the search index of the MCP server (mcp/server.mjs) into the SQLite file that the loader of the main database makes (a step of the operator's pipeline, not in this repository):
//
//   node mcp/build-index.mjs --db <main database> [--limit N] [--quiet]
//
// The server finds postings by keyword through this index when the file has it. Without it the server still works, through the slower paths it had before, and says so on
// stderr when it starts. The index is made of the text of every posting (title and text) folded as fold.mjs says: NFKC and lower case, so that width and case never
// matter, a mix of widths inside one word included; as one token for every position of the text, so that a word of two characters (経理, 営業) is as easy to find as a longer
// one, and a word of two letters (AI) can be asked for as a word; and a few tokens for the filters (public mode, company, source, and the employment types and the
// part-time-only mark of job_fields, when the file has that table) so that no filter needs the postings. See fold.mjs for the tokens. It is two tables of their own,
// jobs_fold_fts and jobs_fold_meta: nothing that was in the file is changed, the postings and their jobs_fts included.
//
// Run it again whenever the postings change (after the loader loaded more of them, after a posting was fetched again, after the ai_restricted flags or the sources
// changed, after the field build wrote the employment types again: steps of the operator's pipeline). It builds the new index beside the old one and swaps it in at the end, in one transaction: what a server reads is always a whole index, the old one or the new
// one, and a server that is already running notices the swap within a few seconds and uses the new index if it fits the postings. A server whose file no longer fits its
// index (other postings, other flags, other sources, other employment types, texts fetched again) does not use it and says so. While it runs the file holds both indexes, about 1.4 GB each for
// 113,000 postings, and it takes two to four minutes for that many. The build holds the write lock while it writes each batch and during the merge at the end, so it slows
// a server that is reading the file: a search may wait a second or two during the batches, and ten to twenty seconds while the index is merged.
//
// Stopping it. Ctrl-C (SIGINT), SIGTERM and SIGHUP stop the build at the end of the batch it is writing (or of the merge, which cannot be interrupted and can take twenty
// seconds): it drops the half-built table, releases its lock and exits, with the file as it was and no journal left; press the key again to quit at once. A build that is
// killed outright (SIGKILL, a power cut) cannot clean up: the transaction it was in stays in a journal file (<file>-journal) next to the database, and until a writer has
// opened the file once, a server cannot read it (a running one answers every search with an instruction to rerun the build, a new one does not start and says so). Any
// build does that, or the sqlite3 shell; nothing is lost. A table the build left behind is dropped by the next one.
//
// --limit makes a test index of the first N postings. No server uses it, and it is refused when the file already has a complete index, which it would replace.
//
// Exit code: 0 done, 2 usage or error, 129 / 130 / 143 stopped by SIGHUP / SIGINT / SIGTERM (nothing changed).
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { acquireLock } from '../vectors/lock.mjs';
import { refuseNode } from './node-version.mjs';
import { fieldsInfo, typesOf } from './fields.mjs';
import { FORMAT, columnTokens, fold, metaTokens } from './fold.mjs';
import { INDEX_TABLE, META_TABLE, NEXT_TABLE, addFlag, addKey, addSource, fieldsFingerprint, hex8, readIndexMeta, textFingerprint } from './search-index.mjs';

const REQUIRED = ['hojin_bango', 'source', 'title', 'text', 'ai_restricted'];
const BUSY_TIMEOUT_MS = 120_000; // the loader of the main database holds the write lock for the whole of its load
export const USAGE = `usage: node mcp/build-index.mjs --db <file> [--limit N] [--batch N] [--quiet]
  --db <file>   the SQLite file of the loader of the main database (the same one the server is given); two tables are added to it, nothing else is written
  --limit N     a test index of the first N postings, which no server uses; refused when the file has a complete index (try it on a copy)
  --batch N     postings written in one transaction, and between two looks for a signal (default 2000)
  --quiet       no progress lines
  --help
Run it again after the postings change. Ctrl-C stops it and undoes it. Exit code: 0 done, 2 usage or error, 130 stopped.`;

function requireJobs(db) {
  const have = new Set(db.prepare("SELECT name FROM pragma_table_info('jobs')").all().map((r) => r.name));
  if (!have.size) throw new Error('the database has no table jobs (the loader of the main database makes it)');
  const lacking = REQUIRED.filter((column) => !have.has(column));
  if (lacking.length) throw new Error(`table jobs has no column ${lacking.join(', ')}; the file was made by an older loader of the main database, run the current one on it`);
}

export class BuildStopped extends Error {
  constructor() { super('the build was stopped'); this.name = 'BuildStopped'; }
}

const dropNext = (db) => db.exec(`DROP TABLE IF EXISTS ${NEXT_TABLE}`);
const quietly = (fn) => { try { fn(); } catch { /* nothing to undo */ } };

// How big the index is in the file, from the pages of its tables; null when this SQLite cannot list them (dbstat).
function indexBytes(db) {
  try { return Number(db.prepare(`SELECT sum(pgsize) AS bytes FROM dbstat WHERE name LIKE '${INDEX_TABLE}%'`).get().bytes) || null; } catch { return null; }
}

// Builds the index of every posting of `jobs` (or the first `limit`) and swaps it in. progress({done, total, chars}) is called after every batch of `batch` postings, and
// shouldStop() is asked after every batch and before the merge and the swap: when it says yes the build undoes itself (the table it was writing is dropped, the index that
// was there is untouched) and throws BuildStopped. -> {postings, chars, seconds, optimizeSeconds, bytes}
export async function buildIndex(db, { limit, batch = 2000, progress, shouldStop } = {}) {
  requireJobs(db);
  // --limit makes a test index, which no server uses: it must never take the place of a complete one that a server is using
  const existing = limit === undefined ? null : readIndexMeta(db);
  if (existing && existing.status === 'complete' && existing.format === String(FORMAT) && !existing.limit) {
    throw new Error(`this file has a complete search index (${existing.jobs} postings, built ${existing.built_at}) and --limit would replace it with one of ${limit} postings, which no server uses. Try --limit on a copy of the file`);
  }
  const started = performance.now();
  const texts = textFingerprint(db) ?? 'none'; // before the postings are read, so that a change while they are is seen by the first server that checks
  const fields = fieldsInfo(db).available, fieldsHash = fieldsFingerprint(db); // the same for the employment types
  dropNext(db);
  db.exec(`CREATE VIRTUAL TABLE ${NEXT_TABLE} USING fts5(title, text, meta, content='', tokenize='ascii', detail=full)`);
  try {
    const available = db.prepare('SELECT count(*) AS n FROM jobs').get().n;
    const total = limit === undefined ? available : Math.min(limit, available);
    const page = db.prepare(fields // pages, so that no cursor stays open while we write
      ? `SELECT j.rowid AS rid, j.hojin_bango, j.final_url, j.source, j.title, j.text, j.ai_restricted, f.employment_types, f.part_time_only
         FROM jobs j LEFT JOIN job_fields f ON f.hojin_bango = j.hojin_bango AND f.final_url = j.final_url WHERE j.rowid > ? ORDER BY j.rowid LIMIT ?`
      : 'SELECT rowid AS rid, hojin_bango, final_url, source, title, text, ai_restricted FROM jobs WHERE rowid > ? ORDER BY rowid LIMIT ?');
    const add = db.prepare(`INSERT INTO ${NEXT_TABLE} (rowid, title, text, meta) VALUES (?, ?, ?, ?)`);
    let after = 0, done = 0, chars = 0, visible = 0, maxRowid = 0, keys = 0, flags = 0, srcs = 0;
    while (done < total) {
      const rows = page.all(after, Math.min(batch, total - done));
      if (!rows.length) break;
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          const title = fold(row.title), text = fold(row.text);
          add.run(row.rid, columnTokens(title), columnTokens(text), metaTokens({ ...row, employment: typesOf(row.employment_types), partTimeOnly: Number(row.part_time_only) === 1 }));
          chars += title.length + text.length;
          if (row.ai_restricted === 0) visible++;
          keys = addKey(keys, row.rid, row.hojin_bango, row.final_url);
          flags = addFlag(flags, row.rid, row.ai_restricted);
          srcs = addSource(srcs, row.rid, row.source);
        }
        db.exec('COMMIT');
      } catch (e) {
        quietly(() => db.exec('ROLLBACK'));
        throw e;
      }
      after = rows.at(-1).rid;
      maxRowid = after;
      done += rows.length;
      progress?.({ done, total, chars });
      await new Promise((resolve) => setImmediate(resolve)); // let the event loop run: a signal is handled between two batches (see main)
      if (shouldStop?.()) throw new BuildStopped();
    }
    if (shouldStop?.()) throw new BuildStopped();
    const merging = performance.now();
    db.exec(`INSERT INTO ${NEXT_TABLE} (${NEXT_TABLE}) VALUES ('optimize')`); // one segment: smaller, and the fastest to read
    const optimizeSeconds = (performance.now() - merging) / 1000;

    if (shouldStop?.()) throw new BuildStopped(); // a signal that came during the merge, which cannot be interrupted: nothing has been swapped yet
    const seconds = (performance.now() - started) / 1000;
    const meta = {
      format: String(FORMAT), fold: 'nfkc+signs+lower', tokens: 'bigram+word+meta, fts5 ascii detail=full', unicode: process.versions.unicode, node: process.version, status: 'complete',
      built_at: new Date().toISOString(), jobs: done, max_rowid: maxRowid, visible, keys: hex8(keys), flags: hex8(flags), srcs: hex8(srcs), fields: fieldsHash, texts, chars, seconds: seconds.toFixed(1), ...(limit === undefined ? {} : { limit }),
    };
    db.exec('BEGIN IMMEDIATE'); // the swap: the old index and its description go, the new ones take their names, all at once
    try {
      db.exec(`DROP TABLE IF EXISTS ${INDEX_TABLE}`);
      db.exec(`ALTER TABLE ${NEXT_TABLE} RENAME TO ${INDEX_TABLE}`);
      db.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
      db.exec(`DELETE FROM ${META_TABLE}`);
      const put = db.prepare(`INSERT INTO ${META_TABLE} (key, value) VALUES (?, ?)`);
      for (const [key, value] of Object.entries(meta)) put.run(key, String(value));
      db.exec('COMMIT');
    } catch (e) {
      quietly(() => db.exec('ROLLBACK'));
      throw e;
    }
    return { postings: done, chars, seconds, optimizeSeconds, bytes: indexBytes(db) };
  } catch (e) {
    quietly(() => db.exec('ROLLBACK'));
    quietly(() => dropNext(db));
    throw e;
  }
}

const duration = (seconds) => (seconds < 90 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s` : `${Math.floor(seconds / 60)} min ${String(Math.round(seconds % 60)).padStart(2, '0')} s`);

const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

// signals: where signals come from (process; the tests give their own); exit: what a second signal does (process.exit)
export async function main(argv, { log = console.log, err = console.error, signals = process, exit = (code) => process.exit(code) } = {}) {
  let release = null, db = null, stopSignal = null;
  const listeners = Object.keys(SIGNAL_CODES).map((signal) => [signal, () => {
    if (stopSignal) { exit(SIGNAL_CODES[signal]); return; } // the second one: quit now, whatever is half done (a journal may be left; the next build undoes it)
    stopSignal = signal;
    err(`build-index: ${signal}: stopping; the build undoes what it has written and leaves the file as it was (another ${signal} quits at once and leaves a journal that the next build undoes)`);
  }]);
  for (const [signal, listener] of listeners) signals.on(signal, listener);
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: { db: { type: 'string' }, limit: { type: 'string' }, batch: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean' } } });
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required');
    if (!existsSync(values.db)) throw new Error(`cannot open ${values.db}: it does not exist (the loader of the main database makes it)`);
    const whole = (flag, text) => {
      if (text === undefined) return undefined;
      const n = Number(text);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--${flag} must be a whole number of at least 1, not ${JSON.stringify(text)}`);
      return n;
    };
    const limit = whole('limit', values.limit), batch = whole('batch', values.batch);
    const { DatabaseSync } = await import('node:sqlite');
    try { release = acquireLock(`${values.db}.index.lock`); } catch (e) { throw new Error(e.message); }
    db = new DatabaseSync(values.db, { timeout: BUSY_TIMEOUT_MS });
    let lastLine = -Infinity;
    const done = await buildIndex(db, {
      limit,
      batch,
      shouldStop: () => stopSignal !== null,
      progress: values.quiet ? undefined : ({ done: n, total }) => {
        if (performance.now() - lastLine < 2000 && n < total) return;
        lastLine = performance.now();
        err(`indexing ${n}/${total} postings (${Math.round((100 * n) / total)}%)`);
      },
    });
    log(`indexed ${done.postings} postings (${(done.chars / 1e6).toFixed(1)} million characters) in ${duration(done.seconds)}, of which ${duration(done.optimizeSeconds)} merging the index`);
    log(done.bytes === null ? `the index tables ${INDEX_TABLE} and ${META_TABLE} are in the file` : `the index is ${(done.bytes / 1e6).toFixed(0)} MB in the file (table ${INDEX_TABLE})`);
    return 0;
  } catch (e) {
    if (e instanceof BuildStopped) {
      err(`build-index: stopped by ${stopSignal}; the new index was dropped and the file is as it was`);
      return SIGNAL_CODES[stopSignal];
    }
    err(`build-index: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  } finally {
    for (const [signal, listener] of listeners) signals.off(signal, listener);
    quietly(() => db?.close());
    release?.();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) && !refuseNode('build-index')) { // refused on a Node whose node:sqlite cuts a text at a NUL (node-version.mjs)
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
