// Normalised employment type of a job posting, by rules only (no model, no network).
//
//   classifyEmployment({employment_type, title, text, page_type}) -> {types, source, evidence}
//   isPartTimeOnly(types, page_type) -> boolean
//
// types     the employment types the posting offers, in this order: regular (正社員), contract (契約社員), part_time (パート・アルバイト), dispatch (派遣),
//           outsourcing (業務委託), intern, other. [] = unspecified: the posting does not say, and nothing is guessed.
// source    where the answer came from: 'raw' (the employment_type column), 'text' or 'title'; null when types is empty
// evidence  the value or the line the answer rests on (at most 120 characters)
// page_type optional, jobs.page_type: 'jd_list' makes it a list page (see below)
//
// The principle: only what the posting says explicitly about this job counts, otherwise it is unspecified. Three sources are asked in turn, the first that names a type decides:
//   1. raw    the employment_type column. JSON-LD values mean what Google's JobPosting documentation says for Japan (CONTRACTOR is 契約社員, TEMPORARY is 派遣社員, ...), free
//             text is read by its words (正社員, パート, 派遣, Regular ...). Nothing, OTHER, a word about the worker and not the contract (Employee, 社員, 新卒) and the text of
//             a search form (a drop-down that offers すべて and then the types) name no type, and the next source is asked.
//   2. text   a labelled line, never a sentence that only mentions a type: 雇用形態 (and its synonyms), then 勤務形態, 契約期間; and the heading that one recruiting platform
//             starts with its own category ([アルバイト・パート] カフェスタッフ), which comes first.
//   3. title  a type in brackets, between separators or in front of 求人 / 募集 / 採用.
// Three exceptions to the order:
//   - The page's own line for the posting (the platform heading, a 雇用形態 label) outweighs a raw value that differs from it, because raw JSON-LD is often one value for a whole
//     site (one site writes CONTRACTOR,TEMPORARY on every posting, another FULL_TIME). The source is then 'text' and the raw value stays at the end of the
//     evidence ("雇用形態: 正社員 [raw: CONTRACTOR,TEMPORARY]"). Where they agree raw stays the source. A title marker, 勤務形態 and 契約期間 never override raw.
//   - A title never takes the place of raw or of the page, but where they leave the posting part-time only and the title names another type as an offer (…（正社員）), the title is
//     added ("PART_TIME [title: (正社員)]"): such a posting is not part-time only.
//   - A list page (page_type jd_list: a page that covers several postings) has no first line or title that says what they all are. Every place where it states a type counts
//     and the answer is the union: raw, every labelled line and filter option, every bracketed type or "<type>求人" in a short line ([契約社員]受付スタッフ,
//     倉庫作業【パート】, 正社員・派遣の求人), the title. isPartTimeOnly() is never true for it.
// In every source the type a posting may turn into (正社員登用), the one it started from (アルバイトから), a probation in another type, a type that is only allowed (アルバイト可),
// a condition (経験により) and a denial (派遣・請負ではない) are not offers. 常勤 and full time say the hours, not the contract: they count when nothing stronger is there, and next
// to a strong word only as an entry of a list of their own (常勤・非常勤, 常勤/パート, フルタイム パート), not joined to it (常勤パート) or after it (契約社員（フルタイム）); never in a title.
// Known limits: a page kept on one line has no labelled line to read (the texts of the database all have line breaks); a bare type line without a label (【ポジション】 /
// 正社員（期間の定め無し）) is not read; a list page also states what its menus say (正社員の求人, ボランティア募集); the Airwork titles 【インターンシップ＆キャリア】 mark events
// (job-experience days, company briefings), not jobs, and are intern for now.
export const EMPLOYMENT_TYPES = ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other'];

// The JSON-LD employmentType values, as Google's JobPosting documentation defines them in Japanese
// (https://developers.google.com/search/docs/appearance/structured-data/job-posting?hl=ja): FULL_TIME フルタイム, PART_TIME パートタイム,
// CONTRACTOR 契約社員, TEMPORARY 派遣社員, INTERN インターンシップ, VOLUNTEER ボランティア, PER_DIEM 日雇い.
const ENUM = { FULL_TIME: 'regular', PART_TIME: 'part_time', CONTRACTOR: 'contract', TEMPORARY: 'dispatch', INTERN: 'intern', VOLUNTEER: 'other', PER_DIEM: 'other' };
const ENUM_TOKEN = new RegExp(`${Object.keys(ENUM).join('|')}|OTHER`, 'g'); // not split on separators: some sites run two values together (FULL_TIMEPART_TIME)

// ---- the words of free text --------------------------------------------------------------------------------------------------------------------------------
// A word is consumed when it is found (replaced by a blank), so the shorter word inside it cannot match again: 非常勤 is found before 常勤, 契約社員 before 社員.
// Strong words name a type. Weak words (常勤, full time) say how many hours, not which contract: they count when no strong word is there, and next to one only as an
// entry of a list of their own (常勤・非常勤, 常勤/パート, フルタイム パート), never joined to it or inside a phrase (常勤パート, フルタイムの契約社員, 契約社員（フルタイム）).
const STRONG = [
  ['dispatch', /紹介予定派遣|無期雇用派遣|人材派遣|派遣(?!先|元|会社|法)/g],
  ['outsourcing', /業務委託|業務請負|請負|個人事業主|フリーランス|\bfreelance\w*/gi],
  ['intern', /インターンシップ|インターン|\binterns?\b|\binternship\b|\bco-?op\b/gi],
  ['contract', /契約社員|契約職員|契約スタッフ|有期(?:契約|雇用|社員|職員)|有期間社員|期間(?:社員|従業員|工|限定社員)|嘱託|臨時(?:社員|職員)|任期(?:制|付)|\bcontract(?:or)?\b|fixed[ -]term/gi],
  ['part_time', /非常勤|パート(?:タイマー|タイム|社員|職員|労働者|スタッフ)|(?<!エキス|ア|デ|コン)パート(?!ナー|メント)|アルバイト|(?<!ギガ|メガ|テラ|キロ|ペタ)バイト(?!ル)|part[ _-]?time/gi],
  ['regular', /正社員|正職員|(?<!非)正規(?:社員|職員|従業員|雇用)|正行員|\bregular\b|\bpermanent\b/gi],
  ['other', /ボランティア|\bvolunteer\b|日雇い?|per[ _]diem/gi],
];
const WEAK = [['regular', /常勤|フルタイム|full[ _-]?time/i]];
const BARE_WEAK = /^(?:常勤|フルタイム|full[ _-]?time)(?:職員|社員|職)?$/i; // an entry of a list that is nothing but such a word: 常勤, 常勤職員, フルタイム, Full-time
const TYPE_WORD = STRONG.map(([, re]) => re.source).join('|');

// Words that turn a type into something else than the offer: the type a posting may turn into (正社員登用), the type it started from (アルバイトから),
// and a type that is only allowed (アルバイト可). They are cut out of the clause, the rest of it stays.
const NOT_AN_OFFER = [
  /(?:正社員|正規社員|正職員|正規職員|正規|社員)(?:へ?の|に)?(?:登用|転換|化|移行|切替|切り替え|昇格|ステップアップ|なれる|になる|を目指|目指)/g,
  /無期(?:雇用)?転換/g,
  /(?:アルバイト|パート|契約社員|派遣社員|派遣|嘱託|業務委託)(?:から|より)/g,
  new RegExp(`(?:${TYPE_WORD})(?:も|でも)?(?:可|OK|歓迎)`, 'gi'),
];
// From one of these on, a clause is about a probation period or the first months: the types after it are not the offer, those before it are.
const PROBATION = /試用|試雇|試傭|見習い?期間|トライアル期間|お試し期間|入社(?:後|から|時は|半年|\d+[ヶカか]月)|採用後|入職後|最初の|当初|当期は|はじめの|初めの/;
// A clause with one of these says something about a condition or a denial: none of the types in it is offered.
const NOT_OFFERED_CLAUSE = /により|によって|に応じ|応じて|場合|可能性|相談(?!員)|可能|ことがあ|こともあ|ございます|ではない|ではあり|ではござ|でありません|ではなく|以外|不可|対象外|含みません/;

const normalise = (s) => String(s ?? '').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();

// A value is cut into clauses at 、 。 ; ※ and so on, and a (bracketed) part is a clause of its own, inside the clause it stands in:
// 正社員（尚、試用期間(3ヶ月)は契約社員） -> 正社員 / 尚 / 試用期間は契約社員 / 3ヶ月
const OPEN = '([【「『〈《<', CLOSE = ')]】」』〉》>', BREAK = /[。、,;；※*\n→]/;
function parseClauses(s, from = 0, depth = 0) {
  const clauses = [];
  let cur = { text: '', parts: [] }, i = from;
  for (; i < s.length; i++) {
    const c = s[i];
    if (OPEN.includes(c)) {
      const inner = parseClauses(s, i + 1, depth + 1);
      cur.parts.push(...inner.clauses);
      i = inner.next;
    } else if (CLOSE.includes(c)) {
      if (depth > 0) break;
    } else if (BREAK.test(c)) {
      clauses.push(cur);
      cur = { text: '', parts: [] };
    } else cur.text += c;
  }
  clauses.push(cur);
  return { clauses, next: i };
}

// the text of the clauses that offer something, in lists: the clauses of one level (of the value, or of one bracket) are one list
function offered(clauses, groups = []) {
  const level = [];
  groups.push(level);
  for (const c of clauses) {
    const probation = c.text.search(PROBATION);
    let t = probation >= 0 ? c.text.slice(0, probation) : c.text;
    if (!NOT_OFFERED_CLAUSE.test(t)) {
      for (const re of NOT_AN_OFFER) t = t.replace(re, ' ');
      level.push(t);
    }
    if (c.parts.length) offered(c.parts, groups);
  }
  return groups;
}

// The entries of a list as [start, end) in s: 常勤・非常勤, 常勤/パート, フルタイム パート. A blank between two ASCII letters or digits is no break (Full-time Contract).
const MARK = '\u0001'; // stands for a strong word that was found, as long as the word, so that the entries keep their places
const SEPARATOR = /[・/,、|;；+&＆]|\s+|または|もしくは|又は|および|及び/g;
const LEADING = /^[\s・•●○■□▪\d①-⑳.)）]+/;
function entries(s) {
  const out = [];
  let start = 0;
  for (const m of s.matchAll(SEPARATOR)) {
    if (/^\s+$/.test(m[0]) && /[A-Za-z0-9]/.test(s[m.index - 1] ?? '') && /[A-Za-z0-9]/.test(s[m.index + m[0].length] ?? '')) continue;
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, s.length]);
  return out;
}

// -> the Set of types the words of one value name. withWeak: 常勤 and full time count (a title is not told its hours that way)
function scan(value, { withWeak = true } = {}) {
  const strong = new Set(), weak = new Set();
  for (const level of offered(parseClauses(normalise(value)).clauses)) {
    const original = level.join('・');
    let masked = original;
    for (const [type, re] of STRONG) masked = masked.replace(re, (m) => { strong.add(type); return MARK.repeat(m.length); });
    const listed = masked.includes(MARK); // a strong word in the list: a weak word that is an entry of its own is a type of its own
    for (const [a, b] of entries(original)) {
      const entry = masked.slice(a, b);
      if (entry.includes(MARK)) continue; // 常勤パート, フルタイムの契約社員: the hours of that word
      for (const [type, re] of WEAK) if (re.test(entry)) (listed && withWeak && BARE_WEAK.test(entry.replace(LEADING, '').trim()) ? strong : weak).add(type);
    }
  }
  return strong.size || !withWeak ? strong : weak;
}

// The words of a search form that a scraper took for the value: the options of a drop-down (すべて, then the types), an instruction.
const FORM_TEXT = /すべて|全て|こだわらない|指定なし|選択|選ぶ|絞り込/;
const HTML_TAG = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/gi;

function fromRaw(value) {
  const found = new Set();
  const s = normalise(String(value ?? '').replace(HTML_TAG, '\n'));
  if (FORM_TEXT.test(s)) return found;
  for (const type of scan(s.replace(ENUM_TOKEN, (token) => { if (ENUM[token]) found.add(ENUM[token]); return ' '; }))) found.add(type);
  return found;
}

// ---- the title ---------------------------------------------------------------------------------------------------------------------------------------------
// A title names a type in three ways that cannot be mistaken for a word of the job: in brackets with nothing else but filler between them (【正社員】, （アルバイト / パート）),
// as a whole segment between separators (契約社員_教室運営スタッフ, ...| 正社員), and in front of 求人 / 募集 / 採用 (パート・アルバイト求人情報, 新卒正社員採用).
// The hours (フルタイム, 常勤) never are one, nor are 外部委託, パートナー, 人材派遣領域 or ボランティア活動: a word inside a longer phrase.
const TYPE_RE = new RegExp(TYPE_WORD, 'gi');
const FILLER = /新卒|中途|キャリア|経験者|未経験|歓迎|募集|採用|求人|学生|長期|短期|時短|\d+年?卒|[\s・/,、&+-]/g;
const onlyTypes = (s) => s.replace(TYPE_RE, '').replace(FILLER, '') === '';
const BRACKETED = /[(\[【「『〈《<]([^()[\]【】「」『』〈〉《》<>]{1,40})[)\]】」』〉》>]/g;
const BEFORE_JOB_WORD = new RegExp(`(?:${TYPE_WORD})(?:[ ・/,、]*(?:${TYPE_WORD}))*\\s*の?\\s*(?:求人|募集|採用)`, 'gi');

// the marks in a normalised string: in brackets, as a whole segment between separators (a title only), in front of 求人 / 募集 / 採用
function typeMarks(t, { segments = true } = {}) {
  return [...[...t.matchAll(BRACKETED)].filter((m) => onlyTypes(m[1])).map((m) => m[0]), ...(segments ? t.split(/\s*\|\s*|_|\s+-\s+/).filter((x) => x && onlyTypes(x)) : []),
    ...[...t.matchAll(BEFORE_JOB_WORD)].map((m) => m[0])];
}

// -> {found, evidence (the first mark), marks: [{found, evidence}]}
function fromTitle(title) {
  const found = new Set(), marks = [];
  for (const mark of typeMarks(normalise(title))) {
    const types = scan(mark, { withWeak: false });
    if (types.size) { marks.push({ found: types, evidence: mark }); types.forEach((x) => found.add(x)); }
  }
  return { found, evidence: marks[0]?.evidence ?? null, marks };
}

// ---- the text ----------------------------------------------------------------------------------------------------------------------------------------------
// Only a statement the page makes about this job is read, never a mention: a labelled line (雇用形態：正社員, or the label alone and the value on the next line) and the
// heading that one recruiting platform starts with its own category ([アルバイト・パート] カフェスタッフ). Not read: a sentence that has the word in it (アルバイトから
// 正社員登用あり, 雇用形態を問わず), the paragraph under the value (補足), the company's figures (正規雇用労働者の中途採用比率) and the filters of a search page: a label with
// two or more type-like lines under it lists the options of the site, not the type of the posting.
const LEAD = '[\\s・■□◆◇●○▼▽★☆◎*•\\-–—\\[【「<(]*', TRAIL = '[\\s■□◆◇●○▼▽★☆】\\]」>)]*';
const labelRe = (words) => new RegExp(`^${LEAD}(${words})(${TRAIL})(:\\s*)?(.*)$`, 'i');
const TYPE_LABEL = labelRe('採用身分・雇用形態|雇用形態|雇用区分|雇用種別|採用形態|契約形態|就業形態|募集形態|雇用タイプ|契約タイプ|契約区分|社員区分|職員区分|雇用ステータス|employment[ _-]?type|employment[ _-]?status|employee[ _-]?type|contract[ _-]?type|job[ _-]?type|worker[ _-]?type|time[ _-]?type|type of employment');
const HOURS_LABEL = labelRe('勤務形態');
const TERM_LABEL = labelRe('契約期間|雇用期間'); // 期間の定めなし（正社員）: it counts when it names a type, and then only a strong one, not 有期雇用 (a term, not a type)
const PAY_LABEL = labelRe('待遇・報酬|報酬・待遇'); // the pay, and on some pages the contract (業務委託 and how it is paid): only an outsourcing contract is read from it, see fromPayLabel
const FIXED_TERM = /有期(?:雇用|契約)(?!社員|職員)/g;
const LABEL_WORDS = /雇用|契約|形態|採用|区分|種別|タイプ|ステータス|報酬|employ|contract|job[ _-]?type|worker|time[ _-]?type/i; // a line without any of these is not tested against the labels
const BULLET = /^[・•●○■□▪]\s*/;

// an option of a form: a line of nothing but types (and a bracketed word or two): ・正社員, ・アルバイト・パート. A sentence that has a type in it is not one.
const option = (line) => { const s = line.replace(BULLET, '').replace(/[(（][^)）]*[)）]/g, ''); return s.length <= 40 && onlyTypes(s) && scan(s).size > 0; };

// the value of the label on line i of `lines` (not normalised) -> {label, value} | null. options: the options of a search form are read as the value (a list page's filter)
const ALL_OPTION = /^(?:すべて|全て|指定なし|こだわらない)$/;
function labelled(lines, i, re, { options = false } = {}) {
  const m = normalise(lines[i]).match(re);
  if (!m) return null;
  const [, label, decoration, colon, rest] = m;
  if (rest) {
    if (!decoration && !colon) return null; // the label runs into the sentence (雇用形態を問わず): not a field
    return { label, value: rest.split(/\s*[■□◆◇●▼【]/)[0].trim() };
  }
  const nonBlank = (from) => { let j = from; while (j < lines.length && !lines[j].trim()) j++; return j; };
  let j = nonBlank(i + 1);
  if (options) while (j < lines.length && ALL_OPTION.test(normalise(lines[j]).replace(BULLET, ''))) j = nonBlank(j + 1); // "すべて", the first option of a filter, says nothing
  const k = nonBlank(j + 1);
  if (j >= lines.length) return null;
  const value = normalise(lines[j]);
  if (k < lines.length && option(value) && option(normalise(lines[k]))) {
    if (!options) return null; // the options of a search form
    const parts = [];
    for (let at = j; at < lines.length && parts.length < 12; at = nonBlank(at + 1)) {
      const line = normalise(lines[at]);
      if (!option(line)) break;
      parts.push(line.replace(BULLET, ''));
    }
    return { label, value: parts.join(' / ') };
  }
  return { label, value: value.replace(BULLET, '') };
}

function* labelFields(lines, re, { withWeak, term = false, options = false }) {
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 200 || !LABEL_WORDS.test(lines[i])) continue;
    const field = labelled(lines, i, re, { options });
    const types = field && !FORM_TEXT.test(field.value) && scan(term ? field.value.replace(FIXED_TERM, ' ') : field.value, { withWeak });
    if (types?.size) yield { found: types, evidence: `${field.label}: ${field.value}` };
  }
}
const fromLabel = (lines, re, opts) => labelFields(lines, re, opts).next().value ?? null;

// "[アルバイト・パート] カフェスタッフ": one of the first lines starts with a bracket that holds nothing but types, and goes on with the title of the posting (or with
// something the title is part of). All such lines agree. A line that the title contains is the title, said again: its bracket is the title's marker. A line that
// has nothing to do with the title is an item of a list, or of another posting.
const OPENS_WITH_BRACKET = /^\s*[(\[【「『〈《<（［＜]/;
function fromHeading(lines, title) {
  const heads = [];
  for (const raw of lines.slice(0, 40)) {
    if (!OPENS_WITH_BRACKET.test(raw)) continue;
    const line = normalise(raw);
    if (title && title.includes(line)) continue;
    const m = line.match(/^[(\[【「『〈《<]([^()[\]【】「」『』〈〉《》<>]{1,40})[)\]】」』〉》>]\s*(\S.*)$/);
    const types = m && onlyTypes(m[1]) ? scan(m[1], { withWeak: false }) : null;
    const about = m && title && (m[2].includes(title) || title.includes(m[2]));
    if (about && types?.size && [...scan(m[2], { withWeak: false })].every((t) => types.has(t))) heads.push({ found: types, evidence: line });
  }
  const same = heads.every((h) => [...h.found].sort().join() === [...heads[0].found].sort().join());
  return heads.length && same ? heads[0] : null;
}

// The pay label holds numbers and the words of the pay, and the pay lines of other postings name other types in passing (正社員登用あり, アルバイトから): a type read from them is not the posting's. One company's
// freelance pages (289 postings of the serving file 2026-10-19a, writers and translators working from home) state their contract there and nowhere else, with no raw value: the 待遇・報酬 label
// names 業務委託 and a pay by the piece. So from this label an outsourcing contract, and nothing else, counts, and only when no other place has stated a type (the retrieval pilot's check of the remote labels, 2026-10-20: these pages are kept, as outsourcing).
function fromPayLabel(lines) {
  for (const field of labelFields(lines, PAY_LABEL, { withWeak: false })) if (field.found.size === 1 && field.found.has('outsourcing')) return field;
  return null;
}

// primaryOnly: the platform heading and the 雇用形態 labels, the lines that state the type of the posting; the 勤務形態 and 契約期間 labels are left out
function fromText(text, title, { primaryOnly = false } = {}) {
  const lines = String(text ?? '').split('\n');
  const primary = fromHeading(lines, normalise(title)) ?? fromLabel(lines, TYPE_LABEL, { withWeak: true });
  if (primary || primaryOnly) return primary;
  return fromLabel(lines, HOURS_LABEL, { withWeak: true }) ?? fromLabel(lines, TERM_LABEL, { withWeak: false, term: true }) ?? fromPayLabel(lines);
}

const EVIDENCE_CHARS = 120; // the evidence is stored with every posting
const result = (found, source, evidence) => {
  const types = EMPLOYMENT_TYPES.filter((t) => found.has(t));
  return types.length ? { types, source, evidence: evidence.slice(0, EVIDENCE_CHARS) } : { types: [], source: null, evidence: null };
};

// The page's own line for this posting (the platform heading, a 雇用形態 label) outweighs a raw value that differs from it: raw JSON-LD is often one value for a whole site
// (one site writes CONTRACTOR,TEMPORARY on every posting, another FULL_TIME). The source is then 'text', and the raw value is kept at the end of the
// evidence. Where the two agree raw stays the source. A title marker, the 勤務形態 label and the 契約期間 label only serve where raw says nothing.
// A title never takes their place, but where raw or the page leaves the posting part-time only and the title names another type as an offer, the title is added: such a
// posting is not part-time only (part_time_only filters on it).
const sameTypes = (a, b) => a.size === b.size && [...a].every((t) => b.has(t));
const withNotes = (evidence, ...notes) => { // "雇用形態: 正社員 [raw: CONTRACTOR,TEMPORARY] [title: (正社員)]": the notes are kept whole, the evidence gives way
  const tail = notes.map((n) => ` [${n}]`).join('');
  return evidence.slice(0, Math.max(0, EVIDENCE_CHARS - tail.length)) + tail;
};

// A page that lists several postings (page_type jd_list) has no first line or title that says what they all are. Every place where it states a type counts, none outweighs
// another, and the answer is their union: raw, every labelled line of the three kinds (the options of its filter too), every bracketed type or "<type>求人" in a short line
// ([契約社員]受付スタッフ, 倉庫作業【パート】, 正社員・派遣の求人), and the title. The source is the first of raw, text and title that states one.
const LABEL_FAMILIES = [[TYPE_LABEL, { withWeak: true }], [HOURS_LABEL, { withWeak: true }], [TERM_LABEL, { withWeak: false, term: true }]];
function fromListPage({ employment_type, title, text }) {
  const statements = [];
  const raw = fromRaw(employment_type);
  if (raw.size) statements.push({ found: raw, source: 'raw', evidence: normalise(employment_type) });
  const lines = String(text ?? '').split('\n');
  for (const [re, opts] of LABEL_FAMILIES) for (const field of labelFields(lines, re, { ...opts, options: true })) statements.push({ ...field, source: 'text' });
  for (const line of lines) {
    if (line.length > 100) continue;
    for (const mark of typeMarks(normalise(line), { segments: false })) {
      const found = scan(mark, { withWeak: false });
      if (found.size) statements.push({ found, source: 'text', evidence: mark });
    }
  }
  for (const mark of fromTitle(title).marks) statements.push({ ...mark, source: 'title' });
  const order = ['raw', 'text', 'title'];
  const ordered = order.flatMap((source) => statements.filter((x) => x.source === source));
  return result(new Set(ordered.flatMap((x) => [...x.found])), order.find((source) => statements.some((x) => x.source === source)), [...new Set(ordered.map((x) => x.evidence))].join(' | '));
}

// part_time_only: the posting offers part-time work and nothing else. A list page covers several postings, so it is never one.
export const isPartTimeOnly = (types, pageType) => pageType !== 'jd_list' && types.length === 1 && types[0] === 'part_time';

export function classifyEmployment({ employment_type, title, text, page_type }) {
  if (page_type === 'jd_list') return fromListPage({ employment_type, title, text });
  const raw = fromRaw(employment_type);
  const stated = fromText(text, title, { primaryOnly: raw.size > 0 });
  let decided;
  if (raw.size && !(stated && !sameTypes(stated.found, raw))) decided = { found: raw, source: 'raw', evidence: normalise(employment_type), notes: [] };
  else if (stated) decided = { found: stated.found, source: 'text', evidence: stated.evidence, notes: raw.size ? [`raw: ${normalise(employment_type)}`] : [] };
  else {
    const marked = fromTitle(title);
    return result(marked.found, 'title', marked.evidence);
  }
  if (decided.found.size === 1 && decided.found.has('part_time')) {
    const marked = fromTitle(title);
    if ([...marked.found].some((t) => t !== 'part_time')) {
      decided = { ...decided, found: new Set([...decided.found, ...marked.found]), notes: [...decided.notes, `title: ${marked.evidence}`] };
    }
  }
  return result(decided.found, decided.source, withNotes(decided.evidence, ...decided.notes));
}
