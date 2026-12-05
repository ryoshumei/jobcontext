#!/usr/bin/env node
// Takes postings out of service without deleting them: the operator's table job_exclusions (exclusions.mjs says what it is and who reads it).
//
//   node mcp/exclude-jobs.mjs --db <file> --reason robots_opt_out --host tenant-a.recruit.example --host tenant-b.recruit.example  exclude every posting served from these hosts
//   node mcp/exclude-jobs.mjs --db <file> --reason robots_opt_out --url https://www.company.example/recruit/1/                ... or the postings with exactly this URL (jobs.final_url)
//   node mcp/exclude-jobs.mjs --db <file> --reason gone_from_source --urls-file <file>                                     ... or every posting whose URL is a line of the file (one address a line; empty lines and # lines are left out)
//   node mcp/exclude-jobs.mjs --db <file> --remove --reason robots_opt_out --host tenant-a.recruit.example                  take back the rows of that host that have THAT reason (never another one)
//   node mcp/exclude-jobs.mjs --db <file> --reason wrong_company --company 0999000006001 --urls-file <file>               add --company to any of these three: the rows of that company only (another company's row of the same address stays)
//   node mcp/exclude-jobs.mjs --db <file> --list                                                                            what is excluded, by reason and host
//   node mcp/exclude-jobs.mjs --db <file> --screen                                                                          exclude every list or search page the loader's quality gate would not have loaded (not_a_posting)
//   node mcp/exclude-jobs.mjs --db <file> --closed-companies                                                                exclude every posting of a company that no longer exists (company_closed)
//   add --dry-run to the first two, to --screen and to --closed-companies: what would be excluded, and nothing written
//
// --screen asks the gate of the loader (jobs/quality.mjs, through not-a-posting.mjs) about every row of jobs and excludes the ones it drops, with the reason not_a_posting: the main
// file held 2,399 list and search pages from before the gate was added, and this is how they leave the answers of the server, of the paid steps and of build-serving.mjs by the one door that every other
// exclusion uses. It takes no host, URL or reason of its own; a page that is excluded already keeps its reason and its time; it can be run again after every load. There is no way back from the command:
// --remove refuses the reason not_a_posting, because --screen and build-serving.mjs exclude those pages again; they come back only by taking the screen back out of the code, or, for a page that is a posting after all,
// by changing the URL patterns of the gate (jobs/quality.mjs) so that it no longer drops it.
//
// --closed-companies (one of the last fixes after the data audit of 2026-10-23) takes out of service every posting of a company whose name ends in （閉鎖）: gBizINFO marks a corporation that
// the register has closed (merged into another company, or dissolved) so. 11 such companies still had 672 postings on the file of 2026-10-23, 399 of them served, and "never show a live posting under a company that no longer exists" is the
// owner's rule. It goes alone (with --dry-run) as --screen does, adds rows only (a posting that is out already keeps its reason and its time), and can be run after every load. A closed company whose
// postings belong to a successor that is in the list is not left to it: a step of the operator's pipeline (not in this repository) gives them to the successor first, and what is left is excluded
// here with the reason company_closed, which the notice of a removal says in words (removals.mjs).
//
// --remove takes back the rows of ONE reason (review of 2026-10-17: it used to delete every row of a host, whatever the reason, which served again a posting that the company had asked to be taken out
// of service and would have undone an opt-out of a site, which is a hard line). A host can hold rows of several reasons; --reason is required, and the rows of the host (or of the URL) that have another
// reason stay, as they were, with their time. A host or a URL that has no row of the reason is an error that says which reasons it does have, and nothing is removed.
//
// --company <法人番号> (the fixes of 2026-10-29) limits --host, --url and --urls-file to the rows of that one company, to exclude and to --remove alike: the same address can be a row of two companies (one
// company held the jobcan tenant of another, a third the hrmos tenant of a fourth), and the row of the company it is not is taken out (wrong_company) while the row of the company it belongs to stays.
// A selector that names no row of that company is an error, as one that names no row at all is; the lines say the company and its hosts. Without it, every company's rows of the address, as before.
//
// --db has no default, so that the production file is never written by accident. A host is the host of final_url as it is, exactly (tenant-a.recruit.example is not recruit.example, and not the
// company's own site, www.company-a.example): the opt-out of a recruiting service is per tenant, and so is this. A host or a URL that no posting has, and (with --remove) one that has no row of the
// reason given, is an error and nothing is written. The rows are added once (a posting already excluded keeps its first time) and the postings stay in jobs: the server leaves them out of its answers after a
// restart, and build-serving.mjs leaves them out of the serving file it makes, with --keep-hidden and --keep-restricted too. The command writes the table and nothing else, it does not make
// a file that is not there, and it will not write into a serving file (the postings that are excluded are not in one). --list and --dry-run open the file read-only.
//
// Exit code: 0 done, 2 usage or error.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { COMPANY_CLOSED, EXCLUSION_REASONS, EXCLUSION_TABLE, NOT_A_POSTING, isClosedName } from './exclusions.mjs';
import { refuseNode } from './node-version.mjs';
import { screenJobs } from './not-a-posting.mjs';
import { SERVING_TABLE } from './serving.mjs';

const REASONS = Object.keys(EXCLUSION_REASONS);
const REMOVABLE = REASONS.filter((reason) => reason !== NOT_A_POSTING); // the reasons that --remove takes back: not the pages that the gate drops
export const USAGE = `usage: node mcp/exclude-jobs.mjs --db <file> --reason ${REASONS.join('|')} (--host <host> | --url <final_url>)... [--company <法人番号>] [--dry-run]
       node mcp/exclude-jobs.mjs --db <file> --reason ${REASONS.join('|')} --urls-file <file> [--company <法人番号>] [--dry-run]
       node mcp/exclude-jobs.mjs --db <file> --remove --reason ${REMOVABLE.join('|')} (--host <host> | --url <final_url> | --urls-file <file>)... [--company <法人番号>]
       node mcp/exclude-jobs.mjs --db <file> --list
       node mcp/exclude-jobs.mjs --db <file> --screen [--dry-run]
       node mcp/exclude-jobs.mjs --db <file> --closed-companies [--dry-run]
  --db <file>        the main database; required, there is no default, so that the production file is never written by accident
  --reason R         why (${REASONS.join(', ')}); required to exclude, and to --remove (the rows of that reason only)
  --host H           every posting whose final_url is served from exactly this host (tenant-a.recruit.example); may be repeated
  --url U            the postings whose final_url is exactly U; may be repeated
  --urls-file F      the same for a list: one address a line (empty lines and lines that begin with # are left out); for the thousands of postings that a weekly refresh finds gone. It joins --url and --host
  --company N        only the rows of the company with this 法人番号 (13 digits), to exclude and to --remove: another company's row of the same address stays as it is (wrong_company: the posting is that company's)
  --remove           take the postings of --host and --url back into service, but only the rows that have the --reason given: the rows of another reason stay. Not ${NOT_A_POSTING}: --screen and build-serving.mjs exclude those pages again
  --list             what is excluded, by reason and host; reads only
  --screen           exclude every list or search page that the loader's quality gate (jobs/quality.mjs) would not have loaded, as ${NOT_A_POSTING}; alone, with --dry-run only
  --closed-companies exclude every posting of a company whose name ends in （閉鎖） (the register has closed it: merged or dissolved), as ${COMPANY_CLOSED}; alone, with --dry-run only
  --dry-run          say what would be excluded and write nothing
  --help
The postings stay in the table jobs; the server leaves them out after a restart, and build-serving.mjs leaves them out of the serving file. Exit code: 0 done, 2 usage or error.`;

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return null; } };
const countBy = (list, key) => { const counts = new Map(); for (const item of list) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1); return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)); };
const breakdown = (rows) => countBy(rows, (row) => hostOf(row.final_url) ?? row.final_url).map(([host, n]) => `${host} ${n}`).join(', ');
// the same for a screen, which finds hundreds of hosts (the main file of 2026-10-16 had 502 companies with a list page): the biggest few and how many are left
const SHOWN_HOSTS = 10;
function topHosts(rows) {
  const counts = countBy(rows, (row) => hostOf(row.final_url) ?? row.final_url);
  const shown = counts.slice(0, SHOWN_HOSTS).map(([host, n]) => `${host} ${n}`).join(', ');
  const rest = counts.slice(SHOWN_HOSTS);
  return rest.length ? `${shown}, and ${rest.length} more ${rest.length === 1 ? 'host' : 'hosts'} (${rest.reduce((sum, [, n]) => sum + n, 0)} postings)` : shown;
}

const SCAN_FROM = 50; // more addresses than this are looked up in one scan of jobs
// the first few of a long list of things that were not found, and how many more
const several = (list, shown = 10, joiner = '') => `${list.slice(0, shown).join(', ')}${list.length > shown ? `, and ${list.length - shown} more` : ''}${joiner}`;

// --urls-file F -> the addresses: one a line, empty lines and lines that begin with # left out, blanks and a CR around an address taken away. A file that is not there, one that holds a line that is no http(s) address
// (the lines are named) and one that holds no address at all are refused: a list of nothing excludes nothing, and that is a mistake to stop on.
function readUrlsFile(file) {
  if (file === undefined) return [];
  if (!file.trim()) throw new Error('--urls-file: names no file (an empty shell variable?): give the file of addresses, one a line');
  let text;
  try { text = readFileSync(resolve(file), 'utf8'); } catch { throw new Error(`--urls-file: cannot read ${file}`); }
  const found = [], bad = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) return;
    if (hostOf(line) === null || !/^https?:\/\//i.test(line)) bad.push(`line ${i + 1} is not the address of a posting (${JSON.stringify(line)})`); else found.push(line);
  });
  if (bad.length) throw new Error(`--urls-file ${file}: ${several(bad, 5)}`);
  if (!found.length) throw new Error(`--urls-file ${file}: lists no address (a list of nothing excludes nothing, and that is a mistake to stop on)`);
  return found;
}

export async function main(argv, { log = console.log, err = console.error, now = () => new Date().toISOString() } = {}) {
  let db = null;
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: {
      db: { type: 'string' }, reason: { type: 'string' }, host: { type: 'string', multiple: true }, url: { type: 'string', multiple: true },
      remove: { type: 'boolean' }, list: { type: 'boolean' }, 'urls-file': { type: 'string' }, screen: { type: 'boolean' }, 'closed-companies': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' },
      company: { type: 'string', multiple: true },
    } });
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required (there is no default)');
    if (values.list && values.remove) throw new Error('--list and --remove cannot be given together');
    const screening = Boolean(values.screen);
    if (screening && (values.list || values.remove || values.reason !== undefined || values.host?.length || values.url?.length || values['urls-file'] !== undefined || values.company)) throw new Error('--screen goes alone (with --dry-run): it takes no --reason, --host, --url, --urls-file, --company, --remove or --list');
    const closing = Boolean(values['closed-companies']);
    if (closing && (screening || values.list || values.remove || values.reason !== undefined || values.host?.length || values.url?.length || values['urls-file'] !== undefined || values.company)) throw new Error('--closed-companies goes alone (with --dry-run): it takes no --reason, --host, --url, --urls-file, --company, --remove, --list or --screen');
    if (values.list && values['urls-file'] !== undefined) throw new Error('--list goes alone: it takes no --urls-file');
    if (values.list && values.company) throw new Error('--list goes alone: it takes no --company');
    // the company whose rows the selectors are limited to (undefined: every company's, as before); one a command, so that a second --company is never read as the only one
    if (values.company && (values.company.length !== 1 || !/^\d{13}$/.test(values.company[0].trim()))) throw new Error(`--company is the 法人番号 of one company (13 digits), not ${values.company.map((id) => JSON.stringify(id)).join(' and ')}: run the command once for each company`);
    const company = values.company?.[0].trim();
    const inScope = (row) => company === undefined || row.hojin_bango === company;
    const adding = !values.list && !values.remove && !screening && !closing;
    if (values.remove) { // the rows of one reason: a host can hold rows of several, and the others stay
      if (values.reason === undefined) throw new Error(`--reason is required to take postings back into service (${REMOVABLE.join(', ')}): a host can hold rows of several reasons, and only the rows of the reason given are taken back`);
      if (values.reason === NOT_A_POSTING) throw new Error(`--remove cannot take back pages excluded as ${NOT_A_POSTING}: --screen and build-serving.mjs exclude them again, so they come back only by taking the screen back out of the code (or, for a page that is a posting after all, by changing the URL patterns of the gate in jobs/quality.mjs)`);
      if (!REASONS.includes(values.reason)) throw new Error(`--reason must be one of ${REASONS.join(', ')}, not ${JSON.stringify(values.reason)}`);
    }
    if (values['dry-run'] && !adding && !screening && !closing) throw new Error('--dry-run goes with excluding: --host or --url, without --remove and --list');
    const hosts = (values.host ?? []).map((host) => host.trim().toLowerCase()), flagUrls = (values.url ?? []).map((url) => url.trim());
    const fileUrls = readUrlsFile(values['urls-file']);
    const urls = [...new Set([...flagUrls, ...fileUrls])];
    for (const [given, host] of (values.host ?? []).map((given, i) => [given, hosts[i]])) {
      if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error(`--host is a host name such as tenant-a.recruit.example, not ${JSON.stringify(given)}`);
    }
    for (const url of flagUrls) if (hostOf(url) === null || !/^https?:\/\//i.test(url)) throw new Error(`--url is the address of a posting, as jobs.final_url has it, not ${JSON.stringify(url)}`);
    if (adding) {
      if (values.reason === undefined) throw new Error(`--reason is required to exclude (${REASONS.join(', ')})`);
      if (!REASONS.includes(values.reason)) throw new Error(`--reason must be one of ${REASONS.join(', ')}, not ${JSON.stringify(values.reason)}`);
    }
    if (!values.list && !screening && !closing && !hosts.length && !urls.length) throw new Error('give at least one --host or --url (or a list of them: --urls-file)');
    const path = resolve(values.db);
    if (!existsSync(path)) throw new Error(`cannot open ${path}: it does not exist (this step writes a table into a database that is there; the loader of the main database makes it)`);
    const { DatabaseSync } = await import('node:sqlite');
    const readOnly = Boolean(values.list || values['dry-run']);
    db = new DatabaseSync(path, { readOnly, timeout: 30_000 });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (tables.has(SERVING_TABLE)) throw new Error(`${path} is a serving file (it has ${SERVING_TABLE}): the postings that are excluded are left out of it when it is made, by mcp/build-serving.mjs. Give this command the main file`);
    const has = tables.has(EXCLUSION_TABLE);
    // the company of --company as the lines say it: its 法人番号 and, when the file knows it, its name
    const companyName = company !== undefined && tables.has('companies') ? db.prepare('SELECT name FROM companies WHERE hojin_bango = ?').get(company)?.name : undefined;
    const named = company === undefined ? '' : companyName ? `${company} ${companyName}` : company;

    if (values.list) {
      const rows = has ? db.prepare(`SELECT hojin_bango, final_url, reason FROM ${EXCLUSION_TABLE} ORDER BY reason, final_url`).all() : null;
      if (!rows) { log(`${EXCLUSION_TABLE}: no table, nothing is excluded`); return 0; }
      log(`${EXCLUSION_TABLE}: ${rows.length} rows`);
      for (const [reason, n] of countBy(rows, (row) => row.reason)) {
        log(`${reason}: ${n} ${reason === NOT_A_POSTING ? 'pages' : 'postings'}`); // a list page is no posting
        for (const [host, count] of countBy(rows.filter((row) => row.reason === reason), (row) => hostOf(row.final_url) ?? row.final_url)) log(`  ${host} ${count}`);
      }
      return 0;
    }

    if (values.remove) {
      if (!has) throw new Error(`the file has no table ${EXCLUSION_TABLE}: nothing is excluded, nothing to remove`);
      const reason = values.reason;
      const rows = db.prepare(`SELECT hojin_bango, final_url, reason FROM ${EXCLUSION_TABLE}`).all();
      const key = (row) => `${row.hojin_bango}\n${row.final_url}`;
      // Only the rows of the reason are taken back. The rows of the same host (or URL) that have another reason are looked at too: to say what stays, and to say, when the host has none of the reason,
      // which reasons it does have (a command for the wrong reason must not look like a command for a host that is not excluded).
      const byFinalUrl = new Map();
      for (const row of rows) byFinalUrl.set(row.final_url, [...(byFinalUrl.get(row.final_url) ?? []), row]);
      const forHost = (host) => rows.filter((row) => hostOf(row.final_url) === host && inScope(row)), forUrl = (url) => (byFinalUrl.get(url) ?? []).filter(inScope);
      const take = new Map(), stay = new Map(), unmatched = [];
      const reasonsOf = (found) => [...new Set(found.map((row) => row.reason))].sort();
      const select = (what, found) => {
        const mine = found.filter((row) => row.reason === reason), others = found.filter((row) => row.reason !== reason);
        for (const row of mine) take.set(key(row), row);
        for (const row of others) stay.set(key(row), row);
        if (mine.length) return;
        const other = reasonsOf(others);
        unmatched.push(other.length ? `${what} (it has ${found.length === 1 ? 'a row' : 'rows'} of ${other.join(' and ')}, which this does not touch)` : what);
      };
      for (const host of hosts) select(`the host ${host}`, forHost(host));
      for (const url of urls) select(`the URL ${url}`, forUrl(url));
      if (unmatched.length) throw new Error(`no row of ${EXCLUSION_TABLE}${company === undefined ? '' : ` of the company ${company}`} with the reason ${reason} is for ${several(unmatched)}; nothing was removed`);
      db.exec('BEGIN IMMEDIATE');
      try {
        const del = db.prepare(`DELETE FROM ${EXCLUSION_TABLE} WHERE hojin_bango = ? AND final_url = ? AND reason = ?`); // the reason is in the condition too: nothing else can go
        for (const row of take.values()) del.run(row.hojin_bango, row.final_url, reason);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      const kept = [...stay.values()].filter((row) => !take.has(key(row)));
      const keptBy = countBy(kept, (row) => row.reason).map(([other, n]) => `${other} ${n}`).join(', ');
      log(`removed ${take.size} rows (${reason}${company === undefined ? `: ${breakdown([...take.values()])})` : `) of ${named} (${breakdown([...take.values()])})`}${kept.length ? `; kept ${kept.length} rows of the same hosts or URLs for other reasons (${keptBy})` : ''}; ${EXCLUSION_TABLE} has ${rows.length - take.size} rows now`);
      return 0;
    }

    if (!tables.has('jobs')) throw new Error(`${path} has no table jobs (the loader of the main database makes it)`);

    if (screening) {
      // The gate decides, row by row (not-a-posting.mjs); a page that job_exclusions has already keeps its reason and its time, as it does for every other way of adding rows.
      const screened = screenJobs(db);
      const already = has ? new Set(db.prepare(`SELECT hojin_bango, final_url FROM ${EXCLUSION_TABLE}`).all().map((row) => `${row.hojin_bango}\n${row.final_url}`)) : new Set();
      const fresh = screened.dropped.filter((row) => !already.has(`${row.hojin_bango}\n${row.final_url}`));
      const rules = Object.entries(screened.byRule).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([rule, n]) => `${rule} ${n}`).join(', '); // the most first, ties by name
      const held = screened.dropped.length - fresh.length;
      if (!screened.dropped.length) { log(`screened ${screened.scanned} postings: none is a list or search page, nothing to exclude`); return 0; }
      const head = `screened ${screened.scanned} postings: ${screened.dropped.length} ${screened.dropped.length === 1 ? 'is no posting' : 'are no postings'} (${rules})`;
      if (values['dry-run']) {
        log(fresh.length
          ? `dry run: ${head}; would exclude ${fresh.length} (${NOT_A_POSTING}): ${topHosts(fresh)}; ${held} ${held === 1 ? 'is' : 'are'} excluded already; nothing was written`
          : `dry run: ${head}; nothing to exclude: ${held === 1 ? 'it is' : `all ${held} are`} excluded already; nothing was written`);
        return 0;
      }
      if (!fresh.length) {
        log(`${head}; nothing new to exclude: ${held === 1 ? 'it is' : `all ${held} are`} excluded already; ${EXCLUSION_TABLE} still has ${db.prepare(`SELECT count(*) AS n FROM ${EXCLUSION_TABLE}`).get().n} rows`);
        return 0;
      }
      db.exec('BEGIN IMMEDIATE');
      let total;
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS ${EXCLUSION_TABLE} (
          hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL,
          PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
        const put = db.prepare(`INSERT OR IGNORE INTO ${EXCLUSION_TABLE} (hojin_bango, final_url, reason, added_at) VALUES (?, ?, ?, ?)`);
        const at = now();
        for (const row of fresh) put.run(row.hojin_bango, row.final_url, NOT_A_POSTING, at);
        total = db.prepare(`SELECT count(*) AS n FROM ${EXCLUSION_TABLE}`).get().n;
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      log(`${head}; excluded ${fresh.length} (${NOT_A_POSTING}): ${topHosts(fresh)}; ${held} ${held === 1 ? 'was' : 'were'} excluded already; ${EXCLUSION_TABLE} has ${total} rows now`);
      return 0;
    }

    if (closing) {
      if (!tables.has('companies')) throw new Error(`${path} has no table companies (the loader of the main database makes it): there is no way to tell which company is closed`);
      const closedIds = db.prepare('SELECT hojin_bango, name FROM companies').all().filter((company) => isClosedName(company.name));
      const postings = db.prepare('SELECT hojin_bango, final_url FROM jobs WHERE hojin_bango = ? ORDER BY final_url');
      const all = closedIds.flatMap((company) => postings.all(company.hojin_bango).map((row) => ({ hojin_bango: row.hojin_bango, final_url: row.final_url, name: company.name })));
      const already = has ? new Set(db.prepare(`SELECT hojin_bango, final_url FROM ${EXCLUSION_TABLE}`).all().map((row) => `${row.hojin_bango}\n${row.final_url}`)) : new Set();
      const fresh = all.filter((row) => !already.has(`${row.hojin_bango}\n${row.final_url}`));
      const held = all.length - fresh.length;
      if (!all.length) { log('no closed company (閉鎖) has a posting: nothing to exclude'); return 0; }
      const ofCompanies = (list) => { const n = new Set(list.map((row) => row.hojin_bango)).size; return `${n} closed ${n === 1 ? 'company' : 'companies'}`; };
      const byCompany = (list) => countBy(list, (row) => row.name).map(([name, count]) => `${name} ${count}`).join(', ');
      const alreadyText = `${held} ${held === 1 ? 'is' : 'are'} excluded already`;
      if (values['dry-run']) {
        log(fresh.length
          ? `dry run: would exclude ${fresh.length} ${fresh.length === 1 ? 'posting' : 'postings'} of ${ofCompanies(fresh)} (${COMPANY_CLOSED}): ${byCompany(fresh)}; ${alreadyText}; nothing was written`
          : `dry run: nothing new to exclude: ${all.length === 1 ? 'the posting' : `all ${all.length} postings`} of the closed companies ${all.length === 1 ? 'is' : 'are'} excluded already; nothing was written`);
        return 0;
      }
      if (!fresh.length) {
        log(`nothing new to exclude: ${all.length === 1 ? 'the posting' : `all ${all.length} postings`} of the closed companies ${all.length === 1 ? 'is' : 'are'} excluded already; ${EXCLUSION_TABLE} still has ${has ? db.prepare(`SELECT count(*) AS n FROM ${EXCLUSION_TABLE}`).get().n : 0} rows`);
        return 0;
      }
      db.exec('BEGIN IMMEDIATE');
      let total;
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS ${EXCLUSION_TABLE} (
          hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL,
          PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
        const put = db.prepare(`INSERT OR IGNORE INTO ${EXCLUSION_TABLE} (hojin_bango, final_url, reason, added_at) VALUES (?, ?, ?, ?)`);
        const at = now();
        for (const row of fresh) put.run(row.hojin_bango, row.final_url, COMPANY_CLOSED, at);
        total = db.prepare(`SELECT count(*) AS n FROM ${EXCLUSION_TABLE}`).get().n;
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      log(`excluded ${fresh.length} ${fresh.length === 1 ? 'posting' : 'postings'} of ${ofCompanies(fresh)} (${COMPANY_CLOSED}): ${byCompany(fresh)}; ${held} ${held === 1 ? 'was' : 'were'} excluded already; ${EXCLUSION_TABLE} has ${total} rows now`);
      return 0;
    }

    const found = new Map();
    const unmatched = [];
    const select = db.prepare('SELECT hojin_bango, final_url FROM jobs WHERE instr(final_url, ?) > 0');
    for (const host of hosts) {
      const hit = select.all(host).filter((row) => hostOf(row.final_url) === host && inScope(row));
      if (hit.length) hit.forEach((row) => found.set(`${row.hojin_bango}\n${row.final_url}`, { ...row })); else unmatched.push(`is served from the host ${host}`);
    }
    // a few addresses are asked for one by one; a list is read in ONE scan of the keys of jobs (final_url alone is no prefix of the primary key: every lookup of an address would scan the table)
    const byUrl = db.prepare('SELECT hojin_bango, final_url FROM jobs WHERE final_url = ?');
    const scanned = new Map();
    if (urls.length > SCAN_FROM) {
      const wanted = new Set(urls);
      for (const row of db.prepare('SELECT hojin_bango, final_url FROM jobs').iterate()) if (wanted.has(row.final_url)) scanned.set(row.final_url, [...(scanned.get(row.final_url) ?? []), { hojin_bango: row.hojin_bango, final_url: row.final_url }]);
    }
    for (const url of urls) {
      const hit = (urls.length > SCAN_FROM ? (scanned.get(url) ?? []) : byUrl.all(url)).filter(inScope);
      if (hit.length) hit.forEach((row) => found.set(`${row.hojin_bango}\n${row.final_url}`, { ...row })); else unmatched.push(`has the URL ${url}`);
    }
    if (unmatched.length) throw new Error(`${several(unmatched.map((what) => `no posting${company === undefined ? '' : ` of ${company}`} ${what}`), 10, '')}; nothing was written`);
    const already = has ? new Set(db.prepare(`SELECT hojin_bango, final_url FROM ${EXCLUSION_TABLE}`).all().map((row) => `${row.hojin_bango}\n${row.final_url}`)) : new Set();
    const fresh = [...found].filter(([key]) => !already.has(key)).map(([, row]) => row);
    // nothing new: every posting the selectors name is excluded already (there is always at least one, an unmatched selector is an error above), which has its own words
    // with --company, the lines say the company before its hosts: "(wrong_company) of 0999000006001 架空商事株式会社 (hrmos.co 549)"; without it, the hosts as before
    const whose = company === undefined ? '' : ` of ${named}`;
    const what = (list) => (company === undefined ? `: ${breakdown(list)}` : `${whose} (${breakdown(list)})`);
    const allThere = `${found.size === 1 ? `the posting${whose} is` : `all ${found.size} postings${whose} are`} excluded already (${breakdown([...found.values()])})`;
    if (values['dry-run']) {
      log(fresh.length
        ? `dry run: would exclude ${fresh.length} postings (${values.reason})${what(fresh)}; ${found.size - fresh.length} are excluded already; nothing was written`
        : `dry run: nothing to exclude: ${allThere}; nothing was written`);
      return 0;
    }
    db.exec('BEGIN IMMEDIATE');
    let total;
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS ${EXCLUSION_TABLE} (
        hojin_bango TEXT NOT NULL, final_url TEXT NOT NULL, reason TEXT NOT NULL, added_at TEXT NOT NULL,
        PRIMARY KEY (hojin_bango, final_url)) WITHOUT ROWID`);
      const put = db.prepare(`INSERT OR IGNORE INTO ${EXCLUSION_TABLE} (hojin_bango, final_url, reason, added_at) VALUES (?, ?, ?, ?)`);
      const at = now();
      for (const row of fresh) put.run(row.hojin_bango, row.final_url, values.reason, at);
      total = db.prepare(`SELECT count(*) AS n FROM ${EXCLUSION_TABLE}`).get().n;
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    log(fresh.length
      ? `excluded ${fresh.length} postings (${values.reason})${what(fresh)}; ${found.size - fresh.length} were excluded already; ${EXCLUSION_TABLE} has ${total} rows now`
      : `nothing new to exclude (${values.reason}): ${allThere}; ${EXCLUSION_TABLE} still has ${total} rows`);
    return 0;
  } catch (e) {
    err(`exclude-jobs: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  } finally {
    try { db?.close(); } catch { /* nothing to undo */ }
  }
}

// --screen reads the text of every row, so it is refused on a Node whose node:sqlite cuts a text with a NUL in it at the NUL (node-version.mjs); the other modes read no text and run on any Node
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) && !(process.argv.slice(2).includes('--screen') && refuseNode('exclude-jobs'))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
