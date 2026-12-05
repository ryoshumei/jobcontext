// The rules about a posting that need no database: pure functions of plain values, used by the tools, by the builder of the serving file and by the checks of both. The tools ask
// the database for the facts (store.mjs); what they mean is decided here.
//
//   newGradKind(title)             who a title is aimed at: 'new_grad' (新卒, 27卒 in either width, 2027年卒, 卒業予定), 'second_new_grad' (第二新卒), 'internship' (インターン), or null
//   companyHash(id)                the number a company stands at in the neutral order
//   annualYen(period, yen)         a pay in yen a year, for the sort by salary
//   statedPay(rows)                the pay that a list of postings state, by month and by year: how many, and the quartiles of the bottom of each stated range
//   postedDate(row)                the day a posting says it was posted (YYYY-MM-DD), or null
//   isListPage(row)                is the row a careers page that lists several openings (page_type jd_list), which is rarely one posting: the tools that rank put it after every other result, label it and count it
//   orderPostings(rows, options)   the order of a list: the neutral one, or a sort chosen by the model
//
// The neutral order (the default of filter_jobs without a keyword) makes no assumption about who is asking. It used to be the order of the key, 法人番号 and URL, which put the
// companies of some registry offices on the first page and left the others to the last. Now companies take turns: the first posting of each company, the companies in the order of
// a hash of their id (a fixed function, so the order is the same every time and for every client, and does not follow the id), then the second posting of each, and so on; within a
// company the newest posting comes first where the date is known, then the URL. Nothing in it depends on the clock or on chance, so a list asked for twice is the same list, and
// a longer page starts with the shorter one.
import { fold } from './fold.mjs';

export const NEW_GRAD_KINDS = Object.freeze(['new_grad', 'second_new_grad', 'internship']);

// ---- a page that is rarely one posting -------------------------------------------------------------------------------------------------------------------------------------
// A careers page that lists several openings has the page type jd_list (Layer 3). It is rarely one posting: the judge of the retrieval pilot (2026-10-20) grades it 0 by rule, and in the recorded calls of that
// pilot 3.1% of the postings the tools returned were such pages (249 of 7,908), 5.4% of those of search_jobs. But the label is noisy (30 of 100 rows read by their titles were one posting, 28 unclear), so
// the tools that rank (search_jobs, filter_jobs, search_by_meaning, match_resume, similar_jobs) do not leave them out: they put them after every other result, label them (page_type) and count them
// (moved_last.list_page); get_job reads one and get_company counts and names those of a company. A row that says another page type or none is a posting: when unsure, a posting is let through. The one test
// of what a list page is (store.mjs lists the rowids of the served pages once, at start, and leaves out the ones that fields/page-kind.mjs calls one posting: a mark of a detail page in the
// title, the address or the first lines makes a page typed jd_list a posting, retrieval pilot 2026-10-21).
export const LIST_PAGE = 'jd_list';
export const isListPage = (row) => row?.page_type === LIST_PAGE;

// ---- who a title is aimed at ----------------------------------------------------------------------------------------------------------------------------------------------
// The title is folded as the search folds (NFKC: full-width digits, half-width katakana). 第二新卒 (people who left school a few years ago) contains 新卒, so it is taken out first: a
// title that says both ("新卒・第二新卒歓迎") is aimed at the wider group, and one that says only 第二新卒 is its own kind. A selection internship says インターン in its title.
const SECOND_NEW_GRAD = /第二新卒/g;
// 27卒, 2027年卒, 新卒; 卒業予定 and 卒業見込 are the class that graduates; a year of graduation with 業 after it (平成10年卒業以上の方) is a year of somebody who has graduated
const NEW_GRAD = /新卒|(?<![0-9])(?:20)?[0-9]{2}年?卒(?!業)|卒業予定|卒業見込/;
const INTERNSHIP = /インターン/;
// The people who recruit new graduates, and those who run an internship, are not new graduates: 新卒採用担当, 採用担当（新卒採用）, 人事（新卒採用・中途採用）, Recruiter (New Graduate), インターンシップ運営.
// A title that says 採用 (hiring) with a word of the work that hiring is (担当, リーダー, 企画, 広報, ...) or names the work of an HR officer who hires; a title of a posting that recruits new graduates
// (新卒採用, 新卒採用情報, 【新卒採用】総合職) has no such word, and nor has a job for new graduates that happens to be in HR (【2028新卒】人事職).
const RECRUITING_STAFF = /採用(?:担当|責任者|リーダー|マネージャー|マネジャー|セクション|企画|広報|事務|アシスタント|人事|主担当|業務|チーム|リード|スペシャリスト|コンサルタント|支援|スタッフ|メンバー)|人事採用|採用の人事|人事[（(][^）)]*採用|リクルーター|recruiter|talent\s*acquisition|タレントアクイジション/i;
const INTERNSHIP_STAFF = /インターン(?:シップ)?[のを]?(?:企画|運営|担当|サポート|スタッフ|事務局)/;
export function newGradKind(title) {
  if (typeof title !== 'string' || title === '') return null;
  const folded = fold(title);
  const rest = folded.replace(SECOND_NEW_GRAD, '');
  const staff = INTERNSHIP_STAFF.test(folded) || (rest !== folded || NEW_GRAD.test(rest)) && RECRUITING_STAFF.test(folded);
  if (NEW_GRAD.test(rest)) return staff ? null : 'new_grad';
  if (rest !== folded) return staff ? null : 'second_new_grad';
  return INTERNSHIP.test(folded) && !staff ? 'internship' : null;
}

// ---- the order of a list --------------------------------------------------------------------------------------------------------------------------------------------------
// FNV-1a over the characters, then the finalizer of MurmurHash3 so that ids which differ in the last digit do not stay close. A fixed function: change it and every default list changes.
export function companyHash(id) {
  const text = String(id ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

// yen a year from a pay in the period it is stated in: 20 working days a month and 8 hours a day are the usual figures of a posting; a figure that is not a positive number, or a period
// that is not one of these (unspecified, week), is no figure
const PER_YEAR = Object.freeze({ year: 1, month: 12, day: 240, hour: 1920 });
// Pay by the hour and by the day is read out of pages that write it in many ways, and it is misread more often than the pay by the month or the year: the pay of a whole 24-hour shift taken for an
// hour (19,338 yen), a day labelled 時給 (14,500 to 21,000). Above these figures it is no figure, which keeps the sort by salary from being led by a misreading.
const TOO_MUCH = Object.freeze({ hour: 10_000, day: 100_000 });
export function annualYen(period, yen) {
  const factor = typeof period === 'string' && Object.hasOwn(PER_YEAR, period) ? PER_YEAR[period] : undefined;
  if (factor === undefined || typeof yen !== 'number' || !Number.isFinite(yen) || yen <= 0) return null;
  return Object.hasOwn(TOO_MUCH, period) && yen > TOO_MUCH[period] ? null : yen * factor;
}

// ---- the pay that a list of postings state ----------------------------------------------------------------------------------------------------------------------------------
// rows: {salary_period, salary_min_jpy, salary_max_jpy} (what a posting states, as the extraction read it). -> {month: {n, p25, median, p75}, year: {...}}, a period only where at least one
// posting states a figure in it: n postings, and the quartiles of the BOTTOM of each stated range (the minimum, or the maximum where only that is stated: one stated figure is both ends, as for
// the salary condition) in yen, rounded; between two figures the quartile is on the straight line between them. Only the pay by the month and by the year is told: the pay by the day and by the hour
// is misread too often (see annualYen) to be handed on as the figure of a list. A posting that states no pay, or none in these periods, is in no n: nothing is made up for it.
export const quantile = (sorted, p) => { // `sorted` ascending, p from 0 to 1; get_company's medians are worked out the same way (company-sheet.mjs)
  const at = (sorted.length - 1) * p, low = Math.floor(at), high = Math.ceil(at);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (at - low));
};
export function statedPay(rows) {
  const bottoms = { month: [], year: [] };
  for (const { salary_period: period, salary_min_jpy: min, salary_max_jpy: max } of rows) {
    const bottom = min ?? max;
    if (Object.hasOwn(bottoms, period) && typeof bottom === 'number' && Number.isFinite(bottom) && bottom > 0) bottoms[period].push(bottom);
  }
  const out = {};
  for (const [period, values] of Object.entries(bottoms)) {
    if (!values.length) continue;
    values.sort((a, b) => a - b);
    out[period] = { n: values.length, p25: quantile(values, 0.25), median: quantile(values, 0.5), p75: quantile(values, 0.75) };
  }
  return out;
}

export const SORTS = Object.freeze(['salary', 'newest', 'experience_fit']);

// the day a posting says it was posted, as YYYY-MM-DD, or null: not a date, or a day after the day the posting was fetched (it cannot have been posted then)
const DAY = /^\d{4}-\d{2}-\d{2}/;
export function postedDate(row) {
  const posted = typeof row.date_posted === 'string' && DAY.test(row.date_posted) ? row.date_posted.slice(0, 10) : null;
  if (posted === null) return null;
  const fetched = typeof row.fetched_at === 'string' && DAY.test(row.fetched_at) ? row.fetched_at.slice(0, 10) : null;
  return fetched !== null && posted > fetched ? null : posted;
}
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// the postings of every company, newest first, and then the turns: the first of each company in the order of their hashes, the second of each, ...
// (Made for lists of 128,000 postings: the turns are kept apart as they are made and each is put in the order of the hashes by itself, which is the order of (turn, hash, company) of one sort over everything,
// since a company has one posting in each turn; an entry is made once with all it holds, and a company with one posting is not sorted. posting-order.test.mjs holds the order to that of the first version.)
function neutral(rows) {
  const byCompany = new Map();
  for (const row of rows) {
    const list = byCompany.get(row.hojin_bango);
    if (list) list.push(row); else byCompany.set(row.hojin_bango, [row]);
  }
  const turns = [];
  for (const [company, list] of byCompany) {
    const hash = companyHash(company);
    const own = list.map((row) => ({ row, date: postedDate(row), turn: 0, hash, company }));
    if (own.length > 1) own.sort((a, b) => (a.date === null) - (b.date === null) || -compare(a.date, b.date) || compare(a.row.final_url, b.row.final_url) || compare(a.row.rid, b.row.rid));
    for (let turn = 0; turn < own.length; turn++) {
      own[turn].turn = turn;
      if (turn < turns.length) turns[turn].push(own[turn]); else turns.push([own[turn]]);
    }
  }
  const entries = [];
  for (const turn of turns) {
    turn.sort((a, b) => a.hash - b.hash || compare(a.company, b.company));
    for (const entry of turn) entries.push(entry);
  }
  return entries;
}

// rows: {rid, hojin_bango, final_url, date_posted, fetched_at, salary_period, salary_min_jpy, salary_max_jpy, required_experience_years} (what a sort does not use may be left out).
// -> the rids in order. sort: undefined (the neutral order), 'salary', 'newest' or 'experience_fit' (which needs `years`, the years of the user). A sort puts the postings that
// have no value for it last, and postings that tie stay in the order they were in: the neutral order, or with keepOrder the order the rows come in (a list that is ranked already,
// which the sort must not undo among postings that tie).
export function orderPostings(rows, { sort, years, keepOrder = false } = {}) {
  if (sort !== undefined && !SORTS.includes(sort)) throw new RangeError(`sort is one of ${SORTS.join(', ')}`);
  if (sort === 'experience_fit' && !(Number.isInteger(years) && years >= 0)) throw new RangeError('experience_fit needs the years asked for: a whole number, 0 or more');
  const entries = keepOrder ? rows.map((row) => ({ row, date: postedDate(row) })) : neutral(rows);
  if (sort === 'newest') {
    entries.sort((a, b) => (a.date === null) - (b.date === null) || -compare(a.date, b.date));
  } else if (sort === 'salary') {
    // Four things, in this order: (1) the pay by the month or the year before the pay by the day or the hour (the latter is misread more often), and the postings with no figure last; (2) within
    // a group the postings that state a minimum before those that state only a maximum; (3) the figure, high to low: the bottom of the stated range, or the top for a maximum alone; (4) the
    // top of the range. What still ties keeps its place.
    for (const entry of entries) {
      const { salary_period: period, salary_min_jpy: min, salary_max_jpy: max } = entry.row;
      entry.bottom = annualYen(period, min ?? max);
      entry.top = annualYen(period, max ?? min);
      entry.group = entry.bottom === null ? 2 : period === 'month' || period === 'year' ? 0 : 1;
      entry.maxOnly = min == null ? 1 : 0;
    }
    // the postings with no figure (group 2) tie, whatever else they state
    entries.sort((a, b) => a.group - b.group || (a.group === 2 ? 0 : a.maxOnly - b.maxOnly || b.bottom - a.bottom || (b.top ?? 0) - (a.top ?? 0)));
  } else if (sort === 'experience_fit') {
    for (const entry of entries) {
      const stated = entry.row.required_experience_years;
      // within the years asked for, nearest first; then the postings that state none, a step behind the farthest of them (no years stated is no block, and it is no best fit either: the server
      // reports what a posting states and leaves the judging to the client, so years are no hard barrier; the review of 2026-10-26 saw about 20,000 postings that state none ahead of every
      // posting that asks 1 or 2 years, when they were as near as the nearest); then above them, the smallest gap first
      entry.fit = Number.isInteger(stated) ? (stated <= years ? [0, years - stated] : [1, stated - years]) : [0, years + 1];
    }
    entries.sort((a, b) => a.fit[0] - b.fit[0] || a.fit[1] - b.fit[1]);
  }
  return entries.map((entry) => entry.row.rid);
}

// ---- does the text ask for experience? ---------------------------------------------------------------------------------------------------------------------------------------
// For a posting that states no years of experience: does its text still ask for experience as a condition of applying (実務経験, 経験者, 〜の経験がある方, 経験必須)? A heuristic, whose
// precision was measured against the labels of a language model on a sample read by hand (the figures are the operator's, outside this repository). FLAGS_VERSION is the version of these rules
// (this function and newGradKind): a table of flags made by rules that the server does not know is not used (flags.mjs; the version before is read, OLDER_FLAGS_VERSIONS_READ), so change it whenever
// a rule changes what it answers.
export const FLAGS_VERSION = 3; // 3: a general statement that experience is not required (statesNoExperienceNeeded) cancels a demand that is not a hard one

// words that turn a sentence into something other than a demand: beginners welcome, experience not asked, only welcome or preferred, experience to be gained or used
const NEGATED = /未経験|経験(?:は|も|を)?(?:不問|問い|問わ)|経験より|経験(?:が|は|も)?(?:なく|ない|無|浅)|経験なし|初心者|歓迎|尚可|優遇|あれば|望ましい|できれば|あると良い|不要|いりません|経験[^。]{0,30}(?:活か|生か|活き|生き)|経験(?:を|が|も)?(?:積|得|身に|通じ|習得|習熟|学べ|学ぶ|養|培)|経験の有無|関わらず|かかわらず|関係なく|活躍|在籍|働いて|働かれて|必要(?:は)?(?:ありません|ない|なし)|必要としません|手当/;
// Phrases that name 経験 without demanding it: experience among the things that are not asked ("経験・学歴不問", "年齢不問・経験年数不問", "経験や年齢は問いません") and pay or a role that goes by
// experience ("ご経験に応じて", "経験・能力を考慮の上決定", "経験によって給与の額を相談"). They negate a sentence when they hold its only 経験; when the sentence has another (営業経験者(業界、経験年数不問),
// 〜の経験をお持ちの方(経験年数は問いません), 実務経験をお持ちの方（ご経験に応じて...）) it is a demand whose years or kind are not asked, or that goes by experience, and it stays one.
const WITH = '(?:[・･、,，/／]|や|と|及び|または|年数|年齢|学歴|資格|学部|学科|性別|国籍|職歴|知識|スキル|能力|実績)';
const NOT_DEMANDED = new RegExp(`経験${WITH}{1,6}(?:は|も|を)?(?:不問|問い|問わ)|経験${WITH}{0,4}(?:に応じ|次第|を考慮|を加味|を踏まえ|(?:によって|により)(?:は|も)?(?:決定|異なり|変わり|変動|賃金|給与|昇給|相談|交渉))`, 'g');
function negated(text) {
  if (NEGATED.test(text)) return true;
  const rest = text.replace(NOT_DEMANDED, '');
  return rest !== text && !/経験/.test(rest);
}
// sentences that demand experience wherever they stand
const STRONG = /経験\s*(?:が)?必須|実務経験(?:が)?必要|経験者(?:のみ|限定|専用|を募集|募集|を求|求む)|(?:^|[\s、，,（(【\[「・])要[^\s、，,。]{0,10}経験|\d+(?:年|か月|ヶ月|カ月)以上の?[^。]{0,20}経験|経験\s*\d+(?:年|か月|ヶ月|カ月)以上/;
// 〜の経験がある方, 〜経験をお持ちの方: a demand outside the sections of preferences
const HAVING = /経験(?:を|が|の)(?:お持ち|おもち|ある|有する|有し|持つ|持って)(?:の)?(?:方|人|者)(?![がはも])/; // not "〜経験がある方が働いています": a sentence about who is there, not about who is wanted
// the words of a heading
const HEAD_EXPERIENCE = /^(?:(?:必須|必要な|必要とする|求める)の?(?:業務|実務|職務|就業|勤務|開発|運用)?経験|(?:業務|実務|職務)?経験[（(【\[]?必須[）)】\]]?)$/; // the whole heading: "必須経験", "必要な業務経験", "経験(必須)"; whatever the section lists asks for it
const HEAD_PAIR = /(?:スキル|経験|能力|資格)[・/／](?:スキル|経験|能力|資格)/; // "スキル・経験": a heading of conditions, unless it also says 歓迎
const HEAD_REQ = /応募(?:資格|条件|要件)|必須|必要(?:な)?(?:スキル|経験|資格|条件|要件)|求める(?:スキル|経験|人材|人物像|方|能力|条件)|対象(?:者|となる方)|応募できる方|資格・経験|経験・資格|資格要件|requirements?|qualifications?|\bmust\b/;
const HEAD_REQ_EXACT = /^(?:資格|条件|要件|必須|経験|スキル|応募資格|応募条件|応募要件|必須条件|必須要件|必須スキル|経験・スキル|スキル・経験|求める人物像|求める方|対象者|こんな方)$/; // a bare word is a heading of requirements only when it is the whole heading
const HEAD_PREF = /歓迎|尚可|優遇|あれば|望ましい|nice to have|preferred|\bwant\b/;
const HEAD_EXAMPLE = /前職|事例|経歴|[例声]$|インタビュー|先輩|メッセージ|口コミ/; // "スタッフ前職例", "社員の声", "履歴書・職務経歴書": what the staff did before, what they say, what to send: no condition
const HEAD_QUALIFIER = /あれば|望ましい|尚可|優遇/; // "求める経験（あれば望ましい）": the heading itself says that it is not a demand
const HEAD_OTHER = /仕事内容|業務内容|職務内容|仕事の内容|給与|待遇|福利厚生|勤務(?:地|時間|条件)|休日|休暇|選考|会社|企業|募集背景|事業内容|研修|教育|キャリア|入社後|ポジション|概要|about|魅力|特徴/;
const MARK = /^[\s　]*[【\[［(（<＜〈「『■□◆◇●○▼▽▲△◎☆★※]/;
const SENTENCE_END = /(?:です|ます|ください|ません|でした|ました|ある|いる|なる|する|れる|せる|ない|たい|。)\s*$/;
const ITEM = /^[・\-*\d①-⑩■□◆◇●○▼▽▲△◎☆★※]/;
const WHOLE_BRACKET = /^[<＜〈【\[［(（「『].{0,28}[>＞〉】\]］)）」』]$/;
const BARE = /[\s　()（）【】\[\]［］<>＜＞〈〉「」『』■□◆◇●○▼▽▲△◎☆★※：:]/g;

// a heading: {kind, rest, head} (rest: what follows the heading on its line; head: the heading itself, before its closing mark) for one that is a heading of a kind we know, {kind: null} for a line in brackets that is none of those
// (〈ご経験〉 is a heading, not a sentence), or null for a line that is no heading. A line that starts with a bullet (・) is an item, never a heading.
function headingOf(trimmed) {
  if (/^[・\-*\d]/.test(trimmed)) return null;
  const closer = trimmed.search(/[】\]］>＞〉」』：:]/);
  let head, rest = '';
  if (closer > 0 && closer <= 18) { head = trimmed.slice(0, closer); rest = trimmed.slice(closer + 1); }
  else if ((MARK.test(trimmed) && trimmed.length <= 18) || trimmed.replace(BARE, '').length <= 10 || WHOLE_BRACKET.test(trimmed)) head = trimmed;
  else if (trimmed.replace(BARE, '').length <= 24 && !SENTENCE_END.test(trimmed)) head = trimmed; // a longer heading, such as 求める能力・経験・資格（あれば望ましい）
  else return null;
  const pref = HEAD_PREF.test(head), req = HEAD_REQ.test(head);
  const kind = HEAD_EXPERIENCE.test(head.replace(BARE, '')) ? 'reqx' : HEAD_QUALIFIER.test(head) || HEAD_EXAMPLE.test(head.replace(BARE, '')) ? 'pref' : pref && req ? 'other' : pref ? 'pref' : req || HEAD_PAIR.test(head) || HEAD_REQ_EXACT.test(head.replace(BARE, '')) ? 'req' : HEAD_OTHER.test(head) ? 'other' : null;
  if (kind) return { kind, rest, head };
  return WHOLE_BRACKET.test(trimmed) ? { kind: null, rest: '', head } : null;
}

// A general statement that experience is not required: 未経験歓迎, 未経験OK, 経験不問, 経験不要, 実務経験は必須ではありません, 経験がなくても, 経験が浅くても. Retrieval pilot 2026-10-20, with a career changer who
// asks for max_years 0: a posting that says outright "※実務経験は必須ではありません" under its list of conditions was left out, because the list names プログラミング経験. The statement wins over a demand that is
// not a hard one; it must be GENERAL, and these are the ways it was found not to be (the sentences that matter were read, not guessed):
//   - narrowed: the experience of an industry, a tool, a product or a skill (業界未経験歓迎, CAD経験は不問, データベース設計経験は必須ではありません, COBOL 経験不問): a letter or a digit right before 未経験 or 経験 narrows it, and
//     so does ASCII and a space before it; 、 is no start of a clause (来期から新しい顧客管理システムを導入予定のため、経験はなくても可), ・ is none except after 学歴 or 年齢 (学歴・経験不問);
//   - a note on one item of a list, in brackets after the item (…に係る知識(実務経験不問), (1)…履修していた方(実務経験不問)): the other items stay demands;
//   - 経験を問わず that is not about who may apply (年齢や経験を問わず、誰でも提案できる職場): it must be followed by a word of welcome or of applying;
//   - said somewhere else than the title or the section of the demand: the tags of a page (特徴 ・未経験ok) and the lines about the other postings of a page (【未経験者歓迎】配達スタッフ) were read, and one in five
//     of them contradicts the page's own conditions (要訪問介護経験, 経験者を対象としています), so only the title and the section of the demand are used.
// FLAGS_VERSION above is the version of these rules.
const GENERAL_EXPERIENCE = '(?:(?:実務|業務|職務|社会人|就業|勤務|ご)(?=経験))?経験';
const OPEN_PHRASES = [
  '(?:完全|全くの|まったくの|職種|ご)?未経験(?:者)?(?:の方)?(?:も|でも|から|からでも|は)?(?:可|ok|歓迎|大歓迎|大丈夫|応募可|挑戦|スタート|活躍)',
  `(?:学歴|年齢|性別|国籍|学部|学科|職歴)(?:・|や|、)+${GENERAL_EXPERIENCE}(?:は|も|を)?(?:不問|問いません)`,
  `${GENERAL_EXPERIENCE}(?:は|も|を)?(?:不問|問いません)`,
  `${GENERAL_EXPERIENCE}(?:を)?問わず(?=[^。]{0,8}(?:歓迎|募集|応募|活躍|採用|どなた))`,
  `${GENERAL_EXPERIENCE}(?:は|も)?(?:一切)?不要`,
  `${GENERAL_EXPERIENCE}(?:は|が)?(?:必須|必要)(?:では|じゃ)?(?:ありません|ない|ございません|なし)`,
  `${GENERAL_EXPERIENCE}(?:が|は)?(?:なくても|無くても|なくとも|浅くても|少なくても|乏しくても|ない方も|ない方でも)`,
];
const OPEN_BOUNDARY = '\\s　※＊*●■◆◇◎○□▼▽▲△☆★✅✔/／|｜。:：;；\\[\\]【】「」『』<>＜＞〈〉';
const NOT_AFTER_ASCII = '(?<![a-z0-9][\\s　]{1,2})';
const OPEN_IN_LINE = new RegExp(`(?:^|(?<=[${OPEN_BOUNDARY}]))${NOT_AFTER_ASCII}(?:${OPEN_PHRASES.join('|')})`, 'iu');
const OPEN_IN_TITLE = new RegExp(`(?:^|(?<=[${OPEN_BOUNDARY}（(]))${NOT_AFTER_ASCII}(?:${OPEN_PHRASES.join('|')})`, 'iu'); // a title may carry it in brackets after the position: 法人営業（未経験歓迎）
// -> does the (folded) line, or title, state it? A statement in brackets after other words of the line is a note on that item and does not count (a title is one statement).
export function statesNoExperienceNeeded(line, { title = false } = {}) {
  const bare = line.replace(/^[\s　・\-*※＊■□◆◇●○▼▽▲△◎☆★✅]+/, ''); // the bullet of an item is not a word before the statement
  const found = (title ? OPEN_IN_TITLE : OPEN_IN_LINE).exec(bare);
  if (!found || title) return found !== null;
  const before = bare.slice(0, found.index);
  const unclosed = (before.match(/[(（]/g) ?? []).length > (before.match(/[)）]/g) ?? []).length;
  return !(unclosed && before.replace(/[(（][^)）]*$/, '').trim() !== '');
}
const OPEN_REACH = 12; // lines, of the non-empty ones, between the demand and the statement in the same section

// -> null, or {unit, state, by} for the sentence that asks (for tests and for looking at what the rule did)
export function asksExperienceWhy(text, title = '') {
  if (newGradKind(title) !== null) return null; // aimed at students: whatever else the page says (a track for people with experience, a note for them), a person with none is who it is for
  const name = fold(title);
  if (name && !negated(name) && (STRONG.test(name) || /経験者/.test(name))) return { unit: name.slice(0, 120), state: 'title', by: 'title' }; // 営業職（経験者）, 【経験者募集】
  let state = 'other', itemsLeft = 0; // itemsLeft: how many more lines of the list under a heading of experience are read
  let section = 0, place = 0; // the number of the section (a heading starts one) and of the line, among the non-empty ones
  const weak = [], opens = []; // the demands that are not hard ones (section, having) and the places of a general statement that experience is not required
  for (const line of fold(text).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    place++;
    let heading = headingOf(trimmed);
    const open = heading?.kind !== 'pref' && statesNoExperienceNeeded(trimmed);
    if (open && heading?.kind) heading = null; // a note that starts with a mark (※実務経験は必須ではありません) is not a heading: it stands in the section it follows
    if (open && state !== 'pref') opens.push({ place, section });
    if (heading?.kind) { state = heading.kind; itemsLeft = 8; section++; }
    else if (!heading && state === 'reqx' && (--itemsLeft < 0 || !ITEM.test(trimmed))) { if (itemsLeft < 0) state = 'other'; continue; } // a section of experience is a short list of items, not the prose after it
    if (heading && !negated(trimmed) && STRONG.test(trimmed)) return { unit: trimmed.slice(0, 120), state, by: 'strong (heading)' };
    for (const unit of (heading ? heading.rest : trimmed).split(/[。！!？?]/)) {
      if (!unit || negated(unit) || statesNoExperienceNeeded(unit)) continue;
      const by = STRONG.test(unit) ? 'strong' : state === 'req' && /経験/.test(unit) ? 'section' : state === 'reqx' ? 'experience section' : state !== 'pref' && HAVING.test(unit) ? 'having' : null;
      if (by === 'strong') return { unit: unit.slice(0, 120), state, by }; // a hard demand (years, 経験必須, 要…経験) is never cancelled
      if (by) weak.push({ unit: unit.slice(0, 120), state, by, section, place });
    }
  }
  if (name && statesNoExperienceNeeded(name, { title: true })) return null; // the title says it
  const demand = weak.find((w) => !opens.some((o) => o.section === w.section && Math.abs(o.place - w.place) <= OPEN_REACH)); // ... or the section of the demand does
  return demand ? { unit: demand.unit, state: demand.state, by: demand.by } : null;
}
export const asksExperience = (text, title = '') => asksExperienceWhy(text, title) !== null;

// ---- the requirements of a posting, as written --------------------------------------------------------------------------------------------------------------------------------
// The lines of a posting under its heading of requirements (応募資格, 必須, 求める人材, Requirements ...), as the page wrote them: rules and no model (the server hands a client the facts of a
// posting and leaves the judging to it). A client that is to say what a posting asks of an applicant needs these lines and not the 3,860 characters (the mean of a read) around them; and the public
// version of the server, which never gives the whole text, gives these lines as short quotes, with the facts, the url and the day, in place of the text. The headings are the ones asksExperience
// already finds (headingOf; the same words, so the two agree on what a section of requirements is), read more strictly where a wrong answer
// costs more: a line opens a section only when it is a heading and nothing else (its words are all words of a heading: "栄養士免許　必須" is a licence and "氏名必須" a field of a form, "（経験・能力を踏まえ、
// 当社規定に" a note on the pay), and what the heading says is preferred (歓迎, Nice to have, Desired) opens nothing.
// A section runs from its heading to the next heading of another kind (the pay, the benefits ...), to a label of the sections that follow (雇用形態, 採用予定人数, 通勤手当, a field of a form, ●〇〇について: short lines of
// the words that pages use for them), or to a paragraph of prose (a line of more than REQUIREMENTS_PROSE characters that is not an item: the legal text of a company, a word on the team), whichever comes first. Its lines are
// kept as written, the heading and the sub-headings (【必須】, 【取得資格】) included, which says what each group of lines is. A heading with nothing under it is no section. Limits, so that the lines stay short quotes: at
// most REQUIREMENTS_MAX_LINES lines and REQUIREMENTS_MAX_CHARS characters in all, each line cut at REQUIREMENTS_MAX_LINE_CHARS with an ellipsis; `truncated` says that something was left out.
//
// The review of 2026-10-26 (a misleading must-have line is worse than none) added these rules to the first version's:
//   - What is welcome is not a must-have, and does not end the section. A line of a section that says welcome or preferred (◇経験ある方は優遇, ※経験者優遇) is told apart as preferred and the section goes on. A heading of what
//     is welcome (【歓迎】, 歓迎スキル, Nice to have, 応募資格：歓迎要件) or a line that leads into a list of it (以下の経験を歓迎します) ends the must-haves, and its lines are preferred to the next heading. The preferred lines have
//     a limit of their own, PREFERRED_MAX_LINES and PREFERRED_MAX_CHARS, and are given only with some must-haves: a posting with welcome and nothing required has no requirements, as before.
//   - "Nothing is required" is a fact and stays among the must-haves, even where it says welcome (特になし（資格のない方も歓迎します）, 不問, 未経験者歓迎！); a heading with such a statement on its own line is a line with content.
//   - The tags of a job board are never must-haves. On a page of the Airワーク template (AIRWORK_LAYOUT: the page starts with 最終更新日： and a date) the bare 経験, スキル and 資格, and any short label with a line of tags
//     under it, label a block of tags (経験 ショートステイ 訪問入浴 ...), with the 求める人材 of the page above them, and open nothing; on any other page the same words are headings of the page. A cloud of tags
//     (isTagCloud) and the keywords under the 〈求める人材〉 of some recruiting systems (isAngleCloud) are not lines of a section.
//   - The application form of the page (formStartOf) and the navigation (BREADCRUMB) are not read: the 必須 of a form labels a field.
//   - A line that the page repeats is given once (a heading comes again only when another has come between), and a section with nothing new in it is left out.
//   - 【取得資格】 inside a section is a sub-heading of it (the licence that is asked for); outside one the same word is not (what is trained for after joining).
//
// The re-review of 2026-10-27 (18 of 20 usable, 12 exact) added the small fixes:
//   - A label between dashes (---魅力---, ＝＝＝会社概要＝＝＝: DASHED) ends the list, as the sections of a posting on hrmos.co are told apart; a dashed heading of requirements (---応募必須条件---) is read as the heading it says.
//   - A button to apply (ご応募はこちら: APPLY_LINK) is dropped; a nothing-is-required line is a fact and never a label (■職種・業界経験一切不問); an item marked (望ましい) or (尚可) is preferred.
//   - On an Airワーク page a label with bullets under it, or a decorated one with a plain "nothing is required" under it (【経験・スキル】 ⭐学歴不問), is a section of the page and not a block of tags.
//   - limits: {maxChars, preferredMaxChars}: the public version quotes 600 characters of must-haves and 300 of preferred lines (EXCERPT_REQUIREMENTS), --source-text full 1,200 and 600.
//
// The third re-review of 2026-10-27 (two regressions and a trade) added:
//   - R1: a line of dates with blanks (2023 年 9 月～ 2026 年 3 月に卒業した方: DATE_RANGE) is no line of tags, so on an Airワーク page it no longer ends the list at the label above it (既卒学生): 11 postings had no lines.
//   - R2: a dashed line ends the list when it names another section (---魅力---, ---配属先情報---); a dashed sub-label of the requirements (--共通--, ＝＝以下の2点に当てはまる方＝＝: SUB_LABEL, with none of the
//     SECTION_WORDS) is a line of it.
//   - R3, the trade: fewer lines of marketing among the must-haves, with the facts kept. The block of a recommendation ends the list after the facts: a banner (＼⭐こんな方にオススメ⭐／) after them, the label of a
//     recommendation (RECOMMEND), a banner of boasting, a bracketed heading that says who is active (ACTIVE). A banner at the head of a list is passed over. A line that says who is active there (★20代・30代活躍中) and a line
//     that is only a quotation of what a candidate may say (QUOTED) are preferred; a heading of what can be put to use (活かせる経験) is preferred once the list has content. Where the line says that nothing is required,
//     welcomes, or has a word of a demand in it (REAL), it is what it says. Tried and left out: a rule for every line led by ★ ⭐ ⏩ (36 lines of marketing fewer, and the wishes of 求める人物像 in a few hundred postings lost).
//   - The notice of an age limit (年齢の条件と理由：あり（…）: AGE_NOTICE) is a demand wherever it stands: behind a block of recommendation it is still read, and among the preferred lines it is a must-have of its own.
//   - Found in the sample that was drawn for it: a line with a mark of an item, blanks and English words (・日本語での読み書きと会話が不自由なく可能なこと / Fluent Japanese for daily work) is an item and not a cloud of tags
//     (the benefits joined behind several marks still are one); and more labels of the sections and the buttons of a page end the list (応募情報, 採用プロセス, 面接地, 勤務期間, 初任給, よくある質問, 続きを見る ...).
export const REQUIREMENTS_MAX_LINES = 12;
export const REQUIREMENTS_MAX_CHARS = 1200;
export const REQUIREMENTS_MAX_LINE_CHARS = 200;
export const PREFERRED_MAX_LINES = 6;
export const PREFERRED_MAX_CHARS = 600;
// the public version quotes less (short quotes): at most this many characters of must-haves and of preferred lines, in place of the 1,200 and 600 of --source-text full; the lines are limited as before
export const EXCERPT_REQUIREMENTS = Object.freeze({ maxChars: 600, preferredMaxChars: 300 });
const REQUIREMENTS_PROSE = 100;
// the words a heading of requirements is made of, once its marks are taken away (BARE); anything else on the line makes it a line of the section and not its heading
const REQ_HEAD_WORDS = /^(?:応募|必須|必要|求める|対象|資格|経験|スキル|能力|条件|要件|人材像|人材|人物像|人物|ライセンス|免許|知識|学歴|こんな|できる|ご|な|の|と|る|方|者|など|等|及び|および|または|・|\/|\(|\)|&|must|have|requirements?|qualifications?|minimum|basic|required|skills?|experience|mandatory|and)+$/;
const EXTRA_PREF = /\b(?:desired|preferred|bonus|optional|plus)\b|あると|あれば/; // what HEAD_PREF does not say
const USEFUL = /活かせる/; // 活かせるスキル・経験: what can be put to use is a plus, once the list has said what is asked; when it is all the list has, it is the list
// the words a heading of what is preferred is made of (歓迎スキル, 歓迎要件, Nice to have, 求める経験（あれば望ましい）); a line such as ◇経験ある方は優遇 or 経験者歓迎 has other words, and is a line
const PREF_HEAD_WORDS = /^(?:歓迎|尚可|優遇|あれば|あると|望ましい|良い|よい|応募|求める|必要|スキル|経験|資格|要件|条件|能力|知識|人物像|人材|ライセンス|免許|学歴|こんな|する|な|の|と|も|方|・|\/|\(|\)|&|等|など|及び|および|または|want|nice|to|have|preferred|desired|bonus|plus|skills?|experience|qualifications?|requirements?|and)+$/i;
const WELCOME = /歓迎|優遇|尚可|あれば|あると(?:良|よ|尚|嬉|望)|望ましい|nice to have|preferred|desired|bonus/i; // a line that says it is not a demand
const TITLE_END = /(?:経験|スキル|資格|条件|要件|能力|知識|免許|ライセンス|人物像|人材|経歴|実績)$/; // a heading of a list ends in the name of what it lists (【あれば活かせる経験】); a statement of welcome ends in the welcome (【未経験・第二新卒歓迎】)
// does the line say welcome with its main words? A note in brackets or a banner (＼…大歓迎／, 【…】) around the words of a demand does not turn the demand into a welcome (…を指導した経験（複数店舗の運営に関わったことがあれば、なお
// 望ましい）; ＼インテリア業界は初めての方も大歓迎／　接客販売の仕事を半年以上経験された方); a line that is only such a note or banner is the welcome. (The text is folded, where ＼ and ／ are \ and /.)
const WELCOME_LABEL = /[(（]\s*[※＊*]?\s*(?:大?歓迎|優遇|尚可|望ましい|あれば(?:尚可|歓迎|望ましい|なお良し)|あると(?:望ましい|良い)|歓迎・尚可|歓迎します|want)\s*[)）]/i; // レジ経験（歓迎）, 基本情報技術者試験合格者（優遇）: the bracket is the label of the line and not a note on it
const welcomes = (line) => { if (WELCOME_LABEL.test(line)) return true; const main = line.replace(/[(（][^)）]*[)）]|\\[^/]*\/|【[^】]*】/g, ''); return WELCOME.test(main.trim() === '' ? line : main); };
// a line that says welcome and also says it is a demand (調理経験必須、店長経験者は歓迎) is read as a demand, whole ("必須ではありません" and "必須条件はありません" say that it is not one)
const HARD = /必須(?!では|じゃ|条件は(?:あり|ござい)|要件は(?:あり|ござい))|必ず|が条件|must\b/i;
// a longer line that names what is asked (◆不動産会社での賃貸仲介の実務経験) is an item even when it has 会社 or 企業 in it; the headings of the other sections (給与, 福利厚生, 研修制度) are short, or in brackets
const ITEM_WORDS = /経験|資格|免許|スキル|能力|知識/;
// the name of a licence or a certificate that has 研修 in it (介護職員初任者研修, 実務者研修, 基礎研修, 研修修了) is no heading of the training section: an item such as ◆ 介護職員初任者研修（旧ヘルパー2級） is read as the item it is
const CERTIFICATE = /(?:初任|実務|有資格|無資格)者研修|基礎研修|研修(?:修了|終了|課程)/g;
const MIXED_WORDS = /^(?:応募|資格|経験|スキル|条件|要件|必須|必要|求める|対象|歓迎|尚可|優遇|want|must|あれば|あると|望ましい|能力|知識|人物像|人材|の|と|・|\/|\(|\)|&|等|など|及び|および|または|ライセンス|免許|学歴|な|方|ご)+$/i; // the words of a heading that is both of requirements and of what is welcome
const LEAD_IN = /下記|以下|次の|左記|右記|こちら/; // a line that leads into a list
// "nothing is required": a fact about the requirements and not a preference, wherever it says welcome as well
const NOTHING_ELSE = /必須(?:条件|要件)?(?:は|も)(?:特に)?(?:あり|ござい)ません|応募資格(?:は|も)(?:特に)?(?:なし|ありません)|(?:資格|学歴|経験)(?:は|も)?(?:なし|不要)|無資格|(?:経験|資格)の?(?:ない|無い|なし)(?:方|かた|人)(?:も|でも)|特になし|特に[^。、]{0,24}?(?:ありません|ございません|ない|なし|問いません|不要)|(?:必要|求め)(?:と)?(?:は)?(?:ありません|ございません|ない|なし)|不問|問いません|不要|いりません|なくても|無くても|なしでも|無しでも|お持ちでない|持っていなくても/;
const nothingRequired = (line) => { const plain = line.replace(/^[\\/\s]+|[\\/\s]+$/g, ''); return NOTHING_ELSE.test(line) || statesNoExperienceNeeded(plain) || (/[・･]/.test(plain) && statesNoExperienceNeeded(plain.replace(/[・･]/g, ' '))); }; // (the banner ＼…／ is \…/ once folded; 学校事務・未経験OK says it too)
// the template of the Airワーク pages (arwrk.net): 最終更新日： on a line, the date on the next. Its bare 経験, スキル and 資格 label a line of tags, and the page's own 求める人材 stands above them
const AIRWORK_LAYOUT = /^\s*最終更新日：[ \t]*\n\s*\d{4}\/\d{1,2}\/\d{1,2}[ \t]*\n/;
const WEAK_BARE = /^(?:経験|スキル|資格|免許)(?:[・/](?:経験|スキル|資格|免許))?$/;
const SUB_HEAD = /^[【[［■◆●〈<＜]?\s*取得資格\s*[】\]］〉>＞]?\s*[:：]?\s*$/; // folded; a sub-heading inside a section, never the start of one
const SAME_AS_REGULAR = /^(?:本採用(?:時)?(?:と)?(?:同様|同じ|同条件)|同条件|同上|変更なし)/; // 条件：本採用時と同様, said of a trial period
// the labels of the sections that come after the requirements, which headingOf does not know (it knows 給与, 福利厚生, 勤務地, 休日, 選考, 会社 ...): a short line that begins with one of them ends the list
const END_LABEL = /^(?:募集要項|雇用形態|雇用区分|契約期間|試用期間|雇用期間|募集職種|募集ポジション|職種|ポジション|仕事内容|業務内容|職務内容|仕事の内容|募集背景|事業内容|会社概要|会社情報|会社名|企業情報|企業概要|企業名|店舗情報|事業所|選考|応募方法|応募期限|応募について|エントリー|採用予定|募集人数|採用人数|採用担当|担当者より|問い合わせ|問合せ|連絡先|所在地|住所|アクセス|交通|入社|その他|備考|補足|注意事項|ご注意|研修制度|教育制度|福利厚生|給与|報酬|年収|月給|賞与|昇給|待遇|諸手当|各種手当|勤務地|勤務時間|勤務条件|勤務曜日|勤務形態|就業時間|就業場所|休日|休暇|年間休日|応募情報|採用プロセス|採用フロー|採用の流れ|応募の流れ|面接地|勤務期間|初任給|アピールポイント|更新日|勤務先の情報|勤務先について|よくある質問|faq|こだわり条件|採用情報|求人情報|関連情報|想定年収|開発環境|技術スタック|部署の雰囲気|職場の雰囲気|チームの雰囲気|benefits?|salary|compensation|location|how to apply|apply|about us|about the|company|responsibilities|job description|equal opportunity|eeo)/;
// and the ones that are the whole line: the allowances, the smoke-free workplace, what to send, the fields of an application form (氏名必須: a form, not a requirement)
const END_EXACT = /^(?:通勤手当|交通費|受動喫煙対策|敷地内禁煙|賃金|働く環境|職場環境|提出書類|応募書類|勤務先情報|配属先情報|社員割引|社会保険|労働条件\d?|制服貸与|退職金|続きを見る|もっと見る|無料登録する|otherinformation|search条件を選んで検索)$/;
const FORM_FIELD = /^(?:氏名|お名前|ふりがな|フリガナ|メールアドレス|電話番号|生年月日|現住所|郵便番号|学校名|卒業年)(?:必須|任意)?$/; // (性別 is not one: "性別 不問" is a line of a table of conditions)
const ABOUT_LABEL = /^.{2,30}(?:について|とは|のご紹介|のご案内|の紹介)$/; // ●〇〇グループについて, ■会社について: the next section, when it stands behind a mark
const DASHED = /^[-=─━]{2,}\s*(.*[^\s\-=─━])\s*[-=─━]{2,}$/; // ---魅力---, ---働く環境について---, ＝＝＝会社概要＝＝＝ (folded): a label of a section, with its words between the dashes
const APPLY_LINK = /(?:応募|エントリー)(?:は|を)?こちら(?:から|より)?\s*[>＞»›→▶]*$/; // ご応募はこちら: a button, not a requirement
const BREADCRUMB = /^[・\s]*(?:home|top|ホーム|トップ(?:ページ)?)\s*[>＞»›]/i; // ・HOME> : the navigation of a page, not a section of it
const ABOUT_EN = /^about\s+\S.{0,60}$/i; // About Quillfen Kitchen Equipment: the English section about the company
const SECTION_MARK = /^[■◆●▼◎【[［]/;
const LETTER = /[\p{L}\p{N}]/u;
const ITEM_LINE = /^[・\-*\d①-⑩■□◆◇●○▼▽▲△◎☆★※〇◯✅✔☑⭐⏩➤➡▶►]/;
const ITEM_MARK = /^(?:[・\-*①-⑩■□◆◇●○▼▽▲△◎☆★※〇◯✅✔☑⭐⏩➤➡▶►]|\d+[.)．）])/; // a bullet, or a number with its stop; not a line that begins with a figure (2級電気工事施工管理技士)
const DECORATED = /^[【[［■◆●〈<＜]/; // a label that the page decorated: 【経験・スキル】 (the bare 経験 of a board is not)
const BULLET_LINE = /^[・\-*\d①-⑩]/; // an item that is a line of the section; a label may stand behind a mark (■雇用形態■)
// R2: a dashed label ends the list because it names another section of the posting (---魅力---, ---配属先情報---: 7,640 of them, in hrmos.co pages); a dashed line that is a sub-label of the requirements
// (--共通--, --領域別（...）--, ＝＝以下の2点に当てはまる方＝＝) is one of its lines. The words of a sub-label are few and generic; anything else between dashes is the name of a section.
const SUB_LABEL = /共通|領域|別$|以下|下記|次の|いずれか|当てはまる|満たす|該当/;
const SECTION_WORDS = /会社|企業|概要|配属|魅力|環境|選考|フロー|業務|仕事|福利|待遇|給与|制度|研修|キャリア|紹介|メッセージ|インタビュー|特徴|働き方|背景|応募方法|事業|案内|について|とは|サポート|支援|詳細|問合せ|問い合わせ|ポイント|数字|雰囲気|職場|注意|その他|備考|理念|ビジョン|採用|入社|流れ|スケジュール|勤務|休日|休暇|募集内容|開催|説明会|見学|アクセス|所在地|職種|ご応募|エントリー/;
// R3: what is marketing and not a requirement, among the lines that follow the facts of a section. A banner (＼⭐こんな方にオススメ⭐／: folded, \...\/ with a few marks around it), a short label of a recommendation (✨ 向いている人 ✨)
// and a heading in brackets that says who is active there (【花屋やパン屋から来た先輩も活躍中！】) begin a block of that, and end the list; a line that says who is active (★20代・30代活躍中) is no demand and a
// line that is only a quotation of what a candidate may say (「ものづくりに興味がある」) is not one either: they are preferred. (A line led by ★ ⭐ or ⏩ is a line like any other: the wishes of 求める人物像
// are written with them, and a rule that demoted them with the marketing took 36 lines of marketing and the wishes of a few hundred postings.) A banner at the head of a list is passed over.
const BANNER = /^[^\p{L}\p{N}\\]{0,4}\\.+\/[^\p{L}\p{N}/]{0,4}$/u;
const RECOMMEND = /(?:こんな|このような)(?:方|人)[にへがはを]?(?:オススメ|おすすめ|お勧め|ピッタリ|ぴったり|向いて|最適)|向いて(?:い)?る(?:人|方)|オススメ(?:の?(?:方|人))$/; // ＜このような方おすすめ＞, ✅こんな方に向いています, ✨ 向いている人 ✨: the label of a block of recommendation, not a sentence that has ピッタリ in it
const RECOMMEND_WORDS = /オススメ|おすすめ|お勧め|ピッタリ|ぴったり|向いて/; // in a banner (＼工場デビューにおすすめ！／)
const ACTIVE = /活躍中(?![のを]?[方者人])|活躍して(?:い)?(?:る|ます|おります)(?![方者人])|多数活躍|活躍されて(?:い)?ます/;
const QUOTED = /^[「『][^」』]*(?:したい|たい|好き|得意|興味|ある|いい|良い)[！!]?[」』]$/; // 「ものづくりに興味がある」: what a candidate may say
const REAL = /必須|必ず|免許|資格|以上|以下|歳|学歴|卒業|英語|日本語|TOEIC|ビザ|語学|\d\s*年|経験者/; // words of a demand
// the notice of an age limit that the law asks of a posting (年齢の条件と理由：あり（例外事由1号・60歳未満（定年のため））) is a demand wherever it stands in the section: behind a block of recommendation, which ends
// the list, it is still read, and among the preferred lines it is a must-have of its own and not a preference
const AGE_NOTICE = /^年齢の条件と理由\s*[:：]\s*あり/;
// a cloud of tags (the keywords that a job board hangs on a page): eight words or more separated by 、 or six or more by blanks, with no sentence in them; a list that says "any of" is a list of requirements
const MARKS_JOINED = /[■□◆◇●○▼▽▲△◎☆★〇◯✅✔☑⭐]/g;
const NOT_A_CLOUD = /いずれか|以上|以下|歓迎|必須|方$|こと$|できる|ある|[。！!？?]/;
function isTagCloud(line) {
  if (NOT_A_CLOUD.test(line) || line.length > 600) return false;
  const commas = line.split(/[、,，]/).map((one) => one.trim()).filter(Boolean);
  if (commas.length >= 8 && commas.every((one) => one.length <= 24)) return true;
  const blanks = line.split(/[ \u3000]+/).filter(Boolean);
  const oneItem = ITEM_MARK.test(line) && (line.match(MARKS_JOINED)?.length ?? 0) < 2; // ・日本語での読み書きと会話が不自由なく可能なこと / Fluent Japanese for daily work: an item of the list, not the benefits joined behind their marks
  return !oneItem && blanks.length >= 6 && blanks.every((one) => one.length <= 24 && !/[、,，：:]/.test(one)) && (line.match(/[^\x00-\x7f]/g)?.length ?? 0) >= line.length * 0.3;
}
// the 〈求める人材〉 of the pages of some recruiting systems (with these angle brackets) is followed by the keywords of the page's data joined by 、, two words or more: a cloud of tags, not a requirement
const ANGLE_PEOPLE = /^〈\s*求める人材\s*〉$/;
const isAngleCloud = (line) => !ITEM_MARK.test(line) && !NOT_A_CLOUD.test(line) && line.split(/[、,，]/).map((one) => one.trim()).filter(Boolean).filter((one) => one.length <= 28).length >= 2;
// a line of tags: two words or more separated by blanks, with no punctuation and no mark of an item (the tags of a job board are not sentences)
const DATE_RANGE = /\d\s*年|\d\s*月|[~～〜]/; // 2023 年 9 月～ 2026 年 3 月に卒業した方: dates with blanks are not tags
const isTagLine = (line) => line !== undefined && !ITEM_MARK.test(line) && !DATE_RANGE.test(line) && !/[。、，,：:（）()]/.test(line) && line.split(/[ \u3000]+/).filter(Boolean).length >= 2 && line.split(/[ \u3000]+/).every((one) => one.length <= 24);
function nextLineOf(lines, at) {
  for (let i = at + 1; i < lines.length && i <= at + 3; i++) { const trimmed = lines[i].trim(); if (trimmed) return trimmed; }
  return undefined;
}

// -> {lines, preferred?, truncated?} or null: the lines under the headings of requirements of `text`, as written (see above). limits: {maxChars, preferredMaxChars}, the characters in all of the must-haves and of the
// preferred lines (EXCERPT_REQUIREMENTS for the public version; the defaults are REQUIREMENTS_MAX_CHARS and PREFERRED_MAX_CHARS)
export function requirementsOf(text, { maxChars = REQUIREMENTS_MAX_CHARS, preferredMaxChars = PREFERRED_MAX_CHARS } = {}) {
  if (typeof text !== 'string' || text === '') return null;
  const tagLayout = AIRWORK_LAYOUT.test(text.length > 400 ? text.slice(0, 400) : text);
  const musts = [], prefs = []; // runs, each an array of {line, heading: true for a heading, cut: the line was cut}; prefs also holds each welcome line met inside a section, alone
  let must = null, mustContent = 0, pref = null, prefContent = 0; // the run being read, and the lines of it that are no headings; at most one of the two is open
  let behindBlurb = false; // the list was ended by a block of recommendation, and no other section has begun since
  const closeMust = () => { if (must) musts.push(must); must = null; };
  const closePref = () => { if (pref) prefs.push(pref); pref = null; };
  const item = (trimmed, heading) => (trimmed.length > REQUIREMENTS_MAX_LINE_CHARS ? { line: `${trimmed.slice(0, REQUIREMENTS_MAX_LINE_CHARS)}…`, heading, cut: true } : { line: trimmed, heading });
  const all = text.split('\n');
  const end = formStartOf(all);
  for (let at = 0; at < end; at++) {
    const trimmed = all[at].trim();
    if (!trimmed || !LETTER.test(trimmed)) continue; // a blank, or a line of decoration only (￣￣￣￣, ━━━━)
    const plain = fold(trimmed);
    if (APPLY_LINK.test(plain)) continue; // a button to apply is no line of a section, and does not end it
    if (AGE_NOTICE.test(plain) && (pref !== null || behindBlurb)) { musts.push([item(trimmed, false)]); continue; } // the notice of an age limit is a demand of its own, not a preferred line and not lost behind a recommendation
    const dashed = DASHED.exec(plain); // ---魅力---: the line is read for the words between the dashes, and is written as the page wrote it
    const folded = dashed === null ? plain : dashed[1];
    const dashedCore = dashed === null ? '' : folded.replace(/[(（][^)）]*[)）]/g, '');
    const dashedSubLabel = dashed !== null && SUB_LABEL.test(dashedCore) && !SECTION_WORDS.test(dashedCore); // --共通--: a line of the requirements
    const h = headingOf(folded);
    const bareHead = h === null ? '' : h.head.replace(BARE, '');
    const mixed = h !== null && h.kind === 'other' && HEAD_PREF.test(h.head) && HEAD_REQ.test(h.head) && MIXED_WORDS.test(bareHead); // 応募資格（歓迎）: a heading of requirements that says it is the part that is welcome; 調理経験必須、店長経験者は歓迎 is a line
    // a heading of what the staff did before or said ("スタッフ前職例", "社員の声") is a section of something else, whatever its words
    const kind = h === null ? null : h.kind === 'pref' && HEAD_EXAMPLE.test(bareHead) && !HEAD_QUALIFIER.test(h.head) ? 'other' : h.kind === 'other' && !mixed && (!HEAD_OTHER.test(bareHead.replace(CERTIFICATE, '')) || (bareHead.length > 12 && !WHOLE_BRACKET.test(folded) && ITEM_WORDS.test(bareHead))) ? null : h.kind;
    const reqKind = kind === 'req' || kind === 'reqx';
    const restSaysNothing = reqKind && h.rest.trim() !== '' && nothingRequired(h.rest);
    const useful = reqKind && USEFUL.test(h.head) && must !== null && mustContent > 0;
    const prefForm = mixed || useful || (reqKind && ((HEAD_PREF.test(h.rest) && !restSaysNothing) || EXTRA_PREF.test(h.head))); // "応募資格：歓迎要件", "Desired qualifications"
    const below = tagLayout ? nextLineOf(all, at) : undefined; // (a label of tags has plain tags under it: bullets and "nothing is required" under 【経験・スキル】 are the page's lines)
    const tagHead = tagLayout && h !== null && WEAK_BARE.test(bareHead) && !(below !== undefined && (ITEM_MARK.test(fold(below)) || (DECORATED.test(trimmed) && nothingRequired(fold(below)))));
    const tagLabel = tagLayout && !tagHead && trimmed.length <= 12 && !ITEM_MARK.test(folded) && isTagLine(below); // 事業への興味, 好みのワークスタイル: any short label with a line of tags under it, on such a page
    const opens = reqKind && !prefForm && !tagHead && REQ_HEAD_WORDS.test(bareHead) && !SAME_AS_REGULAR.test(h.rest.trim());
    if (tagHead || (tagLabel && !opens)) { closeMust(); closePref(); continue; } // a label of a line of tags: it ends what was read, and the tags are not read
    if (opens) {
      closePref();
      behindBlurb = false;
      if (must === null) { must = []; mustContent = 0; }
      // a heading with "nothing is required" on its line is a line with content, and so is a heading inside a section that has its first item on its line (必須：英会話スキル）; one that starts a section needs a line under it
      const carries = restSaysNothing || (must.length > 0 && h.rest.trim() !== '');
      must.push(item(trimmed, !carries));
      if (carries) mustContent++;
      continue;
    }
    if (must !== null && SUB_HEAD.test(folded)) { must.push(item(trimmed, true)); continue; }
    const leadsIn = trimmed.length <= 80 && LEAD_IN.test(folded) && WELCOME.test(folded) && !nothingRequired(folded);
    const startsPreferred = prefForm || (kind === 'pref' && !nothingRequired(folded) && (PREF_HEAD_WORDS.test(bareHead) || (TITLE_END.test(bareHead) && (WHOLE_BRACKET.test(folded) || bareHead.length <= 14) && !/[はがをも]/.test(bareHead)))) || leadsIn;
    if (must === null && pref === null) { // outside a section only the start of a list of what is welcome matters: it is kept if some must-haves are found
      if (startsPreferred) { const content = !leadsIn && h !== null && h.rest.trim() !== ''; pref = [item(trimmed, !content)]; prefContent = content ? 1 : 0; behindBlurb = false; } else if (h !== null) behindBlurb = false; // (the heading of another section)
      continue;
    }
    // inside a section: it ends at a heading of another kind, at the label of the sections that follow, and at a paragraph of prose
    const bare = folded.replace(BARE, '');
    const unbulleted = !BULLET_LINE.test(folded);
    const label = !nothingRequired(folded) && ((unbulleted && (FORM_FIELD.test(bare) || END_EXACT.test(bare)))
      || (h === null && bare.length <= 14 && unbulleted && END_LABEL.test(bare))
      || (h !== null && h.kind === null && bare.length <= 16 && SECTION_MARK.test(folded)) // 【職種】, 【responsibilities】: a short bracketed label of a heading that headingOf does not know is the next section; a note in parentheses or a quotation is not
      || (reqKind && h.rest.trim() !== '' && SAME_AS_REGULAR.test(h.rest.trim()))
      || BREADCRUMB.test(folded) || ABOUT_EN.test(folded)
      || (SECTION_MARK.test(folded) && bare.length <= 32 && ABOUT_LABEL.test(bare)));
    const prose = (pref !== null ? prefContent : mustContent) > 0 && !ITEM_LINE.test(folded) && trimmed.length > REQUIREMENTS_PROSE;
    const banner = BANNER.test(folded);
    const content = pref !== null ? prefContent : mustContent;
    const blurb = ((bare.length <= 24 && RECOMMEND.test(folded)) || (banner && (RECOMMEND_WORDS.test(folded) || ACTIVE.test(folded) || content > 0)) || (WHOLE_BRACKET.test(folded) && ACTIVE.test(folded))) && !nothingRequired(folded) && !welcomes(folded) && !REAL.test(folded);
    if (banner && !blurb && !startsPreferred && !nothingRequired(folded) && !welcomes(folded) && !REAL.test(folded)) continue; // a banner at the head of a list says nothing (＼工場デビュー応援！／): it is passed over
    const endsHere = (kind === 'other' && !mixed) || label || prose || (dashed !== null && !startsPreferred && !dashedSubLabel);
    const endsAtBlurb = blurb && !startsPreferred;
    if (endsHere || endsAtBlurb) { closeMust(); closePref(); behindBlurb = endsAtBlurb && !endsHere; continue; }
    if (startsPreferred) { // what is welcome: the must-haves end here, and the lines under it are preferred
      closeMust();
      const content = !leadsIn && h !== null && h.rest.trim() !== '';
      if (pref === null) { pref = []; prefContent = 0; }
      pref.push(item(trimmed, !content));
      if (content) prefContent++;
      continue;
    }
    if (isTagCloud(trimmed) || (must !== null && pref === null && ANGLE_PEOPLE.test(must.findLast((one) => one.heading)?.line.trim() ?? '') && isAngleCloud(trimmed))) continue; // the keywords of a job board are no line of a section
    if (pref !== null) { pref.push(item(trimmed, false)); prefContent++; continue; }
    const demandless = !nothingRequired(folded) && !HARD.test(folded);
    if (demandless && (welcomes(folded) || (ACTIVE.test(folded) && !REAL.test(folded)) || QUOTED.test(trimmed))) { prefs.push([item(trimmed, false)]); continue; } // a welcome line among the must-haves, a line that says who is active, a quotation: preferred, and the section goes on
    must.push(item(trimmed, false));
    mustContent++;
  }
  closeMust();
  closePref();
  const required = assemble(musts, REQUIREMENTS_MAX_LINES, maxChars);
  if (required.lines.length === 0) return null;
  const welcome = assemble(prefs, PREFERRED_MAX_LINES, preferredMaxChars);
  return { lines: required.lines, ...(welcome.lines.length ? { preferred: welcome.lines } : {}), ...(required.truncated || welcome.truncated ? { truncated: true } : {}) };
}

// where the application form of the page begins, or the number of lines when it has none: a field of it (氏名必須) with two more fields in the lines after it. What follows is the form, whose 必須 label its fields and
// are no requirements ("お持ちの資格 必須 ※該当する資格をすべて選んでください"); the lines before it that only label the first field (求人票名, 必須) go with it.
const FORM_LABEL = /^(?:氏名|お名前|ふりがな|フリガナ|メールアドレス|電話番号|生年月日|現住所|郵便番号|学校名|卒業年)(?:\s*(?:必須|任意))?$/;
const REQUIRED_BADGE = /^(?:必須|任意)$/;
function formStartOf(lines) {
  const fields = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length <= 12 && trimmed !== '' && FORM_LABEL.test(fold(trimmed))) fields.push(i);
  }
  for (let k = 0; k + 2 < fields.length; k++) {
    if (fields[k + 2] - fields[k] > 40) continue;
    let start = fields[k], steps = 0;
    for (let j = start - 1; j >= 0 && steps < 3; j--) { // the lines that label the first field: a badge, and the name of the field above it
      const trimmed = lines[j].trim();
      if (!trimmed) continue;
      const below = lines.slice(j + 1, start).map((line) => line.trim()).find(Boolean);
      if (REQUIRED_BADGE.test(trimmed) || (trimmed.length <= 10 && below !== undefined && REQUIRED_BADGE.test(below))) { start = j; steps++; } else break;
    }
    return start;
  }
  return lines.length;
}

// the key by which a line is the same line again: its words, without the mark of the item and the blanks
const keyOf = (line) => fold(line).replace(/^[\s・\-*■□◆◇●○▼▽▲△◎☆★※〇◯]+/, '').replace(/^\d+[.)．）]\s*/, '').replace(/\s+/g, ' ').trim();

// runs -> the lines in order, each line once, within the limits. A run keeps its headings only if something new stands under them (a heading with nothing under it is dropped), and a heading directly after
// the same heading is not said again; a heading that comes back after another is.
function assemble(runs, maxLines, maxChars) {
  const seen = new Set(), lines = [];
  let chars = 0, truncated = false, latest = null, full = false;
  for (const run of runs) {
    if (full) break;
    const fresh = run.filter((one) => {
      if (one.heading) return true;
      const key = keyOf(one.line);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    while (fresh.length && fresh.at(-1).heading) fresh.pop();
    if (!fresh.some((one) => !one.heading)) continue;
    for (const one of fresh) {
      if (one.heading) {
        const key = keyOf(one.line);
        if (key === latest) continue;
        latest = key;
      }
      if (lines.length >= maxLines || chars + one.line.length > maxChars) { truncated = full = true; break; }
      lines.push(one.line);
      chars += one.line.length;
      if (one.cut) truncated = true;
    }
  }
  return { lines, truncated };
}
