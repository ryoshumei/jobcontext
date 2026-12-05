// The quality gate of the loader: which crawled rows are no postings and must not reach the database (the loader of the postings, a step of the operator's pipeline that is not in this repository, asks it for every row).
// Pure: no fs, no database, no network. screenRow(row, {companyName}) -> {keep, drop: [{rule, evidence}], warn: [{rule, evidence}]}.

// The list and search pages of recruiting-site platforms: SEARCH_PAGE_URLS, in platforms.mjs since the owner decided that the own-site crawler reads the same table (so that it never
// writes what this gate would drop). Each pattern is tested against the address of the page (jobs.final_url); every row of the main database (183,728 on
// 2026-10-17) at one of these addresses is a page of search results or a list of cards: none carries JSON-LD, none is a posting page of the same site, whose addresses
// are of another shape (bizpla /job/index/detail/, jobfind /job/<area>/<id>, saiyo-job /job/-/info/detail/, job-gear ...CDdetail.htm and ...kyujin_d.htm, /detail/<prefecture>/ct_N/<id>/).
// A platform is added there with the same check: all its list rows are lists, and no posting page matches.
import { pageKind } from '../fields/page-kind.mjs';
import { SEARCH_PAGE_URLS } from './platforms.mjs';

// The field prompts of a CMS template ("enter the name of item 1", "enter the content of item 1"). Both on one page means that nobody filled the page in (in a batch of pages read by hand: one company's sample
// office, whose values are all "1"). One generic filler line ("ここに説明文を入力してください", ダミーテキスト, テキストテキスト) is not this: real postings carry those in a field, and 0 of
// the 183,728 rows of the main database has both prompts.
const CMS_PROMPTS = [/項目名\s*[0-9０-９]*\s*を入力/, /内容\s*[0-9０-９]*\s*を入力/];

// A title that is an unrendered template: the string concatenation of the page's script (' + value + '), {{ name }}, ${name}, <%= name %>, [object Object], or the words undefined,
// null and NaN on their own. Titles are the weakest field of a crawled row (the h1 of a page whose script builds it), so this alone only warns: one company's two pages with the title
// "' + value + '" are complete postings.
const TEMPLATE_TITLE = [
  /['"`]\s*\+\s*[A-Za-z_$][\w$.[\]()]*\s*\+\s*['"`]/,
  /\{\{[^{}]*\}\}/,
  /\$\{[^{}]*\}/,
  /<%[\s\S]*?%>/,
  /\[object (?:Object|Undefined|Null)\]/i,
  /(?<![A-Za-z0-9_])(?:undefined|null|NaN)(?![A-Za-z0-9_])/,
];
// Script or template source that the text extraction let through. A few lines of it do not make a page bad (one company's postings have a jQuery call in the text): only together with a
// template title, the two symptoms of a page captured before its script had run.
const SCRIPT_LEAK = [
  /\}\s*\)\s*\(\s*(?:jQuery|\$)\s*\)/,
  /\bjQuery\s*\(\s*function\b/,
  /\$\s*\(\s*document\s*\)\s*\.\s*ready\b/,
  /\bdocument\s*\.\s*(?:write|writeln|getElementById|querySelector(?:All)?|createElement)\s*\(/,
  /[\w$]+\s*\+=\s*[\w$.]+\s*;/,
  /\breturn\s+[\w$.]+\s*;\s*\}/,
  /\/\/\s*-->/,
  /\bfunction\s*[\w$]*\s*\([^)]*\)\s*\{/,
];
const UNRENDERED_PLACEHOLDER = /\{\{[^{}\n]{1,60}\}\}/g;

const titleTemplate = (row) => (typeof row.title === 'string' ? TEMPLATE_TITLE.map((re) => re.exec(row.title)?.[0]).find(Boolean) ?? null : null);
function scriptLeak(text) {
  if (typeof text !== 'string') return null;
  const code = SCRIPT_LEAK.map((re) => re.exec(text)?.[0]).find(Boolean);
  if (code) return code;
  const placeholders = text.match(UNRENDERED_PLACEHOLDER) ?? [];
  return placeholders.length >= 2 ? placeholders.slice(0, 2).join(' ') : null;
}

// A title that is only the name of the company says nothing about the job. It is the h1 of the site (the logo) on pages whose job is named further down: all 30 posting pages of
// one welfare corporation in a batch of pages read by hand, and 748 rows of the main database (282 of them one company's), of which 563 have the full set of posting fields. So it is a warning, never a reason to drop.
// The name is compared in the way of `squash` in mcp/company-names.mjs (NFKC, lower case, no legal form, no blanks; that file is the server's and is not imported here), with
// punctuation dropped and the legal forms of the non-profit companies added; the words of a recruiting site around the name (採用サイト, の求人情報詳細, 募集要項) do not turn the title into a job title.
const LEGAL_FORMS = /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|公益社団法人|一般財団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人財団|医療法人|社会医療法人|学校法人|地方独立行政法人|独立行政法人|国立大学法人|公立大学法人|特定非営利活動法人|宗教法人|生活協同組合|農業協同組合|協同組合|有限責任事業組合|\(株\)|\(有\)/g;
const RECRUITING_WORDS = /採用サイト|採用情報詳細|求人情報詳細|採用情報|採用案内|採用ページ|採用|求人情報|求人|募集要項|募集|新卒|中途|キャリア|公式|ホームページ|サイト|ページ|recruiting|recruitment|recruit|careers?|jobs?|の/g;
const nameCore = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(LEGAL_FORMS, '').replace(/[\s\p{P}\p{S}]/gu, '');
function isOrgNameTitle(title, companyName) {
  const core = nameCore(companyName);
  if (core.length < 2 || typeof title !== 'string') return false;
  const rest = nameCore(title);
  return rest.includes(core) && rest.replaceAll(core, '').replace(RECRUITING_WORDS, '') === '';
}

// Airwork's pages for events of companies for students: 【インターンシップ＆キャリア】 in the title, and the platform's own type オープン・カンパニー＆キャリア教育等 under the label タイプ (an open company day, a briefing
// with a talk of staff, a one-hour video; no pay, a venue and a day). They are not postings: 1,132 of the 130,025 rows of the serving file 2026-10-19a, 573 of them labelled remote = full because the venue
// is フルリモート (the retrieval pilot's check of the remote labels, 2026-10-20). The same template with the type インターンシップ (31 rows) is a programme of work experience and stays. Both marks are needed:
// a title alone, or a posting that mentions an open company day, is not this. 説明会 in a title is no mark (new graduates are recruited with "説明会参加で面接確約" in it).
const EVENT_TITLE = '【インターンシップ＆キャリア】';
const EVENT_TYPE = 'オープン・カンパニー＆キャリア教育等';
const squash = (s) => String(s ?? '').normalize('NFKC').trim(); // the width of the characters does not matter
function studentEvent(row) {
  if (typeof row.title !== 'string' || typeof row.text !== 'string' || !squash(row.title).startsWith(squash(EVENT_TITLE))) return null;
  const lines = row.text.split('\n').map(squash).filter(Boolean);
  const at = lines.indexOf('タイプ');
  return at >= 0 && lines[at + 1] === squash(EVENT_TYPE) ? `the title starts with ${EVENT_TITLE} and the page's type is ${EVENT_TYPE}: an event for students, not a posting` : null;
}

// the evidence that the address of the row is the search or list endpoint of a recruiting-site platform (platforms.mjs), or null
function searchPageAddress(row) {
  const url = row.final_url ?? row.url;
  if (typeof url !== 'string') return null;
  const hit = SEARCH_PAGE_URLS.find(([, re]) => re.test(url));
  return hit ? `${hit[0]} search or list address ${url}` : null;
}

const RULES = [
  {
    // Blank only: there is nothing for a reader, the search index or the extraction. No length is guessed at (the shortest real postings of the main database, Jobcan templates,
    // have 55 characters; the sample office page read by hand, which is no posting, has 173, and is told by what is on it).
    id: 'no_text', kind: 'drop',
    check(row) {
      const chars = typeof row.text === 'string' ? row.text.replace(/\s/g, '').length : 0;
      return chars === 0 ? 'no text' : null;
    },
  },
  {
    // The site's own JobPosting JSON-LD is its statement that the page is one posting (the crawler counts several as a list), so it is believed over the address.
    id: 'search_page', kind: 'drop',
    check(row) {
      if (row.json_ld && row.page_type !== 'jd_list') return null;
      return searchPageAddress(row);
    },
  },
  {
    id: 'event_page', kind: 'drop',
    check: studentEvent,
  },
  {
    // The crawler types a page jd_list when it finds several openings on it, and that is right as often as a coin falls (page-kind.mjs: of 100 rows read, 48 were one posting). Only the pages that
    // page-kind.mjs calls a list are dropped -- a list, a search, a page of an archive: 697 of the 5,545 jd_list rows of the serving file 2026-10-19a, 100 of them read, none a posting. A page with a mark
    // of a detail page is kept whatever its address says, and so is a careers page that no mark tells (3,361 rows): the server ranks those last and says what they are.
    id: 'list_page', kind: 'drop',
    check(row) {
      if (row.page_type !== 'jd_list' || searchPageAddress(row) !== null) return null; // the address of a platform's list is the rule search_page's: one reason for one row
      const found = pageKind(row);
      return found.kind === 'list' ? `typed jd_list, and it is a list or a search (${found.list.join(', ')})` : null;
    },
  },
  {
    id: 'placeholder_page', kind: 'drop',
    check(row) {
      const text = typeof row.text === 'string' ? row.text : '';
      const found = CMS_PROMPTS.map((re) => re.exec(text)?.[0]);
      return found.every(Boolean) ? `template prompts left on the page: ${found.join(', ')}` : null;
    },
  },
  {
    id: 'broken_capture', kind: 'drop',
    check(row) {
      const template = titleTemplate(row);
      const leak = template === null ? null : scriptLeak(row.text);
      return leak === null ? null : `the title is the template ${JSON.stringify(template)} and the text has script source (${JSON.stringify(leak)})`;
    },
  },
  {
    id: 'title_template', kind: 'warn',
    check(row) {
      const template = titleTemplate(row);
      return template !== null && scriptLeak(row.text) === null ? `the title is the template ${JSON.stringify(template)}` : null;
    },
  },
  {
    id: 'title_is_org_name', kind: 'warn',
    check(row, ctx) {
      return isOrgNameTitle(row.title, ctx.companyName) ? `the title ${JSON.stringify(row.title)} is only the name of the company (${ctx.companyName})` : null;
    },
  },
];

export function screenRow(row, ctx = {}) {
  const verdict = { keep: true, drop: [], warn: [] };
  for (const rule of RULES) {
    const evidence = rule.check(row, ctx);
    if (evidence !== null) verdict[rule.kind].push({ rule: rule.id, evidence });
  }
  verdict.keep = verdict.drop.length === 0;
  return verdict;
}
