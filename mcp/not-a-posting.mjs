// Which rows of jobs are no postings: the list and search pages of recruiting sites (and, as the loader's gate has it, blank pages, templates nobody filled in and captures made before the page's script
// had run). The loader's quality gate (jobs/quality.mjs, screenRow) has kept such pages out of the database since 26fac11, and decides it with rules that grow as platforms are added (its table of
// list addresses, its prompts of a template); the main file held 2,399 of them from before (1.3% of its rows, all of the rule search_page; 47 companies had nothing else), and this asks the gate about
// every row of a file that already has them. Nothing of the gate's rules is written here: whatever screenRow says of a row is what this says, so that a rule added there is a rule here at once.
//
//   screenJobs(db, {schema}) -> {scanned, dropped: [{hojin_bango, final_url, rules}], vouched: [{hojin_bango, final_url}], byRule: {rule: rows}}
//     dropped   the rows the gate would not have loaded, in the order of their rowids, with the ids of the rules that dropped them (a row that fails two rules has both)
//     vouched   the rows that the gate KEPT only because of their JSON-LD: a page at a list address whose JSON-LD is a JobPosting is the site's own statement that it is one posting, and the gate believes
//               it over the address. A serving file has no JSON-LD (the columns the server never reads are left out), so a check of the serving file's rows cannot see it and has to be told (verifyServing)
//
// It is an operator's tool and the server never imports it: it needs the gate, which is in the folder of the jobs, and the server imports nothing outside its own folder and those of the vectors and the fields
// (what goes to a server is the import closure of server.mjs). So the answer is carried to the server by the tables it reads: exclude-jobs.mjs --screen writes it into job_exclusions of the main
// file (reason not_a_posting, exclusions.mjs), and build-serving.mjs asks the gate again for the file it makes and writes job_removals. A file with fewer columns than the main file (the jobs of a serving file
// have no url and no json_ld) is screened on the columns it has.
import { screenRow } from '../jobs/quality.mjs';

// the columns the gate reads (jobs/quality.mjs: the address of the page, whether it carries JSON-LD, its page type, its title and its text); the key is the first two
const READ = ['hojin_bango', 'final_url', 'url', 'page_type', 'title', 'text', 'json_ld'];

export function screenJobs(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const have = new Set(db.prepare('SELECT name FROM pragma_table_info(?, ?)').all('jobs', schema).map((column) => column.name));
  if (have.size === 0) throw new Error(`there is no table jobs in ${schema}: nothing to screen`);
  const lacking = READ.slice(0, 2).filter((column) => !have.has(column));
  if (lacking.length) throw new Error(`table jobs has no column ${lacking.join(', ')}: a page cannot be named without its company and its address`);
  const select = READ.map((column) => (have.has(column) ? `j.${column}` : `NULL AS ${column}`)).join(', ');
  const result = { scanned: 0, dropped: [], vouched: [], byRule: {} };
  for (const row of db.prepare(`SELECT ${select} FROM ${schema}.jobs j ORDER BY j.rowid`).iterate()) {
    result.scanned++;
    const verdict = screenRow(row);
    if (!verdict.keep) {
      const rules = verdict.drop.map((drop) => drop.rule);
      result.dropped.push({ hojin_bango: row.hojin_bango, final_url: row.final_url, rules });
      for (const rule of rules) result.byRule[rule] = (result.byRule[rule] ?? 0) + 1;
    } else if (row.json_ld && !screenRow({ ...row, json_ld: null }).keep) {
      result.vouched.push({ hojin_bango: row.hojin_bango, final_url: row.final_url });
    }
  }
  return result;
}
