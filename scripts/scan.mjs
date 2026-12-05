#!/usr/bin/env node
// The leak scan: what must stay private is looked for in every file of this repository before anything is published, and again in CI. It exits 1 when it finds something.
//
//   node scripts/scan.mjs [dir] [--names <file>] [--tokens <file>]... [--files <list>] [--summary]
//     dir        the tree to scan (default: this repository)
//     --names    the real names to look for (or JC_SCAN_NAMES): a JSON array of company names, or an object of kinds ("real company name", "real person name" ...), each with its names;
//                in any case, but the names of a kind whose name ends with ", as written", which are looked for with their capitals as written
//     --tokens   the operator's own tokens: a JSON array of {kind, pattern, flags?}, regular expressions (ids and names of a deployment, private wording). Given again, or as several
//                paths in JC_SCAN_TOKENS joined as in PATH, the files make one list
//     --files    a text file of paths under dir, one a line (# starts a comment): scan only those, as the tree that pointers must reach, without the layout (for a tree that is
//                not this repository's yet, such as the files an export will take); each file gets the size limit of the place its path ends with
//     --summary  print how many findings of each kind, in how many files, instead of each finding
//   Exit code 0: nothing found; 1: something found; 2: the scan could not run (a list that cannot be read, an unknown option).
//
// Two kinds of check, in the manner of an export that copies from an allowlist and then scans what it copied:
//   - the layout (LAYOUT below): only the files of this repository's layout may exist, each below a size, and no symbolic link, so that a dump, a data file of another name or a stray
//     note cannot slip in unseen;
//   - the content of every file of the layout, and its path. Written here, because they say nothing about anybody: e-mail addresses (reserved example domains are fine), ids of the
//     operator's notes (a decision: D and three digits; a risk: R and two; a question: Q and three), machine paths, key-looking strings, corporate numbers (13 digits that pass the check digit of a 法人番号;
//     a made-up one, 13 digits from 0, must be 0999, five zeros and four digits: 0999000000000 to 0999000009999),
//     hosts of URLs (reserved, infrastructure, recruiting platforms and the domains that many companies share are fine, and two hosts of a test by name), IPv4 addresses (private and documentation ranges are fine), pointers to what is not in the tree (a
//     path under the operator's folder or the documents', a .md file that is not there), and the product's domain outside the documents.
//     Read from files outside the repository, because they are the operator's own and must never be part of it, nor of its history: the tokens and the real names. Each list that is
//     not given is skipped, with one line that says so; every other check runs. No finding shows a private token or name: the match is "[masked]", and so is a segment of a path
//     that holds one, wherever it is printed. It says where the match is instead, from its first column to its last (path:line:first-last), so that the author of a made-up text
//     sees which of his own words is some real company's name.
// A finding is fixed in the file, never by widening the scan; a host or a corporate number that is fine is added to its list here, with its reason, in a change of its own.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---- the content checks -------------------------------------------------------------------------------------------------------------------------------------------------------------------
// a domain reserved for examples names no one: the top-level domains .example, .test, .invalid and .localhost (RFC 2606, 6761), example.com, example.net and example.org, and the
// names that JPRS, the registry of .jp, gives for examples (its FAQ "JPドメイン名の活用について", question "例示に使用可能なドメイン名はありませんか？", at jprs.jp/faq/use/#q3, read
// on 2026-12-01): EXAMPLE.JP, EXAMPLE.CO.JP and EXAMPLE.NE.JP, the same with one digit after EXAMPLE (EXAMPLE0.JP to EXAMPLE9.NE.JP), and ドメイン名例.JP, which a host in code
// writes in punycode (XN--ECKWD4C7CU47R2WF.JP); each with its subdomains. Nothing else: a label "example" under another domain (example.<prefecture>.jp, example.or.jp) is a
// label of a real domain, which someone may hold
const reserved = (domain) => {
  const d = domain.toLowerCase().replace(/\.$/, '');
  return d === 'localhost' || ['example', 'test', 'invalid', 'localhost'].includes(d.split('.').at(-1)) || /(^|\.)example\.(com|net|org)$/.test(d)
    || /(^|\.)example[0-9]?\.(co\.|ne\.)?jp$/.test(d) || /(^|\.)xn--eckwd4c7cu47r2wf\.jp$/.test(d);
};
// the product's domain, written in pieces so that this file does not name it
const PRODUCT_DOMAIN = ['jobcontext', 'app'].join('.');
const isProductHost = (host) => host === PRODUCT_DOMAIN || host.endsWith(`.${PRODUCT_DOMAIN}`);

// Each check: a regular expression, and a judge of each match that says what to report (by default the match) or null when the match is fine.
const CHECKS = [
  // a package version (node@24.21.0) is not an address: the top-level domain is letters; nor is the user info of a URL (https://user:secret@host.example), whose host is checked as one
  { kind: 'e-mail address', re: /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g,
    judge: (m, text) => (reserved(m[1]) || /:\/\/[^\s/]*$/.test(text.slice(Math.max(0, m.index - 200), m.index)) ? null : m[0]) },
  // the ids of the operator's notes: a decision, a risk and a question of the private log
  { kind: 'decision id', re: /(?<![A-Za-z0-9])D\d{3}(?!\d)/g },
  { kind: 'risk id', re: /(?<![A-Za-z0-9])R\d{2}(?![A-Za-z0-9])/g },
  { kind: 'question id', re: /(?<![A-Za-z0-9])Q\d{3}(?!\d)/g },
  // a home folder, the temporary and library folders of macOS, a Homebrew install: where the operator's own files and tools are
  { kind: 'machine path', re: /\/Users\/|\/home\/[a-z]|\/private\/(?:tmp|var)\/|\/var\/folders\/|~\/Library\/|\/opt\/homebrew\//g },
  { kind: 'key-looking string', re: /AIza[0-9A-Za-z_-]{10,}|\bya29\.[0-9A-Za-z_-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[ps]_[A-Za-z0-9]{36}|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9]{20,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./g },
  // a corporate number (法人番号) of the National Tax Agency names a company: see corporateNumber below
  { kind: 'corporate number', re: /(?<![0-9０-９])(?<![0-9０-９][.．])[0-9０-９]{13}(?![0-9０-９])/g, judge: (m, text) => (corporateNumber(m[0]) && !inHash(text, m.index, 13) ? halfWidth(m[0]) : null) },
  // a made-up corporate number (13 digits from 0, which no real one is) has the form of this repository: 0999, five zeros and four digits. See MADE_UP below
  { kind: 'made-up corporate number outside 0999000000000 to 0999000009999', re: /(?<![0-9０-９])(?<![0-9０-９][.．])[0０][0-9０-９]{12}(?![0-9０-９])/g,
    judge: (m, text) => (!MADE_UP.test(halfWidth(m[0])) && !inHash(text, m.index, 13) ? halfWidth(m[0]) : null) },
  // the host of a URL may be a company's: see urlHost below. A host is ASCII (an IDN is written in punycode in code); what follows it, or a character that cannot be in one, ends it.
  { kind: 'URL host', re: /\b(?:https?|wss?):\/\/((?:[A-Za-z0-9._%$*{}<>:@[\]-]|…)+)/g, judge: (m) => urlHost(m[1]) },
  // an IPv4 address of someone: not in a URL (its host is checked there), and not a number of sections such as 5.3.1.2 (an address of single digits only is taken for one)
  { kind: 'IPv4 address', re: /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\.?\d)/g,
    judge: (m, text) => (m.slice(1).some((octet) => Number(octet) > 255) || m.slice(1).every((octet) => octet.length === 1) || reservedIPv4(m[0]) || /(:\/\/|@)$/.test(text.slice(Math.max(0, m.index - 3), m.index)) ? null : m[0]) },
  // the product's own domain (and its hosts): named in the documents, where a reader looks for the service, and nowhere else (not in what the server says, a test or a sample)
  { kind: 'product domain outside the documents', re: new RegExp(`(?<![A-Za-z0-9.-])(?:[A-Za-z0-9-]+\\.)*${PRODUCT_DOMAIN.replace(/\./g, '\\.')}(?![A-Za-z0-9-])`, 'gi'),
    judge: (m, text, path) => (isDocument(path) ? null : m[0].toLowerCase()) },
];

// the kinds of the findings of this scan's own checks (the content, the pointers, the layout): a finding of any other kind comes from a list of the operator's, and only such a finding
// may be excused by the operator's review of its line (privately: no check written here has an exception)
export const PUBLIC_KINDS = Object.freeze([...CHECKS.map((check) => check.kind), 'dangling path', 'missing .md target', 'file not in the layout', 'file larger than its limit',
  'symbolic link', 'listed file not found']);

// the documents: a README (anywhere), CONTRIBUTING, SECURITY, and everything in the docs folder
export const isDocument = (path) => /(^|\/)(README[^/]*\.md|CONTRIBUTING\.md|SECURITY\.md)$/i.test(path) || /^docs\//.test(path);

// ---- URL hosts ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The hosts a URL may name besides the reserved ones, each with every host under it. Short on purpose: a host that is not here is reported, and a new one is added with its reason.
// the infrastructure the code calls or the documents point to, and the government's sites (go.jp is for government bodies only): the sources whose credits the server prints
// (gBizINFO, しょくばらぼ) and the agency of the corporate number
export const INFRASTRUCTURE_HOSTS = ['googleapis.com', 'metadata.google.internal', 'cloud.google.com', 'developers.google.com', 'registry.npmjs.org', 'www.npmjs.com', 'nodejs.org',
  'github.com', 'modelcontextprotocol.io', 'schema.org', 'sitemaps.org', 'json-schema.org', 'www.w3.org', 'www.rfc-editor.org', 'datatracker.ietf.org', 'www.apache.org', 'creativecommons.org',
  'go.jp'];
// recruiting platforms that host the postings of many companies: the vendors of the exported rules (ATS platforms, single-host ATS, careers-site fleets: a private test keeps them the same). A company's
// own host on one of them (its tenant) is not told apart here; the private list of real names (--names) holds the companies' hosts and tenants.
export const PLATFORM_HOSTS = ['myworkdayjobs.com', 'myworkdaysite.com', 'greenhouse.io', 'lever.co', 'ashbyhq.com', 'smartrecruiters.com', 'successfactors.com', 'successfactors.eu', 'sapsf.com', 'sapsf.cn',
  'sapsf.eu', 'jobs2web.com', 'taleo.net', 'icims.com', 'avature.net', 'csod.com', 'oraclecloud.com', 'workable.com', 'jposting.net', 'jcareers.com', 'bamboohr.com', 'recruitee.com',
  'teamtailor.com', 'jobs.personio.de', 'jobs.personio.com', 'breezy.hr', 'applytojob.com', 'pinpointhq.com', 'eightfold.ai', 'i-web.jpn.com', 'hrmos.co', 'herp.careers', 'talentio.com',
  'jobcan.jp', 'arwrk.net', 'en-gage.net', 'jobvite.com', 'rippling.com', 'snar.jp', 'saiyo-job.jp', 'i-webs.jp', 'i-myrefer.jp', 'hito-link.jp', 'official.career', 'recruitment.jp', 'bizpla.jp',
  'recruitment-info.jp', 'saiyo.jp', 'recruitsite.net', 'persona-ats.com', 'talent-p.net', 'job-gear.net'];
// services where many companies have a page and that no company owns: a recruiting service's pages of companies, disclosure sites, hosts of small sites, a federation's portal, an
// ISP's pages for its customers, a store of documents, the social networks and the shorteners of links. The server's rule of whose a site is names them (NO_OWNER_DOMAINS and
// SOCIAL_DOMAINS of mcp/build-aliases.mjs: a private test keeps them the same). As on a platform, a company's own page on one of them is not told apart here; the private list
// of real names holds it.
export const SHARED_HOSTS = ['wantedly.com', 'disclosure.site', 'i-note.jp', 'jimdofree.com', 'shinkin.co.jp', 'wave.jp', 'dom.ne.jp', 'wakwak.com', 'xj-storage.jp', 'iijan.or.jp',
  'facebook.com', 'fb.com', 'twitter.com', 'x.com', 'instagram.com', 'youtube.com', 'youtu.be', 'tiktok.com', 'line.me', 'lin.ee', 'linkedin.com', 'note.com', 'bit.ly', 'goo.gl'];
// two hosts admitted by name, each alone (not the hosts under it), for a test of the server's rule for the regional domains of Japan (mcp/build-aliases.test.mjs): a made-up
// company's site under a prefecture's suffix, whose registrant is the label in front of the suffix, and a prefecture's own site, which names no company. There is no general
// rule for regional domains: another host under such a suffix is reported.
export const NAMED_HOSTS = ['www.kumolin.tokyo.jp', 'www.pref.shimane.jp'];
const onList = (host, list) => list.some((entry) => host === entry || host.endsWith(`.${entry}`));
// a label written as a placeholder: ${host}, <tenant>, {tenant}, COMPANY, SERVICE-HASH, *, …
const PLACEHOLDER = /[A-Z<>{}$*%…]/;
// one label (com, jp) or a second level under a country (co.jp): what a placeholder in front of it leaves of a host
const publicSuffix = (labels) => labels.length === 1 || (labels.length === 2 && /^(co|com|or|ne|ac|ed|go|gr|lg|ad|org|net|gov|edu)$/.test(labels[0]) && labels[1].length === 2);
// an IPv4 address of no one in particular: unspecified, private, loopback, link-local, shared, documentation (RFC 5737), multicast and above
function reservedIPv4(address) {
  const [a, b, c] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
}
// -> null when the host of a URL is fine, else the host as written (without user info and port)
function urlHost(written) {
  let host = written.replace(/^.*@/, '');
  if (host.startsWith('[')) return /^\[(::1?|fe80:[^\]]*|f[cd][0-9a-f]{2}:[^\]]*|2001:db8:[^\]]*)(\]|$)/i.test(host) ? null : host.replace(/\].*$/, ']');
  host = host.replace(/>$/, (end) => (host.includes('<') ? end : '')).replace(/:(\d*|\$\{[^}]*\}|<[^>]*>|[A-Z_]+)$/, '').replace(/\.$/, '');
  if (!host) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return reservedIPv4(host) ? null : host;
  const labels = host.split('.');
  const last = labels.findLastIndex((label) => PLACEHOLDER.test(label));
  const literal = labels.slice(last + 1).map((label) => label.toLowerCase());
  if (!literal.length) return null;
  const rest = literal.join('.');
  if (reserved(rest) || onList(rest, INFRASTRUCTURE_HOSTS) || onList(rest, PLATFORM_HOSTS) || onList(rest, SHARED_HOSTS) || NAMED_HOSTS.includes(rest) || isProductHost(rest)) return null; // the product domain has a check of its own
  if (last >= 0 && publicSuffix(literal)) return null;
  return host;
}

// ---- corporate numbers ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
// A 法人番号 is 13 digits; the first is a check digit that the Agency works out from the other twelve: taken from the lowest, weighted 1, 2, 1, 2 ..., summed; the check digit is
// 9 minus the sum modulo 9, so it is 1 to 9 and never 0. Every real number passes, and one made up at random passes one time in nine; a made-up number that starts with 0 never does,
// which is how the fictional companies of this repository are numbered, in one form only: 0999, then five zeros, then four digits (0999000000000 to 0999000009999). A 13-digit
// number from 0 in any other form is reported. Why this form, as measured on 2026-12-01 against every corporate number of the data this repository was made from: no real number
// starts with 0; the longest run of zeros in one is five; and a number of this form shares at most eight digits in a row with any of them (the operator's private check before
// an export looks for nine). A number built like a real one (a registry's part, a type, a serial) shares long runs of digits with real numbers whatever its first digit, and so
// does 0999 with a counter of 10,000 or more (four zeros, then five digits): some of those share nine.
const MADE_UP = /^099900000\d{4}$/;
const halfWidth = (digits) => digits.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
// numbers that pass and may stay, each with its reason
export const CORPORATE_NUMBER_ALLOWLIST = new Map([
  ['7' + '000012050002', 'the National Tax Agency itself: the example the Agency gives for its check digit'],
]);
function corporateNumber(text) {
  const digits = halfWidth(text);
  let sum = 0;
  for (let n = 1; n <= 12; n++) sum += Number(digits[13 - n]) * (n % 2 === 1 ? 1 : 2);
  return Number(digits[0]) === 9 - (sum % 9) && !CORPORATE_NUMBER_ALLOWLIST.has(digits);
}
// Is the run of digits part of a hash written in hex (32 hex characters or more in a row)? Such a run of digits is chance, not a number.
function inHash(text, index, length) {
  let start = index, end = index + length;
  while (start > 0 && /[0-9a-fA-F]/.test(text[start - 1])) start--;
  while (end < text.length && /[0-9a-fA-F]/.test(text[end])) end++;
  return end - start >= 32;
}

// ---- the operator's own lists -------------------------------------------------------------------------------------------------------------------------------------------------------------
// What a finding shows in place of a private token or name, and of any text or path segment that holds one: the list is private, and so is each of its entries.
export const MASK = '[masked]';
const fold = (text) => text.normalize('NFKC').toLowerCase();
const flagsOf = (flags) => [...new Set(`${flags ?? ''}g`)].join('');

const compiledTokens = new WeakMap(); // a list -> its matchers, made once
const tokenMatchers = (tokens) => {
  if (!compiledTokens.has(tokens)) compiledTokens.set(tokens, tokens.map(({ kind, pattern, flags }) => ({ kind, re: new RegExp(pattern, flagsOf(flags)), probe: new RegExp(pattern, flagsOf(flags).replace('g', '')) })));
  return compiledTokens.get(tokens);
};

// Names are folded (NFKC, lower case) and looked for in the folded text. A name in Latin letters must stand alone as a word (so that "pg" is not found in "upgrade"); a name with
// Japanese in it is looked for as it is, but a name all in katakana not inside a longer katakana word. The names of a kind whose name ends with ", as written" keep their capitals
// and are looked for in the text folded by NFKC only (a well-known name that is an ordinary word too: "ZORB" the company, not "zorb" the word), and for them an underscore goes on
// with a word as a letter or a digit does (MAX_ZORB_CHARS, a constant's name, holds no ZORB); every other kind in any case, an underscore ending its word.
// The names are indexed by their first two characters, so that tens of thousands of them cost one pass over the text.
export const AS_WRITTEN = ', as written';
const nfkc = (text) => text.normalize('NFKC');
const compiledNames = new WeakMap();
function nameFinder(names) {
  if (compiledNames.has(names)) return compiledNames.get(names);
  const lists = Array.isArray(names) ? { 'real company name': names } : names;
  const anyCase = { fold, byStart: new Map(), word: /[a-z0-9]/ }, asWritten = { fold: nfkc, byStart: new Map(), word: /[A-Za-z0-9_]/ };
  for (const [kind, list] of Object.entries(lists)) {
    const way = kind.endsWith(AS_WRITTEN) ? asWritten : anyCase;
    for (const raw of list) {
      const name = way.fold(raw).replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const key = name.slice(0, 2);
      if (!way.byStart.has(key)) way.byStart.set(key, []);
      way.byStart.get(key).push({ kind, name, ascii: /^[\x20-\x7e]+$/.test(name), host: /^[^ ]+\.[^ ]+$/.test(name), katakana: /^[ァ-ヶー]+$/.test(name) });
    }
  }
  const KATAKANA = /[ァ-ヶー]/; // a letter of a word in katakana (the middle dot ・ ends one); a letter of a word in Latin letters is the way's word
  // -> [{kind, index, length}] in a line folded the way's way, one per kind and name
  const search = (line, { byStart, word }) => {
    const hits = [], seen = new Set();
    for (let i = 0; i < line.length; i++) {
      for (const candidates of [byStart.get(line.slice(i, i + 2)), i + 1 === line.length ? undefined : byStart.get(line[i])]) {
        if (!candidates) continue;
        for (const { kind, name, ascii, host, katakana } of candidates) {
          if (!line.startsWith(name, i) || seen.has(`${kind}\n${name}`)) continue;
          if (ascii && (word.test(line[i - 1] ?? '') || word.test(line[i + name.length] ?? ''))) continue;
          if (katakana && (KATAKANA.test(line[i - 1] ?? '') || KATAKANA.test(line[i + name.length] ?? ''))) continue; // a katakana name inside a longer katakana word is another word
          if (host && line[i - 1] === '-') continue; // a host after a hyphen is the end of a longer label: another domain (xj-storage.example is not storage.example)
          seen.add(`${kind}\n${name}`);
          hits.push({ kind, index: i, length: name.length });
        }
      }
    }
    return hits;
  };
  // -> [{kind, start, end}] for a line as written: where each name is in it (from 0, end not included), one per kind and name
  const find = (line) => {
    const hits = [];
    for (const way of [anyCase, asWritten]) {
      if (way.byStart.size === 0) continue;
      const folded = way.fold(line);
      for (const { kind, index, length } of search(folded, way)) hits.push({ kind, ...spanIn(line, folded, index, index + length, way.fold) });
    }
    return hits;
  };
  compiledNames.set(names, find);
  return find;
}

// ---- pointers to files ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
// A pointer into the operator's own tree (a path under the folder named beta) or into the documents' folder (docs) must reach a file or a folder of the tree that is scanned: anything
// else points at what was left behind (the operator's pipeline, private notes, an output folder). What follows the path (a placeholder, a wildcard, braces) ends it, and the folder before
// it must be there. In this repository nothing is under beta, so every such pointer is one.
const POINTER = /(?<![A-Za-z0-9_.\-/@~])(?:\.\.?\/)*(?:beta|docs)\/[A-Za-z0-9_.\-/]*/g;
// a .md file named anywhere else: it must be beside the file that names it, or at the top of the tree
const MD_FILE = /(?<![A-Za-z0-9_.\-/@~])(?:[A-Za-z0-9_.\-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.\-]*\.md(?![A-Za-z0-9_-])/g;
const POINTER_START = /^(?:\.\.?\/)*(?:beta|docs)\//;
const exists = (tree, path) => { const target = posix.normalize(path).replace(/\/+$/, ''); return target === '' || target === '.' || tree.has(target) || tree.hasFolder(target); };
const fromFile = (from, mention) => posix.join(posix.dirname(from), mention);

function pointerProblems(path, text, tree, placeOf) {
  const problems = [];
  for (const m of text.matchAll(POINTER)) {
    const mention = m[0].replace(/\.+$/, '');
    const target = mention.startsWith('.') ? fromFile(path, mention) : mention;
    if (!exists(tree, target)) problems.push({ ...placeOf(m.index), kind: 'dangling path', found: mention });
  }
  for (const m of text.matchAll(MD_FILE)) {
    if (POINTER_START.test(m[0])) continue; // a pointer, checked above
    if (!exists(tree, fromFile(path, m[0])) && !exists(tree, m[0])) problems.push({ ...placeOf(m.index), kind: 'missing .md target', found: m[0] });
  }
  return problems;
}

// -> what the lists of the operator make private: the token matchers, the name finder, whether a text holds one of them, and a path as it may be shown (a segment that holds one masked)
function privacy(names, tokens) {
  const tokenList = tokens ? tokenMatchers(tokens) : [];
  const findNames = names ? nameFinder(names) : null;
  const isPrivate = (text) => tokenList.some(({ probe }) => probe.test(text)) || (findNames !== null && findNames(text).length > 0);
  const shown = (path) => path.split('/').map((segment) => (isPrivate(segment) ? MASK : segment)).join('/');
  return { tokenList, findNames, isPrivate, shown };
}

// -> {start, end}: where in a line (from 0, end not included) is what was found at [from, to) of its folded text (folded by foldOf). Folding (NFKC) may change the length of what
// comes before (㈱ is three characters folded, ｶﾞ one): the line is cut where its folded prefix reaches from, and where it reaches to.
function spanIn(line, folded, from, to, foldOf = fold) {
  if (folded.length === line.length && /^[\x00-\x7f]*$/.test(line)) return { start: from, end: to };
  const foldedLength = (cut) => foldOf(line.slice(0, cut)).length;
  let low = 0, high = line.length;
  while (low < high) { const mid = (low + high + 1) >> 1; if (foldedLength(mid) <= from) low = mid; else high = mid - 1; }
  const start = low;
  high = line.length;
  while (low < high) { const mid = (low + high) >> 1; if (foldedLength(mid) >= to) high = mid; else low = mid + 1; }
  return { start, end: Math.max(low, start + 1) };
}

// -> {line, column} (both from 1) of an index into a text, from the offsets where its lines start
function placer(text) {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return (index) => {
    let low = 0, high = starts.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (starts[mid] <= index) low = mid; else high = mid - 1; }
    return { line: low + 1, column: index - starts[low] + 1 };
  };
}

// -> [{path, line, column, kind, match}] for one file's path and text. names: the real names to look for (a list of company names, or {kind: [names]}); tokens: the operator's own
// [{kind, pattern, flags?}]; null or absent: that check is off. A private token or name is never in a finding: match is MASK, and so is a segment of the path that holds one.
// tree: {has(file), hasFolder(folder)}, the tree the pointers must reach (scanTree gives it); without it, pointers are not checked.
export function scanText(path, text, { names = null, tokens = null, tree = null } = {}) {
  const { tokenList, findNames, isPrivate, shown } = privacy(names, tokens);
  const shownPath = shown(path);
  const placeOf = placer(text);
  const problems = [];
  for (const { kind, re, judge = (m) => m[0] } of CHECKS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const found = judge(m, text, path);
      if (found !== null) problems.push({ path: shownPath, ...placeOf(m.index), kind, match: isPrivate(found) ? MASK : found.slice(0, 60) });
    }
  }
  if (tree) for (const { found, ...place } of pointerProblems(path, text, tree, placeOf)) problems.push({ path: shownPath, ...place, match: isPrivate(found) ? MASK : found.slice(0, 60) });
  // a private finding shows no text, but where it is: from its first column to its last (end), so that the author of a made-up text sees which of his words is a real name
  for (const { kind, re } of tokenList) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const place = placeOf(m.index);
      problems.push({ path: shownPath, ...place, end: place.column + Math.max(m[0].split('\n')[0].length, 1) - 1, kind, match: MASK });
    }
  }
  if (findNames) {
    text.split('\n').forEach((line, at) => {
      for (const { kind, start, end } of findNames(line)) problems.push({ path: shownPath, line: at + 1, column: start + 1, end, kind, match: MASK });
    });
  }
  // the path itself: a file named after a company or a token
  for (const { kind, probe } of tokenList) if (probe.test(path)) problems.push({ path: shownPath, line: null, column: null, kind, match: MASK });
  if (findNames) for (const { kind } of findNames(path)) problems.push({ path: shownPath, line: null, column: null, kind, match: MASK });
  return problems;
}

// ---- the tree ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The layout of the repository: only these files may exist, so that a dump, a data file of another name or a stray note cannot slip in unseen. [path, the largest size it may have]
// The top and .github hold exactly the files this repository has: a new one (another workflow, a container) is added here, with its reason, in the change that brings it.
const KB = 1024;
const LAYOUT = [
  // the documents, the licences and the notice, the scripts of the repository (no dependencies of its own, so no lock file) and what git ignores
  [/^(README\.md|README\.ja\.md|CONTRIBUTING\.md|SECURITY\.md|LICENSE|LICENSE-CC-BY-4\.0|NOTICE|package\.json|\.gitignore)$/, 256 * KB],
  [/^\.github\/(workflows\/ci\.yml|pull_request_template\.md)$/, 256 * KB], // the CI and the template of a pull request
  [/^(mcp|vectors|fields|jobs|scripts)\/[\w.-]+\.mjs$/, 256 * KB], // the server and its builders, the folders they import, the tools of the repository (code and tests)
  [/^mcp\/package(-lock)?\.json$/, 256 * KB],
  [/^sample\/([\w.-]+\.mjs|README\.md|[\w.-]+\.json)$/, 256 * KB], // the fictional sample: its generator and builder, its companies
  [/^sample\/fragments\/([\w.-]+\/)*[\w.-]+\.(json|jsonl|txt|md)$/, 256 * KB], // the fragments the generator writes postings from
  // what the generator wrote: data, not code, and larger than code is (the postings of the sample are about 500 KB of JSON lines, which CI checks the generator writes byte for
  // byte); 1 MB, so that a file of a different size than the sample can be is still noticed
  [/^sample\/data\/[\w.-]+\.(json|jsonl)$/, 1024 * KB],
  [/^docs\/[\w.-]+\.md$/, 256 * KB],
];
const CODE_LIMIT = 256 * KB;
// -> the largest size a file at this path may have, or null when the layout has no place for it
export const limitOf = (path) => LAYOUT.find(([re]) => re.test(path))?.[1] ?? null;
// a file of a list (no layout) gets the limit of the place in the layout that its path ends with (the private tree keeps the same folders one level down), else that of code
const listLimitOf = (path) => {
  for (let at = 0; at !== -1; at = path.indexOf('/', at + 1)) { const limit = limitOf(at === 0 ? path : path.slice(at + 1)); if (limit !== null) return limit; }
  return CODE_LIMIT;
};
// What the walk of the tree does not look at: git's own folder and the Finder's litter of macOS, and what the .gitignore of this repository ignores, which the commands of the
// repository make and git never takes: node_modules (at any depth: npm run setup installs the server's packages in mcp/) and the folder sample/out at the top (npm run sample writes
// the sample database there). So a newcomer who has installed the packages and built the sample, and then scans, gets no false alarm. Nothing else is left out: a file anywhere else,
// whatever it is, has its place in the layout or is found. A line added to .gitignore is added here too, in the same change.
const IGNORED = new Set(['.git', 'node_modules', '.DS_Store']);
const IGNORED_FOLDERS = new Set(['sample/out']); // paths from the top of the tree, as .gitignore names them (sample/out/: that folder, and no other folder called out)

const treeOf = (files) => {
  const all = new Set(files), folders = new Set();
  for (const file of files) for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1)) folders.add(file.slice(0, at));
  return { has: (path) => all.has(path), hasFolder: (path) => folders.has(path) };
};

// -> {files: [path], problems: [{path, line?, column?, kind, match?}], namesChecked, tokensChecked, layoutChecked}. Every file of the tree under root (but .git, node_modules,
// .DS_Store and sample/out/: IGNORED above) is checked against the layout and, if it has a place, scanned. files: a list of paths under root to scan instead (a tree of the private repository before an export):
// only those are read, they are the tree that pointers must reach, and the layout is not asked for. names, tokens: as scanText; null skips that check, and the result says whether it ran.
export function scanTree(root, { names = null, tokens = null, files: listed = null } = {}) {
  const files = [], problems = [], toScan = [];
  if (listed) {
    for (const path of listed) {
      files.push(path);
      let st = null;
      try { st = lstatSync(join(root, path)); } catch { /* reported below */ }
      if (st?.isSymbolicLink()) problems.push({ path, kind: 'symbolic link' });
      else if (!st?.isFile()) problems.push({ path, kind: 'listed file not found' });
      else if (st.size > listLimitOf(path)) problems.push({ path, kind: 'file larger than its limit' });
      else toScan.push(path);
    }
  } else {
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (IGNORED.has(entry.name) || (entry.isDirectory() && IGNORED_FOLDERS.has(path))) continue; // a link in the place of a folder is not one: it is reported below
        const st = lstatSync(join(dir, entry.name));
        if (st.isDirectory()) { walk(join(dir, entry.name), path); continue; }
        files.push(path);
        const limit = limitOf(path);
        if (st.isSymbolicLink()) problems.push({ path, kind: 'symbolic link' });
        else if (limit === null) problems.push({ path, kind: 'file not in the layout' });
        else if (st.size > limit) problems.push({ path, kind: 'file larger than its limit' });
        else toScan.push(path);
      }
    };
    walk(root, '');
  }
  const tree = treeOf(files), scanned = new Set(toScan), { shown } = privacy(names, tokens);
  const ordered = [];
  for (const path of files) {
    for (const problem of problems) if (problem.path === path) ordered.push({ ...problem, path: shown(path) });
    if (scanned.has(path)) ordered.push(...scanText(path, readFileSync(join(root, path), 'utf8'), { names, tokens, tree }));
  }
  return { files, problems: ordered, namesChecked: names !== null, tokensChecked: tokens !== null, layoutChecked: !listed };
}

// ---- the lists that are kept outside the repository ---------------------------------------------------------------------------------------------------------------------------------------
const readJson = (from, file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${from}: cannot read a JSON list from ${file} (${e.code ?? e.name})`); }
};
const isNameList = (list) => Array.isArray(list) && list.every((name) => typeof name === 'string' && name.length > 0);

// -> the real names in a file (a JSON array of company names, or an object of kinds, each with its array of names), or null when no file is named. from: where the file was named.
export function loadNames(file, from = 'JC_SCAN_NAMES') {
  if (!file) return null;
  const names = readJson(from, file);
  const ok = isNameList(names) || (names !== null && typeof names === 'object' && !Array.isArray(names) && Object.entries(names).every(([kind, list]) => kind !== '' && isNameList(list)));
  if (!ok) throw new Error(`${from}: ${file} must hold a JSON array of names, or an object of kinds each with an array of names (no empty name: it would be found everywhere)`);
  return names;
}

// -> the operator's tokens in a file (a JSON array of {kind, pattern, flags?}: regular expressions), or null when no file is named
export function loadTokens(file, from = 'JC_SCAN_TOKENS') {
  if (!file) return null;
  const list = readJson(from, file);
  if (!Array.isArray(list)) throw new Error(`${from}: ${file} must hold a JSON array of {kind, pattern, flags?}`);
  for (const token of list) {
    const ok = token !== null && typeof token === 'object' && typeof token.kind === 'string' && token.kind !== '' && typeof token.pattern === 'string' && token.pattern !== '' && (token.flags === undefined || typeof token.flags === 'string');
    if (!ok) throw new Error(`${from}: every entry of ${file} must be {kind, pattern, flags?} with a kind, a pattern and, if any, flags as text`);
    try { new RegExp(token.pattern, flagsOf(token.flags)); } catch { throw new Error(`${from}: the pattern or the flags of the entry of kind ${JSON.stringify(token.kind)} in ${file} are not a regular expression`); }
  }
  return list;
}

// ---- the command ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
function main(argv, env) {
  // the token files: each --tokens, or else the paths in JC_SCAN_TOKENS (joined as in PATH); they make one list
  const options = { files: null, names: env.JC_SCAN_NAMES, tokens: null, summary: false }, positional = [];
  const from = { names: 'JC_SCAN_NAMES', tokens: 'JC_SCAN_TOKENS' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--summary') options.summary = true;
    else if (['--files', '--names', '--tokens'].includes(arg)) {
      if (i + 1 >= argv.length) throw new Error(`${arg}: a file is missing`);
      const key = arg.slice(2), value = argv[++i];
      if (key === 'tokens') options.tokens = [...(options.tokens ?? []), value];
      else options[key] = value;
      if (key in from) from[key] = arg;
    } else if (arg.startsWith('--')) throw new Error(`${arg}: no such option (--files, --names, --tokens, --summary)`);
    else positional.push(arg);
  }
  const root = positional[0] ?? dirname(dirname(fileURLToPath(import.meta.url)));
  const tokenFiles = options.tokens ?? (env.JC_SCAN_TOKENS ?? '').split(delimiter).filter(Boolean);
  const names = loadNames(options.names, from.names);
  const tokens = tokenFiles.length ? tokenFiles.flatMap((file) => loadTokens(file, from.tokens)) : null;
  let files = null;
  if (options.files) {
    try { files = readFileSync(options.files, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')); } catch (e) { throw new Error(`--files: cannot read ${options.files} (${e.code ?? e.name})`); }
  }
  if (tokens === null) console.error('scan: no list of the operator\'s tokens (--tokens or JC_SCAN_TOKENS): the ids and names of a deployment were not looked for (every other check ran)');
  if (names === null) console.error('scan: no list of real names (--names or JC_SCAN_NAMES): real company and person names were not looked for (every other check ran)');
  if (files) console.error(`scan: a list of ${files.length} file${files.length === 1 ? '' : 's'}: the layout was not asked for`);
  const result = scanTree(root, { names, tokens, files });
  const { problems } = result;
  if (!problems.length) {
    console.log(`scan: clean (${result.files.length} files${names === null ? '' : ', a list of names'}${tokens === null ? '' : `, ${tokens.length} tokens`})`);
    return 0;
  }
  const head = `NOT PUBLISHABLE (${result.files.length} files scanned, ${problems.length} findings)`;
  if (options.summary) {
    const byKind = new Map();
    for (const { kind, path } of problems) { if (!byKind.has(kind)) byKind.set(kind, { findings: 0, files: new Set() }); const k = byKind.get(kind); k.findings++; k.files.add(path); }
    const rows = [...byKind].sort((a, b) => b[1].findings - a[1].findings || (a[0] < b[0] ? -1 : 1));
    console.error(`${head}, by kind:\n${rows.map(([kind, { findings, files: inFiles }]) => `  ${kind}: ${findings} in ${inFiles.size} file${inFiles.size === 1 ? '' : 's'}`).join('\n')}`);
  } else {
    console.error(`${head}:\n${problems.map((p) => `  ${p.path}${p.line ? `:${p.line}:${p.column}${p.end ? `-${p.end}` : ''}` : ''}: ${p.kind}${p.match ? ` (${p.match})` : ''}`).join('\n')}`);
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let status;
  try { status = main(process.argv.slice(2), process.env); } catch (e) { console.error(`scan: ${e.message}`); status = 2; }
  process.exitCode = status;
}
