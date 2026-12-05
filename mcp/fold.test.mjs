// Run: node --test mcp/fold.test.mjs
// The seam of the search index, with no database: what "the same text" means (fold), the tokens an indexed column is made of, the expression that asks for a term, and the
// way back from a position in folded text to the text as written (for the snippet). The expected values are worked out by hand from the code points, not by the code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORMAT, columnTokens, employmentToken, fold, matchExpression, metaTokens, originOf, termExpression } from './fold.mjs';

const tokens = (text) => columnTokens(fold(text)).split(' ').filter(Boolean);

test('fold: width and case are one thing, compatibility forms are read as what they stand for, and nothing else changes', () => {
  assert.equal(fold('ＡＩ'), 'ai');
  assert.equal(fold('Ｐｙｔｈｏｎ ３.１２'), 'python 3.12');
  assert.equal(fold('３年以上の企業経験'), '3年以上の企業経験');
  assert.equal(fold('ｺﾝｻﾙﾀﾝﾄ'), 'コンサルタント');
  assert.equal(fold('ﾊｰﾄﾞｳｪｱ'), 'ハードウェア', 'a half-width voiced mark joins the kana before it');
  assert.equal(fold('ハート'), 'ハート');
  assert.equal(fold('10:00～19:00'), '10:00~19:00', 'the full-width wave dash is a tilde');
  assert.equal(fold('10：00〜19：00'), '10:00~19:00', 'the wave dash 〜 (U+301C) is the tilde: pages write ranges with either');
  assert.equal(fold('1∼2'), '1~2', 'and so is the tilde operator ∼ (U+223C)');
  assert.equal(fold('ｄX'), 'dx', 'a letter of each width in one word');
  assert.equal(fold('㈱'), '(株)');
  assert.equal(fold('①日本'), '1日本');
  assert.equal(fold('㌔'), 'キロ');
  // the hyphen and the dashes are one sign, as typed on a keyboard
  const DASHES = [0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212, 0xff0d].map((cp) => String.fromCodePoint(cp)); // hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, minus, full-width hyphen-minus
  for (const dash of DASHES) assert.equal(fold(`9:00${dash}17:00`), '9:00-17:00', `U+${dash.codePointAt(0).toString(16)}`);
  assert.equal(fold('コーヒー'), 'コーヒー', 'the katakana long vowel mark ー (U+30FC) is a letter, not a dash');
  assert.equal(fold('ﾗｰﾒﾝ'), 'ラーメン', 'the half-width one is ー too');
  assert.notEqual(fold('ー'), fold('-'));
  assert.equal(fold('ひらがなとカタカナ'), 'ひらがなとカタカナ', 'hiragana and katakana are different letters');
  assert.equal(fold('line\none  two'), 'line\none  two', 'blanks are kept as they are');
  assert.equal(fold(null), '');
  assert.equal(fold(undefined), '');
  assert.equal(fold(42), '42');
  for (const s of ['ＡＩ', 'ｺﾝｻﾙﾀﾝﾄ', '㈱', 'Ｅｘｃｅｌ 2019', '東京都千代田区']) assert.equal(fold(fold(s)), fold(s), `folding twice changes nothing: ${s}`);
});

test('columnTokens: one token for every two neighbouring UTF-16 units, as hex of the two code units, and one more for every two-letter word', () => {
  assert.deepEqual(tokens('経理'), ['7d4c7406'], '経 is U+7D4C and 理 is U+7406');
  assert.deepEqual(tokens('経理部'), ['7d4c7406', '740690e8'], '部 is U+90E8; the bigrams overlap, one for every position');
  assert.deepEqual(tokens('a'), [], 'one character has no neighbour');
  assert.deepEqual(tokens(''), []);
  assert.deepEqual(tokens('ab'), ['00610062', 'wab'], 'ab is a word: a run of exactly two letters or digits');
  assert.deepEqual(tokens('ＡＩ'), ['00610069', 'wai'], 'the tokens are made from folded text');
  assert.deepEqual(tokens('maintain').filter((t) => t.startsWith('w')), [], 'the ai within maintain is no word: the run is eight letters long');
  assert.equal(tokens('maintain').length, 7);
  assert.deepEqual(tokens('生成AIの').filter((t) => t.startsWith('w')), ['wai'], 'a Japanese character beside the letters does not join them to a word');
  assert.deepEqual(tokens('5G と 3D, x-ray, a1b').filter((t) => t.startsWith('w')), ['w5g', 'w3d'], 'x, ray and a1b are runs of 1, 3 and 3');
  assert.deepEqual(tokens('ai ai').filter((t) => t.startsWith('w')), ['wai', 'wai'], 'every occurrence is a token, so that the ranking counts them');
  assert.deepEqual(tokens('𠮷a'), ['d842dfb7', 'dfb70061'], '𠮷 is the pair d842 dfb7: tokens are made of UTF-16 units');
});

test('termExpression: a term of two letters or digits is the word token, every other term is the phrase of its bigrams', () => {
  assert.equal(termExpression({ folded: 'ai', word: true }), '"wai"');
  assert.equal(termExpression({ folded: '経理', word: false }), '"7d4c7406"');
  assert.equal(termExpression({ folded: '経理部', word: false }), '"7d4c7406 740690e8"');
  assert.equal(termExpression({ folded: 'a b', word: false }), '"00610020 00200062"', 'a blank inside a quoted phrase is a character like any other');
  assert.equal(termExpression({ folded: 'c+', word: false }), '"0063002b"', 'two characters that are not both letters or digits: a plain bigram');
});

test('matchExpression: every term, and the operator\'s filters, as tokens of the same index', () => {
  const terms = [{ folded: '経理', word: false }, { folded: 'ai', word: true }];
  assert.equal(matchExpression(terms), '("7d4c7406") AND ("wai")');
  assert.equal(matchExpression(terms, { visibleOnly: true }), '("7d4c7406") AND ("wai") AND ("mv")');
  assert.equal(matchExpression([terms[0]], { companies: ['0999000002001', '0999000000000'] }),
    `("7d4c7406") AND ("mc${Buffer.from('0999000002001').toString('hex')}" OR "mc${Buffer.from('0999000000000').toString('hex')}")`);
  assert.equal(matchExpression([terms[0]], { sources: ['hrmos'] }), `("7d4c7406") AND ("ms${Buffer.from('hrmos').toString('hex')}")`);
  assert.equal(matchExpression([terms[0]], { visibleOnly: true, companies: ['1'], sources: ['a', 'b'] }),
    `("7d4c7406") AND ("mv") AND ("mc31") AND ("ms61" OR "ms62")`);
  assert.throws(() => matchExpression([]), /no terms/);
});

test('matchExpression: the conditions of job_fields are one more group that the posting must have one token of, and a mark that it must not have; the whole is parenthesised before NOT', () => {
  const terms = [{ folded: '経理', word: false }, { folded: 'ai', word: true }];
  const regular = employmentToken('regular'), intern = employmentToken('intern');
  assert.equal(matchExpression(terms, { anyOf: [[regular, intern]] }), `("7d4c7406") AND ("wai") AND ("${regular}" OR "${intern}")`);
  assert.equal(matchExpression(terms, { noneOf: ['mt'] }), '(("7d4c7406") AND ("wai")) NOT ("mt")');
  assert.equal(matchExpression([terms[0]], { visibleOnly: true, companies: ['1'], anyOf: [[regular]], noneOf: ['mt'] }), `(("7d4c7406") AND ("mv") AND ("mc31") AND ("${regular}")) NOT ("mt")`);
  assert.equal(matchExpression(terms, { anyOf: [], noneOf: [] }), matchExpression(terms), 'no condition, the expression of before');
  assert.throws(() => matchExpression(terms, { anyOf: [[]] }), RangeError);
  assert.equal(employmentToken('part_time'), `me${Buffer.from('part_time').toString('hex')}`);
});

test('metaTokens: what the index knows about a posting besides its words, as tokens that no word can be', () => {
  assert.equal(metaTokens({ hojin_bango: '0999000002001', source: 'hrmos', ai_restricted: 0 }), `mv mc${Buffer.from('0999000002001').toString('hex')} ms${Buffer.from('hrmos').toString('hex')}`);
  assert.equal(metaTokens({ hojin_bango: '1', source: 'x', ai_restricted: 1 }), 'mc31 ms78', 'restricted: not visible');
  assert.equal(metaTokens({ hojin_bango: '1', source: null, ai_restricted: null }), 'mc31', 'no verdict counts as restricted, no source is no token');
  assert.equal(metaTokens({ hojin_bango: null, source: 'x', ai_restricted: 0 }), 'mv ms78');
  for (const token of metaTokens({ hojin_bango: 'あ"x', source: 'a b', ai_restricted: 0 }).split(' ')) assert.match(token, /^[a-z0-9]+$/, 'whatever the value holds, a token is letters and digits');
  const base = { hojin_bango: '1', source: 'x', ai_restricted: 0 };
  assert.equal(metaTokens({ ...base, partTimeOnly: true, employment: ['part_time'] }), `mv mc31 ms78 mt ${employmentToken('part_time')}`, 'part-time only: the mark and the type');
  assert.equal(metaTokens({ ...base, employment: ['regular', 'part_time'] }), `mv mc31 ms78 ${employmentToken('regular')} ${employmentToken('part_time')}`, 'a mixed posting has both types and no mark');
  assert.equal(metaTokens({ ...base, employment: [], partTimeOnly: false }), 'mv mc31 ms78', 'a posting that does not say has no token of the kind');
  assert.equal(metaTokens(base), 'mv mc31 ms78', 'a file without job_fields has none');
  assert.equal(new Set(['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other'].map(employmentToken)).size, 7, 'one token for each type');
  assert.equal(FORMAT, 3, 'format 3: an index made before the tokens of job_fields is not used');
});

test('a term that occurs in a text leaves all its tokens in that text, next to each other and in order; a word leaves its token exactly when it stands alone', () => {
  let seed = 31337;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const alphabet = ['a', 'b', 'i', 'A', 'I', 'Ａ', 'ｉ', '1', '0', '経', '理', '部', ' ', '\n', 'の', 'ｺ', 'ﾝ', 'ﾞ', 'ﾊ', '㈱', '①', '-', '𠮷'];
  const make = (n) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
  let occurrences = 0, words = 0;
  for (let round = 0; round < 3000; round++) {
    const text = fold(make(5 + Math.floor(rnd() * 40)));
    const list = columnTokens(text).split(' ').filter((t) => t && !t.startsWith('w'));
    const from = Math.floor(rnd() * text.length), len = 2 + Math.floor(rnd() * 5);
    const term = text.slice(from, from + len);
    if (term.length < 2) continue;
    const phrase = termExpression({ folded: term, word: false }).slice(1, -1).split(' ');
    let found = false;
    for (let i = 0; i + phrase.length <= list.length; i++) if (phrase.every((p, k) => list[i + k] === p)) found = true;
    assert.ok(text.includes(term));
    assert.ok(found, `${JSON.stringify(text)} holds ${JSON.stringify(term)}, so its tokens must be in it, side by side`);
    occurrences++;
    // a word: the token is there exactly when a run of letters and digits of exactly these two characters stands in the text
    const two = text.match(/[a-z0-9]{2}/)?.[0];
    if (two) {
      const expected = new RegExp(`(?<![a-z0-9])${two}(?![a-z0-9])`).test(text);
      assert.equal(columnTokens(text).split(' ').includes(`w${two}`), expected, `${JSON.stringify(text)} / ${two}`);
      words++;
    }
  }
  assert.ok(occurrences > 2500 && words > 500, `${occurrences} terms and ${words} words were checked`);
});

test('originOf: the position in the text as written of a position in the folded text, whatever the folding changed in between', () => {
  const text = 'ａｂｃ㈱ｘｙｚ経理';
  const folded = fold(text);
  assert.equal(folded, 'abc(株)xyz経理');
  assert.equal(folded.indexOf('xyz'), 6);
  assert.equal(originOf(text, folded.indexOf('xyz')), 4, 'the ㈱ is three characters folded and one written');
  assert.equal(originOf(text, folded.indexOf('経理')), 7);
  assert.equal(originOf(text, 0), 0);
  assert.equal(originOf(text, 4), 3, 'a position inside the expansion of ㈱ is the ㈱');
  const kana = 'ﾊｰﾄﾞｳｪｱ開発 ﾃﾞｰﾀ分析';
  assert.equal(fold(kana), 'ハードウェア開発 データ分析');
  assert.equal(originOf(kana, fold(kana).indexOf('開発')), 7, 'ﾄﾞ is two characters written and one folded');
  assert.equal(originOf(kana, fold(kana).indexOf('分析')), kana.indexOf('分析'));
  assert.equal(originOf('abc', 99), 3, 'past the end is the end');
  const plain = 'この文章は何も変わりません。'.repeat(200);
  assert.equal(originOf(plain, 1234), 1234, 'text that folding leaves alone: the same position');
  // changes before the position that cancel each other (㈱ is three characters folded, +2; ﾊﾞ is one, -1 each): the lengths alone do not tell
  const cancelling = `㈱ﾊﾞﾊﾞ${'あ'.repeat(50)}目的`; // as written: ㈱ at 0, ﾊ at 1 and 3, あ from 5, 目 at 55; folded: (株) at 0-2, バ at 3 and 4, あ from 5, 目 at 55
  assert.equal(fold(cancelling), `(株)ババ${'あ'.repeat(50)}目的`);
  assert.equal(fold(cancelling).length, cancelling.length, 'the lengths are equal, the positions are not all');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 55].map((p) => originOf(cancelling, p)), [0, 0, 0, 1, 3, 5, 55]);
  // and at every position of a text with all kinds of changes, the answer is the character that folds to that position
  const mixed = 'ａｂ㈱ﾊﾞｶﾞ①ー開発ＡＩ⑴テ\u0000'.repeat(3);
  for (let p = 0; p < fold(mixed).length; p++) {
    const at = originOf(mixed, p);
    assert.ok(fold(mixed.slice(0, at + 1)).length > p && (at === 0 || fold(mixed.slice(0, at)).length <= p), `position ${p} -> ${at}`);
  }
});
