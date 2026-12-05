// Does a business summary name a person? For the places where the representatives are hidden: the server's switch (company-facts.mjs, openCompanyFacts with leaders: false) and the file made
// without them (build-company-facts.mjs, deriveCompanyFacts with leaders: false, which build-serving.mjs --drop-leaders uses). "Hidden" means shown nowhere, and a company writes its summary
// itself and some write the representative into it ("代表取締役　見本　太郎" on a line of its own: 4 of 7,532 on 2026-10-15), where no switch reaches it. When the representatives are shown, the
// summary is shown as the company wrote it, names and all; so this is asked only when they are not, and the answer is for the summary as it is shown (cut at 400 characters, so a name beyond
// the cut is not in it, and half a name at the cut is). What is done with a summary that names a person is not done here: the whole of it is left out, and not the line that has the name,
// because a line that is left out says that it is there.
//
// A summary names a person when a line or a sentence of it (a line is cut into sentences at 。) has a title and then a name, or when a line of nothing but a title is followed by a line
// of a surname and a given name (the title and the name on lines of their own; empty lines between them do not matter). A title is what title-words.mjs says, less the words that are everyday
// words (グループ, 社員, 役員), and the founders; a name is one or more words of kanji or katakana (surname and given name, as the registry sets them apart, or set out one character at a
// time) or a foreign name (ジョン・ドウ, John Doe); a word that ends in 部, 課, 室, 部長 ... is a unit and not a name. What follows the name does not matter, but a single word is taken for a
// name only at the end of the line or sentence: "社長 直轄 の組織" is text. 代表的な, 代表される, 社長室 and 取締役会 are not titles. A name with no title in front of it is not found: the
// representative of the company is not looked for here, only what is written the way a representative is written.
import { BLANK, TITLE_WORDS, ascii, isTitleToken } from './title-words.mjs';

const PERSON_TITLES = [...TITLE_WORDS.filter((word) => !['グループ', '社員', '役員'].includes(word)), '創業者', '創設者', '創立者', '設立者'];
const titleLike = (word) => isTitleToken(word) || PERSON_TITLES.some((title) => ascii(word).endsWith(title));
const KANJI_WORD = /^[\p{Script=Han}\p{Script=Katakana}々ー・]{1,8}$/u;
const isNameWord = (word) => !titleLike(word) && !/(?:部|課|室|局|署|係|班)長?$/.test(word) && (KANJI_WORD.test(word) || /^[A-Z][a-z]{1,15}\.?$/.test(word));
// the words of a text, without the marks in front of them (●, 1) and the full stop behind
const wordsOf = (text) => text.split(BLANK).filter(Boolean).map((word) => word.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[。、．，,.]+$/u, '')).filter(Boolean);

// how many words from `from` on are a name: a surname and a given name (two or three words), letters set out one at a time, or one word at the end of the text; 0 when none
function nameLength(words, from) {
  let to = from;
  while (to < words.length && isNameWord(words[to])) to++;
  const name = words.slice(from, to);
  if (name.length >= 2 && name.length <= 6 && (name.length <= 3 || name.every((word) => [...word].length === 1))) return name.length;
  if (name.length === 1 && to === words.length && (name[0].includes('・') || /^(?:[\p{Script=Han}]{2,5}|[\p{Script=Katakana}ー]{2,6})$/u.test(name[0]))) return 1;
  return 0;
}

// a title, then a name, in one sentence
function sentenceNamesPerson(sentence) {
  const words = wordsOf(sentence);
  for (let i = 0; i < words.length; i++) {
    if (!titleLike(words[i])) continue;
    let from = i + 1;
    while (from < words.length && titleLike(words[from])) from++;
    if (nameLength(words, from)) return true;
  }
  return false;
}
const isTitleOnly = (line) => { const words = wordsOf(line); return words.length > 0 && words.every(isTitleToken); };
const isNameLine = (line) => { const words = wordsOf(line); return words.length > 1 && nameLength(words, 0) === words.length; }; // a line of one word is not taken for a name: it could be anything

// -> true when the summary names a person; false for text that only uses the words, and for what is not a text
export function namesPerson(summary) {
  if (typeof summary !== 'string') return false;
  let before = null; // the last line with something in it
  for (const line of summary.split('\n')) {
    if ((line.match(/[^。]*。|[^。]+$/g) ?? [line]).some(sentenceNamesPerson)) return true;
    if (line.trim() === '') continue;
    if (before !== null && isTitleOnly(before) && isNameLine(line)) return true;
    before = line;
  }
  return false;
}
