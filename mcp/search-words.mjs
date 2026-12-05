// The single words of a search, and the fixed vocabulary they are held against (the owner's decision on the counted words, and the draft of the privacy policy).
//
// The server counts, for each day, how often a word was asked for in a search (counters.mjs), so that the owner can see what job seekers look for. A request is typed by a person, so it can hold anything:
// a name, an address, a number, a sentence about their life. The rule that keeps all of it out of the counters is that a word is counted only if it is in a vocabulary that the server makes from its own
// postings, and every other word is dropped on the spot and never stored. The vocabulary is:
//   - the words of the titles of the postings, and of the places they name, that postings of at least MIN_COMPANIES different companies have: job-title terms (経理, エンジニア, 営業), skills and tools in the
//     titles (python, aws), the common words of a title (正社員, 未経験歓迎). A word that one company, or a few, put in a title (a product, a shop, a name) is not a word of the vocabulary;
//   - the cities and wards that the locations of the postings name, by the same rule;
//   - the prefectures, whatever the postings say: the name with its suffix, without it, and in English.
// It is made when the server starts, from the postings that it serves in the mode it runs in (a restricted posting that is not served has no say), and it is not stored anywhere. A word is one run of kanji,
// of katakana or of latin letters and digits, folded as the search folds them (width, case), two characters or more and not made of digits alone: the pieces of an address or a number are no words.
//
//   wordsOf(text)                       -> [word]: the single words of a text, each once, in the order they stand
//   placesOf(location)                  -> [word]: the cities and wards a location names (after its prefecture)
//   buildVocabulary(rows, options)      -> Set: rows are {company, title, location}; options {minCompanies}
//   loadVocabulary(db, servedSql, ...)  -> Set: the same from the served postings of the file (servedSql is store.servedSql: ' AND ...' for a query on `jobs j`)
import { fold } from './fold.mjs';
import { PREFECTURES } from './prefectures.mjs';

export const MIN_COMPANIES = 10; // a word is in the vocabulary only if the postings of at least this many different companies have it
const MIN_WORD_CHARS = 2;
const MAX_WORD_CHARS = 64; // a longer run is cut before it is looked at: no word of the vocabulary is as long, and a very long run is no word
const MAX_TEXT_CHARS = 1_000; // the part of a text that is read: a request is at most a few hundred characters, a title or a location is shorter than this
const RUNS = /[\p{Script=Han}々〆]+|[\p{Script=Katakana}ー]+|[a-z0-9]+[+#]*/gu;
const CITY = /[\p{Script=Han}ヶケ々]{1,5}?[市区町村]/gu;
const PREFECTURE_PREFIX = new RegExp(`^\\s*(?:${PREFECTURES.map(([name]) => name).join('|')})`, 'u');

export function wordsOf(text) {
  if (typeof text !== 'string') return [];
  const found = new Set();
  for (const [run] of fold(text.slice(0, MAX_TEXT_CHARS)).matchAll(RUNS)) {
    const word = run.slice(0, MAX_WORD_CHARS);
    if (word.length >= MIN_WORD_CHARS && !/^\d+$/.test(word)) found.add(word);
  }
  return [...found];
}

export function placesOf(location) {
  if (typeof location !== 'string') return [];
  const rest = location.slice(0, MAX_TEXT_CHARS).replace(PREFECTURE_PREFIX, '');
  return [...new Set(rest.match(CITY) ?? [])];
}

// the names of the prefectures in the forms a person types: 東京都, 東京, tokyo (北海道 has no suffix to take away)
export const FIXED_PLACE_WORDS = Object.freeze(new Set(PREFECTURES.flatMap(([name, english]) => [name, name === '北海道' ? name : name.slice(0, -1), english.toLowerCase()])));

export function buildVocabulary(rows, { minCompanies = MIN_COMPANIES } = {}) {
  const companiesOf = new Map(); // word -> the first companies that have it, up to minCompanies (no more are needed to decide)
  for (const { company, title, location } of rows) {
    for (const word of new Set([...wordsOf(title), ...placesOf(location)])) {
      let seen = companiesOf.get(word);
      if (!seen) companiesOf.set(word, seen = new Set());
      if (seen.size < minCompanies) seen.add(company);
    }
  }
  const vocabulary = new Set(FIXED_PLACE_WORDS);
  for (const [word, seen] of companiesOf) if (seen.size >= minCompanies) vocabulary.add(word);
  return vocabulary;
}

// the vocabulary of the postings that a file serves: its titles and locations, read once
export function loadVocabulary(db, servedSql = '', options) {
  const rows = db.prepare(`SELECT j.hojin_bango AS company, j.title AS title, j.location AS location FROM jobs j WHERE 1 = 1${servedSql}`).iterate();
  return buildVocabulary(rows, options);
}
