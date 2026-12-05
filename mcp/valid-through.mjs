// The day a page says its posting is open until, for the flag valid_through_passed. Many pages carry a schema.org JobPosting in JSON-LD (jobs.json_ld of the main file), and a JobPosting has a
// validThrough. The owner's rule of 2026-10-17: such a date is not trusted yet. 1,414 postings of the data of that day carry a validThrough in the past, and nobody has checked those dates
// against the sites; HRMOS writes the day of the crawl plus five years, which is no date of the posting at all. So a posting whose date has passed is FLAGGED (the result says
// valid_through_passed: <the date>, and the tool tells the model "the page's own deadline has passed; it may be closed; confirm on the official site"), and it is not hidden. A source's expired
// postings are to be hidden only after about 30 of them have been checked on the sites and 95% or more were really closed (the removal list takes them then, with the reason deadline_passed).
//   job_valid_through   hojin_bango, final_url, valid_through (YYYY-MM-DD): a row for each posting of the serving file whose page gives a day. Made by build-serving.mjs (deriveValidThrough over the
//                       raw JSON-LD of the main file, which the server never reads: it is large). A file without the table is served all the same, with no flag, as a file without the flags is.
// The date has passed when it is before today in Japan: the pages write the days of Japan, and a posting that ends on the 31st is open through the 31st. The clock is the server's (service.mjs
// takes it as a dependency, so that the tests set it).
// The text of the page is the second source of the same caution (retrieval pilot 2026-10-20: closed postings that no field flagged, which the clients had to read to drop): many closed pages have no
// validThrough, and nothing flags them, but their text says so, in the words of their template. closedNoticeOf reads those notices, job_closed_text holds them (one row for a posting whose text has one,
// made by build-serving.mjs with deriveClosedText), and the server labels the posting (closed_in_text) and ranks it after the others in the ranked lists, never hides it. It is a caution like the one
// above: the page says so, the official site decides.
// The server imports this file, so it imports nothing from outside its own folder but fields/page-kind.mjs, which the server imports already (the deploy copies a fixed list of files to a server,
// and that list is held to the imports).
import { pageKind } from '../fields/page-kind.mjs';
import { LIST_PAGE } from './posting-rules.mjs';

export const VALID_THROUGH_TABLE = 'job_valid_through';
const COLUMNS = ['hojin_bango', 'final_url', 'valid_through'];
const HOUR = 3_600_000;

// a date as YYYY-MM-DD, or null: ISO 8601, with or without a time and an offset (the day as the page writes it, not shifted by an offset), and a day that exists
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/s;
function realDay(value) {
  const m = typeof value === 'string' ? DAY.exec(value.trim()) : null;
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// the JobPostings in a parsed JSON-LD: the object itself, the members of a list, and the members of a @graph (one level each, any depth of those)
const isJobPosting = (node) => node !== null && typeof node === 'object' && !Array.isArray(node) && [].concat(node['@type'] ?? []).some((type) => String(type).toLowerCase() === 'jobposting');
function jobPostings(node, found = []) {
  if (Array.isArray(node)) { for (const member of node) jobPostings(member, found); return found; }
  if (node === null || typeof node !== 'object') return found;
  if (isJobPosting(node)) found.push(node);
  if ('@graph' in node) jobPostings(node['@graph'], found);
  return found;
}

// -> the day (YYYY-MM-DD) that the raw JSON-LD of a page gives as validThrough of its posting, or null: no JSON, no JobPosting, more than one (a page that lists several says nothing of one of
// them), no date or no real day, or the source is HRMOS (its value is the day of the crawl plus five years)
export function validThroughOf(jsonLd, source) {
  if (typeof jsonLd !== 'string' || jsonLd === '' || String(source ?? '').toLowerCase() === 'hrmos') return null;
  let parsed;
  try { parsed = JSON.parse(jsonLd); } catch { return null; }
  const postings = jobPostings(parsed);
  return postings.length === 1 ? realDay(postings[0].validThrough) : null;
}

// -> [{hojin_bango, final_url, valid_through}] for the postings of `schema` (main, or src when the file is attached to another) whose page gives a day, in the order of the key. A page that lists
// several openings (jd_list) is no posting, unless its address or title says it is one (fields/page-kind.mjs, kind single: the server serves those as postings); a file with no json_ld column gives
// none. `db` is read only here.
export function deriveValidThrough(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?, ?)').all('jobs', schema).map((column) => column.name));
  if (!columns.has('json_ld')) return [];
  const rows = [];
  // the text is read only for a page typed jd_list (pageKind reads the first lines of it)
  const select = `hojin_bango, final_url, source, json_ld, ${columns.has('page_type') ? 'page_type' : 'NULL AS page_type'}, ${columns.has('title') ? 'title' : 'NULL AS title'}, ${columns.has('text') && columns.has('page_type') ? `CASE WHEN page_type = '${LIST_PAGE}' THEN text END` : 'NULL'} AS text`;
  for (const row of db.prepare(`SELECT ${select} FROM ${schema}.jobs WHERE json_ld IS NOT NULL AND json_ld <> '' ORDER BY hojin_bango, final_url`).iterate()) {
    if (row.page_type === LIST_PAGE && pageKind(row).kind !== 'single') continue; // a list, a search or a careers page: no posting
    const day = validThroughOf(row.json_ld, row.source);
    if (day !== null) rows.push({ hojin_bango: row.hojin_bango, final_url: row.final_url, valid_through: day });
  }
  return rows;
}

export function createValidThroughTable(db) {
  db.exec(`CREATE TABLE ${VALID_THROUGH_TABLE} (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, valid_through TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
}

// -> {available, reason}: does the file have the table, with the columns the server reads?
export function validThroughInfo(db) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(VALID_THROUGH_TABLE).map((c) => c.name);
  if (!columns.length) return { available: false, reason: `the file has no table ${VALID_THROUGH_TABLE}` };
  const lacking = COLUMNS.filter((column) => !columns.includes(column));
  return lacking.length ? { available: false, reason: `table ${VALID_THROUGH_TABLE} has no column ${lacking.join(', ')}` } : { available: true, reason: null };
}

// today in Japan, YYYY-MM-DD, from a Date or a time in milliseconds
export const jstDay = (now) => new Date((now instanceof Date ? now.getTime() : Number(now)) + 9 * HOUR).toISOString().slice(0, 10);

// has the day passed? A posting is open through its day. With no day, or no clock, nothing has passed.
export const passed = (day, today) => typeof day === 'string' && typeof today === 'string' && day < today;

// ---- the text of the page: a notice that applications are closed ---------------------------------------------------------------------------------------------------------------------------
//   job_closed_text   hojin_bango, final_url, notice: a row for each posting of the serving file whose text has a notice (the line, without its bullets and its full stop). Made by build-serving.mjs
//                     (deriveClosedText over the texts of the file). A file without the table is served all the same, with no label.
// Which phrases, and why only these. The serving file 2026-10-19a (130,025 rows) was scanned for 80 phrases of the kind and the contexts of about 300 matches were read. A sentence is no notice:
// sentences such as 2027年卒 (…募集は終了しました), エントリー受付は終了… and "現在募集しておりません" are said of a class of graduates, an internship, one department, a date of a seminar or one job of a
// page of many.
// In the contexts read a sentence was about the page as a whole 91% of the time (募集は終了しました with words around it, in the first 200 characters), 83% (応募受付 or エントリー受付 ended), 79% (現在募集して
// いません, 募集は行っておりません) and 74% (the bare 募集を終了しました): under the 95% that a label needs. And "定員に達し次第" (299 rows) and "採用予定数に達し次第" say what will happen when the places are filled.
// So no sentence is read. A NOTICE is a line that a template prints for the page as a whole and that has nothing else on it; those lines were right in every one of the 180 contexts read, and this is
// the whole list, with the rows of the file:
//   ただいま応募を受け付けておりません   JobCan, in place of the button of the page (207 postings)
//   ・募集終了                          HRMOS, the button, the last line of the page (660 and the 38 below)
//   EXPIRED_PAGE, starting a line       a site of local jobs, and its label 募集期間終了 (EXPIRED_LABEL) with the day of the update under it (210)
//   the line of a feed, in NOTICES      a feed of pages in JSON-LD, in three spellings (43)
//   募集は終了しました                   the banner above the title, in the first 200 characters (103); further down it was a date of a seminar or a part of a page
//   ※充足のため募集終了※                a hospital group on HRMOS (38); the line of a feed of shops, in NOTICES (15); 募集停止中, a line of its own (28)
// A page that lists several openings (jd_list) is no posting and is not read.
export const CLOSED_TEXT_TABLE = 'job_closed_text';
const CLOSED_COLUMNS = ['hojin_bango', 'final_url', 'notice'];

// A line as a template prints it, without what a page puts around a notice: bullets and marks in front, brackets, a full stop behind.
const FRONT = /^[\s・･※★■□◆◇●○▼▽◎＊*＜<（(【[「『]+/u;
const BACK = /[\s。．.!！＞>）)】\]」』※★]+$/u;
const plain = (line) => line.replace(FRONT, '').replace(BACK, '');

const NOTICES = new Set([
  'ただいま応募を受け付けておりません', 'この求人の募集は終了しました', 'この求人の募集は終了いたしました', 'この求人の募集は終了致しました', '充足のため募集終了',
  'このお店は求人募集を終了しました', '募集停止中', '現在募集停止中',
]);
const BANNERS = new Set(['募集は終了しました', '募集は終了いたしました', '募集は終了致しました']); // above the title: the first lines of the page
const BANNER_CHARS = 200;
const EXPIRED_PAGE = '募集期間が終了した求人ページです'; // the sentence of the site of local jobs starts its line
const EXPIRED_LABEL = '募集期間終了'; // ... or its label, with the day of the update on the line under it
const UPDATED = /^\d{4}年\d{1,2}月\d{1,2}日更新$/;
const BUTTON = /^[・･]募集終了$/; // HRMOS: the button of a posting that is closed, the last line of its page
const MAYBE = /終了|停止|受け付けて/; // every notice has one of these: a page that has none is not looked at line by line

// -> the notice that the text of a page prints to say that applications are closed (the line, as the page prints it, without its bullets and its full stop), or null: no text, no notice, or only
// a phrase that is said of a part of the page or on a condition
export function closedNoticeOf(text) {
  if (typeof text !== 'string' || !MAYBE.test(text)) return null;
  const lines = text.split('\n');
  let offset = 0, last = '';
  for (let i = 0; i < lines.length; i++) {
    const line = plain(lines[i]);
    if (line !== '') {
      last = lines[i].trim();
      if (NOTICES.has(line)) return line;
      if (BANNERS.has(line) && offset < BANNER_CHARS) return line;
      if (line.startsWith(EXPIRED_PAGE)) return line;
      if (line === EXPIRED_LABEL && UPDATED.test(plain(lines.slice(i + 1).find((next) => plain(next) !== '') ?? ''))) return line;
    }
    offset += lines[i].length + 1;
  }
  return BUTTON.test(last) ? plain(last) : null;
}

// -> [{hojin_bango, final_url, notice}] for the postings of `schema` (main, or src when the file is attached to another) whose text has a notice, in the order of the key. A page that lists several
// openings (jd_list) is no posting, unless its address or title says it is one (fields/page-kind.mjs, kind single: the server serves those as postings); a file with no text column gives none.
// `db` is read only here.
export function deriveClosedText(db, { schema = 'main' } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?, ?)').all('jobs', schema).map((column) => column.name));
  if (!columns.has('text')) return [];
  const rows = [];
  const select = `hojin_bango, final_url, ${columns.has('title') ? 'title' : 'NULL AS title'}, ${columns.has('page_type') ? 'page_type' : 'NULL AS page_type'}, text`;
  for (const row of db.prepare(`SELECT ${select} FROM ${schema}.jobs WHERE text IS NOT NULL ORDER BY hojin_bango, final_url`).iterate()) {
    if (row.page_type === LIST_PAGE && pageKind(row).kind !== 'single') continue; // a list, a search or a careers page: no posting
    const notice = closedNoticeOf(row.text);
    if (notice !== null) rows.push({ hojin_bango: row.hojin_bango, final_url: row.final_url, notice });
  }
  return rows;
}

export function createClosedTextTable(db) {
  db.exec(`CREATE TABLE ${CLOSED_TEXT_TABLE} (hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, notice TEXT NOT NULL, PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
}

// -> {available, reason}: does the file have the table, with the columns the server reads?
export function closedTextInfo(db) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(CLOSED_TEXT_TABLE).map((c) => c.name);
  if (!columns.length) return { available: false, reason: `the file has no table ${CLOSED_TEXT_TABLE}` };
  const lacking = CLOSED_COLUMNS.filter((column) => !columns.includes(column));
  return lacking.length ? { available: false, reason: `table ${CLOSED_TEXT_TABLE} has no column ${lacking.join(', ')}` } : { available: true, reason: null };
}
