// What a page that the crawler typed jd_list is, told by its title, its address and the first lines of its text (retrieval pilot 2026-10-21). Pure: no fs, no database, no network.
//
//   pageKind(row) -> {kind, single, list}     row: {final_url (or url), title, text}
//     kind    'single'   one posting after all. A job board's detail page (求人情報詳細, MDkyujin_d.htm, detail.aspx?id=, a link back to the list), or an address that ends in the number of one job
//                        (/job/12345678/, /recruitment/1234/, /work/1234.html, /detail/123, ?jobno=123).
//             'list'     a list, a search or a page of an archive (一覧, 検索, /search/, /list/, ?page=3, /page/14/, 全N件, N件中). What a detail page says wins over what a list says; a list wins
//                        over a bare number in the address (/search/job_880 is the search for one category of jobs).
//             'unknown'  not told: the front page of a recruiting site, a page about a kind of hiring (新卒採用, 募集要項, RECRUIT), one posting that no mark tells. It stays as the crawler typed it.
//     single, list   the marks that found it (title:detail, url:detail, text:back-to-list, url:id; title:list, url:list, text:count), so that the gate can say why
//
// Why: the crawler's jd_list is right as often as a coin falls. Of 100 rows read at random 48 were one posting (the labels of the first read, by title alone, said 30), 21 lists and the rest
// careers pages about a kind of hiring, so a ranking that puts every jd_list last demotes the postings it should show first. The marks above were found on those 100 rows and measured on rows
// that were not read before (serving file 2026-10-19a, 5,545 jd_list rows): of 1,467 called single, 100 read, 100 are one posting; of 697 called list, 100 read, 100 are no posting (a list,
// a search, a company's page of its several openings, an article with the entries of its category); 3,381 are not told (a sample of 48 had 8 postings in it, so they stay as typed).
// The server un-demotes the single rows (mcp/store.mjs); the quality gate of the loader (jobs/quality.mjs, rule list_page) drops the list rows. It lives in the fields layer, which the server and the
// loader both import already (the loader's reading of part-time postings, not in this repository, takes employment.mjs from it), so that the server still imports from three directories.

const DETAIL_STRONG_URL = [
  /\/MDkyujin_d\.htm/i, /\/(?:MD|CD)detail\.htm/i, /\/kyujin_d\.htm/i,    // job-gear and the boards made with it
  /detail\.aspx\?id=/i, /\/jobboard\/detail/i,                            // snar jobboard
  /\/(?:detail|details|info\/detail)(?:\/|\?id=)[A-Za-z0-9_-]+/i,          // .../detail/123  .../details/234  .../info/detail/M0000012  .../detail?id=12
  /[?&](?:jobno|job_id|jobid)=\w+/i,                                       // ...?jobno=623
];
// an address that ends in the number of one job. recruit/page/14 and recruit/okayama/03.html are no job: the number follows the folder at once
const DETAIL_WEAK_URL = [
  /\/(?:job|jobs|job-vacancy|job_detail|jobdetail|kyujin|work|offer|offers|position|vacancy|employment-career\/list)\/(?:[^/?#]*\/)?\d{3,}(?:\/|\.html?)?(?:[?#]|$)/i, // .../job/12345678/  .../work/1234.html
  /\/(?:recruit|recruitment|career|careers)\/\d{3,}(?:\/|\.html?)?(?:[?#]|$)/i,                                                                                       // .../recruit/1234  .../recruitment/2345/
  /\/job[-_]\d+/i, /\/job-description\/\d+/i, /job_offers\/\d+/i,
];
// /list/ is a list unless a number follows it at once (/employment-career/list/123/ is a posting); /archive is no mark: WordPress keeps its single posts at /archives/job/12345
const LIST_URL = [/\/search(?:\/|\?|$)/i, /\/list(?:\/(?!\d)|\?|\/?$)/i, /[?&]page=\d/i, /\/page\/\d+/i, /\/jobs\?/i];
const LIST_TITLE = /一覧|求人検索|お仕事検索|検索結果|Search\b|求人を探す|仕事を探す/;
const COUNT = /全\s*\d+\s*件|\d+\s*件中|\d+\s*件の求人|\d+\s*件\s*(?:が)?ヒット/;
const HEAD_LINES = 8;

export function pageKind(row) {
  const title = String(row?.title ?? '').normalize('NFKC'), text = String(row?.text ?? '').normalize('NFKC'), url = String(row?.final_url ?? row?.url ?? '');
  const head = text.split('\n', HEAD_LINES).join('\n');
  const strong = [], weak = [], list = [];
  if (/求人情報詳細/.test(title)) strong.push('title:detail');
  if (DETAIL_STRONG_URL.some((re) => re.test(url))) strong.push('url:detail');
  if (/一覧に戻る/.test(head)) strong.push('text:back-to-list');
  if (DETAIL_WEAK_URL.some((re) => re.test(url))) weak.push('url:id');
  if (LIST_TITLE.test(title)) list.push('title:list');
  if (LIST_URL.some((re) => re.test(url))) list.push('url:list');
  if (COUNT.test(text)) list.push('text:count');
  const kind = strong.length ? 'single' : list.length ? 'list' : weak.length ? 'single' : 'unknown';
  return { kind, single: [...strong, ...weak], list };
}
