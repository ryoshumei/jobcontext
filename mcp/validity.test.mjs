// Run: node --test mcp/validity.test.mjs
// The owner's rule of 2026-10-17: a posting whose page gives a validThrough that has passed is FLAGGED and not hidden (valid_through_passed: <the date>), and the tool says what that means: "the
// page's own deadline has passed; it may be closed; confirm on the official site". Nobody has checked those dates (1,414 postings carry one in the past), so nothing is left out of a list for it.
// HRMOS's value is the day of the crawl plus five years, and the serving file does not carry it (valid-through.mjs). At the handlers, with and without the search index, over a file that has the
// table job_valid_through, with the clock set by the test.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FIXTURE_JOBS, makeFixtureDb } from './testdb.mjs';
import { createHarness } from './harness.mjs';
import { jobId } from './ids.mjs';

const { tmp, open, call, text, json, t } = await createHarness();

const TORUMI = '0999000002002', SELMINA = '0999000002004';
const url = (n) => FIXTURE_JOBS[n][1];
const [PAST, YESTERDAY, TODAY, FUTURE, PLAIN] = [2, 3, 4, 5, 0]; // Torumi jobs/3, jobs/4, jobs/5, Selmina jobs/6, and a posting of 架空 that gives no day
const DAYS = [[TORUMI, url(PAST), '2026-03-31'], [TORUMI, url(YESTERDAY), '2026-10-16'], [TORUMI, url(TODAY), '2026-10-17'], [SELMINA, url(FUTURE), '2027-01-31']];
const NOTE = "the page's own deadline has passed; it may be closed; confirm on the official site";
const at = (iso) => () => new Date(iso);
const NOON = '2026-10-17T03:00:00Z'; // 12:00 on the 17th in Japan
const made = async (name, extra = {}) => (await makeFixtureDb(join(tmp.dir, name), { validThrough: DAYS, ...extra })).path;
const flagOf = (found, n) => found.results.find((r) => r.url === url(n))?.valid_through_passed;

t('a result whose page gave a day that has passed says so, and a posting open through today, a posting with a day to come and a posting with no day do not', async () => {
  const service = await open({ db: await made('flag') }, { now: at(NOON) });
  const torumi = json(await call(service, 'filter_jobs', { company: 'トルミ', limit: 25 }));
  assert.equal(flagOf(torumi, PAST), '2026-03-31');
  assert.equal(flagOf(torumi, YESTERDAY), '2026-10-16');
  assert.equal(flagOf(torumi, TODAY), undefined, 'a posting is open through its day');
  const selmina = json(await call(service, 'filter_jobs', { company: 'セルミナ', limit: 25 }));
  assert.equal(flagOf(selmina, FUTURE), undefined);
  const pevlo = json(await call(service, 'filter_jobs', { company: '架空', limit: 25 }));
  assert.equal(flagOf(pevlo, PLAIN), undefined);
  assert.ok(pevlo.results.some((r) => r.url === url(PLAIN)), 'and it is listed');
  const searched = json(await call(service, 'search_jobs', { query: '法人営業', limit: 25 }));
  assert.equal(flagOf(searched, PAST), '2026-03-31', 'search_jobs shows it too');
});

t('nothing is hidden for it: the same postings, in the same order, are found with the table and without it', async () => {
  const plain = await open({ db: await made('same-without', { validThrough: undefined }) }, { now: at(NOON) });
  const flagged = await open({ db: await made('same-with') }, { now: at(NOON) });
  for (const [tool, args] of [['filter_jobs', { company: 'トルミ', limit: 25 }], ['filter_jobs', { limit: 25 }], ['search_jobs', { query: '営業', limit: 25 }]]) {
    const a = json(await call(plain, tool, args)), b = json(await call(flagged, tool, args));
    assert.equal(b.total, a.total, `${tool}: the count`);
    assert.deepEqual(b.results.map((r) => r.id), a.results.map((r) => r.id), `${tool}: the postings and their order`);
    assert.ok(b.results.every((r) => { const { valid_through_passed: flag, ...rest } = r; return JSON.stringify(rest) === JSON.stringify(a.results.find((x) => x.id === r.id)); }), `${tool}: nothing else of a result changes`);
  }
});

t('get_job tells what the flag means, in the words of the owner: the page\'s own deadline has passed; it may be closed; confirm on the official site; a posting that has not passed has neither the flag nor the words', async () => {
  const service = await open({ db: await made('get-job') }, { now: at(NOON) });
  const past = json(await call(service, 'get_job', { id: jobId(TORUMI, url(PAST)) }));
  assert.equal(past.valid_through_passed, '2026-03-31');
  assert.equal(past.valid_through_note, NOTE);
  assert.match(past.text, /法人向け/, 'the posting is read all the same');
  for (const n of [TODAY, FUTURE, PLAIN]) {
    const open_ = json(await call(service, 'get_job', { id: jobId(FIXTURE_JOBS[n][0], url(n)) }));
    assert.ok(!('valid_through_passed' in open_) && !('valid_through_note' in open_), `${FIXTURE_JOBS[n][3]}`);
  }
});

t('every tool that lists postings shows the flag, because the results of all of them are made the same way', async () => {
  const service = await open({ db: await made('tools') }, { now: at(NOON) });
  const similar = json(await call(service, 'similar_jobs', { ids: [jobId(TORUMI, url(YESTERDAY))], scope: 'same_company', limit: 25 }));
  assert.equal(flagOf(similar, PAST), '2026-03-31', 'similar_jobs');
  assert.equal(flagOf(similar, TODAY), undefined);
  const resume = json(await call(service, 'match_resume', { resume: '法人営業の経験が5年あります。新規開拓と提案資料の作成を担当してきました。', company: 'トルミ', limit: 25 }));
  assert.equal(flagOf(resume, YESTERDAY), '2026-10-16', 'match_resume');
  const meaning = json(await call(service, 'search_by_meaning', { request: '法人営業 新規開拓', company: 'トルミ', limit: 25 }));
  assert.equal(flagOf(meaning, PAST), '2026-03-31', 'search_by_meaning');
});

t('the day is the day in Japan: at 23:59 of the 17th a posting that ends on the 17th is open, a minute later it is not; the clock of the machine does not matter', async () => {
  const before = await open({ db: await made('before') }, { now: at('2026-10-17T14:59:00Z') }); // 23:59 in Japan
  const after = await open({ db: await made('after') }, { now: at('2026-10-17T15:01:00Z') }); // 00:01 on the 18th in Japan
  assert.equal(flagOf(json(await call(before, 'filter_jobs', { company: 'トルミ', limit: 25 })), TODAY), undefined);
  assert.equal(flagOf(json(await call(after, 'filter_jobs', { company: 'トルミ', limit: 25 })), TODAY), '2026-10-17');
});

t('a file without the table has no flag and no words, and says at the start why; with it the start says how many postings carry a day and how many have passed', async () => {
  const lines = [];
  const without = await open({ db: await made('none', { validThrough: undefined }) }, { now: at(NOON), log: (line) => lines.push(line) });
  assert.ok(lines.some((line) => /^valid_through: not available \(the file has no table job_valid_through\); no posting is flagged for a deadline that has passed/.test(line)), lines.join('\n'));
  assert.ok(!JSON.stringify(json(await call(without, 'filter_jobs', { company: 'トルミ', limit: 25 }))).includes('valid_through'));
  const withTable = [];
  await open({ db: await made('some') }, { now: at(NOON), log: (line) => withTable.push(line) });
  assert.ok(withTable.some((line) => /^valid_through: from job_valid_through; 4 postings carry a day of their pages, 2 of them have passed \(valid_through_passed\); they are flagged and not left out$/.test(line)), withTable.join('\n'));
});

t('the descriptions say what the flag means where the results are described and where a posting is read', async () => {
  const service = await open({ db: await made('descriptions') }, { now: at(NOON) });
  assert.match(service.tools.search_jobs.description, /valid_through_passed \(its deadline has passed: it may be closed; confirm on the official site\)/);
  assert.match(service.tools.get_job.description, /valid_through_passed.*valid_through_note/);
  for (const name of ['filter_jobs', 'similar_jobs', 'search_by_meaning', 'match_resume']) assert.match(service.tools[name].description, /as in search_jobs/, `${name} points to search_jobs for the fields of a result`);
  const bare = await open({ db: await made('descriptions-bare', { validThrough: undefined }) }, { now: at(NOON) });
  assert.doesNotMatch(JSON.stringify(Object.values(bare.tools).map((tool) => tool.description)), /valid_through/, 'a file that cannot flag does not promise it');
});

t('the start counts the days of the postings that are served: a restricted posting is not one in public mode', async () => {
  const restricted = [SELMINA, FIXTURE_JOBS[9][1], '2026-01-01']; // the restricted posting of Selmina (ai_restricted = 1)
  const path = await made('served-count', { validThrough: [...DAYS, restricted] });
  const count = async (settings) => { const lines = []; await open({ db: path, ...settings }, { now: at(NOON), log: (line) => lines.push(line) }); return lines.find((line) => /^valid_through: from job_valid_through/.test(line)); };
  assert.match(await count({}), /; 5 postings carry a day of their pages, 3 of them have passed \(valid_through_passed\)/, 'the restricted posting is served by default on stdio');
  assert.match(await count({ aiRestricted: 'exclude' }), /; 4 postings carry a day of their pages, 2 of them have passed \(valid_through_passed\)/, 'and is not in public mode');
});
