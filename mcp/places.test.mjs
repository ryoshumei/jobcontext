// Run: node --test mcp/places.test.mjs
// The prefecture (the normalised place that a step of the operator's pipeline writes to job_fields.prefectures, job_fields.location_scope and the table job_prefectures), at the tool-handler boundary and,
// as for every test of the handlers, once without the search index and once with it: filter_jobs counts and lists, the same condition is the filter object of search_jobs and
// match_resume, the results and get_job show the places, and a file without the data is served without the condition.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, addPlaces, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { PREFECTURES } = await import('./prefectures.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const URL_OF = (name) => `https://places.example/${name}`;
const POSTING = (company, name, source, extra) => [company, URL_OF(name), source, `PLACEWORD ${name}`, '東京都', null, null, `PLACEWORD ${name}の募集です。\n`, extra];
const POSTINGS = [
  POSTING(PEVLO, 'tokyo', 'hrmos'), POSTING(PEVLO, 'osaka', 'hrmos'), POSTING(TORUMI, 'both', 'workday'), POSTING(TORUMI, 'nagano', 'workday'), POSTING(SELMINA, 'nationwide', 'engage'),
  POSTING(SELMINA, 'remote', 'engage'), POSTING(KVX, 'overseas', 'jposting'), POSTING(KVX, 'tokyo-overseas', 'jposting'), POSTING(PEVLO, 'nowhere', 'hrmos'), POSTING(SELMINA, 'unseen', 'engage'),
  POSTING(KVX, 'restricted', 'jposting', { ai_restricted: 1 }), POSTING(ACME, 'parttime', 'html'),
];
const TYPES = Object.fromEntries(POSTINGS.map((p) => [p[1], p[1] === URL_OF('parttime') ? ['part_time'] : ['regular']]));
const PLACES = {
  [URL_OF('tokyo')]: { prefectures: ['東京都'] }, [URL_OF('osaka')]: { prefectures: ['大阪府'] }, [URL_OF('both')]: { prefectures: ['東京都', '大阪府'] }, [URL_OF('nagano')]: { prefectures: ['長野県'] },
  [URL_OF('nationwide')]: { scope: ['nationwide'] }, [URL_OF('remote')]: { scope: ['remote'] }, [URL_OF('overseas')]: { scope: ['overseas'] },
  [URL_OF('tokyo-overseas')]: { prefectures: ['東京都'], scope: ['overseas'] }, [URL_OF('nowhere')]: {}, // looked at, no place found
  [URL_OF('restricted')]: { prefectures: ['東京都'] }, [URL_OF('parttime')]: { prefectures: ['東京都'] }, // 'unseen' was not looked at
};
const placeDb = async (extra = {}, name = 'places') => (await makeFixtureDb(join(tmp.dir, name), { jobs: POSTINGS, fields: TYPES, places: PLACES, ...extra })).path;
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const names = (found) => found.results.map((r) => r.url.replace('https://places.example/', '')).sort();
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const TOKYO = ['both', 'restricted', 'tokyo', 'tokyo-overseas'];

t('prefecture finds the postings located in any of the prefectures, whichever way the name is written, and counts them', async () => {
  const service = await open({ db: await placeDb() });
  const asked = async (prefecture, more = {}) => { const found = await filter(service, { prefecture, ...more }); return [found.total, names(found)]; };
  assert.deepEqual(await asked(['東京都']), [4, TOKYO]);
  for (const form of ['東京', 'Tokyo', 'tokyo', 'TOKYO', 'ＴＯＫＹＯ', 'Tokyo-to', ' 東京 ']) assert.deepEqual(await asked([form]), [4, TOKYO], form);
  assert.deepEqual(await asked(['東京都', 'Tokyo', '東京']), [4, TOKYO], 'the same prefecture three times is one');
  assert.deepEqual(await asked(['大阪', 'nagano']), [3, ['both', 'nagano', 'osaka']], 'any of them');
  assert.deepEqual(await asked(['沖縄']), [0, []]);
  assert.deepEqual(await asked(['東京'], { employment: ['regular'], query: 'PLACEWORD' }), [4, TOKYO], 'with the other conditions and a keyword');
  assert.deepEqual(await asked(['東京'], { company: TORUMI }), [1, ['both']]);
  assert.equal((await filter(service, {})).total, POSTINGS.length - 1, 'every posting that is served: the part-time-only one is not');
});

t('a nationwide, remote or place-less posting names no prefecture and is found only with include_unstated; an overseas one, or one in another prefecture, never', async () => {
  const service = await open({ db: await placeDb() });
  const asked = async (args) => names(await filter(service, args));
  assert.deepEqual(await asked({ prefecture: ['東京'], include_unstated: true }), [...TOKYO, 'nationwide', 'nowhere', 'remote', 'unseen'].sort(), 'not looked at, none found, nationwide and remote name none; osaka, nagano and the overseas posting do');
  assert.deepEqual(await asked({ prefecture: ['沖縄'], include_unstated: true }), ['nationwide', 'nowhere', 'remote', 'unseen']);
  assert.deepEqual(await asked({ prefecture: ['大阪', '長野'], include_unstated: true }), ['both', 'nagano', 'nationwide', 'nowhere', 'osaka', 'remote', 'unseen']);
  assert.ok(!(await asked({ prefecture: ['東京'] })).includes('nationwide'), 'by default a nationwide posting is not in a prefecture');
  assert.ok(!(await asked({ prefecture: PREFECTURES.map(([name]) => name), include_unstated: true })).includes('overseas'), 'an overseas posting is in no prefecture of Japan');
  assert.deepEqual(await asked({ prefecture: PREFECTURES.map(([name]) => name) }), ['both', 'nagano', 'osaka', 'restricted', 'tokyo', 'tokyo-overseas'], 'all 47: every posting that names one');
});

t('the results and get_job show the prefectures a posting names and its flags, compactly, and leave them out where there are none', async () => {
  const service = await open({ db: await placeDb() });
  const all = Object.fromEntries((await filter(service, {})).results.map((r) => [r.url.replace('https://places.example/', ''), r]));
  assert.deepEqual(all.both.prefectures, ['東京都', '大阪府'], 'north to south');
  assert.deepEqual(all['tokyo-overseas'].prefectures, ['東京都']);
  assert.deepEqual(all['tokyo-overseas'].location_scope, ['overseas']);
  assert.deepEqual(all.nationwide.location_scope, ['nationwide']);
  assert.ok(!('prefectures' in all.nationwide) && !('location_scope' in all.tokyo));
  for (const none of ['nowhere', 'unseen']) assert.ok(!('prefectures' in all[none]) && !('location_scope' in all[none]), none);
  assert.deepEqual(Object.keys(all.both), ['id', 'title', 'company', 'location', 'prefectures', 'employment', 'fetched', 'url']);
  const search = json(await call(service, 'search_jobs', { query: 'PLACEWORD', limit: 25 }));
  assert.deepEqual(search.results.find((r) => r.url === URL_OF('both')).prefectures, ['東京都', '大阪府']);
  const match = json(await call(service, 'match_resume', { resume: 'PLACEWORD both', limit: 25 }));
  assert.deepEqual(match.results.find((r) => r.url === URL_OF('both')).prefectures, ['東京都', '大阪府']);
  const job = json(await call(service, 'get_job', { id: idOf('both') }));
  assert.deepEqual([job.prefectures, job.location], [['東京都', '大阪府'], '東京都']);
  assert.deepEqual(json(await call(service, 'get_job', { id: idOf('tokyo-overseas') })).location_scope, ['overseas']);
  const bare = json(await call(service, 'get_job', { id: idOf('unseen') }));
  assert.ok(!('prefectures' in bare) && !('location_scope' in bare));
});

t('the filter object of search_jobs and match_resume narrows by prefecture before the postings are ranked', async () => {
  const service = await open({ db: await placeDb() });
  const search = async (filter, more = {}) => names(json(await call(service, 'search_jobs', { query: 'PLACEWORD', limit: 25, filter, ...more })));
  assert.deepEqual(await search({ prefecture: ['大阪'] }), ['both', 'osaka']);
  assert.deepEqual(await search({ prefecture: ['Osaka', '長野県'], include_unstated: true }), ['both', 'nagano', 'nationwide', 'nowhere', 'osaka', 'remote', 'unseen']);
  assert.deepEqual(await search({ prefecture: ['東京'] }, { company: TORUMI }), ['both']);
  const match = async (filter) => names(json(await call(service, 'match_resume', { resume: 'PLACEWORD nagano', limit: 25, filter })));
  assert.deepEqual(await match({ prefecture: ['長野'] }), ['nagano']);
  assert.deepEqual(await match({ prefecture: ['Tokyo'] }), TOKYO);
  assert.deepEqual(await match({ prefecture: ['沖縄'], include_unstated: true }), ['nationwide', 'nowhere', 'remote', 'unseen']);
  assert.deepEqual(await match({ prefecture: ['東京'], remote: ['full'] }).catch(() => 'refused'), 'refused', 'the other keys are not there: no extracted fields in this file');
});

t('a prefecture that is none is a tool error that shows the forms, in filter_jobs and in the filter object; the bounds of the list are the schema\'s', async () => {
  const logs = [];
  const service = await open({ db: await placeDb() }, { log: (m) => logs.push(m) });
  for (const prefecture of [['Atlantis'], ['東京都千代田区'], ['東京', 'x'], ["東京' OR 1=1 --"], ['日本'], ['全国'], ['\u0000']]) {
    for (const [tool, args] of [['filter_jobs', { prefecture }], ['search_jobs', { query: 'PLACEWORD', filter: { prefecture } }], ['match_resume', { resume: 'PLACEWORD', filter: { prefecture } }]]) {
      const r = await service.tools[tool].handler(args);
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(prefecture)}`);
      assert.match(text(r), /is not a prefecture\. Give each as the name with its suffix \(東京都, 大阪府, 北海道\), without it \(東京, 大阪\) or in English \(Tokyo, Osaka\)/, text(r));
      assert.doesNotMatch(text(r), /failed to answer|Try again/);
    }
  }
  assert.ok(!logs.some((l) => /unexpected/.test(l)), logs.join('\n'));
  const forty = PREFECTURES.map(([name]) => name);
  for (const bad of [[], '東京', 7, [''], ['x'.repeat(41)], [...forty, '東京都'], [7], [null], { 0: '東京' }, ['東京', ['大阪']]]) {
    for (const [tool, args] of [['filter_jobs', { prefecture: bad }], ['search_jobs', { query: 'PLACEWORD', filter: { prefecture: bad } }], ['match_resume', { resume: 'PLACEWORD', filter: { prefecture: bad } }]]) {
      const r = await service.tools[tool].handler(args);
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(bad).slice(0, 40)}`);
      assert.match(text(r), /^Invalid arguments for /);
    }
  }
  assert.equal((await filter(service, { prefecture: forty })).total, 6, '47 are accepted');
});

t('public mode and the hidden part-time-only postings hold for a prefecture as for every other condition', async () => {
  const path = await placeDb();
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.deepEqual(names(await filter(pub, { prefecture: ['東京'] })), ['both', 'tokyo', 'tokyo-overseas']);
  assert.equal((await filter(pub, { prefecture: ['東京'], query: 'PLACEWORD' })).total, 3);
  assert.ok(!JSON.stringify(await filter(pub, { prefecture: ['東京'], include_unstated: true })).includes('restricted'));
  assert.deepEqual(names(json(await call(pub, 'search_jobs', { query: 'PLACEWORD', limit: 25, filter: { prefecture: ['東京'] } }))), ['both', 'tokyo', 'tokyo-overseas']);
  const shown = await open({ db: path, partTimeOnly: 'show' });
  assert.deepEqual(names(await filter(shown, { prefecture: ['東京'] })), [...TOKYO, 'parttime'].sort(), 'where part-time-only postings are served they are found');
});

t('a file without the columns, without the table, or with a table that cannot be looked up by posting is served; the condition is left out of every tool, and the start says why', async () => {
  const variants = {
    'no columns': async (db) => { db.exec('DROP TABLE job_prefectures; ALTER TABLE job_fields DROP COLUMN prefectures; ALTER TABLE job_fields DROP COLUMN location_scope'); },
    'no table': async (db) => { db.exec('DROP TABLE job_prefectures'); },
    'no key': async (db) => { db.exec('DROP TABLE job_prefectures; CREATE TABLE job_prefectures (hojin_bango TEXT, final_url TEXT, prefecture TEXT)'); },
    'nothing yet': async (db) => { db.exec('DELETE FROM job_prefectures; UPDATE job_fields SET prefectures = NULL, location_scope = NULL'); }, // as the step that writes job_fields leaves a new file
  };
  const reasons = { 'no columns': /table job_fields has no column prefectures, location_scope/, 'no table': /the file has no table job_prefectures/, 'no key': /table job_prefectures has no index on \(hojin_bango, final_url, prefecture\)/, 'nothing yet': /the columns and the table are there, but no posting that is served has been looked at yet/ };
  for (const [label, change] of Object.entries(variants)) {
    const path = await placeDb({}, `without-${label.replace(' ', '-')}`);
    const rw = new DatabaseSync(path);
    await change(rw);
    rw.close();
    const logs = [];
    const service = await open({ db: path }, { log: (m) => logs.push(m) });
    assert.match(logs.join('\n'), new RegExp(`prefectures: not available \\(${reasons[label].source}`), label);
    for (const tool of ['filter_jobs']) {
      assert.equal(service.tools[tool].inputSchema.shape.prefecture, undefined, `${label}: the argument is not there`);
      assert.doesNotMatch(service.tools[tool].description, /prefecture/i, label);
    }
    for (const tool of ['search_jobs', 'match_resume']) assert.equal(service.tools[tool].inputSchema.shape.filter, undefined, `${label}: nothing to filter by`);
    const refused = await service.tools.filter_jobs.handler({ prefecture: ['東京'] });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /Unrecognized key/);
    assert.equal((await filter(service, {})).total, POSTINGS.length - 1, `${label}: everything else works`);
    assert.ok(!('prefectures' in json(await call(service, 'get_job', { id: idOf('both') }))), `${label}: nothing is shown`);
  }
});

t('with the extracted fields but without the prefectures the filter object has the extracted fields only; with the prefectures but without the extracted fields it has the prefecture only', async () => {
  const withL4 = await open({ db: (await makeFixtureDb(join(tmp.dir, 'l4-only'), { jobs: POSTINGS, fields: TYPES, layer4: { [URL_OF('tokyo')]: { remote: 'hybrid' } } })).path });
  assert.equal(withL4.tools.filter_jobs.inputSchema.shape.prefecture, undefined);
  assert.ok(withL4.tools.search_jobs.inputSchema.shape.filter);
  const refused = await withL4.tools.search_jobs.handler({ query: 'PLACEWORD', filter: { prefecture: ['東京'] } });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /^Invalid arguments for search_jobs: filter: Unrecognized key/);
  assert.deepEqual(names(json(await call(withL4, 'search_jobs', { query: 'PLACEWORD', limit: 25, filter: { remote: ['hybrid'] } }))), ['tokyo']);

  const service = await open({ db: await placeDb() });
  assert.ok(service.tools.search_jobs.inputSchema.shape.filter && service.tools.match_resume.inputSchema.shape.filter, 'the prefecture is a filter of its own');
  assert.ok(service.tools.filter_jobs.inputSchema.shape.prefecture);
  const notYet = await service.tools.filter_jobs.handler({ remote: ['hybrid'] });
  assert.equal(notYet.isError, true);
  assert.match(text(notYet), /not in this database yet/, 'the extracted fields still say that they are not there');
  assert.match(service.tools.filter_jobs.description, /Until then only employment, company, sources, prefecture and query work/);
  const refusedKey = await service.tools.search_jobs.handler({ query: 'PLACEWORD', filter: { remote: ['hybrid'] } });
  assert.equal(refusedKey.isError, true);
  assert.match(text(refusedKey), /Unrecognized key/);
});

t.index('the search index made before the prefecture data existed is still the index: the data has no token, so nothing is built again, and a keyword search with a prefecture goes through it', async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'before'), { jobs: POSTINGS, fields: TYPES, withIndex: true });
  const rw = new DatabaseSync(path);
  addPlaces(rw, POSTINGS, PLACES); // the builder runs after the index was made
  rw.close();
  const logs = [];
  const service = await open({ db: path }, { log: (m) => logs.push(m) });
  assert.equal(service.search.mode, 'index', logs.join('\n'));
  assert.match(logs.join('\n'), /search index: using it/);
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'PLACEWORD', limit: 25, filter: { prefecture: ['大阪'] } }))), ['both', 'osaka']);
  const found = await filter(service, { query: 'PLACEWORD', prefecture: ['東京'], include_unstated: true });
  assert.deepEqual([found.total, names(found)], [8, [...TOKYO, 'nationwide', 'nowhere', 'remote', 'unseen'].sort()]);
  assert.equal(service.search.mode, 'index', 'and still');
});

t('the description tells the model what the prefecture is, how far it is known, and how it differs from location', async () => {
  const service = await open({ db: await placeDb() });
  const description = service.tools.filter_jobs.inputSchema.shape.prefecture.description;
  assert.match(description, /normalised place/);
  assert.match(service.tools.filter_jobs.inputSchema.shape.location.description, /as the page writes it/, 'location is the free text of the page (since the guidance went into the guide: the prefecture says "the normalised place" and the location argument says "as the page writes it")');
  assert.match(description, /東京都, 東京 (and|or) Tokyo/);
  assert.match(description, /nationwide[^.]*include_unstated/);
  assert.match(description, /overseas/);
  assert.match(description, /known for 11 of the 11 postings served|known for \d+ of the \d+ postings served/);
  assert.match(service.tools.filter_jobs.description, /prefecture/);
  assert.match(service.tools.search_jobs.description, /prefectures/);
  assert.match(service.tools.get_job.description, /prefectures/);
});
