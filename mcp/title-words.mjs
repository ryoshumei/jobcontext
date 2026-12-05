// The words that make up the title of a person in a company (代表取締役社長, 理事長, 会長兼CEO ...), and the test of whether a word of a text is made of them: what the step of the operator's pipeline that loads the representatives (not in this repository) needs to
// cut the cell of 代表者名称 into the title and the name. It is a module of its own so that the vocabulary, which grows with the cells the download has, is in one place and can be read
// without the rest of that step. It imports nothing.

// The words a title is made of, longest first (the first that fits is taken). A token is a title token when it is made of these words and of the separators and brackets below, and
// of nothing else, so that a name is never taken for a title: 兼子 (a surname) starts with the connector 兼 and is not made of title words; 副島 starts with 副 and 副社長 is a word, 副 is not.
export const TITLE_WORDS = [
  '最高経営責任者', '最高執行責任者', '最高執行役員', '上級執行役員', '上席執行役員', '常務執行役員', '専務執行役員', '経営執行役員', '代表取締役', '代表執行役員', '代表執行役', '職務執行者', '副理事長', '代表理事', '代表社員',
  '共同代表', '共同社長', '執行役員', '経営役員', '代表者', '理事長', '取締役', '執行役', '副社長', '副会長', '組合長', '機構長', '学長', '総長', '会長', '社長', '頭取', '総裁', '院長', '校長', '所長', '理事',
  '役員', '社員', 'グループ', '代表',
];
const LATIN_WORD = /^(?:CEO|COO|CFO|CTO|CIO|CMO|CHRO|Chief|Executive|Officer|Global|Group|President|Chairman|Director|Representative|Managing)(?![A-Za-z])/i;
const SEPARATORS = new Set(['・', '/', '、', ',', '(', ')', '[', ']', '【', '】', '&', '兼']);
const CONNECTOR_TOKENS = new Set(['兼', '(兼)', '・', '/']);

// Full-width ASCII (ＣＥＯ, （, ／) to ASCII, character for character, so that the length stays the same; nothing else is changed (髙 and 﨑 are different characters, not spellings).
export const ascii = (s) => s.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
export const BLANK = /[\s\u200B-\u200D\u2060\uFEFF]+/; // blanks of every kind, and the characters of no width that a cell may hold

// Is the whole token made of title words (and separators between them, 兼 among them)? 兼子 is not: after the 兼 comes 子, which is no title word.
export function isTitleToken(token) {
  if (CONNECTOR_TOKENS.has(ascii(token))) return true;
  const text = ascii(token);
  let at = 0, words = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    const word = TITLE_WORDS.find((w) => rest.startsWith(w)) ?? LATIN_WORD.exec(rest)?.[0];
    if (word) { at += word.length; words++; continue; }
    if (SEPARATORS.has(rest[0])) { at++; continue; }
    return false;
  }
  return words > 0;
}

export const startsWithTitleWord = (token) => TITLE_WORDS.some((word) => ascii(token).startsWith(word));
