// The postings that were taken out of service, and what a client that asks for one is told (since 2026-10-16). Before this, a client that asked for a posting that the operator had taken out
// of service got no_posting, and one that asked for a company whose postings were all out got no results, and a model may then tell the user "this company is not hiring". Now it learns what was
// removed, why and when, and where the official site is, and EVERY notice says that the posting was removed from jobContext only: it does not mean that the company closed the job or stopped hiring,
// and a model is not to tell the user that it did. No content is kept for the purpose: the list holds the id of a posting, the reason and the day, and nothing of the posting.
//   job_removals   id (the id that get_job takes), hojin_bango, reason (a key of EXCLUSION_REASONS), removed_at (YYYY-MM-DD): a row for each posting of the main file's job_exclusions that jobs has.
//                  Made by build-serving.mjs for a serving file, which has none of those postings. A main file has no such table: the server reads its job_exclusions, which says the same.
// readRemovalList gives the rows from whichever the file has; the notices are the two shapes a tool answers with (a posting that was asked for by id; a list that named a company).
// The server imports this file, so it imports nothing from outside the server's folder (what goes to a server is the import closure of server.mjs).
import { EXCLUSION_REASONS, EXCLUSION_TABLE } from './exclusions.mjs';
import { jobId } from './ids.mjs';
import { jstDay } from './valid-through.mjs';

export const REMOVAL_TABLE = 'job_removals';
const COLUMNS = ['id', 'hojin_bango', 'reason', 'removed_at'];

// what every notice says, first of all: the posting is gone from here, and nothing is known of whether it is gone from the company
export const ONLY_HERE = 'Removed from jobContext only: that does not mean the company closed the job or stopped hiring. Check the official site before telling the user anything about it.';

// what a client is told for each reason (a key of EXCLUSION_REASONS; a test holds the two lists together). The words of gone_from_source say on which day
// the official site was last checked and the posting was not found there: `why` puts the day in; the other reasons say it in removed_at only.
export const REASON_TEXT = Object.freeze({
  robots_opt_out: 'this service does not collect from the site that serves it, because the site does not allow it; the company may well be hiring',
  company_request: "not shown in this service at the company's request; the job may still be open (see the official site)",
  gone_from_source: 'not found on the official site at our last check; it may have closed (confirm there)',
  bot_blocked: "this service can no longer read the company's careers system; see the official site",
  deadline_passed: "the page's own deadline passed (per the page); it may be closed (confirm on the official site)",
  // the page is no posting. It lists several openings (a list or a search page of a recruiting site), or holds none; the company's openings are on its official site, which is not a closure of anything.
  not_a_posting: "this page lists several openings (or holds no posting) instead of being one posting, so jobContext does not serve it as a posting; the company's openings are on its official site",
  // the register has closed the legal entity (merged into another company, or dissolved); the business may go on under another company, and the official site says where
  company_closed: "the company this posting was collected for no longer exists as a legal entity (it was merged into another company or dissolved), so jobContext does not show its postings under that name; its business may go on under another company (see the official site)",
  // the fixups of 1029: another company's posting, collected under this company through a link to that company's careers tenant or site. It MAY be listed under its own company (the review: some are stored
  // under no company, some are out of service under it), and the words read for one posting and for a list of them, as the others do
  wrong_company: "listed under this company by mistake: it is another company's, reached through a link to that company's careers site, so jobContext does not show it here; it may be listed under the company it belongs to, and this company's own openings are on its official site",
});
const UNKNOWN_REASON = 'taken out of service for a reason this server has no words for; it may well still be open (see the official site)';
const CHECKED = 'at our last check'; // the place in the words of gone_from_source where the day of the check goes
// the words for a reason; `days` is the day (or "first to last") that the removals under it are dated, when the file knows it
const why = (reason, days) => {
  if (!Object.hasOwn(REASON_TEXT, reason)) return UNKNOWN_REASON;
  return reason === 'gone_from_source' && days ? REASON_TEXT[reason].replace(CHECKED, `${CHECKED} (${days})`) : REASON_TEXT[reason];
};
const day = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
// The day of a removal that a person reads is the day in Japan (Asia/Tokyo), like the day of a deadline (valid-through.mjs jstDay): the screen of 07:05 on the 17th was dated the 16th when the day was cut from
// the UTC text of added_at (2026-10-16T22:05:11.000Z; found in a review). It is worked out from the moment: a time with an offset is the moment it says, a time with none (the form of SQLite's
// datetime()) is UTC, and a day with no time of day is the day it is. null for what is no date.
export function japanDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const text = value.trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const at = Date.parse(/(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(text) ? text : `${text}Z`);
  return Number.isFinite(at) ? jstDay(at) : day(value);
}
// the day the rows are dated, as one text: the day when they share it, "first to last" when they do not, null when none of them has one
function daysOf(rows) {
  const days = [...new Set(rows.map((row) => day(row.removed_at)).filter(Boolean))].sort();
  return days.length === 0 ? null : days.length === 1 ? days[0] : `${days[0]} to ${days.at(-1)}`;
}
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function createRemovalTable(db) {
  db.exec(`CREATE TABLE ${REMOVAL_TABLE} (id TEXT PRIMARY KEY, hojin_bango TEXT NOT NULL, reason TEXT NOT NULL, removed_at TEXT NOT NULL) WITHOUT ROWID; CREATE INDEX ${REMOVAL_TABLE}_company ON ${REMOVAL_TABLE} (hojin_bango)`);
}
// rows: [{id, hojin_bango, reason, removed_at}]
export function insertRemovals(db, rows) {
  const put = db.prepare(`INSERT INTO ${REMOVAL_TABLE} (id, hojin_bango, reason, removed_at) VALUES (?, ?, ?, ?)`);
  for (const row of rows) put.run(row.id, row.hojin_bango, row.reason, row.removed_at);
}

// -> {present, source, rows, reason?}: the postings taken out of service, [{id, hojin_bango, reason, removed_at}] in the order of the ids. From the table job_removals when the file has it (a serving
// file), else from job_exclusions joined to the postings it names (a main file); a file with neither has none, and one whose table cannot be read says why instead of giving notices made of nothing.
// `schema` is main, or src when the file is attached to another (build-serving.mjs).
export function readRemovalList(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const columnsOf = (table) => db.prepare('SELECT name FROM pragma_table_info(?, ?)').all(table, schema).map((c) => c.name);
  const own = columnsOf(REMOVAL_TABLE);
  if (own.length) {
    const lacking = COLUMNS.filter((column) => !own.includes(column));
    if (lacking.length) return { present: false, source: null, rows: [], reason: `table ${REMOVAL_TABLE} has no column ${lacking.join(', ')}` };
    return { present: true, source: REMOVAL_TABLE, rows: db.prepare(`SELECT id, hojin_bango, reason, removed_at FROM ${schema}.${REMOVAL_TABLE} ORDER BY id`).all().map((row) => ({ ...row })) };
  }
  const excluded = columnsOf(EXCLUSION_TABLE);
  if (excluded.length && ['hojin_bango', 'final_url', 'reason'].every((column) => excluded.includes(column))) {
    const rows = db.prepare(`SELECT x.hojin_bango AS hojin_bango, x.final_url AS final_url, x.reason AS reason, ${excluded.includes('added_at') ? 'x.added_at' : 'NULL'} AS added_at
      FROM ${schema}.${EXCLUSION_TABLE} x JOIN ${schema}.jobs j ON j.hojin_bango = x.hojin_bango AND j.final_url = x.final_url`).all()
      .map((row) => ({ id: jobId(row.hojin_bango, row.final_url), hojin_bango: row.hojin_bango, reason: row.reason, removed_at: japanDay(row.added_at) }));
    return { present: true, source: EXCLUSION_TABLE, rows: rows.sort(byId) };
  }
  return { present: false, source: null, rows: [] };
}

// The answer of get_job for an id that was taken out of service: what it was, why, when, whose, and where to look. company: {name, hojin_bango, site_url} (what the store knows of it, or null).
export function postingNotice(removal, company) {
  return {
    id: removal.id,
    removed_from_jobcontext: true,
    reason: removal.reason,
    why: why(removal.reason, day(removal.removed_at)),
    ...(removal.removed_at ? { removed_at: removal.removed_at } : {}),
    company: { ...(company?.name ? { name: company.name } : {}), hojin_bango: company?.hojin_bango ?? removal.hojin_bango },
    ...(company?.site_url ? { official_link: company.site_url } : {}),
    note: ONLY_HERE,
  };
}

// The line a list adds when the call named a company and some of its postings were taken out of service: how many, by why and on which day, the official link when one company was named, and the
// same caution. rows: the removals of the companies named. -> undefined when there are none.
// These are the company's removed postings and not more matches: they are not in the results above, and nothing here says whether they would have matched the search (the first wording,
// "N more postings ... were removed", read like N more matches; found in a review).
export function listNotice(rows, officialLink) {
  if (!rows.length) return undefined;
  const groups = new Map();
  for (const row of rows) groups.set(row.reason, [...(groups.get(row.reason) ?? []), row]);
  const order = Object.keys(EXCLUSION_REASONS);
  const rank = (reason) => (order.includes(reason) ? order.indexOf(reason) : order.length);
  const by_reason = Object.fromEntries([...groups].sort((a, b) => b[1].length - a[1].length || rank(a[0]) - rank(b[0])).map(([reason, group]) => {
    const days = daysOf(group);
    return [reason, { n: group.length, ...(days ? { removed_at: days } : {}), why: why(reason, days) }];
  }));
  const one = new Set(rows.map((row) => row.hojin_bango)).size === 1, single = rows.length === 1;
  return {
    n: rows.length,
    by_reason,
    ...(officialLink ? { official_link: officialLink } : {}),
    note: `${rows.length} ${single ? 'posting' : 'postings'} of the ${one ? 'company' : 'companies'} named ${single ? 'was' : 'were'} removed from jobContext and ${single ? 'is' : 'are'} not in the results; this server cannot tell whether ${single ? 'it' : 'they'} would have matched. ${ONLY_HERE}`,
  };
}
