// Run: node --test mcp/search.test.mjs
// What search_jobs finds, and what it says when it could not look everywhere. Every test runs over a database with the search index and over one without (harness.mjs):
// where there is no index, each case that depends on how short terms are looked up runs twice, once through the trigram index of the postings and once by reading texts
// (the way a term too common for that index is found), and all of them must give the same answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness } from './harness.mjs';
import { fold } from './fold.mjs';
import { parseQuery, wordIn } from './search.mjs';

const { open, call, json, t, idOf, order, mode } = await createHarness();

// Fixture rows by position (testdb.mjs): 1 施工管理 (経理, 溶接, 検査 in its text), 22 クロージング担当 (text ends 終了), 23 品質保証スペシャリスト (text ends QA), 24 拠点長 (text ends ３階),
// 25 企業経験者募集 (full-width digits and letters, half-width katakana), 26 コンサルタント募集, 27 Docs Writer (script, accept, ...), 28 PT Coordinator, 29 Clinic Staff (PT)
const plans = async (overrides = {}) => (mode() === 'index'
  ? [['index', await open(overrides)]]
  : [['trigrams', await open(overrides)], ['texts', await open(overrides, { tuning: { maxFtsDocs: 0 } })]]);
const search = async (service, query, args = {}) => json(await call(service, 'search_jobs', { query, limit: 25, ...args }));
const ids = async (service, query, args) => order(await search(service, query, args));
const sorted = (list) => [...list].sort();

t('a term that is the last characters of a text is found: nothing follows it, and the trigram index has no entry that starts there', async () => {
  for (const [plan, service] of await plans()) {
    assert.deepEqual(await ids(service, '終了'), [22].map(idOf), `${plan}: 終了 ends the text of one posting and is nowhere else`);
    assert.deepEqual(await ids(service, 'QA'), [23].map(idOf), `${plan}: a 2-letter word at the very end of a text`);
    assert.deepEqual(await ids(service, 'qa'), [23].map(idOf), plan);
    assert.deepEqual(await ids(service, '終了 募集'), [22].map(idOf), `${plan}: together with another short term`);
    assert.deepEqual(await ids(service, '終了 本日で'), [22].map(idOf), `${plan}: and with a long one`);
    assert.match((await search(service, '終了')).results[0].snippet, /本日で終了$/, `${plan}: the snippet reaches the end of the text`);
  }
});

t('width and spelling are not a reason to miss a posting: ３年 and 3年, 100% and 100％ and １００％, 18:00 and 18：00, ＡＩ and AI, ｺﾝｻﾙﾀﾝﾄ and コンサルタント', async () => {
  const [W1, W2] = [25, 26].map(idOf);
  for (const [plan, service] of await plans()) {
    for (const q of ['3年以上の企業経験', '３年以上の企業経験']) assert.deepEqual(await ids(service, q), [W1], `${plan}: ${q}`);
    for (const q of ['100%', '100％', '１００％']) assert.deepEqual(sorted(await ids(service, q)), sorted([W1, W2]), `${plan}: ${q}`);
    for (const q of ['18:00', '18：00', '１８：００']) assert.deepEqual(sorted(await ids(service, q)), sorted([W1, W2]), `${plan}: ${q}`);
    for (const q of ['コンサルタント', 'ｺﾝｻﾙﾀﾝﾄ']) assert.deepEqual(sorted(await ids(service, q)), sorted([W1, W2]), `${plan}: ${q} (the title of one, half-width in the text of the other)`);
    for (const q of ['ガイド', 'ｶﾞｲﾄﾞ']) assert.deepEqual(await ids(service, q), [W1], `${plan}: ${q} (a voiced katakana is two characters in half-width)`);
    for (const q of ['AI', 'ai', 'ＡＩ']) assert.deepEqual(sorted(await ids(service, q)), sorted([5, 3, 4, 25].map(idOf)), `${plan}: ${q}`);
    for (const q of ['3年', '３年']) assert.deepEqual(sorted(await ids(service, q)), sorted([0, 25].map(idOf)), `${plan}: ${q}, two characters`);
    for (const q of ['3階', '３階']) assert.deepEqual(await ids(service, q), [24].map(idOf), `${plan}: ${q}: full-width digit and the end of a text at once`);
  }
});

t('a 2-letter word stands alone in full-width letters too: ＯＪＴ is not the word ＯＪ, ＡＩＲ is not ＡＩ, but Ｂ５判 is the word Ｂ５', async () => {
  const W3 = idOf(30);
  for (const [plan, service] of await plans()) {
    for (const q of ['oj', 'OJ', 'ＯＪ']) assert.deepEqual(await ids(service, q), [], `${plan}: ${q}`);
    for (const q of ['ojt', 'ＯＪＴ', 'air', 'ＡＩＲ']) assert.deepEqual(await ids(service, q), [W3], `${plan}: ${q}`);
    for (const q of ['b5', 'B5', 'Ｂ５']) assert.deepEqual(await ids(service, q), [W3], `${plan}: ${q}`);
    assert.ok(!(await ids(service, 'AI')).includes(W3), `${plan}: AI does not find ＡＩＲ`);
  }
});

t('the snippet is cut around the spelling the posting uses, not the one that was typed', async () => {
  const service = await open();
  assert.match((await search(service, '3年以上の企業経験')).results[0].snippet, /３年以上の企業経験/);
  assert.match((await search(service, '100%')).results.find((r) => r.id === idOf(25)).snippet, /100％支給/);
  assert.match((await search(service, 'ｺﾝｻﾙﾀﾝﾄ')).results.find((r) => r.id === idOf(25)).snippet, /ｺﾝｻﾙﾀﾝﾄ経験者/);
});

t('a 2-letter word is exact in SQL: postings that only hold its letters inside other words (script, accept, receipt) are not candidates, and do not use up the budget', async () => {
  for (const [plan, service] of await plans()) {
    const found = await search(service, 'pt');
    assert.deepEqual(order(found), [28, 29].map(idOf), `${plan}: the title hit first, then the text`);
    assert.equal(found.more, false, plan);
    assert.ok(!('partial' in found), plan);
  }
  for (const tuning of [{ maxExamined: 2 }, { maxExamined: 2, maxFtsDocs: 0 }]) {
    const found = await search(await open({}, { tuning }), 'pt');
    assert.deepEqual(order(found), [28, 29].map(idOf), `the fragment posting does not take one of the two places of the budget (${JSON.stringify(tuning)})`);
    assert.ok(!('partial' in found));
  }
  for (const [plan, service] of await plans()) {
    const none = await search(service, 'ac');
    assert.deepEqual(none, { total: 0, offset: 0, results: [], more: false }, `${plan}: "ac" is inside Accountant, accept and Acme, and is a word nowhere: nothing found, and nothing missing`);
  }
});

t.legacy('a scan that runs out of rows or of time returns what it found and says partial: true; more stays false because it only means "more matched than limit"', async () => {
  // 検査 is in the text of postings 2, 12, 21 and 22 (row numbers) and in no title
  const whole = await search(await open({}, { tuning: { maxFtsDocs: 0 } }), '検査');
  assert.deepEqual(sorted(order(whole)), sorted([1, 11, 20, 21].map(idOf)));
  assert.ok(!('partial' in whole), 'a scan that reached the end is complete');

  const rows = await search(await open({}, { tuning: { maxFtsDocs: 0, scanWindow: 5, maxScanRows: 10 } }), '検査');
  assert.deepEqual(order(rows), [1].map(idOf), 'rows 1 to 10 were read: only the posting on row 2 is in them');
  assert.equal(rows.partial, true);
  assert.equal(rows.more, false);

  const timed = await search(await open({}, { tuning: { maxFtsDocs: 0, scanWindow: 5, maxScanMs: 0 } }), '検査');
  assert.deepEqual(order(timed), [1].map(idOf), 'out of time after the first window of 5 rows');
  assert.equal(timed.partial, true);

  const one = await search(await open({}, { tuning: { maxFtsDocs: 0, scanWindow: 5, maxScanRows: 10 } }), '検査', { limit: 1 });
  assert.deepEqual({ n: one.results.length, more: one.more, partial: one.partial }, { n: 1, more: false, partial: true }, 'the one posting asked for was found, but whether a second exists is not known');
});

test('the test for a 2-letter word in folded text is the rule and nothing else; the one inside SQLite for the paths without the index (wordIn) never says no where it should say yes', () => {
  const KELVIN = String.fromCharCode(0x212a), LONG_S = String.fromCharCode(0x17f);
  const NEIGHBOURS = ['', ' ', '\n', 'a', 'Z', '9', '_', '-', '/', '(', '.', 'の', '生', 'ア', 'Ａ', 'ａ', '３', 'é', LONG_S, KELVIN, '😀', '㈱', '①'];
  const CLASS = 'a-z0-9'; // the rule, on folded text: no letter or digit next to the word (full-width ones were folded to these)
  let compared = 0;
  for (const typed of ['ai', 'AI', 'ＡＩ', 'k9', 'ax', '５G']) {
    const term = parseQuery(typed)[0];
    assert.equal(term.word, true, typed);
    const reference = new RegExp(`(?<![${CLASS}])${term.folded}(?![${CLASS}])`);
    for (const spelling of term.variants) { // 'ai' and 'ａｉ', ...: the word as the text may write it
      for (const word of new Set([spelling, spelling.toUpperCase(), spelling[0].toUpperCase() + spelling[1], spelling[0] + spelling[1].toUpperCase()])) {
        for (const left of NEIGHBOURS) {
          for (const right of NEIGHBOURS) {
            const text = `前 ${left}${word}${right} 後`;
            const expected = reference.test(fold(text));
            assert.equal(term.in(fold(text)), expected, `in ${JSON.stringify(text)} for ${spelling}`);
            assert.equal(term.indexIn(fold(text)) >= 0, expected);
            if (expected) assert.equal(wordIn(text, spelling), 1, `wordIn must not leave out ${JSON.stringify(text)} for ${spelling}: the folded test would accept it`);
            compared++;
          }
        }
      }
    }
  }
  assert.ok(compared > 5000, String(compared));
  assert.equal(parseQuery('ai')[0].indexIn(fold('Thai AI')), 5, 'a fragment first, the word later: the position of the word');
  assert.equal(parseQuery('ai')[0].indexIn(''), -1);
  assert.equal(parseQuery('ai')[0].indexIn(null), -1);
  assert.equal(parseQuery('経理')[0].indexIn('月次の経理部'), 3);
  // find: the same question about a text as it is written (any width, any case), answered with a position in that text
  assert.equal(parseQuery('ai')[0].find('Thai ＡＩ'), 5, 'the full-width word, not the letters inside Thai');
  assert.equal(parseQuery('3年')[0].find('勤務３年目'), 2);
  assert.equal(parseQuery('(株)')[0].find('架空食品㈱　関西'), 4, 'the ㈱ is the (株)');
  assert.equal(parseQuery('ハード')[0].find('ﾊｰﾄﾞｳｪｱ'), 0);
  assert.equal(parseQuery('ハート')[0].find('ﾊｰﾄﾞｳｪｱ'), -1, 'ﾄ with its voiced mark is ド');
  assert.equal(parseQuery('経理')[0].find(null), -1);
  assert.equal(parseQuery('ＡＩ')[0].base, 'ai', 'base is the old name of folded');
  assert.equal(wordIn('ai', 'ai'), 1, 'the whole text');
  assert.equal(wordIn('maintain', 'ai'), 0);
  assert.equal(wordIn('ＡＩＲ', 'ａｉ'), 0);
  assert.equal(wordIn(null, 'ai'), 0);
  assert.equal(wordIn(42, 'ai'), 0);
});

test('a term that is one character repeated is refused: it is the one shape of query whose cost has no limit (50 zeros in a row are in 2.5 million places), and it matches nothing useful', () => {
  const refused = (query) => { try { parseQuery(query); return null; } catch (e) { return e; } };
  for (const term of ['00000', '0'.repeat(22), '-----', 'ーーーーー', '１１１１１１', 'ＡＡＡＡＡ', '〜〜〜〜〜〜', '–––––']) { // the last two fold to ~~~~~~ and -----
    const e = refused(term);
    assert.ok(e, `${term} is refused`);
    assert.equal(e.name, 'ToolError');
    assert.match(e.message, /one character repeated/);
    assert.match(e.message, new RegExp(`${[...fold(term)].length} times`), 'it says how long the run is, once folded');
  }
  assert.match(refused(`経理 ${'0'.repeat(30)}`).message, /one character repeated/, 'one such term spoils the query');
  for (const term of ['0000', '100000円', 'ああああ', '0000-0000', 'aaaab', 'x0000000000000000000y', '0000 0001']) assert.equal(refused(term)?.message.match(/one character repeated/), undefined, `${term} is a term like any other`);
  assert.match(refused('x'.repeat(61)).message, /60 characters/, 'the length comes first');
});

test('the terms of one query add up to at most 100 characters (once folded): the work grows with the length of the phrases asked for', () => {
  const word = (n, c) => Array.from({ length: n }, (_, k) => String.fromCodePoint(c + k)).join(''); // n different characters
  assert.equal(parseQuery(`${word(50, 0x4e00)} ${word(50, 0x4e80)}`).length, 2, '100 characters in all');
  const e = (() => { try { parseQuery(`${word(50, 0x4e00)} ${word(51, 0x4e80)}`); } catch (x) { return x; } })();
  assert.ok(e);
  assert.equal(e.name, 'ToolError');
  assert.match(e.message, /101 characters/);
  assert.match(e.message, /at most 100/);
  assert.equal(parseQuery(`${word(30, 0x4e00)} ${word(30, 0x4e80)} ${word(30, 0x4f00)}`).length, 3, '90 characters');
  assert.throws(() => parseQuery(`${word(40, 0x4e00)} ${word(40, 0x4e80)} ${word(40, 0x4f00)}`), /120 characters/);
  assert.equal(parseQuery(`${'ａ'.repeat(4)} ${word(60, 0x4e00)}`).length, 2, 'what counts is the folded length: four full-width letters are four characters');
});

t('a half-width kana with its voiced mark is the voiced kana: ガイト is not the beginning of ｶﾞｲﾄﾞ, and ガイド is', async () => {
  const W1 = idOf(25);
  for (const [plan, service] of await plans()) {
    assert.deepEqual(await ids(service, 'ガイト'), [], `${plan}: ト is not ド`);
    assert.deepEqual(await ids(service, 'ｶﾞｲﾄ'), [], `${plan}: nor in half-width`);
    assert.deepEqual(await ids(service, 'ガイド'), [W1], plan);
    assert.deepEqual(await ids(service, 'ｶﾞｲﾄﾞ'), [W1], plan);
  }
});
