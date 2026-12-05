// Run: node --test mcp/fusion.test.mjs
// Reciprocal rank fusion (fusion.mjs), a pure function of two ranked lists. The values are worked out on paper: score = 1/(60 + r_meaning) + 1/(60 + r_keywords), equal weights, a list
// that does not hold the posting adds nothing, ties go to the higher cosine and then to the lower rowid.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { RRF_K, fuse } = await import('./fusion.mjs');
const near = (a, b, eps = 1e-12) => Math.abs(a - b) < eps;

test('the postings of two lists are put in the order of 1/(60 + rank in the one) + 1/(60 + rank in the other); a posting that is in one list only has the one term', () => {
  assert.equal(RRF_K, 60);
  const meaning = [{ rowid: 1, score: 0.9 }, { rowid: 2, score: 0.8 }, { rowid: 3, score: 0.7 }]; // A, B, C
  const keywords = [3, 1, 4]; // C, A, D
  const out = fuse({ meaning, keywords });
  assert.deepEqual(out.map((o) => o.rowid), [1, 3, 2, 4], 'A (1/61 + 1/62), C (1/63 + 1/61), B (1/62), D (1/63)');
  const by = Object.fromEntries(out.map((o) => [o.rowid, o]));
  assert.ok(near(by[1].rrf, 1 / 61 + 1 / 62) && near(by[3].rrf, 1 / 63 + 1 / 61) && near(by[2].rrf, 1 / 62) && near(by[4].rrf, 1 / 63));
  assert.ok(near(by[1].rrf, 0.0325224748810153), 'a worked value: 0.016393442... + 0.016129032...');
  assert.deepEqual(by[1].rank, { meaning: 1, keywords: 2 });
  assert.deepEqual(by[3].rank, { meaning: 3, keywords: 1 });
  assert.deepEqual(by[2].rank, { meaning: 2 }, 'not in the keyword list: no rank there');
  assert.deepEqual(by[4].rank, { keywords: 3 }, 'not in the meaning list');
  assert.equal(by[1].score, 0.9, 'the cosine of a posting of the meaning list travels with it');
  assert.equal(by[2].score, 0.8);
  assert.equal(by[4].score, undefined, 'a posting of the keyword list only has none');
});

test('ties go to the higher cosine, then to the lower rowid; a posting with no cosine loses a tie to one that has one', () => {
  // 7 and 9 are first and second in one list and second and first in the other: the same sum
  const tied = fuse({ meaning: [{ rowid: 7, score: 0.5 }, { rowid: 9, score: 0.6 }], keywords: [9, 7] });
  assert.ok(near(tied[0].rrf, tied[1].rrf), 'the same sum');
  assert.deepEqual(tied.map((o) => o.rowid), [9, 7], 'the higher cosine first');
  const same = fuse({ meaning: [{ rowid: 20, score: 0.5 }, { rowid: 10, score: 0.5 }], keywords: [10, 20] });
  assert.deepEqual(same.map((o) => o.rowid), [10, 20], 'the same cosine too: the lower rowid');
  // 5 is first in the meaning list only, 6 first in the keyword list only: the same 1/61
  const lone = fuse({ meaning: [{ rowid: 5, score: 0.1 }], keywords: [6] });
  assert.deepEqual(lone.map((o) => o.rowid), [5, 6], 'the one with a cosine first, although its cosine is small');
  const noScores = fuse({ meaning: [], keywords: [30, 20] });
  assert.deepEqual(noScores.map((o) => o.rowid), [30, 20], 'by rank when the sums differ');
});

test('one list or none, a posting twice in a list, another constant, and the input is left as it was', () => {
  assert.deepEqual(fuse({ meaning: [], keywords: [] }), []);
  assert.deepEqual(fuse({}), []);
  const only = fuse({ meaning: [{ rowid: 3, score: 0.4 }, { rowid: 1, score: 0.3 }] });
  assert.deepEqual(only.map((o) => [o.rowid, o.rank]), [[3, { meaning: 1 }], [1, { meaning: 2 }]], 'a list on its own keeps its order');
  assert.deepEqual(fuse({ keywords: [8, 4, 6] }).map((o) => o.rowid), [8, 4, 6]);
  const twice = fuse({ meaning: [{ rowid: 1, score: 0.9 }, { rowid: 1, score: 0.1 }, { rowid: 2, score: 0.5 }], keywords: [2, 2, 1] });
  assert.deepEqual(twice.map((o) => [o.rowid, o.rank, o.score]), [[1, { meaning: 1, keywords: 3 }, 0.9], [2, { meaning: 3, keywords: 1 }, 0.5]], 'the first place of a posting in a list is its place; the places after it still count in the ranks of the others');
  assert.ok(near(twice[0].rrf, 1 / 61 + 1 / 63) && near(twice[1].rrf, 1 / 63 + 1 / 61));
  const wide = fuse({ meaning: [{ rowid: 1, score: 1 }], keywords: [1] }, { k: 10 });
  assert.ok(near(wide[0].rrf, 2 / 11), 'k is the constant of the formula');
  const meaning = Object.freeze([Object.freeze({ rowid: 1, score: 1 })]), keywords = Object.freeze([1]);
  fuse({ meaning, keywords }); // frozen: nothing is changed
  for (const bad of [{ meaning: 'x' }, { keywords: [1.5] }, { meaning: [{ rowid: 'a', score: 1 }] }, { meaning: [{ rowid: 1 }] }]) assert.throws(() => fuse(bad), TypeError, JSON.stringify(bad));
});
