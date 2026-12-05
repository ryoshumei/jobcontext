// Run: node --test mcp/lenient-text.test.mjs
// Which conditions let the postings that state nothing through when a call says nothing about include_unstated is ONE rule (fields.mjs LENIENT_BY_DEFAULT and STRICT_WHEN_ASKED). Guidance v3 made japanese, english and
// visa lenient; the owner answered on 2026-10-28: a call that asks japanese not_required (the user who cannot work in Japanese) is strict, visa (sponsorship needed) is strict, any other japanese and english
// stay lenient. The sentences of the listing and of the guide that say it are built from the rule (lenient-text.mjs), so that changing it leaves no sentence that lies. Here: the default, the sentences it gives
// (byte for byte those of the listing and the guide), and the sentences of other rules, among them the one of before the answer of 2026-10-28.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LENIENT_BY_DEFAULT, STRICT_WHEN_ASKED, passesUnstatedByDefault } from './fields.mjs';

const { directionsClause, includeUnstatedText, includedHint, joinWords, stateClause, visaText } = await import('./lenient-text.mjs');
const DEFAULT = ['japanese', 'english'];
const STRICT = { japanese: ['not_required'] };
const BEFORE = ['japanese', 'english', 'visa']; // the list of guidance v3, with no value that makes a condition strict

test('the default (since 2026-10-28): english and japanese are lenient, japanese not when it asks not_required, visa is strict; the behaviour follows the rule', () => {
  assert.deepEqual([...LENIENT_BY_DEFAULT], DEFAULT);
  assert.deepEqual(STRICT_WHEN_ASKED, STRICT);
  assert.ok(Object.isFrozen(LENIENT_BY_DEFAULT) && Object.isFrozen(STRICT_WHEN_ASKED) && Object.isFrozen(STRICT_WHEN_ASKED.japanese));
  assert.equal(passesUnstatedByDefault('english', ['not_required']), true, 'english is lenient whatever it asks');
  assert.equal(passesUnstatedByDefault('english', ['required', 'either', 'not_required']), true);
  assert.equal(passesUnstatedByDefault('japanese', ['required']), true);
  assert.equal(passesUnstatedByDefault('japanese', ['required', 'either']), true);
  assert.equal(passesUnstatedByDefault('japanese', ['either']), true);
  assert.equal(passesUnstatedByDefault('japanese', ['not_required']), false, 'the user who cannot work in Japanese');
  assert.equal(passesUnstatedByDefault('japanese', ['either', 'not_required']), false, 'not_required among others is still that user (English will do)');
  assert.equal(passesUnstatedByDefault('japanese'), true, 'no value to look at: the list decides');
  assert.equal(passesUnstatedByDefault('visa', true), false, 'sponsorship needed: strict');
  assert.equal(passesUnstatedByDefault('visa'), false);
  for (const name of ['salary', 'remote', 'location', 'overtime', 'engagement']) assert.equal(passesUnstatedByDefault(name, 'x'), false, name);
});

test('joinWords: "a, b and c", "a and b", "a"', () => {
  assert.equal(joinWords(['experience', 'japanese', 'english', 'visa'], 'or'), 'experience, japanese, english or visa');
  assert.equal(joinWords(['japanese', 'visa'], 'and'), 'japanese and visa');
  assert.equal(joinWords(['visa'], 'and'), 'visa');
  assert.equal(joinWords([], 'and'), '');
});

test('with the default rule the sentences are the ones of the listing and the guide', () => {
  assert.equal(stateClause(DEFAULT, true, STRICT), 'A condition matches only postings that state the field (not experience or english, nor japanese unless it asks not_required: a posting that states nothing passes those); include_unstated: true lets the others through.');
  assert.equal(stateClause(DEFAULT, false, STRICT), 'A condition matches only postings that state the field (not english, nor japanese unless it asks not_required: a posting that states nothing passes those); include_unstated: true lets the others through.');
  assert.equal(includeUnstatedText(DEFAULT, true, STRICT), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; experience and english let through those that state nothing, and so does japanese unless it asks not_required; false: not english and japanese either');
  assert.equal(includeUnstatedText(DEFAULT, false, STRICT), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; english lets through those that state nothing, and so does japanese unless it asks not_required; false: not english and japanese either');
  assert.equal(includedHint(DEFAULT, STRICT), 'english, and japanese unless it asks not_required, let such postings through by default (included: true): those are in the total and the results already, with no value for the field (read extracted); include_unstated: false leaves them out');
  assert.equal(directionsClause(DEFAULT, STRICT), 'A condition leaves out the postings that do not state the field (topic results, not_stated), except english, and japanese unless it asks not_required: what an employer asks of an applicant is a fact to show, so those let the postings that state nothing through (extracted has no value for them), and include_unstated: false keeps only the postings that state it, for a user who needs a language stated. A user who cannot work in Japanese asks japanese: not_required (with either, if English will do), and a posting that states nothing about Japanese is then left out; so is one that states nothing about a visa when visa: true is asked. not_stated counts them, and include_unstated: true brings them back, to be marked △; it relaxes every condition of the call, not only these, so its total can be far larger than their count.');
  assert.equal(visaText(DEFAULT), 'true: postings that say they sponsor a visa (not those that say they do not or say nothing)');
});

test('with the rule of before 2026-10-28 (no value makes a condition strict, visa lenient) the sentences are the ones the listing and the guide had', () => {
  assert.equal(stateClause(BEFORE, true), 'A condition matches only postings that state the field (not experience, japanese, english or visa: a posting that states nothing passes those); include_unstated: true lets the others through.');
  assert.equal(stateClause(BEFORE, false), 'A condition matches only postings that state the field (not japanese, english or visa: a posting that states nothing passes those); include_unstated: true lets the others through.');
  assert.equal(includeUnstatedText(BEFORE, true), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; experience, japanese, english and visa let through those that state nothing; false: not japanese, english and visa either');
  assert.equal(includeUnstatedText(BEFORE, false), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; japanese, english and visa let through those that state nothing; false: not japanese, english and visa either');
  assert.equal(includedHint(BEFORE), 'japanese, english and visa let such postings through by default (included: true): those are in the total and the results already, with no value for the field (read extracted); include_unstated: false leaves them out');
  assert.equal(directionsClause(BEFORE), 'A condition leaves out the postings that do not state the field (topic results, not_stated), except japanese, english and visa: what an employer asks of an applicant is a fact to show, so those let the postings that state nothing through (extracted has no value for them), and include_unstated: false keeps only the postings that state it, for a user who needs a language or a visa stated.');
  assert.equal(visaText(BEFORE), 'true: postings that sponsor a visa or state nothing about it (not those that say they do not)');
});

test('with another rule the sentences say that rule and nothing else: english alone; strict for all says nothing of leniency; japanese alone with its exception', () => {
  assert.equal(stateClause(['english'], true), 'A condition matches only postings that state the field (not experience or english: a posting that states nothing passes those); include_unstated: true lets the others through.');
  assert.equal(includeUnstatedText(['english'], true), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; experience and english let through those that state nothing; false: not english either');
  assert.match(includedHint(['english']), /^english lets such postings through by default \(included: true\)/);
  assert.match(directionsClause(['english']), /, except english: what an employer asks of an applicant is a fact to show, so that lets the postings that state nothing through \(extracted has no value for it\), and include_unstated: false keeps only the postings that state it, for a user who needs a language stated\.$/);
  assert.match(directionsClause(['visa']), /for a user who needs a visa stated\.$/);
  // japanese alone, with its exception: the exception is the only thing that stands out
  assert.equal(stateClause(['japanese'], false, STRICT), 'A condition matches only postings that state the field (not japanese unless it asks not_required: a posting that states nothing passes that); include_unstated: true lets the others through.');
  assert.equal(includeUnstatedText(['japanese'], false, STRICT), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; japanese unless it asks not_required lets through those that state nothing; false: not japanese either');
  assert.equal(includedHint(['japanese'], STRICT), 'japanese unless it asks not_required lets such postings through by default (included: true): those are in the total and the results already, with no value for the field (read extracted); include_unstated: false leaves them out');
  // nothing lenient: the experience still passes, and the rest is strict
  assert.equal(stateClause([], true), 'A condition matches only postings that state the field (not experience: a posting that states nothing passes that); include_unstated: true lets the others through.');
  assert.equal(stateClause([], false), 'A condition matches only postings that state the field; include_unstated: true lets them through.');
  assert.equal(includeUnstatedText([], true), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match; experience lets through those that state nothing');
  assert.equal(includeUnstatedText([], false), 'true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match');
  assert.equal(includedHint([]), '');
  assert.equal(directionsClause([]), 'A condition leaves out the postings that do not state the field (topic results, not_stated).');
  assert.equal(visaText([]), 'true: postings that say they sponsor a visa (not those that say they do not or say nothing)');
});
