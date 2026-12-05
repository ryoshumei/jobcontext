// The description of a serving file, in the file: what build-serving.mjs wrote and the server reads. A serving file is the database cut down to what the server needs, for the
// postings it serves by default (not restricted, not part-time only; and never the ones the operator took out of service, exclusions.mjs); the table says so, with the counts of what was
// left out, so that the server can tell an operator who asks for more (--ai-restricted serve, --part-time-only show) that the file has nothing more, and can report the true number of
// part-time-only postings instead of the zero it sees in the file. A main file has no such table.
//   serving_meta  key/value: format, kept ('default' | 'restricted' | 'all'), jobs (in this file), source (the name of the main file, not its path), source_jobs, built_at, and
//                 left_out_restricted, left_out_part_time_only, left_out_both, left_out_excluded, left_out_total; company_aliases (how many rows build-serving.mjs wrote to the table of
//                 that name, the other names of the companies, company-names.mjs: verifyServing holds the table to it, and a file made before the table has neither); company_facts (how many rows of the
//                 table of that name, what the data says of every company, company-facts.mjs), company_leaders ('kept' | 'dropped' with --drop-leaders | 'absent' when the main file has no representatives:
//                 a file that says dropped or absent holds no representative, and when dropped no business summary that names a person, and verifyServing holds it to that), job_removals (how many rows of the list
//                 of the postings taken out of service: id, reason and day, removals.mjs) and job_valid_through (how many days of the pages, valid-through.mjs) and job_closed_text (how many postings print a notice in their text that applications are closed, valid-through.mjs); a file made before them has none of these keys.
//   kept          default: what the server serves by default (--keep-* not given); restricted: the postings of sites that bar AI crawlers (ai_restricted) are kept too, those that offer
//                 nothing but part-time work are not (--keep-restricted: the file for a server started with --ai-restricted serve, JC_MCP_AI_RESTRICTED=serve on Cloud Run); all: every
//                 posting is kept (--keep-hidden). The postings of job_exclusions are in none of them.
//   left_out_*    the postings that the main file has and this file does not, by what they are: restricted, part_time_only and both are those that the rule of kept leaves out (in a
//                 restricted file the restricted postings that are also part-time only, in a file that keeps everything none); excluded is every posting of job_exclusions, whatever else
//                 it is; not_a_posting is every page that the loader's quality gate drops (a list or search page, a blank page, a template nobody filled in, a broken capture: not-a-posting.mjs asks the
//                 gate for every row of the main file) that job_exclusions does not list, so that a main file that was screened (exclude-jobs.mjs --screen: the pages are in job_exclusions) and one that was
//                 not give the same total; total counts the postings left out, each once. A file made before job_exclusions has no left_out_excluded, and one made before the screen no left_out_not_a_posting.
export const SERVING_TABLE = 'serving_meta';
export const SERVING_FORMAT = '1';

// -> {key: value} (all values are text), or null when the file is not a serving file
export function readServingMeta(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(SERVING_TABLE)) return null;
  const meta = {};
  for (const { key, value } of db.prepare(`SELECT key, value FROM ${SERVING_TABLE}`).all()) meta[key] = value;
  return Object.keys(meta).length ? meta : null;
}

export function writeServingMeta(db, meta) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${SERVING_TABLE} (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID`);
  db.exec(`DELETE FROM ${SERVING_TABLE}`);
  const put = db.prepare(`INSERT INTO ${SERVING_TABLE} (key, value) VALUES (?, ?)`);
  for (const [key, value] of Object.entries(meta)) put.run(key, String(value));
}
