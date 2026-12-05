// Keyword search, the part that needs no database: a query string -> terms, the test "does this term occur in this text", and the snippet shown with a result.
//
// A query is terms separated by spaces; "double quotes" keep a phrase together. Every term must occur in the title or the text of a posting. Matching is by folded text
// (fold.mjs: NFKC and lower case, so that case, width and compatibility forms never matter) and finds the term inside longer words too, which is what Japanese needs (no
// spaces between words), with one exception: a term of two letters or digits (AI, IT, SE, 5G) has to stand alone, not sit inside another word, or "ai" would find
// "maintain" and "available" in every English posting. A Japanese character next to it is fine (AIの, 生成AI), a Latin letter or digit is not.
//
// The search index (build-index.mjs, store.mjs) is made of folded text and is asked for the folded term, so it finds a term in whatever form the posting writes it. The paths
// that work without the index ask the postings as they are stored, and so look for the term in the few spellings the sites write it in (spellings(): as typed, half-width,
// all full-width, symbols full-width, katakana half-width). Either way the candidates are confirmed here, against folded text: `in` and `indexIn`.
import { ToolError } from './errors.mjs';
import { fold, originOf } from './fold.mjs';

export const MAX_TERMS = 8;
export const MAX_TERM_CHARS = 60;
export const MAX_QUERY_CHARS = 100; // all the terms of a query together, folded: the work of a search grows with the length of the phrases it is asked for
export const MAX_RUN = 4; // a term that is one character, repeated more often than this, is refused (see parseQuery)
export const MIN_TERM_CHARS = 2;
export const TRIGRAM = 3; // the FTS index (jobs_fts) holds 3-character pieces: a spelling needs at least this many characters to be looked up in it

const QUOTES = /["“”「」『』]/g;
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/g; // a NUL would cut the phrase short inside SQLite and leave its quote unterminated
export const length = (s) => [...s].length; // characters, not UTF-16 units: 𠮷 is one

// ---- spellings -----------------------------------------------------------------------------------------------------------------------------------------------------
const toFull = (c) => (c === ' ' ? '\u3000' : String.fromCharCode(c.charCodeAt(0) + 0xfee0)); // ! to ~ -> U+FF01 to U+FF5E
const fullWidth = (s) => s.replace(/[ -~]/g, toFull);
const fullWidthSymbols = (s) => s.replace(/[!-/:-@[-`{-~]/g, toFull); // the printable ASCII that is not a letter, a digit or a blank: 100% -> 100％, 18:00 -> 18：00

// Half-width katakana (U+FF66 to U+FF9F) by what NFKC makes of each, and the voiced marks that follow a base: ガ is ｶﾞ, two characters.
const HALF = new Map();
for (let code = 0xff61; code <= 0xff9f; code++) {
  const half = String.fromCharCode(code), full = half.normalize('NFKC');
  if (full !== half && [...full].length === 1 && !HALF.has(full)) HALF.set(full, half);
}
const MARK = new Map([['゙', 'ﾞ'], ['゚', 'ﾟ']]); // combining voiced and semi-voiced marks -> ﾞ ﾟ
const hasKatakana = (s) => /[ァ-ー]/.test(s);
function halfWidthKatakana(s) {
  let out = '';
  for (const c of s) {
    if (HALF.has(c)) { out += HALF.get(c); continue; }
    const [base, mark] = [...c.normalize('NFD')];
    out += HALF.has(base) && MARK.has(mark) ? HALF.get(base) + MARK.get(mark) : c;
  }
  return out;
}

// The spellings of a term to look for, lower case, each of at least two characters; `typed` as written, `base` after NFKC.
export function spellings(typed, base) {
  const all = [typed, base, fullWidth(base), fullWidthSymbols(base), ...(hasKatakana(base) ? [halfWidthKatakana(base)] : [])];
  return [...new Set(all.map((v) => v.toLowerCase()))].filter((v) => length(v) >= MIN_TERM_CHARS);
}

// ---- the stand-alone test for a 2-letter word, for the paths without the index ---------------------------------------------------------------------------------------
// Does `spelling` (two letters or digits, half-width or full-width) occur in `text`, case-insensitively, with no letter or digit of either width on either side? This runs
// inside SQLite for every text a scan reads (store.mjs registers it as word_in), so it is plain string search and code unit tests: no regular expression, no copy of the
// text. It works on the text as stored and so only knows letters and digits of the two widths; the candidates it lets through are confirmed on folded text (term.in), which
// also knows ① and the like. It must never say no where the folded test says yes: search.test.mjs checks that on every neighbour a word can have.
// Letters and digits of the two widths are one class: ＯＪＴ is not the word ＯＪ, any more than OJT is.
const isAlnum = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 0xff10 && c <= 0xff19) || (c >= 0xff21 && c <= 0xff3a) || (c >= 0xff41 && c <= 0xff5a);
const casings = new Map();
const casingsOf = (spelling) => {
  let forms = casings.get(spelling);
  if (!forms) casings.set(spelling, forms = [...new Set([spelling, spelling.toUpperCase(), spelling[0].toUpperCase() + spelling[1], spelling[0] + spelling[1].toUpperCase()])]);
  return forms;
};
export function wordIn(text, spelling) {
  if (typeof text !== 'string' || typeof spelling !== 'string' || spelling.length !== 2) return 0;
  for (const form of casingsOf(spelling)) {
    for (let i = text.indexOf(form); i >= 0; i = text.indexOf(form, i + 1)) {
      if ((i === 0 || !isAlnum(text.charCodeAt(i - 1))) && (i + 2 >= text.length || !isAlnum(text.charCodeAt(i + 2)))) return 1;
    }
  }
  return 0;
}

// ---- the query -----------------------------------------------------------------------------------------------------------------------------------------------------
// -> [{text, folded, chars, word, indexIn, in, find, variants, short}] in the order written; throws ToolError (the message tells the model what to change).
//   text      the term as written; folded: fold(text), the spelling the rest of the code reasons with (base: the same, the name it had before the index; scripts that check
//             the server from outside use it)
//   word      two ASCII letters or digits after folding (AI): it must stand alone
//   indexIn(s) / in(s)   the position of the first occurrence of the term in s, which must be folded text (-1 for none or for an empty s), and whether there is one;
//             for a word, an occurrence with no letter or digit next to it. find(s): the same for a text as it is written, folding it first and giving the position
//             in the text as written
//   variants  the spellings the postings may write the term in, for the paths that ask the postings as they are stored; short: one of them has fewer than 3
//             characters, so that the trigram index of the postings cannot hold it
export function parseQuery(raw) {
  const flat = String(raw).replace(CONTROL, ' ');
  const tokens = [];
  for (const m of flat.matchAll(/"([^"]*)"|“([^”]*)”|(\S+)/g)) {
    const token = (m[1] ?? m[2] ?? m[3]).replace(QUOTES, ' ').replace(/\s+/g, ' ').trim();
    if (token) tokens.push(token);
  }
  const seen = new Set();
  const terms = [];
  for (const text of tokens) {
    const folded = fold(text);
    if (seen.has(folded)) continue;
    seen.add(folded);
    const chars = length(folded);
    if (chars < MIN_TERM_CHARS) throw new ToolError(`The term ${JSON.stringify(text)} is a single character, which matches almost every posting. Use terms of at least ${MIN_TERM_CHARS} characters (write C言語 or "R language" instead of C or R).`, 'invalid_query');
    if (chars > MAX_TERM_CHARS) throw new ToolError(`The term ${JSON.stringify(text.slice(0, 20))}... is ${chars} characters long; a term is a word or a short phrase of at most ${MAX_TERM_CHARS} characters. Split it into separate words.`, 'invalid_query');
    // One character repeated (0000000000) is no word and no number, and the one query whose cost has no limit: a run of 50 zeros asks for "00" in each of the 2.5 million
    // places it occurs in 113,000 postings, and eight such terms took 1.2 to 5 seconds. The terms with something else in them are cheap, because their rarest part decides.
    if (chars > MAX_RUN && new Set(folded).size === 1) throw new ToolError(`The term ${JSON.stringify(text.slice(0, 20))} is one character repeated ${chars} times, which matches almost every posting or none. Use a word, a name or a number instead.`, 'invalid_query');
    const word = chars === 2 && /^[a-z0-9]{2}$/.test(folded);
    const variants = spellings(text, text.normalize('NFKC'));
    const alone = word ? new RegExp(`(?<![a-z0-9])${folded}(?![a-z0-9])`) : null;
    const indexIn = (hay) => (hay ? (alone ? hay.search(alone) : hay.indexOf(folded)) : -1);
    const find = (raw) => { // the position in a text as it is written, in any width and case; -1 for none
      if (!raw) return -1;
      const hay = fold(raw), at = indexIn(hay);
      return at < 0 ? -1 : originOf(raw, at, hay.length);
    };
    terms.push({ text, folded, base: folded, chars, word, indexIn, in: (hay) => indexIn(hay) >= 0, find, variants, short: variants.some((v) => length(v) < TRIGRAM) });
  }
  if (!terms.length) throw new ToolError('The query has no search terms. Give one or more words, e.g. 経理 東京 or "data engineer" python.', 'invalid_query');
  if (terms.length > MAX_TERMS) throw new ToolError(`The query has ${terms.length} terms; at most ${MAX_TERMS} are accepted (all of them must match, so fewer, more specific terms work better).`, 'invalid_query');
  const total = terms.reduce((sum, t) => sum + t.chars, 0);
  if (total > MAX_QUERY_CHARS) throw new ToolError(`The terms add up to ${total} characters; at most ${MAX_QUERY_CHARS} are accepted in all (a search takes longer the longer its phrases are). Use fewer or shorter terms.`, 'invalid_query');
  return terms;
}

// The text as one compact line: runs of blanks become one space, line breaks become " / ".
export const flatten = (text) => String(text ?? '').replace(/[ \t\u3000\r]+/g, ' ').replace(/ ?\n[\s]*/g, ' / ').replace(/^( \/ )+|( \/ )+$/g, '').trim();

// Job pages often repeat the title as their first lines ("経理担当 / ・経理担当 / ・正社員 / ..."): the title is shown next to the snippet already, so those lines are no use in it.
const BULLET = /^[・•●○■□◆◇▪*＊\-–—\s]+/;
function withoutTitleEcho(line, title) {
  const bare = (s) => s.replace(BULLET, '').trim();
  const t = bare(flatten(title));
  if (!t) return line;
  return line.split(' / ').filter((part) => bare(part) !== t).join(' / ');
}

// About `width` characters of `text` around the first occurrence of the first term (in query order) that occurs in it; the beginning of the text when none does (the
// postings that matched in the title only). Cut ends are shown as "…". `title` is the posting's title, whose echoes in the text are left out.
export function snippet(text, terms, width, title = '') {
  const line = withoutTitleEcho(flatten(text), title);
  const folded = fold(line);
  let at = -1;
  for (const term of terms) {
    const found = term.indexIn(folded);
    if (found >= 0) { at = originOf(line, found, folded.length); break; } // where the term is in the text as the posting writes it
  }
  let start = at < 0 ? 0 : Math.max(0, at - Math.round(width * 0.35));
  const end = Math.min(line.length, start + width);
  start = Math.max(0, end - width);
  const edge = (i) => line.charCodeAt(i) >= 0xdc00 && line.charCodeAt(i) <= 0xdfff; // the second half of a surrogate pair: do not cut in front of it
  const from = start > 0 && edge(start) ? start + 1 : start;
  const to = end < line.length && edge(end) ? end - 1 : end;
  return `${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`;
}
