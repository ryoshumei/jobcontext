// Run: node --test mcp/prefectures.test.mjs
// The 47 prefectures as the prefecture condition accepts them: the name with its suffix (how job_fields holds it), without it, and in English.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { PREFECTURES, prefectureName } = await import('./prefectures.mjs');

test('there are 47 prefectures, each known by its name with the suffix, without it, and in English', () => {
  assert.equal(PREFECTURES.length, 47);
  assert.equal(new Set(PREFECTURES.map(([name]) => name)).size, 47, 'each once');
  assert.equal(new Set(PREFECTURES.map(([, english]) => english)).size, 47);
  for (const [name, english] of PREFECTURES) {
    assert.match(name, /^(北海道|.{1,3}[都府県])$/u, name);
    assert.equal(prefectureName(name), name);
    assert.equal(prefectureName(name === '北海道' ? name : name.slice(0, -1)), name, `${name} without its suffix`);
    assert.equal(prefectureName(english), name, english);
    assert.equal(prefectureName(english.toUpperCase()), name);
    assert.equal(prefectureName(english.toLowerCase()), name);
  }
  // pinned by hand, so that the table is not only checked against itself
  for (const [given, name] of [['東京', '東京都'], ['京都', '京都府'], ['大阪', '大阪府'], ['Hokkaido', '北海道'], ['神奈川', '神奈川県'], ['Kyoto', '京都府'], ['Osaka', '大阪府'], ['Okinawa', '沖縄県'], ['鹿児島県', '鹿児島県'], ['Hyogo', '兵庫県']]) {
    assert.equal(prefectureName(given), name, given);
  }
});

test('width, case, blanks and macrons do not matter, and the usual English suffixes are dropped', () => {
  for (const [given, name] of [['ＴＯＫＹＯ', '東京都'], [' tokyo ', '東京都'], ['\tTokyo\n', '東京都'], ['Ōsaka', '大阪府'], ['Hyōgo', '兵庫県'], ['Kōchi', '高知県'], ['Ōita', '大分県'], ['Tokyo-to', '東京都'], ['Osaka Prefecture', '大阪府'], ['Kanagawa-ken', '神奈川県'], ['Kyoto-fu', '京都府'], ['Gumma', '群馬県'], ['東京都 ', '東京都'], ['　東京　', '東京都'], ['ＯＳＡＫＡ', '大阪府'], ['Kyoto  Prefecture', '京都府']]) {
    assert.equal(prefectureName(given), name, JSON.stringify(given));
  }
});

test('anything else is no prefecture: another place, a part of a name, the wrong suffix, a nationwide word, something that is not text', () => {
  for (const bad of ['', ' ', '東京都千代田区', '千代田区', 'Tokyo Tower', 'Tokyo, Japan', 'Atlantis', '東京県', '大阪都', '京', 'tok', 'tokyo;', "tokyo' OR 1=1 --", '日本', 'Japan', '全国', 'nationwide', '海外', 'remote', 'unknown', '北海', '\u0000', 'tokyo\u0000', null, undefined, 7, true, ['tokyo'], { name: 'tokyo' }]) {
    assert.equal(prefectureName(bad), null, JSON.stringify(bad));
  }
});
