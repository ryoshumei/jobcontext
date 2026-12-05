// How a company is found by what a person, or a model, types into the company argument: its registered name, and the other names people use for it. The names a company has
// besides its registered one are rows of the table company_aliases (build-aliases.mjs makes them; a file without the table is served with names only):
//   kana     the reading of the name in gBizINFO, in katakana (カフィロ for 株式会社ＫＡＦＩＲＯ, ネルミオ for ネルミオ株式会社)
//   name_en  its English name in gBizINFO (TSUMUWA & CO., LTD.)
//   site     the first label of the registrable domain of the company's own website (nermio for ネルミオ株式会社, whose site is corp.nermio.example; kafiro for saiyo.kafiro.example)
// A text is folded before it is compared with a name: the registered name by squash (NFKC, lower case, no legal form such as 株式会社, no blanks), a reading, an English name and a website
// name by aliasKey (NFKC, lower case, hiragana as katakana, a small kana as the large one so that カフイロ finds カフィロ and ニョロン finds ニヨロン, no legal form, and nothing but letters and
// digits: a hyphen, a dot, a blank and an apostrophe are nothing). A text then stands for companies in these ways (a company that is not in the data must never be taken for another
// one that looks like it, and a company that is taken must be told apart from one that was only found by a part of its name or by the name of its website); find() says which:
//   name     the folded text is the folded registered name of the company
//   english  ... or its English name, whole
//   reading  ... or its reading, whole, unless a registered name has the text as it was written (しおぎり is in the name of 株式会社しおぎり食品; シオギリ株式会社 has the reading シオギリ, which
//            the kana fold makes equal to it, and it would be called the company named しおぎり): then the reading is a part like the others
//   site     the folded text is the name of the company's website: not a name of the company (jp.medical.test is Medical, home.invalid is Home, and zfq is the website of four companies), so
//            a match by it alone is told apart from a name, with how many companies share it
//   part     the text is a part of a name of the company (the answer must say that this is not an exact match):
//            in a registered name   the text, once it starts and ends where a word of the name starts and ends when its edge is a letter or a digit (a blank, a legal form or another script is
//                                   the end of a word): mirva is not in MirvaQ, ECT is not in connECTralis, ELQ is not in bELQiron. Japanese has no blanks, so a text of kanji or kana is
//                                   found anywhere in a name, as it always was (トルミ finds トルミ紡織);
//            in a reading           the start of it, from three characters (トルミ finds 取海通商, whose reading is トルミツウショウ). A reading is one string with no word in it to tell, and the
//                                   middle of it is another reading more often than not (グリノ is in タグリノフーズ);
//            in an English name     the words of the text, whole and next to one another (velquara finds Velquara Airlines Japan; velquara ai does not, because ai is the start of airlines, not a word of it).
//            A text of three to eight Latin letters that some registered name has as a word (an acronym that dozens of names have) is a mark, and it also stands for the companies whose name starts
//            a Latin word with it (ＫＶＸＲＸネットワークス: kvxrx) when the reading of the company begins with the letters said one by one (ケー ブイ エックス アール エックス ...): the reading is
//            what says that kvx is a part of kvxrx, as it is not of ＴＲＥＶＡＮ for tre or of ＫＯＶＩ for kov (a text that no name has as a word, kvy, is not a mark, and is refused as before)
// name, english and reading name the company ("named exactly"); site and part do not. A text that is none of the five stands for nothing, and suggest() gives up to MAX_SUGGESTIONS
// companies whose names look like it (the old rules took them without asking: a text that is the start of a word, or in the middle of a reading), for the caller to ask the user whether one
// of them is the company meant. They are never taken.
// Only a text that is MIN_ALIAS_CHARS characters or longer once folded is looked up in the readings, English names and website names: shorter, it would be in hundreds of them, and it
// finds what it finds by registered name.
// The server imports this file, so it imports nothing from outside this folder (a server is staged with the files that its imports reach, and no other).
export const ALIAS_TABLE = 'company_aliases';
export const ALIAS_KINDS = Object.freeze(['kana', 'name_en', 'site']);
export const MIN_ALIAS_CHARS = 3;
export const MAX_SUGGESTIONS = 5;
export const NAMED_EXACTLY_BY = Object.freeze(['name', 'english', 'reading']); // the ways a text can be the name of a company (find().by)
const SIMILAR_AT_LEAST = 0.7; // how much of a name a text must share (the Dice coefficient of the pairs of characters) for suggest() to offer the name when the text is neither in it nor has it

// A company name as it is compared: NFKC (full-width Latin, half-width katakana), lower case, no blanks, no legal form (株式会社 sits before or after the name).
const LEGAL_FORMS = /株式会社|\(株\)|有限会社|\(有\)|合同会社|\(同\)/g;
export const squash = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(LEGAL_FORMS, '').replace(/\s+/g, '');

// A letter or a digit of a script that is written with blanks between its words (Latin). The words of the other scripts are not told apart in a name.
const WORD_CHARACTER = /[\p{Script=Latin}\p{Nd}]/u;

// A registered name as squash folds it, with the places in it where a word ended: before each blank or legal form that squash took away, and at the end.
// foldName('ＸＷ　Ｃｏｎｎｅｃｔｉｖｉｔｙ　Ｊａｐａｎ合同会社') -> {text: 'xwconnectivityjapan', ends: Set {2, 14, 19}}
function foldName(name) {
  const pieces = String(name ?? '').normalize('NFKC').toLowerCase().replace(LEGAL_FORMS, ' ').split(/\s+/).filter(Boolean);
  const ends = new Set();
  let at = 0;
  for (const piece of pieces) ends.add(at += piece.length);
  return { text: pieces.join(''), ends };
}

// Does `needle` stand in `text` (a folded registered name, with its `ends`) so that a word boundary lies at both of its edges? Between two letters or digits of one word there is none.
function atWordEdges(text, ends, needle) {
  const edge = (at) => at === 0 || at === text.length || ends.has(at) || !(WORD_CHARACTER.test(text[at - 1]) && WORD_CHARACTER.test(text[at]));
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) if (edge(at) && edge(at + needle.length)) return true;
  return false;
}

// Does `needle` start a Latin word of the folded name (not the middle of one)?
function startsWord(text, ends, needle) {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) if (at === 0 || ends.has(at) || !WORD_CHARACTER.test(text[at - 1])) return true;
  return false;
}

// Are the words `wanted` among `words`, whole and next to one another?
function hasWords(words, wanted) {
  for (let i = 0; i + wanted.length <= words.length; i++) if (wanted.every((word, j) => words[i + j] === word)) return true;
  return false;
}

// The legal forms of an English name, as words: "SHIOMI & CO., LTD." is shiomi. (Without them, co and ltd and inc would be in hundreds of English names.)
const ENGLISH_LEGAL_WORDS = new Set(['co', 'corp', 'corporation', 'company', 'inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'plc', 'gmbh', 'kk', 'kabushiki', 'kaisha']);
// the hiragana (U+3041 to U+3096) as code points, so that no editor or tool turns them into something else; the katakana that sound the same are 0x60 above
const HIRAGANA = new RegExp(`[${String.fromCodePoint(0x3041)}-${String.fromCodePoint(0x3096)}]`, 'g');
const SMALL_KANA = new Map([...'ァィゥェォッャュョヮ'].map((small, n) => [small, 'アイウエオツヤユヨワ'[n]]));

// An alias, or a text that may stand for one, as it is compared (see above): its words, folded. The long vowel mark ー is a letter and stays; 々 and kanji are letters too.
export function aliasWords(text) {
  const folded = String(text ?? '').normalize('NFKC').toLowerCase().replace(LEGAL_FORMS, ' ')
    .replace(HIRAGANA, (hiragana) => String.fromCharCode(hiragana.charCodeAt(0) + 0x60)) // hiragana -> the katakana with the same sound
    .replace(/[ァィゥェォッャュョヮ]/g, (small) => SMALL_KANA.get(small));
  return folded.split(/[^\p{L}\p{N}]+/u).filter((word) => word && !ENGLISH_LEGAL_WORDS.has(word));
}
export const aliasKey = (text) => aliasWords(text).join('');
const chars = (s) => [...s].length;

// The names of the letters of the Latin alphabet as a reading says them (ケー・ブイ・エックス・アール・エックス for K V X R X), folded as aliasKey folds a reading. gBizINFO writes ティ and ディ now with the
// long vowel mark and now without it, and J, K, W and Z in more than one way; every other letter has the long vowel (シー, ピー, ビー), and it must be there: without it エビシロ would say A B C.
const LETTER_NAMES = {
  a: ['エー'], b: ['ビー'], c: ['シー'], d: ['ディー', 'ディ'], e: ['イー'], f: ['エフ'], g: ['ジー'], h: ['エイチ'], i: ['アイ'], j: ['ジェー', 'ジェイ'], k: ['ケー', 'ケイ'], l: ['エル'], m: ['エム'], n: ['エヌ'],
  o: ['オー'], p: ['ピー'], q: ['キュー'], r: ['アール'], s: ['エス'], t: ['ティー', 'ティ'], u: ['ユー'], v: ['ブイ'], w: ['ダブリュー', 'ダブリュ', 'ダブルユー'], x: ['エックス'], y: ['ワイ'], z: ['ゼット', 'ゼッド', 'ズィー'],
};
const SPELLED = Object.fromEntries(Object.entries(LETTER_NAMES).map(([letter, names]) => [letter, [...new Set(names.map((name) => aliasKey(name)))]]));
// does the folded reading begin with the letters, said one by one?
const spellsOut = (reading, letters, at = 0, k = 0) => k === letters.length || SPELLED[letters[k]].some((name) => reading.startsWith(name, at) && spellsOut(reading, letters, at + name.length, k + 1));

// the pairs of neighbouring characters of a folded name, counted, and how much two names share of them (1: the same pairs, 0: none)
function pairsOf(key) {
  const pairs = new Map(), cs = [...key];
  for (let i = 0; i + 1 < cs.length; i++) pairs.set(cs[i] + cs[i + 1], (pairs.get(cs[i] + cs[i + 1]) ?? 0) + 1);
  return pairs;
}
function shared(a, b) {
  let common = 0, total = 0;
  for (const n of a.values()) total += n;
  for (const [pair, n] of b) { total += n; common += Math.min(n, a.get(pair) ?? 0); }
  return total ? (2 * common) / total : 0;
}

// -> {available, reason, rows}: the rows of the table that this server can read (a kind it does not know, or an alias that is not text, is left out), or why there are none
export function readAliases(db) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(ALIAS_TABLE).map((c) => c.name);
  if (!columns.length) return { available: false, reason: `the file has no table ${ALIAS_TABLE}`, rows: [] };
  const lacking = ['hojin_bango', 'alias', 'kind'].filter((column) => !columns.includes(column));
  if (lacking.length) return { available: false, reason: `table ${ALIAS_TABLE} has no column ${lacking.join(', ')}`, rows: [] };
  const rows = db.prepare(`SELECT hojin_bango, alias, kind FROM ${ALIAS_TABLE}`).all().filter((row) => typeof row.alias === 'string' && ALIAS_KINDS.includes(row.kind)).map((row) => ({ ...row }));
  if (!rows.length) return { available: false, reason: `the table ${ALIAS_TABLE} is there, but has no row`, rows: [] };
  return { available: true, reason: null, rows };
}

// companies: [{hojin_bango, name}], aliases: [{hojin_bango, alias, kind}]. An alias of a company that is not in `companies`, and one that is too short once folded, is not used.
// -> {find(text), suggest(text), used}; used: how many aliases of each kind are used, and of how many companies
export function createCompanyNames(companies, aliases = []) {
  const entries = new Map([...companies].map(({ hojin_bango: id, name }) => [id, { id, name, ...foldName(name), readings: [], english: [], sites: new Set() }]));
  const used = { kana: 0, name_en: 0, site: 0, companies: 0 };
  const has = new Set();
  for (const { hojin_bango: id, alias, kind } of aliases) {
    const entry = entries.get(id), words = aliasWords(alias), key = words.join('');
    if (!entry || !ALIAS_KINDS.includes(kind) || chars(key) < MIN_ALIAS_CHARS) continue;
    if (kind === 'site') entry.sites.add(key); else if (kind === 'name_en') entry.english.push({ words, key, shown: alias }); else entry.readings.push(key);
    used[kind]++;
    has.add(id);
  }
  used.companies = has.size;
  const withAliases = used.kana + used.name_en + used.site > 0;
  const list = [...entries.values()];

  // every name of every company, folded by aliasKey, for suggest(): made at the first call, because a text that nothing stands for is rare
  let forms = null;
  const formsOf = () => forms ??= list.flatMap((c, order) => [
    { id: c.id, order, kind: 'name', key: aliasKey(c.name), shown: c.name },
    ...c.readings.map((key) => ({ id: c.id, order, kind: 'kana', key, shown: key })),
    ...c.english.map(({ key, shown }) => ({ id: c.id, order, kind: 'name_en', key, shown })),
    ...[...c.sites].map((key) => ({ id: c.id, order, kind: 'site', key, shown: key })),
  ]).filter((form) => form.key);

  return {
    used,
    // -> {ids, by, exact, byName, shared, aliased}: the 法人番号 of the companies that `text` stands for, in the order of `companies`, each once.
    //   ids      the companies that the text is a name of, the name of the website of, or a part of a name of
    //   by       {id: how}: name, english, reading, site or part (see above; the first that holds, in that order)
    //   exact    those of ids that are named exactly so (by is name, english or reading)
    //   byName   those of ids whose registered name is the text or has it as a part (the caller may fall back to them when ids are too many)
    //   shared   how many companies have the text as the name of their website (all of them are in ids, unless the caller falls back to byName)
    //   aliased  were the readings, English names and website names looked at (there are some, and the text is long enough)
    find(text) {
      const needle = squash(text), wanted = aliasWords(text), key = wanted.join('');
      const found = { ids: [], by: {}, exact: [], byName: [], shared: 0, aliased: false };
      if (!needle) return found;
      found.aliased = withAliases && chars(key) >= MIN_ALIAS_CHARS;
      // a mark is a text of three to eight Latin letters that some registered name has as a word (see above)
      const mark = found.aliased && /^[a-z]{3,8}$/.test(key) && list.some((c) => c.text.includes(needle) && atWordEdges(c.text, c.ends, needle));
      const hits = [];
      for (const c of list) {
        const name = c.text === needle, named = name || (c.text.includes(needle) && atWordEdges(c.text, c.ends, needle));
        if (named) found.byName.push(c.id);
        const alias = found.aliased, reading = alias && c.readings.includes(key), site = alias && c.sites.has(key);
        const english = alias && c.english.some((e) => e.key === key);
        if (site) found.shared++;
        const spelled = mark && !named && c.readings.length > 0 && startsWord(c.text, c.ends, needle) && c.readings.some((r) => spellsOut(r, key));
        if (name || english || reading || site || named || spelled || (alias && (c.readings.some((r) => r.startsWith(key)) || c.english.some((e) => hasWords(e.words, wanted))))) hits.push({ id: c.id, name, english, reading, site });
      }
      // a reading names nobody when a registered name has the text as it was written: the kana fold makes シオギリ (the reading of シオギリ株式会社) the text しおぎり, which 株式会社しおぎり食品 has as written
      const written = found.byName.length > 0, by = [];
      for (const hit of hits) {
        const how = hit.name ? 'name' : hit.english ? 'english' : hit.reading && !written ? 'reading' : hit.site ? 'site' : 'part';
        found.ids.push(hit.id);
        by.push([hit.id, how]);
        if (NAMED_EXACTLY_BY.includes(how)) found.exact.push(hit.id);
      }
      found.by = Object.fromEntries(by);
      return found;
    },
    // -> [{id, via}]: up to `limit` companies whose names look like `text` though none is it and it is no part of one, the likeliest first; via: null (the registered name) or the name
    // {kind, text} it looks like. Looks like: the text is the start of a longer name or in the middle of it (velquara ai, of velquaraairlinesjapan), the text is a name and more (at least half of it is
    // the name), or the two share most of their pairs of characters (a typing mistake). A website name is offered for the first two only: it is a piece of an address, and similar ones are many.
    suggest(text, limit = MAX_SUGGESTIONS) {
      const key = aliasKey(text), length = chars(key);
      if (length < 2) return [];
      const pairs = pairsOf(key), best = new Map();
      for (const form of formsOf()) {
        const size = chars(form.key);
        let rank, score;
        if (form.key === key) { rank = 0; score = 1; } // the same once the punctuation is gone (T-J-V for ＴＪＶ)
        else if (length >= MIN_ALIAS_CHARS ? form.key.includes(key) : form.key.startsWith(key)) { rank = 1; score = length / size + (form.key.startsWith(key) ? 0.1 : 0); } // two characters: the start of a name only
        else if (size >= MIN_ALIAS_CHARS && size * 2 >= length && key.includes(form.key)) { rank = 2; score = size / length; } // a name that is at least half of the text (elq is in velquaraai, and is no part of what it means)
        else if (form.kind !== 'site' && Math.min(size, length) * 2 >= Math.max(size, length) && (score = shared(pairs, pairsOf(form.key))) >= SIMILAR_AT_LEAST) rank = 3; // names of very different lengths cannot share that much
        else continue;
        const seen = best.get(form.id);
        if (!seen || rank < seen.rank || (rank === seen.rank && score > seen.score)) best.set(form.id, { id: form.id, order: form.order, rank, score, via: form.kind === 'name' ? null : { kind: form.kind, text: form.shown } });
      }
      return [...best.values()].sort((a, b) => a.rank - b.rank || b.score - a.score || a.order - b.order).slice(0, limit).map(({ id, via }) => ({ id, via }));
    },
  };
}
