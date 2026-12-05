// An offline stand-in for the Vertex client (vectors/embed.mjs): same interface, no network, no gcloud, no cost. The vector of a text is a hashed bag
// of its character 1- and 2-grams, so texts that share words are close: enough to exercise chunking, storage, resume, search and match end to end, and
// nothing like a semantic model (no cross-lingual matching). `--fake` on the CLIs selects it; it stores under the model name `fake-hash`, and under no model name
// that does not start with `fake-` (FAKE_PREFIX): a fake vector must never be mistaken for a real one.
import { estimateTokens } from './tokens.mjs';
import { unit } from './vec.mjs';

function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function hashVector(text, dim) {
  const v = new Float64Array(dim);
  const s = text.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    for (const gram of [s[i], s.slice(i, i + 2)]) {
      if (/^\s+$/.test(gram)) continue;
      const h = hash32(gram);
      v[h % dim] += (h >>> 16) & 1 ? 1 : -1;
    }
  }
  return unit(v);
}

// A fake vector must never sit under a real model's name: it could not be told from a real one, and a real run would call it "already stored".
export const FAKE_PREFIX = 'fake-';

// refuse: (item) => boolean, the texts the "API" refuses for good (they go to onError, or reject the call without it). calls: what embed() was asked, for tests.
export function createFakeEmbedder({ dim = 64, model = 'fake-hash', refuse = null, tokenFactor = 1 } = {}) {
  if (!String(model).startsWith(FAKE_PREFIX)) throw new Error(`the fake embedder stores under a model name that starts with "${FAKE_PREFIX}", not "${model}": a fake vector under a real model's name cannot be told from a real one`);
  const stats = { requests: 0, retries: 0, splits: 0, tokens: 0, billableChars: 0, texts: 0, refused: 0 };
  const calls = [];
  const estimate = (it) => estimateTokens(it.title) + estimateTokens(it.text);
  const billed = (it) => Math.round(estimate(it) * tokenFactor); // tokenFactor > 1: the "API" bills more than the estimate says

  async function embed(items, { task = 'RETRIEVAL_DOCUMENT', onResult, onError } = {}) {
    calls.push({ task, texts: items.map((it) => it.text), titles: items.map((it) => it.title ?? null) });
    stats.requests++;
    const results = new Array(items.length).fill(null);
    for (const [i, it] of items.entries()) {
      if (refuse?.(it)) {
        stats.refused++;
        const error = new Error(`the fake embedder refused ${JSON.stringify(it.text.slice(0, 30))}`);
        if (!onError) throw error;
        onError(i, error);
        continue;
      }
      const tokens = billed(it);
      stats.tokens += tokens;
      stats.billableChars += it.text.length;
      stats.texts++;
      results[i] = { vector: hashVector(task === 'RETRIEVAL_DOCUMENT' && it.title ? `${it.title}\n${it.text}` : it.text, dim), tokens };
      await onResult?.(i, results[i]);
    }
    return results;
  }

  return { model, dim, stats, calls, estimateTokens: estimate, embed };
}
