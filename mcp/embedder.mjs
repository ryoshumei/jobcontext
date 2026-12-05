// The embedder the server turns a request (search_by_meaning) or a profile (match_resume) into a vector with: the offline stand-in (vectors/fake.mjs), or Vertex AI through
// vectors/embed.mjs, with the access token from gcloud, or from the metadata server of a Google Cloud VM with --token-source metadata.
//
// Which one: --fake names the stand-in; with no provider named, the vectors of the file decide (vectors/config.mjs embedderSettings): a file of fake- vectors gets the stand-in
// of their model and dimension, so that a file built with build.mjs --fake is served with no flag at all; a file of any other model gets Vertex AI, which needs the Google Cloud
// project of the operator (VECTORS_PROJECT or --project; there is no default). Without it the server starts all the same and similar_jobs (which embeds nothing) works: the tools
// that would embed refuse, nothing is asked for or sent, and the log says which variable is missing. A file with no vectors gets the stand-in, which can spend nothing.
//
// The vector layer's client is made for building the index overnight: seven tries, pauses of up to a minute, a two-minute timeout per request, a Retry-After of up to five
// minutes honoured. A person is waiting for this one, so it has a policy of its own (QUERY_POLICY): one retry, a 15 second timeout (for gcloud too), and a Retry-After of more
// than two seconds is not waited for; the failure is reported at once and the model is told to try again later (vectors.mjs).
import { embedderSettings } from '../vectors/config.mjs';
import { createEmbedder } from '../vectors/embed.mjs';
import { createFakeEmbedder } from '../vectors/fake.mjs';
import { gcloudToken, metadataToken } from '../vectors/token.mjs';

export const QUERY_POLICY = Object.freeze({ retries: 1, backoffMs: 500, maxBackoffMs: 2_000, timeoutMs: 15_000, maxRetryAfterMs: 2_000, tokenTimeoutMs: 15_000 });

// -> the vector sets of a file, [{model, dim, recipe}] in their order, read from the primary key of chunk_vectors one set at a time (a seek each: no vector is read, and a file of
// 200,000 vectors costs no more than one of ten); [] when there is no vector table; null when the file cannot be read (the opening of the service then says why, or the vector
// index does, as it always has). node:sqlite is imported here, not at the top, as store.mjs does: a Node without it gets the store's message.
export async function vectorSetsOf(file) {
  let db;
  try { const { DatabaseSync } = await import('node:sqlite'); db = new DatabaseSync(file, { readOnly: true, timeout: 30_000 }); } catch { return null; }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'").get()) return [];
    const first = db.prepare('SELECT model, dim, recipe FROM chunk_vectors ORDER BY model, dim, recipe LIMIT 1');
    const next = db.prepare('SELECT model, dim, recipe FROM chunk_vectors WHERE (model, dim, recipe) > (?, ?, ?) ORDER BY model, dim, recipe LIMIT 1');
    const sets = [];
    for (let row = first.get(); row; row = next.get(row.model, row.dim, row.recipe)) sets.push({ model: row.model, dim: row.dim, recipe: row.recipe });
    return sets;
  } catch { return null; } finally { db.close(); }
}

// What the log says at start of an embedder the operator did not name, when there is something to say: that it is the stand-in, or that Vertex AI has no project. The live service
// (Vertex AI vectors, VECTORS_PROJECT set) has nothing new to say. Never the project itself.
function noteOf(s) {
  const how = s.source === 'file' ? 'as the vectors of the file were made' : s.source === 'model' ? 'as the model named (--model or VECTORS_MODEL) is' : null;
  if (s.provider === 'fake' && how) return `embedding: the offline stand-in (${s.model}, ${s.dim} dimensions), ${how}: nothing is sent anywhere and nothing is paid; search_by_meaning and match_resume rank by shared characters, not by meaning`;
  if (s.provider === 'vertex' && s.project === undefined && s.source !== 'default') {
    return `embedding: Vertex AI ${s.model} (${s.dim} dimensions), ${how ?? 'as --provider names it'}; VECTORS_PROJECT is not set (nor --project), so search_by_meaning and match_resume cannot embed a request until it is (similar_jobs works without it)`;
  }
  return null;
}

// Vertex AI without a project: the model and the dimension of the vectors, for similar_jobs and for the vector index, and an embed() that refuses before a token is asked for.
// What it says reaches the operator's log (vectors.mjs, with the kind of failure "other"); the model gets the fixed words of that kind.
function withoutProject({ model, dim, region }) {
  const refusal = () => new Error(`VECTORS_PROJECT is not set (nor --project): the vectors are of ${model}, which Vertex AI embeds, and it needs the Google Cloud project that pays for it. Nothing was sent`);
  return { model, dim, region, project: undefined, embed: async () => { throw refusal(); }, secrets: () => [] };
}

// values: the embedder flags (provider, fake, model, dim, region, project) as vectors/config.mjs reads them, and 'token-source' (gcloud, the default, or metadata); env: where the
// VECTORS_* variables are looked up. overrides: {fetch, getToken, metadataFetch, sleep, random}, for the tests (a scripted far end, no gcloud, no metadata server). sets: the vector
// sets of the server's file (vectorSetsOf), which decide when no provider is named; without them (a caller that has not opened the file yet) Vertex AI with its defaults.
// -> {embedder, note}: note is a line for the log at start, or null; embedder.secrets() lists what must never be written to a log: the last access token and the project.
export function makeQueryEmbedder(values, env = process.env, overrides = {}, { sets } = {}) {
  const settings = embedderSettings(values, env, { sets });
  const note = noteOf(settings);
  if (settings.provider === 'fake') return { embedder: createFakeEmbedder({ dim: settings.dim, model: settings.model }), note };
  if (settings.project === undefined) return { embedder: withoutProject(settings), note };
  let lastToken = null;
  const source = overrides.getToken ?? (values['token-source'] === 'metadata'
    ? metadataToken({ timeoutMs: QUERY_POLICY.tokenTimeoutMs, ...(overrides.metadataFetch ? { fetch: overrides.metadataFetch } : {}) })
    : gcloudToken({ timeoutMs: QUERY_POLICY.tokenTimeoutMs }));
  const getToken = async (options) => (lastToken = await source(options));
  const embedder = createEmbedder({
    model: settings.model,
    dim: settings.dim,
    region: settings.region,
    project: settings.project,
    getToken,
    retries: QUERY_POLICY.retries,
    backoffMs: QUERY_POLICY.backoffMs,
    maxBackoffMs: QUERY_POLICY.maxBackoffMs,
    timeoutMs: QUERY_POLICY.timeoutMs,
    maxRetryAfterMs: QUERY_POLICY.maxRetryAfterMs,
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
    ...(overrides.sleep ? { sleep: overrides.sleep } : {}),
    ...(overrides.random ? { random: overrides.random } : {}),
  });
  return { embedder: Object.assign(embedder, { secrets: () => [lastToken, settings.project] }), note };
}
