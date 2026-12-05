// Run: node --test mcp/guidance-v2.test.mjs
// Guidance v2 (the specification of the retrieval pilot, 2026-10-21). What the pilot found: the shortlists held 7.2 postings on average where 10 fit, no answer marked a condition,
// the level was not in the requests, the user's conditions were set exactly in 31% of the calls, and the text said to read "3 to 5" postings where the clients read 17.6. The text now asks for a shortlist of 10
// when 10 fit, best first, a mark for each key condition (○ met, △ not stated, × not met; a pay range that reaches the floor only with its top is △), a check of the level, the level and the first preference in
// the request, the user's conditions as given, and 15 to 25 reads. The long text is in the guide topics (each between 500 and 8,000 characters); the listing carries three short rules and two argument texts.
// Guidance v3 (2026-10-24; guidance-v3.test.mjs) replaced the sentences of the guide that cut a posting for its years or its level (a × for more than two years, "a posting fits when ... and not the level is ×",
// the experience condition for a career changer) and added the flags, the 20 more and the requirement lines; the assertions below are the ones of this file that still hold, and the sentences v3 replaced are
// held, in their new words, by guidance-v3.test.mjs.
// At the tool-handler boundary, over a made-up file that has every optional table and column, in both modes.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFullFixtureDb } from './testdb.mjs';
import { GUIDE_TOPICS, GUIDE_VERSION } from './tools.mjs';

const { tmp, open, t } = await createHarness();
const fullDb = async () => (await makeFullFixtureDb(join(tmp.dir, 'full'))).path;
const topic = async (service, name) => (await service.tools.job_search_guide.handler({ topic: name })).content[0].text;

t.legacy('the guide has a new version: the day of the last change', () => {
  assert.equal(GUIDE_VERSION, '2026-12-01b', '2026-12-01b, the second change of that day: the example of a company\'s domain in the topic privacy is a made-up one; 2026-12-01: the examples and questions of the guide were reworded (the first example of the topic requests, four questions of the bank of the topic companies), and the topic rules names no private note; 2026-10-31: the topic notices names wrong_company; the first change of 2026-10-29 makes "20 more" a target and not a cap (the overview, the topic present and the first example: for a client at its default effort); the third change of 2026-10-28 says in the topic directions that include_unstated: true relaxes every condition of the call; the change that the public version no longer tells the client to read every posting at its url (2026-10-28, the topics coverage and results) is the second, the rule of the owner that japanese asking not_required and visa are strict by default (the topic directions says so) the first; the first change of 2026-10-27 is the review of the requirement lines (requirements_preferred, the marks of a language the user asked for, the wording of the public version, the daily counts only over HTTP), the second the re-review (the closing list names a language the user asked for); on 2026-10-26 the first change is the bundle of the public version (requirements, experience_gap, the filters that no longer cut on an inference, the excerpt mode), the second the line of the privacy topic about the daily counts; guidance v2 was 2026-10-21 (the wording of the pre-deploy review was the second change of that day, the legend and the definition of fit the third); the texts of the company argument and of company_match (a company that is not in the data must never become another) are the first change of 2026-10-23, the reason company_closed in the notices topic the first of 2026-10-24, guidance v3 the second, the wording that its three pre-deploy reviews asked for the third to the fifth, guide v3.1 (the closing list, the level marks) the sixth, and its review (the reasons of the closing list, the level in either direction) the seventh');
});

t.legacy('the listing carries the three short rules: read until 10 fit and show 10 marked (search_by_meaning), mark each key condition (get_job), the level and the first preference in a request (the argument)', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const meaning = service.tools.search_by_meaning.description;
  assert.match(meaning, /read the best of each direction with get_job \(15 to 25 in all, until 10 fit\) before you explain the fit or recommend anything, and cite each posting with its url and date_posted\. Show 10 when 10 fit \(no × on a condition the user set; years and level are never ×: a gap is a fact to report\), best first, each key condition marked ○ met, △ not stated or met in part, × not met; a posting with a concern stays, flagged\./);
  assert.match(service.tools.get_job.description, /Mark each key condition of the user ○ met, △ not stated or met in part \(a pay range that reaches the floor only with its top is △\), × not met \(years and level are never ×\); marks describe the text, not a chance\./);
  assert.equal(service.tools.search_by_meaning.inputSchema.shape.request.description, 'One short request about one direction: the role, the level wanted (シニア, リード, 未経験歓迎) and the user\'s first preference (at most 200 characters on 3 lines)');
  assert.match(service.tools.filter_jobs.inputSchema.shape.experience.description, /^The years of experience the user has in the kind of work they look for\. years: names them; every result then shows experience_gap/, 'the cut is an opt-in now: the argument no longer tells a career changer to set it');
  assert.match(service.tools.job_search_guide.description, /reading results and notices, showing the shortlist, checking a company, what never to do\./);
  // the legal-sensitive wording stays next to the new rules
  assert.match(meaning, /never the only postings that exist or the user's only options: say so/);
  assert.match(meaning, /Never estimate the user's chance of being hired/);
  assert.match(service.tools.get_job.description, /Never estimate the user's chance of being hired, and never apply to or contact an employer for the user\./);
});

t.legacy('"3 to 5" and "the best few" are gone, from the listing and from the guide: the text asks for 15 to 25 reads', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  for (const tool of Object.values(service.tools)) assert.doesNotMatch(tool.description, /top 3-5|best few|3 to 5 postings|best 3 to 5/i, tool.name);
  assert.match(service.tools.match_resume.description, /The passage is a preview only: read the best of each direction with get_job before you explain the fit or recommend anything\./);
  assert.match(service.tools.similar_jobs.description, /Read the best of each direction with get_job and cite url and date_posted before recommending\./);
  for (const name of GUIDE_TOPICS) assert.doesNotMatch(await topic(service, name), /best 3 to 5|3 to 5 postings|3 to 5 results/, `topic ${name}`);
  const overview = await topic(service, 'overview');
  assert.match(overview, /^4\. Read postings with get_job, from the top of each direction \(15 to 25 reads is usual\)\./m, 'the reads: v3 words the rest of the step (guidance-v3.test.mjs)');
  assert.match(overview, /^5\. Before you write the answer, compare all the postings you read that fit, not only the first ones: show the best 10, best first, with a mark for each condition the user set/m);
  assert.match(overview, /^- interview: what to ask the user before searching; the conditions as given$/m);
  assert.match(overview, /^- results: totals, paging, not_stated, facets, folding, partial, scores, extracted fields, marks$/m);
});

t.legacy('interview: the user\'s conditions as they gave them and a guess about the user is not a condition (v3 took the years out of the list of conditions: guidance-v3.test.mjs); requests: the level and the first preference in each request, one request for each direction', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const interview = await topic(service, 'interview');
  assert.match(interview, /^Take the user's conditions exactly as they gave them: place, employment type, pay \(a floor, on the bottom of the range\), remote work, visa\. If you cannot ask, do not turn a guess about the user \(no business English, no weekend work\) into a condition: say it in the answer as an assumption, search without it, and do not mark postings against it \(marks are for the conditions the user set, topic present\)\. /m);
  assert.ok(interview.indexOf('Take the user\'s conditions exactly') < interview.indexOf('Do not ask for a resume, a name'), 'the paragraph is before the line on the resume');
  const requests = await topic(service, 'requests');
  assert.match(requests, /^Put into each request the role, its level and the user's first preference: the words a posting uses for the level \(シニア, リード, マネージャー, 主任; 未経験可, 未経験歓迎, 第二新卒\) and, when postings tend to state it, the preference \(自社開発, 土日祝休み, 残業少なめ, 転勤なし\)\. Send one request for each direction, then the same direction in other words; do not mix two directions in one request\. Examples with a level:$/m);
  for (const example of ['シニア テックリード バックエンド開発 Go AWS 自社プロダクト 東京都内', '経理補助 経理 未経験可 研修あり 残業少なめ 愛知県', '品質保証 リーダー候補 ISO13485 医療機器 業界未経験可 大阪', '企画 マーケティング 27卒 総合職 配属 東京']) assert.ok(requests.includes(`- ${example}`), example);
  assert.match(requests, /^search_jobs ignores case, width and compatibility forms \(３年, ｱｲ, ㈱\) and dash and tilde variants; the katakana ー stays a letter; a term is found inside longer words \(java finds JavaScript\), except that a 2-letter term like AI must stand alone\.$/m, 'the details cut from the description of search_jobs are here');
  const directions = await topic(service, 'directions');
  assert.match(directions, /^Set the user's conditions exactly as they gave them \(place, employment type, pay on the bottom of the range, remote work, visa\) in every search, and no condition they did not give\. /m);
  assert.match(directions, / A condition leaves out the postings that do not state the field \(topic results, not_stated\), except english, and japanese unless it asks not_required: what an employer asks of an applicant is a fact to show, so those let the postings that state nothing through \(extracted has no value for them\), and include_unstated: false keeps only the postings that state it, for a user who needs a language stated\. A user who cannot work in Japanese asks japanese: not_required \(with either, if English will do\), and a posting that states nothing about Japanese is then left out; so is one that states nothing about a visa when visa: true is asked\. not_stated counts them, and include_unstated: true brings them back, to be marked △; it relaxes every condition of the call, not only these, so its total can be far larger than their count\. When another condition hides many postings, keep it, add include_unstated: true, and mark what a posting does not state △ \(topic present\) instead of dropping the condition\. A pay floor the user states \(年収600万以上\) is basis min, the default; use basis max only after the user agrees to see ranges that merely reach it\.$/m);
});

t.legacy('results: the mark for pay and the line on the pages; present: the order and the line on a guess about the user; the lines that v3 reworded (the other marks, the shortlist, the legend, the table) are in guidance-v3.test.mjs', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const results = await topic(service, 'results');
  assert.match(results, /^Marks, from the fields of a result \(confirm with get_job before a ○ on pay, remote or visa: a model read them\)\. /m);
  assert.match(results, /^- pay: extracted\.salary \{min, max, period\} against the floor in the same period\. ○ min reaches the floor\. △ no salary, or min below the floor and max at or above it \(a range that reaches the floor only with its top\)\. × max below the floor\.$/m);
  assert.match(results, /^- closed_in_text, valid_through_passed and page_type jd_list: put last, and say why\.$/m);
  assert.ok(results.indexOf('Marks, from the fields') < results.indexOf('- get_job gives a long text in pages of'), 'before the line on the pages of get_job');
  const present = await topic(service, 'present');
  assert.match(present, /^Order: first the postings with ○ on every condition the user set and the user's first preference met; then those with a △ on one of them; last those that miss the first preference\. Years, level and flags never move a posting down\. Say that the order is how well the text states and meets the user's conditions, never their chance of being hired\.$/m);
  assert.match(present, /^\| # \| Company \| Title \| Place \| Type \| Pay as stated \| Marks \| /m, 'the table has a Marks column');
  assert.match(present, /^- A guess about the user that you did not turn into a condition \(topic interview\) is said as an assumption and is not marked\.$/m);
  for (const kept of ['- Pay as stated:', '- Why it may fit:', '- Flags:', '- Link and date:', 'Say at the top that these are examples of what matched: not all the postings that exist, and not the user\'s only options.', 'Citations:']) assert.ok(present.includes(kept), `the old line stays: ${kept}`);
});

t.legacy('failures: the old sentence about too few results stays (v3 added one); examples: a third example for a career changer with a floor (v3 reworded its steps: guidance-v3.test.mjs)', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const failures = await topic(service, 'failures');
  assert.match(failures, /^Too few results: say so and ask the user before relaxing a condition they stated; a pay floor goes last, and basis max \(ranges that merely reach it\) only with their agreement\. Say how many fit and which condition removed the rest\. Before that, read more of the lists you have: fewer than 10 postings read is not yet too few\. /m);
  const examples = await topic(service, 'examples');
  assert.match(examples, /^Example 3\. "アパレルの店長を6年やってきました。法人営業に挑戦したいです。大阪府か兵庫県、正社員、年収450万円以上。"$/m);
  assert.match(examples, /"salary": \[\{"at_least": 4500000, "period": "year"\}, \{"at_least": 375000, "period": "month"\}\]/);
});

t.legacy('every topic stays within a page, the guide is longer than the specification said, and no rule of the law was added', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  let total = 0;
  for (const name of GUIDE_TOPICS) {
    const text = await topic(service, name);
    total += text.length;
    assert.ok(text.length >= 500 && text.length <= 8_000, `${name} is ${text.length} characters`);
  }
  assert.ok(total > 31_000, `the guide is ${total} characters (the specification: 27,527 to 32,614 on its file; 34,704 before guidance v3, which has its own bound: guidance-v3.test.mjs)`);
  const rules = await topic(service, 'rules');
  assert.equal((rules.match(/^\d+\. /gm) ?? []).length, 14, 'fourteen rules, as before (match_resume is offered)');
});
