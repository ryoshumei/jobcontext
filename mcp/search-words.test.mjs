// Run: node --test mcp/search-words.test.mjs
// The single words of a search and the fixed vocabulary they are held against (search-words.mjs: which words of the searches the daily counters may count). The server counts, per day, how often a word of a request was asked, but only a word that is in
// a vocabulary made of its own postings: job-title terms, skills and the places of the postings, and the names of the prefectures. A word that is not in it is never stored, so a name, an address, a
// number or anything else that a person might type into a search cannot reach a counter. Pure: plain values in, plain values out; the database only for the one test of the reading.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { COMPANIES, makeFixtureDb, skip, tempDir } from './testdb.mjs';

const { FIXED_PLACE_WORDS, MIN_COMPANIES, buildVocabulary, loadVocabulary, placesOf, wordsOf } = await import('./search-words.mjs');
const tmp = tempDir();
after(() => tmp.remove());

test('wordsOf: the single words of a text are its runs of kanji, of katakana and of latin letters and digits, folded, two characters or more, none made of digits alone, each once', () => {
  assert.deepEqual(wordsOf('経理 月次決算 東京 リモート可'), ['経理', '月次決算', '東京', 'リモート'], 'リモート可 is a run of katakana and one kanji, which is no word');
  assert.deepEqual(wordsOf('Webエンジニア（Python）Go AWS'), ['web', 'エンジニア', 'python', 'go', 'aws']);
  assert.deepEqual(wordsOf('ＡＷＳ　エンジニア'), ['aws', 'エンジニア'], 'width and case are folded as the search folds them');
  assert.deepEqual(wordsOf('年収600万 27卒 3年以上'), ['年収', '年以上'], 'a number alone and a single character are no word');
  assert.deepEqual(wordsOf('経理 経理 経理'), ['経理'], 'each word once');
  assert.deepEqual(wordsOf('はたらく リモートで働く'), ['リモート'], 'hiragana is no word: it is the joints of a sentence');
  assert.deepEqual(wordsOf('C++ C# node.js'), ['c++', 'c#', 'node', 'js']);
  assert.deepEqual(wordsOf('"data engineer" python'), ['data', 'engineer', 'python']);
  assert.deepEqual(wordsOf(''), []);
  for (const notText of [null, undefined, 42, {}, ['経理']]) assert.deepEqual(wordsOf(notText), [], String(notText));
  // an address, a phone number, a name: they come apart into pieces that the vocabulary will not have
  assert.deepEqual(wordsOf('taro.yamada@example.com 090-1234-5678'), ['taro', 'yamada', 'example', 'com']);
  assert.deepEqual(wordsOf('x'.repeat(500)).length, 1, 'a very long run is one word and is cut before it is looked at');
  assert.ok(wordsOf('x'.repeat(500))[0].length <= 64);
});

test('placesOf: the cities and wards a location names, after its prefecture', () => {
  assert.deepEqual(placesOf('東京都千代田区丸の内'), ['千代田区']);
  assert.deepEqual(placesOf('神奈川県横浜市港北区'), ['横浜市', '港北区']);
  assert.deepEqual(placesOf('大阪府大阪市北区'), ['大阪市', '北区']);
  assert.deepEqual(placesOf('愛知県豊田市'), ['豊田市']);
  assert.deepEqual(placesOf('Tokyo Office'), []);
  assert.deepEqual(placesOf(null), []);
  assert.deepEqual(placesOf('千代田区 港区'), ['千代田区', '港区'], 'a location with no prefecture in front');
});

test('the vocabulary: the words of the titles and places of postings of at least ten companies, the places that are named, and the prefectures in every form; nothing else', () => {
  assert.equal(MIN_COMPANIES, 10);
  const company = (n) => `C${String(n).padStart(3, '0')}`;
  const rows = [];
  for (let n = 1; n <= 12; n++) rows.push({ company: company(n), title: `経理スタッフ 東京 ${n === 1 ? 'SECRETWORDQQQ' : ''}`, location: '東京都千代田区' });
  for (let n = 1; n <= 10; n++) rows.push({ company: company(n), title: 'エンジニア Python', location: '' }); // exactly ten companies
  for (let n = 1; n <= 9; n++) rows.push({ company: company(n), title: '営業職', location: '大阪府大阪市' }); // nine: not enough
  for (let n = 1; n <= 30; n++) rows.push({ company: company(1), title: '鈴木担当', location: '' }); // thirty postings of one company: one company
  for (let n = 1; n <= 12; n++) rows.push({ company: company(n), title: `2027 90${n}`, location: null }); // numbers alone
  const vocabulary = buildVocabulary(rows);
  for (const word of ['経理', 'スタッフ', '東京', 'エンジニア', 'python', '千代田区']) assert.ok(vocabulary.has(word), `${word} is a word of ten companies or more`);
  for (const word of ['secretwordqqq', '営業', '営業職', '大阪市', '鈴木担当', '2027', '901']) assert.ok(!vocabulary.has(word), `${word} is not`);
  // the prefectures are there whatever the postings say: their names, without the suffix, and in English
  for (const word of ['東京都', '東京', 'tokyo', '北海道', 'hokkaido', '大阪府', '大阪', 'osaka', '沖縄県', '沖縄', 'okinawa']) assert.ok(vocabulary.has(word), `${word}: a prefecture`);
  assert.equal(FIXED_PLACE_WORDS.size, 47 * 3 - 1 /* 北海道 has no suffix to take away */, 'the 47 names, without the suffix, and in English');
  assert.ok([...vocabulary].every((word) => word.length >= 2 && !/^\d+$/.test(word)));
  // the threshold is a setting of the function and not of the data
  assert.ok(buildVocabulary(rows, { minCompanies: 9 }).has('営業職'), 'with nine companies, 営業職 is a word');
  assert.deepEqual([...buildVocabulary([])].sort(), [...FIXED_PLACE_WORDS].sort(), 'no postings: the places only');
});

test('loadVocabulary reads the served postings of the file: a word of the titles of ten companies is in, a word of one company is not, and a posting that is not served has no say', { skip }, async () => {
  const companies = Array.from({ length: 12 }, (_, n) => [`09990000073${String(n).padStart(2, '0')}`, `会社${n}`, 100, null, null, null, null]);
  const posting = (n, title, extra) => [companies[n][0], `https://vocab.example/${n}/${title}`, 'hrmos', title, '東京都 千代田区', '正社員', null, `${title}の募集です。\n`, extra];
  const jobs = [
    ...companies.map((_, n) => posting(n, '経理スタッフ')),
    posting(0, 'UNIQUEWORDONE 開発'),
    ...companies.map((_, n) => posting(n, 'RESTRICTEDWORD 企画', { ai_restricted: 1 })), // twelve companies, but restricted: not served in public mode
  ];
  const { path } = await makeFixtureDb(join(tmp.dir, 'vocab'), { companies: [...COMPANIES, ...companies], jobs });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const served = loadVocabulary(db, ' AND j.ai_restricted = 0');
    assert.ok(served.has('経理') && served.has('スタッフ'));
    assert.ok(served.has('千代田区'), 'the places of the postings');
    assert.ok(!served.has('uniquewordone'), 'a word of one company');
    assert.ok(!served.has('restrictedword'), 'a posting that is not served has no say');
    assert.ok(loadVocabulary(db, '').has('restrictedword'), 'where restricted postings are served it has');
  } finally { db.close(); }
});
