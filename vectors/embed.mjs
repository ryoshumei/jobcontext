// The Vertex AI embedding client (publishers/google/models/<model>:predict), no dependencies: plain fetch, the bearer token from an injectable source.
//
//   const embedder = createEmbedder({ getToken: gcloudToken(), model, dim, region, project });
//   const results = await embedder.embed([{ text, title }, ...], { task: 'RETRIEVAL_DOCUMENT', onResult, onError });
//
// results[i] = {vector: unit-length Float32Array, tokens} for items[i] (the API's token count, title included; the estimate when an answer carries none, so a cost cap
// keeps working: stats.estimated counts those). Texts go out in requests that stay under the caps on texts and estimated tokens, up to `concurrency` requests at a time.
// 429, 5xx and network errors are retried with a doubling pause (Retry-After wins), a 401 refreshes the token once. The token must be one line of letters, digits and
// . _ ~ + / = - (token.mjs TOKEN_SHAPE), or nothing is sent; it appears in no error message (an error that quotes the header is scrubbed).
// autoTruncate is off, so a text over the model's 2,048 tokens is refused with a 400; the client then cuts that text at a line boundary, embeds the pieces and uses the
// token-weighted mean of their vectors (Vertex names the offending positions, so the other texts of the request are simply sent again). A piece that is refused is cut
// again, three levels at most, and never into a piece below 200 characters; a text that cannot be cut that way fails as it is. A text refused for any other reason is
// reported to onError(index, error) (results[index] is null), or, without onError, rejects the call. After a fatal error, or when onResult / onError throws, no further
// request is sent; and when the first 20 texts of an embedder are all refused, it gives up (the model, dimension or region is wrong).
import { MIN_CHUNK_CHARS, chunkText } from './chunk.mjs';
import { estimateTokens as estimateText } from './tokens.mjs';
import { TOKEN_SHAPE } from './token.mjs';
import { meanUnit, unit } from './vec.mjs';

// The model, its dimension and the region. There is no default project: the project is the operator's (it pays for the calls), and a client is never made without one.
export const DEFAULTS = { region: 'asia-northeast1', model: 'gemini-embedding-001', dim: 768 };

// An HTTP error of the API (status 0: the request never got an answer). The message carries the API's own text, never a header or the token.
export class ApiError extends Error {
  constructor(status, message) { super(message); this.name = 'ApiError'; this.status = status; }
}

// At most n calls of the wrapped function at a time; a finished call hands its slot straight to the next waiter.
function limiter(n) {
  let active = 0;
  const waiting = [];
  return async (fn) => {
    if (active < n) active++;
    else await new Promise((resolve) => waiting.push(resolve));
    try { return await fn(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

const LENGTH_HINT = /longer than|too long|token|exceed|maximum|length|limit/i; // a 400 without named positions that still talks about length
const TOO_LONG_AT = /positions \{([\d,\s]+)\} are longer than the maximum number of tokens/;
const MAX_SPLIT_DEPTH = 3; // a refused text is cut in two, a refused piece again, and once more: at most 8 pieces, never one below MIN_CHUNK_CHARS
const GIVE_UP_AFTER = 20; // refused texts, with not a single text embedded yet: the model, dimension or region is wrong, not the texts

async function errorOf(res) {
  let message = '';
  try { const b = await res.text(); try { message = JSON.parse(b)?.error?.message ?? b; } catch { message = b; } } catch { /* no body */ }
  return new ApiError(res.status, `Vertex answered ${res.status}: ${String(message).slice(0, 300)}`);
}

export function createEmbedder(options = {}) {
  const { project, region = DEFAULTS.region, model = DEFAULTS.model, dim = DEFAULTS.dim, getToken } = options;
  if (typeof project !== 'string' || !project) throw new Error('Vertex AI needs the Google Cloud project that pays for the embeddings (the option project; VECTORS_PROJECT or --project on the command lines): none was given');
  const { batchTexts = 250, batchTokens = 18000, concurrency = 4 } = options; // documented caps: 250 texts and 20,000 tokens per request
  const { retries = 6, backoffMs = 1000, maxBackoffMs = 60_000, timeoutMs = 120_000, maxRetryAfterMs = 300_000 } = options; // maxRetryAfterMs: a Retry-After above it is not waited for (the call ends with that answer)
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const limit = limiter(concurrency);
  const doFetch = options.fetch ?? globalThis.fetch;
  const endpoint = `https://${region}-aiplatform.googleapis.com/v1/projects/${project}/locations/${region}/publishers/google/models/${model}:predict`;
  // tokens: what the API counted (and bills) over all answers, the estimate for an answer that has no count (estimated: how many); texts: embedded for good; refused: texts the API refused for good
  const stats = { requests: 0, retries: 0, splits: 0, tokens: 0, estimated: 0, billableChars: 0, texts: 0, refused: 0 };

  const estimateTokens = options.estimateTokens ?? ((it) => estimateText(it.title) + estimateText(it.text)); // an item {text, title} -> tokens
  const pause = (attempt) => Math.min(maxBackoffMs, backoffMs * 2 ** attempt) * (1 + 0.25 * random());
  const retryAfter = (res) => {
    const h = res.headers.get('retry-after');
    if (!h) return null;
    const ms = /^\d+(\.\d+)?$/.test(h.trim()) ? Number(h) * 1000 : Date.parse(h) - Date.now();
    return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), 300_000) : null;
  };

  // Indices of the items in groups that stay under both caps (a single item above the token cap goes alone).
  function pack(items) {
    const batches = [];
    let cur = [], tokens = 0;
    items.forEach((it, i) => {
      const t = estimateTokens(it);
      if (cur.length && (cur.length >= batchTexts || tokens + t > batchTokens)) { batches.push(cur); cur = []; tokens = 0; }
      cur.push(i);
      tokens += t;
    });
    if (cur.length) batches.push(cur);
    return batches;
  }

  // One predict call with its retries (429, 5xx and network errors wait and try again). run = {task, stopped}: once stopped is set nothing more is sent.
  async function request(items, run) {
    // toWellFormed: a lone surrogate (a posting cut in the middle of an emoji upstream) becomes U+FFFD instead of invalid UTF-16 on the wire
    const instances = items.map((it) => ({ content: it.text.toWellFormed(), task_type: run.task, ...(it.title && run.task === 'RETRIEVAL_DOCUMENT' ? { title: it.title.toWellFormed() } : {}) }));
    const body = JSON.stringify({ instances, parameters: { outputDimensionality: dim, autoTruncate: false } });
    let ask = {}, refreshed = false;
    for (let attempt = 0; ; attempt++) {
      if (run.stopped) throw run.stopped;
      const token = await getToken(ask);
      ask = {};
      if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) throw (run.stopped ??= new ApiError(0, 'the access token is not one line of letters, digits and . _ ~ + / = -, so it is not sent (and not shown)'));
      stats.requests++;
      let res;
      try {
        res = await doFetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(timeoutMs) });
      } catch (cause) {
        // an error about the request (an invalid header, say) may quote the header: the token never leaves this function
        if (attempt >= retries) throw (run.stopped ??= new ApiError(0, `no answer from Vertex: ${String(cause.message).split(token).join('[token]')}`));
        stats.retries++;
        await sleep(pause(attempt));
        continue;
      }
      if (res.ok) {
        const answer = await res.json();
        const predictions = answer.predictions ?? [];
        // never attach a vector to the wrong text: the answer must hold one embedding per text, of the size asked for
        const odd = predictions.find((p) => p.embeddings?.values?.length !== dim);
        const wrong = predictions.length !== items.length ? `${predictions.length} embeddings for ${items.length} texts` : odd ? `${odd.embeddings?.values?.length} dimensions, asked for ${dim}` : null;
        if (wrong) throw (run.stopped ??= new ApiError(res.status, `Vertex returned ${wrong}`));
        stats.billableChars += answer.metadata?.billableCharacterCount ?? 0;
        return predictions.map((p, n) => {
          const reported = p.embeddings.statistics?.token_count;
          const counted = Number.isFinite(reported);
          const tokens = counted ? reported : estimateTokens(items[n]); // a model that reports no count is billed at the estimate: the cost cap must not go blind
          if (!counted) stats.estimated++;
          stats.tokens += tokens;
          return { vector: unit(p.embeddings.values), tokens };
        });
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        ask = { refresh: true, stale: token }; // once per request; the source refreshes only if nobody else has since
        stats.retries++;
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const asked = retryAfter(res);
        if (asked === null || asked <= maxRetryAfterMs) {
          stats.retries++;
          await sleep(asked ?? pause(attempt));
          continue;
        }
        // the far end asks for a longer wait than this caller may spend: its answer is the result
      }
      const error = await errorOf(res);
      if (error.status !== 400) run.stopped ??= error; // anything but a refused text is fatal for this call: nothing more is sent
      throw error;
    }
  }

  // A text the model refuses as too long: cut in two at a line boundary, the pieces embedded (a piece that is refused is cut again, to MAX_SPLIT_DEPTH
  // levels), the vector of the text is the token-weighted mean of the pieces' vectors. A text that cannot be cut into pieces of MIN_CHUNK_CHARS fails as it is.
  async function splitText(item, run, cause, depth) {
    if (depth >= MAX_SPLIT_DEPTH || item.text.length < 2 * MIN_CHUNK_CHARS) return cause;
    const pieces = chunkText(item.text, { maxChars: Math.ceil(item.text.length / 2) });
    if (pieces.length < 2 || pieces.some((p) => p.text.length < MIN_CHUNK_CHARS)) return cause;
    const parts = await resolve(pieces.map((p) => ({ ...item, text: p.text })), run, depth + 1);
    const failed = parts.find((r) => r instanceof Error);
    if (failed) return failed;
    return { vector: meanUnit(parts.map((r) => r.vector), parts.map((r) => r.tokens ?? 1)), tokens: parts.some((r) => r.tokens == null) ? null : parts.reduce((s, r) => s + r.tokens, 0) };
  }

  // The results of items, aligned with them; a text that cannot be embedded is an Error in its place. A 400 means something in the request is
  // refused. Vertex names the texts that are too long ("Input texts at positions {1, 4} are longer than ..."): those are cut, the others go out
  // again together. Without such a message the batch is halved until the culprit stands alone.
  async function resolve(items, run, depth = 0) {
    try {
      return await limit(() => request(items, run));
    } catch (e) {
      if (e.status !== 400) throw e;
      stats.splits++;
      const named = e.message.match(TOO_LONG_AT);
      const culprits = new Set(named ? named[1].split(',').map(Number).filter((n) => n < items.length) : []);
      if (culprits.size) {
        const results = new Array(items.length);
        const rest = items.map((_, i) => i).filter((i) => !culprits.has(i));
        await Promise.all([
          rest.length ? resolve(rest.map((i) => items[i]), run, depth).then((rs) => rest.forEach((i, n) => { results[i] = rs[n]; })) : null,
          ...[...culprits].map(async (i) => { results[i] = await splitText(items[i], run, e, depth); }),
        ]);
        return results;
      }
      if (items.length > 1) {
        const mid = items.length >> 1;
        const [a, b] = await Promise.all([resolve(items.slice(0, mid), run, depth), resolve(items.slice(mid), run, depth)]);
        return [...a, ...b];
      }
      const result = LENGTH_HINT.test(e.message) ? await splitText(items[0], run, e, depth) : e;
      if (result instanceof Error && ++stats.refused >= GIVE_UP_AFTER && stats.texts === 0) {
        throw new ApiError(400, `the first ${stats.refused} texts were all refused, so the model, dimension or region is probably wrong; the last answer: ${e.message}`);
      }
      return [result];
    }
  }

  // items: [{text, title}] -> [{vector, tokens}] in the same order (see the top of the file). onResult(index, result) is called as each text is
  // finished (batch by batch, in no particular order), so that a caller can save what it has while the rest is still running.
  async function embed(items, { task = 'RETRIEVAL_DOCUMENT', onResult, onError } = {}) {
    const run = { task, stopped: null };
    const results = new Array(items.length).fill(null);
    const tasks = pack(items).map(async (batch) => {
      try {
        const out = await resolve(batch.map((i) => items[i]), run);
        for (const [n, i] of batch.entries()) {
          if (out[n] instanceof Error) {
            if (!onError) throw out[n];
            onError(i, out[n]);
            continue;
          }
          results[i] = out[n];
          stats.texts++;
          await onResult?.(i, out[n]);
        }
      } catch (e) {
        run.stopped ??= e;
        throw e;
      }
    });
    await Promise.allSettled(tasks); // everything in flight ends before this call does
    if (run.stopped) throw run.stopped;
    return results;
  }

  return { model, dim, project, region, endpoint, stats, estimateTokens, embed };
}
