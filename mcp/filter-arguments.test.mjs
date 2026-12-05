// Run: node --test mcp/filter-arguments.test.mjs
// A model that reads "the conditions of filter_jobs, as an object" puts the arguments of search_jobs and match_resume into `filter`. A client's call that did it, match_resume with
// `filter: {employment: [...]}`, was refused with 74 characters: `Invalid arguments for match_resume: filter: Unrecognized key: "employment"`. employment is read there as the argument
// of its own (the same list, the same postings), unless the call gives both and they differ; the other arguments of the tool are told where they belong. At the handlers, with and without
// the search index.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';

const { errorKindOf } = await import('./errors.mjs');
const { tmp, open, call, text, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004';
const URL_OF = (name) => `https://filterargs.example/${name}`;
const POSTING = (company, name) => [company, URL_OF(name), 'hrmos', `EMPWORD ${name}`, '東京都', null, null, `EMPWORD ${name} の募集です。経理の経験を活かせます。\n`];
const JOBS = [POSTING(PEVLO, 'regular-full'), POSTING(PEVLO, 'contract-hybrid'), POSTING(TORUMI, 'both-full'), POSTING(SELMINA, 'dispatch-full')];
const TYPES = { [URL_OF('regular-full')]: ['regular'], [URL_OF('contract-hybrid')]: ['contract'], [URL_OF('both-full')]: ['regular', 'contract'], [URL_OF('dispatch-full')]: ['dispatch'] };
const LAYER4 = { [URL_OF('regular-full')]: { remote: 'full' }, [URL_OF('contract-hybrid')]: { remote: 'hybrid' }, [URL_OF('both-full')]: { remote: 'full' }, [URL_OF('dispatch-full')]: { remote: 'full' } };
const db = async (extra = {}) => (await makeFixtureDb(join(tmp.dir, 'filterargs'), { jobs: JOBS, fields: TYPES, layer4: LAYER4, ...extra })).path;
const urls = (found) => found.results.map((r) => r.url.replace('https://filterargs.example/', '')).sort();
const PROFILE = '経理の経験が5年あります。EMPWORD の仕事を探しています。';

t('employment inside filter is the argument employment: search_jobs and match_resume give the postings that the argument gives, with the other conditions of the filter kept', async () => {
  const service = await open({ db: await db() });
  const search = async (args) => urls(json(await call(service, 'search_jobs', { query: 'EMPWORD', limit: 25, ...args })));
  const match = async (args) => urls(json(await call(service, 'match_resume', { resume: PROFILE, limit: 25, ...args })));
  assert.deepEqual(await search({ employment: ['regular'] }), ['both-full', 'regular-full'], 'the argument, as it always was');
  assert.deepEqual(await search({ filter: { employment: ['regular'] } }), await search({ employment: ['regular'] }), 'inside filter: the same postings');
  assert.deepEqual(await match({ filter: { employment: ['contract'] } }), await match({ employment: ['contract'] }));
  assert.deepEqual(await match({ filter: { employment: ['contract'] } }), ['both-full', 'contract-hybrid']);
  // with the conditions that belong in the filter, and with include_unstated: the same as the argument next to the filter
  assert.deepEqual(await search({ filter: { employment: ['regular'], remote: ['full'] } }), await search({ employment: ['regular'], filter: { remote: ['full'] } }));
  assert.deepEqual(await search({ filter: { employment: ['regular'], remote: ['full'] } }), ['both-full', 'regular-full']);
  assert.deepEqual(await search({ filter: { employment: ['contract'], remote: ['full'] } }), ['both-full']);
  assert.deepEqual(await search({ filter: { employment: ['regular'], include_unstated: true } }), await search({ employment: ['regular'], filter: { include_unstated: true } }));
  assert.deepEqual(await match({ filter: { employment: ['regular', 'dispatch'], remote: ['full'] } }), ['both-full', 'dispatch-full', 'regular-full']);
});

t('include_unstated inside filter reaches the employment inside it, as it does in filter_jobs: a posting that states no employment type passes; the argument next to filter stays strict', async () => {
  const UNSTATED = (name) => `https://unstated-args.example/${name}`;
  const posting = (company, name) => [company, UNSTATED(name), 'hrmos', `UNSTWORD ${name}`, '東京都', null, null, `UNSTWORD ${name} の募集です。経理の経験を活かせます。\n`];
  const jobs = [posting(PEVLO, 'regular'), posting(TORUMI, 'says-nothing'), posting(SELMINA, 'contract')];
  const fields = { [UNSTATED('regular')]: ['regular'], [UNSTATED('says-nothing')]: [], [UNSTATED('contract')]: ['contract'] };
  const layer4 = { [UNSTATED('regular')]: { remote: 'full' }, [UNSTATED('says-nothing')]: { remote: 'full' }, [UNSTATED('contract')]: { remote: 'full' } };
  const service = await open({ db: (await makeFixtureDb(join(tmp.dir, 'unstated-args'), { jobs, fields, layer4 })).path });
  const names = (found) => found.results.map((r) => r.url.replace('https://unstated-args.example/', '')).sort();
  const filtered = names(json(await call(service, 'filter_jobs', { employment: ['regular'], include_unstated: true, query: 'UNSTWORD' })));
  assert.deepEqual(filtered, ['regular', 'says-nothing'], 'filter_jobs: the conditions are one list, and include_unstated is in it');
  const search = async (args) => names(json(await call(service, 'search_jobs', { query: 'UNSTWORD', limit: 25, ...args })));
  const match = async (args) => names(json(await call(service, 'match_resume', { resume: '経理の経験が5年あります。UNSTWORD の仕事を探しています。', limit: 25, ...args })));
  for (const ask of [search, match]) {
    assert.deepEqual(await ask({ filter: { employment: ['regular'], include_unstated: true } }), filtered, `${ask === search ? 'search_jobs' : 'match_resume'}: the employment inside the filter goes with the filter's include_unstated`);
    assert.deepEqual(await ask({ filter: { employment: ['regular'] } }), ['regular'], 'without include_unstated it is strict');
    assert.deepEqual(await ask({ filter: { employment: ['regular'], remote: ['full'], include_unstated: true } }), filtered, 'with the other conditions of the filter');
    // next to the filter it is an argument of its own and stays strict, as the description says
    assert.deepEqual(await ask({ employment: ['regular'], filter: { include_unstated: true } }), ['regular']);
    // given in both places it is read as inside the filter
    assert.deepEqual(await ask({ employment: ['regular'], filter: { employment: ['regular'], include_unstated: true } }), filtered);
    assert.deepEqual(await ask({ filter: { employment: ['contract'], include_unstated: true } }), ['contract', 'says-nothing']);
  }
});

t('employment given twice, as the argument and inside filter, is one answer when the two lists are the same set and a refusal that says so when they differ', async () => {
  const service = await open({ db: await db() });
  const search = (args) => call(service, 'search_jobs', { query: 'EMPWORD', limit: 25, ...args });
  const same = json(await search({ employment: ['regular', 'contract'], filter: { employment: ['contract', 'regular'] } }));
  assert.deepEqual(urls(same), ['both-full', 'contract-hybrid', 'regular-full']);
  for (const [tool, args] of [['search_jobs', { query: 'EMPWORD', employment: ['regular'], filter: { employment: ['contract'] } }], ['match_resume', { resume: PROFILE, employment: ['regular'], filter: { employment: ['dispatch'] } }]]) {
    const refused = await call(service, tool, args);
    assert.equal(refused.isError, true, tool);
    assert.match(text(refused), new RegExp(`^Invalid arguments for ${tool}: employment is given twice, as an argument \\(regular\\) and inside filter \\(`));
    assert.match(text(refused), /Give it once, as the argument employment next to filter\./);
    assert.equal(errorKindOf(refused), 'invalid_argument');
  }
});

t('a value that employment cannot have is refused as filter.employment, and employment inside filter on a file without the employment types says that they are not there', async () => {
  const service = await open({ db: await db() });
  const bad = await call(service, 'search_jobs', { query: 'EMPWORD', filter: { employment: ['bogus'] } });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /^Invalid arguments for search_jobs: filter\.employment\.0: Invalid option: expected one of "regular"/);
  assert.equal(errorKindOf(bad), 'invalid_argument');
  for (const nothing of [[], 'regular', null, 7]) assert.equal((await call(service, 'search_jobs', { query: 'EMPWORD', filter: { employment: nothing } })).isError, true, JSON.stringify(nothing));
  // a file that has company types (so that `filter` is offered) and no job_fields (so that there is no employment argument)
  const bare = await open({ db: (await makeFixtureDb(join(tmp.dir, 'filterargs-bare'), { jobs: JOBS, companyTags: { [PEVLO]: ['product', null] } })).path });
  assert.equal('employment' in bare.tools.search_jobs.inputSchema.shape, false);
  assert.equal('filter' in bare.tools.search_jobs.inputSchema.shape, true);
  const there = await call(bare, 'search_jobs', { query: 'EMPWORD', filter: { employment: ['regular'] } });
  assert.equal(there.isError, true);
  assert.match(text(there), /^The employment types are not in this database: the operator has to run the field build/);
  assert.equal(errorKindOf(there), 'unavailable');
});

t('the other arguments of the tool inside filter are refused with where they belong, not with "Unrecognized key"', async () => {
  const service = await open({ db: await db() });
  const cases = [
    ['search_jobs', { query: 'EMPWORD', filter: { company: 'トルミ' } }, /^Invalid arguments for search_jobs: filter\.company: company is an argument of search_jobs itself, not a condition of the filter: pass it next to filter, not inside it\.$/],
    ['search_jobs', { query: 'EMPWORD', filter: { sources: ['hrmos'], limit: 3 } }, /^Invalid arguments for search_jobs: filter\.sources: sources and limit are arguments of search_jobs itself, not conditions of the filter: pass them next to filter, not inside it\.$/],
    ['search_jobs', { query: 'EMPWORD', filter: { query: '経理' } }, /^Invalid arguments for search_jobs: filter\.query: query is an argument of search_jobs itself/],
    ['match_resume', { resume: PROFILE, filter: { resume: '経理', employment: ['regular'] } }, /^Invalid arguments for match_resume: filter\.resume: resume is an argument of match_resume itself/],
  ];
  for (const [tool, args, pattern] of cases) {
    const refused = await call(service, tool, args);
    assert.equal(refused.isError, true, tool);
    assert.match(text(refused), pattern);
    assert.equal(errorKindOf(refused), 'invalid_argument');
  }
  // a key that is nobody's argument is still what the schema says it is
  const unknown = await call(service, 'search_jobs', { query: 'EMPWORD', filter: { nonsense: 1 } });
  assert.match(text(unknown), /^Invalid arguments for search_jobs: filter: Unrecognized key: "nonsense"/);
  // and that client's call: 74 characters before, an answer now
  const seen = await call(service, 'match_resume', { resume: PROFILE, filter: { employment: ['regular'] } });
  assert.equal(seen.isError, undefined, text(seen));
  assert.ok(json(seen).results.length > 0);
});

t('the description of filter says which arguments are not conditions of it, and that employment inside it is read as the argument', async () => {
  const service = await open({ db: await db() });
  const described = service.tools.search_jobs.inputSchema.shape.filter.description;
  assert.match(described, /^The conditions of filter_jobs, as an object\./);
  assert.match(described, /employment, company, sources and limit are arguments of their own next to filter, not conditions \(employment inside filter is read as the argument\)\./);
  // the other tools that take a filter point to filter_jobs, and say which of their own arguments are none of its conditions: the ones the tool has (similar_jobs has no company argument, and
  // does not say there is one), and the rule about salary that a model must follow whichever of the tools it loaded (this file has the extracted fields, and no flags)
  const own = { match_resume: 'employment, company, sources and limit', similar_jobs: 'employment, sources and limit', search_by_meaning: 'employment, company, sources and limit' };
  for (const [tool, arguments_] of Object.entries(own)) {
    const pointer = service.tools[tool].inputSchema.shape.filter.description;
    assert.equal(pointer, `The conditions of filter_jobs, as an object. ${arguments_} are arguments of their own next to it. A salary condition leaves out postings that state no salary; a pay floor the user states is basis min, the default.`, tool);
  }
});

t('the pointer to the filter carries the two rules that a model must follow whichever tool it loaded, for the conditions the file has: a salary condition leaves out postings that state none, and new_grad is only for a new graduate', async () => {
  const pointers = async (name, extra) => {
    const service = await open({ db: (await makeFixtureDb(join(tmp.dir, name), { jobs: JOBS, ...extra })).path });
    return Object.fromEntries(['match_resume', 'similar_jobs', 'search_by_meaning'].map((tool) => [tool, service.tools[tool].inputSchema.shape.filter.description]));
  };
  const POINTS_TO = 'The conditions of filter_jobs, as an object. ';
  const SALARY = 'a salary condition leaves out postings that state no salary; a pay floor the user states is basis min, the default', NEW_GRAD = 'use new_grad: true only for a new graduate';
  // a file with the extracted fields and the flags: both rules, in one sentence, in all three tools
  const both = await pointers('pointer-both', { fields: TYPES, layer4: LAYER4, flags: { [URL_OF('regular-full')]: { new_grad: 'new_grad' } } });
  for (const [tool, pointer] of Object.entries(both)) {
    assert.ok(pointer.endsWith(' A salary condition leaves out postings that state no salary; a pay floor the user states is basis min, the default; use new_grad: true only for a new graduate.'), `${tool}: ${pointer}`);
    assert.ok(pointer.startsWith(POINTS_TO), tool);
  }
  // the flags alone: only the rule about new_grad, which then begins the sentence with a capital
  const flagsOnly = await pointers('pointer-flags', { flags: { [URL_OF('regular-full')]: { new_grad: 'new_grad' } } });
  for (const [tool, pointer] of Object.entries(flagsOnly)) {
    assert.ok(pointer.endsWith(' Use new_grad: true only for a new graduate.'), `${tool}: ${pointer}`);
    assert.ok(!pointer.includes('salary'), `${tool}: a file without the extracted fields has no salary condition`);
    assert.ok(!pointer.includes('employment'), `${tool}: and no employment argument`);
  }
  assert.equal(flagsOnly.similar_jobs, `${POINTS_TO}sources and limit are arguments of their own next to it. Use new_grad: true only for a new graduate.`);
  // a file with only the company types: nothing to say about salary or new graduates, so nothing is said
  const typesOnly = await pointers('pointer-types', { companyTags: { [PEVLO]: ['product', null] } });
  for (const [tool, pointer] of Object.entries(typesOnly)) {
    assert.ok(!pointer.includes(SALARY) && !pointer.includes(NEW_GRAD) && !/salary|new_grad/i.test(pointer), `${tool}: ${pointer}`);
    assert.ok(pointer.endsWith(' are arguments of their own next to it.'), tool);
  }
  assert.equal(typesOnly.match_resume, `${POINTS_TO}company, sources and limit are arguments of their own next to it.`);
});
