// Run: node --test jobs/platforms.test.mjs
// The recruiting-site platforms whose list and search pages are no postings (platforms.mjs): which address is a list, which is a posting of the same platform, and where a
// tenant's part of the site begins. The families, and the shapes of their list and posting addresses, are the platforms' own: the rule names them. Every host, tenant, id, area and
// query below is made up in those shapes, so that each pattern is still met as a real address would meet it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SEARCH_PAGE_URLS, isPostingOf, listPlatformOf, platformRoot, postingPlatformOf } from './platforms.mjs';

// [family, list addresses, posting addresses]
const FAMILIES = [
  ['bizpla',
    ['https://vorlu.bizpla.example/job/index/slist/stype/condition/job-0/57', 'https://resort-quenta.bizpla.example/job/index/slist/stype/condition', 'https://pimsa.bizpla.example/job/index/slist/stype/keyword/wd/%EF%BC%BBQZRV%EF%BC%BD'],
    ['https://tadiru.bizpla.example/job/index/detail/id/6402518/q/c2tpbmQvcGhyYXNlL2pvYi0xLzU4L3dkLyVFNyVCNSU4QyVFNyU5MCU4NiVFOCU4MSVCNw%3D%3D']],
  ['jobfind',
    ['https://maroven-recruit.example/jobfind-pc/area/All?jobtype=00007%2C00011%2C00019&page=2', 'https://kelbo-recruit.example/jobfind-pc/area/NorthArea/NorthPref/03217', 'https://jobs.fenwa.example/brand-jobfind/area/EastArea/EastPref/13104'],
    ['https://jobs.fenwa.example/brand-jobfind/job/NorthArea/286', 'https://zuliko-job.example/jobfind-pc/job/NorthArea/7391', 'https://brantis-recruit-career.example/jobfind-pc/job/All/2947', 'https://osmeru-job.example/jobfind-pc/job/CentralArea/5072']],
  ['saiyo-job',
    ['https://yarnipo-kyujin.example/job/-/info/list?area=5&pref=31', 'https://saiyo-delvo.example/job/-/info/list_brand-B0007', 'https://quimo-hotels-saiyo.example/job/-/info/list'],
    ['https://wexa-recruit.example/job/-/info/detail/M0003517', 'https://nobila-recruit.example/job/-/info/detail/M0006829']],
  ['job-gear',
    ['https://job-gear.example/gartosrv2/all/qGt_1_20_DUD%2CID/MLkyujin_l.htm', 'https://www.hurima-recruit.example/hurimasupport/all/v_47_318/ZPT_2_10_DUD%2CID/CLlist.htm', 'https://www.hurima-recruit.example/hurima/list.htm?L=QRTList&BCD=XWZ&NOI=1'],
    ['https://job-gear.example/plenta02/AC0574813926/MDkyujin_d.htm', 'https://job-gear.example/vosku/AE0318460275/CDdetail.htm', 'https://recruit.semalo.example/semalo2/A00964382015/MDdetail.htm', 'https://job-gear.example/kirvo2/A10275948631/MDdetail.htm?NOI=6',
      'https://recruit.dunel.example/dunel/AB0763920481/CDdetail.htm?_val47_=318']],
  ['list pages',
    ['https://pashu-job.example/list/et_8/?pn=3', 'https://lemira-job.example/list/osaka/ds_4/', 'https://orvenu-job.example/list/jt_6203918472/'],
    ['https://fimbo-job.example/detail/chiba/ct_384/27519036/', 'https://lemira-job.example/detail/osaka/ct_552/8160247/']],
];

test('the table of list addresses is the one the loader\'s quality gate has always used (quality.mjs reads it from here)', () => {
  assert.deepEqual(SEARCH_PAGE_URLS.map(([name]) => name), ['bizpla', 'jobfind', 'saiyo-job', 'job-gear', 'list pages']);
  assert.ok(SEARCH_PAGE_URLS.every(([, re]) => re instanceof RegExp && !re.global && !re.sticky), 'a global or sticky pattern would remember where it last matched');
});

for (const [family, lists, postings] of FAMILIES) {
  test(`${family}: its list addresses are lists of the family, its posting addresses are postings of the family, and no address is both`, () => {
    for (const url of lists) {
      assert.equal(listPlatformOf(url), family, url);
      assert.equal(isPostingOf(family, url), false, `${url} is a list`);
    }
    for (const url of postings) {
      assert.equal(isPostingOf(family, url), true, url);
      assert.equal(listPlatformOf(url), null, `${url} is a posting`);
      for (const other of FAMILIES.map(([f]) => f).filter((f) => f !== family)) assert.equal(isPostingOf(other, url), false, `${url} is not a posting of ${other}`);
    }
  });
}

test('pages of these hosts that are neither a list nor a posting of the platform are neither (a job-gear page of a tenant\'s own, a front page, a list of another kind)', () => {
  for (const url of ['https://www.hurima-recruit.example/hurima/arbeit/index.htm', 'https://www.trevak-job.example/', 'https://molvi-saiyo.example/job/-/info/', 'https://www.example.com/recruit/jobs/', 'not a url']) {
    assert.equal(listPlatformOf(url), null, url);
    assert.equal(postingPlatformOf(url), null, url);
    for (const [family] of FAMILIES) assert.equal(isPostingOf(family, url), false, `${family}: ${url}`);
  }
});

// The crawler of the operator's pipeline (not in this repository) looks a link up in its list of held addresses only when the link is a posting of some platform by its address, and
// that list holds such addresses only. postingPlatformOf names the family without the caller having to try them one by one.
test('postingPlatformOf: the family whose posting address this is, or null for a list, a hub, a front page, a tenant\'s top and anything that is no address', () => {
  for (const [family, lists, postings] of FAMILIES) {
    for (const url of postings) assert.equal(postingPlatformOf(url), family, url);
    for (const url of lists) assert.equal(postingPlatformOf(url), null, url);
  }
  for (const url of ['https://selpo-job.example/recruit/', 'https://job-gear.example/rondami/', 'http://job-gear.example/rondami/', 'https://kuvaren.example/recruit', 'https://vorlu.bizpla.example/', '', null, undefined]) assert.equal(postingPlatformOf(url), null, String(url));
});

test('the root of a tenant: the directory that holds both its lists and its postings, so that a posting is in the scope of the list that links to it', () => {
  const root = (url) => platformRoot(listPlatformOf(url), new URL(url));
  assert.equal(root('https://vorlu.bizpla.example/job/index/slist/stype/condition/job-0/57'), '/job/index/');
  assert.equal(root('https://maroven-recruit.example/jobfind-pc/area/All?page=2'), '/jobfind-pc/');
  assert.equal(root('https://jobs.fenwa.example/brand-jobfind/area/EastArea/EastPref/13104'), '/brand-jobfind/');
  assert.equal(root('https://yarnipo-kyujin.example/job/-/info/list?area=5&pref=31'), '/job/-/info/');
  assert.equal(root('https://job-gear.example/gartosrv2/all/qGt_1_20_DUD%2CID/MLkyujin_l.htm'), '/gartosrv2/', 'the platform is one host for many tenants: the first segment is the tenant');
  assert.equal(root('https://www.hurima-recruit.example/hurima/list.htm?L=QRTList&BCD=XWZ&NOI=1'), '/hurima/');
  assert.equal(root('https://lemira-job.example/list/osaka/ds_4/'), '/', 'one host per customer: the whole host');
});

test('a posting of a tenant lies under the root of the tenant\'s list (the crawl scope of the list reaches the posting), a posting of another tenant of the same host does not', () => {
  const under = (list, posting) => new URL(posting).pathname.startsWith(platformRoot(listPlatformOf(list), new URL(list)));
  for (const [list, posting] of [
    ['https://vorlu.bizpla.example/job/index/slist/stype/condition/job-0/57', 'https://vorlu.bizpla.example/job/index/detail/id/6402518/q/c2tpbmQ'],
    ['https://maroven-recruit.example/jobfind-pc/area/All?page=2', 'https://maroven-recruit.example/jobfind-pc/job/EastArea/219'],
    ['https://jobs.fenwa.example/brand-jobfind/area/EastArea/EastPref/13104', 'https://jobs.fenwa.example/brand-jobfind/job/EastArea/219'],
    ['https://nobila-recruit.example/job/-/info/list?area=6&pref=23&city=23105', 'https://nobila-recruit.example/job/-/info/detail/M0006829'],
    ['https://job-gear.example/melto2/all/WQB_1_20_DUD%2CID/MLkyujin_l.htm', 'https://job-gear.example/melto2/AB0842716593/MDkyujin_d.htm'],
    ['https://lemira-job.example/list/osaka/ds_4/', 'https://lemira-job.example/detail/osaka/ct_552/8160247/'],
  ]) assert.ok(under(list, posting), `${posting} under the root of ${list}`);
  assert.equal(under('https://job-gear.example/melto2/all/WQB_1_20_DUD%2CID/MLkyujin_l.htm', 'https://job-gear.example/plenta02/AC0574813926/MDkyujin_d.htm'), false, 'another tenant of the same host');
  assert.equal(under('https://job-gear.example/melto2/all/WQB_1_20_DUD%2CID/MLkyujin_l.htm', 'https://job-gear.example/melto22/AB0842716593/MDkyujin_d.htm'), false, 'a tenant whose name starts with ours is not ours');
  assert.equal(under('https://maroven-recruit.example/jobfind-pc/area/All?page=2', 'https://maroven-recruit.example/brand-jobfind/job/EastArea/219'), false, 'the other product line of the same host is not the list\'s');
});
