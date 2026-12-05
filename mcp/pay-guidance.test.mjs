// Run: node --test mcp/pay-guidance.test.mjs
// What a model is told about a pay floor (retrieval pilot 2026-10-20; the owner decided that a floor the user states is a floor). In 9 of the 10 sessions of the pilot in which the persona had a floor, the client filtered on the top of the
// pay range (basis max) in at least one call, and in 95 of the 139 calls that had a pay condition; 413 of the 1,031 postings those calls returned (40%) reached the floor only by the top of their range
// (the bottom was under it). A user who says 年収600万以上 means a floor: the bottom of the range, which is the default basis. Basis max is for a user who has agreed to see ranges that merely reach the
// floor, and with too few results the model says so and asks before it relaxes anything. The words are in THE GUIDANCE of tools.mjs: the guide, the short rules of the descriptions and the descriptions of the
// arguments of the tools that have a salary filter. The rules are English and the examples Japanese, as before. At the tool-handler boundary, over a made-up file that has every optional table.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFullFixtureDb } from './testdb.mjs';

const { GUIDE_VERSION, PAY_FLOOR_RULE } = await import('./tools.mjs');
const { tmp, open, t } = await createHarness();

const fullDb = async () => (await makeFullFixtureDb(join(tmp.dir, 'full'))).path;
const guideOf = async (service, topic) => (await service.tools.job_search_guide.handler({ topic })).content[0].text;
const PAY_SHORT = 'A pay floor the user states is basis min, the default (max only with their agreement).';

t.legacy('the guide has a new version: the day of this change', () => {
  assert.equal(GUIDE_VERSION, '2026-12-01b', '2026-12-01b, the second change of that day: the example of a company\'s domain in the topic privacy is a made-up one; 2026-12-01: the examples and questions of the guide were reworded (the first example of the topic requests, four questions of the bank of the topic companies), and the topic rules names no private note; 2026-10-31: the topic notices names wrong_company; the first change of 2026-10-29 makes "20 more" a target and not a cap (for a client at its default effort); the topic directions says that include_unstated: true relaxes every condition of the call (the third change of 2026-10-28); the second change of 2026-10-28 is that the public version does not send the client to the url of every posting, the first that japanese asking not_required and visa are strict by default (the topic directions says so); the guide changed twice on 2026-10-27 (the review of the requirement lines and the small fixes of the re-review (the closing list names a language the user asked for); requirements_preferred, the marks of a language the user asked for, the wording of the public version, the daily counts only over HTTP) and twice on 2026-10-26: requirements and experience_gap in get_job and the results, the public version (--source-text excerpt: no text, short quotes and a link), the filters that no longer cut on an inference, then the privacy topic names the daily counts; before that it changed seven times on 2026-10-24: the notices topic names the reason company_closed, guidance v3 is the second change, the wording that its three pre-deploy reviews asked for the third to the fifth, guide v3.1 (the closing list of what was read, the level marks) the sixth, and its review the seventh; on 2026-10-23 the companies and failures topics said what company_match and the refusal of an unknown company mean (a company that is not in the data must never become another)');
  assert.match(GUIDE_VERSION, /^\d{4}-\d{2}-\d{2}[a-z]?$/, 'the day of the last change, and a letter for a second change of the same day (as the serving files are named)');
});

t.legacy('the argument that sets a salary says what a floor is: the bottom of the range, the default basis; max only after the user agrees; with too few results, say so and ask first', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const salary = service.tools.filter_jobs.inputSchema.shape.salary.description;
  assert.match(salary, /^Pay in yen that reaches at_least in its period\. A floor the user states \(年収600万以上\) is basis min, the default \(the bottom of the stated range reaches it\); basis max \(the top reaches it, so a range that starts lower passes\) only after the user agrees to see those; with too few results, say so and ask first\. One stated figure is both\./);
  assert.match(salary, /A posting that states no salary is left out \(not_stated\.salary counts them; include_unstated: true lists them\)$/, 'and what it said before is still there');
  assert.match(salary, /A posting that states its pay in another period is not compared/);
});

t.legacy('the tools that take a filter say it where the filter is described: search_jobs in the text of the filter, the others in the pointer that carries the two rules a model must follow', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  assert.match(service.tools.search_jobs.inputSchema.shape.filter.description, /A salary condition leaves out postings that state no salary \(include_unstated: true lets them through\); a pay floor the user states is basis min, the default;/);
  for (const name of ['match_resume', 'similar_jobs', 'search_by_meaning']) {
    const pointer = service.tools[name].inputSchema.shape.filter.description;
    assert.ok(pointer.includes('A salary condition leaves out postings that state no salary; a pay floor the user states is basis min, the default; use new_grad: true only for a new graduate.'), `${name}: ${pointer}`);
  }
});

t.legacy('the short rules of the descriptions carry it for the tools that name the salary filter: filter_jobs and search_by_meaning; a file without the extracted fields has no salary filter and no sentence about it', async () => {
  assert.equal(PAY_FLOOR_RULE, PAY_SHORT);
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  for (const name of ['filter_jobs', 'search_by_meaning']) assert.match(service.tools[name].description, new RegExp(`${PAY_SHORT.replace(/[().]/g, '\\$&')} Guide: job_search_guide`), `${name} says it, with its other rules and before the pointer to the guide`);
  const plain = await open();
  assert.match(plain.tools.filter_jobs.description, /not in this database yet/, 'this file has no extracted fields');
  assert.ok(!plain.tools.filter_jobs.description.includes(PAY_SHORT) && !plain.tools.search_by_meaning.description.includes(PAY_SHORT), 'so the rule about a salary is not said');
});

t.legacy('the guide says it in the topics a model reads when it asks, searches and relaxes: interview, directions, results, failures, rules and examples', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  assert.match(await guideOf(service, 'interview'), /^- the pay: the lowest they would accept, per month or per year\. That is a floor: filter on the bottom of the range \(basis min, the default\)$/m);
  assert.match(await guideOf(service, 'directions'), /A pay floor the user states \(年収600万以上\) is basis min, the default; use basis max only after the user agrees to see ranges that merely reach it\./);
  const results = await guideOf(service, 'results');
  assert.match(results, /^- applied: how a condition was read\. For a salary it gives the basis of each alternative: min \(the bottom of the stated range reaches the figure\) or max \(the top does, so 430万～660万 passes a floor of 550万\)\.$/m);
  const failures = await guideOf(service, 'failures');
  assert.match(failures, /^Too few results: say so and ask the user before relaxing a condition they stated; a pay floor goes last, and basis max \(ranges that merely reach it\) only with their agreement\. Say how many fit and which condition removed the rest\. Before that, read more of the lists you have: fewer than 10 postings read is not yet too few\. Postings that miss one condition are shown after the ten with their ×, not dropped\.$/m);
  const rules = await guideOf(service, 'rules');
  assert.match(rules, /^\d+\. A pay floor the user states is a floor: filter on the bottom of the range \(basis min, the default\)\. Use basis max only after the user agrees to see ranges that merely reach it\. With too few results, say so and ask before relaxing any condition they stated\.$/m);
  const examples = await guideOf(service, 'examples');
  assert.match(examples, /年収600万以上.*salary \[\{"at_least": 6000000, "period": "year"\}, \{"at_least": 500000, "period": "month"\}\], with basis left out \(min\)\./);
});

t.legacy('the languages stay as they were: the rules are English, the examples of queries and of floors are Japanese, and the guide still fits a page', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  for (const topic of ['interview', 'directions', 'results', 'failures', 'rules', 'examples']) {
    const text = await guideOf(service, topic);
    assert.ok(text.length >= 500 && text.length <= 8_000, `${topic} is ${text.length} characters`);
  }
  const rules = await guideOf(service, 'rules');
  const rule = rules.split('\n').find((line) => line.includes('A pay floor the user states is a floor'));
  assert.ok(rule && !/[぀-ヿ一-鿿]/.test(rule), 'the rule has no Japanese in it');
});
