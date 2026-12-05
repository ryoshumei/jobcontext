// The recruiting-site platforms whose list and search pages are no postings, and where their postings are. Pure: no fs, no network. One table for the two readers of it:
//   - the loader's quality gate (quality.mjs, rule search_page) drops a row at a list address;
//   - the own-site crawler (a step of the operator's pipeline, not in this repository) treats a page at a list address as a list whatever its cards, as the owner decided, follows
//     the links of the platform's own posting shape from it, and never writes the list itself.
//
// These are products that a customer runs on a domain of its own (saiyo.example.co.jp, recruit.example.jp ...) or on a subdomain of the vendor (<tenant>.bizpla.jp), or,
// for job-gear.net, on one host with the tenant as the first path segment (job-gear.net/<tenant>/...). 2026-10-18: 2,399 rows of the main database are list or search pages of these
// five families (bizpla 34, jobfind 916, saiyo-job 839, job-gear 146, list pages 464); none carries JSON-LD, none is a posting page of the same site.
//
//   SEARCH_PAGE_URLS               [[family, pattern]]: the address of a list or search page, tested against the address of the page (jobs.final_url)
//   listPlatformOf(url)            -> the family whose list or search address this is, or null
//   isPostingOf(family, url)       does the address have the shape of a posting page of the family (bizpla /job/index/detail/, jobfind /job/<area>/<id>, saiyo-job /job/-/info/detail/,
//                                  job-gear ...MDkyujin_d.htm|CDdetail.htm|MDdetail.htm, /detail/<prefecture>/ct_N/<id>/)?
//   postingPlatformOf(url)         -> the family whose posting address this is, or null (a list, a hub, a front page, a tenant's top, no address): what the crawler's tools ask of an address
//   platformRoot(family, url)      -> the directory of the tenant that holds its lists and its postings: '/jobfind-pc/', '/job/-/info/', '/job/index/', '/<tenant>/' (job-gear), '/'.
//                                  The crawl scope of a list entry, in the crawler: the directory of the page itself would leave the postings outside it.
// A platform is added here with the check quality.mjs asks for: all its list rows are lists, and no posting page matches (platforms.test.mjs).
const PLATFORMS = [
  {
    name: 'bizpla',
    list: /\/job\/index\/slist\//,
    posting: /\/job\/index\/detail\//,
    root: (path) => path.match(/^(.*?\/job\/index\/)/)?.[1] ?? '/',
  },
  {
    name: 'jobfind',
    list: /\/(?:jobfind-pc|brand-jobfind)\/area\//,
    posting: /\/(?:jobfind-pc|brand-jobfind)\/job\/[A-Za-z]+\/\d+(?:[/?#]|$)/,
    root: (path) => path.match(/^(.*?\/(?:jobfind-pc|brand-jobfind)\/)/)?.[1] ?? '/',
  },
  {
    name: 'saiyo-job',
    list: /\/job\/-\/info\/list(?:[_/?#]|$)/,
    posting: /\/job\/-\/info\/detail\//,
    root: (path) => path.match(/^(.*?\/job\/-\/info\/)/)?.[1] ?? '/',
  },
  {
    name: 'job-gear',
    list: /\/(?:MLkyujin_l|CLlist)\.htm|\/list\.htm\?L=/,
    posting: /\/(?:[A-Za-z]{2})?(?:kyujin_d|detail)\.htm(?:[?#]|$)/,
    root: (path) => path.match(/^(\/[^/]+\/)/)?.[1] ?? '/', // job-gear.net/<tenant>/...: the tenant is the first segment, on the vendor's host and on a customer's own
  },
  {
    name: 'list pages',
    list: /\/list\/(?:[a-z0-9-]+\/)?(?:et|ds|jt|br)_[0-9a-z_]+\/?(?:[?#]|$)/i,
    posting: /\/detail\/[a-z0-9-]+\/ct_\d+\/\d+\/?(?:[?#]|$)/i,
    root: () => '/',
  },
];

export const SEARCH_PAGE_URLS = PLATFORMS.map(({ name, list }) => [name, list]);

const family = (name) => PLATFORMS.find((p) => p.name === name);

export function listPlatformOf(url) {
  const s = String(url ?? '');
  return PLATFORMS.find((p) => p.list.test(s))?.name ?? null;
}

export function isPostingOf(name, url) {
  return Boolean(family(name)?.posting.test(String(url ?? '')));
}

export function postingPlatformOf(url) {
  const s = String(url ?? '');
  return PLATFORMS.find((p) => p.posting.test(s))?.name ?? null;
}

export function platformRoot(name, url) {
  return family(name)?.root(new URL(String(url)).pathname) ?? '/';
}
