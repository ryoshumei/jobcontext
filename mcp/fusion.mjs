// Reciprocal rank fusion of two ranked lists of postings: the order in which search_by_meaning puts what the vectors found and what the keywords found. A pure function of the lists.
//
//   fuse({meaning: [{rowid, score}], keywords: [rowid]}) -> [{rowid, rrf, score, rank: {meaning, keywords}}], best first
//
// The score of a posting is 1/(60 + its rank in the meaning list) + 1/(60 + its rank in the keyword list), ranks counted from 1; a list that does not hold the posting adds nothing, and
// the two lists weigh the same. Ranks, not scores: a cosine and a bm25 are not on one scale (and bm25 depends on what the index holds: the serving file's index has two thirds of
// the postings of the main file's). 60 is the constant of the formula in the paper that introduced it and is not tuned. Ties go to the higher cosine (a posting that is in the keyword list only
// has none, and loses to one that has), then to the lower rowid, so that the order is the same on every machine. A posting that is in a list twice has the place of its first appearance.
// `score` is the cosine of the posting when the meaning list has it, else undefined; `rank` has a key for each list that holds the posting.
export const RRF_K = 60;

const whole = (value) => Number.isSafeInteger(value);

export function fuse({ meaning = [], keywords = [] } = {}, { k = RRF_K } = {}) {
  if (!Array.isArray(meaning) || !Array.isArray(keywords)) throw new TypeError('fuse takes two lists: meaning, [{rowid, score}], and keywords, [rowid]');
  const found = new Map(); // rowid -> {rowid, rrf, score, rank}
  const entry = (rowid) => { let e = found.get(rowid); if (!e) found.set(rowid, e = { rowid, rrf: 0, score: undefined, rank: {} }); return e; };
  meaning.forEach((hit, place) => {
    if (hit === null || typeof hit !== 'object' || !whole(hit.rowid) || typeof hit.score !== 'number') throw new TypeError('each hit of the meaning list is {rowid (a whole number), score (a number)}');
    const e = entry(hit.rowid);
    if (e.rank.meaning !== undefined) return;
    e.rank.meaning = place + 1;
    e.score = hit.score;
    e.rrf += 1 / (k + place + 1);
  });
  keywords.forEach((rowid, place) => {
    if (!whole(rowid)) throw new TypeError('each posting of the keyword list is a rowid (a whole number)');
    const e = entry(rowid);
    if (e.rank.keywords !== undefined) return;
    e.rank.keywords = place + 1;
    e.rrf += 1 / (k + place + 1);
  });
  return [...found.values()].sort((a, b) => b.rrf - a.rrf || (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.rowid - b.rowid);
}
