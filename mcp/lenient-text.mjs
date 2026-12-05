// The sentences of the listing (tools/list) and of the guide that say which conditions let the postings that state nothing through when a call does not say include_unstated: built from the two constants that
// decide it (fields.mjs LENIENT_BY_DEFAULT: the conditions that pass; STRICT_WHEN_ASKED: the values that make a call to one of them strict all the same, since the owner's answer of 2026-10-28: japanese asking not_required), so that changing them
// leaves no sentence that says the old thing. Pure functions of plain values; with the rule of before 2026-10-28 (visa lenient, no value that makes a condition strict) they give, byte for byte, the sentences that the
// listing and the guide had then (lenient-text.test.mjs holds that). `hasExperience`: the file has the years of experience, a condition that always lets such postings through.

// "a, b and c" (last: 'and' or 'or'), "a and b", "a", ""
export const joinWords = (words, last) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`);

// the conditions that pass, in the words of a sentence: the ones that pass whatever the call asks first (plain), the ones that pass unless the call asks a value after them, with that exception said (excepted:
// "japanese unless it asks not_required"); a sentence names the plain ones, then the excepted ones
function split(lenient, strictWhen = {}) {
  const exceptedNames = lenient.filter((name) => strictWhen[name]?.length);
  const plain = lenient.filter((name) => !exceptedNames.includes(name));
  return { plain, excepted: exceptedNames.map((name) => `${name} unless it asks ${joinWords(strictWhen[name], 'or')}`), ordered: [...plain, ...exceptedNames] };
}

// in the description of filter_jobs
export function stateClause(lenient, hasExperience, strictWhen = {}) {
  const { plain, excepted } = split(lenient, strictWhen);
  const first = [...(hasExperience ? ['experience'] : []), ...plain];
  const count = first.length + excepted.length;
  const names = `${first.length ? joinWords(first, 'or') : ''}${excepted.length ? `${first.length ? ', nor ' : ''}${joinWords(excepted, 'or')}` : ''}`;
  const which = count ? ` (not ${names}: a posting that states nothing passes ${count > 1 ? 'those' : 'that'})` : '';
  return `A condition matches only postings that state the field${which}; include_unstated: true lets ${count ? 'the others' : 'them'} through.`;
}

// in the argument include_unstated
export function includeUnstatedText(lenient, hasExperience, strictWhen = {}) {
  const { plain, excepted, ordered } = split(lenient, strictWhen);
  const first = [...(hasExperience ? ['experience'] : []), ...plain];
  const passes = first.length
    ? `; ${joinWords(first, 'and')} ${first.length > 1 ? 'let' : 'lets'} through those that state nothing${excepted.length ? `, and so ${excepted.length > 1 ? 'do' : 'does'} ${joinWords(excepted, 'and')}` : ''}`
    : excepted.length ? `; ${joinWords(excepted, 'and')} ${excepted.length > 1 ? 'let' : 'lets'} through those that state nothing` : '';
  return `true: also postings that state nothing for the field, and those not processed (not_extracted). Default: only those that state it and match${passes}${lenient.length ? `; false: not ${joinWords(ordered, 'and')} either` : ''}`;
}

// in the hint of not_stated, when its entries carry included: true
export function includedHint(lenient, strictWhen = {}) {
  if (!lenient.length) return '';
  const { plain, excepted } = split(lenient, strictWhen);
  const subject = plain.length ? `${joinWords(plain, 'and')}${excepted.length ? `, and ${joinWords(excepted, 'and')},` : ''}` : joinWords(excepted, 'and');
  return `${subject} ${lenient.length > 1 ? 'let' : 'lets'} such postings through by default (included: true): those are in the total and the results already, with no value for the field (read extracted); include_unstated: false leaves them out`;
}

// in the argument visa of filter_jobs: sponsorship needed is a condition that passes the postings that state nothing only if it is in the list
export const visaText = (lenient) => (lenient.includes('visa')
  ? 'true: postings that sponsor a visa or state nothing about it (not those that say they do not)'
  : 'true: postings that say they sponsor a visa (not those that say they do not or say nothing)');

// in the topic directions of the guide
export function directionsClause(lenient, strictWhen = {}) {
  const base = 'A condition leaves out the postings that do not state the field (topic results, not_stated)';
  if (!lenient.length) return `${base}.`;
  const { plain, excepted } = split(lenient, strictWhen);
  const many = lenient.length > 1;
  const needs = [lenient.some((name) => name === 'japanese' || name === 'english') && 'a language', lenient.includes('visa') && 'a visa'].filter(Boolean).join(' or ');
  const which = plain.length ? `${joinWords(plain, 'and')}${excepted.length ? `, and ${joinWords(excepted, 'and')}` : ''}` : joinWords(excepted, 'and');
  // the user who cannot work in Japanese asks japanese: not_required; what a call like that, and a call for a visa, leave out
  const cannot = lenient.includes('japanese') && strictWhen.japanese?.length
    ? ` A user who cannot work in Japanese asks japanese: ${joinWords(strictWhen.japanese, 'or')} (with either, if English will do), and a posting that states nothing about Japanese is then left out${lenient.includes('visa') ? '' : '; so is one that states nothing about a visa when visa: true is asked'}. not_stated counts them, and include_unstated: true brings them back, to be marked △; it relaxes every condition of the call, not only these, so its total can be far larger than their count.`
    : '';
  return `${base}, except ${which}: what an employer asks of an applicant is a fact to show, so ${many ? 'those let' : 'that lets'} the postings that state nothing through (extracted has no value for ${many ? 'them' : 'it'}), and include_unstated: false keeps only the postings that state it, for a user who needs ${needs} stated.${cannot}`;
}
