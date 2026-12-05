// The optional writer of the daily counts to Cloud Storage (the draft of the operator's privacy policy promises that the counts are kept for a year, and the log of the service is not kept so long).
//
// Off unless the operator sets --counts-gcs gs://<bucket>[/<prefix>] (JC_MCP_COUNTS_GCS): the counts are then written, as well as logged, one object for each aggregate that counters.mjs writes
// (a day that is over, and the day as it stands when the server stops): <prefix>/<day in Japan>/<start of the process, UTC>-<number>.json, the JSON of the record, which holds no personal data (the
// kinds of client, the calls of each tool, the empty searches, the words of a fixed vocabulary asked for ten times or more). A write is "create this object if none has the name" (ifGenerationMatch=0): an
// object is never overwritten, so what the service account needs is roles/storage.objectCreator on the bucket (the permission storage.objects.create) and nothing else: it can neither read what was
// written nor change or delete it. The grant is made by the operator, never by this code. Objects of one day from several instances or restarts are summed by whoever reads them.
// The bucket's own lifecycle rule (delete at 365 days) is what keeps the counts for a year and no longer.
//
// The access token is that of the service account (the metadata server on Cloud Run, gcloud on a laptop: the same getToken as the embedder's) and goes only to Google's own address over TLS
// (gcs-endpoint.mjs); a stand-in on this machine (the tests) is sent none. A failure is told in the log, with the status or the kind of error and never a word the far end said or the token, and never stops
// anything: the line of the day is in the log all the same. Failures that asking again may mend (408, 429, 5xx, a network error) are asked for again, up to three times with a growing pause; a 401 renews
// the token once; a 403 or a 404 is not asked again, and says what to grant or that the bucket is not there.
// The address is checked by gcs-endpoint.mjs, which imports nothing, so that the server loads nothing else of Cloud Storage.
import { endpointOf } from './gcs-endpoint.mjs';

const ADDRESS = 'gs://<bucket>[/<prefix>]';

// gs://bucket or gs://bucket/some/prefix -> {bucket, prefix} (no slash at either end of the prefix); a bucket name is 3 to 63 lower-case letters, digits, . _ -
export function parseCountsAddress(address) {
  const m = typeof address === 'string' ? /^gs:\/\/([a-z0-9][a-z0-9._-]{1,61}[a-z0-9])(?:\/([^\u0000-\u001f\u007f]*))?$/.exec(address) : null;
  const prefix = (m?.[2] ?? '').replace(/\/+$/, '');
  if (!m || (prefix !== '' && prefix.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'))) {
    throw new Error(`${JSON.stringify(typeof address === 'string' ? address.slice(0, 120) : address)} is not an address of the form ${ADDRESS} (a bucket, and if wanted a prefix)`);
  }
  return { bucket: m[1], prefix };
}

const compact = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
// -> the name of the object of the n-th write of a process that started at `startedMs`
export const objectNameOf = ({ prefix }, record, startedMs, n) => `${prefix ? `${prefix}/` : ''}${record.day}/${compact(startedMs)}-${n}.json`;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RETRYABLE = (status) => status === 408 || status === 429 || (status >= 500 && status <= 599);

// address: gs://<bucket>[/<prefix>]; getToken: the function of vectors/token.mjs (metadataToken, gcloudToken); endpoint: JC_GCS_ENDPOINT (a stand-in on this machine, for the tests); fetch, sleep, now: for the tests
export function createCountsWriter({ address, getToken, fetch: doFetch = globalThis.fetch, endpoint, now = Date.now, log = () => {}, sleep = defaultSleep, attempts = 3, backoffMs = 500, timeoutMs = 8_000 }) {
  const place = parseCountsAddress(address);
  const target = endpointOf(endpoint); // throws for an address that could take the token anywhere but to Google
  const started = now();
  const where = `gs://${place.bucket}${place.prefix ? `/${place.prefix}` : ''}`;
  let written = 0;
  return {
    address: where,
    // -> {ok: true, name} or {ok: false, status} (status: the HTTP status, or null when there was none); never throws
    async write(record) {
      const name = objectNameOf(place, record, started, ++written);
      const url = `${target.origin}/upload/storage/v1/b/${encodeURIComponent(place.bucket)}/o?uploadType=media&name=${encodeURIComponent(name)}&ifGenerationMatch=0`;
      const body = JSON.stringify(record);
      let token = null, renewed = false, last = null;
      const failed = (why, status = null) => { log(`counts: not written to Cloud Storage (${why})${attempts > 1 ? ` after ${attempts} tries` : ''}; the line of the day is in this log`); return { ok: false, status }; };
      for (let tried = 1; tried <= attempts; tried++) {
        try {
          if (target.token && token === null) token = await getToken();
        } catch (e) {
          log(`counts: not written to Cloud Storage (no access token: ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}); the line of the day is in this log`);
          return { ok: false, status: null };
        }
        let response;
        try {
          response = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(target.token ? { authorization: `Bearer ${token}` } : {}) }, body, signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
          last = { why: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timed out' : String(e?.code ?? e?.name ?? 'network error').slice(0, 40), status: null };
          if (tried < attempts) await sleep(backoffMs * 2 ** (tried - 1));
          continue;
        }
        const status = response.status;
        if (response.ok) { log(`counts: written to gs://${place.bucket}/${name}`); return { ok: true, name }; }
        if (status === 412) { log(`counts: already written to gs://${place.bucket}/${name}`); return { ok: true, name, existed: true }; }
        if (status === 401 && target.token && !renewed) { renewed = true; try { token = await getToken({ refresh: true, stale: token }); } catch { token = null; } continue; }
        if (status === 403) { log(`counts: Cloud Storage refused the write (HTTP 403): the service account needs roles/storage.objectCreator on gs://${place.bucket}; the line of the day is in this log`); return { ok: false, status }; }
        if (status === 404) { log(`counts: no bucket gs://${place.bucket} (HTTP 404); the line of the day is in this log`); return { ok: false, status }; }
        if (!RETRYABLE(status)) { log(`counts: the write was not accepted (HTTP ${status}); the line of the day is in this log`); return { ok: false, status }; }
        last = { why: `HTTP ${status}`, status };
        if (tried < attempts) await sleep(backoffMs * 2 ** (tried - 1));
      }
      return failed(last?.why ?? 'unknown', last?.status ?? null);
    },
  };
}
