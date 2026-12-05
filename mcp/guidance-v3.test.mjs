// Run: node --test mcp/guidance-v3.test.mjs
// Guidance v3 (the owner's decision of 2026-10-24, on top of the guidance before it). The owner answered the 27 places where a simulated client and the judge disagreed and stated the principle: do not
// hold the requirements of a posting so hard; one more is better than one fewer; the user's AI and the user judge what is missing; years need not be held hard either; return the facts. The guide now says it:
// the requirement lines as written and what is stated and what is not; a posting with a concern (a shift, an old date, a language, an age cap, more years than the user has) stays and is flagged; the
// assistant never decides that the user does not qualify; no cut on years or level (never a ×, no experience condition); a condition met in part is a △; the ten read in full, then up to 20 more marked
// 未細看, and about how many the searches found in all; the best ten of everything read that fits, not the first ten.
// Only the guide changed: job_search_guide answers from guideOf, which is not in the listing a client holds (listing-frozen.test.mjs holds that), so clients need not reconnect.
// At the tool-handler boundary, over a made-up file that has every optional table and column, in both modes.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHarness } from './harness.mjs';
import { makeFullFixtureDb } from './testdb.mjs';
import { GUIDE_TOPICS, GUIDE_VERSION } from './tools.mjs';

const { tmp, open, t } = await createHarness();
const fullDb = async () => (await makeFullFixtureDb(join(tmp.dir, 'full'))).path;
const topic = async (service, name) => (await service.tools.job_search_guide.handler({ topic: name })).content[0].text;
const lines = (text) => text.split('\n');
const guide = async (service) => Object.fromEntries(await Promise.all(GUIDE_TOPICS.map(async (name) => [name, await topic(service, name)])));

t.legacy('the guide has a new version: the first change of 2026-10-27 is the review of the requirement lines (preferred apart, the language marks, the wording of the public version), the second the small fixes of the re-review (the closing list names a language the user asked for); the second change of 2026-10-26 (the first was the bundle of the public version: requirements and experience_gap, the filters that no longer cut on an inference, the excerpt mode; the second the line of the privacy topic about the daily counts); the seventh of 2026-10-24 was the review of guide v3.1 (the reasons of the closing list, the runners-up past the 20, the level in either direction, one △ for a specific must-have)', () => {
  assert.equal(GUIDE_VERSION, '2026-12-01b'); // 2026-12-01b, the second change of that day: the example of a company's domain in the topic privacy is a made-up one; 2026-12-01: the examples and questions of the guide were reworded (the first example of the topic requests, four questions of the bank of the topic companies), and the topic rules names no private note; 2026-10-31: the topic notices names wrong_company; the first change of 2026-10-29: "20 more" is a target, not a cap (for a client at its default effort; the overview, the topic present and the first example); 2026-10-28c, the third change of that day: include_unstated: true relaxes every condition of the call (topic directions); the second change of 2026-10-28: the public version does not send the client to the url of every posting; the first: japanese asking not_required and visa are strict by default; the first and the second change of 2026-10-27 were the review of the requirement lines and the re-review
  assert.match(GUIDE_VERSION, /^\d{4}-\d{2}-\d{2}[a-z]?$/);
});

t.legacy('overview: read the postings and copy what each asks of an applicant, compare everything read that fits before the answer, keep a posting with a concern and flag it, the ten read in full then up to 20 more marked 未細看 and the total; never decide that the user does not qualify', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const overview = lines(await topic(service, 'overview'));
  assert.ok(overview.includes('4. Read postings with get_job, from the top of each direction (15 to 25 reads is usual). For each, copy what it asks of an applicant (years, level, skills, languages) as it is written (get_job gives the lines under its heading of must-haves as requirements), and say what it does not state. Check the companies of the best with get_company (topic companies).'));
  assert.ok(overview.includes('5. Before you write the answer, compare all the postings you read that fit, not only the first ones: show the best 10, best first, with a mark for each condition the user set (○ met, △ in part or not stated, × not met), the url and the date of every posting. Keep a posting that has a concern (a shift, an old date, a language, an age cap, more years than the user has) and flag it. Then list 20 more, fewer only when the searches did not return that many that match the user\'s conditions by their fields (次点 first, the postings you read that fit but did not make the ten; then 未細看, ones from the search results you already have that you did not read in full: no get_job for them, one line each with what the result fields say, the url and the day) and say about how many postings the searches found in all. Every other posting you read in full goes in a closing list, 「読んだが外したもの」, with its url and a few words why: nothing you read is left out of the answer unsaid. Say that these are examples of what matched, not everything that exists (topic present).'));
  assert.ok(overview.includes('Never: estimate the user\'s chance of being hired or decide that they do not qualify; judge an employer; invent pay or overtime; send a resume, a name or contact details; apply to or contact an employer for the user (topic rules).'));
  assert.ok(overview.includes('- present: the shortlist (10, best first, marks, flags), the 20 more, the closing list of what was read and left out, its table, and citations'));
  assert.ok(overview.includes('- results: totals, paging, not_stated, facets, folding, partial, scores, extracted fields, marks'));
  assert.ok(overview.includes('- interview: what to ask the user before searching; the conditions as given'));
  assert.ok(overview.some((line) => line === `Guide version ${GUIDE_VERSION}.`));
});

t.legacy('interview: years are put beside what a posting asks, to show the gap, never to cut a posting; and the years are no condition of the search', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const interview = lines(await topic(service, 'interview'));
  assert.ok(interview.includes('Take the user\'s conditions exactly as they gave them: place, employment type, pay (a floor, on the bottom of the range), remote work, visa. If you cannot ask, do not turn a guess about the user (no business English, no weekend work) into a condition: say it in the answer as an assumption, search without it, and do not mark postings against it (marks are for the conditions the user set, topic present). Ask how many years the user has in the kind of work they want, and what they did before: you will put them beside what a posting asks, to show the gap and never to cut a posting (topic results).'));
  assert.ok(interview.indexOf('Do not ask for a resume, a name, contact details or the names of the employers they worked for. If the user pastes a resume anyway, read it yourself, take from it only what bears on the job to find (skills, years, field, level), and go on with short requests (topic requests).') > interview.findIndex((line) => line.startsWith('Take the user\'s conditions exactly')), 'the paragraph is before the line on the resume');
});

t.legacy('directions: no cut on years (max_years only when the user asks; experience {years: N} gives the gap and leaves nothing out); english, and japanese unless it asks not_required, let the postings that state nothing through (by the rule of the owner a user who cannot work in Japanese, and a visa, leave them out); the conditions the user set are in every search, and a condition that hides postings gets include_unstated and a △', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const directions = lines(await topic(service, 'directions'));
  assert.ok(directions.some((line) => line.startsWith('- filter_jobs: conditions (place, pay, remote work, languages, company type, new graduates) and counts.')), 'years of experience is not offered as a condition to set');
  assert.ok(directions.includes('Set the user\'s conditions exactly as they gave them (place, employment type, pay on the bottom of the range, remote work, visa) in every search, and no condition they did not give. Do not set max_years in the experience condition unless the user asks to leave out the postings that ask for more years: a gap in years is a fact to show, not a reason to leave a posting out (topic results). To have the gap made for you, give the user\'s years as experience {years: N}: nothing is left out, and every result that states its years shows experience_gap, the years it asks less N. A condition leaves out the postings that do not state the field (topic results, not_stated), except english, and japanese unless it asks not_required: what an employer asks of an applicant is a fact to show, so those let the postings that state nothing through (extracted has no value for them), and include_unstated: false keeps only the postings that state it, for a user who needs a language stated. A user who cannot work in Japanese asks japanese: not_required (with either, if English will do), and a posting that states nothing about Japanese is then left out; so is one that states nothing about a visa when visa: true is asked. not_stated counts them, and include_unstated: true brings them back, to be marked △; it relaxes every condition of the call, not only these, so its total can be far larger than their count. When another condition hides many postings, keep it, add include_unstated: true, and mark what a posting does not state △ (topic present) instead of dropping the condition. A pay floor the user states (年収600万以上) is basis min, the default; use basis max only after the user agrees to see ranges that merely reach it.'));
});

t.legacy('results: the marks describe the text and never say whether the user qualifies; a condition met in part is a △; years and level are facts and never a ×; a concern is a flag and not a mark', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const results = lines(await topic(service, 'results'));
  assert.ok(results.includes('Marks, from the fields of a result (confirm with get_job before a ○ on pay, remote or visa: a model read them). They describe the text, never whether the user qualifies.'));
  assert.ok(results.includes('- pay: extracted.salary {min, max, period} against the floor in the same period. ○ min reaches the floor. △ no salary, or min below the floor and max at or above it (a range that reaches the floor only with its top). × max below the floor.'));
  assert.ok(results.includes('- place, employment, remote (extracted.remote), visa (extracted.work_authorization), and japanese or english when the user set one: ○ stated and met (hybrid, if the user accepts hybrid). △ not stated (place_estimated, the head office, is not stated), or met in part (several workplaces, some in the wanted place; remote work when the user limits office days and the posting states no days, or more than the limit; 紹介予定派遣). × stated and not met.'));
  assert.ok(results.includes('- years: the must-have the posting asks (extracted.experience_years, or the text), as written, beside the user\'s years. ○ nothing is asked, or the user has the years or is a year or two short. △ the posting asks more, or a kind of experience the user\'s account does not show (copy the line). Never ×: a gap in years is a fact to show, not a reason to leave a posting out. A career changer has 0: put 未経験可 or 未経験歓迎 in the request, and keep the postings that ask for years, with their line.'));
  assert.ok(results.includes('- level: ○ unless the posting states a rank or seniority the user plainly does not hold (a manager\'s post for one who never led; new graduates only; a junior role for a senior person): △. A rank in the title (候補, マネージャー, リーダー, 責任者), a hiring tag (中途採用) and abstract words are no reason for △. A specific must-have the profile does not show (a skill with years, a licence): one △ 看不出, none on the years. Never ×.'));
  assert.ok(results.includes('- concerns that are no condition of the user (shift work, an old date_posted, a language asked, an age cap, office days, a required stack, 紹介予定派遣): not marks, but Flags with the words of the posting (topic present); they never remove a posting.'));
  assert.ok(results.includes('- closed_in_text, valid_through_passed and page_type jd_list: put last, and say why.'));
  const text = results.join('\n');
  assert.ok(text.indexOf('Marks, from the fields') < text.indexOf('- get_job gives a long text in pages of'), 'before the line on the pages of get_job');
  // what v2 said is gone: a × for more than two years, a × for a clearly different level, and the advice to set max_years: 0
  assert.ok(!text.includes('× more than two years above'));
  assert.ok(!text.includes('× clearly different'));
  assert.ok(!text.includes('set experience max_years: 0'));
});

t.legacy('present: the ten read in full and compared, the near misses after them, the 20 more marked 未細看 with the total, the order, the legend, and a table that has the requirement lines and the flags', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const present = lines(await topic(service, 'present'));
  assert.ok(present.includes('Shortlist. Show 10 postings (or the number the user asks for) that you read in full, best first. A posting fits when no condition the user set (place, employment type, pay, remote work, visa, and a language when they ask for one) is × on what the posting states. Years, level, skills, languages (unless the user asks), shift work, an age cap and an old date are never a reason to leave a posting out: they are facts to show, and flags (below). Before you write the answer, put together all the postings you read that fit and compare them: the ten are the best of them, not the first ten you read. To get to 10, read more (15 to 25 get_job calls in all), from the top of each direction.'));
  assert.ok(present.includes('If fewer than 10 fit, show those, say how many there are and which of the user\'s conditions removed the rest, say what relaxing it would add, and ask before you relax it. Show the postings that miss one condition after the ten, each with its ×, in place of leaving them out.'));
  assert.ok(present.includes('After the ten, list 20 more, each with its url and day; fewer only when the searches did not return that many that match the user\'s conditions by their fields. First the postings you read in full that fit but did not make the ten, marked 次点 (any past the 20 go in the closing list, marked 次点 too); then postings from the search results you already have that match the user\'s conditions by their fields and that you did not read in full, each marked 未細看, with only what the result fields say (no get_job for them: one line each, the url and the day). Then say about how many postings the searches found in all (the totals), so that the user knows how much is not shown. Only the ten are the shortlist.'));
  assert.ok(present.includes('Last, 「読んだが外したもの」: every posting you read in full that is not shown above (not in the ten, not among the near misses after them, not in the 20 more), one short line each, with its url in full, as the tool gave it (not shortened, not only behind a link text), and a few words why it is out: 次点 (it fits, but the 20 more are full), × on more than one condition the user set (place, employment, pay, remote work, visa, a language they asked for), a copy of another posting, a careers page that is no posting, taken out of jobContext (say what the notice says: not necessarily closed), or the like. A posting flagged closed_in_text or valid_through_passed is not out: it stays above, last, with its flag. Before you send the answer, go through your get_job calls one by one: each is in the ten, among the near misses, in the 20 more or in this list. A posting that is named without its url is as good as missing: the user cannot open it.'));
  assert.ok(present.includes('Order: first the postings with ○ on every condition the user set and the user\'s first preference met; then those with a △ on one of them; last those that miss the first preference. Years, level and flags never move a posting down. Say that the order is how well the text states and meets the user\'s conditions, never their chance of being hired.'));
  assert.ok(present.includes('Legend: put one line above the first table, in the user\'s language, that says what the marks mean: ○ the posting states it and it meets the condition (for years and level, ○ also when nothing is asked), △ it does not state it, or meets it only in part (a pay range that reaches the floor only with its top; several workplaces of which some are the wanted place; more years than you have, beyond a year or two; a must-have your profile does not show: 看不出, cannot tell), × it states something that does not meet it.'));
  assert.ok(present.includes('| # | Company | Title | Place | Type | Pay as stated | Marks | Asks of the applicant | Why it may fit | Flags | Link and date |'));
  assert.ok(present.includes('- Marks: a symbol for each condition the user set (place, employment, pay, remote, visa, and a language they asked for), for the years, the level and the first preference, written as its name in the user\'s language and the symbol (年収△ リモート○ 経験△). ○ the posting states it and it meets the condition (years: nothing is asked, or the user has it, or is a year or two short; level: ○ unless the posting states a rank or seniority that the user plainly does not hold, in either direction). △ the posting does not state it, or meets it only in part, or (years and level) asks for more than the user has, beyond a year or two: say what. A specific must-have that the profile does not show (a skill with years, a licence) is one △, on the level, with the note 看不出 (cannot tell from the profile; say it in the user\'s language), and none on the years. A rank in the title (候補, マネージャー, リーダー, 責任者) is no reason for a level △ by itself. × the posting states something that does not meet a condition the user set. Years and level are never ×.'));
  assert.ok(present.includes('- Asks of the applicant: the must-have lines of the posting as written (years, the kind of experience, skills, languages), short: get_job gives them as requirements, and "not stated" where the posting states none; what the posting calls welcome (歓迎, 優遇) is requirements_preferred: say it apart, never as a must-have; a line that says nothing is required (特になし, 不問, 未経験歓迎) is a must-have line, shown as it is; the user\'s own years beside it when they differ (experience_gap is the difference, when the call gave experience {years: N}). Never a verdict that the user does or does not qualify: the user and their AI decide.'));
  assert.ok(present.includes('- Flags: valid_through_passed, closed_in_text, new_grad_kind, not_extracted, a removal notice of the company, and the concerns of the posting that are no condition of the user: shift work, an age cap, an old date_posted (say the day), a language asked, days in the office, a required stack, terms such as a trial period or 紹介予定派遣, a condition that only the text states. A flag stays with the posting: it is never a reason to take it out.'));
  assert.ok(present.includes('- A guess about the user that you did not turn into a condition (topic interview) is said as an assumption and is not marked.'));
  for (const kept of ['- Pay as stated:', '- Why it may fit:', '- Link and date:', 'Say at the top that these are examples of what matched: not all the postings that exist, and not the user\'s only options.', 'Citations:']) assert.ok(present.some((line) => line.startsWith(kept)), `the old line stays: ${kept}`);
  const text = present.join('\n');
  assert.ok(!text.includes('and not the level is ×'), 'v2 left out a posting whose level was ×');
  assert.ok(!text.includes('do not fill the list with ×'));
});

t.legacy('failures and examples: the near misses are shown and not dropped; reads are compared before the ten are taken; the career changer\'s example sets no experience condition and keeps the posting that asks for years, with its line', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const failures = lines(await topic(service, 'failures'));
  assert.ok(failures.includes('Too few results: say so and ask the user before relaxing a condition they stated; a pay floor goes last, and basis max (ranges that merely reach it) only with their agreement. Say how many fit and which condition removed the rest. Before that, read more of the lists you have: fewer than 10 postings read is not yet too few. Postings that miss one condition are shown after the ten with their ×, not dropped.'));
  const examples = lines(await topic(service, 'examples'));
  assert.ok(examples.includes('4. get_job from the top of each request (15 to 25 reads); compare all you read that fit and take the best 10; get_company on one or two (topic companies). A valid_through_passed flag or a removal notice goes in the table (topic notices).'));
  assert.ok(examples.includes('5. Present the table (topic present): 10 examples of what matched, each with marks (年収○ リモート△ 経験△), what it asks of the applicant (経験3年以上; 年数の記載なし), flags, url and date; pay as stated; then 20 more (次点 for those you read, 未細看 for the rest, one line each from the result fields), about how many the searches found in all, and 「読んだが外したもの」 with the url of every other posting you read.'));
  assert.ok(examples.includes('Example 3. "アパレルの店長を6年やってきました。法人営業に挑戦したいです。大阪府か兵庫県、正社員、年収450万円以上。"'));
  assert.ok(examples.includes('1. The user has no years of sales; that is a fact to show, not a condition: do not cut on experience (no max_years). filter {"prefecture": ["大阪府", "兵庫県"], "employment": ["regular"], "salary": [{"at_least": 4500000, "period": "year"}, {"at_least": 375000, "period": "month"}]}.'));
  assert.ok(examples.includes('3. Read 15 to 25 postings and take the best 10 of everything read that fits. Mark pay ○ when the bottom is 450万 or more, △ when no pay is stated or the range starts below 450万, × when its top is below. Copy what each asks: 未経験可 first; a posting that says "法人営業 3年以上" stays, with that line and the user\'s "6 years in a shop, none in sales" beside it under Asks of the applicant, and 経験△: the user decides.'));
  assert.ok(examples.includes('4. Show 10, the ones with ○ on every condition the user set first, then those with a △ there (経験△ moves no posting down). If only 6 fit, say so, name the condition that removed the rest, and ask before relaxing it; show the postings that miss one condition after them. Every other posting you read goes in 「読んだが外したもの」 with its url and a few words why.'));
  assert.ok(!examples.join('\n').includes('"max_years": 0'), 'v2 set max_years: 0 for the career changer');
  assert.ok(!examples.join('\n').includes('× when 法人営業 3年以上'));
});

t.legacy('guide v3.1, silent drops (two decisions of the owner, 2026-10-24): every posting read in full is in the answer: in the ten, among the near misses, in the 20 more (the runners-up it read first, 次点, then the ones it did not read, 未細看), or in a closing list 「読んだが外したもの」 with its url in full and a few words why; the overview and the examples say it too', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const present = await topic(service, 'present'), overview = await topic(service, 'overview'), examples = await topic(service, 'examples');
  // the closing list: what goes in it, what each line has, and the check that the client makes before it sends the answer
  for (const phrase of [
    'Last, 「読んだが外したもの」: every posting you read in full that is not shown above (not in the ten, not among the near misses after them, not in the 20 more), one short line each,',
    'with its url in full, as the tool gave it (not shortened, not only behind a link text)',
    'and a few words why it is out: 次点 (it fits, but the 20 more are full), × on more than one condition the user set (place, employment, pay, remote work, visa, a language they asked for), a copy of another posting, a careers page that is no posting, taken out of jobContext (say what the notice says: not necessarily closed), or the like.',
    'A posting flagged closed_in_text or valid_through_passed is not out: it stays above, last, with its flag.',
    'Before you send the answer, go through your get_job calls one by one: each is in the ten, among the near misses, in the 20 more or in this list.',
    'A posting that is named without its url is as good as missing: the user cannot open it.',
  ]) assert.ok(present.includes(phrase), phrase);
  // the 20 more: what was read comes first
  assert.ok(present.includes('After the ten, list 20 more, each with its url and day; fewer only when the searches did not return that many that match the user\'s conditions by their fields. First the postings you read in full that fit but did not make the ten, marked 次点 (any past the 20 go in the closing list, marked 次点 too); then postings from the search results you already have that match the user\'s conditions by their fields and that you did not read in full, each marked 未細看, with only what the result fields say (no get_job for them: one line each, the url and the day).'));
  // the overview and the two examples that show the answer
  assert.ok(overview.includes('Then list 20 more, fewer only when the searches did not return that many that match the user\'s conditions by their fields (次点 first, the postings you read that fit but did not make the ten; then 未細看, ones from the search results you already have that you did not read in full: no get_job for them, one line each with what the result fields say, the url and the day)'));
  assert.ok(overview.includes('Every other posting you read in full goes in a closing list, 「読んだが外したもの」, with its url and a few words why: nothing you read is left out of the answer unsaid.'));
  assert.ok(examples.includes('then 20 more (次点 for those you read, 未細看 for the rest, one line each from the result fields), about how many the searches found in all, and 「読んだが外したもの」 with the url of every other posting you read.'));
  assert.ok(examples.includes('Every other posting you read goes in 「読んだが外したもの」 with its url and a few words why.'));
  // the closing list asks for nothing that the guide forbids: a posting is not taken out of the answer for years, level or a flag, and the near misses stay where they were
  assert.ok(present.includes('Show the postings that miss one condition after the ten, each with its ×, in place of leaving them out.'));
  // the reasons of the closing list contradict nothing else in the guide (the review of guide v3.1): a flag never takes a posting out, a posting that is closed in its text or past its day stays, last, with the
  // flag, a removal is not a closure, and the conditions of the user are the five of the shortlist (language is none), of which a posting that misses one is already among the near misses
  const closing = present.split('\n').find((line) => line.startsWith('Last, 「読んだが外したもの」'));
  assert.doesNotMatch(closing, /closed \(closed_in_text|a removal notice|\(place, pay, employment, language\)/, 'the old reasons');
  assert.match(closing, /× on more than one condition the user set \(place, employment, pay, remote work, visa, a language they asked for\)/);
  assert.match(present, /place, employment type, pay, remote work, visa, and a language when they ask for one\) is × on what the posting states/, 'the conditions of the user, as the shortlist names them');
  assert.ok(present.includes('A flag stays with the posting: it is never a reason to take it out.'));
  assert.ok(lines(await topic(service, 'results')).includes('- closed_in_text, valid_through_passed and page_type jd_list: put last, and say why.'));
  assert.match(lines(await topic(service, 'notices')).join('\n'), /removed from jobContext/i);
});

t.legacy('guide v3.1, level marks follow the judge of v4 and the owner\'s labels of the 11 cases: ○ unless the posting states a rank or seniority the user plainly does not hold; a rank in the title is no reason for △ by itself; a specific must-have the profile does not show (a skill with years, a licence) is △ with 看不出 (cannot tell); never ×', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const level = lines(await topic(service, 'results')).find((line) => line.startsWith('- level:'));
  assert.match(level, /^- level: ○ unless the posting states a rank or seniority the user plainly does not hold \(a manager's post for one who never led; new graduates only; a junior role for a senior person\): △\./);
  assert.match(level, /A rank in the title \(候補, マネージャー, リーダー, 責任者\), a hiring tag \(中途採用\) and abstract words are no reason for △\./);
  assert.match(level, /A specific must-have the profile does not show \(a skill with years, a licence\): one △ 看不出, none on the years\. Never ×\.$/, 'one requirement, one △: the level carries 看不出, the years do not repeat it');
  assert.doesNotMatch(level, /clearly different level|about the user's level/, 'the reading of v3, which let a title or a general word make a △');
  const present = await topic(service, 'present');
  assert.ok(present.includes('(years: nothing is asked, or the user has it, or is a year or two short; level: ○ unless the posting states a rank or seniority that the user plainly does not hold, in either direction)'));
  assert.ok(present.includes('A specific must-have that the profile does not show (a skill with years, a licence) is one △, on the level, with the note 看不出 (cannot tell from the profile; say it in the user\'s language), and none on the years.'));
  assert.ok(present.includes('A rank in the title (候補, マネージャー, リーダー, 責任者) is no reason for a level △ by itself.'));
  assert.ok(present.includes('Years and level are never ×.'));
  assert.ok(present.includes('a must-have your profile does not show: 看不出, cannot tell), × it states something that does not meet it.'), 'the legend says it');
});

t.legacy('rules: still fourteen; the rule on the chance of being hired says that the assistant does not decide that the user does not qualify; each rule and its basis stay short', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const rules = lines(await topic(service, 'rules'));
  const numbered = rules.filter((line) => /^\d+\. /.test(line));
  assert.equal(numbered.length, 14, 'fourteen rules, as before (match_resume is offered)');
  const third = numbered.find((line) => line.startsWith('3. '));
  assert.ok(third.includes('Do not say that the user does not qualify: show what the posting asks, and let them decide.'), third);
  assert.match(third, /^3\. Never state a hiring probability\. Do not estimate the user's chance of being hired or of passing a selection, and read a score or a rank as likeness of text, never as a chance\. /);
  assert.match(third, /Basis: words about the chance of being hired, added to what is offered to a person, are processing \(指針第六の六\(二\)\)\.$/);
  for (const line of numbered) assert.ok(line.length <= 420, `a rule and its basis stay short: ${line.length} characters in ${line.slice(0, 60)}`);
});

t.legacy('the guide as a whole: every topic within a page, the growth is the owner\'s five changes and not more, and no sentence tells a client to leave a posting out for years, level, a shift, an age cap, a language or an old date', async () => {
  const service = await open({ db: await fullDb(), searchIndex: 'off' });
  const all = await guide(service);
  let total = 0;
  for (const name of GUIDE_TOPICS) {
    total += all[name].length;
    assert.ok(all[name].length >= 500 && all[name].length <= 8_000, `${name} is ${all[name].length} characters`);
  }
  assert.ok(total > 34_704 && total < 43_000, `the guide is ${total} characters (34,704 before guidance v3, 38,163 with it; the wording that its pre-deploy reviews asked for adds about 650, guide v3.1 about 1,950 more, the bundle of the public version about 420, the line of the privacy topic about the daily counts about 360, the rule that japanese asking not_required and visa are strict about 330 in the topic directions and the clause that include_unstated relaxes every condition about 110: the bound is the growth these changes need)`);
  const text = Object.values(all).join('\n');
  // an instruction to take a posting out for such a reason would contradict guidance v3: a posting is not left out on an inference
  for (const forbidden of [/leave (?:it|a posting) out (?:for|because)[^.\n]{0,60}(?:years|level|shift|age cap|language|old date)/i, /drop (?:it|the posting)[^.\n]{0,40}(?:for|because)[^.\n]{0,40}(?:years|level)/i, /× more than two years/, /set experience max_years: 0/]) assert.doesNotMatch(text, forbidden, String(forbidden));
  // the facts to return are said in the topics a client reads when it shows the answer
  for (const sentence of ['Years and level are never ×', 'Never a verdict that the user does or does not qualify', 'it is never a reason to take it out', '未細看']) assert.ok(text.includes(sentence), sentence);
});

t.legacy('"20 more" is a target and not a cap (a change for a client at its default effort, 2026-10-29: at the default effort of the CLI a client listed about 17 entries of the first 30 where one at the maximum listed 27): no topic says "up to 20 more"; the overview, the topic present and the first example say 20 more, say when fewer is allowed, and say that a 未細看 line needs no get_job; both modes', async () => {
  const db = await fullDb();
  for (const [mode, settings, read] of [['full', {}, 'in full'], ['excerpt', { sourceText: 'excerpt' }, 'with get_job']]) {
    const service = await open({ db, searchIndex: 'off', ...settings });
    const all = await guide(service);
    assert.doesNotMatch(Object.values(all).join('\n'), /up to 20 more/, `${mode}: nothing caps the 20`);
    assert.ok(all.overview.includes(`Then list 20 more, fewer only when the searches did not return that many that match the user's conditions by their fields (次点 first, the postings you read that fit but did not make the ten; then 未細看, ones from the search results you already have that you did not read ${read}: no get_job for them, one line each with what the result fields say, the url and the day) and say about how many postings the searches found in all.`), `${mode}: the overview`);
    assert.ok(all.present.includes(`After the ten, list 20 more, each with its url and day; fewer only when the searches did not return that many that match the user's conditions by their fields. First the postings you read ${read} that fit but did not make the ten, marked 次点 (any past the 20 go in the closing list, marked 次点 too); then postings from the search results you already have that match the user's conditions by their fields and that you did not read ${read}, each marked 未細看, with only what the result fields say (no get_job for them: one line each, the url and the day).`), `${mode}: the topic present`);
    assert.ok(all.examples.includes('then 20 more (次点 for those you read, 未細看 for the rest, one line each from the result fields), about how many the searches found in all,'), `${mode}: the first example`);
    for (const name of GUIDE_TOPICS) assert.ok(all[name].length <= 8_000, `${mode}: ${name} stays within a page (${all[name].length})`);
  }
});
