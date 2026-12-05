#!/usr/bin/env node
// Makes the table company_aliases of a database file: the other names by which a company is known, so that the company argument of the tools finds カフィロ and nermio as well as
// 株式会社ＫＡＦＩＲＯ and ネルミオ株式会社 (company-names.mjs says how a text is matched with them).
//
//   node mcp/build-aliases.mjs --db <main file>
//
// What it reads, for every company of `companies`, and what it makes of it (kind is the column of the table):
//   kana     the reading in katakana that gBizINFO has of the name: gbiz_raw, section 'basic', "hojin-infos"[0].kana (9,259 of 9,358 companies on 2026-10-15)
//   name_en  its English name, "hojin-infos"[0].name_en (511 companies)
//   site     the first label of the registrable domain of companies.company_url and of careers.site_url and site_final_url: nermio for corp.nermio.example, kafiro for
//            saiyo.kafiro.example. The domain is the one that domainOf of site-domain.mjs gives (the registrable domain; no ATS, no recruiting service, no job-gear.net: a page
//            there names no company), which a step of the operator's pipeline (not in this repository) uses too to tell whose site a posting is on, and the domains of NO_OWNER_DOMAINS and
//            SOCIAL_DOMAINS below (the services that host the pages or the sites of many companies, and the social networks) are left out too. A top-level domain that is a brand (BRAND_TLDS: global.<brand>, jp.<brand>, group.<brand>) gives the brand, and the label in front of
//            it too when it is a name of a company of the brand that no other company uses (<coined>.<brand> is the brand and the coined label; jp.medical.<brand>, home.<brand> are
//            the brand only: medical and home are words that others use); and the brand and the label together as one name ("<brand> medical", "<brand> <coined>"), whether or not the
//            label alone is one, because that is how a user writes the company; a regional domain (kumolin.<prefecture>.jp) gives the label in front of it (kumolin), and the sites of
//            the local governments (pref.<prefecture>.jp) give none. A label that is a word of a site's structure (www, corp, recruit ...) is no name: GENERIC_LABELS, and every label that stands in
//            front of the registrable domain of STRUCTURAL_AT_LEAST sites or more in the file itself.
// An alias that is shorter than three characters once folded (aliasKey) is not written: no text would look it up. Aliases are written for every company, with a posting or not, as the
// names are. The table is made again each time (DROP and CREATE in one transaction),
// so run it after the operator's pipeline (not in this repository) has loaded companies, gBizINFO or careers again (careers.site_url and site_final_url feed the names of the websites);
// build-serving.mjs derives the aliases of a serving file from the main file itself, with deriveAliases below, and the operator's checks hold the two files to the same rows.
//
// Why a step, and not something the server works out when it starts: the server opens its file read-only, and it imports nothing from outside its own folder and those of the vectors
// and the fields (a server is staged with the files that its imports reach, and no other). The registrable domain is in site-domain.mjs, and the hosts of the ATS and recruiting
// services that name no owner are in jobs/recruiting-hosts.mjs, outside those three. One function makes the rows for the main file and for the serving file, so the two cannot
// disagree; the server reads a table, as it does the types of the companies (company_tags) and the flags.
//
// Exit code: 0 done, 2 usage or error. It writes the file it is given (it is told so by the name of the command) and nothing else: it will not make a file, and it will not write into a
// serving file.
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { domainOf } from './site-domain.mjs';
import { ALIAS_KINDS, ALIAS_TABLE, MIN_ALIAS_CHARS, aliasKey, aliasWords } from './company-names.mjs';
import { PREFECTURES } from './prefectures.mjs';
import { SERVING_TABLE } from './serving.mjs';

export const USAGE = `usage: node mcp/build-aliases.mjs --db <file>
  --db <file>   the main database (a step of the operator's pipeline makes it, not in this repository); the table ${ALIAS_TABLE} is made in it again
  --help
Writes the other names of the companies (reading, English name, name of the website) for the company argument of the tools. Exit code: 0 done, 2 usage or error.`;

const chars = (s) => [...s].length;

// Domains that are the site of nobody in particular, though a company's URL is on them, the first five of the list: a recruiting service that gives a company a page, a service of
// disclosure sites (one subdomain a company), two services that host the small sites of many, and a federation's portal that 18 信用金庫 give as their site. Their label would be the name of
// every company that is on them. (On top of this list: the ATS and recruiting-service hosts and job-gear.net that domainOf leaves out.)
export const NO_OWNER_DOMAINS = Object.freeze(['wantedly.com', 'disclosure.site', 'i-note.jp', 'jimdofree.com', 'shinkin.co.jp', 'wave.jp', 'dom.ne.jp', 'wakwak.com', 'xj-storage.jp', 'iijan.or.jp']);
// ... and five more hosts of the pages of others, found by reading the 183 registrable domains of the file of 2026-10-21 that have a label in front of them that is no word of structure (a review
// had found Wave and Dom as the "names" of a printer and of a shop): the last five of the list: the pages of customers of ISPs (a subdomain or a folder for each), a service
// that keeps the documents of many companies, and the portal of a federation with a subdomain for each cooperative, as the portal of the 信用金庫 has one. The rest of the 183 are a group's domain with a company's section in front (<section>.<group>.com): the shared name of the group is the name of the website,
// and several companies have it.
// The top-level domains that are a brand's own (a company of Japan has the top-level domain of its name in the root zone, and puts its sites on it): of the 68 top-level domains in the URLs of the
// file of 2026-10-21 these 16 are named by the company whose sites are on them (one has 15 sites: global.<brand>, jp.medical.<brand>, <place>.<brand> ...). A site on one is the brand's, and the
// label in front of it is a unit, a section or a place of the brand: a name of the website when it is coined (no other company has the word), and no name when other companies use it too (medical,
// home, sports, machinery, a place: see wordUsers). A top-level domain that anyone can buy (com, jp, ai, inc, group, tokyo, coop ...) is not in this list: the label in front of it is the
// registrant. deriveAliases takes another list as `brands` (the tests give made-up brands).
export const BRAND_TLDS = Object.freeze(['bridgestone', 'brother', 'canon', 'dnp', 'epson', 'fujitsu', 'honda', 'jcb', 'komatsu', 'kpmg', 'ntt', 'pioneer', 'sharp', 'toray', 'toshiba', 'toyota']);
// A label that stands in front of the registrable domain of this many different sites (www.x.co.jp, corp.y.com, recruit.z.jp ...) is a word of a site's structure, whatever the company: it is
// worked out from the URLs of the file that is being made, so that a word of structure that the list below does not know is not the name of a website either. On the file of 2026-10-21 these
// are, with the number of domains: www 7,340, corp 53, corporate 26, jp 23, recruit 12, www2 7, info 7, japan 4, about 4, holdings 4, hd 3, sustainability 3, ssl 3, ir 3; the next in the list
// stands in front of two (kanto, company, jpn, store, jobs, global ...), and no label that is the name of a website now is among them.
export const STRUCTURAL_AT_LEAST = 3;
// ... and the social networks, blogging services and shorteners, where a company that has no site of its own may give its page. (Not the sites of companies that are brands of their own:
// the domain of a brand is the site of the company of that name.)
export const SOCIAL_DOMAINS = Object.freeze(['facebook.com', 'fb.com', 'twitter.com', 'x.com', 'instagram.com', 'youtube.com', 'youtu.be', 'tiktok.com', 'line.me', 'lin.ee', 'linkedin.com', 'note.com', 'bit.ly', 'goo.gl']);
// A regional domain of Japan (kumolin.<prefecture>.jp) is registered one level down: <prefecture>.jp is no company's, the label in front of it is. The sites of the local governments
// (pref.<prefecture>.jp, city.<city>.<prefecture>.jp) have a word of their own in that place and name no company.
const REGIONS = new Set([...PREFECTURES.map(([, english]) => english.toLowerCase()), 'gumma']);
const GOVERNMENT_LABELS = new Set(['pref', 'city', 'town', 'village', 'metro', 'lg']);
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return null; } };

// The names of a site's domain: the first label that is a name, or none (and, on a brand's own top-level domain, the pair of the brand and the label in front of it). A first label that is a word of a site's structure (www, global, jp, corp, ...: `generic`) is no name: where the domain
// is two labels and the second is no such word, the top-level domain is a brand's own (global.<brand>) and is the name. On a top-level domain that is known to be a brand's (`brands`, BRAND_TLDS
// unless a test gives others) the brand is the name, and so is the label in front of it unless it is a word of structure or `used(label, domain)`: other companies use the word (medical, home),
// which a coined name is not.
const GENERIC_LABELS = new Set(['www', 'global', 'jp', 'jpn', 'corp', 'corporate', 'group', 'holdings', 'company', 'info', 'ir', 'news', 'recruit', 'recruiting', 'career', 'careers', 'saiyo', 'saiyou', 'en', 'ja', 'com', 'net', 'org', 'co']);
function siteNames(url, generic = GENERIC_LABELS, used = () => false, brands = BRAND_TLDS) {
  const domain = domainOf(url);
  if (!domain || !domain.includes('.') || domain.includes(':') || /^\d+(\.\d+){3}$/.test(domain) || NO_OWNER_DOMAINS.includes(domain) || SOCIAL_DOMAINS.includes(domain)) return [];
  const [first, second, ...rest] = domain.split('.');
  if (rest.length === 0 && brands.includes(second)) { // <coined>.<brand>; jp.medical.<brand>, home.<brand>
    if (generic.has(first)) return [second];
    // the brand and the label together ("<brand> medical", "<brand> <coined>") are a name of the website whether or not the label alone is: a user who types the brand and the section means the
    // company of jp.medical.<brand>, and no other company has that pair. The label alone, when others use the word, is still no name.
    const together = `${second} ${first}`;
    return used(first, domain) ? [second, together] : [first, second, together];
  }
  if (second === 'jp' && rest.length === 0 && REGIONS.has(first)) { // <prefecture>.jp: the registrant is the label in front of it in the host
    const registrant = hostOf(url).split('.').at(-3);
    return registrant && !generic.has(registrant) && !GOVERNMENT_LABELS.has(registrant) ? [registrant] : [];
  }
  if (!generic.has(first)) return [first];
  return rest.length === 0 && !generic.has(second) ? [second] : [];
}

// Who uses a word: for each word, the companies that have it as a word of their registered name or English name (in Latin letters), or as a label of the host of one of their sites, with the
// registrable domain of that host (and '' for a name). A coined name of a company is used by nobody else; a common word (medical, home, sports, machinery, a place) is used by others.
// Measured on the file of 2026-10-21, of the 20 labels in front of the 16 brand domains: 8 are used by 1 to 5 other companies (machinery by 5, home by 2, medical and sports by 1), 12 by none.
function wordUsers(companies) {
  const users = new Map();
  const note = (word, id, domain) => {
    if (!users.has(word)) users.set(word, new Map());
    const byCompany = users.get(word);
    if (!byCompany.has(id)) byCompany.set(id, new Set());
    byCompany.get(id).add(domain);
  };
  for (const r of companies) {
    for (const text of [r.name, r.name_en]) for (const word of aliasWords(text)) if (/^[a-z0-9]+$/.test(word)) note(word, r.id, '');
    for (const url of [r.company_url, r.site_url, r.site_final_url]) {
      const host = url ? hostOf(url) : null, domain = host ? domainOf(url) : null;
      if (domain) for (const label of host.split('.').slice(0, -1)) note(label, r.id, domain);
    }
  }
  return users;
}
// Does a company other than `id` use `word`: in its name, or in a host that is not on `domain` (two companies on one domain do not use each other's label)?
const usedByOthers = (users, word, id, domain) => [...(users.get(word) ?? [])].some(([other, domains]) => other !== id && [...domains].some((d) => d !== domain));

// The words of structure of this file: GENERIC_LABELS and the labels that stand in front of the registrable domain of STRUCTURAL_AT_LEAST different sites (see above).
function structuralLabels(urls) {
  const domainsOf = new Map();
  for (const url of urls) {
    const host = url ? hostOf(url) : null, domain = host ? domainOf(url) : null;
    if (!domain || host === domain || !host.endsWith(`.${domain}`)) continue;
    for (const label of host.slice(0, -domain.length - 1).split('.')) {
      if (!domainsOf.has(label)) domainsOf.set(label, new Set());
      domainsOf.get(label).add(domain);
    }
  }
  return new Set([...GENERIC_LABELS, ...[...domainsOf].filter(([, domains]) => domains.size >= STRUCTURAL_AT_LEAST).map(([label]) => label)]);
}

// -> [{hojin_bango, alias, kind}] for every company of `schema` (main, or src when the file is attached to another), in the order of hojin_bango, kind, alias. `db` is read only here.
// A file with no gbiz_raw has no readings and no English names; one with no careers has the sites of company_url only. brands: the top-level domains that are a brand's own (BRAND_TLDS).
export function deriveAliases(db, { schema = 'main', brands = BRAND_TLDS } = {}) {
  if (!/^[a-z]+$/.test(schema)) throw new RangeError(`schema must be a plain name, not ${JSON.stringify(schema)}`);
  const has = (table) => db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;
  const gbiz = has('gbiz_raw'), careers = has('careers');
  const text = (key) => `CASE WHEN json_type(g.json, '$."hojin-infos"[0].${key}') = 'text' THEN json_extract(g.json, '$."hojin-infos"[0].${key}') END`;
  const sql = `SELECT c.hojin_bango AS id, c.name, c.company_url, ${careers ? 'a.site_url, a.site_final_url' : 'NULL AS site_url, NULL AS site_final_url'}, ${gbiz ? `${text('kana')} AS kana, ${text('name_en')} AS name_en` : 'NULL AS kana, NULL AS name_en'}
    FROM ${schema}.companies c${careers ? ` LEFT JOIN ${schema}.careers a ON a.hojin_bango = c.hojin_bango` : ''}${gbiz ? ` LEFT JOIN ${schema}.gbiz_raw g ON g.hojin_bango = c.hojin_bango AND g.section = 'basic' AND json_valid(g.json)` : ''}`;
  const rows = [], seen = new Set();
  const add = (id, alias, kind) => {
    const key = aliasKey(alias);
    if (chars(key) < MIN_ALIAS_CHARS || seen.has(`${id}\n${kind}\n${key}`)) return;
    seen.add(`${id}\n${kind}\n${key}`);
    rows.push({ hojin_bango: id, alias, kind });
  };
  const companies = db.prepare(sql).all();
  const generic = structuralLabels(companies.flatMap((r) => [r.company_url, r.site_url, r.site_final_url])), users = wordUsers(companies);
  for (const r of companies) {
    if (r.kana) add(r.id, r.kana.trim(), 'kana');
    if (r.name_en) add(r.id, r.name_en.trim(), 'name_en');
    for (const url of [r.company_url, r.site_url, r.site_final_url]) for (const name of siteNames(url, generic, (word, domain) => usedByOthers(users, word, r.id, domain), brands)) add(r.id, name, 'site');
  }
  const order = (row) => `${row.hojin_bango}\n${ALIAS_KINDS.indexOf(row.kind)}\n${row.alias}`;
  return rows.sort((a, b) => (order(a) < order(b) ? -1 : 1));
}

export function createAliasesTable(db) {
  db.exec(`CREATE TABLE ${ALIAS_TABLE} (
    hojin_bango TEXT NOT NULL, alias TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN (${ALIAS_KINDS.map((kind) => `'${kind}'`).join(', ')})),
    PRIMARY KEY (hojin_bango, kind, alias)) WITHOUT ROWID`);
}

export function insertAliases(db, rows) {
  const put = db.prepare(`INSERT INTO ${ALIAS_TABLE} (hojin_bango, alias, kind) VALUES (?, ?, ?)`);
  for (const row of rows) put.run(row.hojin_bango, row.alias, row.kind);
}

export const countAliases = (rows) => ({
  rows: rows.length,
  ...Object.fromEntries(ALIAS_KINDS.map((kind) => [kind, rows.filter((row) => row.kind === kind).length])),
  companies: new Set(rows.map((row) => row.hojin_bango)).size,
});

// Works out the aliases of the file and writes the table (the file must be open for writing), in one transaction. -> {rows, kana, name_en, site, companies}
export function writeAliases(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = deriveAliases(db);
    db.exec(`DROP TABLE IF EXISTS ${ALIAS_TABLE}`);
    createAliasesTable(db);
    insertAliases(db, rows);
    db.exec('COMMIT');
    return countAliases(rows);
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export async function main(argv, { log = console.log, err = console.error } = {}) {
  let db = null;
  try {
    const { values } = parseArgs({ args: argv, strict: true, options: { db: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) { log(USAGE); return 0; }
    if (!values.db) throw new Error('--db <file> is required');
    const path = resolve(values.db);
    if (!existsSync(path)) throw new Error(`cannot open ${path}: it does not exist (this step writes a table into a database that is there; a step of the operator's pipeline makes it, not in this repository)`);
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path, { timeout: 30_000 });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (tables.has(SERVING_TABLE)) throw new Error(`${path} is a serving file (it has ${SERVING_TABLE}): its aliases are made with it, by mcp/build-serving.mjs. Give this step the main file`);
    if (!tables.has('companies')) throw new Error(`${path} has no table companies (a step of the operator's pipeline makes it, not in this repository)`);
    const counted = writeAliases(db);
    const companies = db.prepare('SELECT count(*) AS n FROM companies').get().n;
    log(`${ALIAS_TABLE}: ${counted.rows} rows, ${counted.kana} readings, ${counted.name_en} English names and ${counted.site} website names of ${counted.companies} of the ${companies} companies`);
    return 0;
  } catch (e) {
    err(`build-aliases: ${e.message}`);
    if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || /^--/.test(e.message)) err(USAGE);
    return 2;
  } finally {
    try { db?.close(); } catch { /* nothing to undo */ }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
