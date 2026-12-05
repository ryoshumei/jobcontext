// What the command lines (build.mjs, match.mjs) and the server (mcp/embedder.mjs) share: the embedder settings from flags, then VECTORS_* environment variables, then the
// defaults of the provider; and the embedder the command lines make. Model, dimension, region and project are settings, and every stored vector carries its model and dimension,
// so a second model can be built into the same file and compared with the first.
//
// The provider is the offline stand-in (fake.mjs: no network, no cost, nothing like a semantic model) or Vertex AI (embed.mjs: paid, in the Google Cloud project of the operator;
// there is no default project). --provider fake|vertex names it, and --fake is --provider fake. When none is named:
//   - a model that is named (--model, VECTORS_MODEL) says which: a fake- model is the stand-in's, any other Vertex AI's;
//   - the server (sets: the vector sets of its file, as vectorSets gives them) takes the model and the dimension of the vectors it would search, those of the default recipe:
//     the one set there is, or among several the one of the Vertex default (the model the server took before there was a choice) or of the dimension given; a file with no such
//     vectors gets the stand-in, which can spend nothing (the meaning tools then say that the file has no vectors);
//   - a caller that looks at no file gets Vertex AI with its defaults; without a project it cannot embed anything (the server says so when a tool would embed).
// A command that writes vectors infers nothing (makeEmbedder): --fake, --provider or a project (Vertex AI) must say which, or it stops before anything is written or sent.
// A silent fake build into the main file would be worse than an error, and so would a paid one nobody asked for.
import { DEFAULTS, createEmbedder } from './embed.mjs';
import { FAKE_PREFIX, createFakeEmbedder } from './fake.mjs';
import { DEFAULT_RECIPE } from './recipe.mjs';
import { gcloudToken } from './token.mjs';

export const PROVIDERS = ['fake', 'vertex'];
const FAKE_DEFAULTS = { model: 'fake-hash', dim: 64 };

export const EMBEDDER_OPTIONS = {
  provider: { type: 'string' }, model: { type: 'string' }, dim: { type: 'string' }, region: { type: 'string' }, project: { type: 'string' },
  concurrency: { type: 'string' }, 'batch-texts': { type: 'string' }, 'batch-tokens': { type: 'string' },
  fake: { type: 'boolean' },
};

export const EMBEDDER_USAGE = `  --provider fake|vertex   the embedder, which has no default: a command that writes vectors stops unless --provider, --fake or a project names it
  --fake             --provider fake: the offline stand-in embedder, no network, no gcloud, no cost; stores under the model name fake-hash (default 64 dimensions)
  --project P        the Google Cloud project that pays for Vertex AI (--provider vertex, which a project alone also selects); or VECTORS_PROJECT. There is no default project
  --model M --dim D --region R   the model of Vertex AI (default ${DEFAULTS.model}, ${DEFAULTS.dim} dimensions, ${DEFAULTS.region}); or VECTORS_MODEL, VECTORS_DIM,
                     VECTORS_REGION. Vectors are stored with their model and dimension
  --concurrency N    requests in flight (default 4)
  --batch-texts N    texts per request (default 250, the documented cap)
  --batch-tokens N   estimated tokens per request (default 18000; the documented cap is 20000)`;

// A positive integer (or, with float, a positive number) from a flag or a setting; undefined stays undefined.
export function positive(name, value, { float = false } = {}) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || (!float && !Number.isInteger(n))) throw new Error(`${name} must be a positive ${float ? 'number' : 'integer'}, not ${JSON.stringify(value)}`);
  return n;
}

const given = (value) => (value === undefined || value === null || value === '' ? undefined : value); // an empty variable is no setting
const providerOfModel = (model) => (String(model).startsWith(FAKE_PREFIX) ? 'fake' : 'vertex');

// The provider the flags name (--provider, or --fake), or null.
function namedProvider(values) {
  const { provider } = values;
  if (provider !== undefined && !PROVIDERS.includes(provider)) throw new Error(`--provider must be ${PROVIDERS.join(' or ')}, not ${JSON.stringify(provider)}`);
  if (values.fake && provider === 'vertex') throw new Error('--fake is --provider fake: it cannot be given with --provider vertex');
  return values.fake ? 'fake' : provider ?? null;
}

// The set of vectors the server searches when nothing is named: the one of the default recipe (of the dimension given, if one is), the Vertex default among several, null when
// there is none. Several and none of them the default: the operator names one.
function setOfFile(sets, dim) {
  const usable = sets.filter((s) => s.recipe === DEFAULT_RECIPE && (dim === undefined || s.dim === dim));
  if (usable.length <= 1) return usable[0] ?? null;
  const vertexDefault = usable.find((s) => s.model === DEFAULTS.model && s.dim === DEFAULTS.dim);
  if (vertexDefault) return vertexDefault;
  throw new Error(`the file holds ${usable.length} sets of vectors (${usable.map((s) => `${s.model}, ${s.dim} dimensions`).join('; ')}): name the one to search with --model and --dim`);
}

// values: the flags (provider, fake, model, dim, region, project, concurrency, batch-texts, batch-tokens); env: where the VECTORS_* variables are looked up; sets: the vector sets of
// the server's file, when the caller has one. -> {provider, source, model, dim, region, project, concurrency, batchTexts, batchTokens}; source says how the provider was chosen:
// 'named', 'model', 'file', 'empty' (a file with no vectors to search) or 'default' (no file looked at). region and project are Vertex AI's (undefined for the stand-in);
// project is undefined when none is given: there is no default.
export function embedderSettings(values, env = process.env, { sets } = {}) {
  const pick = (flag, name) => given(values[flag]) ?? given(env[name]);
  let model = pick('model', 'VECTORS_MODEL');
  let dim = positive('--dim', pick('dim', 'VECTORS_DIM'));
  let provider = namedProvider(values), source = provider ? 'named' : null;
  if (!provider && model !== undefined) { provider = providerOfModel(model); source = 'model'; }
  if (!provider && sets) {
    const found = setOfFile(sets, dim);
    if (found) { ({ model, dim } = found); provider = providerOfModel(model); source = 'file'; } else { provider = 'fake'; source = 'empty'; }
  }
  if (!provider) { provider = 'vertex'; source = 'default'; }
  const defaults = provider === 'fake' ? FAKE_DEFAULTS : DEFAULTS;
  model ??= defaults.model;
  dim ??= defaults.dim;
  if (provider === 'fake' && !model.startsWith(FAKE_PREFIX)) {
    throw new Error(`--fake stores vectors under the model name it is given, which must start with "${FAKE_PREFIX}", not "${model}" (from --model or VECTORS_MODEL): a fake vector under a real model's name cannot be told from a real one. Drop --model / VECTORS_MODEL, or name it ${FAKE_PREFIX}<something>`);
  }
  return {
    provider,
    source,
    model,
    dim,
    region: provider === 'vertex' ? pick('region', 'VECTORS_REGION') ?? DEFAULTS.region : undefined,
    project: provider === 'vertex' ? pick('project', 'VECTORS_PROJECT') : undefined,
    concurrency: positive('--concurrency', values.concurrency),
    batchTexts: positive('--batch-texts', values['batch-texts']),
    batchTokens: positive('--batch-tokens', values['batch-tokens']),
  };
}

export const NO_PROVIDER = 'which embedder makes the vectors? None was named: --fake (or --provider fake) for the offline stand-in, which costs nothing and ranks by shared characters, not by meaning, or Vertex AI with the project that pays for it (--project or VECTORS_PROJECT). Nothing was written or sent';
export const NO_PROJECT = '--provider vertex needs the Google Cloud project that pays for the embeddings: --project or VECTORS_PROJECT (there is no default project). Nothing was written or sent';

// The embedder of a command line that writes vectors (build.mjs) or embeds a text (match.mjs). Nothing is inferred: the provider is named, or a project says Vertex AI.
export function makeEmbedder(values, env = process.env) {
  const named = namedProvider(values);
  if (!named && (given(values.project) ?? given(env.VECTORS_PROJECT)) === undefined) throw new Error(NO_PROVIDER);
  const s = embedderSettings({ ...values, fake: undefined, provider: named ?? 'vertex' }, env);
  if (s.provider === 'fake') return createFakeEmbedder({ dim: s.dim, model: s.model });
  if (s.project === undefined) throw new Error(NO_PROJECT);
  const { provider, source, ...options } = s;
  return createEmbedder({ ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)), getToken: gcloudToken() });
}
