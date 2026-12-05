// Test support for the tools that rank by meaning (not a test file: the name keeps `node --test` from running it): a made-up file in which the vector of each posting is chosen by hand,
// so that the order a test expects is worked out on paper and not by the code under test, and an embedder that answers a request with the vector chosen for it.
import { chunkHash } from '../vectors/chunk.mjs';
import { createVectorTables, saveJobChunks, saveVectors } from '../vectors/db.mjs';
import { DEFAULT_RECIPE } from '../vectors/recipe.mjs';
import { unit } from '../vectors/vec.mjs';
import { DatabaseSync } from './testdb.mjs';

// the key under which the fake embedder of the fixtures stores vectors: the file is read with the same model and dimension
export const HAND_KEY = { model: 'fake-hash', dim: 64, recipe: DEFAULT_RECIPE };

// a short vector (the axes a test cares about) as a vector of the dimension of the index: the rest is zero
export const padded = (v, dim = HAND_KEY.dim) => Float32Array.from({ length: dim }, (_, i) => v[i] ?? 0);

// Gives each posting named in `vectors` ({name: [x, y, z]}) its one chunk (the whole text) with that vector, as the vector layer stores it: the hash of title and chunk, the unit vector.
// urlOf(name): the URL of the posting called that. A posting that is not named has no map either, which is how a posting that was never embedded looks.
export function vectorise(path, vectors, urlOf = (name) => name) {
  const db = new DatabaseSync(path);
  try {
    createVectorTables(db);
    for (const [name, v] of Object.entries(vectors)) {
      const row = db.prepare('SELECT hojin_bango, final_url, title, text FROM jobs WHERE final_url = ?').get(urlOf(name));
      if (!row) throw new Error(`no posting is called ${name}`);
      const hash = chunkHash(row.title, row.text);
      saveVectors(db, HAND_KEY, [{ hash, vector: unit(padded(v)), tokens: 1 }]);
      saveJobChunks(db, HAND_KEY.recipe, row, [{ index: 0, start: 0, end: row.text.length, hash }]);
    }
  } finally { db.close(); }
}

// An embedder that answers a text with the vector chosen for it in `vectors` ({text: [x, y, z]}), or `fallback`, and remembers what it was asked (calls: [{task, texts}]).
export function scriptedEmbedder(vectors, { fallback = [0, 0, 1] } = {}) {
  const calls = [];
  return {
    model: HAND_KEY.model,
    dim: HAND_KEY.dim,
    calls,
    embed: async (items, options = {}) => {
      calls.push({ task: options.task, texts: items.map((item) => item.text) });
      return items.map((item) => ({ vector: unit(padded(vectors[item.text] ?? fallback)), tokens: 1 }));
    },
  };
}
