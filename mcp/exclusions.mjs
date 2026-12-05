// The postings that the operator has taken out of service. A site can opt out of being read (robots.txt of hitomgr.jp opts 271 tenants out of /csaiyo/<id>/ and /dsaiyo/<id>/, and the same
// tenants on saiyo-job.jp publish no robots.txt): the posting stays where it is in the table jobs, and one row of the table job_exclusions of the main file says that it is not to be served:
//   job_exclusions   hojin_bango, final_url (the key of jobs), reason (a key of EXCLUSION_REASONS), added_at (an ISO time)
// exclude-jobs.mjs, which the operator runs with an explicit --db, adds the rows, removes them and lists them. The server reads the table once, at start (restart it after a change): the
// postings it names are in none of its answers whatever the mode (a restricted posting that --ai-restricted serve brings back is not one of them), and build-serving.mjs leaves them out of a
// serving file, with --keep-hidden and --keep-restricted too. A row for a posting that jobs does not have leaves nothing out.
// The paid steps of the operator read it as well and never send an excluded posting anywhere: vectors/build.mjs (embeddings), and two steps of the operator's pipeline that are not in this
// repository: the extraction (its scope, planned and asked again at send time) and the company types (the titles and lines they read). They count the postings as "excluded (job_exclusions)".
// The server imports this file, so it imports nothing from outside the server's folder (what goes to a server is the import closure of server.mjs).
export const EXCLUSION_TABLE = 'job_exclusions';
// The reasons are the ones the owner named for the removal notices (2026-10-16; removals.mjs has the words a client is told for each): the site does not allow the collection, the company asked,
// the posting is gone from the official site, our collector is blocked, and, only once a source's dates have proved reliable (95% or more of about 30 checked postings really closed), the
// page's own deadline has passed (2026-10-17: until then such a posting is flagged, valid_through_passed, and not removed). The sixth is not a decision about a posting but a fact about a page: it
// is a list or search page of several openings, or one with nothing on it, which the quality gate of the loader (jobs/quality.mjs, screenRow) keeps out of the database since it was added and which the
// main file held, 2,399 of them, before. The gate is the only judge: not-a-posting.mjs asks it for every row (exclude-jobs.mjs --screen writes the answer into this table, build-serving.mjs asks it again
// for the file it makes), and the server, which imports nothing outside its own folder, never does.
export const NOT_A_POSTING = 'not_a_posting';
// One of the last fixes after the data audit of 2026-10-23 (2026-10-24): the seventh is a fact about the company the posting was collected for. gBizINFO marks a corporation that the register has closed (merged into another company, or
// dissolved) with the status 閉鎖 and the words （閉鎖） behind its name; 11 of them still had 672 postings, 399 of them served, on the file of 2026-10-23. Nobody sees a live posting under a company that no
// longer exists: exclude-jobs.mjs --closed-companies writes the rows, and a closed company whose postings are another company's (the successor is named in the text and is in the list) is moved first
// (by a step of the operator's pipeline, not in this repository).
export const COMPANY_CLOSED = 'company_closed';
// is this the name of a closed corporation? gBizINFO writes （閉鎖） behind it ("架空建設株式会社（閉鎖）")
export const isClosedName = (name) => /\(閉鎖\)\s*$/.test(String(name ?? '').normalize('NFKC'));
export const EXCLUSION_REASONS = Object.freeze({
  robots_opt_out: 'the robots.txt of the site that serves the postings opts its tenant out (hitomgr.jp: Disallow: /csaiyo/<id>/, /dsaiyo/<id>/; the same tenants on *.saiyo-job.jp publish none)',
  company_request: 'the company asked jobContext to stop showing the posting',
  gone_from_source: 'the posting is no longer on the official site, at the last check',
  bot_blocked: 'the site no longer lets the collector read its postings (a block of the bot)',
  deadline_passed: "the page's own deadline (validThrough) has passed, for a source whose dates have been checked and found reliable",
  [NOT_A_POSTING]: 'the page is a list or search page of several openings (or one with nothing on it), not one posting: the quality gate of the loader would not have loaded it',
  [COMPANY_CLOSED]: 'the company the posting was collected for no longer exists as a legal entity (gBizINFO status 閉鎖: merged into another company or dissolved; its name ends in （閉鎖）)',
  // the fixes of the refresh of 2026-10-29 (2026-10-30): one company held the jobcan, jposting and hrmos tenants of three others, from links with no anchor text on its site, and two more held the
  // hrmos tenant or a page of another company. The company it belongs to keeps its own row of the same address; exclude-jobs.mjs --company takes out this company's row only.
  wrong_company: "the posting is another company's: it was collected under this company through a link to that company's careers tenant or site; it may be listed under the company it belongs to (when that company is in jobContext, stores the address and serves it)",
});

// The condition on a table of jobs, under the name `alias`, that holds for a posting the table excludes (SQL made of fixed text; the name of the table is ours).
export const excludedSql = (alias, table = EXCLUSION_TABLE) => `EXISTS (SELECT 1 FROM ${table} x WHERE x.hojin_bango = ${alias}.hojin_bango AND x.final_url = ${alias}.final_url)`;

// -> {present, rowids, byReason}: does the file have the table, the rowids of the postings of jobs that it excludes, and how many of them for each reason. A table that lacks a column is an error
// and not "nothing excluded": a server that does not know what to leave out must not serve.
export function readExclusions(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const columns = db.prepare(`SELECT name FROM pragma_table_info(?, ?)`).all(EXCLUSION_TABLE, schema).map((c) => c.name);
  if (!columns.length) return { present: false, rowids: [], byReason: {} };
  const lacking = ['hojin_bango', 'final_url', 'reason'].filter((column) => !columns.includes(column));
  if (lacking.length) throw new Error(`table ${EXCLUSION_TABLE} has no column ${lacking.join(', ')}: the postings it should leave out would be served; make it again with node mcp/exclude-jobs.mjs`);
  const rows = db.prepare(`SELECT j.rowid AS rid, x.reason AS reason FROM ${schema}.jobs j JOIN ${schema}.${EXCLUSION_TABLE} x ON x.hojin_bango = j.hojin_bango AND x.final_url = j.final_url ORDER BY j.rowid`).all();
  const byReason = {};
  for (const row of rows) byReason[row.reason] = (byReason[row.reason] ?? 0) + 1;
  return { present: true, rowids: rows.map((row) => row.rid), byReason };
}
