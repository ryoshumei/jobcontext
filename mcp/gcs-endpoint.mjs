// Where the requests to Cloud Storage go, and whether the access token goes with them: the check of JC_GCS_ENDPOINT that the writer of the daily counts (counts-writer.mjs) makes, and that
// the operator's download of a serving file from Cloud Storage (not in this repository) makes too. It is a module of its own, and imports nothing, so that a server that writes counts loads
// nothing else of Cloud Storage.
export const DEFAULT_ENDPOINT = 'https://storage.googleapis.com';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// -> {origin, token}: where the requests go, and whether the token goes with them. Google's own address by default; an address of the Google APIs over TLS (a private or mTLS
// endpoint); or a stand-in on this machine (the tests, a local measurement), which gets no token. Anything else is refused, so that a setting cannot send a token elsewhere.
export function endpointOf(value) {
  if (value === undefined || value === null || value === '') return { origin: DEFAULT_ENDPOINT, token: true };
  const refuse = (why) => new Error(`JC_GCS_ENDPOINT ${JSON.stringify(String(value).slice(0, 120))} ${why}: it must be an https address under googleapis.com, or http(s) on this machine`);
  let url;
  try { url = new URL(String(value)); } catch { throw refuse('is not a URL'); }
  if (url.username || url.password) throw refuse('holds a user name or a password');
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) throw refuse('has a path, a query or a fragment');
  if (LOOPBACK.has(url.hostname) && (url.protocol === 'http:' || url.protocol === 'https:')) return { origin: url.origin, token: false };
  if (url.protocol === 'https:' && url.hostname.endsWith('.googleapis.com')) return { origin: url.origin, token: true };
  throw refuse('is not one of those');
}
