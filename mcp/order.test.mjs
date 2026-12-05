// Run: node --test mcp/order.test.mjs
// The order of filter_jobs: the neutral default without a keyword (companies take turns, in the order of a hash of their id; a company's newest posting first), and the sorts the model
// can ask for (salary, newest, experience_fit), at the tool handler, once without the search index and once with it. The rules themselves are in posting-rules.test.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';

const { tmp, open, call, text, json, t } = await createHarness();

// by companyHash: TORUMI < PEVLO < ACME < KVX < SELMINA (posting-rules.test.mjs pins the numbers)
const TORUMI = '0999000002002', PEVLO = '0999000002001', ACME = '0999000002005', KVX = '0999000002003', SELMINA = '0999000002004';
const URL_OF = (name) => `https://order.example/${name}`;
const POSTING = (company, name, posted, extra) => [company, URL_OF(name), 'hrmos', `ORDERWORD ${name}`, '東京都', null, posted, `ORDERWORD ${name}の募集です。\n`, extra];
const POSTINGS = [
  POSTING(SELMINA, 's1', '2026-09-01'), POSTING(SELMINA, 's2', '2026-10-01'), POSTING(SELMINA, 's3', null),
  POSTING(PEVLO, 'p1', '2026-05-05'), POSTING(PEVLO, 'p2', '2026-08-08'),
  POSTING(ACME, 'a1', null),
  POSTING(KVX, 'n1', '2026-10-10'), POSTING(KVX, 'n2', '2026-01-01'), POSTING(KVX, 'n3', '2026-10-10'),
  POSTING(TORUMI, 't1', '2026-03-03'),
];
const nameOf = (result) => result.url.replace('https://order.example/', '');
const names = (found) => found.results.map(nameOf);
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const orderDb = async (jobs = POSTINGS, extra = {}, name = 'order') => (await makeFixtureDb(join(tmp.dir, name), { jobs, ...extra })).path;

t('without a keyword the list is in the neutral order: companies take turns in the order of a hash of their id, and within a company the newest posting comes first, the unknown dates last', async () => {
  const service = await open({ db: await orderDb() });
  const all = await filter(service);
  // round 1: the newest of TORUMI, PEVLO, ACME, KVX (n1 before n3: same day, the URL decides), SELMINA; round 2: the second of PEVLO, KVX, SELMINA; round 3: the third of KVX, SELMINA (no date)
  assert.deepEqual(names(all), ['t1', 'p2', 'a1', 'n1', 's2', 'p1', 'n3', 's1', 'n2', 's3']);
  assert.equal(all.total, 10);
  const page = await filter(service, { limit: 5 });
  assert.deepEqual(names(page), ['t1', 'p2', 'a1', 'n1', 's2'], 'a first page of five is five companies, not the five postings of the first one');
  assert.equal(new Set(page.results.map((r) => r.id.slice(0, 13))).size, 5);
  // paging is stable: the same call gives the same list, and a longer page starts with the shorter one
  assert.deepEqual(names(await filter(service)), names(all));
  for (const limit of [1, 3, 7]) assert.deepEqual(names(await filter(service, { limit })), names(all).slice(0, limit), `limit ${limit}`);
  // one company named: its postings, newest first
  assert.deepEqual(names(await filter(service, { company: SELMINA })), ['s2', 's1', 's3']);
  assert.deepEqual(names(await filter(service, { company: KVX })), ['n1', 'n3', 'n2']);
  // the conditions narrow the list, the order of what is left is the same rule
  assert.deepEqual(names(await filter(service, { sources: ['hrmos'], company: 'セルミナ' })), ['s2', 's1', 's3']);
});

t('the neutral order does not follow the 法人番号: the companies are not in the order of their ids, and the same ids stand in the same places in every file', async () => {
  const service = await open({ db: await orderDb() });
  const ids = (await filter(service)).results.filter((r, i, all) => all.findIndex((o) => o.id.slice(0, 13) === r.id.slice(0, 13)) === i).map((r) => r.id.slice(0, 13));
  assert.deepEqual(ids, [TORUMI, PEVLO, ACME, KVX, SELMINA]);
  assert.notDeepEqual(ids, [...ids].sort(), 'by id it would be PEVLO, TORUMI, KVX, SELMINA, ACME');
  // another file with the same companies and fewer postings: the companies that are there keep their relative order
  const fewer = await open({ db: await orderDb(POSTINGS.filter((p) => ![SELMINA, TORUMI].includes(p[0])), {}, 'order-fewer') });
  assert.deepEqual(names(await filter(fewer)), ['p2', 'a1', 'n1', 'p1', 'n3', 'n2']);
});

t('a keyword keeps the ranking of search_jobs, and the neutral order is for lists without one', async () => {
  const service = await open({ db: await orderDb() });
  const ranked = await filter(service, { query: 'ORDERWORD' });
  const searched = json(await call(service, 'search_jobs', { query: 'ORDERWORD', limit: 25 }));
  assert.deepEqual(names(ranked), names(searched), 'ranked as in search_jobs');
  assert.equal(ranked.total, 10);
});

// ---- the sorts ----------------------------------------------------------------------------------------------------------------------------------------------------------------
const PAY = {
  s1: { salary_min_jpy: 300_000, salary_max_jpy: 500_000, salary_period: 'month', required_experience_years: 3 }, // 3.6M a year at the bottom, 6M at the top
  s2: { salary_min_jpy: 6_000_000, salary_period: 'year' }, // 6M, no years stated
  s3: { required_experience_years: 0 }, // no pay stated, none needed
  p1: { salary_min_jpy: 1_500, salary_max_jpy: 2_000, salary_period: 'hour', required_experience_years: 1 }, // 2.88M
  p2: { salary_max_jpy: 5_000_000, salary_period: 'year', required_experience_years: 5 }, // only a top: 5M
  a1: {},
  n1: { salary_min_jpy: 15_000, salary_period: 'day', required_experience_years: 3 }, // 3.6M
  n2: { salary_min_jpy: 400_000, salary_period: 'month' }, // 4.8M
  n3: { salary_min_jpy: 3_600_000, salary_max_jpy: 9_000_000, salary_period: 'year' }, // 3.6M at the bottom, 9M at the top
  // t1 is not in the table: nobody read it
};
const payDb = (name = 'order-pay') => orderDb(POSTINGS, { fields: Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']])), layer4: Object.fromEntries(Object.entries(PAY).map(([short, columns]) => [URL_OF(short), columns])) }, name);

t('the neutral order of the list: t1 p2 a1 n1 s2 p1 n3 s1 n2 s3 is the base the sorts keep for ties', async () => {
  const service = await open({ db: await payDb() });
  assert.deepEqual(names(await filter(service)), ['t1', 'p2', 'a1', 'n1', 's2', 'p1', 'n3', 's1', 'n2', 's3']);
});

t('sort salary: the bottom of the stated range in yen a year, high to low; pay by the month or the year first, then by the day or the hour; a top alone after the bottoms; the postings with no stated pay last', async () => {
  const service = await open({ db: await payDb() });
  const found = await filter(service, { sort: 'salary' });
  // by the month or the year with a bottom: 6M (s2), 4.8M (n2), the two at 3.6M (the higher top first: n3, s1); then the year with a top alone (p2, 5M); then by the day or the hour: 3.6M (n1), 2.88M (p1);
  // then the three without a pay in the neutral order (t1, a1, s3)
  assert.deepEqual(names(found), ['s2', 'n2', 'n3', 's1', 'p2', 'n1', 'p1', 't1', 'a1', 's3']);
  assert.equal(found.total, 10, 'a sort leaves out nothing');
  assert.deepEqual(names(await filter(service, { sort: 'salary', limit: 3 })), ['s2', 'n2', 'n3'], 'the top of the sort is the first page');
  assert.deepEqual(names(await filter(service, { sort: 'salary', salary: { at_least: 1, period: 'month' } })), ['n2', 's1'], 'a salary condition still narrows it (only the monthly pay is compared)');
  assert.deepEqual(names(await filter(service, { sort: 'salary', company: KVX })), ['n2', 'n3', 'n1']);
});

t('sort newest: by date_posted, the newest first; the postings with no date last; ties in the neutral order; every result shows its date, so that the order can be checked', async () => {
  const service = await open({ db: await payDb() });
  const newest = await filter(service, { sort: 'newest' });
  assert.deepEqual(names(newest), ['n1', 'n3', 's2', 's1', 'p2', 'p1', 't1', 'n2', 'a1', 's3']);
  assert.deepEqual(newest.results.map((r) => r.date_posted), ['2026-10-10', '2026-10-10', '2026-10-01', '2026-09-01', '2026-08-08', '2026-05-05', '2026-03-03', '2026-01-01', undefined, undefined], 'the dates go down, and the two without one are last and show none');
  assert.ok(!('date_posted' in newest.results[8]));
  const searched = json(await call(service, 'search_jobs', { query: 'ORDERWORD', limit: 25 }));
  assert.equal(searched.results.find((r) => nameOf(r) === 's2').date_posted, '2026-10-01', 'search_jobs shows it too');
  assert.match(service.tools.search_jobs.description, /employment \(the types it offers\), date_posted \(the day the page says it was posted\),/, 'and says that it does');
  assert.ok(!('date_posted' in searched.results.find((r) => nameOf(r) === 's3')));
  assert.deepEqual(names(await filter(service, { sort: 'newest', limit: 2 })), ['n1', 'n3']);
  assert.deepEqual(names(await filter(service, { sort: 'newest', company: SELMINA })), ['s2', 's1', 's3']);
});

t('sort experience_fit: the stated years closest to the years of the user (and not above them) first, then the postings that state none, then those that state more; it needs the years of the user', async () => {
  const service = await open({ db: await payDb() });
  const found = await filter(service, { sort: 'experience_fit', experience: { max_years: 3 } });
  // max_years also leaves out the postings that state more (p2 states 5). The 3 years (n1, s1) come first, in the neutral order of the nine that are left (t1 p1 a1 n1 s2 n3 s1 n2 s3); then 1 year (p1), then 0 (s3);
  // then the five that state none (t1 a1 s2 n3 n2), in the same neutral order
  assert.deepEqual(names(found), ['n1', 's1', 'p1', 's3', 't1', 'a1', 's2', 'n3', 'n2']);
  assert.equal(found.total, 9);
  // for 1 year: 1 (p1), then 0 (s3), then those that state none, in the neutral order of the seven left (t1 p1 a1 n3 s2 n2 s3). 3 years are above it and out
  assert.deepEqual(names(await filter(service, { sort: 'experience_fit', experience: { max_years: 1 } })), ['p1', 's3', 't1', 'a1', 'n3', 's2', 'n2']);
  // years names the years of the user and leaves nothing out: p2, which states 5, is the one that is above 3 years, and it is last
  const named = await filter(service, { sort: 'experience_fit', experience: { years: 3 } });
  assert.deepEqual(names(named), ['n1', 's1', 'p1', 's3', 't1', 'a1', 's2', 'n3', 'n2', 'p2']);
  assert.equal(named.total, 10);
  const lacking = await call(service, 'filter_jobs', { sort: 'experience_fit' });
  assert.equal(lacking.isError, true);
  assert.match(text(lacking), /experience_fit needs the years the user has/);
  assert.match(text(lacking), /experience: \{years: N\}/);
});

t('a keyword search can be sorted too: the matches the search reads are put in the order asked for, and postings that tie keep the order of the ranking', async () => {
  const service = await open({ db: await payDb() });
  const ranked = names(await filter(service, { query: 'ORDERWORD' }));
  const inRanking = (these) => [...these].sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
  const newest = await filter(service, { query: 'ORDERWORD', sort: 'newest' });
  assert.equal(newest.total, 10);
  assert.deepEqual(names(newest).slice(0, 2).sort(), ['n1', 'n3'], 'the two of the newest day');
  assert.deepEqual(names(newest).slice(0, 2), inRanking(['n1', 'n3']), 'in the order of the ranking');
  assert.deepEqual(names(newest).slice(2, 8), ['s2', 's1', 'p2', 'p1', 't1', 'n2']);
  assert.deepEqual(names(newest).slice(8), inRanking(['a1', 's3']), 'the two without a date, in the order of the ranking');
  const salary = await filter(service, { query: 'ORDERWORD', sort: 'salary' });
  assert.deepEqual(names(salary).slice(0, 7), ['s2', 'n2', 'n3', 's1', 'p2', 'n1', 'p1'], 'n3 and s1 tie at 3.6M at the bottom: the higher top first; the top alone and the pay by the day and the hour after the monthly and yearly bottoms');
  assert.deepEqual(names(salary).slice(7), inRanking(['a1', 't1', 's3']), 'no pay: in the order of the ranking');
  const fit = await filter(service, { query: 'ORDERWORD', sort: 'experience_fit', experience: { max_years: 3 } });
  assert.deepEqual(names(fit).slice(0, 2), inRanking(['n1', 's1']), 'the two with 3 years tie, in the order of the ranking');
  assert.deepEqual(names(fit).slice(2, 4), ['p1', 's3']);
  assert.deepEqual(names(fit).slice(4), inRanking(['s2', 'a1', 't1', 'n3', 'n2']), 'the five that state none come after those that state up to 3 years, in the order of the ranking');
  assert.equal(fit.total, 9);
  assert.ok(!('total_is_lower_bound' in fit));
  // the sort is of the matches the search reads: with a small budget the total says that there are more, and the sort is of those that were read
  const small = await open({ db: await payDb('order-pay-small') }, { tuning: { maxExamined: 4 } });
  const bounded = await filter(small, { query: 'ORDERWORD', sort: 'newest' });
  assert.equal(bounded.total_is_lower_bound, true);
  assert.equal(bounded.results.length, 4);
});

t('the sort is checked: a name that is not one is refused, and a file without the pay or the years does not offer the sorts that need them', async () => {
  const service = await open({ db: await payDb() });
  for (const sort of ['tallest', '', 'SALARY', 3, null]) {
    const r = await service.tools.filter_jobs.handler({ sort });
    assert.equal(r.isError, true, JSON.stringify(sort));
    assert.match(text(r), /^Invalid arguments for filter_jobs/);
  }
  assert.deepEqual(service.tools.filter_jobs.inputSchema.shape.sort.unwrap().options, ['salary', 'newest', 'experience_fit']);
  const plain = await open({ db: await orderDb(POSTINGS, {}, 'order-plain') });
  assert.deepEqual(plain.tools.filter_jobs.inputSchema.shape.sort.unwrap().options, ['newest'], 'no job_fields: no pay, no years');
  assert.deepEqual(names(await filter(plain, { sort: 'newest' })), ['n1', 'n3', 's2', 's1', 'p2', 'p1', 't1', 'n2', 'a1', 's3']);
  assert.equal((await plain.tools.filter_jobs.handler({ sort: 'salary' })).isError, true);
  const noYears = await open({ db: await orderDb(POSTINGS, { fields: Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']])), layer4: { [URL_OF('s1')]: { salary_min_jpy: 300_000, salary_period: 'month' } } }, 'order-no-years') });
  assert.deepEqual(noYears.tools.filter_jobs.inputSchema.shape.sort.unwrap().options, ['salary', 'newest'], 'a file made before the column of years: no experience_fit');
});

t('the description of sort says what each sort does, how many postings have a date, and that a query is sorted among the matches the search reads; a file without pay or years does not talk about them', async () => {
  const service = await open({ db: await payDb('order-pay-text') });
  const text = service.tools.filter_jobs.inputSchema.shape.sort.description;
  assert.match(text, /^salary: annual pay, high to low, by the bottom of the stated range; postings that state no pay last\./);
  assert.match(text, /newest: by date_posted, newest first; known for 8 of the 10 postings served \(80%\), the others last\./);
  assert.match(text, /experience_fit: needs experience\.years \(the years the user has\); postings that state up to those years first, the closest first, then those that state none, then those that state more\./);
  assert.match(text, /then those that state more\.$/);
  assert.doesNotMatch(text, /With a query the sort applies/, 'that a query is sorted among the matches the search reads is the guide\'s (moved there to make room for the rule about a pay floor)');
  // the rates behind "annual pay", the order of the periods and the tie-break are the guide's (since the guidance went into the guide; moved there from this description later, to make room for the rules a review asked the descriptions to carry)
  const results = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.match(results, /salary sorts by the bottom of the stated range \(month x 12, day x 240, hour x 1,920\): pay per month or year comes first, then per day or hour, which is misread more often \(more than 10,000 yen an hour or 100,000 a day counts as no pay\); a stated minimum comes before a maximum alone; postings that state no pay come last\./);
  assert.match(results, /With a query a sort applies to the matches the search reads \(at most 5000\)\./);
  assert.match(service.tools.filter_jobs.description, /sort changes the order/);
  const plain = await open({ db: await orderDb(POSTINGS, {}, 'order-plain-text') });
  const bare = plain.tools.filter_jobs.inputSchema.shape.sort.description;
  assert.doesNotMatch(bare, /salary:|experience_fit/);
  assert.match(bare, /newest: by date_posted/);
});

t('a date_posted that is not a date, or is after the day the posting was fetched, is not counted among the postings that say when they were posted', async () => {
  const jobs = [...POSTINGS.slice(0, 3), POSTING(PEVLO, 'x1', 'yesterday'), POSTING(PEVLO, 'x2', ''), POSTING(PEVLO, 'x3', '2026-13'), POSTING(PEVLO, 'x4', '2999-01-01'), POSTING(PEVLO, 'x5', '2999-01-01', { fetched_at: null })];
  const service = await open({ db: await orderDb(jobs, {}, 'order-dates') });
  assert.match(service.tools.filter_jobs.inputSchema.shape.sort.description, /known for 3 of the 8 postings served \(38%\)/, 'the day of x5 is after no fetch day that is known: it counts, as orderPostings reads it');
  // and what a result shows is that date, cleaned: the same that the sort reads
  const shown = Object.fromEntries((await filter(service, { limit: 25 })).results.map((r) => [nameOf(r), r.date_posted]));
  assert.deepEqual(shown, { s1: '2026-09-01', s2: '2026-10-01', s3: undefined, x1: undefined, x2: undefined, x3: undefined, x4: undefined, x5: '2999-01-01' });
});

t('sort salary does not put a misread pay first: an hourly figure above 10,000 yen or a daily one above 100,000 counts as no pay, and the pay by the hour or the day follows the pay by the month and the year', async () => {
  const jobs = [
    POSTING(SELMINA, 'k1', null), // a security company: 19,338 yen is the pay of a 24-hour shift, read as an hourly pay: 37.1M a year
    POSTING(PEVLO, 'k2', null), // 道路規制: 14,500 to 21,000 yen labelled 時給 that is a day
    POSTING(ACME, 'k3', null), // a day at 120,000 yen
    POSTING(KVX, 'k4', null), // 1,200 yen an hour: 2.3M a year
    POSTING(TORUMI, 'k5', null), // 200,000 yen a month: 2.4M a year, ahead of the hourly pay whatever the arithmetic says
    POSTING(SELMINA, 'k6', null), // 100,000 yen a day, the bound: 24M a year, by the day: after the monthly pay all the same
  ];
  const pay = { k1: { salary_min_jpy: 19_338, salary_max_jpy: 19_338, salary_period: 'hour' }, k2: { salary_min_jpy: 14_500, salary_max_jpy: 21_000, salary_period: 'hour' }, k3: { salary_min_jpy: 120_000, salary_period: 'day' },
    k4: { salary_min_jpy: 1_200, salary_period: 'hour' }, k5: { salary_min_jpy: 200_000, salary_period: 'month' }, k6: { salary_min_jpy: 100_000, salary_period: 'day' } };
  const db = await orderDb(jobs, { fields: Object.fromEntries(jobs.map((p) => [p[1], ['regular']])), layer4: Object.fromEntries(Object.entries(pay).map(([short, columns]) => [URL_OF(short), columns])) }, 'order-outliers');
  const service = await open({ db });
  assert.deepEqual(names(await filter(service, { sort: 'salary' })), ['k5', 'k6', 'k4', 'k2', 'k3', 'k1'], 'month, then the day and the hour that are believable, then the three that are not, in the neutral order');
});
