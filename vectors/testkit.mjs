// Shared helpers for the tests of the vectors: a scripted Vertex predict endpoint standing in for fetch, and a few small utilities.
// Not a test file (the name keeps `node --test` from running it). No network, no gcloud.

// A raw (not unit length, like the real 768-d answers) vector that depends on the text, for the endpoint to answer with.
export const rawVector = (text, dim) => {
  const v = new Array(dim).fill(0);
  for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 31 + i) % dim] += 1 + (text.charCodeAt(i) % 7);
  return v.map((x) => x * 0.4);
};
export const unitOf = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
export const near = (a, b, eps = 1e-6) => a.length === b.length && Array.from(a).every((x, i) => Math.abs(x - b[i]) < eps);
export const norm = (v) => Math.hypot(...v);

export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
export const apiError = (status, message) => json(status, { error: { code: status, message, status: status === 400 ? 'INVALID_ARGUMENT' : 'ERROR' } });

// The answer Vertex gives to a predict body: one prediction per instance, tokens = ceil(chars / 2).
export function answer(body, dim, { tokensOf = (t) => Math.ceil(t.length / 2) } = {}) {
  return json(200, {
    predictions: body.instances.map((ins) => ({ embeddings: { values: rawVector(ins.content, dim), statistics: { token_count: tokensOf(ins.content), truncated: false } } })),
    metadata: { billableCharacterCount: body.instances.reduce((s, ins) => s + ins.content.length, 0) },
  });
}

// A fetch standing in for the endpoint. `script(call, n)` may return a Response (or a Promise of one), an Error (thrown) or undefined (the default answer).
// calls records {url, method, headers (lower-cased), body (parsed)}.
export function fakeVertex({ dim = 4, script = null, tokensOf } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const headers = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const call = { url: String(url), method: opts.method, headers, body: JSON.parse(opts.body) };
    calls.push(call);
    const r = await script?.(call, calls.length);
    if (r instanceof Error) throw r;
    return r ?? answer(call.body, dim, { tokensOf });
  };
  return { fetch, calls };
}

// The 400 Vertex answers when texts exceed the model's token limit, in the wording observed on the live API (2026-10-10):
// it names the positions of the offending texts and lists the token count of every text of the request.
export const tooLong = (positions, counts) => apiError(400, `Input texts at positions {${positions.join(', ')}} are longer than the maximum number of tokens for this model (2048). Actual token counts: {${counts.join(', ')}}`);
