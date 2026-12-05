// Embed the job postings of the SQLite file: jobs -> chunks (vectors/chunk.mjs) -> one map per job (job_chunks) and one vector per distinct chunk (chunk_vectors).
//
//   node vectors/build.mjs --db <file> [--limit N] [--dry-run] [--max-usd 20]      (--help for all flags)
//   node vectors/build.mjs --db <file> --prune [--dry-run]
//
// Resumable: a chunk that already has a vector (same title + text, model, dimension and recipe) is not embedded again, so run it again after an interruption, after
// the loader of the main database loaded more postings, or after a posting changed (only the chunks with new text cost anything). The recipe (vectors/recipe.mjs, e.g.
// c3000-title-doc-v1) is part of the key of the vectors and of the maps, so vector sets of other chunk sizes, models or dimensions in the same file are left alone.
//
// What a run does, in this order:
//   1. reads the jobs and prints what there is to do and an estimate. It stops here, writing nothing, if the estimate is above --max-usd (exit 3). It also stops and asks
//      for --yes (exit 3) when the set (model, dimension, recipe) has COMPLETED a build before and this run would re-embed more than 20% of its chunks: a rerun after a
//      changed text extraction would otherwise re-embed everything without a word. The file records per set whether a build has completed (table vector_sets: a FULL run,
//      one without --limit that left no posting out by --where, marks it when it reached the end without being stopped, and clears the mark when it starts). So a first run,
//      the resume of a run that was interrupted, and the full run after a --limit or --where test run are never asked; the failure and stop lines of a run say exactly which
//      command to run next.
//   2. takes a lock (<file>.vectors.lock) so that two builds cannot run at once, and writes the MAP of every job from its current text, those of restricted rows included:
//      before the first paid call, so that no job keeps ranges into a text it no longer has, whatever happens later (a refused chunk, the cap, a dead network). A job
//      whose chunks are not all embedded yet is left out of a search until they are (search.mjs).
//   3. embeds the distinct chunks that have no vector, window by window; a vector counts as stored only when its save has succeeded. It stops, keeping what it has, if the
//      tokens billed so far (not the estimate) are above --max-usd.
// Rows with ai_restricted = 1 (sites that bar AI crawlers) are NOT embedded unless --include-ai-restricted is given: their text would go to Google's API. They still get a map.
// With the offline stand-in (--fake, or --provider fake: vectors/fake.mjs) nothing is sent and nothing is billed, and the lines say so instead of tokens and dollars (offline: true, which
// main() sets when it makes that embedder); there is then no cap to stop at. A caller that hands in an embedder of its own gets the lines of a paid run, whatever the embedder is.
// The postings of the table job_exclusions (mcp/exclude-jobs.mjs: the operator took them out of service, a site opted out of being read) are NEVER embedded, with or without any
// flag, and a run says how many ("excluded (job_exclusions)"). They still get a map, they are not "incomplete", and they do not make the run partial. A table that cannot be read
// stops the run before anything is sent.
// --where "<SQL condition on jobs>" is an OPERATOR option: raw SQL typed in a terminal, trusted input (like match.mjs --where), kept in this module alone (search.mjs and match.mjs
// never import it) and stored nowhere. Only the postings it selects are embedded. It runs once, as SELECT rowid FROM jobs WHERE (<condition>), before anything is written or
// sent, so a mistake in it costs nothing. A posting outside it is treated exactly like a skipped restricted row: its map is written, it is not embedded, it is not "incomplete"
// (for the run, the exit code or the mark), and a later run without --where, or with a wider condition, embeds it. A run that leaves postings out is a PARTIAL run, like
// --limit: it neither marks the set completed nor takes a mark away, so widening a conditioned build is never asked about; it does ask when the set IS completed and it would
// re-embed more than 20% of its own chunks (a changed extraction). Only a run that leaves nothing out (no --where, or the last widening) completes the set.
// "Incomplete jobs" are those of the run's scope (up to the last job a --limit run looked at; restricted rows only if they are embedded; postings --where selects) with a chunk that has no vector.
// Exit code: 0 everything in the run's scope is complete, 1 some chunk was refused or some job of the scope is left without all its vectors, 2 usage or error,
// 3 stopped before or while spending (the cap, or --yes needed).
//
// A build that is killed inside a write leaves a hot journal (<file>-journal): read-only openers (--dry-run, match.mjs, openVectorIndex) then fail with "attempt to write a
// readonly database" until a read-write open rolls it back; running the build again, without --dry-run, does.
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CHUNK_CHARS, MIN_CHUNK_CHARS, chunkJob } from './chunk.mjs';
import { EMBEDDER_OPTIONS, EMBEDDER_USAGE, makeEmbedder, positive } from './config.mjs';
import { FAKE_PREFIX } from './fake.mjs';
import { clearSetCompleted, createVectorTables, hasVectorTables, incompleteJobs, inTransaction, markSetCompleted, pruneOrphans, requireCurrentSchema, saveJobChunks, saveVectors, setCompleted, storedHashes, vectorSchema } from './db.mjs';
import { acquireLock } from './lock.mjs';
import { DEFAULT_RECIPE, recipeLabel } from './recipe.mjs';
import { readExclusions } from '../mcp/exclusions.mjs';

const PAGE = 500;
const CONFIRM_SHARE = 0.2; // a completed set that a rerun would re-embed (or a prune would cut) by more than this share needs --yes
const BUSY_TIMEOUT_MS = 120_000; // how long a write waits for another process (the loader of the main database holds the write lock for the whole of its load)

// The rowids of the postings the operator's --where condition selects: OPERATOR-ONLY raw SQL, run as given inside SELECT rowid FROM jobs WHERE (<condition>) (jobs is not
// aliased, so a subquery may say jobs.hojin_bango; the new line before the closing parenthesis lets the condition end in a -- comment). Taken once, at the start of a run,
// before anything is written or sent: a mistake in the SQL costs nothing, and the plan, the maps, the embedding and the final count all see the same postings.
function selectedRowids(db, where) {
  if (typeof where !== 'string') throw new Error(`--where must be a string of SQL, not ${typeof where}`);
  if (!where.trim()) throw new Error('--where needs a condition (to embed every posting, leave the flag out)');
  try {
    return new Set(db.prepare(`SELECT rowid AS id FROM jobs WHERE (${where}\n)`).all().map((r) => r.id));
  } catch (e) {
    throw new Error(`the --where condition does not run on the jobs table: ${e.message}. Nothing was sent or written.`);
  }
}

// The jobs table in rowid order, each with its chunks: {id, hojin_bango, final_url, chunks, skip}. skip: why a row is not to be embedded, though it still gets its map:
// 'restricted' (ai_restricted = 1, without --include-ai-restricted), 'excluded' (a Set `excluded` is given and the row is in it: job_exclusions) or 'where' (a Set `included` is given
// and the row is not in it). The walk stops after `limit` jobs that have text and are not skipped. Read in pages, so no cursor stays open while we write.
function* eachJob(db, { limit = Infinity, chunkChars, title, includeAiRestricted, included = null, excluded = null }) {
  const page = db.prepare('SELECT rowid AS id, hojin_bango, final_url, title, text, ai_restricted FROM jobs WHERE rowid > ? ORDER BY rowid LIMIT ?');
  let after = 0, counted = 0;
  for (;;) {
    const rows = page.all(after, PAGE);
    if (!rows.length) return;
    for (const r of rows) {
      after = r.id;
      const skip = r.ai_restricted === 1 && !includeAiRestricted ? 'restricted' : excluded?.has(r.id) ? 'excluded' : included && !included.has(r.id) ? 'where' : null; // a restricted row outside the condition counts as restricted
      const chunks = chunkJob({ title: title ? r.title : null, text: r.text }, { maxChars: chunkChars });
      yield { id: r.id, hojin_bango: r.hojin_bango, final_url: r.final_url, chunks, skip };
      if (!skip && chunks.length && ++counted >= limit) return;
    }
  }
}

// First pass, read-only: what there is to do. -> {jobs, noText, chunks, unique, stored, toEmbed, estTokens, skippedRestricted, skippedExcluded, skippedByWhere, have}
// skippedRestricted: all the rows with ai_restricted = 1 of the file; skippedExcluded: all the postings of job_exclusions; skippedByWhere: the postings this walk met that --where
// leaves out (restricted and excluded rows are not among them).
function plan(db, { embedder, key, ...scope }) {
  const have = storedHashes(db, key);
  const unique = new Map(); // hash -> estimated tokens
  let jobs = 0, noText = 0, chunks = 0, skippedByWhere = 0;
  for (const job of eachJob(db, scope)) {
    if (job.skip) { if (job.skip === 'where') skippedByWhere++; continue; }
    if (!job.chunks.length) { noText++; continue; }
    jobs++;
    for (const c of job.chunks) {
      chunks++;
      if (!unique.has(c.hash)) unique.set(c.hash, embedder.estimateTokens({ text: c.text, title: c.title }));
    }
  }
  let stored = 0, toEmbed = 0, estTokens = 0;
  for (const [hash, tokens] of unique) {
    if (have.has(hash)) stored++;
    else { toEmbed++; estTokens += tokens; }
  }
  const skippedRestricted = scope.includeAiRestricted ? 0 : db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE ai_restricted = 1').get().n;
  return { jobs, noText, chunks, unique: unique.size, stored, toEmbed, estTokens, skippedRestricted, skippedExcluded: scope.excluded?.size ?? 0, skippedByWhere, have };
}

// The map of EVERY job the walk meets, restricted rows included (also of a job without text, which loses its old one), from its current text, in transactions of one page
// of jobs. A row that is not embedded must not keep a map into a text it no longer has either. -> {mapped: jobs that have chunks, lastId: rowid of the last job looked at}
function writeMaps(db, recipe, scope) {
  let mapped = 0, lastId = 0, batch = [];
  const save = () => { inTransaction(db, () => { for (const j of batch) saveJobChunks(db, recipe, j, j.chunks); }); batch = []; };
  for (const job of eachJob(db, scope)) {
    lastId = job.id;
    batch.push({ hojin_bango: job.hojin_bango, final_url: job.final_url, chunks: job.chunks.map(({ index, start, end, hash }) => ({ index, start, end, hash })) });
    if (job.chunks.length) mapped++;
    if (batch.length >= PAGE) save();
  }
  save();
  return { mapped, lastId };
}

// A command line to print: arguments quoted for a shell only where they need it.
const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
export const resumeCommand = (argv) => ['node vectors/build.mjs', ...argv.map(quote)].join(' ');

// The lock of a database file; an in-memory database needs none.
const lockFor = (db) => {
  const file = typeof db.location === 'function' ? db.location() : null;
  return file ? acquireLock(`${file}.vectors.lock`) : () => {};
};

class BudgetExceeded extends Error {}

const usd = (x) => `$${x < 0.1 ? x.toFixed(4) : x.toFixed(2)}`;
const tok = (x) => x.toLocaleString('en-US');
const plural = (x, word) => `${x} ${word}${x === 1 ? '' : 's'}`;
const oneLine = (s, max = 300) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max)}...` : t; };

export async function buildVectors(db, options) {
  const { embedder, limit, where, dryRun = false, maxUsd = 20, chunkChars = CHUNK_CHARS, title = true, task = 'RETRIEVAL_DOCUMENT', usdPerMTok = 0.15, windowChunks = 1000,
    includeAiRestricted = false, yes = false, busyTimeoutMs = BUSY_TIMEOUT_MS, resume, log = console.log, offline = false } = options;
  const recipe = recipeLabel({ chunkChars, title, task });
  const key = { model: embedder.model, dim: embedder.dim, recipe };
  // --where first: a condition that cannot run costs nothing, not even the upgrade of old vector tables below (the one write that comes before the estimate)
  const included = where === undefined || where === null ? null : selectedRowids(db, where);
  const excluded = new Set(readExclusions(db).rowids); // the postings the operator took out of service; a table that cannot be read stops the run here, before anything is sent or written
  const scope = { limit, chunkChars, title, includeAiRestricted, included, excluded };
  const t0 = Date.now();
  // Tables of the first version (no recipe) are upgraded in place before anything is planned: their rows are the default recipe's. The one write that comes
  // before the estimate and the cap; it changes no data. A dry run cannot do it and says so (storedHashes).
  if (!dryRun && vectorSchema(db) === 'old') {
    db.exec(`PRAGMA busy_timeout = ${Number(busyTimeoutMs)}`);
    createVectorTables(db);
    log(`migrated the vector tables of the first version: their rows now carry the recipe ${DEFAULT_RECIPE}`);
  }
  const { have, ...counts } = plan(db, { embedder, key, ...scope });
  const estUsd = offline ? 0 : (counts.estTokens * usdPerMTok) / 1e6; // the offline stand-in bills nothing: there is no cost to estimate or to cap
  const share = counts.unique ? counts.toEmbed / counts.unique : 0;
  const needsConfirmation = limit === undefined && setCompleted(db, key) && have.size > 0 && share > CONFIRM_SHARE; // a COMPLETED set that a full run would re-embed by a lot (see the header)
  const partial = limit !== undefined || counts.skippedByWhere > 0; // looked at part of the file, or left postings out: a test or a step, not a build of the set (see the header)
  const askText = `this rerun would embed ${counts.toEmbed} of ${counts.unique} chunks (${Math.round(share * 100)}%${offline ? '' : `, about ${tok(counts.estTokens)} tokens = ${usd(estUsd)}`}) although ${have.size} vectors of this model and recipe are already stored`;
  const goOn = (verb, extra = '') => `${verb}, ${resume ? `run: ${resume}${extra}` : `run the same build again${extra}`}`;

  log(`vectors: model ${embedder.model}, ${embedder.dim} dimensions, recipe ${recipe}`);
  if (included) log(`where: ${oneLine(where)} (operator SQL; it selects ${plural(included.size, 'row')} of jobs)`);
  log(`jobs ${counts.jobs} (without text: ${counts.noText}) | chunks ${counts.chunks} | unique ${counts.unique} | already stored ${counts.stored} | to embed ${counts.toEmbed}`);
  if (counts.skippedRestricted) log(`skipped ${counts.skippedRestricted} row${counts.skippedRestricted === 1 ? '' : 's'} with ai_restricted = 1 (their text is not sent anywhere; --include-ai-restricted embeds them too)`);
  if (counts.skippedExcluded) log(`excluded (job_exclusions): ${plural(counts.skippedExcluded, 'posting')} ${counts.skippedExcluded === 1 ? 'is' : 'are'} not embedded, their text is not sent anywhere (taken out of service with mcp/exclude-jobs.mjs)`);
  if (counts.skippedByWhere) log(`skipped ${plural(counts.skippedByWhere, 'posting')} outside the --where condition (their text is not sent anywhere; a run without --where, or with a wider condition, embeds them)`);
  log(offline ? `estimate: ${counts.toEmbed} chunks, about ${tok(counts.estTokens)} tokens: the offline stand-in embeds them on this machine, so nothing is sent and nothing is billed`
    : `estimate: ${counts.toEmbed} chunks, about ${tok(counts.estTokens)} tokens = ${usd(estUsd)} at $${usdPerMTok} per 1M tokens (cap ${usd(maxUsd)})`);
  const summary = { ...counts, recipe, estUsd, needsConfirmation, embedded: 0, storedTokens: 0, tokens: 0, usd: 0, jobsMapped: 0, jobsIncomplete: 0, failed: [], stopped: null, ms: 0 };
  if (dryRun) {
    if (needsConfirmation) log(`a real run would stop and ask for --yes: ${askText}`);
    return summary;
  }
  if (estUsd > maxUsd) {
    log(`stopped: the estimate ${usd(estUsd)} is above the cap ${usd(maxUsd)} (--max-usd); nothing was sent`);
    return { ...summary, stopped: 'estimate' };
  }
  if (needsConfirmation && !yes) {
    log(`stopped: ${askText}. Nothing was sent. If that is what you expect (the text extraction changed, say), it is a rebuild of a finished set and needs your word. ${goOn('To go ahead', ' --yes')}`);
    return { ...summary, stopped: 'confirm' };
  }

  const release = lockFor(db);
  const before = { ...embedder.stats };
  const billed = () => embedder.stats.tokens - before.tokens;
  try {
    db.exec(`PRAGMA busy_timeout = ${Number(busyTimeoutMs)}`);
    createVectorTables(db);
    // A full run rebuilds the set: until it reaches the end it is not "completed", so a rerun after a kill is a resume and is not asked. A partial run (--limit, or --where
    // leaving postings out) neither marks nor unmarks; a --limit run never asks either (it can only touch N jobs), a --where run asks as a full run does.
    if (!partial) clearSetCompleted(db, key);

    let pending = new Map(); // hash -> {text, title}: distinct chunks of this window that have no vector yet
    const buffer = []; // answered, not yet saved: {hash, vector, tokens}
    const refused = new Set(); // hashes the API refused in this run: not sent again

    // A vector counts as stored (embedded, in `have`) only after its save has succeeded; if the save throws, the rows stay in the buffer and nothing is counted.
    const saveBuffer = () => {
      if (!buffer.length) return;
      const rows = buffer.slice();
      saveVectors(db, key, rows);
      buffer.splice(0, rows.length);
      for (const r of rows) { have.add(r.hash); summary.storedTokens += r.tokens ?? 0; }
      summary.embedded += rows.length;
    };
    async function flush() {
      const hashes = [...pending.keys()];
      let failure = null;
      try {
        if (hashes.length) await embedder.embed(hashes.map((h) => pending.get(h)), {
          task,
          onResult: (i, r) => {
            buffer.push({ hash: hashes[i], vector: r.vector, tokens: r.tokens });
            if (buffer.length >= 50) saveBuffer();
            if (!offline && (billed() * usdPerMTok) / 1e6 > maxUsd) throw new BudgetExceeded(); // what was billed so far, not the estimate
          },
          onError: (i, e) => { refused.add(hashes[i]); summary.failed.push({ hash: hashes[i], error: e.message }); },
        });
      } catch (e) {
        failure = e;
        throw e;
      } finally {
        try { saveBuffer(); } catch (saveError) { if (!failure) throw saveError; } // keep the first error if there was one
        pending = new Map();
        summary.tokens = billed();
        summary.usd = offline ? 0 : (summary.tokens * usdPerMTok) / 1e6;
        if (!failure && hashes.length) log(`progress: ${summary.embedded}/${counts.toEmbed} chunks stored | ${offline ? 'nothing sent, nothing billed (the offline stand-in)' : `billed ${tok(summary.tokens)} tokens = ${usd(summary.usd)}`} | ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      }
    }

    let lastId = 0, leftOut = 0; // leftOut: the postings this run's walk met that --where leaves out (the plan's count, plus any that appeared since)
    try {
      ({ mapped: summary.jobsMapped, lastId } = writeMaps(db, recipe, scope));
      for (const job of eachJob(db, scope)) {
        if (job.skip) { if (job.skip === 'where') leftOut++; continue; } // a restricted row, or one outside --where: it has its map, and its text stays here
        for (const c of job.chunks) if (!have.has(c.hash) && !refused.has(c.hash) && !pending.has(c.hash)) pending.set(c.hash, { text: c.text, title: c.title });
        if (pending.size >= windowChunks) await flush();
      }
      await flush();
    } catch (e) {
      summary.tokens = billed();
      summary.usd = offline ? 0 : (summary.tokens * usdPerMTok) / 1e6;
      // billed is exact (the client counts every answer); what is stored is what its save has confirmed. The difference was paid for and is not in the file: answers
      // that arrived with a failed save, or in the batch whose callback stopped the run, are dropped. So it is said in tokens, which add up, not in chunks, which do not.
      const lost = Math.max(0, summary.tokens - summary.storedTokens);
      const bill = offline ? `nothing was sent or billed (the offline stand-in); stored: ${plural(summary.embedded, 'chunk')}. What is stored is kept. ${goOn('To continue')}`
        : `billed ${tok(summary.tokens)} tokens = ${usd(summary.usd)} so far; stored: ${plural(summary.embedded, 'chunk')} (${tok(summary.storedTokens)} tokens)`
        + `${lost ? `; paid for and not stored: ${tok(lost)} tokens = ${usd((lost * usdPerMTok) / 1e6)}, they will be paid for again` : ''}. What is stored is kept. ${goOn('To continue')}`;
      if (!(e instanceof BudgetExceeded)) {
        log(`failed: ${e.message} | ${bill}`);
        throw e;
      }
      summary.stopped = 'max-usd';
      log(`stopped: the tokens billed so far are above the cap ${usd(maxUsd)} (--max-usd) | ${bill}`);
    }
    // the jobs of THIS run's scope that lack a vector: not those a --limit run did not look at, not the restricted rows, the excluded postings or the postings outside --where it left out
    summary.jobsIncomplete = incompleteJobs(db, key, { upToRowid: limit === undefined ? undefined : lastId, includeAiRestricted, only: included, except: excluded });
    if (!partial && leftOut === 0 && !summary.stopped) markSetCompleted(db, key);
  } finally {
    release();
  }
  summary.ms = Date.now() - t0;
  const spent = (name) => embedder.stats[name] - before[name];
  log(`done: embedded ${summary.embedded} chunks${offline ? ' on this machine (the offline stand-in: nothing was sent, nothing billed)' : ` (requests ${spent('requests')}, retries ${spent('retries')}, splits ${spent('splits')}) | billed ${tok(summary.tokens)} tokens = ${usd(summary.usd)}`} | `
    + `jobs mapped ${summary.jobsMapped}, incomplete ${summary.jobsIncomplete} | refused chunks ${summary.failed.length} | ${(summary.ms / 1000).toFixed(1)} s`);
  return { ...summary, requests: spent('requests'), retries: spent('retries'), splits: spent('splits') };
}

// --prune: the map rows of jobs that are no longer in jobs, then the vectors that no map row points to (db.mjs pruneOrphans). Like a rebuild, it asks for --yes (exit 3) when it
// would remove more than 20% of a set (the map rows of a recipe, the vectors of a model + dimension + recipe): that is what a clean reload looks like when jobs was emptied
// first. -> {mapRows, jobs, vectors, sets, needsConfirmation, stopped?}
export async function pruneVectors(db, { dryRun = false, yes = false, resume, log = console.log } = {}) {
  requireCurrentSchema(db);
  if (!hasVectorTables(db)) {
    log('there are no vector tables in this file: nothing to prune');
    return { mapRows: 0, jobs: 0, vectors: 0, sets: [], needsConfirmation: false };
  }
  const release = dryRun ? () => {} : lockFor(db);
  try {
    if (!dryRun) db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const look = pruneOrphans(db, { dryRun: true });
    const big = look.sets.filter((x) => x.total > 0 && x.orphans / x.total > CONFIRM_SHARE).sort((x, y) => y.orphans / y.total - x.orphans / x.total)[0];
    const result = { ...look, needsConfirmation: Boolean(big) };
    const ask = big && `this would remove ${big.orphans} of ${big.total} ${big.label} (${Math.round((big.orphans / big.total) * 100)}%, more than ${CONFIRM_SHARE * 100}%)`;
    const line = (verb) => `${verb} ${plural(look.mapRows, 'map row')} of ${plural(look.jobs, 'job')} no longer in jobs and ${plural(look.vectors, 'vector')} that no job points to`;
    if (dryRun) {
      log(line('would remove'));
      if (big) log(`a real run would stop and ask for --yes: ${ask}`);
      return result;
    }
    if (big && !yes) {
      log(`stopped: ${ask}. If that is what you expect (jobs was emptied before a reload?), the rest of the file is not needed. To go ahead, ${resume ? `run: ${resume} --yes` : 'run the same prune again with --yes'}; nothing was removed`);
      return { ...result, stopped: 'confirm' };
    }
    pruneOrphans(db);
    log(line('removed'));
    return result;
  } finally {
    release();
  }
}

const USAGE = `Usage: node vectors/build.mjs --db <file> [--limit N] [--where "<SQL>"] [--dry-run] [--max-usd 20]
       node vectors/build.mjs --db <file> --prune [--dry-run]
Embeds the job postings of <file> (the jobs table that the loader of the main database fills) and stores the vectors in the same file (tables chunk_vectors and job_chunks).
Resumable: chunks that already have a vector are skipped. Rows with ai_restricted = 1 are not embedded unless --include-ai-restricted is given. Postings of the table job_exclusions (taken out of service with mcp/exclude-jobs.mjs) are never embedded.
  --db <file>        the SQLite file; required, there is no default, so that the production file is never written by accident
  --limit N          only the first N postings that have text
  --where "<SQL>"    OPERATOR-ONLY, raw SQL for your own terminal: embed only the postings for which this condition on the table jobs is true, for example
                       --where "NOT EXISTS (SELECT 1 FROM job_fields f WHERE f.hojin_bango = jobs.hojin_bango AND f.final_url = jobs.final_url AND f.part_time_only = 1)"
                     It is run as it is, as SELECT rowid FROM jobs WHERE (<condition>), once, before anything is written or sent, so a SQL error stops the run at that point
                     (exit 2, nothing sent); call the table jobs, without an alias. Never build it from text a user, a model or a web page supplied: nothing in search or match takes it.
                     The other postings are skipped like rows with ai_restricted = 1: they get their map, nothing of them is sent, they are not "incomplete" (not for the exit code
                     either), and a later run without --where, or with a wider condition, embeds them. A run that leaves postings out does not mark the set completed (nor take a mark
                     away), so widening it later is not asked about --yes; a run that leaves none out is a full run. --dry-run says how many it leaves out
  --dry-run          count and estimate, call nothing, write nothing
  --max-usd N        stop if the estimate, or later the tokens billed so far, would cost more than N dollars (default 20)
  --yes              go ahead although a COMPLETED set of this model and recipe would be re-embedded by more than 20% (the text extraction changed), or --prune would remove
                     more than 20% of a set. Without it such a run stops (exit 3) and prints the numbers and the command. A first run, the resume of an interrupted
                     run and the full run after a --limit or --where test run are never asked
  --include-ai-restricted   also embed the rows with ai_restricted = 1 (sites that bar AI crawlers): their text is sent to Google's API
  --chunk-chars N    chunk size in characters (default ${CHUNK_CHARS}, at least ${MIN_CHUNK_CHARS}); a chunk must stay under the model's 2,048 tokens, about 1.8 characters each in Japanese
  --no-title         do not send the posting title with each chunk (a recipe of its own: c<size>-notitle-doc-v1)
  --window N         distinct new chunks per round of requests (default 1000); vectors are saved as they arrive
  --price N          dollars per 1M input tokens (default 0.15)
  --prune            instead of embedding: remove the map rows of jobs that are no longer in jobs and the vectors that no map row points to (no VACUUM); with --dry-run it only counts
${EMBEDDER_USAGE}
Exit code: 0 everything in the run's scope is complete, 1 some chunk was refused or a job of the scope is incomplete, 2 usage or error, 3 stopped by --max-usd or because --yes is needed.`;

export async function main(argv, overrides = {}) {
  const log = overrides.log ?? console.log, err = overrides.err ?? console.error;
  let values;
  try {
    ({ values } = parseArgs({
      args: argv, strict: true,
      options: {
        db: { type: 'string' }, limit: { type: 'string' }, where: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'max-usd': { type: 'string' }, 'chunk-chars': { type: 'string' }, window: { type: 'string' }, price: { type: 'string' },
        yes: { type: 'boolean' }, prune: { type: 'boolean' }, 'include-ai-restricted': { type: 'boolean' }, 'no-title': { type: 'boolean' }, help: { type: 'boolean' }, ...EMBEDDER_OPTIONS,
      },
    }));
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required');
    if (!existsSync(values.db)) throw new Error(`${values.db} does not exist (the loader of the main database makes it)`);
    if (values.prune && values.where !== undefined) throw new Error('--where does not apply to --prune (a prune looks at the whole file)');
    const refresh = (overrides.env ?? process.env).JC_REFRESH_TAG; // set by the weekly refresh (a step of the operator's pipeline) for the commands it runs: the cap of the owner comes from it, never the default of $20
    if (refresh && !values.prune && values['max-usd'] === undefined) throw new Error(`inside the weekly refresh ${refresh} (JC_REFRESH_TAG) --max-usd is required: the runner gives what is left of the cap of the run`);
    const options = {
      limit: positive('--limit', values.limit), dryRun: Boolean(values['dry-run']), maxUsd: positive('--max-usd', values['max-usd'], { float: true }),
      chunkChars: positive('--chunk-chars', values['chunk-chars']), windowChunks: positive('--window', values.window), usdPerMTok: positive('--price', values.price, { float: true }),
    };
    if (options.chunkChars !== undefined && options.chunkChars < MIN_CHUNK_CHARS) throw new Error(`--chunk-chars must be at least ${MIN_CHUNK_CHARS}`);
    const { DatabaseSync } = await import('node:sqlite');
    const resume = resumeCommand(argv);
    if (values.prune) {
      const db = new DatabaseSync(values.db, { readOnly: options.dryRun, timeout: 30_000 });
      try { return (await pruneVectors(db, { dryRun: options.dryRun, yes: Boolean(values.yes), resume, log })).stopped ? 3 : 0; } finally { db.close(); }
    }
    const embedder = overrides.embedder ?? makeEmbedder(values);
    const offline = !overrides.embedder && String(embedder.model).startsWith(FAKE_PREFIX); // --fake: the stand-in this command made, which sends and bills nothing
    const db = new DatabaseSync(values.db, { readOnly: options.dryRun, timeout: 30_000 }); // wait up to 30 s for a writer instead of failing at once
    try {
      const flags = { yes: Boolean(values.yes), includeAiRestricted: Boolean(values['include-ai-restricted']), title: !values['no-title'], where: values.where };
      const s = await buildVectors(db, { ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)), ...flags, embedder, resume, log, offline });
      return s.stopped ? 3 : s.failed.length || s.jobsIncomplete ? 1 : 0;
    } finally { db.close(); }
  } catch (e) {
    err(`${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
