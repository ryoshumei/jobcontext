// Run: node --test mcp/average-overtime.test.mjs
// The average monthly overtime a posting states (job_fields.monthly_overtime_hours, read by rules of the operator's pipeline, not in this repository) as a CONDITION, average_overtime {max_hours} (retrieval pilot 2026-10-20), and
// the label of a company-wide average (monthly_overtime_scope: company). Before, the column was only shown and the only condition on overtime, `overtime`, asked for the FIXED hours that the pay includes:
// at max_hours 20 it found 19.5% of the postings that state an average of 20 hours or less, and 14.3% of what it returned said more. At the tool-handler boundary, over a made-up file, in both modes.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFixtureDb } from './testdb.mjs';

const { jobId } = await import('./ids.mjs');
const { tmp, open, call, json, t } = await createHarness();

const PEVLO = '0999000002001', TORUMI = '0999000002002', SELMINA = '0999000002004';
const URL_OF = (name) => `https://overtime.example/${name}`;
const POSTING = (company, name) => [company, URL_OF(name), 'hrmos', `OTWORD ${name}`, '東京都', null, null, `OTWORD ${name}の募集です。\n`];
// none: 残業なし (0), ten and twenty: a plain average, company: an average of the whole company (25), forty, silent: processed, states none (ほぼなし is not a statement: null)
const POSTINGS = [POSTING(PEVLO, 'none'), POSTING(PEVLO, 'ten'), POSTING(TORUMI, 'twenty'), POSTING(TORUMI, 'company'), POSTING(SELMINA, 'forty'), POSTING(SELMINA, 'silent')];
const TYPES = Object.fromEntries(POSTINGS.map((p) => [p[1], ['regular']]));
const LAYER4 = {
  [URL_OF('none')]: { monthly_overtime_hours: 0, fixed_overtime_hours: 30 },
  [URL_OF('ten')]: { monthly_overtime_hours: 10 },
  [URL_OF('twenty')]: { monthly_overtime_hours: 20, monthly_overtime_scope: null },
  [URL_OF('company')]: { monthly_overtime_hours: 25, monthly_overtime_scope: 'company' },
  [URL_OF('forty')]: { monthly_overtime_hours: 40 },
  [URL_OF('silent')]: { remote: 'hybrid' },
};
const db = async (layer4 = LAYER4, name = 'overtime') => (await makeFixtureDb(join(tmp.dir, name), { jobs: POSTINGS, fields: TYPES, layer4 })).path;
const names = (found) => found.results.map((r) => r.url.replace('https://overtime.example/', '')).sort();
const filter = (service, args = {}) => call(service, 'filter_jobs', { limit: 25, ...args }).then(json);
const by = (found, name) => found.results.find((r) => r.url === URL_OF(name));
const idOf = (name) => jobId(POSTINGS.find((p) => p[1] === URL_OF(name))[0], URL_OF(name));
const ALL = ['company', 'forty', 'none', 'silent', 'ten', 'twenty'];

t('average_overtime {max_hours} keeps the postings whose stated average is at most that many hours a month; 0 is "states none"; a posting that states no average is left out and counted in not_stated', async () => {
  const service = await open({ db: await db() });
  assert.ok(service.tools.filter_jobs.inputSchema.shape.average_overtime, 'the file has the column: the condition is offered');
  const asked = async (args) => { const found = await filter(service, args); return [found.total, names(found)]; };
  assert.deepEqual(await asked({}), [6, ALL]);
  assert.deepEqual(await asked({ average_overtime: { max_hours: 20 } }), [3, ['none', 'ten', 'twenty']]);
  assert.deepEqual(await asked({ average_overtime: { max_hours: 0 } }), [1, ['none']], '0: the posting says that there is none');
  assert.deepEqual(await asked({ average_overtime: { max_hours: 25 } }), [4, ['company', 'none', 'ten', 'twenty']], 'a company-wide average counts');
  assert.deepEqual(await asked({ average_overtime: { max_hours: 100 } }), [5, ['company', 'forty', 'none', 'ten', 'twenty']]);
  // the fixed overtime is another condition and another field: 'none' includes 30 hours in its pay and states that no overtime is worked
  assert.deepEqual(await asked({ overtime: { max_hours: 20 } }), [0, []], 'the fixed hours of the pay are not the average worked');
  assert.deepEqual(await asked({ overtime: { max_hours: 30 } }), [1, ['none']]);
  const limited = await filter(service, { average_overtime: { max_hours: 20 } });
  assert.equal(limited.not_stated.average_overtime.total, 1, 'one posting that matches every other condition states no average (silent), and the model is told');
  assert.match(limited.not_stated.hint, /include_unstated: true/);
  assert.deepEqual(await asked({ average_overtime: { max_hours: 20 }, include_unstated: true }), [4, ['none', 'silent', 'ten', 'twenty']], 'include_unstated lets the posting that states none through, and nothing else');
  for (const bad of [{ max_hours: -1 }, { max_hours: 1.5 }, {}, { max_hours: 20, basis: 'min' }, 20, 'many']) {
    assert.equal((await service.tools.filter_jobs.handler({ average_overtime: bad })).isError, true, JSON.stringify(bad));
  }
});

t('a company-wide average carries average_overtime_scope: company next to the hours, in every tool; the others carry none', async () => {
  const service = await open({ db: await db() });
  const all = await filter(service);
  assert.deepEqual(by(all, 'company').extracted, { average_overtime_hours: 25, average_overtime_scope: 'company' });
  assert.deepEqual(by(all, 'twenty').extracted, { average_overtime_hours: 20 });
  assert.deepEqual(by(all, 'none').extracted, { overtime_hours: 30, average_overtime_hours: 0 });
  assert.ok(!('average_overtime_scope' in (by(all, 'silent').extracted ?? {})));
  const searched = json(await call(service, 'search_jobs', { query: 'OTWORD', limit: 25 }));
  assert.equal(by(searched, 'company').extracted.average_overtime_scope, 'company');
  const read = json(await call(service, 'get_job', { id: idOf('company') }));
  assert.deepEqual([read.extracted.average_overtime_hours, read.extracted.average_overtime_scope], [25, 'company']);
  const matched = json(await call(service, 'match_resume', { resume: 'OTWORD company', limit: 25 }));
  assert.equal(by(matched, 'company').extracted.average_overtime_scope, 'company');
});

t('the condition is a condition of the filter of the other tools too, and narrows them as it narrows filter_jobs', async () => {
  const service = await open({ db: await db() });
  const searched = json(await call(service, 'search_jobs', { query: 'OTWORD', limit: 25, filter: { average_overtime: { max_hours: 20 } } }));
  assert.deepEqual(names(searched), ['none', 'ten', 'twenty']);
  const matched = json(await call(service, 'match_resume', { resume: 'OTWORD ten', limit: 25, filter: { average_overtime: { max_hours: 10 } } }));
  assert.deepEqual(names(matched), ['none', 'ten']);
  const lenient = json(await call(service, 'search_jobs', { query: 'OTWORD', limit: 25, filter: { average_overtime: { max_hours: 10 }, include_unstated: true } }));
  assert.deepEqual(names(lenient), ['none', 'silent', 'ten']);
});

t('a file without the column is served all the same: the condition is not offered and is refused, and nothing else is missing', async () => {
  const path = await db(Object.fromEntries(Object.entries(LAYER4).map(([url, columns]) => [url, Object.fromEntries(Object.entries(columns).filter(([column]) => !column.startsWith('monthly_overtime')))])), 'overtime-none');
  const service = await open({ db: path });
  assert.equal(service.tools.filter_jobs.inputSchema.shape.average_overtime, undefined);
  assert.ok(service.tools.filter_jobs.inputSchema.shape.overtime, 'the rest is');
  assert.equal((await service.tools.filter_jobs.handler({ average_overtime: { max_hours: 20 } })).isError, true);
  assert.equal((await service.tools.search_jobs.handler({ query: 'OTWORD', filter: { average_overtime: { max_hours: 20 } } })).isError, true);
  assert.doesNotMatch(service.tools.filter_jobs.description, /average_overtime/);
});

t('a file that has the average but not its scope (made before the rule on hedges) is served, but the condition is not offered: its zeros hold the hedges that are no statement; the start and the guide say so', async () => {
  const path = await db(Object.fromEntries(Object.entries(LAYER4).map(([url, columns]) => [url, Object.fromEntries(Object.entries(columns).filter(([column]) => column !== 'monthly_overtime_scope'))])), 'overtime-noscope');
  const lines = [];
  const service = await open({ db: path }, { log: (m) => lines.push(m) });
  // on such a file (the serving file 2026-10-19a) average_overtime max_hours 0 returned 5,670 postings, 3,176 of them hedges (ほぼなし): the condition would promise what the file does not hold
  assert.equal(service.tools.filter_jobs.inputSchema.shape.average_overtime, undefined, 'the condition is not offered');
  assert.equal((await service.tools.filter_jobs.handler({ average_overtime: { max_hours: 0 } })).isError, true);
  assert.equal((await service.tools.search_jobs.handler({ query: 'OTWORD', filter: { average_overtime: { max_hours: 0 } } })).isError, true);
  assert.ok(service.tools.filter_jobs.inputSchema.shape.overtime, 'the rest is offered');
  assert.doesNotMatch(service.tools.filter_jobs.description, /average_overtime(?!_hours)/, 'and no description names it');
  // the hours are still shown, as before; nothing else is missing
  assert.deepEqual(by(await filter(service), 'company').extracted, { average_overtime_hours: 25 });
  assert.deepEqual(names(await filter(service)), ALL);
  assert.ok(lines.some((m) => /^extracted fields: this file has no column monthly_overtime_scope: it was made before the rule that a hedge \(ほぼなし\) is no statement, so a 0 of average_overtime_hours can be a hedge, the condition average_overtime is not offered, and a company-wide average is not marked as one\. Make the column with the field build/.test(m)), lines.join('\n'));
  const results = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.doesNotMatch(results, /The condition average_overtime/, 'the guide promises no condition that is not there');
  assert.match(results, /On this file a 0 of average_overtime_hours can be a hedge \(ほぼなし\) and not a statement: read the text with get_job before saying that there is no overtime\./);
  const full = await open({ db: await db() }, { log: (m) => lines.push(`full: ${m}`) });
  assert.ok(full && !lines.some((m) => /^full: .*monthly_overtime_scope/.test(m)), 'a file that has both says nothing');
  const fullResults = (await full.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.doesNotMatch(fullResults, /can be a hedge/, 'and the guide has no caveat there');
  assert.match(fullResults, /The condition average_overtime \{max_hours\} asks for it/);
});

t('the descriptions say what the condition asks for: the average worked, a company-wide average counts and is marked, a hedge is not stated; the fixed overtime says that it is fixed', async () => {
  const service = await open({ db: await db() });
  const text = service.tools.filter_jobs.inputSchema.shape.average_overtime.description;
  assert.match(text, /^Overtime worked, as stated: the monthly average is at most max_hours/);
  assert.match(text, /0: states none/);
  assert.match(text, /company-wide average counts \(average_overtime_scope: company\)/);
  assert.match(text, /ほぼなし/);
  assert.match(service.tools.filter_jobs.inputSchema.shape.overtime.description, /^Fixed overtime/, 'the older condition is the fixed hours of the pay');
  const results = (await service.tools.job_search_guide.handler({ topic: 'results' })).content[0].text;
  assert.match(results, /average_overtime_scope: company: the figure is the average of the whole company, not of the job/);
  assert.match(results, /The condition average_overtime \{max_hours\} asks for it; ほぼなし and 少なめ are not stated \(include_unstated\)/);
});
