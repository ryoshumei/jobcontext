// Run: node --test vectors/embed.test.mjs
// The Vertex embedding client with a scripted endpoint and token source: nothing here touches the network or gcloud.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, createEmbedder } from './embed.mjs';
import { apiError, fakeVertex, json, near, norm, rawVector, tooLong, unitOf } from './testkit.mjs';

const make = (vertex, o = {}) => createEmbedder({ fetch: vertex.fetch, getToken: async () => 'tok-1', project: 'p1', region: 'r1', model: 'm1', dim: 4, sleep: async () => {}, random: () => 0, ...o });

test('embed sends the predict request of the brief and returns unit vectors with their token counts', async () => {
  const vertex = fakeVertex({ dim: 4 });
  const embedder = make(vertex);
  const out = await embedder.embed([{ text: 'こんにちは', title: '営業' }, { text: 'hello' }]);

  assert.equal(vertex.calls.length, 1);
  const [call] = vertex.calls;
  assert.equal(call.url, 'https://r1-aiplatform.googleapis.com/v1/projects/p1/locations/r1/publishers/google/models/m1:predict');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.authorization, 'Bearer tok-1');
  assert.match(call.headers['content-type'], /^application\/json/);
  assert.deepEqual(call.body, {
    instances: [{ content: 'こんにちは', task_type: 'RETRIEVAL_DOCUMENT', title: '営業' }, { content: 'hello', task_type: 'RETRIEVAL_DOCUMENT' }],
    parameters: { outputDimensionality: 4, autoTruncate: false },
  });

  assert.equal(out.length, 2);
  assert.ok(out[0].vector instanceof Float32Array);
  assert.ok(Math.abs(norm(out[0].vector) - 1) < 1e-6, 'the raw answers are not unit length, the client normalises');
  assert.ok(near(out[0].vector, unitOf(rawVector('こんにちは', 4))));
  assert.ok(near(out[1].vector, unitOf(rawVector('hello', 4))));
  assert.deepEqual(out.map((r) => r.tokens), [3, 3]);
});

test('a query is sent as RETRIEVAL_QUERY and never with a title (the API accepts titles only for documents)', async () => {
  const vertex = fakeVertex({ dim: 4 });
  await make(vertex).embed([{ text: '経理の仕事', title: '経理' }], { task: 'RETRIEVAL_QUERY' });
  assert.deepEqual(vertex.calls[0].body.instances, [{ content: '経理の仕事', task_type: 'RETRIEVAL_QUERY' }]);
});

test('texts are packed into requests under the caps on texts and on estimated tokens; vectors come back in input order', async () => {
  const mk = (n, len) => Array.from({ length: n }, (_, i) => ({ text: `t${i}`.padEnd(len, 'x') }));
  const sizes = async (items, o) => {
    const vertex = fakeVertex({ dim: 4 });
    const out = await make(vertex, { estimateTokens: (it) => it.text.length, concurrency: 1, ...o }).embed(items);
    items.forEach((it, i) => assert.ok(near(out[i].vector, unitOf(rawVector(it.text, 4))), `result ${i} belongs to text ${i}`));
    return vertex.calls.map((c) => c.body.instances.length);
  };
  assert.deepEqual(await sizes(mk(7, 10), { batchTexts: 3, batchTokens: 1000 }), [3, 3, 1], 'the cap on texts');
  assert.deepEqual(await sizes(mk(4, 30), { batchTexts: 250, batchTokens: 50 }), [1, 1, 1, 1], 'the cap on tokens: 30 + 30 > 50');
  const mixed = [20, 20, 20, 40].map((n, i) => ({ text: `m${i}`.padEnd(n, 'x') }));
  assert.deepEqual(await sizes(mixed, { batchTexts: 250, batchTokens: 50 }), [2, 1, 1]);
  assert.deepEqual(await sizes(mk(1, 500), { batchTexts: 250, batchTokens: 50 }), [1], 'a text above the cap on its own is still sent, alone');
});

test('requests run in parallel up to the concurrency bound and never beyond it', async () => {
  let inFlight = 0, peak = 0;
  const vertex = fakeVertex({
    dim: 4,
    script: async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 15)); inFlight--; },
  });
  const items = Array.from({ length: 10 }, (_, i) => ({ text: `text ${i}` }));
  const out = await make(vertex, { batchTexts: 1, concurrency: 3 }).embed(items);
  assert.equal(vertex.calls.length, 10);
  assert.equal(peak, 3);
  items.forEach((it, i) => assert.ok(near(out[i].vector, unitOf(rawVector(it.text, 4)))));
});

test('429, 5xx and network errors are retried with a doubling pause; Retry-After sets the pause; a 403 is not retried', async () => {
  const sleeps = [];
  const embedder = (script, o = {}) => make(fakeVertex({ dim: 4, script }), { sleep: async (ms) => { sleeps.push(ms); }, backoffMs: 1000, ...o });

  const flaky = embedder((call, n) => (n === 1 ? apiError(429, 'quota') : n === 2 ? apiError(503, 'unavailable') : n === 3 ? new TypeError('fetch failed') : undefined));
  const [r] = await flaky.embed([{ text: 'a' }]);
  assert.ok(near(r.vector, unitOf(rawVector('a', 4))));
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
  assert.equal(flaky.stats.retries, 3);

  sleeps.length = 0;
  await embedder((call, n) => (n === 1 ? json(429, { error: { message: 'slow down' } }, { 'retry-after': '7' }) : undefined)).embed([{ text: 'a' }]);
  assert.deepEqual(sleeps, [7000]);

  sleeps.length = 0;
  const down = embedder(() => apiError(503, 'still down'), { retries: 2 });
  await assert.rejects(down.embed([{ text: 'a' }]), (e) => e.status === 503 && /still down/.test(e.message));
  assert.equal(down.stats.requests, 3, 'one try and two retries');
  assert.deepEqual(sleeps, [1000, 2000]);

  const denied = embedder(() => apiError(403, 'Permission denied'));
  sleeps.length = 0;
  await assert.rejects(denied.embed([{ text: 'a' }]), (e) => e.status === 403);
  assert.equal(denied.stats.requests, 1);
  assert.deepEqual(sleeps, []);
});

test('maxRetryAfterMs: a Retry-After longer than a caller can spend is not waited for, the call ends at once with the answer it got (a shorter one is waited for as before)', async () => {
  const sleeps = [];
  const embedder = (script, o = {}) => make(fakeVertex({ dim: 4, script }), { sleep: async (ms) => { sleeps.push(ms); }, backoffMs: 1000, ...o });

  const asked = embedder(() => json(429, { error: { message: 'quota' } }, { 'retry-after': '120' }), { maxRetryAfterMs: 2000 });
  await assert.rejects(asked.embed([{ text: 'a' }]), (e) => e.status === 429 && /quota/.test(e.message));
  assert.equal(asked.stats.requests, 1, 'no second request');
  assert.deepEqual(sleeps, [], 'and no waiting');

  const short = embedder((call, n) => (n === 1 ? json(503, { error: { message: 'busy' } }, { 'retry-after': '1' }) : undefined), { maxRetryAfterMs: 2000 });
  const [r] = await short.embed([{ text: 'a' }]);
  assert.ok(near(r.vector, unitOf(rawVector('a', 4))));
  assert.deepEqual(sleeps, [1000], 'a Retry-After within the limit is honoured');

  sleeps.length = 0;
  const noHeader = embedder((call, n) => (n === 1 ? apiError(503, 'unavailable') : undefined), { maxRetryAfterMs: 2000 });
  await noHeader.embed([{ text: 'a' }]);
  assert.deepEqual(sleeps, [1000], 'without a Retry-After the doubling pause is used');

  sleeps.length = 0;
  await embedder((call, n) => (n === 1 ? json(429, { error: { message: 'slow down' } }, { 'retry-after': '120' }) : undefined)).embed([{ text: 'a' }]);
  assert.deepEqual(sleeps, [120_000], 'without the option nothing changes: the build still waits as the API asks (at most five minutes)');
});

test('a 401 refreshes the token once and sends the request again with the new one; a second 401 is an error', async () => {
  const asked = [];
  const getToken = async (opts = {}) => { asked.push(opts); return opts.refresh ? 'tok-new' : 'tok-old'; };
  const vertex = fakeVertex({ dim: 4, script: (call) => (call.headers.authorization === 'Bearer tok-old' ? apiError(401, 'token expired') : undefined) });
  const [r] = await make(vertex, { getToken }).embed([{ text: 'a' }]);
  assert.ok(near(r.vector, unitOf(rawVector('a', 4))));
  assert.deepEqual(vertex.calls.map((c) => c.headers.authorization), ['Bearer tok-old', 'Bearer tok-new']);
  assert.deepEqual(asked, [{}, { refresh: true, stale: 'tok-old' }], 'the stale token is named so that parallel requests refresh once, not once each');

  const rejected = make(fakeVertex({ dim: 4, script: () => apiError(401, 'invalid credentials') }), { getToken });
  await assert.rejects(rejected.embed([{ text: 'a' }]), (e) => e.status === 401 && /invalid credentials/.test(e.message));
  assert.equal(rejected.stats.requests, 2, 'one refresh, no more');
});

const TOO_LONG = 'Unable to submit request because the input token count is 2100 but the model supports up to 2048. Reduce the input token count and try again.';
const line = (s) => s.padEnd(250, '.');
const LONG = [line('line one of the long text'), line('line two of the long text'), line('line three of the long text')].join('\n'); // 3 lines of 250 characters

test('a text the model refuses as too long is cut at line boundaries and embedded in pieces; its vector is the token-weighted unit mean of the pieces, the other texts are untouched', async () => {
  const LIMIT = 400; // the stand-in endpoint refuses a request that holds a text above 400 characters
  const vertex = fakeVertex({ dim: 4, tokensOf: (t) => t.length, script: (call) => (call.body.instances.some((i) => i.content.length > LIMIT) ? apiError(400, TOO_LONG) : undefined) });
  const items = [{ text: 'short a' }, { text: LONG, title: 'T' }, { text: 'short b' }];
  const embedder = make(vertex, { estimateTokens: (it) => it.text.length });
  const out = await embedder.embed(items);

  assert.ok(near(out[0].vector, unitOf(rawVector('short a', 4))));
  assert.ok(near(out[2].vector, unitOf(rawVector('short b', 4))));

  const sent = vertex.calls.flatMap((c) => c.body.instances).filter((i) => i.content !== 'short a' && i.content !== 'short b');
  const pieces = sent.filter((i) => i.content.length <= LIMIT);
  assert.ok(pieces.length >= 2, 'the long text went out in pieces');
  assert.ok(pieces.every((p) => p.title === 'T' && LONG.includes(p.content) && p.content.length >= 200), 'pieces keep the title, are parts of the text and are not tiny');
  assert.equal(pieces.map((p) => p.content).join('\n'), LONG, 'whole lines, every line once, in order');

  const total = pieces.reduce((s, p) => s + p.content.length, 0);
  const mean = [0, 0, 0, 0];
  for (const p of pieces) unitOf(rawVector(p.content, 4)).forEach((x, j) => { mean[j] += (p.content.length / total) * x; });
  assert.ok(near(out[1].vector, unitOf(mean)));
  assert.equal(out[1].tokens, total);
  assert.ok(embedder.stats.splits >= 1);
});

test('when Vertex names the texts that are too long, only those are cut; the others go out again together, in one request', async () => {
  const LIMIT = 400;
  const vertex = fakeVertex({
    dim: 4,
    tokensOf: (t) => t.length,
    script: (call) => {
      const texts = call.body.instances.map((i) => i.content);
      const over = texts.flatMap((t, n) => (t.length > LIMIT ? [n] : []));
      return over.length ? tooLong(over, texts.map((t) => t.length)) : undefined;
    },
  });
  const items = [{ text: 'short a' }, { text: 'short b' }, { text: LONG }, { text: 'short c' }];
  const embedder = make(vertex, { estimateTokens: (it) => it.text.length });
  const out = await embedder.embed(items);

  assert.equal(vertex.calls.length, 3, 'the refused request, the three good texts together, the pieces of the long one together');
  const rest = vertex.calls.find((c) => c.body.instances.length === 3);
  assert.deepEqual(rest.body.instances.map((i) => i.content), ['short a', 'short b', 'short c']);
  [0, 1, 3].forEach((i) => assert.ok(near(out[i].vector, unitOf(rawVector(items[i].text, 4))), `text ${i} is its own vector`));
  assert.ok(Math.abs(norm(out[2].vector) - 1) < 1e-6);
  assert.equal(out[2].tokens, LONG.length - 2, 'the pieces hold every line; the tokens are the sum of the pieces (the two newlines between them are not in any piece)');
});

test('a text Vertex refuses for another reason fails alone: the others come back and onError names it; without onError the call rejects with the API message', async () => {
  const script = (call) => (call.body.instances.some((i) => i.content.includes('bad')) ? apiError(400, 'Invalid value at instances[1]: this content is not acceptable') : undefined);
  const items = [{ text: 'ok one' }, { text: 'a bad one, long enough to be cut in two if anything tried' }, { text: 'ok two' }];

  const errors = [];
  const out = await make(fakeVertex({ dim: 4, script })).embed(items, { onError: (i, e) => errors.push([i, e.status, /not acceptable/.test(e.message)]) });
  assert.deepEqual(errors, [[1, 400, true]]);
  assert.equal(out[1], null);
  assert.ok(near(out[0].vector, unitOf(rawVector('ok one', 4))));
  assert.ok(near(out[2].vector, unitOf(rawVector('ok two', 4))));

  await assert.rejects(make(fakeVertex({ dim: 4, script })).embed(items), (e) => e.status === 400 && /not acceptable/.test(e.message));
});

test('stats add up the requests, retries, splits, billed tokens and billable characters of everything the embedder did', async () => {
  const vertex = fakeVertex({ dim: 4, tokensOf: (t) => t.length, script: (call, n) => (n === 1 ? apiError(503, 'blip') : undefined) });
  const embedder = make(vertex, { batchTexts: 2 });
  await embedder.embed([{ text: 'aaaa' }, { text: 'bbbbbb' }, { text: 'cc' }]); // 2 batches; the first request is a 503
  assert.deepEqual({ ...embedder.stats }, { requests: 3, retries: 1, splits: 0, tokens: 12, estimated: 0, billableChars: 12, texts: 3, refused: 0 });
  await embedder.embed([{ text: 'dd' }], { task: 'RETRIEVAL_QUERY' });
  assert.equal(embedder.stats.tokens, 14);
  assert.equal(embedder.stats.texts, 4);
});

test('onResult hears each finished text as its request returns; a fatal error or a throwing callback stops all further requests', async () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ text: `text ${i}` }));

  const heard = [];
  await make(fakeVertex({ dim: 4 }), { batchTexts: 2, concurrency: 1 }).embed(items, { onResult: (i, r) => heard.push([i, r.vector.length]) });
  assert.deepEqual(heard.sort((a, b) => a[0] - b[0]), [0, 1, 2, 3, 4, 5].map((i) => [i, 4]));

  const budget = fakeVertex({ dim: 4 });
  await assert.rejects(make(budget, { batchTexts: 2, concurrency: 1 }).embed(items, { onResult: () => { throw new Error('over budget'); } }), /over budget/);
  assert.ok(budget.calls.length < 3, 'the third batch is never sent (a request that was already starting may finish)');

  const denied = fakeVertex({ dim: 4, script: () => apiError(403, 'Permission denied') });
  await assert.rejects(make(denied, { batchTexts: 1, concurrency: 1 }).embed(items), (e) => e.status === 403);
  assert.equal(denied.calls.length, 1, 'nothing is sent after a fatal error');
});

test('when the first twenty texts are all refused the run stops with a pointer to the configuration instead of trying every text', async () => {
  const vertex = fakeVertex({ dim: 4, script: () => apiError(400, 'Invalid outputDimensionality 99999: must be at most 3072') });
  const items = Array.from({ length: 200 }, (_, i) => ({ text: `text ${i}` }));
  const embedder = make(vertex, { batchTexts: 1, concurrency: 1 });
  await assert.rejects(embedder.embed(items, { onError: () => {} }), /first 20 texts were all refused.*dimension.*Invalid outputDimensionality/s);
  assert.ok(vertex.calls.length < 40, `${vertex.calls.length} requests`);
});

test('the bearer token is in the Authorization header only: no error, log line or stat ever holds it', async () => {
  const SECRET = 'FAKE-SECRET-TOKEN-0123456789';
  const failures = [
    ['403', () => apiError(403, 'Permission denied on resource project p1')],
    ['500 until the retries run out', () => apiError(500, 'internal error')],
    ['network error', () => new TypeError('fetch failed')],
    ['401 twice', () => apiError(401, 'invalid authentication credentials')],
    ['a bad 400', () => apiError(400, 'Invalid value at instances[0]')],
  ];
  for (const [name, script] of failures) {
    const embedder = make(fakeVertex({ dim: 4, script }), { getToken: async () => SECRET, retries: 1 });
    const error = await embedder.embed([{ text: 'a' }]).then(() => null, (e) => e);
    assert.ok(error, `${name}: rejected`);
    const everything = JSON.stringify([error.message, error.stack, error.status, embedder.stats, Object.getOwnPropertyNames(error).map((k) => String(error[k]))]);
    assert.ok(!everything.includes(SECRET) && !everything.includes('Bearer'), `${name}: the token leaked into the error`);
  }
});

test('an answer with another number of embeddings than texts, or another dimension than asked for, is an error and never attached to the wrong text', async () => {
  const short = fakeVertex({ dim: 4, script: (call) => json(200, { predictions: call.body.instances.slice(1).map((i) => ({ embeddings: { values: rawVector(i.content, 4), statistics: { token_count: 1 } } })) }) });
  await assert.rejects(make(short).embed([{ text: 'a' }, { text: 'b' }]), /1 embeddings for 2 texts/);

  const wide = fakeVertex({ dim: 8 }); // answers with 8 dimensions to a client that asked for 4
  await assert.rejects(make(wide, { dim: 4 }).embed([{ text: 'a' }]), /8 dimensions, asked for 4/);
});

test('a lone surrogate in a text (a posting cut in the middle of an emoji upstream) goes out as U+FFFD, so it cannot be refused as invalid UTF-16', async () => {
  const vertex = fakeVertex({ dim: 4 });
  await make(vertex).embed([{ text: 'broken \ud83d here', title: 'half \ude00' }]);
  assert.deepEqual(vertex.calls[0].body.instances, [{ content: 'broken � here', task_type: 'RETRIEVAL_DOCUMENT', title: 'half �' }]);
});

test('a token that cannot be a bearer token is never sent, and an error that quotes the request header is scrubbed: found in a review', async () => {
  const SECRET = 'FAKE-SECRET-TOKEN-0123456789';
  const clean = (e) => !JSON.stringify([e.message, e.stack]).includes('FAKE-SECRET') && !e.message.includes('Updates are available');

  const vertex = fakeVertex({ dim: 4 });
  const twoLines = make(vertex, { getToken: async () => `Updates are available for some components.\n${SECRET}` });
  await assert.rejects(twoLines.embed([{ text: 'x' }]), clean);
  assert.equal(vertex.calls.length, 0, 'nothing was sent');

  const quoting = make(fakeVertex({ dim: 4, script: (call) => new TypeError(`Headers.append: "${call.headers.authorization}" is an invalid header value`) }), { getToken: async () => SECRET, retries: 0 });
  await assert.rejects(quoting.embed([{ text: 'x' }]), (e) => clean(e) && /\[token\]/.test(e.message));
});

test('a text is cut at most three times over and never into a piece below 200 characters: found in a review', async () => {
  // always refused as too long, however small the pieces are (named positions, the real wording)
  const always = () => fakeVertex({ dim: 4, script: (call) => tooLong(call.body.instances.map((_, n) => n), call.body.instances.map((i) => i.content.length)) });

  const big = Array.from({ length: 40 }, (_, i) => `line ${i}`.padEnd(200, '.')).join('\n'); // 8,039 characters
  const vertex = always();
  const errors = [];
  const out = await make(vertex).embed([{ text: big }], { onError: (i, e) => errors.push([i, e.status]) });
  assert.deepEqual(errors, [[0, 400]], 'in the end the text is reported as refused');
  assert.equal(out[0], null);
  assert.ok(vertex.calls.length <= 15, `${vertex.calls.length} requests: the text, then pieces down to three levels`);
  const sizes = vertex.calls.flatMap((c) => c.body.instances.map((i) => i.content.length));
  assert.ok(Math.min(...sizes) >= 200, `smallest text sent: ${Math.min(...sizes)}`);

  // too short to be cut into two pieces of 200: not cut at all, one request
  for (const text of ['x'.repeat(399), `${'x'.repeat(449)}\n${'y'.repeat(50)}`]) {
    const v = always();
    const failed = [];
    await make(v).embed([{ text }], { onError: (i) => failed.push(i) });
    assert.deepEqual([v.calls.length, failed], [1, [0]], `${text.length} characters`);
  }
});

test('a 400 that merely sounds like a length error is not chased down to single characters: found in a review: 25,464 requests for 40 postings', async () => {
  const vertex = fakeVertex({ dim: 4, script: () => apiError(400, 'The output dimensionality 768 exceeds the maximum supported by this model.') });
  const items = Array.from({ length: 40 }, (_, i) => ({ text: `posting ${i} `.padEnd(500, 'x') }));
  const embedder = make(vertex);
  await assert.rejects(embedder.embed(items, { onError: () => {} }), /were all refused/);
  assert.ok(vertex.calls.length < 400, `${vertex.calls.length} requests`);
});

test('there is no default project: a client without one is refused when it is made, before a token is asked for or anything is sent', async () => {
  const vertex = fakeVertex({ dim: 4 });
  let asked = 0;
  for (const project of [undefined, '', null]) {
    assert.throws(() => createEmbedder({ fetch: vertex.fetch, getToken: async () => { asked++; return 'tok-1'; }, project, region: 'r1', model: 'm1', dim: 4 }), /Vertex AI needs the Google Cloud project .*: none was given/, String(project));
  }
  assert.equal(asked, 0);
  assert.equal(vertex.calls.length, 0);
  assert.equal('project' in DEFAULTS, false, 'the defaults are the model, its dimension and the region; the project is the operator\'s to give');
  // the one literal pin of the default region: every other test takes it from DEFAULTS.region
  assert.deepEqual(DEFAULTS, { region: 'asia-northeast1', model: 'gemini-embedding-001', dim: 768 });
});

test('an answer without statistics.token_count is billed at the estimate, so the cost cap still works for a model that reports none: found in a review', async () => {
  const noStats = fakeVertex({ dim: 4, script: (call) => json(200, { predictions: call.body.instances.map((i) => ({ embeddings: { values: rawVector(i.content, 4) } })) }) });
  const embedder = make(noStats, { estimateTokens: (it) => it.text.length });
  const out = await embedder.embed([{ text: 'abcd' }, { text: 'abcdef' }]);
  assert.deepEqual(out.map((r) => r.tokens), [4, 6], 'the estimate stands in for the count');
  assert.equal(embedder.stats.tokens, 10);
  assert.equal(embedder.stats.estimated, 2, 'and the stats say how many counts were estimated');
});
