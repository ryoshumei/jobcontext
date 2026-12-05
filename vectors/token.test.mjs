// Run: node --test vectors/token.test.mjs
// The gcloud access-token source with an injected command runner: nothing here starts gcloud.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gcloudToken } from './token.mjs';

test('gcloudToken runs `gcloud auth print-access-token` with CLOUDSDK_PYTHON, caches the token, and refreshes on expiry or on demand', async () => {
  const runs = [];
  let n = 0;
  const run = async (command, args, env) => { runs.push({ command, args, env }); return `fake-token-${++n}\n`; };
  let clock = 0;
  const getToken = gcloudToken({ run, now: () => clock, ttlMs: 1000, env: { PATH: '/usr/bin', CLOUDSDK_PYTHON: '/opt/python-3.12/bin/python3' } });

  assert.equal(await getToken(), 'fake-token-1', 'the trailing newline is gone');
  assert.equal(await getToken(), 'fake-token-1');
  assert.equal(runs.length, 1, 'cached');
  assert.equal(runs[0].command, 'gcloud');
  assert.deepEqual(runs[0].args, ['auth', 'print-access-token']);
  assert.equal(runs[0].env.CLOUDSDK_PYTHON, '/opt/python-3.12/bin/python3');

  clock = 1500;
  assert.equal(await getToken(), 'fake-token-2', 'expired after the ttl');
  assert.equal(await getToken({ refresh: true, stale: 'fake-token-1' }), 'fake-token-2', 'a caller holding an older token gets the current one: somebody refreshed already');
  assert.equal(runs.length, 2);
  assert.equal(await getToken({ refresh: true, stale: 'fake-token-2' }), 'fake-token-3', 'the current token was rejected: a new one');

  const all = await Promise.all([getToken({ refresh: true, stale: 'fake-token-3' }), getToken({ refresh: true, stale: 'fake-token-3' }), getToken()]);
  assert.deepEqual(all, ['fake-token-4', 'fake-token-4', 'fake-token-4'], 'callers that arrive while a refresh runs wait for it');
  assert.equal(runs.length, 4, 'parallel callers share one gcloud run');
});

test('the Python of gcloud is CLOUDSDK_PYTHON of the environment and nothing else: gcloud gets the environment as it is, and no Python of this machine is put in when the variable is not set', async () => {
  const seen = [];
  const run = async (command, args, env) => { seen.push(env); return 'fake-token-ok'; };
  await gcloudToken({ run, env: { PATH: '/usr/bin', HOME: '/example/home' } })();
  assert.deepEqual(seen[0], { PATH: '/usr/bin', HOME: '/example/home' }, 'no CLOUDSDK_PYTHON of its own, whatever Pythons this machine has');
  await gcloudToken({ run, env: { PATH: '/usr/bin', CLOUDSDK_PYTHON: '/somewhere/python3' } })();
  assert.deepEqual(seen[1], { PATH: '/usr/bin', CLOUDSDK_PYTHON: '/somewhere/python3' });
  const source = readFileSync(new URL('./token.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /homebrew|python3\.\d/i, 'no path of a Python on some machine');
});

test('a failing gcloud is an error that names the command and nothing secret; the next call tries again', async () => {
  let fail = true;
  const run = async () => { if (fail) throw new Error('ERROR: (gcloud.auth.print-access-token) Your current active account does not have any valid credentials'); return 'fake-token-ok'; };
  const getToken = gcloudToken({ run });
  await assert.rejects(getToken(), /gcloud auth print-access-token failed.*does not have any valid credentials/);
  fail = false;
  assert.equal(await getToken(), 'fake-token-ok');
});

test('only a single line that looks like an access token is accepted, and nothing of a rejected output is quoted: found in a review', async () => {
  const SECRET = 'FAKE-SECRET-TOKEN-0123456789';
  for (const out of [`Updates are available for some components.\n${SECRET}\n`, `${SECRET} extra words`, `Bearer ${SECRET}`, `${SECRET}\r\nX-Injected: 1`, '', '  \n ']) {
    const getToken = gcloudToken({ run: async () => out });
    await assert.rejects(getToken(), (e) => /^gcloud auth print-access-token failed: .*not an access token/.test(e.message)
      && !JSON.stringify([e.message, e.stack]).includes('FAKE-SECRET') && !e.message.includes('Updates are available'), JSON.stringify(out.slice(0, 20)));
  }
  assert.equal(await gcloudToken({ run: async () => 'fake.a0Token-xyz_123~+/=\n' })(), 'fake.a0Token-xyz_123~+/=', 'the characters of a real token pass');
});

test('timeoutMs is handed to the command runner (60 seconds by default), so a caller that cannot wait that long can say so', async () => {
  const seen = [];
  const run = async (command, args, env, timeoutMs) => { seen.push(timeoutMs); return 'fake-token-ok'; };
  await gcloudToken({ run })();
  await gcloudToken({ run, timeoutMs: 15_000 })();
  assert.deepEqual(seen, [60_000, 15_000]);
});

// ---- the metadata server of a Google Cloud VM: the access token of the service account the VM runs as -------------------------------------------------------------------------
const { metadataToken, METADATA_TOKEN_URL } = await import('./token.mjs');

const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('metadataToken asks the metadata server with the Metadata-Flavor header, keeps the token until shortly before it expires, and refreshes on demand like gcloudToken', async () => {
  const calls = [];
  let n = 0, expiresIn = 3599;
  const fetch = async (url, options) => { calls.push({ url, options }); return answer({ access_token: `fake-meta-token-${++n}`, expires_in: expiresIn, token_type: 'Bearer' }); };
  let clock = 0;
  const getToken = metadataToken({ fetch, now: () => clock, marginMs: 300_000 });

  assert.equal(await getToken(), 'fake-meta-token-1');
  assert.equal(calls[0].url, METADATA_TOKEN_URL);
  assert.equal(METADATA_TOKEN_URL, 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token');
  assert.equal(calls[0].options.headers['Metadata-Flavor'], 'Google');
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'a timeout: the metadata server is on the same machine, and if it does not answer something is wrong');
  clock = 3_000_000;
  assert.equal(await getToken(), 'fake-meta-token-1', 'cached until expires_in minus the margin (3,299 s - 300 s = 2,999 s)');
  assert.equal(calls.length, 1);
  clock = 3_300_000;
  assert.equal(await getToken(), 'fake-meta-token-2', 'expired');
  assert.equal(await getToken({ refresh: true, stale: 'fake-meta-token-1' }), 'fake-meta-token-2', 'a caller holding an older token gets the current one');
  assert.equal(calls.length, 2);
  assert.equal(await getToken({ refresh: true, stale: 'fake-meta-token-2' }), 'fake-meta-token-3', 'the current token was refused: a new one');
  const all = await Promise.all([getToken({ refresh: true, stale: 'fake-meta-token-3' }), getToken({ refresh: true, stale: 'fake-meta-token-3' }), getToken()]);
  assert.deepEqual(all, ['fake-meta-token-4', 'fake-meta-token-4', 'fake-meta-token-4']);
  assert.equal(calls.length, 4, 'parallel callers share one request');
  expiresIn = 120; // a token that lives less than the margin is not kept
  clock = 10_000_000;
  assert.equal(await getToken({ refresh: true }), 'fake-meta-token-5');
  assert.equal(await getToken(), 'fake-meta-token-6', 'and is asked for again at once');
});

test('a metadata server that fails, or answers with something that is not a token, is an error that names the cause and quotes nothing it was sent; the next call tries again', async () => {
  const SECRET = 'FAKE-SECRET-TOKEN-0123456789';
  let reply = answer({ error: `forbidden ${SECRET}` }, 403);
  const getToken = metadataToken({ fetch: async () => reply });
  await assert.rejects(getToken(), (e) => /^metadata server token request failed: HTTP 403$/.test(e.message) && !e.message.includes('FAKE-SECRET'));
  for (const body of [{ access_token: `${SECRET} extra`, expires_in: 3000 }, { access_token: `Bearer ${SECRET}`, expires_in: 3000 }, { access_token: `${SECRET}\r\nX-Injected: 1`, expires_in: 3000 }, { access_token: '', expires_in: 3000 }, { access_token: 7, expires_in: 3000 }, {}, [], null, 'not an object']) {
    reply = { ok: true, status: 200, json: async () => body };
    await assert.rejects(getToken(), (e) => /^metadata server token request failed: .*not an access token/.test(e.message) && !JSON.stringify([e.message, e.stack]).includes('FAKE-SECRET'), JSON.stringify(body));
  }
  reply = { ok: true, status: 200, json: async () => { throw new SyntaxError(`Unexpected token in ${SECRET}`); } };
  await assert.rejects(getToken(), (e) => /^metadata server token request failed: .*not JSON/.test(e.message) && !e.message.includes('FAKE-SECRET'));
  const down = metadataToken({ fetch: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } });
  await assert.rejects(down(), (e) => /^metadata server token request failed: fetch failed \(ENOTFOUND\)$/.test(e.message));
  reply = answer({ access_token: 'fake-token-ok', expires_in: 3000 });
  assert.equal(await getToken(), 'fake-token-ok', 'the next call asks again');
  const noExpiry = metadataToken({ fetch: async () => answer({ access_token: 'fake-token-noexp' }), now: () => 0 });
  assert.equal(await noExpiry(), 'fake-token-noexp', 'a missing expires_in is a short life, not an error');
});

test('timeoutMs reaches the request (10 seconds by default)', async () => {
  const seen = [];
  const fetch = async (url, options) => { seen.push(options.signal.aborted === false); return answer({ access_token: 'fake-token-ok', expires_in: 3000 }); };
  await metadataToken({ fetch })();
  await metadataToken({ fetch, timeoutMs: 2000 })();
  assert.deepEqual(seen, [true, true]);
  const slow = metadataToken({ fetch: (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })))), timeoutMs: 20 });
  await assert.rejects(slow(), (e) => /^metadata server token request failed: timed out after 20 ms$/.test(e.message));
});
