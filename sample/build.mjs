#!/usr/bin/env node
// Builds the database of the fictional sample: a SQLite file that mcp/server.mjs serves as it is, made from the committed rows of data/ in well under a second, with no network, no
// cloud account and no paid call.
//
//   node sample/build.mjs [--out <file>]      (default: sample/out/jobcontext-sample.sqlite)
//   node mcp/server.mjs --db sample/out/jobcontext-sample.sqlite
//
// What is in it:
//   - the tables of the server, filled with the rows of data/ through insertFixture (mcp/testdb.mjs; rows.mjs turns the files into its rows): the companies and their facts, the postings,
//     their fields and places, the other names of the companies, the flags, the days of validThrough, the notices of closed applications, and the postings taken out of service;
//   - the mark of a file whose data are invented: the table dataset_meta with the row ('fictional', 'true'), as mcp/store.mjs describes it, beside the name and the licence of the data.
//     The server then says in its title, its instructions and every answer that the data are fictional, and names no public source without "(fictional sample)";
//   - the vectors of every posting, made by the offline stand-in (vectors/fake.mjs: model fake-hash, 64 dimensions), which the server finds in the file and uses with no flag. It ranks by
//     the characters a request shares with a posting, not by meaning, and it sends nothing anywhere: so the postings of the sites that bar AI crawlers (ai_restricted) are embedded too, as
//     the rule that keeps their text from an embedding service has nothing to keep it from here;
//   - the search index of search_jobs (mcp/build-index.mjs).
// It is a main file, the kind the operator's pipeline makes, not a serving file: the server reads both. build-serving.mjs runs on it, but works the company facts out again from raw tables
// of the public sources, which the sample does not hold, and its file would keep only the readings and English names of the companies (build.test.mjs). Serve this file.
//
// The same data give the same rows in every table, apart from what the steps record of their own run (the time, the Node; build.test.mjs). The file is made beside --out under a name of
// its own and renamed when it is whole; it replaces only a sample database, never another file. No text of the sample holds a NUL, so any Node with node:sqlite builds it: the probe that
// the builders of a main file ask (mcp/node-version.mjs) has nothing to protect here.
//
// The code is under the Apache License 2.0; the data it reads under CC BY 4.0 (README.md).
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildIndex } from '../mcp/build-index.mjs';
import { DATASET_TABLE, readDataset } from '../mcp/store.mjs';
import { DatabaseSync, insertFixture, skip } from '../mcp/testdb.mjs';
import { buildVectors } from '../vectors/build.mjs';
import { createFakeEmbedder } from '../vectors/fake.mjs';
import { fixtureRows, readSample } from './rows.mjs';

export const DEFAULT_OUT = fileURLToPath(new URL('./out/jobcontext-sample.sqlite', import.meta.url));

// Why the build may not write `out`, or null. It may take a name that is free, or replace a sample database (a file marked as invented: a build of before, or a serving file made from one).
// Anything else is left as it is, whatever it is called: a database without the mark (the main file of a deployment), a file that is no database, a folder.
function targetProblem(out) {
  if (!existsSync(out)) return null;
  const notReplaced = (what) => `${out} ${what}: it is not replaced. Give --out a free name, or a sample database this command built`;
  if (!statSync(out).isFile()) return notReplaced('is not a file');
  let dataset = null;
  try {
    const probe = new DatabaseSync(out, { readOnly: true });
    try { dataset = readDataset(probe); } finally { probe.close(); }
  } catch { /* no database, or a mark that cannot be read */ }
  return dataset?.fictional ? null : notReplaced('exists and is no sample database (it has no mark of invented data)');
}

// Writes the sample database at `out`: made beside it under a name of its own and renamed to `out` when it is whole, so that `out` is a whole file or what it was. -> {out, postings, companies, seconds}
export async function buildSample({ out = DEFAULT_OUT } = {}) {
  if (skip) throw new Error(skip);
  const started = performance.now();
  out = resolve(out);
  const problem = targetProblem(out);
  if (problem) throw new Error(problem);
  const sample = readSample();
  const work = `${out}.build`;
  mkdirSync(dirname(out), { recursive: true });
  rmSync(work, { force: true }); // what a build that was stopped left
  let db = null;
  try {
    db = new DatabaseSync(work);
    db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF'); // a file of its own, renamed into place only when it is whole: nothing to keep safe while it is written
    insertFixture(db, fixtureRows(sample));
    // the mark, and beside it the builder's own keys (store.mjs reads none of them): the name of the data and its licence, as data/tables.json gives them
    db.exec(`CREATE TABLE ${DATASET_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
    const mark = db.prepare(`INSERT INTO ${DATASET_TABLE} (key, value) VALUES (?, ?)`);
    for (const [key, value] of [['fictional', 'true'], ['dataset', sample.tables.meta.dataset], ['licence', sample.tables.meta.licence]]) mark.run(key, String(value));
    const vectors = await buildVectors(db, { embedder: createFakeEmbedder(), includeAiRestricted: true, log: () => {} });
    if (vectors.stopped || vectors.failed.length || vectors.jobsIncomplete) throw new Error(`the offline vectors are not complete: ${JSON.stringify({ stopped: vectors.stopped, refused: vectors.failed.length, incomplete: vectors.jobsIncomplete })}`);
    await buildIndex(db);
    db.close();
    db = null;
    renameSync(work, out);
  } finally {
    db?.close();
    rmSync(work, { force: true });
  }
  return { out, postings: sample.postings.length, companies: sample.companies.length, seconds: (performance.now() - started) / 1000 };
}

export const USAGE = `usage: node sample/build.mjs [--out <file>]
  builds the database of the fictional sample at <file> (default ${DEFAULT_OUT}), which node mcp/server.mjs --db <file> serves;
  it replaces a sample database it built before, and no other file. Exit code: 0 built, 2 usage or error.`;

export async function main(argv, { log = console.log, err = console.error } = {}) {
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: { out: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) { log(USAGE); return 0; }
    const built = await buildSample({ out: values.out });
    log(`built ${built.out}: ${built.postings} postings of ${built.companies} companies, all fictional, with offline vectors and the search index, in ${built.seconds.toFixed(1)} s`);
    return 0;
  } catch (e) {
    err(`build: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || e.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') err(USAGE);
    return 2;
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
