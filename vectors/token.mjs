// The bearer token for Vertex AI from `gcloud auth print-access-token`. It lives in memory only: never logged, never in an error message, never written.
import { execFile } from 'node:child_process';

// What an access token is made of. Anything else (an update notice on stdout, a second line, a header injection) is not sent anywhere and not quoted.
export const TOKEN_SHAPE = /^[\w.~+\/=-]+$/;

// Runs a command and gives its stdout. On failure only the first line of stderr is kept (stdout is where a token would be).
const execute = (command, args, env, timeoutMs = 60_000) => new Promise((resolve, reject) => {
  execFile(command, args, { env, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
    if (err) reject(new Error(String(stderr || err.message).split('\n').find((l) => l.trim()) ?? 'unknown error'));
    else resolve(stdout);
  });
});

// -> async getToken({refresh, stale} = {}). Tokens last about an hour: one is kept for ttlMs (45 min). {refresh: true, stale: token} asks for a new one
// because `token` was refused, but only if it is still the current one (a request that was in flight while another refreshed holds an older token).
// Callers that arrive while gcloud runs wait for that run, so a burst of 401s starts gcloud once.
// gcloud runs with the environment it is given (env, the process's by default) and nothing added: the Python it runs on is CLOUDSDK_PYTHON of that environment when it is set, and gcloud's own
// choice when it is not (a machine whose gcloud needs another Python sets the variable; the weekly refresh's runner does, for the steps that call gcloud).
export function gcloudToken({ run = execute, ttlMs = 45 * 60_000, now = Date.now, env = process.env, timeoutMs = 60_000 } = {}) {
  let current = null, at = 0, inflight = null;
  return async function getToken({ refresh = false, stale } = {}) {
    if (inflight) return inflight;
    const forced = refresh && (stale === undefined || stale === current);
    if (current && !forced && now() - at < ttlMs) return current;
    inflight = run('gcloud', ['auth', 'print-access-token'], { ...env }, timeoutMs)
      .then((out) => {
        const token = String(out).trim();
        if (!TOKEN_SHAPE.test(token)) throw new Error('its output is not an access token (one line of letters, digits and . _ ~ + / = -); it is not shown here');
        current = token; at = now();
        return token;
      })
      .catch((e) => { throw new Error(`gcloud auth print-access-token failed: ${e.message}`); })
      .finally(() => { inflight = null; });
    return inflight;
  };
}

// The same from the metadata server of a Google Cloud VM, which gives the access token of the service account the VM runs as (no gcloud needed, nothing to log in to).
// The token is kept until `marginMs` before it expires; {refresh: true, stale: token} asks for a new one as in gcloudToken. A failure says what failed and quotes nothing that
// was received: an answer that is not a token is not shown.
export const METADATA_TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

export function metadataToken({ fetch: doFetch = globalThis.fetch, url = METADATA_TOKEN_URL, now = Date.now, marginMs = 5 * 60_000, timeoutMs = 10_000 } = {}) {
  let current = null, until = 0, inflight = null;
  const fail = (why) => new Error(`metadata server token request failed: ${why}`);
  async function request() {
    let res;
    try {
      res = await doFetch(url, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const code = e?.cause?.code ?? e?.code;
      throw fail(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : `${e?.message ?? 'no answer'}${code ? ` (${code})` : ''}`);
    }
    if (!res.ok) throw fail(`HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw fail('its answer is not JSON'); }
    const token = body?.access_token;
    if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) throw fail('its answer is not an access token (one line of letters, digits and . _ ~ + / = -); it is not shown here');
    const seconds = Number(body.expires_in);
    return { token, lifeMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2 * marginMs };
  }
  return async function getToken({ refresh = false, stale } = {}) {
    if (inflight) return inflight;
    const forced = refresh && (stale === undefined || stale === current);
    if (current && !forced && now() < until) return current;
    inflight = request()
      .then(({ token, lifeMs }) => { current = token; until = now() + Math.max(0, lifeMs - marginMs); return token; })
      .finally(() => { inflight = null; });
    return inflight;
  };
}
