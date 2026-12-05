// Run: node --test mcp/place-estimate.test.mjs
// The place of a posting that states none (retrieval pilot 2026-10-21), at the tool-handler boundary, in both modes (without and with the search index) over a made-up file:
//   - a place read from the workplace section of the text (job_fields.location_source = text) counts as a stated place and is shown with place_from: text;
//   - the head office of the company (job_fields.estimated_prefecture) is an ESTIMATE: it is never a match for a plain prefecture condition, it is used only with include_unstated, where a
//     place-less posting is added to the prefectures it is estimated in (and to every prefecture when it has no estimate), no longer to all of them; it is shown as place_estimated;
//   - not_stated counts what include_unstated would add; a file that has not got the two columns is served as before.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003';
const URL_OF = (name) => `https://estimate.example/${name}`;
const POSTING = (company, name, source = 'hrmos') => [company, URL_OF(name), source, `ESTWORD ${name}`, '東京都', null, null, `ESTWORD ${name}の募集です。\n`];
const POSTINGS = [
  POSTING(PEVLO, 'tokyo'), POSTING(PEVLO, 'tokyo-text'), POSTING(TORUMI, 'osaka'), POSTING(TORUMI, 'osaka-text'), POSTING(SELMINA, 'est-tokyo', 'engage'), POSTING(SELMINA, 'est-osaka', 'engage'),
  POSTING(KVX, 'est-none', 'jposting'), POSTING(PEVLO, 'nationwide'), POSTING(TORUMI, 'remote'), POSTING(KVX, 'overseas', 'jposting'), POSTING(SELMINA, 'unseen', 'engage'), POSTING(PEVLO, 'both-text'),
];
const TYPES = Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']]));
const PLACES = {
  [URL_OF('tokyo')]: { prefectures: ['東京都'], source: 'location' },
  [URL_OF('tokyo-text')]: { prefectures: ['東京都'], source: 'text' },
  [URL_OF('osaka')]: { prefectures: ['大阪府'], source: 'work_location' },
  [URL_OF('osaka-text')]: { prefectures: ['大阪府'], source: 'text' },
  [URL_OF('both-text')]: { prefectures: ['東京都', '大阪府'], source: 'text' },
  [URL_OF('est-tokyo')]: { estimated: '東京都' },
  [URL_OF('est-osaka')]: { estimated: '大阪府' },
  [URL_OF('est-none')]: {}, // looked at, no place, no flag, and no head office to estimate from
  [URL_OF('nationwide')]: { scope: ['nationwide'], source: 'text' },
  [URL_OF('remote')]: { scope: ['remote'] },
  [URL_OF('overseas')]: { scope: ['overseas'], source: 'work_location' },
  // 'unseen' was not looked at
};
const db = async (extra = {}, name = 'estimate') => (await makeFixtureDb(join(tmp.dir, name), { jobs: POSTINGS, fields: TYPES, places: PLACES, ...extra })).path;
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const names = (found) => found.results.map((r) => r.url.replace('https://estimate.example/', '')).sort();
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const asked = async (service, args) => names(await filter(service, args));

const STATED_TOKYO = ['both-text', 'tokyo', 'tokyo-text'];
const STATED_OSAKA = ['both-text', 'osaka', 'osaka-text'];
const ANYWHERE = ['est-none', 'nationwide', 'remote', 'unseen']; // name no place and are estimated nowhere: they stay where they were

t('a plain prefecture condition finds the postings that state a place or whose text names one; the estimate is not a place', async () => {
  const service = await open({ db: await db() });
  assert.deepEqual(await asked(service, { prefecture: ['東京都'] }), STATED_TOKYO);
  assert.deepEqual(await asked(service, { prefecture: ['大阪'] }), STATED_OSAKA);
  assert.deepEqual(await asked(service, { prefecture: ['東京', '大阪'] }), [...new Set([...STATED_TOKYO, ...STATED_OSAKA])].sort());
  assert.deepEqual(await asked(service, { prefecture: ['沖縄'] }), []);
});

t('include_unstated adds a posting that names no place to the prefectures it is estimated in, and to all of them when it has no estimate; never one estimated elsewhere', async () => {
  const service = await open({ db: await db() });
  assert.deepEqual(await asked(service, { prefecture: ['東京都'], include_unstated: true }), [...STATED_TOKYO, 'est-tokyo', ...ANYWHERE].sort());
  assert.deepEqual(await asked(service, { prefecture: ['大阪府'], include_unstated: true }), [...STATED_OSAKA, 'est-osaka', ...ANYWHERE].sort());
  assert.deepEqual(await asked(service, { prefecture: ['沖縄県'], include_unstated: true }), ANYWHERE, 'no estimate is for Okinawa: only the postings that are estimated nowhere');
  assert.deepEqual(await asked(service, { prefecture: ['東京都', '大阪府'], include_unstated: true }), [...new Set([...STATED_TOKYO, ...STATED_OSAKA])].concat(['est-osaka', 'est-tokyo', ...ANYWHERE]).sort());
  assert.ok(!(await asked(service, { prefecture: PREFECTURE_NAMES, include_unstated: true })).includes('overseas'), 'an overseas posting is in no prefecture');
});
const PREFECTURE_NAMES = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'];

t('not_stated counts the postings that include_unstated would add for the prefectures asked, not those estimated in another one', async () => {
  const service = await open({ db: await db() });
  const stated = await filter(service, { prefecture: ['東京都'] });
  assert.equal(stated.not_stated.prefecture.total, 5, 'est-tokyo and the four that are estimated nowhere');
  const osaka = await filter(service, { prefecture: ['大阪府'] });
  assert.equal(osaka.not_stated.prefecture.total, 5, 'est-osaka and the four');
  const okinawa = await filter(service, { prefecture: ['沖縄県'] });
  assert.equal(okinawa.not_stated.prefecture.total, 4);
  assert.match(stated.not_stated.hint, /include_unstated: true/);
  const lenient = await filter(service, { prefecture: ['東京都'], include_unstated: true });
  assert.equal(lenient.total, STATED_TOKYO.length + stated.not_stated.prefecture.total, 'what the count says is what include_unstated adds');
});

t('the filter object of search_jobs and match_resume holds the same rule', async () => {
  const service = await open({ db: await db() });
  const search = async (f) => names(json(await call(service, 'search_jobs', { query: 'ESTWORD', limit: 25, filter: f })));
  assert.deepEqual(await search({ prefecture: ['東京'] }), STATED_TOKYO);
  assert.deepEqual(await search({ prefecture: ['東京'], include_unstated: true }), [...STATED_TOKYO, 'est-tokyo', ...ANYWHERE].sort());
  assert.deepEqual(await search({ prefecture: ['大阪'], include_unstated: true }), [...STATED_OSAKA, 'est-osaka', ...ANYWHERE].sort());
  const match = async (f) => names(json(await call(service, 'match_resume', { resume: 'ESTWORD est-osaka', limit: 25, filter: f })));
  assert.deepEqual(await match({ prefecture: ['大阪'], include_unstated: true }), [...STATED_OSAKA, 'est-osaka', ...ANYWHERE].sort());
  assert.ok(!(await match({ prefecture: ['東京'], include_unstated: true })).includes('est-osaka'));
});

t('a result says where a place came from (place_from: text) and shows a head office as an estimate (place_estimated), nothing for the others; get_job too', async () => {
  const service = await open({ db: await db() });
  const all = Object.fromEntries((await filter(service, {})).results.map((r) => [r.url.replace('https://estimate.example/', ''), r]));
  assert.equal(all['tokyo-text'].place_from, 'text');
  assert.deepEqual(all['both-text'].prefectures, ['東京都', '大阪府']);
  assert.equal(all['both-text'].place_from, 'text');
  assert.equal(all.nationwide.place_from, 'text', 'a nationwide posting read from the text says so too');
  for (const stated of ['tokyo', 'osaka']) assert.ok(!('place_from' in all[stated]) && !('place_estimated' in all[stated]), `${stated}: the posting states it, nothing is said`);
  assert.deepEqual([all['est-tokyo'].place_estimated, all['est-osaka'].place_estimated], ['東京都', '大阪府']);
  for (const estimated of ['est-tokyo', 'est-osaka']) assert.ok(!('prefectures' in all[estimated]) && !('place_from' in all[estimated]), `${estimated}: an estimate is not a prefecture of the posting`);
  for (const none of ['est-none', 'remote', 'unseen', 'overseas']) assert.ok(!('place_estimated' in all[none]) && !('place_from' in all[none]), none);
  const search = json(await call(service, 'search_jobs', { query: 'ESTWORD', limit: 25 }));
  assert.equal(search.results.find((r) => r.url === URL_OF('est-tokyo')).place_estimated, '東京都');
  assert.equal(search.results.find((r) => r.url === URL_OF('osaka-text')).place_from, 'text');
  const match = json(await call(service, 'match_resume', { resume: 'ESTWORD est-osaka', limit: 25 }));
  assert.equal(match.results.find((r) => r.url === URL_OF('est-osaka')).place_estimated, '大阪府');
  const read = json(await call(service, 'get_job', { id: idOf('est-osaka') }));
  assert.deepEqual([read.place_estimated, read.prefectures, read.place_from], ['大阪府', undefined, undefined]);
  const readText = json(await call(service, 'get_job', { id: idOf('tokyo-text') }));
  assert.deepEqual([readText.prefectures, readText.place_from, readText.place_estimated], [['東京都'], 'text', undefined]);
});

t('the facet counts the places the postings name, and the postings that name none (an estimate is not a name)', async () => {
  const service = await open({ db: await db() });
  const found = await filter(service, { facets: ['prefecture'], limit: 0 });
  assert.deepEqual(found.facets.prefecture, { 東京都: 3, 大阪府: 3, not_placed: 6 }, 'est-tokyo, est-osaka, est-none, nationwide, remote and the one not looked at');
});

t('a file without the two columns, or with every estimate empty, is served as before: include_unstated adds every posting that names no place to every prefecture', async () => {
  const noColumns = await db({ places: Object.fromEntries(Object.entries(PLACES).map(([url, place]) => [url, { prefectures: place.prefectures, scope: place.scope }])) }, 'before');
  const before = await open({ db: noColumns });
  assert.deepEqual(await asked(before, { prefecture: ['東京都'], include_unstated: true }), ['both-text', 'est-none', 'est-osaka', 'est-tokyo', 'nationwide', 'remote', 'tokyo', 'tokyo-text', 'unseen'], 'est-osaka is back: nothing says where it is');
  assert.equal((await filter(before, { prefecture: ['東京都'] })).not_stated.prefecture.total, 6);
  const all = Object.fromEntries((await filter(before, {})).results.map((r) => [r.url.replace('https://estimate.example/', ''), r]));
  assert.ok(Object.values(all).every((r) => !('place_from' in r) && !('place_estimated' in r)));
  const empty = await db({ places: Object.fromEntries(Object.entries(PLACES).map(([url, place]) => [url, { ...place, estimated: null }])) }, 'empty');
  const same = await open({ db: empty });
  assert.deepEqual(await asked(same, { prefecture: ['東京都'], include_unstated: true }), [...STATED_TOKYO, 'est-osaka', 'est-tokyo', ...ANYWHERE].sort());
});

t('the description of the prefecture says what is a place and what is an estimate, when the file has the estimates, and says nothing of them otherwise', async () => {
  const service = await open({ db: await db() });
  const description = service.tools.filter_jobs.inputSchema.shape.prefecture.description;
  assert.match(description, /normalised place/);
  assert.match(description, /needs include_unstated, which adds a place-less one only where its head office is \(推定\); an overseas one never matches/);
  // the descriptions that list the fields of a result name the estimate (pre-deploy review N1): it is in every list result and in get_job
  assert.match(service.tools.search_jobs.description, /location, prefectures, place_estimated \(the head office, an estimate: the posting states no place\), employment_type/);
  assert.match(service.tools.get_job.description, /\(prefectures, location_scope, place_estimated; extracted/);
  const without = await open({ db: await db({ places: { [URL_OF('tokyo')]: { prefectures: ['東京都'] } } }, 'plain') });
  assert.doesNotMatch(without.tools.filter_jobs.inputSchema.shape.prefecture.description, /head office|推定/);
  assert.match(without.tools.search_jobs.description, /location, prefectures, employment_type/, 'a file without estimates names the prefectures only');
  assert.match(without.tools.get_job.description, /\(prefectures, location_scope; extracted/);
  for (const tool of ['search_jobs', 'get_job', 'filter_jobs']) assert.doesNotMatch(without.tools[tool].description, /place_estimated/, tool);
  const results = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.match(results, /place_from: text: read by rules from the workplace section of the page \(24 of 30 right in an independent read\), not from a field\./);
  assert.doesNotMatch(results, /95% right/, 'the figure that nobody measured is gone');
  assert.match(results, /place_estimated/);
  assert.match(results, /推定/);
  // the marks: a place that is only an estimate is not stated, so it is a triangle
  assert.match(results, /^- place, employment, remote \(extracted\.remote\), visa \(extracted\.work_authorization\), and japanese or english when the user set one: ○ stated and met \(.*\)\. △ not stated \(place_estimated, the head office, is not stated\), or met in part \(.*\)\. × stated and not met\.$/m); // guidance v3 added the conditions met in part to the triangle, the review before the deploy the hybrid posting that is a circle, and the third review shortened the words on the estimated place to make room
});

t('the start says how many postings have an estimate, and the file made before says that include_unstated adds all of them', async () => {
  const logs = [];
  await open({ db: await db() }, { log: (m) => logs.push(m) });
  assert.ok(logs.some((m) => /^prefectures: .*head office as an estimate for 2 of the \d+ postings served/.test(m)), logs.join('\n'));
  const before = [];
  await open({ db: await db({ places: { [URL_OF('tokyo')]: { prefectures: ['東京都'] } } }, 'plain-log') }, { log: (m) => before.push(m) });
  assert.ok(before.some((m) => /^prefectures: .*no estimate of the place of a posting that names none/.test(m)), before.join('\n'));
});

t('the serving file made before the two columns existed is served as it was: nothing is read from them, include_unstated adds every posting that names no place, and the start says how to make the file again', async () => {
  const path = await db({}, 'older');
  const rw = new DatabaseSync(path);
  rw.exec('ALTER TABLE job_fields DROP COLUMN location_source; ALTER TABLE job_fields DROP COLUMN estimated_prefecture');
  rw.close();
  const logs = [];
  const service = await open({ db: path }, { log: (m) => logs.push(m) });
  assert.deepEqual(await asked(service, { prefecture: ['東京都'], include_unstated: true }), ['both-text', 'est-none', 'est-osaka', 'est-tokyo', 'nationwide', 'remote', 'tokyo', 'tokyo-text', 'unseen']);
  assert.equal((await filter(service, { prefecture: ['東京都'] })).not_stated.prefecture.total, 6);
  const all = (await filter(service, {})).results;
  assert.ok(all.every((r) => !('place_from' in r) && !('place_estimated' in r)));
  assert.doesNotMatch(service.tools.filter_jobs.inputSchema.shape.prefecture.description, /place_estimated|place_from|head office/);
  assert.ok(logs.some((m) => /^prefectures: .*no estimate of the place of a posting that names none/.test(m)), logs.join('\n'));
});

t('the serving file of the real run: the two columns are copied by build-serving.mjs (they are among the columns of job_fields that the server reads)', async () => {
  const { JOB_FIELDS_READ } = await import('./fields.mjs');
  assert.ok(JOB_FIELDS_READ.includes('location_source') && JOB_FIELDS_READ.includes('estimated_prefecture'));
});
