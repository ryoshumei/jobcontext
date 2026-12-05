// Run: node --test vectors/recipe.test.mjs
// The label of an embedding recipe: what must be the same for two vectors to be comparable besides the model and the dimension.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkJob } from './chunk.mjs';
import { DEFAULT_RECIPE, RECIPE_VERSION, parseRecipe, recipeLabel } from './recipe.mjs';

test('a recipe label names the chunk size, the title, the task type and a version', () => {
  assert.equal(recipeLabel(), 'c3000-title-doc-v1');
  assert.equal(DEFAULT_RECIPE, 'c3000-title-doc-v1');
  assert.equal(RECIPE_VERSION, 1);
  assert.equal(recipeLabel({ chunkChars: 1500, title: false }), 'c1500-notitle-doc-v1');
  assert.equal(recipeLabel({ version: 2 }), 'c3000-title-doc-v2');
  assert.throws(() => recipeLabel({ task: 'CLASSIFICATION' }), /task type/);
  assert.throws(() => recipeLabel({ chunkChars: 100 }), RangeError);

  assert.deepEqual(parseRecipe('c1500-notitle-doc-v2'), { chunkChars: 1500, title: false, task: 'RETRIEVAL_DOCUMENT', version: 2 });
  assert.deepEqual(parseRecipe(DEFAULT_RECIPE), { chunkChars: 3000, title: true, task: 'RETRIEVAL_DOCUMENT', version: 1 });
  for (const bad of ['', 'c3000', 'c3000-title-doc', 'c3000-title-doc-v1-extra', 'x3000-title-doc-v1', 'c3000-maybe-doc-v1', null, undefined]) assert.equal(parseRecipe(bad), null, String(bad));
});

// A change detector, not a specification: these are the cuts and hashes of recipe version 1. If this fails because chunk.mjs was changed ON PURPOSE, raise
// RECIPE_VERSION in recipe.mjs (the stored vectors and maps of the old version then stay beside the new ones) and put the new values here.
test('recipe v1 golden: the cuts and hashes that the stored vectors and maps of version 1 stand for', () => {
  const text = Array.from({ length: 12 }, (_, i) => `line ${i}`.padEnd(97, '.')).join('\n'); // 12 lines of 97 characters
  const chunks = chunkJob({ title: 'T', text }, { maxChars: 400 });
  assert.deepEqual(chunks.map((c) => [c.start, c.end]), [[0, 391], [392, 783], [784, 1175]]);
  assert.deepEqual(chunks.map((c) => c.hash.slice(0, 12)), ['1414f3da3b0f', '61fd71cd192b', '0713762bde4f']); // checked with Python's hashlib on "T\0" + the slice
});
