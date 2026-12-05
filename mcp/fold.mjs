// What "the same text" means for search, and how it is written into and asked of the search index (build-index.mjs makes the index, store.mjs asks it).
//
// fold(text) is NFKC, then the signs that pages write for one another, then lower case. NFKC makes full-width and half-width forms, and compatibility characters (㈱ is (株),
// ① is 1, ㌔ is キロ, half-width katakana with its voiced marks is the kana it stands for) one thing. The signs: the wave dash 〜 (U+301C) and the tilde operator ∼ (U+223C)
// are the tilde ~ (the full-width tilde ～ already is, by NFKC), and the hyphen and the dashes ‐ ‑ ‒ – — ― − are the hyphen-minus - (－ already is). Pages write a range of times
// or a date with any of them, and a model types the one on its keyboard. The katakana long vowel mark ー (U+30FC) is a letter and is never folded. Both sides are folded, the
// postings when the index is built and the query when it is asked, so a term written in any width finds a posting written in any width, and a mix of widths inside one term or
// one posting is no different. Nothing else is folded: blanks, and hiragana against katakana, stay what they are.
//
// The index is an FTS5 table of folded text, contentless, with one token for every position: the two UTF-16 units that start there, as eight hex digits. A term is the phrase
// of its tokens, which FTS5 finds only where they stand next to each other, i.e. exactly where the term occurs; a term of two characters is one token, and so is every
// two-character term at the very end of a text (there is no trigram problem to work around). Hex digits make the tokens independent of how any tokenizer classes characters,
// and keep anything a model writes out of the query syntax: an expression is built of quoted tokens and nothing else.
//
// Three more kinds of token are in the same table. A two-letter word (AI, IT, 5G: a run of exactly two of a-z0-9 in folded text) is one token `w` + the run, so that "AI" can be
// asked for as a word and does not match "maintain" (the rule that two-letter words stand alone). In a third column, `mv` marks a posting that may be shown in public mode
// (ai_restricted is exactly 0), `mc` + hex of the 法人番号 its company, `ms` + hex of the source its collector, `mt` a posting that offers nothing but part-time work, and
// `me` + hex of the type each employment type it offers (job_fields, fields.mjs). They are what the public-mode, company, sources, part-time and employment filters ask, inside
// the index, so that no filter needs the postings table. A word token is `w` and two letters or digits, a meta token starts with `m` and has the hex of a value after it (or is
// `mv` or `mt`), a bigram token is eight hex digits: no token is another.

// The version of all this. An index records the one it was built with and a server uses no other: change what fold() does, or what the tokens are, and this changes with it.
// 1: NFKC and lower case. 2: and the wave dash and the dashes. 3: and the tokens of job_fields (mt, me).
export const FORMAT = 3;

// The signs NFKC leaves apart that pages use for one another (see above), as code points so that no editor or tool turns them into something else
const SIGNS = new Map([[0x301c, '~'], [0x223c, '~'], [0x2010, '-'], [0x2011, '-'], [0x2012, '-'], [0x2013, '-'], [0x2014, '-'], [0x2015, '-'], [0x2212, '-']].map(([code, sign]) => [String.fromCodePoint(code), sign]));
const SIGN = new RegExp(`[${[...SIGNS.keys()].join('')}]`, 'g');
export const fold = (text) => String(text ?? '').normalize('NFKC').replace(SIGN, (sign) => SIGNS.get(sign)).toLowerCase();

const HEX = [];
const hex4 = (unit) => HEX[unit] ?? (HEX[unit] = unit.toString(16).padStart(4, '0'));
const hexOf = (value) => Buffer.from(String(value), 'utf8').toString('hex');
const WORD = /(?<![a-z0-9])[a-z0-9]{2}(?![a-z0-9])/g;

// The tokens of one column of folded text, separated by single blanks, in the order FTS5 numbers their positions: the bigrams first, one for each position and none for the
// last character; then the words, whose positions nobody asks for.
export function columnTokens(folded) {
  const out = [];
  if (folded.length >= 2) {
    let left = hex4(folded.charCodeAt(0));
    for (let i = 1; i < folded.length; i++) {
      const right = hex4(folded.charCodeAt(i));
      out.push(left + right);
      left = right;
    }
  }
  for (const word of folded.matchAll(WORD)) out.push(`w${word[0]}`);
  return out.join(' ');
}

export const PART_TIME_ONLY_TOKEN = 'mt';
export const employmentToken = (type) => `me${hexOf(type)}`;

// -> the third column of a posting. ai_restricted must be exactly 0 for `mv`: a posting with no verdict (NULL) is not shown in public mode. employment: the types the posting
// offers (a list of names), partTimeOnly: whether it offers nothing else than part-time work; both from job_fields (fields.mjs), absent for a file that has no such table.
export function metaTokens({ hojin_bango: company, source, ai_restricted: restricted, employment = [], partTimeOnly = false }) {
  const tokens = [];
  if (restricted === 0) tokens.push('mv');
  if (company !== null && company !== undefined) tokens.push(`mc${hexOf(company)}`);
  if (source !== null && source !== undefined) tokens.push(`ms${hexOf(source)}`);
  if (partTimeOnly) tokens.push(PART_TIME_ONLY_TOKEN);
  for (const type of employment) tokens.push(employmentToken(type));
  return tokens.join(' ');
}

// -> the FTS5 expression for one term of folded text: {folded, word}, where word is "two letters or digits".
export function termExpression({ folded, word }) {
  if (word) return `"w${folded}"`;
  if (folded.length < 2) throw new RangeError('a term needs two characters');
  const tokens = [];
  for (let i = 0; i + 1 < folded.length; i++) tokens.push(hex4(folded.charCodeAt(i)) + hex4(folded.charCodeAt(i + 1)));
  return `"${tokens.join(' ')}"`;
}

const anyOf = (prefix, values) => {
  if (!values.length) throw new RangeError('a filter needs at least one value');
  return `(${values.map((value) => `"${prefix}${hexOf(value)}"`).join(' OR ')})`;
};

const quoted = (tokens) => `(${tokens.map((token) => `"${token}"`).join(' OR ')})`;

// -> the MATCH expression for all terms (each must occur in the title or the text) and the filters: visibleOnly (public mode), companies (法人番号 of the allowed
// companies), sources (names of the allowed collectors), and the tokens of fields.mjs conditions: every group of `anyOf` must have one of its tokens (a posting offers any
// of the types asked for), and none of `noneOf` may be there. The tokens are ours (hex digits and fixed words), never the model's text.
export function matchExpression(terms, { visibleOnly = false, companies, sources, anyOf: groups = [], noneOf = [] } = {}) {
  if (!terms.length) throw new RangeError('a match expression has no terms');
  const parts = terms.map((term) => `(${termExpression(term)})`);
  if (visibleOnly) parts.push('("mv")');
  if (companies) parts.push(anyOf('mc', companies));
  if (sources) parts.push(anyOf('ms', sources));
  for (const group of groups) {
    if (!group.length) throw new RangeError('a filter needs at least one value');
    parts.push(quoted(group));
  }
  const all = parts.join(' AND ');
  return noneOf.length ? `(${all}) NOT ${quoted(noneOf)}` : all;
}

// The index in `text` (as written) of the character that folds to position `foldedIndex` of fold(text): the folded length of a prefix never decreases as the prefix grows,
// so the first prefix that reaches past the position ends with that character. `foldedLength` is fold(text).length when the caller has it.
export function originOf(text, foldedIndex, foldedLength = fold(text).length) {
  if (foldedIndex <= 0) return 0;
  if (foldedIndex >= foldedLength) return text.length;
  // nothing before the position changed length (almost always): two prefixes tell, where the search below takes about seventeen
  if (fold(text.slice(0, foldedIndex)).length === foldedIndex && fold(text.slice(0, foldedIndex + 1)).length > foldedIndex) return foldedIndex;
  let lo = 1, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fold(text.slice(0, mid)).length > foldedIndex) hi = mid; else lo = mid + 1;
  }
  return lo - 1;
}
