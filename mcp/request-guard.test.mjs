// Run: node --test mcp/request-guard.test.mjs
// The guard on the request of search_by_meaning (request-guard.mjs), a pure function of the text. What jobContext tells its users is that the server takes no resume: the guard is the
// part of that which does not depend on the model reading the tool's description. It refuses a request that holds contact details, one that reads like a resume (and says in what way),
// one that is longer than a sentence; it must not refuse a request that is only a request, which is the other mistake and costs a person a search. So: sets of both, made up
// (request-sets.mjs), and a count of the mistakes in each.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NORMAL_REQUESTS, RESUME_FRAGMENTS } from './request-sets.mjs';

const { requestProblem: guard } = await import('./request-guard.mjs');
const THIS_YEAR = 2026; // the year the guard counts a career from: dates before it are in the past (the guard's default is the year of the clock)
const requestProblem = (text, options) => guard(text, { thisYear: THIS_YEAR, ...options });
const kindOf = (text, options) => requestProblem(text, options)?.kind ?? null;

test('a request that holds an email address, a phone number or a link is refused as contact details, in whatever width and form it is written', () => {
  const contact = [
    'taro@example.com 経理',
    '経理の仕事 メール taro.yamada+jobs@mail.example',
    'ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ 宛にお願いします', // full-width letters and sign
    '090-1234-5678 まで連絡ください',
    '09012345678 営業',
    '０９０－１２３４－５６７８ 営業', // full-width digits and hyphens
    '営業 03-1234-5678',
    '電話 (03)1234-5678 経理',
    '0120-123-456 事務',
    'call +81 90 1234 5678 about accounting jobs',
    '+81-3-1234-5678 エンジニア',
    '联系 13812345678 会计',
    'https://example.com/jobs 経理',
    '求人 http://shop.example/recruit',
    'www.example.com の求人に似た仕事',
    'example.co.jp/recruit のような会社 経理',
    'mailto:taro@example.com',
    'sns.example.com/in/taro-yamada 営業',
    '〒100-0001 東京都千代田区 事務',
  ];
  for (const text of contact) assert.equal(kindOf(text), 'contact', text);
});

test('a word that holds a dot or a slash is not a link: Node.js, ASP.NET, TCP/IP, CI/CD, UI/UX, B2B/B2C, 24/7, 3.5年, S3/EC2, 600-1000万円', () => {
  for (const text of ['Node.js エンジニア', 'ASP.NET 開発 C#', 'Vue.js React.js 求人', '.NET 開発 東京', 'Next.js フロント', 'TCP/IP ネットワーク', 'CI/CD DevOps', 'UI/UX デザイナー', 'B2B/B2C マーケ', '24/7 運用監視', '経験3.5年 Java', 'AWS S3/EC2 インフラ', '年収600-1000万円 営業', '年収400-1000万 管理職', 'Ph.D. 研究職']) {
    assert.equal(kindOf(text), null, text);
  }
});

test('every one of 50 resume fragments that fit in a request is refused, and each is refused for what it is: contact details or the look of a resume', () => {
  assert.equal(RESUME_FRAGMENTS.length, 50);
  for (const text of RESUME_FRAGMENTS) {
    assert.ok(text.length <= 200 && text.split('\n').length <= 3, 'the fragment is not refused for its size: it would pass the limits of length and lines');
  }
  const passed = RESUME_FRAGMENTS.filter((text) => requestProblem(text) === null);
  assert.deepEqual(passed, [], `${passed.length} of 50 resume fragments pass the guard`);
  const kinds = new Set(RESUME_FRAGMENTS.map((text) => kindOf(text)));
  assert.deepEqual([...kinds].sort(), ['contact', 'resume']);
});

test('a resume is recognised by what it holds, not by one word: dated careers, birth dates, labelled personal details, a school or an employer after an employer; a single such word is not enough', () => {
  const resume = [
    '氏名：山田太郎 営業職希望', // a labelled personal detail
    'name: Taro Yamada, sales',
    '姓名：王伟 会计',
    '生年月日 1990年4月1日 経理',
    '1990年4月1日生まれ 経理',
    '昭和60年生まれ 35歳 男性 営業', // a birth year and an age with a sex
    '35歳 女性 経理10年',
    '2019年4月〜 株式会社架空 営業', // a dated period that begins and is open
    '2019年4月〜2022年3月 営業 2022年4月〜 企画', // a career
    '2019〜2022年 営業', // years that make a span
    '2018年4月 入社 2021年3月 退社 営業', // two dates of a career
    'worked 2016-2020 at ABC, 2020-present at XYZ',
    '2015 - 2019 sales, 2019 - present marketing',
    '学歴：〇〇大学卒 経理',
    '〇〇大学経済学部卒業 経理 株式会社架空 株式会社見本', // a school and two employers
    '履歴書 職務経歴書 経理', // two words of a resume
    '自己PR 志望動機 営業',
    'resume and curriculum vitae attached, accounting',
    '简历 履历 会计',
    '株式会社架空で3年、株式会社見本で5年勤務してきました 経理', // an employer after an employer
  ];
  for (const text of resume) assert.equal(kindOf(text), 'resume', text);
  const legitimate = [
    '履歴書不要 即日面接 営業職', // one word of a resume, about the job
    '学歴不問 未経験歓迎 事務',
    '27卒 技術系 総合職 2027年4月入社', // a year and a month, no period
    '2027年卒 エンジニア',
    '2026年4月入社 新卒 営業',
    '経験5年 年収700万円〜 Java',
    '30代 未経験 転職 IT',
    '40歳以上歓迎 警備 常勤',
    '男性 女性 問わず 活躍中 営業',
    '株式会社トルミ以外の自動車メーカー 経理',
    'Class of 2027 new graduate software engineer starting April 2027',
    '職歴不問 経験者優遇 製造',
    'ブランクOK 2年ぶりの復職 事務',
  ];
  for (const text of legitimate) assert.equal(kindOf(text), null, text);
});

test('dates are a career when they are in the past: a start in the future, in one month or two, in a span of years, is a request, and the same dates a year later are a career', () => {
  const future = ['2026年4月入社 2026年10月入社 どちらも可 エンジニア', '2026年4月〜 勤務開始可能 経理', '2026〜2027年卒 エンジニア', '2026-2027 new graduate engineer', '2026年4月〜2027年3月 インターン 募集中', '2026年4月 2026年10月 入社 営業'];
  for (const text of future) assert.equal(kindOf(text), null, text);
  for (const text of future) assert.equal(kindOf(text, { thisYear: 2028 }), 'resume', `${text}, in 2028`);
  assert.equal(kindOf('2025年4月 入社 2026年4月 異動 営業'), 'resume', 'one of the years is before this one');
  assert.equal(kindOf('令和5年4月 入社 令和6年4月 異動 営業'), 'resume', 'an era counts as the year it is (令和5年 is 2023)');
  assert.equal(kindOf('令和8年4月 入社 令和8年10月 入社 営業'), null, '令和8年 is 2026');
  assert.equal(requestProblem('2019年4月〜 株式会社架空 営業', { thisYear: 2019 }), null, 'a period that begins this year is no career yet');
  assert.equal(guard('2025年4月 入社 2025年10月 異動 営業', { thisYear: 2026 }).kind, 'resume');
  assert.equal(typeof guard('経理 東京')?.kind, 'undefined', 'with no year given the clock decides, and a request is a request in any year');
});

test('none of 200 requests of the kind a model writes is refused: Japanese, Chinese and English, with years of experience, a salary floor, the class of graduation, a start in April', () => {
  assert.equal(NORMAL_REQUESTS.length, 200);
  const refused = NORMAL_REQUESTS.map((text) => [text, requestProblem(text)]).filter(([, problem]) => problem !== null).map(([text, problem]) => `${problem.kind}: ${text}`);
  assert.deepEqual(refused, [], `${refused.length} of 200 requests are refused`);
});

test('a request is a sentence: at most maxChars characters (200) and 3 lines; blank is no request; both limits count what the model sent, as it was written', () => {
  assert.equal(kindOf('あ'.repeat(200)), null);
  assert.equal(kindOf('あ'.repeat(201)), 'long');
  assert.equal(kindOf('あ'.repeat(120), { maxChars: 100 }), 'long');
  assert.equal(kindOf('あ'.repeat(100), { maxChars: 100 }), null);
  assert.equal(kindOf('経理\n東京\nリモート可'), null, 'three lines');
  assert.equal(kindOf('経理\n東京\nリモート可\n年収600万'), 'lines');
  assert.equal(kindOf('経理\n\n\n東京\n\nリモート可'), null, 'blank lines are no lines');
  assert.equal(kindOf('経理\r\n東京\r\nリモート可\r\n年収600万'), 'lines');
  assert.equal(kindOf(''), 'blank');
  assert.equal(kindOf('  \n\t '), 'blank');
  assert.equal(kindOf('㌔'.repeat(120)), null, 'the characters as they were written (120), not as folded (㌔ is キロ: 240)');
  assert.equal(kindOf('㌔'.repeat(201)), 'long');
  assert.equal(kindOf(null), 'blank');
  assert.equal(kindOf(undefined), 'blank');
});

test('what the model is told teaches the right way: one short sentence about the job, one request for each direction, nothing about the person; and it says what was wrong', () => {
  const contact = requestProblem('taro@example.com 経理').message;
  assert.match(contact, /contact details \(an email address, a phone number or a link\)/);
  assert.match(contact, /one short sentence/);
  assert.match(contact, /for example 経理 月次決算 東京 リモート可/);
  const resume = requestProblem('氏名：山田太郎 営業職希望').message;
  assert.match(resume, /reads like a resume/);
  assert.match(resume, /takes no resume/);
  assert.match(resume, /read it yourself/);
  assert.match(resume, /one request for each direction/);
  assert.match(resume, /the same role, a role that uses the same skills, where the user wants to go/);
  const long = requestProblem('あ'.repeat(250)).message;
  assert.match(long, /250 characters; at most 200 are accepted/);
  assert.match(long, /one short sentence about the job to find, not a profile/);
  assert.match(long, /put must-have words in keywords, and send other directions as separate requests/);
  assert.match(requestProblem('あ'.repeat(120), { maxChars: 100 }).message, /120 characters; at most 100 are accepted/);
  const lines = requestProblem('a\nb\nc\nd').message;
  assert.match(lines, /4 lines; at most 3 are accepted/);
  assert.match(requestProblem('  ').message, /empty/);
  for (const problem of [contact, resume, long, lines]) assert.ok(problem.length < 420, `short enough to read: ${problem.length}`);
  // the message does not repeat what was sent: an email address or a number is not echoed back into logs and transcripts
  assert.doesNotMatch(requestProblem('090-1234-5678 まで連絡ください').message, /090|1234|5678/);
  assert.doesNotMatch(requestProblem('taro.yamada@example.com 経理').message, /taro|yamada|@|example\.com/);
});

test('a phone number written with blanks, dots, other hyphens or the long mark, in any width, and an email address written out ((at), (dot), blanks around the signs, アットマーク, at ... dot ...) are contact details (found in a review)', () => {
  const contact = [
    '経理 東京 090 1234 5678', '経理 東京 03 1234 5678', '経理 東京 ０９０　１２３４　５６７８', '経理 東京 090.1234.5678', '経理 東京 090ー1234ー5678', '経理 東京 090ｰ1234ｰ5678',
    '経理 東京 090−1234−5678', '経理 東京 090‐1234‐5678', '経理 東京 090–1234–5678', '経理 東京 090—1234—5678', '経理 東京 ０９０－１２３４－５６７８', '経理 TEL 0312345678', '経理 +819012345678',
    '経理 東京 090  1234  5678', 'tel:03 1234 5678 経理', '0120 123 456 事務', '０３．１２３４．５６７８ 総務',
    'x (at) gmail (dot) com', 'taro.yamada (at) gmail (dot) com 経理', 'x @ gmail . com', 'taro.yamada [at] gmail.com 経理', 'taro{at}gmail{dot}com', 'taro＠gmail．com 経理',
    'taro アットマーク gmail.com 経理', 'アットマーク', '連絡先はアットマークの前がtaro', 'taro at gmail dot com 経理', 'taro.yamada at example dot co dot jp',
  ];
  for (const text of contact) assert.equal(kindOf(text), 'contact', text);
});

test('the name of a company or a product that is a domain is no link: Zorvi.com, quorna.com, Example.com, shop.example.co.jp, Node.js, Socket.io, ASP.NET; a link has a scheme, www. or a path (found in a review)', () => {
  const fine = [
    'Zorvi.com エンジニア 東京', 'quorna.com Webエンジニア', 'Example.com カスタマーサポート 英語', 'shop.example.co.jp 物流 倉庫', 'example.co.jp のような会社 経理', 'portal.example.co.jp みたいな企業 開発', 'pevlo.com のような サービス会社',
    'Node.js バックエンド リモート', 'Socket.io Redis 開発', 'ASP.NET/C# 開発', 'Vue.js/Nuxt.js フロント', 'Zorvi.com と torumi.co.jp のような会社',
  ];
  for (const text of fine) assert.equal(kindOf(text), null, text);
  const links = ['https://example.com/jobs 経理', 'http://www.example.com', 'www.shop.example.com の求人', 'sns.example.com/in/taro-yamada 営業', 'code.example.com/taro 開発', 'blog.example.jp/taro_y 営業', 'shop.example.co.jp/recruit 物流', 'mailto:taro@example.com', 'ftp://example.com/files 経理'];
  for (const text of links) assert.equal(kindOf(text), 'contact', text);
});

test('numbers that are no phone number are none: dates, times, a salary, a range, a version, a score, a count of years, with blanks or dots between the groups (found in a review)', () => {
  const fine = [
    '入社日 04.01.2027 営業', '2027 04 01 入社 事務', '面接 09 00 から 17 30 営業', '月給 30 40 万 事務', 'TOEIC 900 点 英語', '経験 3 5 年 営業', 'ver 10.2.3 Java', 'Python 3.12 Django 5.0', '0 1 2 3 4 5 6 7 8 9 エンジニア',
    '年収 400 500 万円 経理', '郵便番号なし 東京 100 0001 事務', 'Java 17 21 Spring', '0120 のコールセンター 英語', '03 の次 1234 のあと', 'ドット絵 デザイナー', 'ドット 絵 アーティスト アット', 'アットホーム な職場 営業',
  ];
  for (const text of fine) assert.equal(kindOf(text), null, text);
});

test('the length is counted in characters, not in the UTF-16 units of the text, and the lines in every kind of line break (found in a review)', () => {
  assert.equal(kindOf('𠮷'.repeat(150)), null, '150 characters, 300 UTF-16 units');
  assert.equal(kindOf('𠮷'.repeat(200)), null);
  assert.equal(kindOf('𠮷'.repeat(201)), 'long');
  assert.match(requestProblem('𠮷'.repeat(250)).message, /250 characters; at most 200 are accepted/, 'the message counts the same way');
  assert.equal(kindOf('😀'.repeat(101), { maxChars: 100 }), 'long');
  assert.equal(kindOf('😀'.repeat(100), { maxChars: 100 }), null);
  for (const [name, separator] of [['vertical tab', '\v'], ['form feed', '\f'], ['next line (U+0085)', '\u0085'], ['line separator (U+2028)', '\u2028'], ['paragraph separator (U+2029)', '\u2029'], ['carriage return', '\r'], ['line feed', '\n']]) {
    assert.equal(kindOf(['経理', '東京', '大阪', '福岡'].join(separator)), 'lines', name);
    assert.equal(kindOf(['経理', '東京', '大阪'].join(separator)), null, `${name}: three lines`);
  }
});

test('a link to a personal page has a path after the domain, and the domains of the common endings count: blog.example.dev/taro, taro.pages.example.io/portfolio, portfolio.example.io/taro, example.net/taro; the name of a library or a company with no path is none (found when a review was checked again)', () => {
  const links = ['経理 blog.example.dev/taro', 'taro.pages.example.io/portfolio 開発', 'portfolio.example.io/taro エンジニア', 'example.net/taro 営業', 'https://blog.example/taro', 'pevlo.com/taro_y 開発', 'ポートフォリオ taro.dev/works'];
  for (const text of links) assert.equal(kindOf(text), 'contact', text);
  const fine = [
    'Socket.io Redis 開発', 'Node.js バックエンド リモート', 'ASP.NET/C# 開発', 'VB.NET/ASP.NET 開発', '.NET/C# エンジニア', 'Vue.js/Nuxt.js フロント', 'blog.example.dev の記事を書く仕事', 'pages.example.io のようなサービス 開発', 'Example.com エンジニア', 'shop.example.co.jp 物流',
  ];
  for (const text of fine) assert.equal(kindOf(text), null, text);
});

test('more ways to write a phone number are refused: +81 with the 0 in brackets, (+81), 81 without the plus, slashes and underscores between the groups, groups of two digits; a number of a posting with a label is none (found when a review was checked again)', () => {
  const phones = [
    '経理 +81 (0)90 1234 5678', '経理 +81 (0)3 1234 5678', '経理 (+81) 90 1234 5678', '経理 (+81)90-1234-5678', '経理 81 90 1234 5678', '経理 81-3-1234-5678',
    '経理 090/1234/5678', '経理 ０９０／１２３４／５６７８', '経理 090_1234_5678', '経理 090 12 34 56 78', '経理 03 12 34 56 78', '経理 090・1234・5678',
    '電話番号 0312345678', '携帯 09012345678', 'TEL:0312345678', 'tel 03 1234 5678', 'お電話は0120123456まで', '連絡先 0123456789', 'FAX 0312345678',
    // a word that can stand before a phone number (a reception, an application, an inquiry) is no label of a number unless it says "number" or "id": only 番号, ナンバー, コード, no. and id do
    'お問い合わせは0312345678まで', '応募は09012345678まで', '受付 0312345678', '求人 0312345678', '連絡 09012345678', '登録 09012345678',
  ];
  for (const text of phones) assert.equal(kindOf(text), 'contact', text);
  const fine = [
    '求人番号 0123456789', '求人番号：0123456789 経理', '管理番号 0012345678 の求人に似た仕事', 'No. 0123456789 のような仕事', 'job id 0123456789 similar roles', '案件ID:0123456789 エンジニア', '注文番号0123456789', '受付番号 0123456789 の仕事', 'ref: 0123456789',
    '81 の次 90 のあと', '入社日 04/01/2027 営業', '2027/04/01 入社 事務', '面接 09/00/17/30 営業', '24/7 運用監視', '10/20/30 の三段階 評価', '81 12 2025 のお知らせ',
  ];
  for (const text of fine) assert.equal(kindOf(text), null, text);
  assert.equal(kindOf('090 1234 5678 求人番号 0123456789'), 'contact', 'a number with a label does not hide a phone number next to it');
});

test('more ways to write an email address are refused: a full stop of Japanese (。), the word at with a literal dot for a mail provider or a handle, アット next to a domain; the name of a company with アットマーク in it, and "jobs at a company", are none (found when a review was checked again)', () => {
  const emails = [
    'taro@gmail。com 経理', 'taro@gmail｡com 経理', 'taro＠gmail。com 経理', 'taro at gmail.com 経理', 'taro.yamada at example.co.jp 営業', 'taro_123 at example.com', 'taro123 at example.com 経理', 'Taro at Gmail.com',
    'taro アット gmail.com 経理', 'taro あっと gmail.com', 'taro アット gmail。com', 'taro（アット）gmail.com', 'taro.yamada@example。ne。jp',
    'アットマーク', 'taro アットマーク gmail.com', '連絡先はアットマークの前がtaro', 'アットマークの前に名前 gmail.com',
  ];
  for (const text of emails) assert.equal(kindOf(text), 'contact', text);
  const fine = [
    'アットマークトルミ 組み込み エンジニア', '株式会社アットマークトルミ のような会社', 'アットマークトルミ', 'アットホーム な職場 営業', 'ドット絵 デザイナー',
    'jobs at Example.com エンジニア', 'roles at shop.example.co.jp 物流', 'engineers at Quorna.com', 'work at home 経理', 'positions at Zorvi 東京',
  ];
  for (const text of fine) assert.equal(kindOf(text), null, text);
});
