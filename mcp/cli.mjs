// The command line of server.mjs: flags, then JC_MCP_* environment variables, then the defaults of config.mjs. Pure (no I/O), so that tests can feed it anything.
import { parseArgs } from 'node:util';
import { ConfigError } from './config.mjs';

// flag -> [setting, environment variable, kind]
const SETTINGS = {
  db: ['db', 'JC_MCP_DB', 'string'],
  'ai-restricted': ['aiRestricted', 'JC_MCP_AI_RESTRICTED', 'string'],
  'search-index': ['searchIndex', 'JC_MCP_SEARCH_INDEX', 'string'],
  'part-time-only': ['partTimeOnly', 'JC_MCP_PART_TIME_ONLY', 'string'],
  'match-resume': ['matchResume', 'JC_MCP_MATCH_RESUME', 'string'],
  leaders: ['leaders', 'JC_MCP_LEADERS', 'string'],
  'source-text': ['sourceText', 'JC_MCP_SOURCE_TEXT', 'string'],
  'title-note': ['titleNote', 'JC_MCP_TITLE_NOTE', 'string'],
  'counts-gcs': ['countsGcs', 'JC_MCP_COUNTS_GCS', 'string'],
  'search-per-company': ['searchPerCompany', 'JC_MCP_SEARCH_PER_COMPANY', 'number'],
  'match-per-company': ['matchPerCompany', 'JC_MCP_MATCH_PER_COMPANY', 'number'],
  'max-results': ['maxResults', 'JC_MCP_MAX_RESULTS', 'number'],
  'max-text-chars': ['maxTextChars', 'JC_MCP_MAX_TEXT_CHARS', 'number'],
  'snippet-chars': ['snippetChars', 'JC_MCP_SNIPPET_CHARS', 'number'],
  'max-resume-chars': ['maxResumeChars', 'JC_MCP_MAX_RESUME_CHARS', 'number'],
  'max-request-chars': ['maxRequestChars', 'JC_MCP_MAX_REQUEST_CHARS', 'number'],
  http: ['http', 'JC_MCP_HTTP', 'number'],
  'http-host': ['httpHost', 'JC_MCP_HTTP_HOST', 'string'],
  access: ['access', 'JC_MCP_ACCESS', 'string'],
  'http-max-body': ['httpMaxBody', 'JC_MCP_HTTP_MAX_BODY', 'number'],
  'http-max-concurrent': ['httpMaxConcurrent', 'JC_MCP_HTTP_MAX_CONCURRENT', 'number'],
  'http-rate': ['httpRate', 'JC_MCP_HTTP_RATE', 'number'],
  'match-rate': ['matchRate', 'JC_MCP_MATCH_RATE', 'number'],
  'match-daily': ['matchDaily', 'JC_MCP_MATCH_DAILY', 'number'],
  'meaning-rate': ['meaningRate', 'JC_MCP_MEANING_RATE', 'number'],
  'meaning-daily': ['meaningDaily', 'JC_MCP_MEANING_DAILY', 'number'],
  'daily-limit': ['dailyLimit', 'JC_MCP_DAILY_LIMIT', 'number'],
  'per-minute': ['perMinute', 'JC_MCP_PER_MINUTE', 'number'],
  'http-timeout': ['httpTimeoutSeconds', 'JC_MCP_HTTP_TIMEOUT', 'number'],
};
// environment variables that are not settings: the secret of the HTTP mode (never a flag: a flag shows in the process list) and where the embedder gets its access token
const TOKEN_VARIABLE = 'JC_MCP_TOKEN', TOKEN_SOURCE_VARIABLE = 'JC_MCP_TOKEN_SOURCE';
// a setting that is a switch: flag, setting, environment variable (1, true, on or yes turn it on; 0, false, off or no leave it off)
const SWITCH = ['allow-unreachable-cap', 'allowUnreachableCap', 'JC_MCP_ALLOW_UNREACHABLE_CAP'];
export const TOKEN_SOURCES = ['gcloud', 'metadata'];
// The settings of the embedder that match_resume uses, as the other command lines of the repository have them (vectors/config.mjs reads VECTORS_MODEL, VECTORS_DIM, ... itself).
const EMBEDDER_FLAGS = { model: { type: 'string' }, dim: { type: 'string' }, region: { type: 'string' }, project: { type: 'string' }, fake: { type: 'boolean' }, 'token-source': { type: 'string' } };

export const USAGE = `jobContext MCP server (stdio; HTTP with --http). Usage: node mcp/server.mjs --db <file> [options]
  --db <file>                 the SQLite file of the postings, or a serving file made of it (opened read-only)               [JC_MCP_DB]
  --ai-restricted <mode>      serve (default): postings tagged ai_restricted (sites that bar AI crawlers) are found and read   [JC_MCP_AI_RESTRICTED]
                              exclude: public mode, they are not served anywhere
  --search-index <mode>       auto (default): search_jobs uses the search index when the file has a good one (node mcp/build-index.mjs   [JC_MCP_SEARCH_INDEX]
                              --db <file> makes it) and says on stderr when it does not; off: never, the slower paths of before the index
  --part-time-only <mode>     hide (default): postings that offer nothing but part-time work (パート・アルバイト; job_fields.part_time_only, made by   [JC_MCP_PART_TIME_ONLY]
                              the field build of the operator's pipeline) are not found by search_jobs or match_resume; get_job still reads them. show: they are served
  --search-per-company N      most results of one company in a search_jobs list (default 0: no limit); a call that names one company has no limit    [JC_MCP_SEARCH_PER_COMPANY]
  --match-per-company N       the same for a match_resume list (default 0)                                                                          [JC_MCP_MATCH_PER_COMPANY]
  --allow-unreachable-cap     a cap per company hides the postings over it from every page (they are only counted, in folded.company_cap; no page lists them), so   [JC_MCP_ALLOW_UNREACHABLE_CAP]
                              the HTTP mode refuses one unless you pass this (HTTP mode only)
  --max-results N             most postings one search_jobs / match_resume call returns (default 25, at most 200)             [JC_MCP_MAX_RESULTS]
  --max-text-chars N          most characters of a posting one get_job call returns (default 16000)                           [JC_MCP_MAX_TEXT_CHARS]
  --snippet-chars N           length of the snippet / passage shown with each result (default 160)                            [JC_MCP_SNIPPET_CHARS]
  --max-resume-chars N        longest profile match_resume accepts (default 6000; 3,000 characters are one paid text)         [JC_MCP_MAX_RESUME_CHARS]
  --match-resume <mode>       on (default): match_resume is one of the tools. off: it is not, for a design                            [JC_MCP_MATCH_RESUME]
                              that takes no resume (search_by_meaning takes a short request about the job to find instead)
  --max-request-chars N       longest request search_by_meaning accepts (default 200, at most 1000: a sentence, not a profile)      [JC_MCP_MAX_REQUEST_CHARS]
  --leaders <mode>            show (default): get_company tells who represents a company (gBizINFO, with the day of the record)   [JC_MCP_LEADERS]
                              hide: no representative in any answer, and no business summary or company-type quote that names a person
  --source-text <mode>        full (default): get_job gives the text of a posting in pages, get_company the words a company wrote of itself                         [JC_MCP_SOURCE_TEXT]
                              excerpt: get_job gives the facts, the requirement lines as short quotes, the url and the day, and no text;
                              get_company cuts the company's own words to one sentence marked 企業自述
  --title-note <words>        words in brackets after jobContext in the title of the server and the first words of its instructions   [JC_MCP_TITLE_NOTE]
                              (default: none; at most 14 characters; not shown with --source-text excerpt), such as the name of a deployment
  --model M --dim D --region R --project P   the embedding model search_by_meaning and match_resume embed with (VECTORS_MODEL, VECTORS_DIM, VECTORS_REGION,
                              VECTORS_PROJECT); it must be the model the vectors were made with, and it is by default the one the vectors of the file were made with: the offline
                              stand-in for a fake- model, Vertex AI for any other, which needs the Google Cloud project that pays for it (--project or VECTORS_PROJECT; there is no
                              default project: without it those two tools refuse, similar_jobs works without it)
  --fake                      the offline stand-in embedder (model fake-hash, 64 dimensions), whatever vectors the file holds (build.mjs --fake makes its vectors)
  --token-source <source>     where match_resume gets its Google access token: gcloud (default: gcloud auth print-access-token) or metadata (the service account
                              of a Google Cloud VM)                                                                          [JC_MCP_TOKEN_SOURCE]
HTTP mode, for clients that are not on this machine:
  --http <port>               serve the same tools over Streamable HTTP instead of stdio: /mcp, with the secret in JC_MCP_TOKEN (at least 32 characters, never a
                              flag) as "Authorization: Bearer <secret>" or as the first path segment (/<secret>/mcp); /health and /healthz answer ok; anything else is a 404.
                              Public mode (--ai-restricted exclude) unless you say otherwise                                                              [JC_MCP_HTTP]
  --http-host <address>       where to listen (default 127.0.0.1: put a tunnel or a proxy in front)                                                      [JC_MCP_HTTP_HOST]
  --access <mode>             secret (default): /mcp answers only with the secret; open: /mcp answers anyone, without it (the public service),              [JC_MCP_ACCESS]
                              and the secret forms still work; the usage limits (--daily-limit, --per-minute) are then the only gate, and it does not start without both above 0
  --http-max-body N           most bytes of a request body (default 262144)                                                                              [JC_MCP_HTTP_MAX_BODY]
  --http-max-concurrent N     requests answered at once (default 8)                                                                                      [JC_MCP_HTTP_MAX_CONCURRENT]
  --http-rate N               requests a minute for the token (default 120; 0: no limit)                                                                 [JC_MCP_HTTP_RATE]
  --match-rate N              match_resume calls a minute (default 10; each is a paid embedding request; 0: no limit)                                    [JC_MCP_MATCH_RATE]
  --match-daily N             match_resume calls in 24 hours (default 300; 0: no limit)                                                                  [JC_MCP_MATCH_DAILY]
  --meaning-rate N            search_by_meaning calls a minute (default 30; each is a paid embedding request, a short one; 0: no limit)                  [JC_MCP_MEANING_RATE]
  --meaning-daily N           search_by_meaning calls in 24 hours (default 1000; 0: no limit)                                                            [JC_MCP_MEANING_DAILY]
  --daily-limit N             calls of all the tools together in a day in Japan, 00:00 to 24:00 JST (default 0: no limit; the answer to a call over it   [JC_MCP_DAILY_LIMIT]
                              says the day's limit is used up and when it starts again; the days are counted and logged all the same)
  --per-minute N              calls of all the tools together in a minute, against a burst (default 0: no limit)                                         [JC_MCP_PER_MINUTE]
  --counts-gcs <address>      write the daily counts to Cloud Storage as well as to the log, one object for each aggregate: gs://<bucket>[/<prefix>] (default: off;   [JC_MCP_COUNTS_GCS]
                              the service account needs roles/storage.objectCreator on the bucket and nothing else)
  --http-timeout N            seconds an answer may take (default 60)                                                                                    [JC_MCP_HTTP_TIMEOUT]
  --help
Register it with Claude Code:
  claude mcp add jobcontext -- node <the absolute path of mcp/server.mjs> --db <the absolute path of the database>   (add --scope user for every project)`;

// -> {help} | {settings, embedder, token}: settings holds only what was set (resolveConfig supplies the rest), embedder the flags for makeEmbedder, token the secret of the HTTP
// mode (from the environment only; undefined when it is not set). Throws ConfigError.

export function parseCli(argv, env = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: { ...Object.fromEntries(Object.keys(SETTINGS).map((flag) => [flag, { type: 'string' }])), ...EMBEDDER_FLAGS, [SWITCH[0]]: { type: 'boolean' }, help: { type: 'boolean' } },
    }));
  } catch (e) {
    throw new ConfigError(e.message);
  }
  if (values.help) return { help: true };
  // An unknown JC_MCP_ variable is a typo (JC_MCP_AI_RESTRICT=exclude), and the default for that setting is the permissive one: stop instead of serving more than meant.
  const known = [...Object.values(SETTINGS).map(([, variable]) => variable), SWITCH[2], TOKEN_VARIABLE, TOKEN_SOURCE_VARIABLE];
  const unknown = Object.keys(env).filter((name) => name.startsWith('JC_MCP_') && !known.includes(name)).sort();
  if (unknown.length) throw new ConfigError(`unknown environment variable ${unknown.join(', ')}; the settings are ${known.join(', ')}`);
  const settings = {};
  for (const [flag, [name, variable, kind]] of Object.entries(SETTINGS)) {
    const given = values[flag] ?? env[variable];
    if (given === undefined || given === '') continue;
    const number = kind === 'number' ? Number(given) : given;
    if (kind === 'number' && !Number.isFinite(number)) throw new ConfigError(`--${flag} must be a whole number, not ${JSON.stringify(given)}`);
    settings[name] = number;
  }
  const [switchFlag, switchName, switchVariable] = SWITCH;
  const word = String(env[switchVariable] ?? '').trim().toLowerCase();
  if (word !== '' && !['1', 'true', 'on', 'yes', '0', 'false', 'off', 'no'].includes(word)) throw new ConfigError(`${switchVariable} must be 1 or 0 (true, false, on, off, yes or no), not ${JSON.stringify(env[switchVariable])}`);
  if (values[switchFlag] === true || ['1', 'true', 'on', 'yes'].includes(word)) settings[switchName] = true;
  if (!settings.db) throw new ConfigError('--db <file> is required (or set JC_MCP_DB)');
  const embedder = Object.fromEntries(Object.keys(EMBEDDER_FLAGS).filter((flag) => values[flag] !== undefined).map((flag) => [flag, values[flag]]));
  const source = embedder['token-source'] ?? (env[TOKEN_SOURCE_VARIABLE] || undefined);
  if (source !== undefined) {
    if (!TOKEN_SOURCES.includes(source)) throw new ConfigError(`--token-source must be ${TOKEN_SOURCES.join(' or ')}, not ${JSON.stringify(source)}`);
    embedder['token-source'] = source;
  }
  return { settings, embedder, token: env[TOKEN_VARIABLE] || undefined };
}
