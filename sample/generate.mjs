#!/usr/bin/env node
// The generator of the sample data of jobContext: the 24 invented companies of companies.json and about 200 invented postings, written from the fragments of fragments/ by a seeded
// random choice. The same sources and the same seed always give the same files, byte for byte; generate.test.mjs holds the committed data/ to that.
//
//   node sample/generate.mjs            writes sample/data/ again from the sources
//   node sample/generate.mjs --check    exit 0 when data/ is what the sources make, 1 when it is not (it names the files that differ)
//
// Every posting is made from slots (the family of the job, its level, its place, the pay, the hours of overtime, remote work, the languages, the visa, the years of experience ...): the
// slots write the text, and the same slots are the fields of the posting, so that what a posting says and what its fields say cannot disagree and no model has to read the text again.
// What it writes (data/):
//   companies.jsonl      a company a line: hojin_bango, name, kana, name_en, employees, company_url, site_url, site_final_url, location (the registered address), head_office_prefecture,
//                        company_type ({tag, secondary}, or null for the one company that is not judged)
//   postings.jsonl       a posting a line, as a collector stores a page (the table jobs): id (法人番号-12 hex of the sha256 of the url, as mcp/ids.mjs makes it), hojin_bango, url, source,
//                        page_type, title, location, employment_type, date_posted, fetched_at, ai_restricted, json_ld, text
//   fields.jsonl         a posting a line, what is known of it (the table job_fields): url, hojin_bango, family (the job family of the sample, null for a list page; no column of the
//                        server), employment (the types it offers), place ({prefectures, scope, source, estimated}),
//                        extracted (the columns a model would have read, with the average overtime that the rules read; null for a posting the extraction does not read: a list page, a
//                        part-time-only posting and a posting of a site that bars AI crawlers)
//   company-facts.jsonl  the facts of a company by source, as company-facts.mjs describes them: {hojin_bango, source, as_of, updated, items}
//   tables.json          meta (the data are fictional), aliases, exclusions, valid_through, closed_text, flags
// rows.mjs reads them back as the rows that mcp/testdb.mjs insertFixture takes.
//
// Everything in it is fictional (README.md). The code is under the Apache License 2.0; companies.json, fragments/ and data/ under CC BY 4.0.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { JSIC_DIVISIONS, LEGAL_FORMS } from '../mcp/build-company-facts.mjs';
import { NAMES as PREFECTURE_NAMES, PREFECTURES } from '../mcp/prefectures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(HERE, 'data');
export const SEED = 'jobcontext-sample/1';
export const DATA_FILES = Object.freeze(['companies.jsonl', 'postings.jsonl', 'fields.jsonl', 'company-facts.jsonl', 'tables.json']);
// the days the postings were collected (fetched_at falls on one of them), and the days the facts were taken from their sources
export const COLLECTED = Object.freeze({ from: '2026-11-02', to: '2026-11-13' });
const GBIZ_AS_OF = '2026-10-09', SHOKUBA_AS_OF = '2026-10-07';

export const FAMILIES = Object.freeze(['software', 'it_support', 'sales', 'accounting', 'hr_admin', 'manufacturing', 'logistics', 'retail', 'construction', 'marketing']);
export const LEVELS = Object.freeze(['entry', 'junior', 'mid', 'senior', 'lead', 'newgrad', 'second', 'intern', 'parttime']);
const OFFICE_FAMILIES = new Set(['software', 'it_support', 'sales', 'accounting', 'hr_admin', 'marketing']);
const PLANT_FAMILIES = new Set(['manufacturing', 'logistics', 'construction']);
const FLAGS = new Set(['visa', 'authreq', 'contract', 'dispatch', 'mixed', 'closed', 'past', 'textplace', 'nopay']);
const LANGUAGE_LEVELS = { native: ['required', 'native'], business: ['required', 'business'], conv: ['required', 'conversational'], none: ['not_required', null], either: ['either', null] };
const REMOTE_FLAGS = new Set(['full', 'hybrid', 'onsite', 'none']);
export const REMOVAL_REASONS = Object.freeze(['robots_opt_out', 'company_request', 'gone_from_source', 'bot_blocked']);
const SPECIAL_PLACES = new Set(['none', 'remote', 'nationwide', 'all']);
// the order in which the pages that say they are closed take the four kinds of notice that mcp/valid-through.mjs reads
const CLOSED_KINDS = ['stopped', 'banner', 'button', 'filled'];
const CLOSED_NOTICE = { stopped: '現在募集停止中', banner: '募集は終了しました', button: '募集終了', filled: '充足のため募集終了' };

// ---- random numbers ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// sfc32 seeded from four FNV-1a hashes of the key. Every posting draws from a generator of its own (seed, company, place in the list of openings), so that adding an opening to one company
// changes no other posting. Only integer arithmetic and a division by 2^32: the same numbers on every machine.
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export function randomOf(key) {
  let a = fnv1a(`a|${key}`), b = fnv1a(`b|${key}`), c = fnv1a(`c|${key}`), d = fnv1a(`d|${key}`);
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  const random = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    shuffle: (list) => {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
      return out;
    },
  };
  return random;
}

// ---- the sources ------------------------------------------------------------------------------------------------------------------------------------------------------------------
export function loadSources(dir = HERE) {
  const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  return { companies: read('companies.json').companies, fragments: { ja: read('fragments/ja.json'), en: read('fragments/en.json') } };
}

// an opening of companies.json: "family level @office flags" (the file's "openings" says what each word means)
export function parseOpening(line) {
  const [family, ...words] = String(line).trim().split(/\s+/);
  if (family !== 'list' && !FAMILIES.includes(family)) throw new Error(`${line}: no such family ${family}`);
  const opening = { family, level: null, at: null, english: false, flags: {}, lang: {}, remote: null, removed: null };
  for (const word of words) {
    if (word.startsWith('@')) opening.at = word.slice(1);
    else if (LEVELS.includes(word) && opening.level === null) opening.level = word;
    else if (word === 'en') opening.english = true;
    else if (/^(?:ja|en):/.test(word)) {
      const [key, value] = word.split(':');
      if (!LANGUAGE_LEVELS[value]) throw new Error(`${line}: no such language level ${value}`);
      opening.lang[key] = value;
    } else if (word.startsWith('remote:')) {
      const value = word.slice('remote:'.length);
      if (!REMOTE_FLAGS.has(value)) throw new Error(`${line}: no such remote flag ${value}`);
      opening.remote = value;
    } else if (word.startsWith('removed:')) {
      const reason = word.slice('removed:'.length);
      if (!REMOVAL_REASONS.includes(reason)) throw new Error(`${line}: no such reason for a removal ${reason}`);
      opening.removed = reason;
    } else if (FLAGS.has(word)) opening.flags[word] = true;
    else throw new Error(`${line}: no such flag ${word}`);
  }
  if (family !== 'list' && opening.level === null) throw new Error(`${line}: no level`);
  if (opening.at === null) throw new Error(`${line}: no @office`);
  if (opening.lang.ja === 'either' || opening.lang.en === 'either') {
    if (opening.lang.ja !== 'either' || opening.lang.en !== 'either') throw new Error(`${line}: "Japanese or English" is said of both languages: ja:either en:either`);
  }
  return opening;
}

// ---- fragments ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const textOf = (item) => (typeof item === 'string' ? item : item.t);
const special = (item) => typeof item !== 'string' && Boolean(item.for || item.lv);
function fits(item, { tags, level }) {
  if (typeof item === 'string') return true;
  if (item.for && !item.for.some((tag) => tags.includes(tag))) return false;
  if (item.not && item.not.some((tag) => tags.includes(tag))) return false;
  if (item.lv && !item.lv.includes(level)) return false;
  return true;
}
// one item that fits the company and the level; one written for them (their tags, their level) more often than not
function pickOne(list, ctx, random, what) {
  const fit = (list ?? []).filter((item) => fits(item, ctx));
  if (!fit.length) throw new Error(`no fragment for ${what}`);
  const preferred = fit.filter(special);
  return textOf(random.chance(0.7) && preferred.length ? random.pick(preferred) : random.pick(fit));
}
// k items that fit: about half of them written for the company or the level, the rest general (more of the first when too few general ones fit)
function pickSome(list, ctx, random, k) {
  const fit = (list ?? []).filter((item) => fits(item, ctx));
  const preferred = random.shuffle(fit.filter(special));
  const plain = random.shuffle(fit.filter((item) => !special(item)));
  const half = Math.ceil(k / 2);
  return [...preferred.slice(0, half), ...plain, ...preferred.slice(half)].slice(0, k).map(textOf);
}
function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`no value for {${key}} in ${template}`);
    return String(values[key]);
  });
}

// ---- numbers and days ----------------------------------------------------------------------------------------------------------------------------------------------------------------
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// a count and its noun in English, singular for one: what the English fragments write as {days_en}, {hours_en} and {years_en} ("1 day", "3 days"). Japanese counters have no plural.
const counted = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const roundTo = (n, step) => Math.round(n / step) * step;
function addDays(day, days) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const prefectureOrder = (names) => PREFECTURE_NAMES.filter((name) => names.includes(name));
const englishPrefecture = (name) => PREFECTURES.find(([canonical]) => canonical === name)[1];
const shortName = (name) => name.replace(/株式会社|合同会社/g, '');
const jobId = (hojinBango, url) => `${hojinBango}-${createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 12)}`;

// ---- pay --------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// [period, low, high] in Tokyo, before the company's own factor: a year in yen, a month in yen, an hour in yen. One figure (low = high) is the starting pay of new graduates.
const PAY = {
  software: { entry: ['month', 230e3, 262e3], junior: ['month', 270e3, 340e3], mid: ['year', 5.2e6, 7.4e6], senior: ['year', 7.0e6, 9.8e6], lead: ['year', 9.0e6, 12.0e6], newgrad: ['month', 255e3, 255e3], second: ['month', 240e3, 285e3], intern: ['hour', 1500, 1700] },
  it_support: { entry: ['month', 225e3, 255e3], junior: ['month', 250e3, 310e3], mid: ['year', 4.6e6, 6.2e6] },
  sales: { entry: ['month', 225e3, 262e3], junior: ['month', 240e3, 300e3], mid: ['year', 4.4e6, 6.0e6], senior: ['year', 6.2e6, 8.6e6], newgrad: ['month', 245e3, 245e3] },
  accounting: { entry: ['month', 210e3, 240e3], junior: ['month', 230e3, 290e3], mid: ['year', 4.5e6, 6.2e6], senior: ['year', 6.2e6, 8.4e6] },
  hr_admin: { junior: ['month', 225e3, 280e3], mid: ['year', 4.3e6, 5.9e6] },
  manufacturing: { entry: ['month', 210e3, 245e3], junior: ['month', 225e3, 285e3], mid: ['month', 270e3, 360e3], senior: ['year', 5.2e6, 6.8e6], newgrad: ['month', 235e3, 235e3], parttime: ['hour', 1200, 1320] },
  logistics: { entry: ['month', 215e3, 250e3], junior: ['month', 235e3, 290e3], mid: ['month', 280e3, 340e3], senior: ['year', 5.0e6, 6.5e6], parttime: ['hour', 1220, 1360] },
  retail: { entry: ['month', 205e3, 235e3], junior: ['month', 215e3, 265e3], mid: ['month', 270e3, 340e3], second: ['month', 215e3, 245e3], newgrad: ['month', 230e3, 230e3], parttime: ['hour', 1180, 1300] },
  construction: { entry: ['month', 230e3, 265e3], junior: ['month', 260e3, 330e3], mid: ['year', 4.8e6, 6.6e6], senior: ['year', 6.6e6, 8.8e6], newgrad: ['month', 250e3, 250e3] },
  marketing: { junior: ['month', 250e3, 310e3], mid: ['year', 4.8e6, 6.8e6], senior: ['year', 7.0e6, 9.5e6] },
};
const DISPATCH_PAY = { accounting: ['hour', 1550, 1750], logistics: ['hour', 1350, 1480] };
const REGION = { 東京都: 1, 神奈川県: 1, 埼玉県: 0.97, 大阪府: 0.96, 愛知県: 0.96, 京都府: 0.94, 福岡県: 0.93, 宮城県: 0.93, 広島県: 0.93, 静岡県: 0.93, 北海道: 0.91, 新潟県: 0.91 };
// no hourly pay below these (above the minimum wages of the prefectures)
const HOURLY_FLOOR = { 東京都: 1300, 神奈川県: 1300, 大阪府: 1250, 愛知県: 1220, 埼玉県: 1220, 京都府: 1200, 静岡県: 1170, 広島県: 1170, 福岡県: 1150, 北海道: 1150, 宮城県: 1130, 新潟県: 1130 };

function payOf(company, opening, prefecture, random) {
  if (opening.flags.nopay) return { period: 'unspecified', min: null, max: null };
  const slot = opening.flags.dispatch ? DISPATCH_PAY[opening.family] : PAY[opening.family]?.[opening.level];
  if (!slot) throw new Error(`no pay for ${opening.family} ${opening.level}`);
  const [period, low, high] = slot;
  const factor = company.pay * REGION[prefecture] * (1 + (random.next() - 0.5) * 0.08);
  const step = { year: 100_000, month: 1_000, hour: 10 }[period];
  let min = roundTo(low * factor, step), max = roundTo(high * factor, step);
  if (period === 'hour') {
    const floor = HOURLY_FLOOR[prefecture];
    if (min < floor) { max += floor - min; min = floor; }
  }
  if (low === high) return { period, min, max: min };
  if (max <= min) max = min + step;
  if (opening.level !== 'parttime' && period !== 'hour' && random.chance(0.12)) return { period, min, max: null }; // "… or more"
  return { period, min, max };
}

// ---- the posting --------------------------------------------------------------------------------------------------------------------------------------------------------------------
function employmentOf(opening) {
  if (opening.level === 'parttime') return ['part_time'];
  if (opening.level === 'intern') return ['intern'];
  if (opening.flags.dispatch) return ['dispatch'];
  if (opening.flags.contract) return ['contract'];
  if (opening.flags.mixed) return ['regular', 'part_time'];
  return ['regular'];
}
const employmentKey = (types) => (types.length === 2 ? 'mixed' : types[0]);
const JSON_LD_TYPE = { regular: 'FULL_TIME', contract: 'CONTRACTOR', part_time: 'PART_TIME', dispatch: 'TEMPORARY', intern: 'INTERN' };

function experienceOf(level, random) {
  switch (level) {
    case 'entry': case 'second': return { years: 0, demand: 'open' };
    case 'newgrad': case 'intern': return { years: null, demand: level };
    case 'parttime': return random.chance(0.7) ? { years: 0, demand: 'open' } : { years: null, demand: 'none' };
    case 'junior': { const x = random.next(); return x < 0.55 ? { years: random.int(1, 2), demand: 'years' } : x < 0.8 ? { years: null, demand: 'asks' } : { years: null, demand: 'none' }; }
    case 'mid': { const x = random.next(); return x < 0.7 ? { years: random.pick([2, 3, 3, 3, 4]), demand: 'years' } : x < 0.92 ? { years: null, demand: 'asks' } : { years: null, demand: 'none' }; }
    case 'senior': return random.chance(0.85) ? { years: random.pick([5, 5, 6]), demand: 'years' } : { years: null, demand: 'asks' };
    case 'lead': return { years: random.pick([7, 8]), demand: 'years' };
    default: throw new Error(`no experience for level ${level}`);
  }
}

function engagementOf(company, family) {
  const tag = company.type?.tag ?? null;
  if (family === 'software') return tag === 'staffing' ? 'client_site' : tag === 'si_contract' ? 'client_project' : 'in_house';
  if (family === 'it_support') return tag === 'staffing' ? 'client_site' : 'in_house';
  return 'unspecified';
}

function remoteOf(company, opening, random) {
  if (opening.at === 'remote') return { remote: 'full', days: null };
  const flag = opening.remote;
  if (flag === 'hybrid') return { remote: 'hybrid', days: random.int(1, 3) };
  if (flag === 'onsite') return { remote: 'onsite', days: null };
  if (flag === 'none') return { remote: 'unspecified', days: null };
  if (flag === 'full') throw new Error(`${company.key}: a fully remote opening is @remote`);
  if (opening.flags.dispatch) return { remote: 'unspecified', days: null }; // a temp works where the client works: the agency says nothing of it
  if (!OFFICE_FAMILIES.has(opening.family) || opening.level === 'parttime') {
    return random.chance(0.15) ? { remote: 'onsite', days: null } : { remote: 'unspecified', days: null };
  }
  const x = random.next();
  switch (company.remote) {
    case 'full': return { remote: 'hybrid', days: random.int(1, 2) };
    case 'hybrid': return x < 0.7 ? { remote: 'hybrid', days: random.int(1, 3) } : x < 0.85 ? { remote: 'onsite', days: null } : { remote: 'unspecified', days: null };
    case 'onsite': return x < 0.6 ? { remote: 'onsite', days: null } : { remote: 'unspecified', days: null };
    case 'none': return x < 0.5 ? { remote: 'unspecified', days: null } : x < 0.8 ? { remote: 'onsite', days: null } : { remote: 'hybrid', days: random.int(3, 4) };
    default: throw new Error(`${company.key}: no such remote policy ${company.remote}`);
  }
}

// the average overtime a posting states (what the rules of the operator's pipeline read from a real posting; they are not in this repository): {hours, scope} or null
const OVERTIME = { software: [8, 25], it_support: [8, 20], sales: [12, 30], accounting: [10, 25], hr_admin: [5, 18], manufacturing: [10, 25], logistics: [15, 35], retail: [5, 15], construction: [20, 40], marketing: [8, 22] };
function overtimeOf(company, opening, random) {
  if (opening.level === 'parttime' || opening.level === 'intern') return random.chance(0.4) ? { hours: 0, scope: null } : null;
  const [low, high] = OVERTIME[opening.family];
  const x = random.next();
  if (x < 0.55) return { hours: random.int(low, high), scope: null };
  if (x < 0.63) return { hours: 0, scope: null };
  if (x < 0.7 && company.facts?.overtime_hours != null) return { hours: Math.round(company.facts.overtime_hours), scope: 'company' };
  return null;
}

// the fixed overtime that the pay includes: {hours, amount} (hours 0: the posting says there is none) or null
function fixedOvertimeOf(opening, employment, pay, random) {
  if (!(employment.includes('regular') || employment.includes('contract')) || !['month', 'year'].includes(pay.period) || opening.level === 'newgrad') return null;
  const x = random.next();
  if (x < 0.25) {
    const hours = random.pick([10, 20, 20, 30, 40]);
    const monthly = pay.period === 'month' ? pay.min : pay.min / 12;
    return { hours, amount: roundTo((monthly / 160) * 1.25 * hours, 100) };
  }
  return x < 0.35 ? { hours: 0, amount: null } : null;
}

// where a posting is: {kind: office | all | none | remote | nationwide, offices, prefectures}
function placeOf(company, at) {
  if (at === 'all') { const offices = Object.values(company.offices); return { kind: 'all', offices, prefectures: prefectureOrder(offices.map((o) => o.prefecture)) }; }
  if (SPECIAL_PLACES.has(at)) return { kind: at, offices: [], prefectures: [] };
  const office = company.offices[at];
  if (!office) throw new Error(`${company.key}: no office ${at}`);
  return { kind: 'office', offices: [office], prefectures: [office.prefecture] };
}
const cityLabel = (office) => (office.city.includes('市') ? office.city.split('市')[0] : office.city.includes('郡') ? office.city.replace(/^.*郡/, '').replace(/町$/, '') : office.prefecture.replace(/[都府県]$/, ''));

function urlOf(company, opening, index, random) {
  const n = String(index + 1).padStart(2, '0');
  const slug = `${opening.family.replace('_', '-')}-${opening.at}-${n}`;
  switch (company.source) {
    case 'html': return `${company.site}recruit/${slug}.html`;
    case 'json_ld': return `${company.site}careers/${slug}/`;
    case 'quorel': return `https://quorel.example/${company.key}/positions/${random.int(10000, 99999)}`;
    case 'mintobi': return `https://mintobi.example/c/${company.key}/job/${random.int(1000, 9999)}`;
    default: throw new Error(`${company.key}: no such source ${company.source}`);
  }
}

function makePosting({ company, opening, index, seed, fragments, closedKind }) {
  const random = randomOf(`${seed}|${company.key}|${index}`);
  const lang = opening.english ? 'en' : 'ja';
  const F = fragments[lang], C = F.common;
  const family = F.families[opening.family];
  if (!family) throw new Error(`${company.key}: no ${lang} fragments for ${opening.family}`);
  if (lang === 'en' && (!opening.lang.ja || !opening.lang.en)) throw new Error(`${company.key}: an English posting says which languages it asks for (ja:… en:…)`);
  if (lang === 'en' && closedKind) throw new Error(`${company.key}: the notices of a closed page are Japanese`);
  const level = opening.level;
  const ctx = { tags: company.tags, level };
  const what = `${company.key} ${opening.family} ${level} (${lang})`;
  const head = company.offices[company.head_office];

  const employment = employmentOf(opening);
  const partTimeOnly = employment.length === 1 && employment[0] === 'part_time';
  const restricted = company.restricted === true;
  const processed = !restricted && !partTimeOnly; // what the extraction reads: not part-time only, not of a site that bars AI crawlers
  const place = placeOf(company, opening.at);
  const office = place.offices[0] ?? null;
  if (lang === 'en' && place.kind === 'office' && !office.en) throw new Error(`${what}: the office has no English name`);
  if (lang === 'en' && ['all', 'none', 'nationwide'].includes(place.kind)) throw new Error(`${what}: no English text for @${place.kind}`);
  const pay = payOf(company, opening, office?.prefecture ?? head.prefecture, random);
  const fixed = fixedOvertimeOf(opening, employment, pay, random);
  const overtime = overtimeOf(company, opening, random);
  const remote = remoteOf(company, opening, random);
  if (remote.remote === 'full' && place.kind !== 'remote') throw new Error(`${what}: fully remote and an office`);
  const experience = experienceOf(level, random);
  if (lang === 'en' && experience.demand === 'open') throw new Error(`${what}: no English line says that no experience is needed`);
  const engagement = engagementOf(company, opening.family);
  const ja = LANGUAGE_LEVELS[opening.lang.ja] ?? ['unspecified', null];
  const en = LANGUAGE_LEVELS[opening.lang.en] ?? ['unspecified', null];
  const workAuth = opening.flags.visa ? 'visa_provided' : opening.flags.authreq ? 'existing_required' : 'unspecified';

  // the title: a company with offices in more than one city adds the city to some of them, after the job (unless the title ends in a bracket of its own)
  let title = pickOne(family.titles[level], ctx, random, `the title of ${what}`);
  if (opening.flags.dispatch && !title.includes('派遣')) title = `${title}（派遣）`;
  const listedTitle = title;
  if (lang === 'ja' && place.kind === 'office' && Object.keys(company.offices).length > 1 && !['newgrad', 'intern'].includes(level) && !title.endsWith('）') && random.chance(0.5)) title = `${title}（${cityLabel(office)}）`;

  // the days
  const fetchedDay = addDays(COLLECTED.from, random.int(0, daysBetween(COLLECTED.from, COLLECTED.to)));
  const fetchedAt = `${fetchedDay}T${String(random.int(0, 11)).padStart(2, '0')}:${String(random.int(0, 59)).padStart(2, '0')}:${String(random.int(0, 59)).padStart(2, '0')}.000Z`;
  let datePosted = company.source === 'html' ? null : addDays(fetchedDay, -random.int(3, 120));
  let validThrough = null;
  if (opening.flags.past) {
    datePosted = addDays(fetchedDay, -random.int(80, 130));
    validThrough = addDays(datePosted, random.int(40, 60));
  }

  // the place as the page and the extraction write it
  const prefecture = office?.prefecture ?? null;
  let workLocation = null, placeLines;
  if (lang === 'en') {
    if (place.kind === 'office') {
      workLocation = `${office.en.city}, ${englishPrefecture(prefecture)}`;
      placeLines = [fill(C.place.office, { label: office.en.label, city: office.en.city, pref: englishPrefecture(prefecture) }), fill(C.place.station, { minutes: random.int(3, 12) })];
    } else placeLines = [C.place.remote];
  } else if (place.kind === 'office' && opening.flags.dispatch) { // the work is at a client of the agency: the area, not the agency's own address
    workLocation = `${prefecture}${office.city}`;
    placeLines = [fill(C.place.dispatch, { place: workLocation })];
  } else if (place.kind === 'office') {
    workLocation = `${prefecture}${office.city}`;
    placeLines = [`${prefecture}${office.city}${office.street}（${office.label}）`, PLANT_FAMILIES.has(opening.family) ? C.place.car : fill(C.place.station, { minutes: random.int(3, 12) })];
  } else if (place.kind === 'all') {
    workLocation = place.offices.map((o) => `${o.prefecture}${o.city}`).join('、');
    placeLines = [fill(C.place.all, { places: workLocation })];
  } else if (place.kind === 'nationwide') {
    workLocation = '全国';
    placeLines = [C.place.nationwide];
  } else placeLines = [C.place[place.kind]];
  if (opening.flags.textplace) {
    if (place.kind !== 'office' || !processed) throw new Error(`${what}: textplace is for a processed posting at an office`);
    workLocation = null;
  }
  const remoteLine = remote.remote === 'full' ? pickOne(C.remote.full, ctx, random, 'remote')
    : remote.remote === 'hybrid' ? fill(pickOne(C.remote.hybrid, ctx, random, 'remote'), { days: remote.days, days_en: counted(remote.days, 'day') })
      : remote.remote === 'onsite' ? fill(pickOne(C.remote.onsite, ctx, random, 'remote'), { label: lang === 'ja' ? office?.label ?? '事業所' : '' })
        : null;
  if (remoteLine) placeLines.push(remoteLine);

  // the requirements
  const years = experience.years;
  const musts = [];
  switch (experience.demand) {
    case 'years': musts.push(fill(pickOne(family.years, ctx, random, `years of ${what}`), { years, years_en: counted(years, 'year') }), ...pickSome(family.skills, ctx, random, random.int(1, 2))); break;
    case 'asks': musts.push(pickOne(family.asks, ctx, random, `asks of ${what}`), ...pickSome(family.skills, ctx, random, 1)); break;
    case 'none': musts.push(...pickSome(family.skills, ctx, random, 2)); break;
    case 'open': musts.push(pickOne(family.open, ctx, random, `open of ${what}`), ...pickSome(family.skills, ctx, random, 1)); break;
    case 'newgrad': musts.push(pickOne(C.graduation, ctx, random, 'graduation'), ...pickSome(family.skills, ctx, random, 1)); break;
    case 'intern': musts.push(pickOne(C.student, ctx, random, 'student'), ...pickSome(family.skills, ctx, random, 1)); break;
    default: throw new Error(`no demand ${experience.demand}`);
  }
  if (opening.lang.ja === 'either') musts.push(C.language.ja.either);
  else {
    if (opening.lang.ja) musts.push(C.language.ja[opening.lang.ja]);
    if (opening.lang.en) musts.push(C.language.en[opening.lang.en]);
  }
  if (opening.flags.authreq) musts.push(C.authreq);
  const wants = pickSome(family.wants, ctx, random, ['parttime', 'intern', 'entry'].includes(level) ? random.int(0, 1) : random.int(1, 2));

  // what the job is
  const summary = pickSome(family.summary, ctx, random, 2);
  const engagementLine = engagement === 'unspecified' ? null
    : pickOne(engagement === 'in_house' ? (opening.family === 'it_support' ? C.engagement.in_house_it : C.engagement.in_house) : C.engagement[engagement], ctx, random, 'engagement');
  const duties = pickSome(family.duties, ctx, random, random.int(3, 4));

  // pay, hours, holidays, benefits, the steps
  const payLine = payText(lang, pay, C);
  const fixedLine = fixed === null ? null : fixed.hours === 0 ? C.pay.fixed.zero : fill(C.pay.fixed[pay.period], { hours: fixed.hours, hours_en: counted(fixed.hours, 'hour'), amount: grouped(fixed.amount) });
  const payNote = pay.period !== 'unspecified' && level !== 'intern' && random.chance(0.6) ?fill(pickOne(C.pay.note, ctx, random, 'pay note'), { bonus: (random.int(30, 45) / 10).toFixed(1) }) : null;
  const hotel = company.tags.includes('hotel');
  const hoursKind = level === 'parttime' ? 'parttime' : opening.flags.dispatch ? 'dispatch' : level === 'intern' ? 'intern'
    : OFFICE_FAMILIES.has(opening.family) ? company.hours : { manufacturing: 'factory', logistics: 'logistics', retail: hotel ? 'hotel' : 'store', construction: 'site' }[opening.family];
  const hoursLine = pickOne(C.hours[hoursKind], ctx, random, `hours ${hoursKind}`);
  const overtimeLine = overtime === null ? null
    : overtime.hours === 0 ? pickOne(C.overtime.zero, ctx, random, 'overtime') : fill(pickOne(overtime.scope === 'company' ? C.overtime.company : C.overtime.hours, ctx, random, 'overtime'), { hours: overtime.hours, hours_en: counted(overtime.hours, 'hour') });
  const holidayKind = level === 'parttime' ? 'parttime' : { factory: 'factory', logistics: 'shift', store: 'shift', hotel: 'shift', site: 'site' }[hoursKind] ?? 'office';
  const holidayDays = { office: [120, 128], factory: [115, 121], shift: [105, 112], site: [105, 115], parttime: [0, 0] }[holidayKind];
  const holidayLines = [fill(pickOne(C.holidays[holidayKind], ctx, random, `holidays ${holidayKind}`), { days: random.int(...holidayDays) }), ...(level === 'parttime' ? [] : [pickOne(C.leave, ctx, random, 'leave')])];
  // the benefits that fit the posting; a temp of an agency has the agency's benefits only, not those of the staff of its own offices
  const when = new Set(['all', ...company.tags]);
  if (remote.remote !== 'full') when.add('commute');
  if (opening.flags.dispatch) when.add('dispatch');
  else {
    if (employment.includes('regular') || employment.includes('contract')) when.add('regular');
    if (OFFICE_FAMILIES.has(opening.family) && level !== 'intern') when.add('office');
    if (opening.family === 'software' || opening.family === 'it_support') when.add('it');
    if (PLANT_FAMILIES.has(opening.family)) when.add('plant');
    if (opening.family === 'retail') when.add(hotel ? 'hotel' : 'store');
    if (remote.remote === 'full' || remote.remote === 'hybrid') when.add('wfh');
    if (employment.includes('part_time')) when.add('parttime');
  }
  if (opening.flags.visa) when.add('visa');
  const fitting = C.benefits.filter((b) => b.when.some((w) => when.has(w)));
  const chosen = new Set(random.shuffle(fitting).slice(0, random.int(3, 5)));
  const benefits = fitting.filter((b) => chosen.has(b)).map((b) => fill(b.t, { commute: grouped(random.pick([30000, 50000])), books: random.pick([5, 10]), books_yen: grouped(random.pick([50000, 100000])), wfh: random.pick([150, 200, 300]), lunch: random.pick([250, 300, 350]) }));
  if (opening.flags.visa) benefits.push(C.visa);
  const processKind = lang === 'en' ? (level === 'intern' ? 'intern' : hotel && opening.family === 'retail' ? 'hotel' : 'regular')
    : level === 'newgrad' ? 'newgrad' : level === 'intern' ? 'intern' : level === 'parttime' ? 'parttime' : opening.flags.dispatch ? 'dispatch' : 'regular';
  const processes = C.process[processKind];
  const processLine = lang === 'en' && processKind === 'regular' ? processes[opening.family === 'software' || opening.family === 'it_support' ? 0 : 1] : pickOne(processes, ctx, random, 'process');
  const employmentLine = pickOne(C.employment[employmentKey(employment)], ctx, random, `employment ${employmentKey(employment)}`);
  const intro = company[lang === 'ja' ? 'intro' : 'intro_en'];
  const introLines = random.chance(0.5) ? intro : intro.slice(0, 1);

  const sections = { introLines, summary, engagementLine, duties, musts, wants, employmentLine, payLine, fixedLine, payNote, placeLines, hoursLine, overtimeLine, holidayLines, benefits, processLine };
  const headings = C.headings[company.style];
  if (lang === 'ja' && !headings) throw new Error(`${company.key}: no such style ${company.style}`);
  const text = lang === 'ja' ? textJa(title, headings, sections, closedKind, C) : textEn(title, C.headings, sections);

  const url = urlOf(company, opening, index, random);
  const rawEmployment = company.source === 'html' ? null : company.source === 'json_ld' ? employment.map((t) => JSON_LD_TYPE[t]).join(', ') : employmentLine;
  const sourceLocation = company.source === 'html' ? null : workLocation ?? (place.kind === 'office' ? `${prefecture}${office.city}` : null);
  // the page's JobPosting, without the @context line: every address in the sample is on a reserved domain
  const jsonLd = company.source === 'json_ld' || validThrough !== null ? JSON.stringify({
    '@type': 'JobPosting', title, datePosted,
    ...(validThrough ? { validThrough: `${validThrough}T23:59:59+09:00` } : {}),
    employmentType: employment.length === 1 ? JSON_LD_TYPE[employment[0]] : employment.map((t) => JSON_LD_TYPE[t]),
    hiringOrganization: { '@type': 'Organization', name: company.name, sameAs: company.site },
    ...(place.kind === 'remote' ? { jobLocationType: 'TELECOMMUTE' } : {}),
    ...(place.offices.length ? { jobLocation: place.offices.map((o) => ({ '@type': 'Place', address: { '@type': 'PostalAddress', addressRegion: o.prefecture, addressLocality: o.city, addressCountry: 'JP' } })) } : {}),
  }) : null;

  const placeRow = !processed
    ? { prefectures: place.prefectures, scope: [], source: place.prefectures.length ? (sourceLocation ? 'location' : 'text') : null, estimated: place.prefectures.length ? null : head.prefecture }
    : place.kind === 'office' || place.kind === 'all' ? { prefectures: place.prefectures, scope: [], source: opening.flags.textplace ? 'text' : 'work_location', estimated: null }
      : place.kind === 'nationwide' ? { prefectures: [], scope: ['nationwide'], source: 'work_location', estimated: null }
        : place.kind === 'remote' ? { prefectures: [], scope: ['remote'], source: null, estimated: null }
          : { prefectures: [], scope: [], source: null, estimated: head.prefecture };
  const extracted = !processed ? null : {
    salary_min_jpy: pay.min, salary_max_jpy: pay.max, salary_period: pay.period, fixed_overtime_hours: fixed?.hours ?? null,
    ja_requirement: ja[0], ja_level: ja[1], en_requirement: en[0], en_level: en[1], work_auth: workAuth, work_location: workLocation,
    remote: remote.remote, onsite_days_per_week: remote.days, required_experience_years: years, engagement,
    monthly_overtime_hours: overtime?.hours ?? null, monthly_overtime_scope: overtime?.scope ?? null,
  };
  // the flags as mcp/flags.mjs works them out: who the title is aimed at, and whether a posting that states no years asks for experience in its text
  const newGrad = lang === 'en' ? null : { newgrad: 'new_grad', second: 'second_new_grad', intern: 'internship' }[level] ?? null;
  const asks = lang === 'ja' && newGrad === null && (processed ? years === null && experience.demand === 'asks' : ['years', 'asks'].includes(experience.demand));
  const hojin = company.hojin_bango;
  return {
    index,
    posting: { id: jobId(hojin, url), hojin_bango: hojin, url, source: company.source, page_type: 'jd', title, location: sourceLocation, employment_type: rawEmployment, date_posted: datePosted, fetched_at: fetchedAt, ai_restricted: restricted ? 1 : 0, json_ld: jsonLd, text },
    fields: { url, hojin_bango: hojin, family: opening.family, employment, place: placeRow, extracted },
    flag: newGrad || asks ? { hojin_bango: hojin, final_url: url, new_grad: newGrad, asks_experience: asks ? 1 : null } : null,
    exclusion: opening.removed ? { hojin_bango: hojin, final_url: url, reason: opening.removed } : null,
    validThrough: validThrough ? { hojin_bango: hojin, final_url: url, valid_through: validThrough } : null,
    closed: closedKind ? { hojin_bango: hojin, final_url: url, notice: CLOSED_NOTICE[closedKind] } : null,
    listed: opening.removed || closedKind || opening.flags.past ? null : { title: listedTitle, employment, place: place.kind === 'office' ? office.city : place.kind === 'all' ? '各拠点' : place.kind === 'remote' ? 'フルリモート' : place.kind === 'nationwide' ? '全国' : '配属先は研修後に決定' },
  };
}

function payText(lang, pay, C) {
  if (pay.period === 'unspecified') return C.pay.none;
  const { period, min, max } = pay;
  if (lang === 'en') {
    const per = { year: 'a year', month: 'a month', hour: 'an hour' }[period];
    if (max === null) return `From JPY ${grouped(min)} ${per}`;
    return min === max ? `JPY ${grouped(min)} ${per}` : `JPY ${grouped(min)} to ${grouped(max)} ${per}`;
  }
  const word = { year: '年収', month: '月給', hour: '時給' }[period];
  const yen = (n) => (period === 'year' ? `${n / 10_000}万円` : `${grouped(n)}円`);
  if (max === null) return `${word} ${yen(min)}以上`;
  return min === max ? `${word} ${yen(min)}` : `${word} ${yen(min)}〜${yen(max)}`;
}

function textJa(title, h, s, closedKind, C) {
  const lines = [title];
  if (closedKind && closedKind !== 'button') lines.push(C.closed[closedKind]);
  // a sentence a line, as many pages are written: a paragraph is the company's sentences one under the other
  lines.push(...s.introLines, '', h.duties, ...s.summary, ...(s.engagementLine ? [s.engagementLine] : []), ...s.duties.map((d) => `・${d}`), '');
  lines.push(h.musts, ...s.musts.map((m) => `・${m}`), '');
  if (s.wants.length) lines.push(h.wants, ...s.wants.map((w) => `・${w}`), '');
  lines.push(h.employment, s.employmentLine, '');
  lines.push(h.pay, s.payLine, ...(s.fixedLine ? [s.fixedLine] : []), ...(s.payNote ? [s.payNote] : []), '');
  lines.push(h.place, ...s.placeLines, '');
  lines.push(h.hours, s.hoursLine, ...(s.overtimeLine ? [s.overtimeLine] : []), '');
  lines.push(h.holidays, ...s.holidayLines, '');
  lines.push(h.benefits, ...s.benefits.map((b) => `・${b}`), '');
  lines.push(h.process, s.processLine);
  if (closedKind === 'button') lines.push('', C.closed.button);
  return `${lines.join('\n')}\n`;
}

function textEn(title, h, s) {
  const lines = [title, s.introLines.join(' '), '', h.about, [...s.summary, ...(s.engagementLine ? [s.engagementLine] : [])].join(' '), '', h.duties, ...s.duties.map((d) => `- ${d}`), ''];
  lines.push(h.musts, ...s.musts.map((m) => `- ${m}`), '');
  if (s.wants.length) lines.push(h.wants, ...s.wants.map((w) => `- ${w}`), '');
  lines.push(h.pay, s.payLine, ...(s.fixedLine ? [s.fixedLine] : []), ...(s.payNote ? [s.payNote] : []), '');
  lines.push(h.place, ...s.placeLines, '');
  lines.push(h.hours, s.hoursLine, ...(s.overtimeLine ? [s.overtimeLine] : []), '');
  lines.push(h.employment, s.employmentLine, '');
  lines.push(h.holidays, s.holidayLines.join(' '), '');
  lines.push(h.benefits, ...s.benefits.map((b) => `- ${b}`), '');
  lines.push(h.process, s.processLine);
  return `${lines.join('\n')}\n`;
}

// a careers page that lists the company's open positions (page_type jd_list): no posting, no extracted fields, the types it names are what it offers
function makeListPage({ company, index, seed, fragments, listed }) {
  const random = randomOf(`${seed}|${company.key}|${index}`);
  const C = fragments.ja.common;
  const ctx = { tags: company.tags, level: null };
  const short = shortName(company.name);
  const items = listed.slice(0, 8);
  if (items.length < 2) throw new Error(`${company.key}: a list page lists at least two openings`);
  const order = ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other'];
  const title = fill(pickOne(C.list.titles, ctx, random, 'list title'), { short });
  // the openings under a line of their employment type (【正社員】, 【パート・アルバイト】 ...), one a line with its place; an opening that offers two types is under both
  const employment = order.filter((t) => items.some((i) => i.employment.includes(t)));
  const groups = employment.flatMap((type) => [`【${C.type_label[type]}】`, ...items.filter((i) => i.employment.includes(type)).map((i) => `${i.title}／${i.place}`), '']);
  const text = [title, fill(pickOne(C.list.lead, ctx, random, 'list lead'), { short }), '', ...groups, pickOne(C.list.closing, ctx, random, 'list closing')].join('\n');
  const head = company.offices[company.head_office];
  const fetchedDay = addDays(COLLECTED.from, random.int(0, daysBetween(COLLECTED.from, COLLECTED.to)));
  const url = company.careers;
  return {
    index,
    posting: { id: jobId(company.hojin_bango, url), hojin_bango: company.hojin_bango, url, source: company.source, page_type: 'jd_list', title, location: null, employment_type: null, date_posted: null, fetched_at: `${fetchedDay}T${String(random.int(0, 11)).padStart(2, '0')}:${String(random.int(0, 59)).padStart(2, '0')}:${String(random.int(0, 59)).padStart(2, '0')}.000Z`, ai_restricted: company.restricted === true ? 1 : 0, json_ld: null, text: `${text}\n` },
    fields: { url, hojin_bango: company.hojin_bango, family: null, employment, place: { prefectures: [], scope: [], source: null, estimated: head.prefecture }, extracted: null },
    flag: null, exclusion: null, validThrough: null, closed: null, listed: null,
  };
}

// ---- the companies and their facts ----------------------------------------------------------------------------------------------------------------------------------------------------
const share = (part, whole) => Math.round((part / whole) * 1000) / 10;
const siteLabel = (url) => new URL(url).hostname.replace(/^www\./, '').split('.')[0];

function companyRow(c) {
  const head = c.offices[c.head_office];
  return {
    hojin_bango: c.hojin_bango, name: c.name, kana: c.kana, name_en: c.name_en, employees: c.employees, company_url: c.site, site_url: c.careers, site_final_url: c.careers,
    location: `${head.prefecture}${head.city}${head.street}`, head_office_prefecture: head.prefecture, company_type: c.type,
  };
}

function factRows(c) {
  const head = c.offices[c.head_office];
  const basic = {
    employees: { total: c.employees },
    ...(c.employees_by_sex ? { employees_by_sex: { men: c.employees_by_sex.men, women: c.employees_by_sex.women } } : {}),
    capital: { yen: c.capital_yen },
    established: { date: c.established },
    ...(Number.isInteger(c.founded) ? { founded: { year: c.founded } } : {}),
    industry: { codes: [c.industry], names: [JSIC_DIVISIONS[c.industry]] },
    legal_form: { code: c.legal_form, name: LEGAL_FORMS[c.legal_form] },
    name_kana: { text: c.kana },
    ...(c.name_en ? { name_en: { text: c.name_en } } : {}),
    address: { text: `${head.prefecture}${head.city}${head.street}` },
    business_summary: { text: c.summary },
  };
  const rows = [{ hojin_bango: c.hojin_bango, source: 'gbiz_basic', as_of: GBIZ_AS_OF, updated: c.gbiz_updated, items: basic }];
  const f = c.facts;
  const group = ([women, total]) => ({ percent: share(women, total), women, total });
  if (f?.block === 'gbiz_workplace') {
    rows.push({
      hojin_bango: c.hojin_bango, source: 'gbiz_workplace', as_of: GBIZ_AS_OF, updated: f.updated, items: {
        tenure: [{ scope: '正社員', all: f.tenure_years }], overtime_scheduled: [{ hours: f.overtime_hours }], women_share: [{ scope: '正社員', percent: f.women_percent }],
        women_managers: group(f.women_managers), women_officers: group(f.women_officers), average_age: { years: f.average_age },
      },
    });
  }
  if (c.certifications.length) {
    const certifications = [...c.certifications].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).map((e) => ({ name: e.name, date: e.date, department: e.department, category: e.category }));
    rows.push({ hojin_bango: c.hojin_bango, source: 'gbiz_certification', as_of: GBIZ_AS_OF, updated: c.gbiz_updated, items: { certifications } });
  }
  if (f?.block === 'shokuba') {
    rows.push({
      hojin_bango: c.hojin_bango, source: 'shokuba', as_of: SHOKUBA_AS_OF, updated: f.updated, items: {
        tenure: [{ scope: '正社員', all: f.tenure_years }],
        overtime: [{ scope: '全労働者', hours: f.overtime_hours, basis: '時間外と休日の労働（いずれも法定）' }],
        paid_leave: [{ scope: '全体', percent: f.paid_leave_percent }, ...(f.paid_leave_days ? [{ scope: '正社員', days: f.paid_leave_days }] : [])],
        women_share: [{ scope: '全体', percent: f.women_percent }],
        women_managers: group(f.women_managers), women_officers: group(f.women_officers),
        pay_gap: { ...f.pay_gap, period: '2024年4月1日～2025年3月31日' },
        average_age: { years: f.average_age },
        ...(f.marks?.length ? { certifications: f.marks.map((m) => ({ ...m })) } : {}),
      },
    });
  }
  if (f && !['gbiz_workplace', 'shokuba'].includes(f.block)) throw new Error(`${c.key}: no such block of facts ${f.block}`);
  return rows;
}

function aliasRows(c) {
  return [
    { hojin_bango: c.hojin_bango, alias: c.kana, kind: 'kana' },
    ...(c.name_en ? [{ hojin_bango: c.hojin_bango, alias: c.name_en, kind: 'name_en' }] : []),
    { hojin_bango: c.hojin_bango, alias: siteLabel(c.site), kind: 'site' },
  ];
}

// ---- the whole sample ------------------------------------------------------------------------------------------------------------------------------------------------------------------
// -> {companies, postings, fields, facts, tables}: the rows, in the order of companies.json and of each company's openings
export function generateSample({ companies, fragments, seed = SEED }) {
  const out = { companies: [], postings: [], fields: [], facts: [], tables: { meta: null, aliases: [], exclusions: [], valid_through: [], closed_text: [], flags: [] } };
  let closed = 0;
  for (const company of companies) {
    out.companies.push(companyRow(company));
    out.facts.push(...factRows(company));
    out.tables.aliases.push(...aliasRows(company));
    const openings = company.openings.map(parseOpening);
    const made = [];
    openings.forEach((opening, index) => {
      if (opening.family === 'list') return;
      const closedKind = opening.flags.closed ? CLOSED_KINDS[closed++ % CLOSED_KINDS.length] : null;
      made.push(makePosting({ company, opening, index, seed, fragments, closedKind }));
    });
    const listed = made.map((m) => m.listed).filter(Boolean);
    openings.forEach((opening, index) => { if (opening.family === 'list') made.push(makeListPage({ company, index, seed, fragments, listed })); });
    made.sort((a, b) => a.index - b.index);
    for (const m of made) {
      out.postings.push(m.posting);
      out.fields.push(m.fields);
      if (m.flag) out.tables.flags.push(m.flag);
      if (m.exclusion) out.tables.exclusions.push(m.exclusion);
      if (m.validThrough) out.tables.valid_through.push(m.validThrough);
      if (m.closed) out.tables.closed_text.push(m.closed);
    }
  }
  const urls = new Set(out.postings.map((p) => p.url));
  if (urls.size !== out.postings.length) throw new Error('two postings have the same address: change an opening or the seed');
  out.tables.meta = {
    dataset: 'jobContext sample data', fictional: true,
    note: 'Every company, posting, figure and address in these files is invented. Corporate numbers are 0999, five zeros and a four-digit counter, which no real 法人番号 is; web addresses are on reserved example domains.',
    licence: 'CC BY 4.0', generator: 'sample/generate.mjs', seed, collected: COLLECTED, companies: out.companies.length, postings: out.postings.length,
  };
  return out;
}

const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
function tablesJson(tables) {
  const parts = Object.entries(tables).map(([key, value]) => (Array.isArray(value)
    ? `  ${JSON.stringify(key)}: ${value.length ? `[\n${value.map((row) => `    ${JSON.stringify(row)}`).join(',\n')}\n  ]` : '[]'}`
    : `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`));
  return `{\n${parts.join(',\n')}\n}\n`;
}
// -> {file name: text}, the files of data/
export function sampleFiles(sample) {
  return {
    'companies.jsonl': jsonl(sample.companies),
    'postings.jsonl': jsonl(sample.postings),
    'fields.jsonl': jsonl(sample.fields),
    'company-facts.jsonl': jsonl(sample.facts),
    'tables.json': tablesJson(sample.tables),
  };
}

export const USAGE = `usage: node sample/generate.mjs [--check]
  writes sample/data/ from companies.json and fragments/ (seed ${SEED}); --check only says whether data/ is what they make (exit 0) or not (exit 1)`;

export function main(argv, { dir = DATA_DIR, log = console.log, error = console.error } = {}) {
  let values;
  try { ({ values } = parseArgs({ args: argv, options: { check: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } }, strict: true })); } catch (e) { error(`${e.message}\n${USAGE}`); return 2; }
  if (values.help) { log(USAGE); return 0; }
  const sample = generateSample(loadSources());
  const files = sampleFiles(sample);
  if (values.check) {
    const differing = DATA_FILES.filter((name) => !existsSync(join(dir, name)) || readFileSync(join(dir, name), 'utf8') !== files[name]);
    if (differing.length) { error(`data/ is not what the sources make: ${differing.join(', ')} differ (run node sample/generate.mjs)`); return 1; }
    log(`data/ is what the sources make: ${sample.companies.length} companies, ${sample.postings.length} postings`);
    return 0;
  }
  mkdirSync(dir, { recursive: true });
  for (const name of DATA_FILES) writeFileSync(join(dir, name), files[name]);
  log(`wrote ${DATA_FILES.length} files to ${dir}: ${sample.companies.length} companies, ${sample.postings.length} postings`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
