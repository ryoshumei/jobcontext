// The committed sample data (data/), read as a reader of the files would read them: what it holds, and that the text of every posting states what its fields say. The fields are checked
// two ways: by readers written here for the sample's wording, and by the rules of the server and of the fields layer that read the same things from real postings (the employment types,
// who a title is aimed at, whether a posting asks for experience, the notices of a closed page, the validThrough of a JobPosting, the requirement lines, the quality gate). A visa offered is
// checked against the sentence of the sample's own fragment that offers it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { classifyEmployment, EMPLOYMENT_TYPES } from '../fields/employment.mjs';
import { pageKind } from '../fields/page-kind.mjs';
import { screenRow } from '../jobs/quality.mjs';
import { ALIAS_KINDS } from '../mcp/company-names.mjs';
import { FACT_ITEMS, FACT_SOURCES } from '../mcp/company-facts.mjs';
import { EXCLUSION_REASONS } from '../mcp/exclusions.mjs';
import { ENGAGEMENT_CHOICES, LANGUAGE_CHOICES, LOCATION_SCOPES, REMOTE_CHOICES, SALARY_UNITS } from '../mcp/fields.mjs';
import { fold } from '../mcp/fold.mjs';
import { jobId } from '../mcp/ids.mjs';
import { asksExperience, newGradKind, requirementsOf, statesNoExperienceNeeded } from '../mcp/posting-rules.mjs';
import { NAMES as PREFECTURE_NAMES, PREFECTURES } from '../mcp/prefectures.mjs';
import { closedNoticeOf, validThroughOf } from '../mcp/valid-through.mjs';

const DATA = new URL('./data/', import.meta.url);
const read = (name) => readFileSync(new URL(name, DATA), 'utf8');
const lines = (name) => read(name).trimEnd().split('\n').map((line) => JSON.parse(line));
const companies = lines('companies.jsonl'), postings = lines('postings.jsonl'), fields = lines('fields.jsonl'), facts = lines('company-facts.jsonl');
const tables = JSON.parse(read('tables.json'));
const fieldsOf = new Map(fields.map((f) => [f.url, f]));
const companyOf = new Map(companies.map((c) => [c.hojin_bango, c]));
const jd = postings.filter((p) => p.page_type === 'jd');
const processed = jd.filter((p) => fieldsOf.get(p.url).extracted !== null);
const english = (p) => (p.text.match(/[A-Za-z]/g)?.length ?? 0) > p.text.length * 0.5;
const ENGLISH_NAME = new Map(PREFECTURES);
const byUrl = (rows) => new Map(rows.map((row) => [row.final_url, row]));
// the sentences the fragments offer a visa with (fragments/ja.json and en.json, common.visa): a posting whose field says visa_provided carries one, and no other posting does
const VISA_SENTENCES = ['ja', 'en'].map((lang) => JSON.parse(readFileSync(new URL(`./fragments/${lang}.json`, import.meta.url), 'utf8')).common.visa);

// ---- what the sample holds ---------------------------------------------------------------------------------------------------------------------------------------------------------
test('24 companies and about 200 postings, every posting of one of them and with its fields', () => {
  assert.equal(companies.length, 24);
  assert.ok(postings.length >= 190 && postings.length <= 210, `${postings.length} postings`);
  assert.equal(fields.length, postings.length);
  assert.equal(new Set(postings.map((p) => p.url)).size, postings.length, 'one posting an address');
  for (const p of postings) {
    assert.ok(companyOf.has(p.hojin_bango), p.url);
    assert.ok(fieldsOf.has(p.url), p.url);
    assert.equal(p.id, jobId(p.hojin_bango, p.url), 'the id is the one the server gives');
  }
  assert.equal(tables.meta.fictional, true);
});

test('about 12 prefectures, about 10 job families and about one posting in ten in English', () => {
  const prefectures = new Set(fields.flatMap((f) => f.place.prefectures));
  assert.ok(prefectures.size >= 10 && prefectures.size <= 14, `${prefectures.size} prefectures: ${[...prefectures].join(' ')}`);
  for (const name of prefectures) assert.ok(PREFECTURE_NAMES.includes(name), name);
  const families = new Set(fields.map((f) => f.family).filter(Boolean));
  assert.ok(families.size >= 9 && families.size <= 11, `${families.size} families`);
  const share = postings.filter(english).length / postings.length;
  assert.ok(share >= 0.07 && share <= 0.13, `${(share * 100).toFixed(1)}% in English`);
});

test('the special kinds the plan asks for are all there', () => {
  const partTimeOnly = jd.filter((p) => fieldsOf.get(p.url).employment.join() === 'part_time');
  const count = (rows, kind) => rows.filter((r) => r.new_grad === kind).length;
  const kinds = {
    list_pages: postings.filter((p) => p.page_type === 'jd_list').length,
    ai_restricted: postings.filter((p) => p.ai_restricted === 1).length,
    part_time_only: partTimeOnly.length,
    removed: tables.exclusions.length,
    closed_text: tables.closed_text.length,
    past_valid_through: tables.valid_through.filter((r) => r.valid_through < '2026-11-01').length,
    new_grad: count(tables.flags, 'new_grad'),
    second_new_grad: count(tables.flags, 'second_new_grad'),
    internship: count(tables.flags, 'internship'),
    intern_employment: jd.filter((p) => fieldsOf.get(p.url).employment.includes('intern')).length,
    asks_experience: tables.flags.filter((r) => r.asks_experience === 1).length,
  };
  const least = { list_pages: 5, ai_restricted: 5, part_time_only: 8, removed: 4, closed_text: 4, past_valid_through: 4, new_grad: 5, second_new_grad: 1, internship: 2, intern_employment: 3, asks_experience: 5 };
  for (const [kind, n] of Object.entries(least)) assert.ok(kinds[kind] >= n, `${kind}: ${kinds[kind]} (at least ${n})`);
  for (const row of tables.exclusions) assert.ok(EXCLUSION_REASONS[row.reason], row.reason);
});

test('every corporate number in the data is 0999, five zeros and a four-digit counter, and every web address is on a reserved domain', () => {
  const RESERVED = /(?:^|\.)(?:example\.com|example\.jp|example\.co\.jp|example)$/;
  for (const name of ['companies.jsonl', 'postings.jsonl', 'fields.jsonl', 'company-facts.jsonl', 'tables.json']) {
    const text = read(name);
    for (const number of text.match(/(?<!\d)\d{13}(?!\d)/g) ?? []) assert.match(number, /^099900000\d{4}$/, `${name}: ${number}`);
    for (const url of text.match(/https?:\/\/[^\s"'\\）)]+/g) ?? []) assert.match(new URL(url).hostname, RESERVED, `${name}: ${url}`);
  }
});

test('an English count agrees with its noun: one day, one hour, one year, never "1 days"', () => {
  for (const p of postings) assert.doesNotMatch(p.text, /(?<![\d.,])1 (?:days|hours|years|minutes|weeks|months)\b/, p.url);
});

// ---- the text states what the fields say ------------------------------------------------------------------------------------------------------------------------------------------------
// the readers below know the sample's wording and nothing of how the generator works
function statedPay(text) {
  const ja = /(月給|年収|時給|日給) ([\d,]+)(万)?円(?:〜([\d,]+)(万)?円)?(以上)?/.exec(text);
  const yen = (digits, man) => Number(digits.replace(/,/g, '')) * (man ? 10_000 : 1);
  if (ja) return { period: { 月給: 'month', 年収: 'year', 時給: 'hour', 日給: 'day' }[ja[1]], min: yen(ja[2], ja[3]), max: ja[6] ? null : ja[4] ? yen(ja[4], ja[5]) : yen(ja[2], ja[3]) };
  const en = /(From )?JPY ([\d,]+)(?: to ([\d,]+))? an? (year|month|hour|day)/.exec(text);
  if (en) return { period: en[4], min: yen(en[2]), max: en[1] ? null : en[3] ? yen(en[3]) : yen(en[2]) };
  return { period: 'unspecified', min: null, max: null };
}
function statedFixedOvertime(text) {
  const m = /固定残業代が入っています（月(\d+)時間ぶん|fixed overtime pay for (\d+) hours?/.exec(text);
  if (m) return Number(m[1] ?? m[2]);
  return /固定残業代はありません|There is no fixed overtime allowance/.test(text) ? 0 : null;
}
function statedOvertime(text) {
  const m = /残業は月に平均(\d+)時間|残業は平均で月(\d+)時間|残業時間（全社平均）は月(\d+)時間|Overtime averages about (\d+) hours?|overtime averaged (\d+) hours?/.exec(text);
  const scope = /全社平均|Across the company/.test(text) ? 'company' : null;
  if (m) return { hours: Number(m.slice(1).find(Boolean)), scope };
  return /残業はありません。|残業のない勤務|There is no overtime in this role/.test(text) ? { hours: 0, scope: null } : { hours: null, scope: null };
}
function statedRemote(text) {
  const days = /出社は週(\d)日|オフィスに来るのは週(\d)日|in the office (\d) days? a week/.exec(text);
  if (days) return { remote: 'hybrid', days: Number(days.slice(1).find(Boolean)) };
  if (/フルリモート|完全在宅|fully remote|You will work from home/.test(text)) return { remote: 'full', days: null };
  if (/在宅勤務の制度はなく|在宅勤務はできません|office-based every day/.test(text)) return { remote: 'onsite', days: null };
  return { remote: 'unspecified', days: null };
}
const LANGUAGE = {
  ja: [['required', 'native', /日本語ネイティブ|Native-level Japanese/], ['required', 'business', /ビジネスレベルの日本語|Business-level Japanese/], ['required', 'conversational', /日常会話程度の日本語|Conversational Japanese/], ['not_required', null, /日本語力は問いません|Japanese is not required/], ['either', null, /日本語または英語|either Japanese or English/]],
  en: [['required', 'native', /英語を母語とする|Native or near-native English/], ['required', 'business', /ビジネスレベルの英語|Business-level English/], ['required', 'conversational', /日常会話程度の英語|Conversational English/], ['not_required', null, /英語力は不要|English is not required/], ['either', null, /日本語または英語|either Japanese or English/]],
};
function statedLanguage(text, language) {
  const found = LANGUAGE[language].filter(([, , re]) => re.test(text));
  assert.ok(found.length <= 1, `${language}: one statement, found ${found.length}`);
  return found.length ? { requirement: found[0][0], level: found[0][1] } : { requirement: 'unspecified', level: null };
}
function statedYears(text) {
  const lines = requirementsOf(text)?.lines ?? [];
  const years = lines.flatMap((line) => [...line.matchAll(/(\d+)年以上|At least (\d+) years?|(\d+) years? or more/g)].map((m) => Number(m[1] ?? m[2] ?? m[3])));
  if (years.length) return Math.max(...years);
  return lines.some((line) => statesNoExperienceNeeded(fold(line))) ? 0 : null;
}
const ENGAGEMENT = { in_house: /自社|our own/, client_site: /常駐|clients' offices/, client_project: /受託|to our clients under contract/ };

test('the pay, the fixed and the average overtime of every processed posting are what its text states', () => {
  for (const p of processed) {
    const x = fieldsOf.get(p.url).extracted;
    assert.deepEqual(statedPay(p.text), { period: x.salary_period, min: x.salary_min_jpy, max: x.salary_max_jpy }, `pay of ${p.url}`);
    assert.equal(statedFixedOvertime(p.text), x.fixed_overtime_hours, `fixed overtime of ${p.url}`);
    assert.deepEqual(statedOvertime(p.text), { hours: x.monthly_overtime_hours, scope: x.monthly_overtime_scope }, `average overtime of ${p.url}`);
  }
});

test('remote work, the languages, the visa, the years of experience and who the work is for are what the text states', () => {
  for (const p of processed) {
    const x = fieldsOf.get(p.url).extracted;
    assert.deepEqual(statedRemote(p.text), { remote: x.remote, days: x.onsite_days_per_week }, `remote of ${p.url}`);
    assert.deepEqual(statedLanguage(p.text, 'ja'), { requirement: x.ja_requirement, level: x.ja_level }, `japanese of ${p.url}`);
    assert.deepEqual(statedLanguage(p.text, 'en'), { requirement: x.en_requirement, level: x.en_level }, `english of ${p.url}`);
    assert.equal(VISA_SENTENCES.some((sentence) => p.text.includes(sentence)), x.work_auth === 'visa_provided', `visa of ${p.url}: the sentence of the fragment that offers it`);
    assert.equal(/在留資格をお持ちの方|right to work in Japan/.test(p.text), x.work_auth === 'existing_required', `work authorisation of ${p.url}`);
    assert.equal(statedYears(p.text), x.required_experience_years, `years of experience of ${p.url}`);
    if (ENGAGEMENT[x.engagement]) assert.match(p.text, ENGAGEMENT[x.engagement], `engagement of ${p.url}`);
    if (x.work_location !== null) assert.ok(p.text.includes(x.work_location), `the place as written: ${x.work_location} in ${p.url}`);
  }
});

test('the values are the ones the server knows', () => {
  for (const p of processed) {
    const x = fieldsOf.get(p.url).extracted;
    assert.ok([...SALARY_UNITS, 'unspecified'].includes(x.salary_period), p.url);
    for (const value of [x.ja_requirement, x.en_requirement]) assert.ok([...LANGUAGE_CHOICES, 'unspecified'].includes(value), p.url);
    assert.ok([...REMOTE_CHOICES, 'unspecified'].includes(x.remote), p.url);
    assert.ok([...ENGAGEMENT_CHOICES, 'unspecified'].includes(x.engagement), p.url);
    assert.ok(['visa_provided', 'existing_required', 'unspecified'].includes(x.work_auth), p.url);
    assert.ok([null, 'company'].includes(x.monthly_overtime_scope), p.url);
  }
  for (const f of fields) {
    for (const t of f.employment) assert.ok(EMPLOYMENT_TYPES.includes(t), f.url);
    for (const s of f.place.scope) assert.ok(LOCATION_SCOPES.includes(s), f.url);
    assert.deepEqual(f.place.prefectures, PREFECTURE_NAMES.filter((name) => f.place.prefectures.includes(name)), `prefectures north to south: ${f.url}`);
  }
});

test('the place: every prefecture is named in the text, and a posting that names none has the head office as its estimate', () => {
  for (const p of postings) {
    const { place } = fieldsOf.get(p.url);
    for (const prefecture of place.prefectures) assert.ok(p.text.includes(prefecture) || p.text.includes(ENGLISH_NAME.get(prefecture)), `${prefecture} in ${p.url}`);
    if (place.scope.includes('nationwide')) assert.match(p.text, /全国/, p.url);
    if (place.scope.includes('remote')) assert.match(p.text, /フルリモート|Remote, from anywhere/, p.url);
    if (place.estimated !== null) {
      assert.deepEqual(place.prefectures, [], p.url);
      assert.equal(place.estimated, companyOf.get(p.hojin_bango).head_office_prefecture, p.url);
    }
  }
});

test('the employment types are what the rules of the fields layer (fields/employment.mjs) read from the page', () => {
  for (const p of postings) assert.deepEqual(classifyEmployment(p).types, fieldsOf.get(p.url).employment, `${p.url}: ${p.employment_type}`);
});

test('the flags are what the rules of the serving file work out: who the title is aimed at, and a demand of experience where no years are stated', () => {
  const flags = byUrl(tables.flags);
  for (const p of postings) {
    const years = fieldsOf.get(p.url).extracted?.required_experience_years;
    const kind = newGradKind(p.title);
    const asks = !Number.isInteger(years) && asksExperience(p.text, p.title ?? '');
    const row = flags.get(p.url);
    if (!kind && !asks) { assert.equal(row, undefined, `no flag for ${p.url}`); continue; }
    assert.deepEqual({ new_grad: row?.new_grad, asks_experience: row?.asks_experience }, { new_grad: kind, asks_experience: asks ? 1 : null }, p.url);
  }
});

test('a page that says it is closed says so in a notice the server reads, and only those pages', () => {
  const closed = byUrl(tables.closed_text);
  for (const p of postings) {
    if (p.page_type === 'jd_list') { assert.equal(closed.has(p.url), false); continue; }
    assert.equal(closedNoticeOf(p.text), closed.get(p.url)?.notice ?? null, p.url);
  }
});

test('a deadline that has passed is the validThrough of the page\'s own JobPosting, before the day it was collected', () => {
  const through = byUrl(tables.valid_through);
  for (const p of postings) {
    assert.equal(validThroughOf(p.json_ld, p.source), through.get(p.url)?.valid_through ?? null, p.url);
    if (through.has(p.url)) assert.ok(through.get(p.url).valid_through < p.fetched_at.slice(0, 10), p.url);
  }
});

test('every posting has the lines of its requirements that the public version quotes, and every list page is a list for the server', () => {
  for (const p of jd) {
    const found = requirementsOf(p.text, { maxChars: 600, preferredMaxChars: 300 });
    assert.ok(found && found.lines.length >= 2, `requirement lines of ${p.url}`);
  }
  for (const p of postings.filter((row) => row.page_type === 'jd_list')) {
    assert.notEqual(pageKind(p).kind, 'single', p.url);
    assert.equal(fieldsOf.get(p.url).extracted, null, p.url);
  }
});

test('every row passes the quality gate of the loader with no warning', () => {
  for (const p of postings) {
    const verdict = screenRow({ ...p, final_url: p.url }, { companyName: companyOf.get(p.hojin_bango).name });
    assert.deepEqual({ drop: verdict.drop, warn: verdict.warn }, { drop: [], warn: [] }, p.url);
  }
});

test('the facts of the companies are in the shape company-facts.mjs describes, and the aliases are the kinds the server reads', () => {
  for (const c of companies) assert.ok(facts.some((f) => f.hojin_bango === c.hojin_bango && f.source === 'gbiz_basic'), c.name);
  for (const f of facts) {
    assert.ok(FACT_SOURCES[f.source], f.source);
    assert.match(f.as_of, /^\d{4}-\d{2}-\d{2}$/);
    for (const id of Object.keys(f.items)) assert.ok(FACT_ITEMS[id], `${f.source}.${id}`);
  }
  assert.equal(facts.filter((f) => f.source === 'leader').length, 0, 'no representative: the sample names no person');
  for (const a of tables.aliases) assert.ok(ALIAS_KINDS.includes(a.kind) && companyOf.has(a.hojin_bango), a.alias);
});
