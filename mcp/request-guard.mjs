// The guard on the request of search_by_meaning: a pure function of the text. jobContext tells its users that the server takes no resume (the user's own AI reads it, and sends a
// short request about the job to find, one for each direction it wants to look in). The tool's description says so to the model; this is what does not depend on the model having read it.
//
//   requestProblem(text, {maxChars, thisYear}) -> null, or {kind, message}   (thisYear: the current year; the tests set it)
//     blank     nothing to search with
//     contact   an email address (also as x (at) gmail (dot) com, x @ gmail . com, x at gmail.com, x アット gmail.com or with 。 for the dot), a phone number (in any width, with any blank,
//               dot, hyphen, slash or the long mark between its groups of digits, and with +81, (+81) or 81 before it; a number of a posting with its label, 求人番号 0123456789, is none)
//               or a link (a scheme, www. or a path after a domain: blog.example.dev/taro; Example.com or shop.example.co.jp alone is the name of a company); a postal code too
//     resume    reads like a resume, by what it holds, not by one word (below)
//     long      more than maxChars characters (200 by default: a sentence, not a profile); characters, not the UTF-16 units of the text
//     lines     more than 3 lines (any line break: \n, \r, \v, \f, NEL, and the separators of lines and paragraphs of Unicode)
//
// A resume is recognised by its features, on the text folded as the search folds it (fold.mjs: full-width and half-width forms are one, case does not matter, ： is :, 〜 is ~):
//   - one of these is enough: a labelled personal detail (氏名：, 生年月日, date of birth:, 学歴：, 姓名：...), a birth date or an age with a sex (1990年4月1日生まれ, 昭和60年生, 35歳 女性),
//     two dates of a career (2018年4月 ... 2021年3月), one that begins a period (2019年4月〜), a span of years (2016-2020, 2019〜2022年, 2020-present), two lines that begin with a year.
//     A career is in the past: those dates count only when one of the years is before this year, so that 2026年4月入社 or 2026年10月入社, 2026年4月〜勤務可 and 26卒〜27卒 in a request about a
//     start in the future are requests (a resume of someone who has only just begun is caught by its other features);
//   - two of these are: a word of a resume (履歴書, 職務経歴書, resume, curriculum vitae, 简历), of a letter of application (自己PR, 志望動機), a narrative of a career (勤務してきました), more than
//     one employer (株式会社 twice), a school with a graduation (〇〇大学経済学部卒業), a self-introduction (私は...).
// One word alone is a request about a job: 履歴書不要 (no resume needed), 学歴不問, 2027年4月入社 (a start in April), 27卒, 経験5年, 30代, 40歳以上歓迎 are requests, and none may be refused. A
// false refusal costs a person a search, a missed resume one more line the server never keeps: both are counted in request-guard.test.mjs, over made-up sets (request-sets.mjs).
// The text is looked at up to 2,000 characters, so that a pasted document costs no more than a sentence does. What a message says does not repeat what was sent.
import { fold } from './fold.mjs';

export const REQUEST_MAX_LINES = 3;
const LOOKED_AT = 2_000;
const EXAMPLE = '経理 月次決算 東京 リモート可';

// ---- contact details -------------------------------------------------------------------------------------------------------------------------------------------------------------
// An email address: blanks around the @ and the dots are allowed (x @ gmail . com), and so are the ways people spell the signs out to get past a filter: (at) [at] {at} and (dot), in
// Japanese too (アット), the full stop of Japanese (taro@gmail。com), and the words themselves. "at" alone is a word of English (jobs at Example.com is a request), so the word with a literal dot
// is an address only next to a common mailbox provider (taro at gmail.com) or for a handle that looks like one (a dot, an underscore or a digit in it: taro.yamada at example.co.jp), and
// with the word dot as well (taro at gmail dot com), whatever the domain. アットマーク names the sign; アットマークトルミ would be a company, and so a katakana letter after it makes it a name.
const EMAIL = /[a-z0-9._%+-]+\s*@\s*[a-z0-9-]+(?:\s*\.\s*[a-z0-9-]+)+/;
const SPOKEN_EMAIL = /[a-z0-9._-]+\s+at\s+[a-z0-9-]+(?:\s+dot\s+[a-z0-9-]+)+/;
const MAILBOXES = 'gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|gmx|zoho|docomo|ezweb|au|softbank|nifty|biglobe|so-net|ocn|plala|qq|163|126|sina|naver|daum|kakao|mail|yandex';
const SPOKEN_AT_MAILBOX = new RegExp(String.raw`[a-z0-9._-]+\s+at\s+(?:${MAILBOXES})(?:\.[a-z0-9-]+)+`);
const SPOKEN_AT_HANDLE = /(?<![a-z0-9._-])(?:[a-z0-9]+[._][a-z0-9._-]*|[a-z]+\d[a-z0-9._-]*)\s+at\s+[a-z0-9-]+(?:\.[a-z0-9-]+)+/;
const KATAKANA_AT = /[a-z0-9._-]+\s*(?:アット|あっと)\s*[a-z0-9-]+(?:\.[a-z0-9-]+)+/;
const AT_MARK = /アットマーク(?![ァ-ヺー])|あっとまーく(?![ぁ-ゖー])/;
const spelled = (words) => new RegExp(String.raw`\s*[(\[{<【]\s*(?:${words})\s*[)\]}>】]\s*`, 'g');
const SPELLED_AT = spelled('at|アット|あっと'), SPELLED_DOT = spelled('dot|ドット|どっと');
const hasEmail = (folded) => {
  const dotted = folded.replace(/。/g, '.');
  return EMAIL.test(dotted.replace(SPELLED_AT, '@').replace(SPELLED_DOT, '.')) || SPOKEN_EMAIL.test(dotted) || SPOKEN_AT_MAILBOX.test(dotted) || SPOKEN_AT_HANDLE.test(dotted) || KATAKANA_AT.test(dotted) || AT_MARK.test(folded);
};
// A link has a scheme (hxxp is how it is written to get past a filter), www., mailto:, or a path after a domain of a company in Japan or with a common ending (.com .org .net .jp .io .dev
// and the rest: blog.example.dev/taro, taro.pages.example.io/portfolio, portfolio.example.io/taro, example.net/taro). A domain alone is the name of a company or a product (Example.com, shop.example.co.jp,
// Socket.io), and so are Node.js, which ends in none of these, and ASP.NET and VB.NET, which are named before the endings are looked at: ASP.NET/C# is no link.
const LINK = /(?:https?|hxxps?|ftp):\/\/|\bwww\.|\bmailto:|\b(?!(?:asp|vb)\.net\b)[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|org|net|jp|io|dev|me|info|biz|(?:co|or|ne|go|ac|ed|gr|lg)\.jp)\//;
// A phone number of Japan has 10 or 11 digits and begins with 0 (03-1234-5678, 090-1234-5678, 0120-123-456); its groups of digits are parted by blanks, dots, any hyphen, slashes,
// underscores, the middle dot or the katakana long mark (090 1234 5678, 090.1234.5678, 090/1234/5678, 090ー1234ー5678), which GAP closes into a hyphen before the number is looked for, and its
// groups may be as short as two digits (090 12 34 56 78). A date (04.01.2027), a time (09 00 17 30), a version or a salary has another number of digits: the digits of a number are counted,
// not the shape of it. The country code comes in the forms +81 90 ..., +81 (0)90 ..., (+81) 90 ... (TRUNK takes the brackets off for a second look) and 81 90 ... Digits that run on (no gap) are
// a phone number unless the word before them says that they are a number (番号, ナンバー, コード, no., id, ref: 求人番号 0123456789, 注文番号, 案件ID:) and no word of a phone or a contact stands
// there as well (電話番号 0312345678). A word that stands before a phone as often as before a number (受付, 応募, 求人, 登録, お問い合わせ) is no label of a number: 応募は09012345678まで is a phone.
const GAP = /(?<=\d)[\s.\-ー・/_]+(?=\d)/g;
const TRUNK = /\(\s*(\+?\d{1,4})\s*\)/g;
const JAPANESE_NUMBER = /(?<![\d-])0\d{1,4}(?:-\d{1,4}){1,5}(?![\d-])|(?<![\d-])0\d{9,10}(?![\d-])/g;
const COUNTRY_81 = /(?<![\d-])81-\d{1,4}(?:-\d{2,4}){2,3}(?![\d-])/g;
const PHONE_LABEL = /(?:電話|携帯|ケータイ|連絡|問い?合わせ|問合せ|☎|📞|\b(?:tel|fax|phone|mobile|cell|call|contact)\b)[^\d]{0,8}$/;
const NUMBER_LABEL = /(?:番号|ナンバー|コード|\b(?:no|id|ref|req|number|code|ticket)\b)[^\d]{0,4}$/;
const OTHER_NUMBER = new RegExp([
  String.raw`\(\s*0\d{1,4}\s*\)\s*\d{1,4}-\d{3,4}`, // (03)1234-5678
  String.raw`\+\d{1,3}[\s-]?\d{1,4}(?:[\s-]?\d{2,4}){2,3}`, // +81 90 1234 5678, +81-3-1234-5678
  String.raw`(?<![\d-])1[3-9]\d{9}(?![\d-])`, // 13812345678
  String.raw`〒\s?\d{3}-?\d{4}`, // a postal code is an address
].join('|'));
const digitsOf = (text) => text.replace(/\D/g, '').length;
const japaneseNumber = (view) => [...view.matchAll(JAPANESE_NUMBER)].some((m) => {
  if (![10, 11].includes(digitsOf(m[0]))) return false;
  if (m[0].includes('-')) return true;
  const before = view.slice(Math.max(0, m.index - 16), m.index);
  return PHONE_LABEL.test(before) || !NUMBER_LABEL.test(before);
});
const hasPhone = (folded) => {
  const closed = folded.replace(GAP, '-');
  return [closed, closed.replace(TRUNK, '$1')].some((view) => japaneseNumber(view) || (view.match(COUNTRY_81) ?? []).some((m) => [11, 12].includes(digitsOf(m))) || OTHER_NUMBER.test(view));
};

// ---- the look of a resume ---------------------------------------------------------------------------------------------------------------------------------------------------------
const LABELS = ['氏名', '姓名', '名前', 'フリガナ', 'ふりがな', '生年月日', '出生年月日', '出生日期', '出生年月', '年齢', '性別', '性别', '国籍', '現住所', '住所', '住址', '連絡先', '联系方式', '電話', '电话', '電話番号', 'メール', '邮箱',
  '学歴', '職歴', '職務経歴', '経歴', '自己pr', '志望動機', '志望动机', '教育背景', '工作经历', '个人简介', '自我评价', '求职意向',
  'name', 'full name', 'date of birth', 'dob', 'birth date', 'age', 'gender', 'nationality', 'address', 'phone', 'email', 'education', 'work experience', 'employment history', 'references', 'objective'];
const LABELLED = new RegExp(`(?:^|[\\s,、;/|])(?:${LABELS.join('|')})\\s*:`, 'm');
const BIRTH = /生年月日|出生日期|(?:19|20)\d{2}年\d{1,2}月\d{1,2}日生|(?:19|20)\d{2}年生まれ|(?:昭和|平成)\s*\d{1,2}年(?:\d{1,2}月)?(?:\d{1,2}日)?生|\bdate of birth\b|\bdob\b|\bborn\s+(?:in\s+)?(?:19|20)\d{2}/;
const AGE_AND_SEX = /\d{2}歳\s*(?:の\s*)?(?:男性|女性|男|女)|(?:男性|女性|男|女)\s*\d{2}歳|\d{2}岁/;
// a year and a month: 2019年4月, 2019/04, 2019.4, 2019-04, 令和3年4月
const YEAR_MONTH = /(?:19|20)\d{2}\s*(?:年\s*\d{1,2}\s*月|[/.]\s*\d{1,2}(?!\d)|-\s*\d{1,2}(?!\d))|(?:令和|平成|昭和)\s*\d{1,2}\s*年\s*\d{1,2}\s*月/g;
const PERIOD_BEGINS = new RegExp(`(?:${YEAR_MONTH.source})\\s*(?:~|-|から|至)`, 'g');
// 2016-2020, 2019~2022年, 2010年~2020年, 2020 - present
const YEAR_SPAN = /\b(?:19[89]\d|20[0-3]\d)\s*年?\s*(?:~|-|to|から|至)\s*(?:(?:19[89]\d|20[0-3]\d)\s*年?|現在|至今|present|now|current)(?!\d)/g;
const STARTS_WITH_YEAR = /^\s*(?:19|20)\d{2}/gm;
const ERAS = { 令和: 2018, 平成: 1988, 昭和: 1925 };
// the year a piece of text starts with: 2019年4月 -> 2019, 令和3年4月 -> 2021
const yearOf = (piece) => {
  const era = /(令和|平成|昭和)\s*(\d{1,2})/.exec(piece);
  return era ? ERAS[era[1]] + Number(era[2]) : Number(/(?:19|20)\d{2}/.exec(piece)?.[0]);
};
const anyBefore = (pieces, thisYear) => pieces.some((piece) => yearOf(piece) < thisYear);

const NOUNS = /履歴書|職務経歴書|経歴書|職歴書|résumé|resume|curriculum vitae|\bcv\b|简历|履历|个人简历/g;
const APPLICATION = /自己pr|自己紹介|志望動機|志望动机|自我评价|自我介绍/g;
const NARRATIVE = /(?:勤務|担当|経験|従事|在籍|所属)(?:して)?(?:きました|おりました|いました)/;
const EMPLOYERS = /株式会社|有限会社|合同会社|\(株\)|\(有\)|\binc\.|\bcorp\.|\bco\., ?ltd/g;
const SCHOOL = /(?:大学院?|高等学校|高校|専門学校|短期大学)\S{0,10}(?:卒業|入学|修了|中退)|(?:university|college)[^.\n]{0,40}(?:graduat|degree|\bba\b|\bbs\b|\bma\b|\bmsc\b|\bphd\b)/;
const SELF_INTRO = /^(?:私は|わたしは|僕は|i am\b|i'm\b|my name\b)/m;

const distinct = (text, pattern) => new Set(text.match(pattern) ?? []).size;

// -> why the text reads like a resume (a few words for the message), or null
function resumeLook(folded, thisYear) {
  if (LABELLED.test(folded)) return 'labelled personal details';
  if (BIRTH.test(folded) || AGE_AND_SEX.test(folded)) return 'a birth date or an age';
  const months = folded.match(YEAR_MONTH) ?? [], starts = folded.match(STARTS_WITH_YEAR) ?? [];
  if ((months.length >= 2 && anyBefore(months, thisYear)) || anyBefore(folded.match(PERIOD_BEGINS) ?? [], thisYear) || anyBefore(folded.match(YEAR_SPAN) ?? [], thisYear) || (starts.length >= 2 && anyBefore(starts, thisYear))) return 'dated periods of a career';
  const soft = distinct(folded, NOUNS) + distinct(folded, APPLICATION) + (NARRATIVE.test(folded) ? 1 : 0) + ((folded.match(EMPLOYERS) ?? []).length >= 2 ? 2 : 0) + (SCHOOL.test(folded) ? 1 : 0) + (SELF_INTRO.test(folded) ? 1 : 0);
  return soft >= 2 ? 'words of a resume, employers or a school' : null;
}

const LINE_BREAKS = new RegExp(String.raw`\r\n|[\r\n\v\f\u0085\u2028\u2029]`); // the last three are the next line (NEL) and the separators of lines and paragraphs of Unicode
const lineCount = (text) => text.split(LINE_BREAKS).filter((line) => line.trim() !== '').length;

export function requestProblem(text, { maxChars = 200, thisYear = new Date().getFullYear() } = {}) {
  if (typeof text !== 'string' || text.trim() === '') return { kind: 'blank', message: `The request is empty. Describe the job to find in one short sentence, for example ${EXAMPLE}.` };
  const folded = fold(text.slice(0, LOOKED_AT));
  if (hasEmail(folded) || LINK.test(folded) || hasPhone(folded)) {
    return { kind: 'contact', message: `The request holds contact details (an email address, a phone number or a link), which jobContext does not take. Describe the job to find in one short sentence (at most ${maxChars} characters, ${REQUEST_MAX_LINES} lines), for example ${EXAMPLE}. Leave out names, addresses and links.` };
  }
  const why = resumeLook(folded, thisYear);
  if (why !== null) {
    return { kind: 'resume', message: `The request reads like a resume (${why}). jobContext takes no resume: read it yourself and describe the job to find in one short sentence of at most ${maxChars} characters, for example 営業 法人向け 新規開拓 大阪, with one request for each direction (the same role, a role that uses the same skills, where the user wants to go).` };
  }
  const length = [...text].length; // characters, not the UTF-16 units of the text (a rare kanji is two)
  if (length > maxChars) return { kind: 'long', message: `The request is ${length} characters; at most ${maxChars} are accepted: a request is one short sentence about the job to find, not a profile. Shorten it, put must-have words in keywords, and send other directions as separate requests.` };
  const lines = lineCount(text);
  if (lines > REQUEST_MAX_LINES) return { kind: 'lines', message: `The request has ${lines} lines; at most ${REQUEST_MAX_LINES} are accepted. Write one short sentence about the job to find.` };
  return null;
}
