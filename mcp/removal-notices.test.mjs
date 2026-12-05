// Run: node --test mcp/removal-notices.test.mjs
// The owner's rule (2026-10-16): a client that asks for a posting or a company that was taken out of service learns what was removed, why and when, and where the official site is, and EVERY notice says
// that it was removed from jobContext only (it does not mean the company closed the job or stopped hiring: the AI must check the official site). At the handlers, over made-up files:
//   - get_job of the id of a removed posting answers with the notice, not with no_posting, and with nothing of the posting's content
//   - a list that names a company (search_jobs, filter_jobs, match_resume, search_by_meaning) adds "N postings of the company were removed from jobContext" (not in the results; the server cannot say
//     whether they would have matched), by reason and day, with the official link of a single company
//   - get_company says it too
//   - a serving file (job_removals) answers as the main file (job_exclusions) does
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { COMPANIES, FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';
import { createHarness } from './harness.mjs';
import { jobId } from './ids.mjs';

const { buildServing } = await import('./build-serving.mjs');
const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002';
const GONE = ['9999999999993', '全部撤去株式会社', 120, 'https://gone.example/', null, 'https://gone.example/careers', null]; // every posting it has is taken out of service
const GONE_1 = 'https://gone.example/1', GONE_2 = 'https://gone.example/2';
const PEVLO_BOT = FIXTURE_JOBS[1][1], PEVLO_GONE = FIXTURE_JOBS[15][1]; // 施工管理（建築）, 経理スタッフ（大阪支店 月次決算）
const JOBS = [...FIXTURE_JOBS,
  [GONE[0], GONE_1, 'html', '撤去された求人', '東京都', '正社員', null, 'GONEWORD 本文です。経理の仕事。\n'],
  [GONE[0], GONE_2, 'html', '撤去された求人2', '東京都', '正社員', null, 'GONEWORD 本文2です。\n']];
const EXCLUSIONS = [[GONE[0], GONE_1, 'company_request'], [GONE[0], GONE_2, 'robots_opt_out'], [PEVLO, PEVLO_BOT, 'bot_blocked'], [PEVLO, PEVLO_GONE, 'gone_from_source']]; // added_at is 2026-10-10T03:43:36.246Z
const NOTE = 'Removed from jobContext only: that does not mean the company closed the job or stopped hiring. Check the official site before telling the user anything about it.';
const WHY = {
  company_request: "not shown in this service at the company's request; the job may still be open (see the official site)",
  robots_opt_out: 'this service does not collect from the site that serves it, because the site does not allow it; the company may well be hiring',
  gone_from_source: 'not found on the official site at our last check (2026-10-10); it may have closed (confirm there)', // the day of the check is in the words
  bot_blocked: "this service can no longer read the company's careers system; see the official site",
};
const made = async (name, extra = {}) => (await makeFixtureDb(join(tmp.dir, name), { companies: [...COMPANIES, GONE], jobs: JOBS, exclusions: EXCLUSIONS, ...extra })).path;

t('get_job of the id of a posting that was taken out of service answers with what was removed, why, when, whose, and the official link, and with the caution that it was removed from jobContext only; it says nothing of the posting', async () => {
  const service = await open({ db: await made('get-job') });
  const removed = json(await call(service, 'get_job', { id: jobId(PEVLO, PEVLO_BOT) }));
  assert.deepEqual(removed, {
    id: jobId(PEVLO, PEVLO_BOT), removed_from_jobcontext: true, reason: 'bot_blocked', why: WHY.bot_blocked, removed_at: '2026-10-10',
    company: { name: '架空建設株式会社', hojin_bango: PEVLO }, official_link: 'http://www.pevlo-kensetsu.example/', note: NOTE,
  });
  assert.deepEqual(json(await call(service, 'get_job', { id: `  ${jobId(PEVLO, PEVLO_BOT)} ` })), removed, 'an id with blanks round it is the same id, as it is for a posting that is served');
  const other = json(await call(service, 'get_job', { id: jobId(GONE[0], GONE_1) }));
  assert.equal(other.reason, 'company_request');
  assert.equal(other.why, WHY.company_request);
  assert.equal(other.official_link, 'https://gone.example/', 'the official link of a company none of whose postings is served');
  const gone = json(await call(service, 'get_job', { id: jobId(PEVLO, PEVLO_GONE) }));
  assert.equal(gone.reason, 'gone_from_source');
  assert.equal(gone.why, WHY.gone_from_source, 'at our last check, with the day');
  assert.equal(gone.removed_at, '2026-10-10');
  assert.ok(!JSON.stringify([removed, other]).match(/施工管理|GONEWORD|撤去された求人|"text"|"title"|"url"|"snippet"/), 'no content of the posting');
  for (const answer of [removed, other]) assert.match(answer.note, /Removed from jobContext only: that does not mean the company closed the job or stopped hiring/);
});

t('an id that was never a posting is still no_posting, and one that is not an id is still invalid_id; a posting that is served is read as it was', async () => {
  const service = await open({ db: await made('get-job-else') });
  const missing = await call(service, 'get_job', { id: '0999000002001-aaaaaaaaaaaa' });
  assert.equal(errorKindOf(missing), 'no_posting');
  assert.equal(errorKindOf(await call(service, 'get_job', { id: 'not-an-id' })), 'invalid_id');
  const served = json(await call(service, 'get_job', { id: jobId(PEVLO, FIXTURE_JOBS[0][1]) }));
  assert.equal(served.title, '経理スタッフ（月次決算）');
  assert.ok(!('removed_from_jobcontext' in served));
});

t('a list that names a company says how many of its postings were removed, by reason, with its official link; one that names none, or a company that lost none, says nothing', async () => {
  const service = await open({ db: await made('lists') });
  const expected = {
    n: 2,
    by_reason: { gone_from_source: { n: 1, removed_at: '2026-10-10', why: WHY.gone_from_source }, bot_blocked: { n: 1, removed_at: '2026-10-10', why: WHY.bot_blocked } },
    official_link: 'http://www.pevlo-kensetsu.example/',
    note: `2 postings of the company named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched. ${NOTE}`,
  };
  const search = json(await call(service, 'search_jobs', { query: '経理', company: '架空' }));
  assert.ok(search.results.length > 0, 'the postings that are served are listed all the same');
  assert.deepEqual(search.removed_from_jobcontext, expected);
  assert.ok(!search.results.some((r) => r.id === jobId(PEVLO, PEVLO_GONE)), 'and the removed one is not among them');
  assert.deepEqual(json(await call(service, 'filter_jobs', { company: '架空' })).removed_from_jobcontext, expected);
  assert.deepEqual(json(await call(service, 'match_resume', { resume: '経理の実務経験が5年あります。月次決算を担当してきました。', company: '架空' })).removed_from_jobcontext, expected);
  assert.deepEqual(json(await call(service, 'search_by_meaning', { request: '経理 月次決算 東京', company: '架空' })).removed_from_jobcontext, expected);
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'search_jobs', { query: '経理' }))), 'no company named: no company to speak of');
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'filter_jobs', {}))));
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'search_jobs', { query: '営業', company: 'トルミ' }))), 'a company that lost none');
  const id = json(await call(service, 'search_jobs', { query: '営業', company: 'トルミ' })).results[0].id;
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'similar_jobs', { ids: [id], scope: 'same_company' }))), 'similar_jobs names no company');
});

t('a company whose postings are all out: the list is empty and says why, instead of looking like a company that is not hiring', async () => {
  const service = await open({ db: await made('all-out') });
  const found = json(await call(service, 'filter_jobs', { company: '全部撤去' }));
  assert.equal(found.total, 0);
  assert.deepEqual(found.results, []);
  assert.deepEqual(found.removed_from_jobcontext, {
    n: 2,
    by_reason: { company_request: { n: 1, removed_at: '2026-10-10', why: WHY.company_request }, robots_opt_out: { n: 1, removed_at: '2026-10-10', why: WHY.robots_opt_out } },
    official_link: 'https://gone.example/',
    note: `2 postings of the company named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched. ${NOTE}`,
  });
  const keyword = json(await call(service, 'search_jobs', { query: '経理', company: '全部撤去' }));
  assert.equal(keyword.results.length, 0);
  assert.equal(keyword.removed_from_jobcontext.n, 2);
});

t('a call that names several companies adds up their removals and gives no single official link; two companies that lost none say nothing', async () => {
  const another = ['9999999999994', '架空撤去株式会社', 5, 'https://kaku-gone.example/', null, null, null];
  const service = await open({ db: await made('several', { companies: [...COMPANIES, GONE, another], jobs: [...JOBS, [another[0], 'https://kaku-gone.example/1', 'html', '撤去', '東京都', '正社員', null, 'x\n']], exclusions: [...EXCLUSIONS, [another[0], 'https://kaku-gone.example/1', 'company_request']] }) });
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'filter_jobs', { company: 'グループ' }))), 'these two companies lost none');
  const several = json(await call(service, 'filter_jobs', { company: '架空' }));
  assert.equal(several.removed_from_jobcontext.n, 3, 'the removals of both companies the name stands for');
  assert.ok(!('official_link' in several.removed_from_jobcontext), 'two companies: no one link');
  assert.match(several.removed_from_jobcontext.note, /^3 postings of the companies named were removed from jobContext and are not in the results; this server cannot tell whether they would have matched\./);
  assert.deepEqual(Object.keys(several.removed_from_jobcontext.by_reason), ['company_request', 'gone_from_source', 'bot_blocked'], 'the most first, then in the order of the reasons');
});

t('get_company says it too: how many postings of the company were removed from jobContext, by reason, with the caution and the official link, next to a count of the served ones', async () => {
  const service = await open({ db: await made('company') });
  const gone = json(await call(service, 'get_company', { company: '全部撤去' }));
  assert.equal(gone.postings.served, 0);
  assert.equal(gone.removed_from_jobcontext.n, 2);
  assert.equal(gone.removed_from_jobcontext.official_link, 'https://gone.example/');
  assert.match(gone.removed_from_jobcontext.note, /Removed from jobContext only/);
  const pevlo = json(await call(service, 'get_company', { company: '架空' }));
  assert.equal(pevlo.removed_from_jobcontext.n, 2);
  assert.ok(pevlo.postings.served >= 4);
  assert.ok(!('removed_from_jobcontext' in json(await call(service, 'get_company', { company: 'トルミ' }))));
});

t.index('a serving file answers as the main file does: the notice of get_job, the lines of the lists and of get_company are the same bytes (job_removals against job_exclusions), and the file holds no content of what was removed', async () => {
  const mainPath = await made('serve-main', { companyFacts: [] }); // the facts tables, empty, as build-company-facts.mjs makes them for a file with no raw layers: the serving file has them too
  const out = join(tmp.dir, 'serve-out', 'serving.sqlite');
  await buildServing({ source: mainPath, out, log: () => {} });
  const main = await open({ db: mainPath }, { tuning: { flags: false } }); // the flags are in the serving file only: both are opened without them, as the oracle does
  const serving = await open({ db: out }, { tuning: { flags: false } });
  const asked = [
    ['get_job', { id: jobId(PEVLO, PEVLO_BOT) }], ['get_job', { id: jobId(GONE[0], GONE_1) }], ['get_job', { id: jobId(GONE[0], GONE_2) }],
    ['filter_jobs', { company: '全部撤去' }], ['filter_jobs', { company: '架空' }], ['get_company', { company: '全部撤去' }],
  ];
  for (const [tool, args] of asked) assert.equal(text(await call(serving, tool, args)), text(await call(main, tool, args)), `${tool} ${JSON.stringify(args)}`);
  const lines = async (service) => json(await call(service, 'search_jobs', { query: '経理', company: '架空' })).removed_from_jobcontext;
  assert.deepEqual(await lines(serving), await lines(main));
  assert.equal(errorKindOf(await call(serving, 'get_job', { id: '0999000002001-aaaaaaaaaaaa' })), 'no_posting');
});

t('the descriptions name the notice where the file can give it, and say nothing of it where it cannot', async () => {
  const service = await open({ db: await made('descriptions') });
  assert.match(service.tools.search_jobs.description, /With a company named, removed_from_jobcontext \(in every list but similar_jobs\) counts its postings removed from jobContext only, which are not in the results; it may still be hiring\./);
  assert.match(service.tools.get_job.description, /An id taken out of service answers removed_from_jobcontext \(why, when, the official link\): removed from jobContext only, not necessarily closed\./);
  for (const name of ['similar_jobs', 'filter_jobs', 'match_resume', 'search_by_meaning', 'get_company']) assert.doesNotMatch(service.tools[name].description, /removed_from_jobcontext/, `${name}: the key is introduced once, where the results are described; the notice carries its own caution`);
  const plain = await open({ db: (await makeFixtureDb(join(tmp.dir, 'descriptions-plain'), {})).path });
  assert.doesNotMatch(JSON.stringify(Object.values(plain.tools).map((tool) => tool.description)), /removed_from_jobcontext/, 'a file that knows of no removal does not promise a notice');
});

// ---- found in a review: a seed of similar_jobs that was taken out of service -----------------------------------------------------------------------------------------------
t('similar_jobs: a seed that was taken out of service answers with the notice of get_job, not with no_posting; the seeds that are served are used all the same, and an id that was never a posting is still no_posting', async () => {
  const service = await open({ db: await made('similar-seeds') });
  const removedId = jobId(GONE[0], GONE_1);
  const notice = json(await call(service, 'get_job', { id: removedId }));
  assert.equal(notice.removed_from_jobcontext, true);
  // only a removed seed: no seed to start from, so no result, and the notice of the posting
  const only = await call(service, 'similar_jobs', { ids: [removedId] });
  assert.notEqual(only.isError, true, text(only));
  assert.deepEqual(json(only), { seeds: [], removed_seeds: [notice], results: [] }, 'the notice is the one get_job gives, word for word');
  // a removed seed next to served ones: the served ones are the seeds, and the removed one is told
  const servedId = jobId(TORUMI, FIXTURE_JOBS[2][1]);
  const mixed = json(await call(service, 'similar_jobs', { ids: [servedId, removedId, jobId(PEVLO, PEVLO_BOT)], scope: 'any', limit: 25 }));
  assert.deepEqual(mixed.seeds.map((seed) => seed.id), [servedId]);
  assert.deepEqual(mixed.removed_seeds.map((n) => [n.id, n.reason]), [[removedId, 'company_request'], [jobId(PEVLO, PEVLO_BOT), 'bot_blocked']]);
  assert.ok(mixed.results.length > 0 && mixed.results.every((r) => r.id !== servedId && r.id !== removedId), 'and the results are those of the served seed');
  const alone = json(await call(service, 'similar_jobs', { ids: [servedId], scope: 'any', limit: 25 }));
  assert.deepEqual(mixed.results.map((r) => r.id), alone.results.map((r) => r.id), 'a removed seed changes nothing in the list');
  assert.ok(!('removed_seeds' in alone), 'and no seed removed, no key');
  // the same removed id twice is one notice
  assert.equal(json(await call(service, 'similar_jobs', { ids: [removedId, removedId] })).removed_seeds.length, 1);
  // an id that is none of the two is refused as before, and says which
  const unknown = await call(service, 'similar_jobs', { ids: [removedId, '0999000002001-aaaaaaaaaaaa'] });
  assert.equal(errorKindOf(unknown), 'no_posting');
  assert.match(text(unknown), /^No posting has the id 0999000002001-aaaaaaaaaaaa\./);
  assert.ok(!text(unknown).includes(removedId), 'the removed one is not called unknown');
});

// A posting of a company that no longer exists (gBizINFO 閉鎖) is out of service with the reason company_closed, and a client that holds its id or asks for the company is told
// in words that the legal entity is gone, that the business may go on under another company, and where the official site is, with the caution of every notice.
t('company_closed: get_job of the id of such a posting and a list or get_company that names the closed company say that the company no longer exists as a legal entity, and still that the removal is from jobContext only', async () => {
  const WHY_CLOSED = 'the company this posting was collected for no longer exists as a legal entity (it was merged into another company or dissolved), so jobContext does not show its postings under that name; its business may go on under another company (see the official site)';
  const service = await open({ db: await made('closed', { exclusions: [[GONE[0], GONE_1, 'company_closed'], [GONE[0], GONE_2, 'company_closed']] }) });
  const notice = json(await call(service, 'get_job', { id: jobId(GONE[0], GONE_1) }));
  assert.deepEqual(notice, {
    id: jobId(GONE[0], GONE_1), removed_from_jobcontext: true, reason: 'company_closed', why: WHY_CLOSED, removed_at: '2026-10-10',
    company: { name: '全部撤去株式会社', hojin_bango: GONE[0] }, official_link: 'https://gone.example/', note: NOTE,
  });
  const sheet = json(await call(service, 'get_company', { company: GONE[0] }));
  assert.deepEqual(sheet.removed_from_jobcontext.by_reason, { company_closed: { n: 2, removed_at: '2026-10-10', why: WHY_CLOSED } });
  assert.match(sheet.removed_from_jobcontext.note, /^2 postings of the company named were removed from jobContext and are not in the results/);
  const listed = json(await call(service, 'filter_jobs', { company: GONE[0] }));
  assert.equal(listed.total, 0);
  assert.deepEqual(listed.removed_from_jobcontext.by_reason, { company_closed: { n: 2, removed_at: '2026-10-10', why: WHY_CLOSED } });
  // the notices topic of the guide names the reason, in the words of the notice
  const guide = text(await call(service, 'job_search_guide', { topic: 'notices' }));
  assert.match(guide, /company_closed \(the company the posting was collected for no longer exists as a legal entity, merged into another company or dissolved: its business may go on under another company, and the official site says where\)/);
});
