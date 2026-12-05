// What get_company says of one company, made of what the file holds, as pure functions of plain values (no database, no clock): tools.mjs reads the rows, this file decides what they mean.
//
//   factsSheet(blocks, hojinBango)   the facts of company-facts.mjs, each block with where it is from, the day the data was taken (as_of), the day the source says its record changed
//                                    (updated), the page of the source for this company and the credit the terms of the source ask to be shown with its values; each fact with its label and its kind
//                                    (who stands behind it: the register, a ministry's list of what companies reported, a statutory disclosure, a certificate, the company's own words), and the
//                                    kinds that appear, explained once
//   postingsSheet(rows, have)        the postings of the company that are served, counted: what they offer and where, the pay by the month and the year, the overtime, the years asked, the dates,
//                                    the newest ids. Every figure comes with n; a posting that states nothing is counted as not stated and never as a figure. The careers pages of the company that list several openings are
//                                    not postings: list_pages counts them and list_page_ids names the first ten, so that get_job can read one (the tools that retrieve leave them out of their results and say how many)
//   unknownsOf({facts, postings})    the questions that nothing in the data answers, each with a topic and a question in Japanese that the user can ask the company; what the model tells
//                                    the user to ask, instead of a guess. NOT_IN_THIS_DATA is what this data does not hold at all (and where to look)
//   candidatesOf(list)               several companies fit the text: the ten with the most served postings, how many there were, and what to do
//   prefectureOfAddress(text)        the prefecture a registered address begins with
// The rules of the sheet, because a model will say what the sheet says:
//   - A fact is shown with its source, its day and its kind, and with the credit of its source: the terms of gBizINFO ask for 「出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成」
//     with every value that is shown, and those of しょくばらぼ for its source and a note that the data was processed. company-facts.mjs holds the words; they are copied here, never made up.
//   - The representative is shown with the day gBizINFO's record was updated (1,628 of the records are from 2018): a name with no day looks like a current one. A record with no update day says
//     null, which is not a missing key. A record last updated 3 years ago or more (67% of the 4,859 of 2026-10-15) says so in so many words, beside the caution every representative has
//     (outdated: the day, the years, and that it is not to be told as the current representative), when the caller gives the day of today.
//   - A list of companies to choose from, and the answer of get_job (tools.mjs), show the employee count and the prefecture, which are gBizINFO's values: they carry its credit once, for the
//     whole answer (credit), and not once per row.
//   - A figure from the postings is a figure of the postings that jobContext serves for this company (n of them), as the posting states it or a model read it from the text: not a statistic
//     of the company, and not a promise. A posting that states nothing is in not_stated, and only the postings a model read (processed) count for the fields it reads. A careers page that lists
//     several openings is not a posting (list_pages).
//   - The pay by the day and the hour is not told as pay (posting-rules.mjs: it is misread too often); it is counted in other_period, so that "no pay by the month or year" is not read as "no pay".
//   - An absent fact is unknown, not zero: the questions in unknowns are for what the data does not answer.
// The server imports this file, so it imports nothing from outside the server's folder (what goes to a server is the import closure of server.mjs).
import { FACT_ITEMS, FACT_KINDS, FACT_SOURCES, GBIZ_CREDIT } from './company-facts.mjs';
import { jobId } from './ids.mjs';
import { NAMES as PREFECTURE_NAMES } from './prefectures.mjs';
import { isListPage, postedDate, quantile } from './posting-rules.mjs';

// ---- the words of a company about itself, cut to one sentence (the public version: --source-text excerpt) ---------------------------------------------------------------------------------------
// The business summary of gBizINFO (the first 400 characters of what a company wrote) and the notes of しょくばらぼ (up to 200 characters of what a company wrote beside a figure) are the company's own
// words: a claim and not a fact, and theirs to copyright. The public version gives the first sentence of each, marked 企業自述 (the company's own statement) with the source it is from, so that it can be quoted
// alone and still says whose words they are and where they were found; the credit and the day of the block stay with it. With --source-text full the text is kept as it is stored.
export const SELF_DESCRIPTION = '企業自述';
export const ONE_SENTENCE_CHARS = 140; // a sentence longer than this is cut here, with an ellipsis
const SENTENCE_END = /[。！？!?]|\.(?=\s|$)/u;
const HEADING_LINE = /^[【\[［<＜〈(（].{0,20}[】\]］>＞〉)）]$/u;
// -> {sentence, cut}: the first sentence of `text` (to 。 ！ ？ or the end of the line, a line in brackets that is only a heading being passed over), cut at ONE_SENTENCE_CHARS; cut: true when something of the text is not in it
export function firstSentence(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const at = lines.findIndex((line) => !HEADING_LINE.test(line));
  if (at < 0) return { sentence: '', cut: false };
  const line = lines[at];
  const end = line.search(SENTENCE_END);
  const sentence = end < 0 ? line : line.slice(0, end + 1);
  const rest = lines.length > at + 1 || sentence.length < line.length;
  const [...chars] = sentence;
  return chars.length > ONE_SENTENCE_CHARS ? { sentence: `${chars.slice(0, ONE_SENTENCE_CHARS).join('')}…`, cut: true } : { sentence, cut: rest };
}
const mark = (source) => `${SELF_DESCRIPTION}（${source.short ?? source.name}）：`;
// the value of a fact with the company's words cut: the business summary is {text, truncated}; a note is a string at the key `note` of an entry, of an object, or of a list of either
function excerptValue(id, value, source) {
  if (id === 'business_summary' && typeof value?.text === 'string') {
    const { sentence, cut } = firstSentence(value.text);
    return { ...value, text: `${mark(source)}${sentence}`, truncated: value.truncated === true || cut };
  }
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, inner]) => [key, key === 'note' && typeof inner === 'string' ? `${mark(source)}${firstSentence(inner).sentence}` : walk(inner)]));
    return node;
  };
  return walk(value);
}

// ---- the facts -------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const OUTDATED_YEARS = 3; // a representative whose record was last updated this many years ago or more is called outdated (67% of the 4,859 records of 2026-10-15 are)
const isoDay = (text) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text ?? ''); return m && !Number.isNaN(Date.parse(`${m[0]}T00:00:00Z`)) ? m.slice(1).map(Number) : null; };
// whole years from the day `from` to the day `to` (each YYYY-MM-DD), or null when either is no day or `from` is after `to`: the same day of the year is the birthday, the 28th of February is before the 29th
function wholeYears(from, to) {
  const a = isoDay(from), b = isoDay(to);
  if (!a || !b) return null;
  const key = ([y, m, d]) => y * 10_000 + m * 100 + d;
  if (key(a) > key(b)) return null;
  return b[0] - a[0] - (b[1] * 100 + b[2] < a[1] * 100 + a[2] ? 1 : 0);
}

// blocks: [{source, as_of, updated, items}] as openCompanyFacts().get() gives them. -> {facts, fact_kinds}. A block of a source this file does not know, and a fact it has no label for, would be
// shown without the credit or the kind that the terms and the reader need, so they are left out (a table of the version that company-facts.mjs reads has none).
// excerpt: the public version (--source-text excerpt): the words a company wrote about itself are cut to one sentence and marked (above).
// today (YYYY-MM-DD, the server's day; this file has no clock): with it, the representative of a record last updated 3 years ago or more is called outdated in so many words, with the day and the
// years, beside the caution every representative carries; without it the sheet says no more than the caution.
// fictional: for a file whose data are invented (store.mjs, dataset_meta), the words that follow every name of a public source the sheet writes (tools.mjs FICTIONAL.source: in the labels of the
// blocks, the notes, the kinds and the mark of a company's own words), so that no invented figure stands under the name of a real source; and no block has the page of its source (url) or its
// credit line, which would vouch for figures that no source gave. Without it (null) the sheet is as it always was.
// The explanation of each kind of fact (the register, a ministry's list, the law, the state ...) ends with the words too: none of that is where an invented figure comes from.
export function factsSheet(blocks, hojinBango, { today, excerpt = false, fictional = null } = {}) {
  const named = (text) => tagSources(text, fictional);
  const kinds = new Set();
  const facts = [];
  for (const block of blocks) {
    const known = FACT_SOURCES[block.source];
    if (!known) continue;
    const source = fictional ? { ...known, name: named(known.name), short: named(known.short) } : known;
    const items = {};
    for (const [id, value] of Object.entries(block.items ?? {})) {
      const info = FACT_ITEMS[id];
      if (!info) continue;
      const years = id === 'representative' ? wholeYears(block.updated, today) : null;
      items[id] = {
        label: info.label, kind: info.kind, value: excerpt ? excerptValue(id, value, source) : value, ...(info.note ? { note: named(info.note) } : {}),
        ...(years !== null && years >= OUTDATED_YEARS ? { outdated: named(`gBizINFOのこの記録は${day(block.updated)}（${years}年前）から更新されていない。現在の代表者とは限らないので、「gBizINFOの記録では」と更新日を添えて伝え、現在の代表者として断定しないこと`) } : {}),
      };
      kinds.add(info.kind);
    }
    kinds.add(source.kind);
    facts.push({
      source: block.source, name: source.name, ...(source.section ? { section: source.section } : {}), kind: source.kind, ...(fictional ? {} : { url: source.url(hojinBango) }),
      as_of: block.as_of ?? null, updated: block.updated ?? null, ...(fictional ? {} : { credit: source.credit }), items,
    });
  }
  return { facts, fact_kinds: Object.fromEntries([...kinds].map((kind) => [kind, fictional ? `${named(FACT_KINDS[kind])} ${fictional}` : FACT_KINDS[kind]])) };
}
// the names of the public sources as the sheet writes them (FACT_SOURCES: the names and the short names), the longest first, so that the long name of しょくばらぼ is found whole
const SOURCE_NAMES = new RegExp([...new Set(Object.values(FACT_SOURCES).flatMap((source) => [source.name, source.short]))].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
// -> `text` with `words` (tools.mjs FICTIONAL.source, for a file whose data are invented) after every name of a public source in it; without words, or for what is not a text, as it is. The sheet,
// its note on a company with no facts and the guide (tools.mjs) all go through it.
export const tagSources = (text, words) => (words && typeof text === 'string' ? text.replace(SOURCE_NAMES, (name) => `${name} ${words}`) : text);

// ---- the postings ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
const PAY_PERIODS = ['month', 'year']; // the periods whose pay is told (posting-rules.mjs statedPay: the pay by the day and the hour is misread too often)
const REMOTE_KINDS = ['full', 'hybrid', 'onsite'];
const RECENT = 5;
const LIST_PAGE_IDS = 10; // the careers pages of a company that are named (their number is told whole)
const PREFECTURES_SHOWN = 5;
const day = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const figure = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const whole = (n) => Number.isInteger(n) && n >= 0;
const ascending = (values) => [...values].sort((a, b) => a - b);
const median = (sorted) => quantile(sorted, 0.5);
const NOTE = 'Figures of the postings jobContext serves for this company now, as each posting states them or a model read them from its text: not statistics of the company. not_stated counts postings that say nothing, never a zero.';

// rows: one per served posting of the company: {hojin_bango, final_url, page_type, types (the employment types it offers), processed (a model read its fields), date_posted, fetched_at,
// prefectures, remote, salary_period, salary_min_jpy, salary_max_jpy, monthly_overtime_hours, fixed_overtime_hours, required_experience_years, new_grad}; what the file does not have is
// undefined. have: which parts of the data the file has, {employment, extracted, overtime, experience, places, flags}: a part it lacks is not in the sheet (it would be made up).
export function postingsSheet(rows, have = {}) {
  const pages = rows.filter(isListPage);
  const postings = rows.filter((row) => !isListPage(row));
  const out = { served: postings.length };
  if (pages.length) {
    out.list_pages = pages.length;
    out.list_page_ids = pages.slice(0, LIST_PAGE_IDS).map((row) => jobId(row.hojin_bango, row.final_url));
  }
  if (!postings.length) return out;
  const read = postings.filter((row) => row.processed === true);
  if (have.extracted) out.processed = read.length;

  if (have.employment) {
    const counts = new Map();
    let none = 0;
    for (const row of postings) {
      if (!row.types?.length) none++;
      else for (const type of new Set(row.types)) counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    const employment = Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
    if (none) employment.not_stated = none;
    if (Object.keys(employment).length) out.employment = employment;
  }
  if (have.places) {
    const counts = new Map();
    for (const row of postings) for (const name of new Set(row.prefectures ?? [])) counts.set(name, (counts.get(name) ?? 0) + 1);
    const order = (name) => PREFECTURE_NAMES.indexOf(name);
    const top = [...counts].sort((a, b) => b[1] - a[1] || order(a[0]) - order(b[0])).slice(0, PREFECTURES_SHOWN).map(([name, n]) => ({ name, n }));
    if (top.length) out.prefectures = top;
  }
  if (have.extracted && read.length) {
    const remote = read.map((row) => row.remote).filter((value) => REMOTE_KINDS.includes(value));
    if (remote.length) out.remote = { n: remote.length, ...Object.fromEntries(REMOTE_KINDS.map((kind) => [kind, remote.filter((value) => value === kind).length]).filter(([, n]) => n > 0)) };

    const bottoms = { month: [], year: [] }, tops = { month: [], year: [] };
    let otherPeriod = 0;
    for (const row of read) {
      const bottom = row.salary_min_jpy ?? row.salary_max_jpy, top = row.salary_max_jpy ?? row.salary_min_jpy;
      if (PAY_PERIODS.includes(row.salary_period) && figure(bottom)) { bottoms[row.salary_period].push(bottom); tops[row.salary_period].push(top); }
      else if ((row.salary_period === 'day' || row.salary_period === 'hour') && figure(bottom)) otherPeriod++;
    }
    const pay = {};
    for (const period of PAY_PERIODS) {
      if (!bottoms[period].length) continue;
      const low = ascending(bottoms[period]);
      pay[period] = { n: low.length, bottom: { min: low[0], median: median(low), max: low.at(-1) }, top: { median: median(ascending(tops[period])) } };
    }
    if (otherPeriod) pay.other_period = otherPeriod;
    pay.not_stated = read.length - bottoms.month.length - bottoms.year.length - otherPeriod;
    out.pay = pay;

    const average = have.overtime ? read.map((row) => row.monthly_overtime_hours).filter(whole) : [];
    const fixed = read.map((row) => row.fixed_overtime_hours).filter(whole);
    const overtime = {};
    if (average.length) overtime.average = { n: average.length, median: median(ascending(average)) };
    if (fixed.length) overtime.fixed = { n: fixed.length, median: median(ascending(fixed)) };
    overtime.not_stated = read.filter((row) => !(have.overtime && whole(row.monthly_overtime_hours)) && !whole(row.fixed_overtime_hours)).length;
    out.overtime = overtime;

    const years = have.experience ? ascending(read.map((row) => row.required_experience_years).filter(whole)) : [];
    if (years.length) out.experience_years = { n: years.length, min: years[0], median: median(years), max: years.at(-1) };
  }
  if (have.flags) {
    const newGrad = postings.filter((row) => row.new_grad).length;
    if (newGrad) out.new_grad = newGrad;
  }
  const posted = postings.map(postedDate).filter(Boolean).sort();
  if (posted.length) out.date_posted = { n: posted.length, from: posted[0], to: posted.at(-1) };
  const fetched = postings.map((row) => day(row.fetched_at)).filter(Boolean).sort();
  if (fetched.length) out.collected = { from: fetched[0], to: fetched.at(-1) };
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  out.recent = postings.map((row) => ({ row, posted: postedDate(row), fetched: day(row.fetched_at) }))
    .sort((a, b) => (a.posted === null) - (b.posted === null) || -compare(a.posted, b.posted) || -compare(a.fetched, b.fetched) || compare(a.row.final_url, b.row.final_url))
    .slice(0, RECENT).map(({ row }) => jobId(row.hojin_bango, row.final_url));
  out.note = NOTE;
  return out;
}

// ---- what is not known -----------------------------------------------------------------------------------------------------------------------------------------------------------------
// The questions a person asks a company before taking a job, for the things this data may not answer. Each is asked only when nothing here answers it: a fact of the company (company-facts.mjs)
// or the postings. The order is fixed. The questions are in Japanese: the user asks them in an interview or by mail, and the model passes them on as they are.
const QUESTIONS = [
  ['salary', '想定年収（月給）の幅と、基本給・固定残業代・賞与の内訳を教えてください。', (facts, postings) => !(postings?.pay?.month?.n || postings?.pay?.year?.n)],
  ['overtime', '月平均の残業時間（部署・職種別）と、固定残業代の有無・時間数を教えてください。', (facts, postings) => !(facts.has('overtime') || facts.has('overtime_scheduled') || postings?.overtime?.average?.n || postings?.overtime?.fixed?.n)],
  ['paid_leave', '有給休暇の取得率と、一人が一年で実際に使う日数の平均を教えてください。', (facts) => !facts.has('paid_leave')],
  ['tenure', '平均勤続年数と、同じ職種で長く働いている人の割合を教えてください。', (facts) => !facts.has('tenure')],
  ['women_managers', '女性の管理職は何割で、これから何割を目指していますか。', (facts) => !facts.has('women_managers')],
  ['pay_gap', '男女の賃金の差異（公表値）と、その主な理由を教えてください。', (facts) => !facts.has('pay_gap')],
  ['remote', 'リモートワークや出社の頻度は、配属先でどう決まりますか。実際の出社日数も教えてください。', (facts, postings) => !postings?.remote?.n],
  ['turnover', '直近3年の離職率（新卒の3年以内離職率を含む）を教えてください。', (facts) => !facts.has('turnover')], // no source of this data carries it
];

// facts: the ids of the facts the company has (the keys of the items of its blocks); postings: the sheet of postingsSheet. -> [{topic, question}]
export function unknownsOf({ facts = [], postings = null } = {}) {
  const have = new Set(facts);
  return QUESTIONS.filter(([, , unknown]) => unknown(have, postings)).map(([topic, question]) => ({ topic, question }));
}

// What this data does not hold at all, and where it is: not unknown for want of a row, but never collected. A model that is asked about it goes elsewhere and says where it found it and when.
export const NOT_IN_THIS_DATA = Object.freeze([
  Object.freeze({ topic: 'finances', where: "the company's own filings and releases: 決算短信, 有価証券報告書, 決算公告" }),
  Object.freeze({ topic: 'news_ir', where: "the company's IR page and the news: search the web, and give the link and the date of what is found" }),
  Object.freeze({ topic: 'reviews', where: 'review sites of employees and former employees: opinions of single people, to be shown as such and never as facts' }),
  Object.freeze({ topic: 'team', where: 'the interview and the person the user would work with: the team, the manager and the way the work is done are not in any posting' }),
]);

// ---- several companies ----------------------------------------------------------------------------------------------------------------------------------------------------------------
export const MAX_CANDIDATES = 10;
const compactEntry = (entry) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined && value !== null));
// list: [{name, hojin_bango, postings, employees, prefecture, type}] -> {matches, candidates, more, hint}: the ten with the most served postings, then the larger by employees, then by the number
// The employee count and the prefecture (of the registered address) are gBizINFO's values and are shown here outside the facts, so the list carries the credit its terms ask for, once for the
// whole list and not once per row (credit), when any row shows one of them; with fictional (a file whose data are invented, as factsSheet) it never does.
export function candidatesOf(list, { fictional = null } = {}) {
  const order = [...list].sort((a, b) => (b.postings ?? 0) - (a.postings ?? 0) || (b.employees ?? -1) - (a.employees ?? -1) || (a.hojin_bango < b.hojin_bango ? -1 : a.hojin_bango > b.hojin_bango ? 1 : 0));
  const more = list.length > MAX_CANDIDATES;
  const candidates = order.slice(0, MAX_CANDIDATES).map(compactEntry);
  return {
    matches: list.length,
    candidates,
    ...(!fictional && candidates.some((entry) => entry.employees !== undefined || entry.prefecture !== undefined) ? { credit: GBIZ_CREDIT } : {}),
    more,
    hint: `${list.length} companies fit this text. Ask the user which one they mean, or call get_company again with the 13-digit 法人番号 (hojin_bango) of that company.${more ? ` Only the ${MAX_CANDIDATES} with the most postings are listed: a longer part of the name narrows it.` : ''}`,
  };
}

// the prefecture a registered address begins with (after a postal code, if it has one), or null: a city with no prefecture in front of it is not guessed
export function prefectureOfAddress(text) {
  if (typeof text !== 'string') return null;
  const address = text.normalize('NFKC').replace(/^[\s〒]*\d{3}-?\d{4}\s*/, '').trim();
  return PREFECTURE_NAMES.find((name) => address.startsWith(name)) ?? null;
}
