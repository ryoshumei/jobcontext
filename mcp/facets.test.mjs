// Run: node --test mcp/facets.test.mjs
// The facets of filter_jobs, at the tool-handler boundary (once without the search index and once with it): the spread of the postings that match the call, counted from one snapshot of the
// file that is held in memory, by prefecture, kind of company, band of pay, employment type, remote work, the period the pay is stated in, and what a posting states about overtime. The
// counts are checked twice: against a made-up file whose every posting is chosen by arithmetic (so that the expected spread is worked out here, not by the code under test), and against
// filter_jobs itself: the count of every value is the total that filter_jobs gives with that value as a condition, in every mode, with every kind of call. Also `collected` (the days between which the
// postings were fetched), the schema when the file lacks what a facet needs, and the pages of a list that carry the same facets.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { DatabaseSync, makeFixtureDb } from './testdb.mjs';

const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004', KVX = '0999000002003', ACME = '0999000002005';
const FACETS = ['prefecture', 'company_type', 'salary_band', 'employment', 'remote', 'pay_stated', 'overtime_stated'];
const url = (name) => `https://facets.example/${name}`;

// ---- the made-up file: 36 postings, each field of a posting chosen by n modulo a small number, and some that are not served by default -----------------------------------------------------
const COMPANY = [PEVLO, TORUMI, SELMINA, KVX, ACME];
const TAGS = { [PEVLO]: ['other_industry', null], [TORUMI]: ['product', null], [SELMINA]: ['staffing', null], [KVX]: ['unknown', null] }; // ACME has no tag
const TAG_OF = { [PEVLO]: 'other_industry', [TORUMI]: 'product', [SELMINA]: 'staffing', [KVX]: 'unknown' };
// the prefectures of the high word of the snapshot (the 32nd, 島根県, is the last bit of the first; 岡山県, 福岡県 and 沖縄県 are in the second)
const PLACES = [{ p: ['東京都'] }, { p: ['東京都', '沖縄県'] }, { p: ['大阪府', '島根県'] }, { p: ['東京都', '神奈川県', '岡山県'] }, { p: ['愛知県', '福岡県'] }, { p: [], s: ['nationwide'] }, { p: [], s: ['remote'] }, { p: [], s: ['overseas'] }, null]; // n % 9; null: nobody looked
const TYPES = [['regular'], ['regular'], ['contract'], ['regular', 'part_time'], [], ['dispatch']]; // n % 6; []: the page does not say
const REMOTE = ['full', 'hybrid', 'onsite', 'unspecified']; // n % 4
const PAY = [['month', 180000, 200000], ['month', 250000, null], ['month', 320000, 400000], ['year', 4500000, 6000000], ['year', 7000000, null], ['hour', 1500, 2000], ['day', 15000, null], null]; // n % 8
const UNPROCESSED = [11, 23, 35]; // the extraction never read them (but the rules that read the overtime did)
const RESTRICTED = [4, 17];
const fixedOf = (n) => (n % 5 === 0 ? 20 : n % 10 === 1 ? 0 : null);
const averageOf = (n) => (n % 3 === 0 ? (n % 2 ? 0 : 15) : null);
const fetchedOf = (n) => (RESTRICTED.includes(n) ? (n === 4 ? '2026-10-01T00:00:00.000Z' : '2026-10-10T09:00:00.000Z') : `2026-10-${String(8 + (n % 5)).padStart(2, '0')}T09:00:00.000Z`);
const SPECS = Array.from({ length: 36 }, (_, n) => ({
  n, name: `f${String(n).padStart(2, '0')}`, company: COMPANY[n % 5], place: PLACES[n % 9], types: TYPES[n % 6], processed: !UNPROCESSED.includes(n), remote: REMOTE[n % 4], pay: PAY[n % 8],
  fixed: fixedOf(n), average: averageOf(n), restricted: RESTRICTED.includes(n), fetched: fetchedOf(n), partTimeOnly: false,
}));
// two postings that offer part-time work and nothing else: hidden by default, and the latest fetched of all
const PART_TIME = [0, 1].map((k) => ({ n: 36 + k, name: `pt${k}`, company: ACME, place: PLACES[0], types: ['part_time'], processed: true, remote: 'onsite', pay: ['hour', 1200, null], fixed: null, average: null, restricted: false, fetched: '2026-10-15T09:00:00.000Z', partTimeOnly: true }));
const ALL = [...SPECS, ...PART_TIME];

const jobsOf = (specs) => specs.map((s) => [s.company, url(s.name), 'hrmos', `FACETWORD 求人${s.name}`, '東京都', null, null, `FACETWORD 募集${s.name}の仕事です。\n`, { ai_restricted: s.restricted ? 1 : 0, fetched_at: s.fetched }]);
const layer4Of = (s) => ({
  remote: s.remote, ...(s.pay ? { salary_period: s.pay[0], salary_min_jpy: s.pay[1], salary_max_jpy: s.pay[2] } : {}),
  ...(s.fixed !== null ? { fixed_overtime_hours: s.fixed } : {}), ...(s.average !== null ? { monthly_overtime_hours: s.average } : {}),
});
const placesOf = (s) => ({ prefectures: s.place.p, scope: s.place.s ?? [] });
async function factsDb(name, { specs = ALL, places = true, tags = true, layer4 = true } = {}) {
  const { path } = await makeFixtureDb(join(tmp.dir, name), {
    jobs: jobsOf(specs), withVectors: false,
    fields: Object.fromEntries(specs.map((s) => [url(s.name), s.types])),
    ...(layer4 ? { layer4: Object.fromEntries(specs.filter((s) => s.processed).map((s) => [url(s.name), layer4Of(s)])) } : {}),
    ...(places ? { places: Object.fromEntries(specs.filter((s) => s.place).map((s) => [url(s.name), placesOf(s)])) } : {}),
    ...(tags ? { companyTags: TAGS } : {}),
  });
  if (layer4) { // the rules that read the overtime ran over every text: the postings the extraction skipped have a figure too, which is not shown for them and not counted
    const rw = new DatabaseSync(path);
    for (const s of specs.filter((x) => !x.processed)) rw.prepare('UPDATE job_fields SET monthly_overtime_hours = 10 WHERE final_url = ?').run(url(s.name));
    rw.close();
  }
  return path;
}

// ---- what the spread should be, worked out from the table above: the postings that are served, and for each facet the count of each value ------------------------------------------------------
const bandOf = (period, figure) => {
  const edges = { month: [200000, 250000, 300000, 400000, 500000], year: [3000000, 4000000, 5000000, 6000000, 8000000, 10000000] }[period];
  const at = edges.findIndex((edge) => figure < edge);
  if (at === 0) return `under_${edges[0]}`;
  if (at === -1) return `${edges.at(-1)}_or_more`;
  return `${edges[at - 1]}-${edges[at] - 1}`;
};
const tally = (list) => list.reduce((out, key) => ({ ...out, [key]: (out[key] ?? 0) + 1 }), {});
function expected(served) {
  const placed = served.filter((s) => s.place);
  const overtimeKind = (s) => { const fixed = s.processed && s.fixed !== null, average = s.processed && s.average !== null; return fixed && average ? 'both' : fixed ? 'fixed_only' : average ? 'average_only' : 'not_stated'; };
  return {
    prefecture: tally([...placed.flatMap((s) => s.place.p), ...served.filter((s) => !s.place || (!s.place.p.length && !(s.place.s ?? []).includes('overseas'))).map(() => 'not_placed')]),
    company_type: tally(served.map((s) => TAG_OF[s.company] ?? 'not_tagged')),
    employment: tally(served.flatMap((s) => (s.types.length ? s.types : ['not_stated']))),
    remote: tally(served.map((s) => (s.processed && s.remote !== 'unspecified' ? s.remote : 'not_stated'))),
    pay_stated: tally(served.map((s) => (s.processed && s.pay ? s.pay[0] : 'not_stated'))),
    salary_band: Object.fromEntries(['month', 'year'].map((period) => [period, tally(served.filter((s) => s.processed && s.pay?.[0] === period).map((s) => bandOf(period, s.pay[1] ?? s.pay[2])))]).filter(([, bands]) => Object.keys(bands).length)),
    overtime_stated: tally(served.map(overtimeKind)),
  };
}
const byDefault = ALL.filter((s) => !s.partTimeOnly);
const publicMode = byDefault.filter((s) => !s.restricted);

const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 0, ...args }).then(json);
const facetsOf = async (service, args = {}) => (await filter(service, { facets: FACETS, ...args })).facets;
const sortKeys = (value) => (value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sortKeys(v)])) : value);

t('the facets of the postings that match: the spread by prefecture, company type, band of pay, employment type, remote work, period of the pay and overtime, as worked out from the table of the made-up file', async () => {
  assert.equal(byDefault.length, 36);
  const found = await filter(await open({ db: await factsDb('facets') }), { facets: FACETS });
  assert.equal(found.total, 36);
  assert.deepEqual(found.results, []);
  assert.deepEqual(Object.keys(found.facets), FACETS, 'in the order of the list of facets, whatever the order they were asked in');
  const want = expected(byDefault);
  for (const facet of FACETS) assert.deepEqual(sortKeys(found.facets[facet]), sortKeys(want[facet]), facet);
  assert.equal(found.facets_of, 'all 36 matches');
  assert.ok(!('facets_lower_bound' in found));
  // a few of the numbers by hand, as the table says them: five companies in turn (36 postings: 8 of the first, 7 of each of the others), and Tokyo is named when n % 9 is 0, 1 or 3 (4 postings each)
  assert.deepEqual([found.facets.company_type.product, found.facets.company_type.other_industry, found.facets.company_type.not_tagged], [7, 8, 7]);
  assert.equal(found.facets.prefecture['東京都'], 12);
  assert.equal(found.facets.pay_stated.not_stated, 4 + UNPROCESSED.filter((n) => n % 8 !== 7).length, 'n % 8 = 7 (n = 7, 15, 23, 31: four) states no pay, and so do the three that nobody processed, but 23 is both');
  assert.deepEqual(found.facets.overtime_stated, want.overtime_stated);
  assert.ok(want.overtime_stated.average_only > 0 && want.overtime_stated.fixed_only > 0 && want.overtime_stated.both > 0, 'the table has every kind of posting');
});

t('every count is the total that filter_jobs gives with that value as the condition: every value of every facet, for a list with no condition, with conditions, with a company, with a keyword, in public mode and where part-time-only postings are served', async () => {
  const path = await factsDb('facets-invariants');
  const modes = [['default', {}], ['public', { aiRestricted: 'exclude' }], ['part-time shown', { partTimeOnly: 'show' }]];
  const calls = [['no condition', {}], ['a company', { company: 'セルミナ' }], ['a keyword', { query: 'FACETWORD' }], ['employment', { employment: ['regular'] }], ['remote', { remote: ['hybrid', 'full'] }], ['a source', { sources: ['hrmos'] }], ['salary', { salary: { at_least: 1, period: 'month' } }]];
  // a facet is not checked against a call that has a condition of its own on the same field (the condition of the call would be replaced by the one of the check)
  const checked = new Set();
  for (const [modeName, settings] of modes) {
    const service = await open({ db: path, ...settings });
    for (const [callName, base] of calls) {
      const label = `${modeName}, ${callName}`;
      const found = await filter(service, { ...base, facets: FACETS });
      const f = found.facets;
      const total = async (args) => (await filter(service, { ...base, ...args })).total;
      assert.equal(found.facets_of, `all ${found.total} matches`, label);
      // the facets whose values are exclusive (a posting is in one of them) add up to the total, and the bands add up to the postings that state a pay per month or per year
      const sum = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0);
      for (const facet of ['company_type', 'remote', 'pay_stated', 'overtime_stated']) assert.equal(sum(f[facet]), found.total, `${label}: the values of ${facet} count every posting once`);
      for (const period of ['month', 'year']) assert.equal(sum(f.salary_band[period]), f.pay_stated[period] ?? 0, `${label}: the bands of ${period}`);
      if (!('employment' in base)) {
        for (const type of ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other']) assert.equal(f.employment[type] ?? 0, await total({ employment: [type] }), `${label}: employment ${type}`);
        assert.equal(f.employment.not_stated ?? 0, found.total - await total({ employment: ['regular', 'contract', 'part_time', 'dispatch', 'outsourcing', 'intern', 'other'] }), `${label}: employment not stated`);
        checked.add('employment');
      }
      if (!('remote' in base)) {
        for (const value of ['full', 'hybrid', 'onsite']) assert.equal(f.remote[value] ?? 0, await total({ remote: [value] }), `${label}: remote ${value}`);
        assert.equal(f.remote.not_stated ?? 0, found.total - await total({ remote: ['full', 'hybrid', 'onsite'] }), `${label}: remote not stated`);
        checked.add('remote');
      }
      if (!('salary' in base)) {
        const atLeast = (at_least, period) => total({ salary: [{ at_least, period }] });
        for (const period of ['month', 'year', 'day', 'hour']) assert.equal(f.pay_stated[period] ?? 0, await atLeast(1, period), `${label}: pay stated per ${period}`);
        assert.equal(f.pay_stated.not_stated ?? 0, found.total - await total({ salary: ['month', 'year', 'day', 'hour'].map((period) => ({ at_least: 1, period })) }), `${label}: pay not stated`);
        const edges = { month: [200000, 250000, 300000, 400000, 500000], year: [3000000, 4000000, 5000000, 6000000, 8000000, 10000000] };
        for (const [period, list] of Object.entries(edges)) {
          const reach = [1, ...list, Infinity];
          for (let i = 0; i < reach.length - 1; i++) {
            const band = i === 0 ? `under_${list[0]}` : i === list.length ? `${list.at(-1)}_or_more` : `${list[i - 1]}-${list[i] - 1}`;
            const above = reach[i + 1] === Infinity ? 0 : await atLeast(reach[i + 1], period);
            assert.equal(f.salary_band?.[period]?.[band] ?? 0, (await atLeast(reach[i], period)) - above, `${label}: ${period} ${band}`);
          }
        }
        checked.add('salary_band').add('pay_stated');
      }
      for (const tag of ['product', 'si_contract', 'staffing', 'other_industry', 'unknown']) assert.equal(f.company_type[tag] ?? 0, await total({ company_type: [tag] }), `${label}: ${tag}`);
      assert.equal(f.company_type.not_tagged ?? 0, await total({ exclude_company_type: ['product', 'si_contract', 'staffing', 'other_industry', 'unknown'] }), `${label}: companies without a tag`);
      for (const name of Object.keys(f.prefecture)) if (name !== 'not_placed') assert.equal(f.prefecture[name], await total({ prefecture: [name] }), `${label}: ${name}`);
      assert.equal((f.overtime_stated.fixed_only ?? 0) + (f.overtime_stated.both ?? 0), await total({ overtime: { max_hours: 100 } }), `${label}: fixed overtime`);
      if (!['employment', 'remote', 'salary'].some((field) => field in base)) { // include_unstated lets through every condition that has a posting that states nothing: only for a call with none of them is the difference the ones that name no prefecture
        const unplaced = (await total({ prefecture: ['東京都'], include_unstated: true })) - (await total({ prefecture: ['東京都'] }));
        assert.equal(f.prefecture.not_placed ?? 0, unplaced, `${label}: postings that name no prefecture`);
        checked.add('prefecture');
      }
      checked.add('company_type').add('overtime_stated');
    }
  }
  assert.deepEqual([...checked].sort(), [...FACETS].sort(), 'every facet was checked against filter_jobs');
});

t('the counts are those of the file as it is served: public mode leaves out the restricted postings, part-time-only ones are counted where they are served, and what is not served is in no count', async () => {
  const path = await factsDb('facets-modes');
  const want = (served) => sortKeys(expected(served));
  const asked = async (settings) => sortKeys(await facetsOf(await open({ db: path, ...settings })));
  assert.deepEqual(await asked({}), want(byDefault));
  assert.deepEqual(await asked({ aiRestricted: 'exclude' }), want(publicMode));
  assert.deepEqual(await asked({ partTimeOnly: 'show' }), want(ALL));
  assert.equal((await filter(await open({ db: path, aiRestricted: 'exclude', partTimeOnly: 'show' }), { facets: ['employment'] })).total, ALL.filter((s) => !s.restricted).length);
});

t('the facets are those of the matches of the call, not of the page: limit, offset and sort change what is listed and nothing in the counts; a keyword counts the postings the search finds, up to what it may read, and says so', async () => {
  const service = await open({ db: await factsDb('facets-pages') });
  const whole = await filter(service, { facets: FACETS, limit: 0 });
  for (const args of [{ limit: 5 }, { limit: 5, offset: 10 }, { limit: 1, sort: 'newest' }, { limit: 25, sort: 'salary' }]) {
    const page = await filter(service, { facets: FACETS, ...args });
    assert.deepEqual(page.facets, whole.facets, JSON.stringify(args));
    assert.equal(page.total, whole.total);
    assert.ok(page.results.length > 0);
  }
  const keyword = await filter(service, { facets: ['employment'], query: 'FACETWORD' });
  assert.deepEqual(keyword.facets, { employment: whole.facets.employment }, 'the keyword finds every posting');
  assert.equal(keyword.facets_of, 'all 36 matches');
  const small = await open({ db: await factsDb('facets-bound') }, { tuning: { maxExamined: 10 } });
  const cut = await filter(small, { facets: ['employment', 'remote'], query: 'FACETWORD' });
  assert.equal(cut.total, 10);
  assert.equal(cut.total_is_lower_bound, true);
  assert.equal(cut.facets_lower_bound, true, 'the counts are those of the 10 matches that were read');
  assert.equal(cut.facets_of, 'the first 10 keyword matches');
  assert.equal(Object.values(cut.facets.remote).reduce((a, b) => a + b, 0), 10, 'the 10 postings, each in one value of remote');
  const exact = await filter(small, { facets: ['remote'] });
  assert.ok(!('facets_lower_bound' in exact), 'without a keyword the list is all of them');
  assert.equal(exact.facets_of, 'all 36 matches');
});

t('which facets there are depends on what the file has: a facet that needs the prefectures, the types of the companies or the extracted fields is not offered by a file that lacks them', async () => {
  const shape = (service) => service.tools.filter_jobs.inputSchema.shape.facets;
  const full = await open({ db: await factsDb('facets-full') });
  assert.ok(shape(full).description.length > 100);
  const refused = async (service, facets) => (await call(service, 'filter_jobs', { limit: 0, facets })).isError;
  assert.equal(await refused(full, ['prefecture', 'remote']), undefined);
  assert.equal(await refused(full, ['nonsense']), true);
  assert.equal(await refused(full, []), true, 'a list that names none is a mistake');
  assert.equal(await refused(full, ['remote', 'remote']), undefined, 'a facet asked twice is counted once');
  const dupes = await filter(full, { facets: ['remote', 'prefecture', 'remote'] });
  assert.deepEqual(Object.keys(dupes.facets), ['prefecture', 'remote']);
  const enumOf = (service) => service.tools.filter_jobs.inputSchema.safeParse({ facets: ['x'] }).error.issues[0].message;
  const bare = await open({ db: await factsDb('facets-bare', { places: false, tags: false, layer4: false }) });
  assert.match(enumOf(bare), /employment/);
  assert.doesNotMatch(enumOf(bare), /prefecture|company_type|salary_band|pay_stated|remote|overtime_stated/, 'only the employment types are in this file');
  assert.deepEqual(Object.keys((await filter(bare, { facets: ['employment'] })).facets), ['employment']);
  const noPlaces = await open({ db: await factsDb('facets-no-places', { places: false }) });
  assert.doesNotMatch(enumOf(noPlaces), /prefecture/);
  assert.match(enumOf(noPlaces), /company_type/);
  const noTags = await open({ db: await factsDb('facets-no-tags', { tags: false }) });
  assert.doesNotMatch(enumOf(noTags), /company_type/);
  assert.match(enumOf(noTags), /prefecture/);
  // a file without any of them has nothing to count: the argument is not there at all
  const none = await makeFixtureDb(join(tmp.dir, 'facets-none'), { withVectors: false });
  assert.ok(!('facets' in (await open({ db: none.path })).tools.filter_jobs.inputSchema.shape));
});

t('collected: the days between which the postings that are served were fetched, in every answer of filter_jobs; not the days of what the mode hides', async () => {
  const path = await factsDb('facets-collected');
  const service = await open({ db: path });
  assert.equal((await filter(service, {})).collected, '2026-10-01..2026-10-12', 'the restricted posting of the 1st is served by default; the part-time-only ones of the 15th are not');
  assert.equal((await filter(await open({ db: path, aiRestricted: 'exclude' }), {})).collected, '2026-10-08..2026-10-12', 'public mode: the restricted posting is not served');
  assert.equal((await filter(await open({ db: path, partTimeOnly: 'show' }), {})).collected, '2026-10-01..2026-10-15');
  assert.equal((await filter(service, { limit: 5, query: 'FACETWORD' })).collected, '2026-10-01..2026-10-12', 'whatever the call');
  assert.equal((await call(service, 'get_job', { id: json(await call(service, 'filter_jobs', { limit: 1 })).results[0].id }).then(json)).fetched?.length, 10);
  // a file whose postings have no day (or a text that is none) has none to tell
  const rw = new DatabaseSync(path);
  rw.exec("UPDATE jobs SET fetched_at = NULL");
  rw.close();
  const nothing = await filter(await open({ db: path }), {});
  assert.ok(!('collected' in nothing));
  assert.match(service.tools.filter_jobs.description, /collected/);
});

t('the snapshot is made once: by the first call that asks for facets, or by service.preload() at start (the HTTP mode does), and a call that does not ask for them does not make it; the log says when it was made and how big it is', async () => {
  const path = await factsDb('facets-snapshot');
  const lines = [];
  const lazy = await open({ db: path }, { log: (m) => lines.push(m) });
  const facetLines = () => lines.filter((m) => /^facets:/.test(m));
  await filter(lazy, {});
  await filter(lazy, { query: 'FACETWORD', limit: 5 });
  assert.equal(facetLines().length, 0, 'a call with no facets does not read the file for them');
  await filter(lazy, { facets: ['remote'] });
  await filter(lazy, { facets: FACETS });
  assert.equal(facetLines().length, 1, 'made by the first call, kept for the next');
  assert.match(facetLines()[0], /^facets: counted from memory: 38 postings, \d+(\.\d+)? KB, read in \d+ ms$/);
  const early = [];
  const preloaded = await open({ db: path }, { log: (m) => early.push(m) });
  assert.equal(early.filter((m) => /^facets:/.test(m)).length, 0, 'opening the service does not make it');
  assert.equal(await preloaded.preload(), false, 'the answer of preload is still that of the vector index (this file has no vectors)');
  assert.equal(early.filter((m) => /^facets:/.test(m)).length, 1, 'preload makes it');
  await filter(preloaded, { facets: FACETS });
  assert.equal(early.filter((m) => /^facets:/.test(m)).length, 1, 'and the first call finds it made');
  // a file with nothing to count has nothing to make
  const none = await makeFixtureDb(join(tmp.dir, 'facets-snapshot-none'), { withVectors: false });
  const quiet = [];
  const bare = await open({ db: none.path }, { log: (m) => quiet.push(m) });
  await bare.preload();
  assert.equal(quiet.filter((m) => /^facets:/.test(m)).length, 0);
});

t('a file that has the types of the companies and nothing else of what the facets read (no employment types, no extracted fields, no prefectures) counts that one facet', async () => {
  const specs = SPECS.slice(0, 12);
  const { path } = await makeFixtureDb(join(tmp.dir, 'facets-tags-only'), { jobs: jobsOf(specs), withVectors: false, companyTags: TAGS });
  const service = await open({ db: path });
  const found = await filter(service, { facets: ['company_type'] });
  assert.deepEqual(sortKeys(found.facets), sortKeys({ company_type: expected(specs).company_type }));
  assert.equal(found.total, 12);
  assert.match(service.tools.filter_jobs.inputSchema.safeParse({ facets: ['x'] }).error.issues[0].message, /company_type/);
});
