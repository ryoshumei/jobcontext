// Run: node --test mcp/layer4.test.mjs
// The fields a model read out of the postings (Layer 4: salary, fixed overtime, Japanese and English requirement, work authorisation, location, remote, office days), at the
// tool-handler boundary and, as for every test of the handlers, once without the search index and once with it: filter_jobs counts and lists, the same conditions narrow
// search_jobs and match_resume, get_job shows them as machine-extracted, and a file without the columns says that they are not there yet.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { openService } = await import('./service.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const URL_OF = (name) => `https://layer4.example/${name}`;
const POSTING = (company, name, source, extra, raw = null) => [company, URL_OF(name), source, `LAYWORD ${name}`, '東京都', raw, null, `LAYWORD ${name}の募集です。\n`, extra];
const POSTINGS = [
  POSTING(PEVLO, 'tokyo-hybrid', 'hrmos'), POSTING(PEVLO, 'osaka-full', 'hrmos'), POSTING(TORUMI, 'wide', 'workday'), POSTING(TORUMI, 'blank', 'workday'), POSTING(SELMINA, 'unseen', 'engage'),
  POSTING(SELMINA, 'day', 'engage'), POSTING(KVX, 'restricted', 'jposting', { ai_restricted: 1 }), POSTING(ACME, 'parttime', 'html'),
];
const TYPES = {
  [URL_OF('tokyo-hybrid')]: ['regular'], [URL_OF('osaka-full')]: ['regular'], [URL_OF('wide')]: ['contract'], [URL_OF('blank')]: [], // the page does not say what it offers
   [URL_OF('unseen')]: ['regular'],
  [URL_OF('day')]: ['dispatch'], [URL_OF('restricted')]: ['regular'], [URL_OF('parttime')]: ['part_time'],
};
const LAYER4 = {
  [URL_OF('tokyo-hybrid')]: { work_location: '東京都港区', salary_min_jpy: 300000, salary_max_jpy: 500000, salary_period: 'month', fixed_overtime_hours: 30, ja_requirement: 'required', ja_level: 'business', en_requirement: 'not_required', remote: 'hybrid', onsite_days_per_week: 3, required_experience_years: 3, engagement: 'in_house' },
  [URL_OF('osaka-full')]: { work_location: '大阪府大阪市', salary_min_jpy: 6000000, salary_period: 'year', fixed_overtime_hours: 0, ja_requirement: 'either', en_requirement: 'either', work_auth: 'visa_provided', remote: 'full', required_experience_years: 0, engagement: 'client_site' },
  [URL_OF('wide')]: { work_location: 'ＴＯＫＹＯ　Minato', salary_min_jpy: 1500, salary_max_jpy: 2000, salary_period: 'hour', work_auth: 'existing_required', remote: 'onsite', onsite_days_per_week: 5, en_requirement: 'required', en_level: 'conversational', required_experience_years: 8, engagement: 'client_project' },
  [URL_OF('blank')]: {},
  [URL_OF('day')]: { work_location: '福岡県', salary_min_jpy: 12000, salary_max_jpy: 15000, salary_period: 'day', fixed_overtime_hours: 45, engagement: 'unspecified' },
  [URL_OF('restricted')]: { work_location: '東京都千代田区', remote: 'hybrid', salary_min_jpy: 400000, salary_period: 'month', required_experience_years: 2 },
  [URL_OF('parttime')]: { work_location: '東京都', remote: 'hybrid', salary_min_jpy: 1200, salary_period: 'hour' },
};
const layerDb = async (extra = {}, name = 'layer4') => (await makeFixtureDb(join(tmp.dir, name), { jobs: POSTINGS, fields: TYPES, layer4: LAYER4, ...extra })).path;
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const names = (found) => found.results.map((r) => r.url.replace('https://layer4.example/', '')).sort();
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const SERVED = ['blank', 'day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen', 'wide']; // the part-time-only posting is left out by default

t('filter_jobs counts the postings that match every condition and lists the first page with the fields that were extracted', async () => {
  const service = await open({ db: await layerDb() });
  const all = await filter(service);
  assert.equal(all.total, SERVED.length, 'no condition: every posting that is served');
  assert.deepEqual(names(all), SERVED);
  // the neutral order (order.test.mjs): the companies take turns in the order of a hash of their id (トルミ, 架空建設, KVX情報, セルミナ), the URL decides where no posting has a date
  assert.deepEqual(all.results.map((r) => r.url.replace('https://layer4.example/', '')), ['blank', 'osaka-full', 'restricted', 'day', 'wide', 'tokyo-hybrid', 'unseen'], 'without a keyword the page is in the neutral order');
  const one = all.results.find((r) => r.url === URL_OF('tokyo-hybrid'));
  assert.deepEqual(one.extracted, { location: '東京都港区', salary: { min: 300000, max: 500000, period: 'month' }, overtime_hours: 30, japanese: 'required (business)', english: 'not_required', remote: 'hybrid', office_days: 3, experience_years: 3, engagement: 'in_house' });
  assert.deepEqual(all.results.find((r) => r.url === URL_OF('osaka-full')).extracted.salary, { min: 6000000, period: 'year' }, 'the one figure that is stated');
  assert.ok(!('extracted' in all.results.find((r) => r.url === URL_OF('blank'))), 'looked at, nothing stated: no key');
  assert.ok(!('extracted' in all.results.find((r) => r.url === URL_OF('unseen'))), 'not looked at: no key');
  assert.deepEqual(Object.keys(one), ['id', 'title', 'company', 'location', 'employment', 'fetched', 'url', 'extracted'], 'compact: no snippet');
  const asked = async (args) => { const found = await filter(service, args); return [found.total, names(found)]; };
  assert.deepEqual(await asked({ location: '東京' }), [2, ['restricted', 'tokyo-hybrid']]);
  assert.deepEqual(await asked({ location: 'tokyo' }), [1, ['wide']]);
  assert.deepEqual(await asked({ salary: { at_least: 400000, period: 'month' } }), [1, ['restricted']], 'by default at_least is a floor: the bottom of 300,000 to 500,000 is not 400,000');
  assert.deepEqual(await asked({ salary: { at_least: 400000, period: 'month', basis: 'max' } }), [2, ['restricted', 'tokyo-hybrid']], 'basis max: the range reaches it');
  assert.deepEqual(await asked({ salary: { at_least: 5000000, period: 'year' } }), [1, ['osaka-full']]);
  // english and japanese let the postings that state nothing for them through by default (a requirement that is not stated is a fact to report), japanese not when it asks not_required, and visa never (the owner's rule); include_unstated: false is the strict reading, which these lines test
  assert.deepEqual(await asked({ japanese: ['required'], include_unstated: false }), [1, ['tokyo-hybrid']]);
  assert.deepEqual(await asked({ japanese: ['either', 'not_required'], include_unstated: false }), [1, ['osaka-full']]);
  assert.deepEqual(await asked({ english: ['required', 'either'], include_unstated: false }), [2, ['osaka-full', 'wide']]);
  assert.deepEqual(await asked({ japanese: ['required'] }), [6, ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen', 'wide']], 'by default also the five that state no Japanese: not osaka-full, which states that either will do');
  assert.deepEqual(await asked({ english: ['required', 'either'] }), [6, ['blank', 'day', 'osaka-full', 'restricted', 'unseen', 'wide']], 'not tokyo-hybrid, which states that English is not required');
  assert.deepEqual(await asked({ remote: ['hybrid', 'full'] }), [3, ['osaka-full', 'restricted', 'tokyo-hybrid']]);
  assert.deepEqual(await asked({ visa: true, include_unstated: false }), [1, ['osaka-full']]);
  assert.deepEqual(await asked({ visa: true }), [1, ['osaka-full']], 'visa is strict by default, as with include_unstated: false; the postings that state nothing about a visa come with include_unstated: true');
  assert.deepEqual(await asked({ japanese: ['not_required'] }), [0, []], 'japanese asking not_required is strict by default; no posting here states it');
  assert.deepEqual(await asked({ japanese: ['either', 'not_required'] }), [1, ['osaka-full']], 'not_required among others is the same: only the postings that state Japanese');
  assert.deepEqual(await asked({ japanese: ['not_required'], include_unstated: true }), [5, ['blank', 'day', 'restricted', 'unseen', 'wide']], 'with true the five that state no Japanese');
  assert.deepEqual(await asked({ overtime: { max_hours: 0 } }), [1, ['osaka-full']]);
  assert.deepEqual(await asked({ overtime: { max_hours: 30 } }), [2, ['osaka-full', 'tokyo-hybrid']]);
  assert.deepEqual(await asked({ employment: ['contract'] }), [1, ['wide']]);
  assert.deepEqual(await asked({ location: '東京', remote: ['hybrid'], salary: { at_least: 300000, period: 'month' } }), [2, ['restricted', 'tokyo-hybrid']], 'all of them');
  assert.deepEqual(await asked({ location: '東京', remote: ['full'] }), [0, []]);
});

t('a condition passes only the postings that state the field; include_unstated lets through those that say nothing, were not looked at, or are not in the table, and never those that state something else', async () => {
  const service = await open({ db: await layerDb() });
  const asked = async (args) => names(await filter(service, args));
  assert.deepEqual(await asked({ remote: ['hybrid'], include_unstated: true }), ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen'], 'full and onsite state something else');
  assert.deepEqual(await asked({ visa: true, include_unstated: true }), ['blank', 'day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen'], 'existing_required (wide) states the field');
  assert.deepEqual(await asked({ salary: { at_least: 400000, period: 'month' }, include_unstated: true }), ['blank', 'restricted', 'unseen'], 'a yearly, daily or hourly pay is stated, only not comparable; so is the monthly pay that starts at 300,000');
  assert.deepEqual(await asked({ salary: { at_least: 400000, period: 'month', basis: 'max' }, include_unstated: true }), ['blank', 'restricted', 'tokyo-hybrid', 'unseen']);
  assert.deepEqual(await asked({ employment: ['contract'], include_unstated: true }), ['blank', 'wide'], 'the employment types follow the flag too: blank does not say what it offers');
  assert.deepEqual(await asked({ overtime: { max_hours: 0 }, include_unstated: true }), ['blank', 'osaka-full', 'restricted', 'unseen', 'wide'], '45 and 30 hours are stated; nothing is not "none" unless the flag says so');
  assert.equal((await filter(service, { remote: ['hybrid'] })).total, 2);
});

t('company, sources, the hidden part-time-only postings and public mode narrow the count as in the other tools, and a keyword query counts the postings that have it', async () => {
  const path = await layerDb();
  const service = await open({ db: path });
  assert.deepEqual(names(await filter(service, { company: 'セルミナ' })), ['day', 'unseen']);
  assert.deepEqual(names(await filter(service, { sources: ['workday'], remote: ['onsite', 'full'] })), ['wide']);
  assert.deepEqual(names(await filter(service, { query: 'LAYWORD tokyo-hybrid' })), ['tokyo-hybrid']);
  const withQuery = await filter(service, { query: 'LAYWORD', remote: ['hybrid'], include_unstated: true });
  assert.deepEqual([withQuery.total, names(withQuery)], [5, ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen']]);
  assert.deepEqual((await filter(service, { query: 'ぬるぽぬるぽ' })).total, 0);
  const shown = await open({ db: path, partTimeOnly: 'show' });
  assert.deepEqual(names(await filter(shown, { remote: ['hybrid'] })), ['parttime', 'restricted', 'tokyo-hybrid'], 'where the operator serves part-time-only postings, they are counted');
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.deepEqual(names(await filter(pub, { remote: ['hybrid'] })), ['tokyo-hybrid'], 'public mode: the restricted posting is not counted, not listed');
  assert.equal((await filter(pub, { remote: ['hybrid'] })).total, 1);
  assert.ok(!JSON.stringify(await filter(pub, {})).includes('restricted'), 'and its URL is nowhere');
});

t('the list is folded like the other tools: copies of one posting are one, a company has at most the cap where the operator sets one, and total still counts every posting', async () => {
  const copies = Array.from({ length: 5 }, (_, n) => [KVX, `https://copies4.example/${n}`, 'jposting', `COPYWORD 看護職${n}`, '東京都', null, null, `COPYWORD 看護師の募集 ${n}。\n`]);
  const same = [PEVLO, TORUMI].map((company) => [company, 'https://copies4.example/same', 'jposting', 'COPYWORD 共通', '東京都', null, null, 'COPYWORD 共通の求人です。\n']);
  const jobs = [...copies, ...same];
  const layer4 = Object.fromEntries(jobs.map((j) => [j[1], { work_location: '東京都', remote: 'hybrid' }]));
  const { path } = await makeFixtureDb(join(tmp.dir, 'folds'), { jobs, fields: Object.fromEntries(jobs.map((j) => [j[1], ['regular']])), layer4 });
  const service = await open({ db: path, searchPerCompany: 3 });
  const found = await filter(service, { remote: ['hybrid'] });
  assert.equal(found.total, 7, 'seven postings match');
  assert.equal(found.results.length, 4, 'three of the five, and the shared posting once');
  assert.deepEqual(found.folded, { same_text: 1, company_cap: 2 });
  assert.equal((await filter(service, { remote: ['hybrid'], company: KVX })).results.length, 5, 'one company named: no cap');
  // one position of a company at several places is one result here as well, and total counts all of them
  const stores = Array.from({ length: 4 }, (_, n) => [KVX, `https://stores4.example/${n}`, 'jposting', 'COPYWORD 正看護師', `第${n}店`, null, null, `COPYWORD 正看護師の募集 ${n}番店。\n`]);
  const store = await makeFixtureDb(join(tmp.dir, 'stores'), { jobs: stores, fields: Object.fromEntries(stores.map((j) => [j[1], ['regular']])), layer4: Object.fromEntries(stores.map((j) => [j[1], { remote: 'hybrid' }])) });
  const position = await filter(await open({ db: store.path }), { remote: ['hybrid'] });
  assert.equal(position.total, 4, 'four postings match');
  assert.equal(position.results.length, 1, 'one position');
  assert.deepEqual([position.results[0].location, ...position.results[0].same_title.map((o) => o.location)].sort(), ['第0店', '第1店', '第2店', '第3店'], 'the four places: the result and the three listed under it');
  assert.deepEqual(position.folded, { same_title: 3 });
});

t('the arguments are bounded: values that are not in the sets, numbers out of range and keys that do not exist are refused before anything is asked of the database', async () => {
  const service = await open({ db: await layerDb() });
  const bad = [
    { location: '' }, { location: 'x'.repeat(61) }, { location: 7 }, { salary: { at_least: 0, period: 'month' } }, { salary: { at_least: 1.5, period: 'month' } }, { salary: { at_least: 2e9, period: 'month' } },
    { salary: { at_least: 100, period: 'week' } }, { salary: { at_least: 100, period: 'unspecified' } }, { salary: { at_least: 100 } }, { salary: { period: 'month' } }, { salary: 5 }, { salary: { at_least: 100, period: 'month', extra: 1 } },
    { japanese: [] }, { japanese: ['unspecified'] }, { japanese: ['required', 'maybe'] }, { english: 'required' }, { remote: ['sometimes'] }, { remote: [] }, { visa: false }, { visa: 'yes' },
    { overtime: { max_hours: -1 } }, { overtime: { max_hours: 101 } }, { overtime: { max_hours: 1.5 } }, { overtime: 30 }, { include_unstated: 'yes' }, { limit: 26 }, { limit: -1 }, { offset: -1 }, { offset: 1.5 }, { where: '1=1' }, { filter: { remote: ['full'] } },
    { query: 'x'.repeat(201) }, { company: 'あ'.repeat(101) }, { sources: [] }, { employment: ['full_time'] }, { remote: ["x') OR 1=1 --"] }, { __proto__: { remote: ['full'] }, remote: 'x' },
  ];
  for (const args of bad) {
    const r = await service.tools.filter_jobs.handler(args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /^Invalid arguments for filter_jobs/, JSON.stringify(args));
  }
  assert.equal(json(await call(service, 'filter_jobs', {})).total, SERVED.length, 'the table is still there');
  const hostile = await filter(service, { location: '東京%_\\\' OR 1=1 --' });
  assert.equal(hostile.total, 0, 'a location is a text to look for, nothing else');
});

t('the same conditions are the filter object of search_jobs and match_resume, and narrow the postings before they are ranked', async () => {
  const path = await layerDb();
  const service = await open({ db: path });
  const search = async (args) => names(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, ...args })));
  assert.deepEqual(await search({ filter: { remote: ['hybrid'] } }), ['restricted', 'tokyo-hybrid']);
  assert.deepEqual(await search({ filter: { remote: ['hybrid'], include_unstated: true } }), ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen']);
  assert.deepEqual(await search({ filter: { location: '東京', salary: { at_least: 300000, period: 'month' } }, employment: ['regular'] }), ['restricted', 'tokyo-hybrid']);
  assert.deepEqual(await search({ filter: { visa: true, include_unstated: false }, company: PEVLO }), ['osaka-full']);
  assert.deepEqual(await search({ filter: { visa: true }, company: PEVLO }), ['osaka-full'], 'the default leaves out the posting that states nothing about a visa');
  assert.deepEqual(await search({ filter: { visa: true, include_unstated: true }, company: PEVLO }), ['osaka-full', 'tokyo-hybrid']);
  assert.deepEqual(await search({ filter: { japanese: ['not_required'] } }), [], 'japanese asking not_required is strict by default: no posting here states it');
  assert.deepEqual(await search({ filter: { japanese: ['not_required'], include_unstated: true } }), ['blank', 'day', 'restricted', 'unseen', 'wide'], 'with true the five that state no Japanese');
  assert.deepEqual(await search({ filter: { japanese: ['required'] } }), ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen', 'wide'], 'any other level of japanese stays lenient');
  const profile = 'LAYWORD tokyo-hybridの募集です。\n';
  const match = async (args) => names(json(await call(service, 'match_resume', { resume: profile, limit: 25, ...args })));
  assert.deepEqual(await match({ filter: { remote: ['hybrid'] } }), ['restricted', 'tokyo-hybrid']);
  assert.deepEqual(await match({ filter: { location: 'tokyo' } }), ['wide'], 'folded in the vector search as well');
  assert.deepEqual(await match({ filter: { japanese: ['required', 'either'], english: ['not_required', 'either'], include_unstated: false } }), ['osaka-full', 'tokyo-hybrid']);
  assert.deepEqual(await match({ filter: { japanese: ['required', 'either'], english: ['not_required', 'either'] } }), ['blank', 'day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen'], 'and by default the postings that state neither: not wide, which states that English is required');
  assert.deepEqual(await match({ filter: { remote: ['hybrid'], include_unstated: true }, limit: 1 }).then((n) => n.length), 1, 'the k best of the allowed ones');
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  assert.deepEqual(names(json(await call(pub, 'search_jobs', { query: 'LAYWORD', filter: { remote: ['hybrid'] } }))), ['tokyo-hybrid']);
  assert.deepEqual(names(json(await call(pub, 'match_resume', { resume: profile, limit: 25, filter: { remote: ['hybrid'] } }))), ['tokyo-hybrid']);
  for (const bad of [{ remote: ['x'] }, { include_unstated: 1 }, { company: 'トルミ' }, { where: '1=1' }, 'hybrid', [], { salary: { at_least: 5 } }]) { // (employment inside filter is read as the argument: filter-arguments.test.mjs)
    for (const [tool, base] of [['search_jobs', { query: 'LAYWORD' }], ['match_resume', { resume: 'x' }]]) {
      const r = await service.tools[tool].handler({ ...base, filter: bad });
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(bad)}`);
      assert.match(text(r), /^Invalid arguments for /);
    }
  }
});

t('get_job shows the extracted fields, marked as machine-extracted, and only those that are stated', async () => {
  const service = await open({ db: await layerDb() });
  const job = json(await call(service, 'get_job', { id: idOf('osaka-full') }));
  assert.deepEqual(job.extracted, { machine_extracted: true, location: '大阪府大阪市', salary: { min: 6000000, period: 'year' }, overtime_hours: 0, japanese: 'either', english: 'either', work_authorization: 'visa_provided', remote: 'full', experience_years: 0, engagement: 'client_site' });
  assert.ok(!('extracted' in json(await call(service, 'get_job', { id: idOf('blank') }))), 'nothing stated, no key');
  assert.ok(!('extracted' in json(await call(service, 'get_job', { id: idOf('unseen') }))));
});

t('the descriptions say how far each field can be trusted and how many postings have them; a file without the columns says that they are not there yet, and filter_jobs says so when it is asked for them', async () => {
  const service = await open({ db: await layerDb() });
  const description = service.tools.filter_jobs.description;
  assert.match(description, /Usually right, not always \(location about 97%, salary and remote 90 to 95%/);
  assert.match(description, /confirm with get_job before telling the user; overtime, visa and english are hints/);
  // the whole account of how far to trust each field is the guide's (since the guidance went into the guide: the listing the model reads at every start was over its limit)
  const trust = text(await call(service, 'job_search_guide', { topic: 'results' }));
  assert.match(trust, /location is reliable \(97% right\)/);
  assert.match(trust, /salary and remote are usually right \(90 to 95%\)/);
  assert.match(trust, /japanese: 95 to 97% right on a 200-posting sample, but measured on only 8 production postings/, 'the Japanese requirement was measured on very few production postings');
  assert.match(trust, /confirm all three with get_job before telling the user/);
  assert.match(trust, /overtime, visa, english and office days: too few cases were measured, treat them as hints/);
  assert.match(description, /\(6 of the 7 postings served, 86%\)/, 'the posting nobody looked at has none');
  assert.match(service.tools.filter_jobs.inputSchema.shape.salary.description, /a posting that states its pay in another period is not compared/i, 'the salary is compared within one period only');
  assert.match(description, /Without a query the page is in a neutral order, not ranked;/, 'the order of the page is said');
  assert.match(text(await call(service, 'job_search_guide', { topic: 'results' })), /neutral order, not ranked \(companies take turns, a company's newest posting first\)/, 'and how it goes, in the guide');
  assert.match(description, /with one it is ranked as in search_jobs; sort changes the order/);
  for (const tool of ['search_jobs', 'match_resume']) assert.match(service.tools[tool].inputSchema.shape.filter.description, /filter_jobs|machine-extracted/);

  const bare = await makeFixtureDb(join(tmp.dir, 'bare'), { jobs: POSTINGS, fields: TYPES });
  const logs = [];
  const old = await open({ db: bare.path }, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /extracted fields: not available \(table job_fields has no column .*work_location.*\).*the extraction/);
  assert.match(old.tools.filter_jobs.description, /not in this database yet/);
  assert.equal(old.tools.search_jobs.inputSchema.shape.filter, undefined, 'nothing to filter by');
  assert.equal(old.tools.match_resume.inputSchema.shape.filter, undefined);
  const refused = await call(old, 'filter_jobs', { remote: ['hybrid'] });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /not in this database yet.*the extraction/);
  assert.equal((await filter(old, { employment: ['contract'] })).total, 1, 'what the table does have still works');
  assert.ok(!('extracted' in json(await call(old, 'get_job', { id: idOf('osaka-full') }))));

  const none = await makeFixtureDb(join(tmp.dir, 'none'), { jobs: POSTINGS });
  const plain = await open({ db: none.path });
  assert.match(text(await call(plain, 'filter_jobs', { location: '東京' })), /not in this database yet/);
  assert.equal((await filter(plain, {})).total, POSTINGS.length, 'and with no job_fields at all it counts every posting');
});

t('a keyword query counts the postings that have it up to what a search reads, and says when the count is a lower bound', async () => {
  const path = await layerDb();
  const service = await open({ db: path }, { tuning: { maxExamined: 3 } });
  const found = await filter(service, { query: 'LAYWORD', limit: 2 });
  assert.equal(found.total, 3);
  assert.equal(found.total_is_lower_bound, true);
  assert.equal(found.results.length, 2);
  const exact = await filter(await open({ db: path }), { query: 'LAYWORD' });
  assert.ok(!('total_is_lower_bound' in exact));
});

t('without a keyword the total is exact however many postings match, and a list that the budget of reads ended before it was full says partial', async () => {
  const path = await layerDb();
  const small = await open({ db: path }, { tuning: { maxExamined: 3 } });
  const found = await filter(small, {});
  assert.equal(found.total, SERVED.length, 'counted by the database, not by reading');
  assert.equal(found.results.length, 3);
  assert.equal(found.partial, true, 'seven match, three were read');
  assert.ok(!('total_is_lower_bound' in found));
  const roomy = await filter(await open({ db: path }), {});
  assert.ok(!('partial' in roomy) && roomy.results.length === SERVED.length);
});

t('salary takes up to four alternatives, in different periods, any one of which may hold: in filter_jobs, in the filter object of the other tools, and the description says that most postings state their pay by the month', async () => {
  const path = await layerDb();
  const service = await open({ db: path });
  const alternatives = [{ at_least: 5000000, period: 'year' }, { at_least: 400000, period: 'month', basis: 'max' }];
  const found = await filter(service, { salary: alternatives });
  assert.deepEqual([found.total, names(found)], [3, ['osaka-full', 'restricted', 'tokyo-hybrid']], 'a yearly pay of 5,000,000 or a monthly one that reaches 400,000');
  assert.deepEqual(names(await filter(service, { salary: [alternatives[0], { at_least: 400000, period: 'month' }] })), ['osaka-full', 'restricted'], 'by default each alternative is a floor, in its own period');
  assert.deepEqual(names(await filter(service, { salary: { at_least: 5000000, period: 'year' } })), ['osaka-full'], 'one object still works');
  assert.deepEqual(names(await filter(service, { salary: [...alternatives, { at_least: 1800, period: 'hour', basis: 'max' }, { at_least: 14000, period: 'day', basis: 'max' }] })), ['day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'wide'], 'four alternatives: the daily 15,000 reaches 14,000 and the hourly 2,000 reaches 1,800');
  assert.deepEqual(names(await filter(service, { salary: alternatives, include_unstated: true })), ['blank', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen'], 'the flag adds the postings that state no pay');
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', filter: { salary: alternatives } }))), ['osaka-full', 'restricted', 'tokyo-hybrid']);
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { salary: alternatives } }))), ['osaka-full', 'restricted', 'tokyo-hybrid']);
  for (const bad of [[], [...alternatives, ...alternatives, alternatives[0]], [alternatives[0], { at_least: 1, period: 'week' }], [alternatives[0], null], 'year']) {
    assert.equal((await service.tools.filter_jobs.handler({ salary: bad })).isError, true, JSON.stringify(bad));
    assert.equal((await service.tools.search_jobs.handler({ query: 'LAYWORD', filter: { salary: bad } })).isError, true);
  }
  const description = service.tools.filter_jobs.inputSchema.shape.salary.description;
  assert.match(description, /most state it per month, so a yearly-only condition leaves them out/);
  assert.match(description, /up to four \{at_least, period(, basis)?\} alternatives/i);
  assert.match(description, /basis[^.]*min[^.]*default[^.]*bottom[^.]*max[^.]*top/i, 'both meanings, in one sentence');
});

t('a location that is nothing once control characters and blanks are taken away, or is too long once folded, is a tool error the model can act on, in filter_jobs and in the filter object; control characters are stripped from the rest', async () => {
  const logs = [];
  const service = await open({ db: await layerDb() }, { log: (m) => logs.push(m) });
  const NUL = String.fromCharCode(0);
  const nothing = [' ', String.fromCodePoint(0x3000), '\t \n', NUL, `${NUL} ${NUL}`, String.fromCharCode(0x7f), String.fromCharCode(0x85), String.fromCharCode(0xd800), String.fromCodePoint(0x3000, 0x20, 0x3000)];
  const tooLong = [String.fromCodePoint(0x337f).repeat(20), `${'東'.repeat(59)}㍿`]; // 80 and 63 characters once folded
  const calls = (location) => [['filter_jobs', { location }], ['search_jobs', { query: 'LAYWORD', filter: { location } }], ['match_resume', { resume: 'LAYWORD', filter: { location } }]];
  for (const location of nothing) {
    for (const [tool, args] of calls(location)) {
      const r = await service.tools[tool].handler(args);
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(location)}`);
      assert.match(text(r), /^The location has no characters left once control characters and blanks are taken away/, `${tool} ${JSON.stringify(location)}: ${text(r)}`);
      assert.doesNotMatch(text(r), /failed to answer|Try again/);
    }
  }
  for (const location of tooLong) {
    for (const [tool, args] of calls(location)) {
      const r = await service.tools[tool].handler(args);
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(location).slice(0, 30)}`);
      assert.match(text(r), /^The location is \d+ characters long once folded.*at most 60 are accepted/, text(r));
      assert.doesNotMatch(text(r), /failed to answer|Try again/);
    }
  }
  assert.ok(!logs.some((l) => /unexpected/.test(l)), logs.join('\n'));
  const tokyo = await filter(service, { location: '東京' });
  assert.deepEqual(names(tokyo), ['restricted', 'tokyo-hybrid']);
  for (const location of [`東京${NUL}`, ` ${String.fromCodePoint(0x3000)}東京\t`, `${NUL}東${NUL}京`, `\n東京${String.fromCharCode(0x7f)}`]) {
    assert.deepEqual(names(await filter(service, { location })), names(tokyo), JSON.stringify(location));
    assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', filter: { location } }))), names(tokyo), `as a filter: ${JSON.stringify(location)}`);
  }
  assert.deepEqual(names(await filter(service, { location: 'x'.repeat(60) })), [], 'sixty characters is the limit, not a character fewer');
});

t('a keyword total never counts a posting that the mode hides now, also when the search index, made before, still lists it: restricted since, part-time only since, or in another source since', async () => {
  const path = await layerDb();
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  const before = await filter(pub, { query: 'LAYWORD' });
  assert.deepEqual([before.total, names(before)], [6, ['blank', 'day', 'osaka-full', 'tokyo-hybrid', 'unseen', 'wide']]);
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET ai_restricted = 1 WHERE final_url = ?').run(URL_OF('osaka-full'));
  rw.prepare(`UPDATE job_fields SET part_time_only = 1, employment_types = '["part_time"]' WHERE final_url = ?`).run(URL_OF('wide'));
  rw.prepare("UPDATE jobs SET source = 'hrmos' WHERE final_url = ?").run(URL_OF('day'));
  rw.close();
  const after = await filter(pub, { query: 'LAYWORD' });
  assert.deepEqual([after.total, names(after)], [4, ['blank', 'day', 'tokyo-hybrid', 'unseen']], 'two postings are hidden now');
  assert.equal((await filter(pub, {})).total, 4, 'and the count without a keyword agrees');
  assert.equal((await filter(pub, { query: 'LAYWORD', remote: ['hybrid', 'full'] })).total, 1, 'with a condition: osaka-full (full) is hidden now');
  assert.equal((await filter(pub, { query: 'LAYWORD', sources: ['engage'] })).total, 1, 'the source as it is now: day is hrmos since');
  assert.equal((await filter(pub, { query: 'LAYWORD', employment: ['contract'] })).total, 0, 'wide is part-time only now');
});

t('the salary basis: min (the default) is a floor and compares the bottom of the stated range, max the top, and the answer says which basis each alternative used', async () => {
  const service = await open({ db: await layerDb() });
  const cases = [
    [{ at_least: 400000, period: 'month' }, [1, ['restricted']]], // the bottom of 300,000 to 500,000 does not reach it; the one figure 400,000 does
    [{ at_least: 400000, period: 'month', basis: 'min' }, [1, ['restricted']]],
    [{ at_least: 400000, period: 'month', basis: 'max' }, [2, ['restricted', 'tokyo-hybrid']]],
    [{ at_least: 1800, period: 'hour' }, [0, []]], [{ at_least: 1800, period: 'hour', basis: 'max' }, [1, ['wide']]],
    [{ at_least: 6000000, period: 'year' }, [1, ['osaka-full']]], [{ at_least: 6000000, period: 'year', basis: 'max' }, [1, ['osaka-full']]], // one figure: both ends
  ];
  for (const [salary, [total, expected]] of cases) {
    const found = await filter(service, { salary });
    assert.deepEqual([found.total, names(found)], [total, expected], JSON.stringify(salary));
    assert.deepEqual(found.applied, { salary: [{ ...salary, basis: salary.basis ?? 'min' }] }, 'the basis that was used is in the answer, also when it is the default');
    const search = json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, filter: { salary } }));
    assert.deepEqual(names(search), expected, `search_jobs ${JSON.stringify(salary)}`);
    assert.deepEqual(search.applied, found.applied);
    const match = json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { salary } }));
    assert.deepEqual(names(match), expected, `match_resume ${JSON.stringify(salary)}`);
    assert.deepEqual(match.applied, found.applied);
  }
  const two = await filter(service, { salary: [{ at_least: 6000000, period: 'year', basis: 'max' }, { at_least: 300000, period: 'month' }] });
  assert.deepEqual(two.applied.salary, [{ at_least: 6000000, period: 'year', basis: 'max' }, { at_least: 300000, period: 'month', basis: 'min' }], 'each alternative has its own');
  for (const none of [await filter(service, {}), await filter(service, { remote: ['full'] }), json(await call(service, 'search_jobs', { query: 'LAYWORD' }))]) assert.ok(!('applied' in none), 'nothing to tell without a salary');
  for (const bad of [{ at_least: 1, period: 'month', basis: 'avg' }, { at_least: 1, period: 'month', basis: 'MIN' }, { at_least: 1, period: 'month', basis: null }, [{ at_least: 1, period: 'month' }, { at_least: 1, period: 'year', basis: 3 }]]) {
    assert.equal((await service.tools.filter_jobs.handler({ salary: bad })).isError, true, JSON.stringify(bad));
    assert.equal((await service.tools.search_jobs.handler({ query: 'LAYWORD', filter: { salary: bad } })).isError, true);
  }
});

t('experience: the postings that state a requirement of at most max_years years (0: none needed) and those that state none (the years are a soft criterion: no stated years is no hard barrier); include_unstated changes nothing for it; the value is shown in extracted and in get_job', async () => {
  const path = await layerDb();
  const service = await open({ db: path });
  const asked = async (args) => names(await filter(service, args));
  assert.deepEqual(await asked({ experience: { max_years: 3 } }), ['blank', 'day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen'], 'wide asks for 8; blank and day say nothing, unseen was not looked at: they pass');
  assert.deepEqual(await asked({ experience: { max_years: 0 } }), ['blank', 'day', 'osaka-full', 'unseen'], 'the posting that says that none is needed, and those that say nothing');
  assert.deepEqual(await asked({ experience: { max_years: 2 } }), ['blank', 'day', 'osaka-full', 'restricted', 'unseen'], 'never the 3 and the 8 years');
  assert.deepEqual(await asked({ experience: { max_years: 2 }, include_unstated: true }), ['blank', 'day', 'osaka-full', 'restricted', 'unseen'], 'the flag changes nothing for it: what is not stated passes already');
  assert.deepEqual(await asked({ experience: { max_years: 50 } }), SERVED);
  assert.equal((await filter(service, { experience: { max_years: 3 } })).total, 6);
  assert.deepEqual(await asked({ experience: { max_years: 3 }, remote: ['hybrid'] }), ['restricted', 'tokyo-hybrid'], 'the other conditions still need their field to be stated');
  assert.deepEqual(await asked({ experience: { max_years: 3 }, remote: ['hybrid'], include_unstated: true }), ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen'], 'and the flag works for them as before');
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, filter: { experience: { max_years: 0 } } }))), ['blank', 'day', 'osaka-full', 'unseen']);
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, filter: { experience: { max_years: 0 }, include_unstated: true } }))), ['blank', 'day', 'osaka-full', 'unseen'], 'in the filter object too');
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { experience: { max_years: 2 } } }))), ['blank', 'day', 'osaka-full', 'restricted', 'unseen']);
  assert.equal(json(await call(service, 'get_job', { id: idOf('wide') })).extracted.experience_years, 8);
  assert.equal(json(await call(service, 'get_job', { id: idOf('osaka-full') })).extracted.experience_years, 0, '0 is stated');
  assert.ok(!('experience_years' in (json(await call(service, 'get_job', { id: idOf('day') })).extracted ?? {})));
  for (const bad of [{ max_years: -1 }, { max_years: 51 }, { max_years: 1.5 }, { max_years: '3' }, { min_years: 3 }, {}, 3, { max_years: 3, extra: 1 }, { years: -1 }, { years: 51 }, { years: 1.5 }, { years: '3' }, { years: 3, max_years: null }, { years: null }]) {
    assert.equal((await service.tools.filter_jobs.handler({ experience: bad })).isError, true, JSON.stringify(bad));
    assert.equal((await service.tools.search_jobs.handler({ query: 'LAYWORD', filter: { experience: bad } })).isError, true);
  }
  const description = service.tools.filter_jobs.inputSchema.shape.experience.description;
  assert.match(description, /\(the largest must-have counts\)/);
  assert.match(description, /^The years of experience the user has in the kind of work they look for\. years: /);
  assert.match(description, /experience_gap/);
  assert.match(description, /max_years: leaves out postings that state a larger requirement \(the largest must-have counts\), only when the user asks for that/, 'the cut is an opt-in');
  assert.match(description, /a gap in years is a fact to report, never a reason to drop a posting/);
  assert.doesNotMatch(description, /a career changer has 0 there: set it/, 'the listing no longer recommends the cut');
  assert.doesNotMatch(description, /exclude on years only for clear mismatches/, 'nor does it recommend a cut for a clear gap');
  assert.doesNotMatch(description, /about a year above/, 'max_years is the years the user has, not a number above them');
});

t('experience.years names the years the user has: every result then carries experience_gap (the years the posting asks, less the user\'s), nothing is left out, and a posting that states none has no gap; max_years leaves out the postings that ask for more and names the years as well', async () => {
  const service = await open({ db: await layerDb() });
  const gaps = (found) => Object.fromEntries(found.results.map((r) => [r.url.replace('https://layer4.example/', ''), r.experience_gap]));
  // tokyo-hybrid asks 3, osaka-full 0 (none needed), wide 8, restricted 2; blank and day say nothing, unseen was not looked at
  const named = await filter(service, { experience: { years: 3 } });
  assert.equal(named.total, SERVED.length, 'years leaves nothing out');
  assert.deepEqual(gaps(named), { 'tokyo-hybrid': 0, 'osaka-full': -3, wide: 5, restricted: -1, blank: undefined, day: undefined, unseen: undefined });
  assert.ok(named.results.filter((r) => r.experience_gap === undefined).every((r) => !('experience_gap' in r)), 'a posting that states none has no key, not a null');
  assert.ok(!('applied' in named), 'and there is nothing to tell: no condition was applied');
  // the other tools take it in the filter object, and show the same gap
  const search = json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, filter: { experience: { years: 3 } } }));
  assert.deepEqual(gaps(search), gaps(named));
  assert.equal(search.total, SERVED.length);
  const match = json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { experience: { years: 3 } } }));
  assert.equal(match.results.find((r) => r.url === URL_OF('wide')).experience_gap, 5);
  const meaning = json(await call(service, 'search_by_meaning', { request: 'LAYWORD tokyo-hybrid', limit: 25, filter: { experience: { years: 3 } } }));
  assert.equal(meaning.results.find((r) => r.url === URL_OF('wide')).experience_gap, 5);
  const similar = json(await call(service, 'similar_jobs', { ids: [idOf('tokyo-hybrid')], limit: 25, scope: 'any', filter: { experience: { years: 3 } } }));
  assert.equal(similar.results.find((r) => r.url === URL_OF('wide')).experience_gap, 5);
  // without the years there is no gap
  assert.ok((await filter(service, {})).results.every((r) => !('experience_gap' in r)));
  // max_years leaves out the postings that state more, and names the years too: the gap is then never above 0
  const cut = await filter(service, { experience: { max_years: 3 } });
  assert.deepEqual(names(cut), ['blank', 'day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'unseen']);
  assert.deepEqual(gaps(cut), { 'tokyo-hybrid': 0, 'osaka-full': -3, restricted: -1, blank: undefined, day: undefined, unseen: undefined });
  // both: years is what the gap is made of, max_years what is left out
  const both = await filter(service, { experience: { years: 2, max_years: 3 } });
  assert.deepEqual(names(both), names(cut));
  assert.deepEqual(gaps(both), { 'tokyo-hybrid': 1, 'osaka-full': -2, restricted: 0, blank: undefined, day: undefined, unseen: undefined });
  // get_job has no filter and no gap: the lines and the years are there for the model to compare
  assert.ok(!('experience_gap' in json(await call(service, 'get_job', { id: idOf('wide') }))));
});

t('the years of the user are told one way wherever they are mentioned: the condition (years, max_years), the sort experience_fit, and the error that asks for them', async () => {
  const service = await open({ db: await layerDb() });
  const tools = service.tools;
  assert.match(tools.filter_jobs.inputSchema.shape.experience.description, /^The years of experience the user has in the kind of work they look for\. years: /);
  assert.match(tools.filter_jobs.inputSchema.shape.sort.description, /experience_fit: needs experience\.years \(the years the user has\)/);
  const lacking = await call(service, 'filter_jobs', { sort: 'experience_fit' });
  assert.match(text(lacking), /with N the years of experience the user has/);
  for (const [name, tool] of Object.entries(tools)) {
    const everything = JSON.stringify([tool.description, tool.inputSchema.shape && Object.values(tool.inputSchema.shape).map((field) => field.description)]);
    assert.doesNotMatch(everything, /about a year above/, `${name} does not tell the model to set max_years above the years the user has`);
    assert.doesNotMatch(everything, /a career changer has 0 there: set it/, `${name} does not recommend the cut`);
  }
});

t('every result says whether the years of experience were stated: extracted.experience_years when they are, experience_not_stated: true when the posting was processed and its page states none, and for a posting nobody processed only not_extracted; in the results of every tool and in get_job', async () => {
  const service = await open({ db: await layerDb() });
  const byName = (found) => Object.fromEntries(found.results.map((r) => [r.url.replace('https://layer4.example/', ''), r]));
  const lists = {
    filter_jobs: byName(await filter(service, {})),
    search_jobs: byName(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25 }))),
    match_resume: byName(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25 }))),
  };
  for (const [tool, all] of Object.entries(lists)) {
    for (const [name, years] of [['tokyo-hybrid', 3], ['osaka-full', 0], ['wide', 8], ['restricted', 2]]) {
      assert.equal(all[name].extracted.experience_years, years, `${tool}: ${name} states ${years} (0 is stated)`);
      assert.ok(!('experience_not_stated' in all[name]), `${tool}: ${name}: stated, so no mark`);
    }
    for (const name of ['day', 'blank']) {
      assert.equal(all[name].experience_not_stated, true, `${tool}: ${name}: processed, and its page states no years`);
      assert.ok(!('experience_years' in (all[name].extracted ?? {})), `${tool}: ${name}`);
    }
    assert.equal(all.unseen.not_extracted, true, `${tool}: nobody read it`);
    assert.ok(!('experience_not_stated' in all.unseen), `${tool}: and nothing is known about its years, which not_extracted says`);
    assert.deepEqual(Object.keys(all.day).filter((key) => key.includes('not_')), ['experience_not_stated'], `${tool}: one mark`);
  }
  const read = async (name) => json(await call(service, 'get_job', { id: idOf(name) }));
  assert.equal((await read('day')).experience_not_stated, true, 'get_job says it too');
  assert.equal((await read('blank')).experience_not_stated, true);
  assert.ok(!('experience_not_stated' in await read('tokyo-hybrid')) && !('experience_not_stated' in await read('osaka-full')));
  assert.ok(!('experience_not_stated' in await read('unseen')) && (await read('unseen')).not_extracted === true);
  // what an experience condition lets through only because the posting says nothing comes marked, so the model can tell the user
  const strict = byName(await filter(service, { experience: { max_years: 0 } }));
  assert.deepEqual(Object.keys(strict).sort(), ['blank', 'day', 'osaka-full', 'unseen']);
  assert.deepEqual(Object.entries(strict).filter(([, r]) => r.experience_not_stated).map(([name]) => name).sort(), ['blank', 'day'], 'osaka-full states 0 years; unseen is marked not_extracted');
  assert.equal(strict['osaka-full'].extracted.experience_years, 0);
});

t('a posting that states a salary and no years of experience passes an experience condition next to a salary condition, in filter_jobs and in the filter of the other tools', async () => {
  const service = await open({ db: await layerDb() });
  const salary = { at_least: 14000, period: 'day', basis: 'max' }; // day: 12,000 to 15,000 a day, and its page states no years
  for (const experience of [{ max_years: 2 }, { max_years: 0 }]) {
    const found = await filter(service, { salary, experience });
    assert.deepEqual([found.total, names(found)], [1, ['day']], JSON.stringify(experience));
    assert.equal(found.results[0].experience_not_stated, true);
    assert.deepEqual(found.results[0].extracted.salary, { min: 12000, max: 15000, period: 'day' });
    assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25, filter: { salary, experience } }))), ['day']);
    assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { salary, experience } }))), ['day']);
  }
  // a posting that states a salary and MORE years than asked is still out: the hourly 2,000 of wide reaches 1,800, its 8 years do not fit
  const wide = await filter(service, { salary: { at_least: 1800, period: 'hour', basis: 'max' }, experience: { max_years: 2 } });
  assert.deepEqual([wide.total, names(wide)], [0, []]);
  assert.deepEqual(names(await filter(service, { salary: { at_least: 1800, period: 'hour', basis: 'max' }, experience: { max_years: 8 } })), ['wide']);
  // the salary stays strict: a posting that states years and no salary does not pass a salary condition because its years fit
  assert.deepEqual(names(await filter(service, { salary: { at_least: 1, period: 'month' }, experience: { max_years: 50 } })), ['restricted', 'tokyo-hybrid'], 'blank and unseen state no pay; day, osaka-full and wide state it in other periods');
});

t('filter_jobs says how many more postings match every other condition but state no salary, with a hint that include_unstated: true shows them; only when a salary was asked for and the flag has not let them through already', async () => {
  const service = await open({ db: await layerDb() });
  const pay = { at_least: 400000, period: 'month' };
  const found = await filter(service, { salary: pay });
  assert.deepEqual([found.total, names(found)], [1, ['restricted']]);
  assert.equal(found.not_stated.salary.total, 2, 'blank says nothing about pay and unseen was not looked at; day, osaka-full and wide state a pay in other periods and tokyo-hybrid one below the floor');
  assert.match(found.not_stated.hint, /match every other condition but state nothing for it/);
  assert.match(found.not_stated.hint, /include_unstated: true/);
  assert.deepEqual(Object.keys(found).slice(0, 4), ['total', 'offset', 'not_stated', 'applied'], 'next to the total it explains');
  // the flag shows them: with the salary as the only condition the postings that are counted are exactly the ones it adds
  const flagged = await filter(service, { salary: pay, include_unstated: true });
  assert.deepEqual(names(flagged), ['blank', 'restricted', 'unseen']);
  assert.equal(flagged.total, found.total + found.not_stated.salary.total);
  assert.ok(!('not_stated' in flagged), 'with the flag nothing is left out any more');
  assert.ok('not_stated' in await filter(service, { salary: pay, include_unstated: false }), 'the flag set to false is the default');
  // no condition that leaves out the postings that state nothing: nothing to tell; and no salary asked for: no entry for it
  for (const args of [{}, { experience: { max_years: 3 } }, { query: 'LAYWORD' }, { include_unstated: true }]) assert.ok(!('not_stated' in await filter(service, args)), JSON.stringify(args));
  assert.deepEqual(Object.keys((await filter(service, { remote: ['hybrid'] })).not_stated).sort(), ['hint', 'remote'], 'the entry is for the condition that was asked');
  // the other conditions narrow what is counted, as they narrow the total
  const hybrid = await filter(service, { salary: pay, remote: ['hybrid'] });
  assert.deepEqual([hybrid.total, hybrid.not_stated], [1, { salary: { total: 0 }, remote: { total: 0 } }], 'no posting that states hybrid states no pay, and none that reaches 400,000 states no remote work; and with nothing to show there is no hint');
  assert.equal((await filter(service, { salary: pay, company: 'セルミナ' })).not_stated.salary.total, 1, 'unseen; day states a daily pay');
  assert.equal((await filter(service, { salary: pay, sources: ['workday'] })).not_stated.salary.total, 1, 'blank; wide states an hourly pay');
  assert.equal((await filter(service, { salary: pay, employment: ['regular'] })).not_stated.salary.total, 1, 'unseen offers regular; blank does not say what it offers');
  assert.equal((await filter(service, { salary: pay, employment: ['regular'], include_unstated: true })).not_stated, undefined);
  // The sum is not promised: include_unstated lets through the postings that state nothing for the other conditions as well (blank does not say what it offers), so with an employment type or a place in
  // the call its total is more than the results and the count together, and the hint says so
  const regular = await filter(service, { salary: pay, employment: ['regular'] });
  const regularAll = await filter(service, { salary: pay, employment: ['regular'], include_unstated: true });
  assert.deepEqual([regular.total, regular.not_stated.salary.total, regularAll.total], [1, 1, 3], 'blank joins them as well: it states no employment type');
  assert.match(regular.not_stated.hint, /include_unstated: true lists them too, and also lets through postings that state nothing for the other conditions \(no place, no employment type\), so its total can be larger than the results plus these counts/);
  assert.match(found.not_stated.hint, /so its total can be larger than the results plus these counts/, 'the same words when there is no other condition: the hint is one text');
  assert.equal((await filter(service, { salary: pay, experience: { max_years: 0 } })).not_stated.salary.total, 2, 'an experience condition lets both through: they state no years');
  // whatever amounts and periods: only whether a pay is stated
  for (const salary of [[{ at_least: 1, period: 'year' }, { at_least: 1, period: 'hour' }], { at_least: 900000000, period: 'day', basis: 'max' }]) assert.equal((await filter(service, { salary })).not_stated.salary.total, 2, JSON.stringify(salary));
  // with a keyword: the postings that have the words
  const withQuery = await filter(service, { salary: pay, query: 'LAYWORD' });
  assert.deepEqual([withQuery.total, withQuery.not_stated.salary.total, 'total_is_lower_bound' in withQuery.not_stated.salary], [1, 2, false]);
  assert.equal((await filter(service, { salary: pay, query: 'LAYWORD blank' })).not_stated.salary.total, 1, 'blank has the word');
  assert.equal((await filter(service, { salary: pay, query: 'LAYWORD', company: 'セルミナ' })).not_stated.salary.total, 1, 'with a keyword the company narrows the count as well: unseen');
  assert.equal((await filter(service, { salary: pay, query: 'LAYWORD', sources: ['workday'] })).not_stated.salary.total, 1, 'and the sources: blank');
  assert.equal((await filter(service, { salary: pay, query: 'ぬるぽぬるぽ' })).not_stated.salary.total, 0);
  // the list is not what is counted: a short page and a long one count the same
  assert.equal((await filter(service, { salary: pay, limit: 1 })).not_stated.salary.total, 2);
  // search_jobs and match_resume do not carry the count (it costs a second pass over the candidates); their descriptions say what a salary condition leaves out
  assert.ok(!('not_stated' in json(await call(service, 'search_jobs', { query: 'LAYWORD', filter: { salary: pay } }))));
  assert.ok(!('not_stated' in json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', filter: { salary: pay } }))));
});

// the postings of the file above that state something for each field, worked out from LAYER4 by hand (blank and unseen state nothing: blank was looked at, unseen was not)
const STATES = {
  location: ['day', 'osaka-full', 'restricted', 'tokyo-hybrid', 'wide'],
  japanese: ['osaka-full', 'tokyo-hybrid'],
  english: ['osaka-full', 'tokyo-hybrid', 'wide'],
  remote: ['osaka-full', 'restricted', 'tokyo-hybrid', 'wide'],
  visa: ['osaka-full', 'wide'],
  overtime: ['day', 'osaka-full', 'tokyo-hybrid'],
  engagement: ['osaka-full', 'tokyo-hybrid', 'wide'],
};
const ASKS = {
  location: '東京', japanese: ['required', 'either', 'not_required'], english: ['required', 'either', 'not_required'], remote: ['full', 'hybrid', 'onsite'], visa: true, overtime: { max_hours: 100 }, engagement: ['in_house', 'client_site', 'client_project'],
};
const places = { // the prefectures: 東京都 for three, 大阪府, one overseas (names none, and is not one that states nothing), one nationwide (names none), and unseen, which nobody looked at
  [URL_OF('tokyo-hybrid')]: { prefectures: ['東京都'] }, [URL_OF('osaka-full')]: { prefectures: ['大阪府'] }, [URL_OF('wide')]: { prefectures: ['東京都'] }, [URL_OF('restricted')]: { prefectures: ['東京都'] },
  [URL_OF('day')]: { prefectures: [], scope: ['overseas'] }, [URL_OF('blank')]: { prefectures: [], scope: ['nationwide'] },
};
const companyTags = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', null], [SELMINA]: ['unknown', null] }; // KVX has no tag

t('filter_jobs: not_stated counts, for every condition on a field that a posting may leave unstated, the postings that match every other condition but state nothing for it; with the flag the total is the matches and that count', async () => {
  const service = await open({ db: await layerDb({ places, companyTags }, 'not-stated') });
  const unstatedOf = (field) => SERVED.filter((name) => !STATES[field].includes(name)).sort();
  // these let the postings that state nothing through by default (a requirement that is not stated is a fact to report): the strict reading is include_unstated: false. Japanese asking not_required (ASKS.japanese has it) and visa do not (the owner's rule)
  const byDefault = { japanese: ['required', 'either'], english: ASKS.english };
  for (const [field, asked] of Object.entries(ASKS)) {
    const alone = await filter(service, { [field]: asked, limit: 25, ...(field === 'english' ? { include_unstated: false } : {}) });
    assert.deepEqual(Object.keys(alone.not_stated).sort(), [field, 'hint'].sort(), `${field}: its own entry and the hint`);
    assert.deepEqual(alone.not_stated[field], { total: unstatedOf(field).length }, `${field}: the postings that state nothing for it: ${unstatedOf(field).join(', ')}`);
    const flagged = await filter(service, { [field]: asked, include_unstated: true, limit: 25 });
    assert.deepEqual(names(flagged).filter((name) => !names(alone).includes(name)), unstatedOf(field), `${field}: with the flag the postings that are counted are the ones that come in`);
    assert.equal(flagged.total, alone.total + alone.not_stated[field].total, `${field}: the total of the flag is the matches and the count`);
    assert.ok(!('not_stated' in flagged), `${field}: with the flag nothing is left out`);
  }
  // For these the default is the lenient reading, so the postings that are counted are in the total already, and the entry says so (included: true)
  for (const [field, asked] of Object.entries(byDefault)) {
    const lenient = await filter(service, { [field]: asked, limit: 25 });
    const strict = await filter(service, { [field]: asked, include_unstated: false, limit: 25 });
    const flagged = await filter(service, { [field]: asked, include_unstated: true, limit: 25 });
    assert.deepEqual(names(lenient), names(flagged), `${field}: the default is what include_unstated: true gives`);
    assert.equal(lenient.total, strict.total + unstatedOf(field).length, `${field}: the strict matches and the postings that state nothing`);
    assert.deepEqual(lenient.not_stated[field], { total: unstatedOf(field).length, included: true }, `${field}: counted as before, and said to be in the total already`);
    assert.match(lenient.not_stated.hint, /included: true/, `${field}: the hint says what that means`);
    assert.doesNotMatch(lenient.not_stated.hint, /include_unstated: true lists them too/, `${field}: and does not say that the flag would add them`);
    assert.ok(!('included' in strict.not_stated[field]), `${field}: the strict reading leaves them out: the ordinary count`);
    assert.ok(!('not_stated' in flagged), `${field}: with true nothing is left out`);
  }
  // Visa, and japanese when it asks not_required, are the strict reading by default (the owner's rule): the postings that are counted are left out, the entry is the ordinary count (no included: true), and the hint says that the flag would add them
  for (const [field, asked] of [['visa', true], ['japanese', ['not_required']], ['japanese', ASKS.japanese]]) {
    const byDefaultCall = await filter(service, { [field]: asked, limit: 25 });
    const strict = await filter(service, { [field]: asked, include_unstated: false, limit: 25 });
    assert.deepEqual(names(byDefaultCall), names(strict), `${field} ${JSON.stringify(asked)}: the default is the strict reading`);
    assert.deepEqual(byDefaultCall.not_stated[field], { total: unstatedOf(field).length }, `${field}: the ordinary count: none of them is in the total`);
    assert.doesNotMatch(byDefaultCall.not_stated.hint, /included: true/, `${field}: the hint is the ordinary one`);
    assert.match(byDefaultCall.not_stated.hint, /include_unstated: true lists them too/, `${field}: it says that the flag would add them`);
  }
  // the others narrow what is counted: a posting must match every other condition
  const two = await filter(service, { remote: ['hybrid'], japanese: ['required'] });
  assert.deepEqual([two.total, names(two)], [2, ['restricted', 'tokyo-hybrid']], 'hybrid, and Japanese required or not stated');
  assert.deepEqual(two.not_stated, { remote: { total: 3 }, japanese: { total: 1, included: true }, hint: two.not_stated.hint }, 'remote: blank, day and unseen state no remote work and pass the lenient Japanese; japanese: restricted is hybrid and states no Japanese, and is in the total');
  const strictTwo = await filter(service, { remote: ['hybrid'], japanese: ['required'], include_unstated: false });
  assert.deepEqual(strictTwo.not_stated, { remote: { total: 0 }, japanese: { total: 1 }, hint: strictTwo.not_stated.hint }, 'strict: restricted is hybrid and states no Japanese; no posting that requires Japanese states no remote work');
  // the places, the types of the companies and the employment types are fields too
  const tokyo = await filter(service, { prefecture: ['東京'], limit: 25 });
  assert.deepEqual([tokyo.total, names(tokyo)], [3, ['restricted', 'tokyo-hybrid', 'wide']]);
  assert.equal(tokyo.not_stated.prefecture.total, 2, 'blank is nationwide and names none, unseen was not looked at; day is overseas, and that is stated');
  assert.equal((await filter(service, { prefecture: ['東京'], include_unstated: true })).total, 5);
  const product = await filter(service, { company_type: ['product'], limit: 25 });
  assert.deepEqual([product.total, names(product)], [2, ['blank', 'wide']]);
  assert.equal(product.not_stated.company_type.total, 3, 'Selmina is tagged unknown and KVX has no tag: day, unseen and restricted');
  assert.equal((await filter(service, { company_type: ['product'], include_unstated: true })).total, 5);
  // unknown asked for by name: the companies tagged unknown match, and only the company with no tag is left out for stating nothing (review of slices 4 to 6)
  const unknown = await filter(service, { company_type: ['unknown'], limit: 25 });
  assert.deepEqual([unknown.total, names(unknown)], [2, ['day', 'unseen']], 'Selmina is tagged unknown');
  assert.equal(unknown.not_stated.company_type.total, 1, 'restricted, of KVX, which has no tag; not the two of Selmina, which are in the total');
  assert.equal((await filter(service, { company_type: ['unknown'], include_unstated: true })).total, unknown.total + unknown.not_stated.company_type.total, 'the flag adds exactly what is counted');
  const regular = await filter(service, { employment: ['regular'], limit: 25 });
  assert.deepEqual([regular.total, regular.not_stated.employment.total], [4, 1], 'blank does not say what it offers');
  assert.equal((await filter(service, { employment: ['regular'], include_unstated: true })).total, 5);
  // conditions that never leave a posting out for stating nothing have no entry: the years (a posting that states none passes), what is excluded, new graduates
  const none = await filter(service, { experience: { max_years: 3 }, exclude_company_type: ['staffing'] });
  assert.ok(!('not_stated' in none));
  assert.deepEqual(Object.keys((await filter(service, { remote: ['full'], experience: { max_years: 3 }, exclude_company_type: ['staffing'] })).not_stated).sort(), ['hint', 'remote']);
  // only filter_jobs counts: search_jobs and match_resume carry no count (it costs a pass over the candidates for each condition)
  assert.ok(!('not_stated' in json(await call(service, 'search_jobs', { query: 'LAYWORD', filter: { remote: ['full'] } }))));
  assert.ok(!('not_stated' in json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', filter: { remote: ['full'] } }))));
  // with a keyword the count is of the candidates of the search; a company, sources and the other conditions narrow it as they narrow the total
  const withQuery = await filter(service, { japanese: ['required'], query: 'LAYWORD' });
  assert.deepEqual([withQuery.total, withQuery.not_stated.japanese.total], [6, 5], 'the matches and the five that state nothing, which are in the total');
  assert.equal((await filter(service, { japanese: ['required'], query: 'LAYWORD', include_unstated: false })).total, 1);
  assert.equal((await filter(service, { japanese: ['required'], query: 'LAYWORD', company: 'セルミナ' })).not_stated.japanese.total, 2, 'day and unseen');
  assert.equal((await filter(service, { japanese: ['required'], limit: 0 })).not_stated.japanese.total, 5, 'a count with no list counts the same');
  // the hint is one text, however many conditions
  assert.match(two.not_stated.hint, /for each condition named here[^.]*match every other condition but state nothing for it/);
  assert.match(two.not_stated.hint, /never-processed ones included/);
  assert.match(two.not_stated.hint, /include_unstated: true lists them too, and also lets through postings that state nothing for the other conditions \(no place, no employment type\), so its total can be larger than the results plus these counts/);
  assert.match(two.not_stated.hint, /english, and japanese unless it asks not_required, let such postings through by default \(included: true\)[^.]*in the total and the results already[^.]*include_unstated: false leaves them out/);
  // a count of nothing has no hint
  assert.deepEqual((await filter(service, { remote: ['hybrid'], japanese: ['required'], limit: 25, company: '架空' })).not_stated, { remote: { total: 0 }, japanese: { total: 0, included: true } });
});

t('the counts of what a call leaves out (not_stated) come from one pass over the file: several sets of conditions are counted together and give what each gives counted by itself, for any company, sources and mode (review of slices 4 to 6: nine conditions took 1.98 s as nine counts)', async () => {
  const { openStore } = await import('./store.mjs');
  const { resolveConfig } = await import('./config.mjs');
  const { conditionsOf } = await import('./fields.mjs');
  const path = await layerDb({ places, companyTags }, 'count-each');
  const wanted = { remote: ['hybrid', 'full'], salary: { at_least: 300000, period: 'month' }, japanese: ['required', 'either'], prefecture: ['東京'], company_type: ['product', 'unknown'], location: '東京' };
  const setsOf = (hidePartTimeOnly) => [
    ...Object.keys(wanted).map((notStating) => conditionsOf({ hidePartTimeOnly, filter: wanted, notStating })),
    conditionsOf({ hidePartTimeOnly, employment: ['regular'], filter: wanted, notStating: 'employment' }),
    conditionsOf({ hidePartTimeOnly, filter: wanted }), // the call itself
    conditionsOf({ hidePartTimeOnly }), // no condition at all
  ];
  for (const settings of [{}, { aiRestricted: 'exclude' }, { partTimeOnly: 'show' }]) {
    const store = await openStore(resolveConfig({ db: path, ...settings }), {}, () => {});
    try {
      const sets = setsOf(store.fields.available && resolveConfig({ db: path, ...settings }).hidesPartTimeOnly);
      for (const call of [{}, { companyIds: [SELMINA] }, { companyIds: [PEVLO, TORUMI] }, { sources: ['workday'] }, { companyIds: [SELMINA], sources: ['engage'] }]) {
        const together = store.countEach(call, sets);
        const apart = sets.map((conditions) => store.filtered({ ...call, conditions }).count());
        assert.deepEqual(together, apart, `${JSON.stringify(settings)} ${JSON.stringify(call)}`);
        assert.equal(together.length, sets.length);
      }
      assert.deepEqual(store.countEach({}, []), [], 'no sets, no pass');
      assert.ok(setsOf(false).map((set) => store.countEach({}, [set])[0]).every((n, i) => n === store.filtered({ conditions: setsOf(false)[i] }).count()), 'one set at a time as well');
    } finally { store.close(); }
  }
});

t('the postings that state no salary are counted as the total counts: what the mode hides is not there, the keyword bound applies, and a count that stopped at the bound says so', async () => {
  const noPay = [POSTING(PEVLO, 'np-normal', 'hrmos'), POSTING(PEVLO, 'np-paid', 'hrmos'), POSTING(TORUMI, 'np-restricted', 'workday', { ai_restricted: 1 }), POSTING(ACME, 'np-parttime', 'html')];
  const { path } = await makeFixtureDb(join(tmp.dir, 'nopay'), {
    jobs: noPay,
    fields: { [URL_OF('np-normal')]: ['regular'], [URL_OF('np-paid')]: ['regular'], [URL_OF('np-restricted')]: ['regular'], [URL_OF('np-parttime')]: ['part_time'] },
    layer4: { [URL_OF('np-normal')]: {}, [URL_OF('np-paid')]: { salary_min_jpy: 500000, salary_period: 'month' }, [URL_OF('np-restricted')]: {}, [URL_OF('np-parttime')]: {} },
  });
  const pay = { salary: { at_least: 400000, period: 'month' } };
  const count = async (settings, args = pay) => (await filter(await open({ db: path, ...settings }), args)).not_stated?.salary?.total;
  assert.equal(await count({}), 2, 'the restricted posting is served by default; the part-time-only one is hidden by default');
  assert.equal(await count({ aiRestricted: 'exclude' }), 1, 'public mode: the restricted posting is not counted');
  assert.equal(await count({ partTimeOnly: 'show' }), 3, 'where the operator serves part-time-only postings they are counted');
  assert.equal(await count({ aiRestricted: 'exclude', partTimeOnly: 'show' }), 2);
  assert.equal(await count({ aiRestricted: 'exclude' }, { ...pay, query: 'LAYWORD' }), 1, 'a keyword total never counts what the mode hides, and neither does this');
  // the count of a keyword search is bounded like the total: the postings it read, then it says so
  const layerPath = await layerDb();
  const small = await open({ db: layerPath }, { tuning: { maxExamined: 1 } });
  const bounded = await filter(small, { salary: { at_least: 400000, period: 'month' }, query: 'LAYWORD' });
  assert.equal(bounded.total, 1);
  assert.ok(!('total_is_lower_bound' in bounded), 'the total is exact: one posting matched');
  assert.deepEqual(bounded.not_stated, { salary: { total: 1, total_is_lower_bound: true }, hint: bounded.not_stated.hint }, 'two postings state no pay, one was counted before the bound');
  const roomy = await filter(await open({ db: layerPath }), { salary: { at_least: 400000, period: 'month' }, query: 'LAYWORD' });
  assert.ok(!('total_is_lower_bound' in roomy.not_stated.salary));
  // without a keyword the count is the database's: exact however small the budget of reads
  assert.equal((await filter(small, { salary: { at_least: 400000, period: 'month' } })).not_stated.salary.total, 2);
});

t('the descriptions say what the two rules do: an experience condition lets through the postings that state no years and the results say which; a salary condition leaves out the postings that state no salary, filter_jobs counts them, and include_unstated: true lists them', async () => {
  const service = await open({ db: await layerDb() });
  const shape = service.tools.filter_jobs.inputSchema.shape;
  assert.match(shape.experience.description, /A posting that states no years passes/);
  assert.match(text(await call(service, 'job_search_guide', { topic: 'directions' })), /except english, and japanese unless it asks not_required: what an employer asks of an applicant is a fact to show, so those let the postings that state nothing through/, 'the reason for the two that pass by default is the guide\'s');
  assert.match(shape.experience.description, /include_unstated changes nothing/);
  assert.match(shape.experience.description, /extracted\.experience_years[^.]*experience_not_stated: true[^.]*tell the user/);
  assert.match(shape.experience.description, /a gap in years is a fact to report, never a reason to drop a posting/, 'and the guidance about the number is the same one');
  assert.match(shape.salary.description, /A posting that states no salary is left out \(not_stated\.salary counts them; include_unstated: true lists them\)/);
  assert.doesNotMatch(shape.include_unstated.description, /always passes/, 'the argument of the years says it: the posting that states no years passes (it is not said twice)');
  assert.match(shape.include_unstated.description, /not processed[^.]*not_extracted/i, 'and what it said before');
  assert.match(shape.include_unstated.description, /Default: only those that state it and match; experience and english let through those that state nothing, and so does japanese unless it asks not_required; false: not english and japanese either/, 'the default of the two, and how to turn it off');
  assert.equal(shape.visa.description, 'true: postings that say they sponsor a visa (not those that say they do not or say nothing)', 'the visa condition does not let the postings that say nothing through');
  const description = service.tools.filter_jobs.description;
  assert.match(description, /A condition matches only postings that state the field \(not experience or english, nor japanese unless it asks not_required: a posting that states nothing passes those\); include_unstated: true lets the others through/);
  assert.match(description, /The answer's not_stated counts, for each condition on a field that a posting may leave unstated[^.]*every other condition but state nothing for it\./);
  const filterText = service.tools.search_jobs.inputSchema.shape.filter.description; // said once, where the filter is first met; the other tools point to filter_jobs
  assert.match(filterText, /A salary condition leaves out postings that state no salary \(include_unstated: true lets them through\)/);
  assert.match(filterText, /one on experience lets through postings that state no years/);
  for (const tool of ['match_resume', 'similar_jobs', 'search_by_meaning']) assert.match(service.tools[tool].inputSchema.shape.filter.description, /^The conditions of filter_jobs, as an object\. /, tool);
  assert.match(service.tools.search_jobs.description, /experience_not_stated: true \(processed, no years stated\)/);
  assert.match(service.tools.get_job.description, /Returns the fields of a result of search_jobs/, 'experience_not_stated is a field of a result: said once, in search_jobs');
  assert.doesNotMatch(service.tools.get_job.description, /experience_not_stated/);
  assert.match(service.tools.match_resume.description, /each as in search_jobs/, 'match_resume lists them as search_jobs does');
  // a file without the column of experience has nothing to say about it, and the salary note stays
  const older = Object.fromEntries(Object.entries(LAYER4).map(([url, columns]) => [url, Object.fromEntries(Object.entries(columns).filter(([name]) => !['required_experience_years', 'engagement'].includes(name)))]));
  const { path } = await makeFixtureDb(join(tmp.dir, 'older-descriptions'), { jobs: POSTINGS, fields: TYPES, layer4: older });
  const before = await open({ db: path });
  for (const tool of ['search_jobs', 'get_job', 'filter_jobs', 'match_resume']) assert.doesNotMatch(before.tools[tool].description, /experience_not_stated/, tool);
  assert.doesNotMatch(before.tools.search_jobs.inputSchema.shape.filter.description, /experience/);
  assert.match(before.tools.search_jobs.inputSchema.shape.filter.description, /A salary condition leaves out postings that state no salary/);
  assert.doesNotMatch(before.tools.filter_jobs.description, /experience is the exception/);
  assert.doesNotMatch(before.tools.filter_jobs.inputSchema.shape.include_unstated.description, /experience/);
});

t('the count of postings that state no salary never counts a posting that the mode hides now, also when the search index, made before, still lists it: restricted since, or part-time only since', async () => {
  const path = await layerDb();
  const pub = await open({ db: path, aiRestricted: 'exclude' });
  const pay = { salary: { at_least: 400000, period: 'month' } };
  assert.equal((await filter(pub, { ...pay, query: 'LAYWORD' })).not_stated.salary.total, 2, 'blank and unseen state no pay');
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE jobs SET ai_restricted = 1 WHERE final_url = ?').run(URL_OF('blank'));
  rw.prepare(`UPDATE job_fields SET part_time_only = 1, employment_types = '["part_time"]' WHERE final_url = ?`).run(URL_OF('unseen'));
  rw.close();
  assert.equal((await filter(pub, { ...pay, query: 'LAYWORD' })).not_stated.salary.total, 0, 'both are hidden now');
  assert.equal((await filter(pub, pay)).not_stated.salary.total, 0, 'and the count without a keyword agrees');
});

t('engagement: who the work is done for, as the posting states it; a set of in_house, client_site, client_project; include_unstated adds those that state nothing; shown in extracted', async () => {
  const service = await open({ db: await layerDb() });
  const asked = async (args) => names(await filter(service, args));
  assert.deepEqual(await asked({ engagement: ['in_house'] }), ['tokyo-hybrid']);
  assert.deepEqual(await asked({ engagement: ['client_site', 'client_project'] }), ['osaka-full', 'wide']);
  assert.deepEqual(await asked({ engagement: ['in_house'], include_unstated: true }), ['blank', 'day', 'restricted', 'tokyo-hybrid', 'unseen'], 'unspecified, not extracted and not looked at say nothing; client_site and client_project state something else');
  assert.deepEqual(names(json(await call(service, 'search_jobs', { query: 'LAYWORD', filter: { engagement: ['client_site'] } }))), ['osaka-full']);
  assert.deepEqual(names(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25, filter: { engagement: ['in_house', 'client_project'] } }))), ['tokyo-hybrid', 'wide']);
  assert.equal((await filter(service, { engagement: ['in_house'] })).results[0].extracted.engagement, 'in_house');
  assert.equal(json(await call(service, 'get_job', { id: idOf('wide') })).extracted.engagement, 'client_project');
  assert.ok(!('engagement' in (json(await call(service, 'get_job', { id: idOf('day') })).extracted ?? {})), "'unspecified' is not shown");
  for (const bad of [[], ['unspecified'], ['in_house', 'x'], 'in_house', ['IN_HOUSE'], [''], ['in_house', 'in_house', 'client_site', 'client_project']]) {
    assert.equal((await service.tools.filter_jobs.handler({ engagement: bad })).isError, true, JSON.stringify(bad));
    assert.equal((await service.tools.search_jobs.handler({ query: 'LAYWORD', filter: { engagement: bad } })).isError, true);
  }
  const description = service.tools.filter_jobs.inputSchema.shape.engagement.description;
  assert.match(description, /explicit statements only/);
  assert.match(description, /accuracy (is )?not measured yet/);
  assert.match(description, /in_house[^;]*own product or service/);
  assert.match(description, /client_site[^;]*(SES|客先常駐)/);
  assert.match(description, /client_project[^;]*(受託|SI)/);
  assert.match(description, /stated by the posting/);
});

t('a file made before the columns of experience and engagement was added is served all the same: the two conditions are left out of every tool, and the rest works', async () => {
  const older = Object.fromEntries(Object.entries(LAYER4).map(([url, columns]) => [url, Object.fromEntries(Object.entries(columns).filter(([name]) => !['required_experience_years', 'engagement'].includes(name)))]));
  const { path } = await makeFixtureDb(join(tmp.dir, 'older'), { jobs: POSTINGS, fields: TYPES, layer4: older });
  const logs = [];
  const service = await open({ db: path }, { log: (m) => logs.push(m) });
  assert.match(logs.join('\n'), /extracted fields: from job_fields/, 'the extracted fields are there');
  const shape = service.tools.filter_jobs.inputSchema.shape;
  assert.equal(shape.experience, undefined);
  assert.equal(shape.engagement, undefined);
  assert.ok(shape.remote && shape.salary, 'the others are');
  assert.deepEqual(names(await filter(service, { remote: ['hybrid'] })), ['restricted', 'tokyo-hybrid']);
  for (const args of [{ experience: { max_years: 3 } }, { engagement: ['in_house'] }]) {
    assert.equal((await service.tools.filter_jobs.handler(args)).isError, true);
    const r = await service.tools.search_jobs.handler({ query: 'LAYWORD', filter: args });
    assert.equal(r.isError, true);
    assert.match(text(r), /Unrecognized key/);
  }
  assert.ok(!('experience_years' in json(await call(service, 'get_job', { id: idOf('osaka-full') })).extracted));
  assert.ok(!JSON.stringify(await filter(service, {})).includes('experience_not_stated'), 'a file without the column cannot say whether the years were stated');
  assert.ok(!JSON.stringify(json(await call(service, 'get_job', { id: idOf('day') }))).includes('experience_not_stated'));
});

t('search_jobs and match_resume show the extracted fields of a result as filter_jobs does: compact, only those that are stated, none for a posting nobody looked at', async () => {
  const service = await open({ db: await layerDb() });
  const wanted = Object.fromEntries((await filter(service, {})).results.map((r) => [r.url, r.extracted]));
  assert.ok(wanted[URL_OF('tokyo-hybrid')] && wanted[URL_OF('osaka-full')], 'the same postings have them in filter_jobs');
  const search = json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25 }));
  const match = json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25 }));
  for (const found of [search, match]) {
    assert.equal(found.results.length, SERVED.length);
    for (const result of found.results) assert.deepEqual(result.extracted, wanted[result.url], result.url);
    const one = found.results.find((r) => r.url === URL_OF('tokyo-hybrid'));
    assert.equal(one.extracted.salary.min, 300000);
    assert.ok(!('machine_extracted' in one.extracted), 'the flag is get_job\'s');
    assert.ok(!('extracted' in found.results.find((r) => r.url === URL_OF('unseen'))));
  }
  assert.deepEqual(Object.keys(search.results.find((r) => r.url === URL_OF('osaka-full'))), ['id', 'title', 'company', 'location', 'employment', 'fetched', 'url', 'extracted', 'snippet']);
  assert.match(service.tools.search_jobs.description, /extracted/);
  assert.match(service.tools.match_resume.description, /each as in search_jobs/);
});

t('a posting the extraction never processed is marked not_extracted, which tells it from a processed one whose page states nothing: in the results of every tool and in get_job', async () => {
  const service = await open({ db: await layerDb() });
  const byName = (found) => Object.fromEntries(found.results.map((r) => [r.url.replace('https://layer4.example/', ''), r]));
  const lists = {
    filter_jobs: byName(await filter(service, {})),
    search_jobs: byName(json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25 }))),
    match_resume: byName(json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybridの募集です。\n', limit: 25 }))),
  };
  for (const [tool, all] of Object.entries(lists)) {
    assert.equal(all.unseen.not_extracted, true, `${tool}: nobody looked at it`);
    assert.ok(!('extracted' in all.unseen), `${tool}: and there is nothing to show`);
    assert.ok(!('not_extracted' in all.blank) && !('extracted' in all.blank), `${tool}: processed and the page states nothing: neither key`);
    assert.ok(!('not_extracted' in all['tokyo-hybrid']) && all['tokyo-hybrid'].extracted, `${tool}: processed, with what it states`);
    assert.ok(Object.values(all).filter((r) => r.not_extracted).length === 1, `${tool}: only the posting nobody looked at`);
  }
  const read = async (name) => json(await call(service, 'get_job', { id: idOf(name) }));
  assert.equal((await read('unseen')).not_extracted, true);
  assert.ok(!('extracted' in await read('unseen')));
  const blank = await read('blank');
  assert.ok(!('not_extracted' in blank) && !('extracted' in blank));
  const stated = await read('tokyo-hybrid');
  assert.ok(!('not_extracted' in stated) && stated.extracted.machine_extracted === true);
  // a condition with include_unstated lets the unprocessed posting through, and it comes marked
  const lenient = byName(await filter(service, { remote: ['full'], include_unstated: true }));
  assert.equal(lenient.unseen.not_extracted, true, 'include_unstated: a posting nobody processed is a candidate, marked as one to read');
  assert.ok(!('not_extracted' in lenient.blank), 'and one that was processed and states nothing is not marked');
  assert.ok(!('unseen' in byName(await filter(service, { remote: ['full'] }))), 'without the flag it is not there');
  // the descriptions say what the mark means and what to do about it, and what include_unstated does with such postings
  for (const tool of ['filter_jobs', 'search_jobs', 'get_job']) assert.match(service.tools[tool].description, /not_extracted: true/, tool);
  assert.match(service.tools.match_resume.description, /each as in search_jobs/, 'match_resume lists them as search_jobs does');
  assert.match(service.tools.filter_jobs.description, /never processed[^.]*not one that states nothing/i);
  assert.match(service.tools.filter_jobs.description, /read it with get_job before saying what it offers/i);
  assert.match(service.tools.filter_jobs.inputSchema.shape.include_unstated.description, /not processed[^;]*not_extracted/i, 'unprocessed postings are included under include_unstated, and the description says so');
});

t('a file without the provenance column marks the postings nobody processed by their enum columns, and a file without the extracted fields marks nothing', async () => {
  const { path } = await makeFixtureDb(join(tmp.dir, 'no-llm-at'), { jobs: POSTINGS, fields: TYPES, layer4: LAYER4 });
  const rw = new DatabaseSync(path);
  rw.exec('ALTER TABLE job_fields DROP COLUMN llm_at');
  rw.close();
  const service = await open({ db: path });
  const found = await filter(service, {});
  const flagged = found.results.filter((r) => r.not_extracted).map((r) => r.url.replace('https://layer4.example/', ''));
  assert.deepEqual(flagged, ['unseen'], 'by salary_period, which a processed posting always has (unspecified where the page says nothing)');
  assert.deepEqual(found.results.filter((r) => r.experience_not_stated).map((r) => r.url.replace('https://layer4.example/', '')).sort(), ['blank', 'day'], 'and the years that are not stated are marked on the processed postings only');
  assert.match(service.tools.filter_jobs.description, /\(6 of the 7 postings served/, 'and the count is the same');
  const bare = await makeFixtureDb(join(tmp.dir, 'bare-flag'), { jobs: POSTINGS, fields: TYPES });
  const none = await open({ db: bare.path });
  assert.ok((await filter(none, {})).results.every((r) => !('not_extracted' in r)), 'no extracted fields in the file: not processed is the state of every posting, which is no news');
  assert.ok(!('not_extracted' in json(await call(none, 'get_job', { id: idOf('unseen') }))));
  assert.doesNotMatch(none.tools.search_jobs.description, /not_extracted/);
});

t('the average overtime a posting states is shown as extracted.average_overtime_hours in every tool, next to the fixed overtime and not instead of it; a posting nobody processed shows none, and a file made before the column has no such key', async () => {
  const layer4 = {
    ...LAYER4,
    [URL_OF('tokyo-hybrid')]: { ...LAYER4[URL_OF('tokyo-hybrid')], monthly_overtime_hours: 12 }, // fixed overtime 30 as well: the pay includes 30 hours, the posting says 12 are worked
    [URL_OF('osaka-full')]: { ...LAYER4[URL_OF('osaka-full')], monthly_overtime_hours: 0 }, // 残業なし
    [URL_OF('blank')]: { monthly_overtime_hours: 20 }, // processed, and this is all it states
  };
  const path = (await makeFixtureDb(join(tmp.dir, 'overtime'), { jobs: POSTINGS, fields: TYPES, layer4 })).path;
  // the rules of the operator's pipeline read the text of every posting, the extraction fewer: this one has a figure and was never processed
  const rw = new DatabaseSync(path);
  rw.prepare('UPDATE job_fields SET monthly_overtime_hours = 7 WHERE final_url = ?').run(URL_OF('unseen'));
  rw.close();
  const lines = [];
  const service = await open({ db: path }, { log: (m) => lines.push(m) });
  assert.ok(!lines.some((m) => /monthly_overtime_hours/.test(m)), 'a file that has the column says nothing about it');
  const all = await filter(service);
  const by = (found, name) => found.results.find((r) => r.url === URL_OF(name));
  assert.deepEqual(by(all, 'tokyo-hybrid').extracted, { location: '東京都港区', salary: { min: 300000, max: 500000, period: 'month' }, overtime_hours: 30, average_overtime_hours: 12, japanese: 'required (business)', english: 'not_required', remote: 'hybrid', office_days: 3, experience_years: 3, engagement: 'in_house' });
  assert.deepEqual([by(all, 'osaka-full').extracted.overtime_hours, by(all, 'osaka-full').extracted.average_overtime_hours], [0, 0], '0 is a statement: none');
  assert.deepEqual(by(all, 'blank').extracted, { average_overtime_hours: 20 });
  assert.ok(!('extracted' in by(all, 'unseen')) && by(all, 'unseen').not_extracted === true, 'never processed: its figure is not shown, which would contradict the mark');
  assert.ok(!('average_overtime_hours' in (by(all, 'wide').extracted ?? {})), 'a posting that states none has no key');
  // the same fields in the other tools
  const searched = json(await call(service, 'search_jobs', { query: 'LAYWORD', limit: 25 }));
  assert.equal(by(searched, 'tokyo-hybrid').extracted.average_overtime_hours, 12);
  assert.ok(!('extracted' in by(searched, 'unseen')));
  const matched = json(await call(service, 'match_resume', { resume: 'LAYWORD tokyo-hybrid', limit: 25 }));
  assert.equal(by(matched, 'tokyo-hybrid').extracted.average_overtime_hours, 12);
  const full = json(await call(service, 'get_job', { id: idOf('tokyo-hybrid') }));
  assert.deepEqual([full.extracted.machine_extracted, full.extracted.overtime_hours, full.extracted.average_overtime_hours], [true, 30, 12]);
  assert.ok(!('extracted' in json(await call(service, 'get_job', { id: idOf('unseen') }))), 'get_job as well');
  // the description names it where it names the extracted fields, and says how it differs from the fixed overtime
  assert.match(service.tools.filter_jobs.description, /average_overtime_hours[^.]*states[^.]*apart from overtime_hours/i);
  // a file made before the column existed (the fixture has none unless a posting gives a value) is served as before
  const oldLines = [];
  const before = await open({ db: await layerDb({}, 'overtime-before') }, { log: (m) => oldLines.push(m) });
  assert.ok(oldLines.some((m) => /^extracted fields: this file was made before the column monthly_overtime_hours existed, so average_overtime_hours is left out of the results\. Make the column with the field build \(a step of the operator's pipeline\) on \S+$/.test(m)), oldLines.join('\n'));
  assert.ok(!/average_overtime_hours/.test(before.tools.filter_jobs.description), 'and the description does not tell of a field that is never there');
  const old = await filter(before);
  assert.ok(old.results.every((r) => !('average_overtime_hours' in (r.extracted ?? {}))));
  assert.deepEqual(Object.keys(by(old, 'tokyo-hybrid').extracted), ['location', 'salary', 'overtime_hours', 'japanese', 'english', 'remote', 'office_days', 'experience_years', 'engagement']);
});
