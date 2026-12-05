// Run: node --test mcp/config.test.mjs
// What the operator can set, by flag or environment variable (never by a tool argument), and what happens to a setting that makes no sense.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, DEFAULTS, TITLE_NOTE_MAX, resolveConfig } from './config.mjs';

const { parseCli, USAGE } = await import('./cli.mjs');

test('only the database is required; everything else has a default', () => {
  const config = resolveConfig({ db: 'data/main.sqlite' });
  assert.equal(config.db, 'data/main.sqlite');
  assert.equal(config.aiRestricted, 'serve');
  assert.equal(config.servesRestricted, true);
  assert.deepEqual({ ...config }, { ...DEFAULTS, db: 'data/main.sqlite', defaultResults: 10, defaultTextChars: 8000, servesRestricted: true, hidesPartTimeOnly: true, excerptsOnly: false });
  assert.equal(config.sourceText, 'full', 'the default reads the text of a posting whole: --source-text excerpt gives short quotes (public-text.test.mjs)');
  assert.throws(() => resolveConfig({}), /--db/);
  assert.throws(() => resolveConfig({ db: '  ' }), ConfigError);
});

test('public mode (--ai-restricted exclude) does not serve restricted postings; the limits are checked and the defaults follow them', () => {
  assert.equal(resolveConfig({ db: 'x', aiRestricted: 'exclude' }).servesRestricted, false);
  assert.throws(() => resolveConfig({ db: 'x', aiRestricted: 'maybe' }), /--ai-restricted must be one of serve, exclude/);
  const small = resolveConfig({ db: 'x', maxResults: 5, maxTextChars: 1000 });
  assert.equal(small.defaultResults, 5, 'the default list is never longer than the limit');
  assert.equal(small.defaultTextChars, 1000);
  for (const [key, bad, flag] of [['maxResults', 0, '--max-results'], ['maxResults', 201, '--max-results'], ['maxResults', 2.5, '--max-results'], ['maxTextChars', 100, '--max-text-chars'], ['snippetChars', 5000, '--snippet-chars'], ['maxResumeChars', 'lots', '--max-resume-chars']]) {
    assert.throws(() => resolveConfig({ db: 'x', [key]: bad }), new RegExp(flag), `${key} = ${bad}`);
  }
});

test('--search-index auto (default) uses the search index when the file has a good one; off never does; anything else is refused by name', () => {
  assert.equal(resolveConfig({ db: 'x' }).searchIndex, 'auto');
  assert.equal(resolveConfig({ db: 'x', searchIndex: 'off' }).searchIndex, 'off');
  assert.throws(() => resolveConfig({ db: 'x', searchIndex: 'sometimes' }), /--search-index must be one of auto, off/);
  assert.deepEqual(parseCli(['--db', 'x', '--search-index', 'off'], {}).settings, { db: 'x', searchIndex: 'off' });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_SEARCH_INDEX: 'off' }).settings, { db: 'x', searchIndex: 'off' });
  assert.match(USAGE, /--search-index/);
  assert.match(USAGE, /build-index\.mjs/, 'the usage text says how the index is made');
});

test('--part-time-only hide (default) keeps the postings that offer nothing but part-time work out of search_jobs and match_resume; show serves them; anything else is refused by name', () => {
  const config = resolveConfig({ db: 'x' });
  assert.equal(config.partTimeOnly, 'hide');
  assert.equal(config.hidesPartTimeOnly, true);
  const shown = resolveConfig({ db: 'x', partTimeOnly: 'show' });
  assert.equal(shown.partTimeOnly, 'show');
  assert.equal(shown.hidesPartTimeOnly, false);
  assert.throws(() => resolveConfig({ db: 'x', partTimeOnly: 'maybe' }), /--part-time-only must be one of hide, show/);
  assert.deepEqual(parseCli(['--db', 'x', '--part-time-only', 'show'], {}).settings, { db: 'x', partTimeOnly: 'show' });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_PART_TIME_ONLY: 'show' }).settings, { db: 'x', partTimeOnly: 'show' });
  assert.deepEqual(parseCli(['--db', 'x', '--part-time-only', 'hide'], { JC_MCP_PART_TIME_ONLY: 'show' }).settings, { db: 'x', partTimeOnly: 'hide' }, 'the flag beats the variable');
  assert.match(USAGE, /--part-time-only/);
  assert.match(USAGE, /job_fields|fields\/build\.mjs/, 'the usage text says where the employment types come from');
});

test('the most results one company may have in a list: no limit by default (the postings of one position are folded by title instead), tunable by the operator, never by a tool argument', () => {
  const config = resolveConfig({ db: 'x' });
  assert.equal(config.searchPerCompany, 0);
  assert.equal(config.matchPerCompany, 0);
  const tuned = resolveConfig({ db: 'x', searchPerCompany: 5, matchPerCompany: 0 });
  assert.deepEqual([tuned.searchPerCompany, tuned.matchPerCompany], [5, 0]);
  const none = resolveConfig({ db: 'x', searchPerCompany: 0, matchPerCompany: 200 });
  assert.deepEqual([none.searchPerCompany, none.matchPerCompany], [0, 200], 'both ends of the range are allowed for both');
  for (const [key, bad, flag] of [['searchPerCompany', -1, '--search-per-company'], ['searchPerCompany', 201, '--search-per-company'], ['matchPerCompany', 1.5, '--match-per-company'], ['matchPerCompany', 'few', '--match-per-company']]) {
    assert.throws(() => resolveConfig({ db: 'x', [key]: bad }), new RegExp(flag), `${key} = ${bad}`);
  }
  assert.deepEqual(parseCli(['--db', 'x', '--search-per-company', '4', '--match-per-company', '0'], {}).settings, { db: 'x', searchPerCompany: 4, matchPerCompany: 0 });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_SEARCH_PER_COMPANY: '6', JC_MCP_MATCH_PER_COMPANY: '1' }).settings, { db: 'x', searchPerCompany: 6, matchPerCompany: 1 });
  assert.match(USAGE, /--search-per-company/);
  assert.match(USAGE, /--match-per-company/);
});

test('flags beat environment variables, which beat the defaults', () => {
  const env = { JC_MCP_DB: '/env/db.sqlite', JC_MCP_AI_RESTRICTED: 'exclude', JC_MCP_MAX_RESULTS: '7', JC_MCP_SNIPPET_CHARS: '90' };
  assert.deepEqual(parseCli([], env).settings, { db: '/env/db.sqlite', aiRestricted: 'exclude', maxResults: 7, snippetChars: 90 });
  const flags = ['--db', '/flag/db.sqlite', '--ai-restricted', 'serve', '--max-results', '3', '--max-text-chars', '4000', '--max-resume-chars', '1500'];
  assert.deepEqual(parseCli(flags, env).settings, { db: '/flag/db.sqlite', aiRestricted: 'serve', maxResults: 3, snippetChars: 90, maxTextChars: 4000, maxResumeChars: 1500 });
  assert.deepEqual(parseCli(['--db', 'x'], {}).settings, { db: 'x' }, 'unset settings stay unset, so resolveConfig supplies the defaults');
});

test('the embedder is chosen like in the other command lines of the repository (flags, then VECTORS_* variables), and --fake is the offline stand-in', () => {
  const real = parseCli(['--db', 'x'], { VECTORS_REGION: 'us-central1' });
  assert.equal(real.embedder.fake, undefined);
  assert.deepEqual(real.embedder, {}, 'no flag given: the vector layer reads its own VECTORS_* variables');
  const fake = parseCli(['--db', 'x', '--fake', '--dim', '32'], {});
  assert.deepEqual(fake.embedder, { fake: true, dim: '32' });
});

test('--help says that the embedder is the one the vectors of the file were made with when none is named, and that Vertex AI has no default project', () => {
  const embedderLines = USAGE.slice(USAGE.indexOf('--model M'), USAGE.indexOf('--token-source <source>')).replace(/\s+/g, ' '); // as one line: the text is wrapped
  assert.match(embedderLines, /by default the one the vectors of the file were made with: the offline stand-in for a fake- model, Vertex AI for any other/);
  assert.match(embedderLines, /the Google Cloud project that pays for it \(--project or VECTORS_PROJECT; there is no default project: without it those two tools refuse, similar_jobs works without it\)/);
  assert.match(embedderLines, /--fake\s+the offline stand-in embedder \(model fake-hash, 64 dimensions\), whatever vectors the file holds/);
  assert.doesNotMatch(embedderLines, /default gemini-embedding-001/, 'no model is taken without a look at the file');
});

test('--help prints the usage; an unknown flag, a stray argument or a bad number is a usage error that says what is wrong', () => {
  assert.equal(parseCli(['--help'], {}).help, true);
  assert.match(USAGE, /--db <file>/);
  assert.match(USAGE, /claude mcp add/, 'the usage text ends with how to register the server');
  assert.throws(() => parseCli(['--db', 'x', '--where', '1=1'], {}), /where/);
  assert.throws(() => parseCli(['--db', 'x', 'stray'], {}), /stray/);
  assert.throws(() => parseCli(['--db'], {}), /--db/);
  assert.throws(() => parseCli(['--db', 'x', '--max-results', 'many'], {}), /--max-results/);
  assert.throws(() => parseCli([], {}), /--db/);
});

test('a JC_MCP_ variable that is not a setting stops the server, so a misspelled JC_MCP_AI_RESTRICT=exclude cannot leave the default (serve) in force', () => {
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_AI_RESTRICT: 'exclude' }), (e) => e.name === 'ConfigError' && /JC_MCP_AI_RESTRICT\b/.test(e.message) && /JC_MCP_AI_RESTRICTED/.test(e.message), 'the message names the variable and lists the real ones');
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_DB: 'y', JC_MCP_MAXRESULTS: '3', JC_MCP_SNIPPET: '9' }), /JC_MCP_MAXRESULTS, JC_MCP_SNIPPET/);
  assert.deepEqual(parseCli(['--db', 'x'], { PATH: '/bin', VECTORS_MODEL: 'm', JC_MCP: 'not ours' }).settings, { db: 'x' }, 'other variables are none of our business');
});

// ---- the HTTP mode (--http <port>): http.mjs ------------------------------------------------------------------------------------------------------------------------------------
test('without --http the server is the stdio server of before; with it the defaults are the ones for a server that strangers can reach: public mode, hidden part-time work, limits', () => {
  const stdio = resolveConfig({ db: 'x' });
  assert.equal(stdio.http, null);
  assert.equal(stdio.aiRestricted, 'serve', 'unchanged');
  const http = resolveConfig({ db: 'x', http: 8787 });
  assert.deepEqual([http.http, http.httpHost, http.aiRestricted, http.servesRestricted, http.partTimeOnly, http.hidesPartTimeOnly], [8787, '127.0.0.1', 'exclude', false, 'hide', true]);
  assert.deepEqual([http.httpMaxBody, http.httpMaxConcurrent, http.httpRate, http.matchRate, http.matchDaily, http.httpTimeoutSeconds], [262144, 8, 120, 10, 300, 60]);
  assert.equal(resolveConfig({ db: 'x', http: 8787, aiRestricted: 'serve' }).aiRestricted, 'serve', 'the operator can say otherwise');
  assert.equal(resolveConfig({ db: 'x', http: 0 }).http, 0, '0: any free port');
  const tuned = resolveConfig({ db: 'x', http: 80, httpHost: '0.0.0.0', httpMaxBody: 1000, httpMaxConcurrent: 1, httpRate: 0, matchRate: 0, matchDaily: 5, httpTimeoutSeconds: 5 });
  assert.deepEqual([tuned.httpHost, tuned.httpMaxBody, tuned.httpMaxConcurrent, tuned.httpRate, tuned.matchRate, tuned.matchDaily, tuned.httpTimeoutSeconds], ['0.0.0.0', 1000, 1, 0, 0, 5, 5], '0 is no limit for the rates');
  for (const [key, bad, flag] of [['http', -1, '--http'], ['http', 65536, '--http'], ['http', 1.5, '--http'], ['http', 'web', '--http'], ['httpMaxBody', 0, '--http-max-body'], ['httpMaxBody', 1_000_000_000, '--http-max-body'], ['httpMaxConcurrent', 0, '--http-max-concurrent'],
    ['httpMaxConcurrent', 1001, '--http-max-concurrent'], ['httpRate', -1, '--http-rate'], ['matchRate', 100_001, '--match-rate'], ['matchDaily', 1.5, '--match-daily'], ['httpTimeoutSeconds', 0, '--http-timeout'], ['httpTimeoutSeconds', 3601, '--http-timeout'], ['httpHost', '', '--http-host']]) {
    assert.throws(() => resolveConfig({ db: 'x', http: 8787, [key]: bad }), (e) => e.name === 'ConfigError' && e.message.includes(flag), `${key} = ${bad}`);
  }
});

test('a setting of the HTTP mode without --http is refused, because it would start a stdio server where a remote one was meant', () => {
  assert.throws(() => resolveConfig({ db: 'x', httpHost: '0.0.0.0' }), (e) => e.name === 'ConfigError' && /--http-host only applies in the HTTP mode: add --http <port>/.test(e.message));
  assert.throws(() => resolveConfig({ db: 'x', matchRate: 5, httpRate: 5 }), /--http-rate, --match-rate only apply in the HTTP mode/);
  assert.equal(resolveConfig({ db: 'x', matchRate: 5, http: 80 }).matchRate, 5);
});

test('the HTTP flags, their environment variables and the secret: the token is an environment variable and never a flag, the embedder can take its access token from the metadata server', () => {
  const secret = 'k'.repeat(40);
  const flags = ['--db', 'x', '--http', '8787', '--http-host', '127.0.0.1', '--http-max-body', '1000', '--http-max-concurrent', '3', '--http-rate', '50', '--match-rate', '4', '--match-daily', '20', '--http-timeout', '30', '--token-source', 'metadata'];
  const parsed = parseCli(flags, { JC_MCP_TOKEN: secret });
  assert.deepEqual(parsed.settings, { db: 'x', http: 8787, httpHost: '127.0.0.1', httpMaxBody: 1000, httpMaxConcurrent: 3, httpRate: 50, matchRate: 4, matchDaily: 20, httpTimeoutSeconds: 30 });
  assert.equal(parsed.token, secret);
  assert.ok(!JSON.stringify(parsed.settings).includes(secret) && !JSON.stringify(parsed.embedder).includes(secret), 'the secret is not a setting');
  assert.deepEqual(parsed.embedder, { 'token-source': 'metadata' });
  const fromEnv = parseCli(['--db', 'x'], { JC_MCP_HTTP: '9000', JC_MCP_HTTP_HOST: '10.0.0.5', JC_MCP_HTTP_MAX_BODY: '2000', JC_MCP_HTTP_MAX_CONCURRENT: '2', JC_MCP_HTTP_RATE: '60', JC_MCP_MATCH_RATE: '5', JC_MCP_MATCH_DAILY: '50', JC_MCP_HTTP_TIMEOUT: '20', JC_MCP_TOKEN_SOURCE: 'metadata', JC_MCP_TOKEN: secret });
  assert.deepEqual(fromEnv.settings, { db: 'x', http: 9000, httpHost: '10.0.0.5', httpMaxBody: 2000, httpMaxConcurrent: 2, httpRate: 60, matchRate: 5, matchDaily: 50, httpTimeoutSeconds: 20 });
  assert.deepEqual(fromEnv.embedder, { 'token-source': 'metadata' });
  assert.equal(parseCli(['--db', 'x'], {}).token, undefined);
  assert.throws(() => parseCli(['--db', 'x', '--token', secret], {}), (e) => e.name === 'ConfigError' && !e.message.includes(secret), 'there is no --token flag: a flag shows in the process list');
  assert.throws(() => parseCli(['--db', 'x', '--token-source', 'magic'], {}), /--token-source must be gcloud or metadata/);
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_TOKEN_SOURCE: 'magic' }), /token-source must be gcloud or metadata/);
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_TOKE: secret }), (e) => /unknown environment variable JC_MCP_TOKE;/.test(e.message) && !e.message.includes(secret), 'a typo in the name is still caught, and the value is not repeated');
  assert.equal(parseCli(['--db', 'x', '--token-source', 'gcloud'], {}).embedder['token-source'], 'gcloud');
  assert.match(USAGE, /--http <port>/);
  assert.match(USAGE, /JC_MCP_TOKEN/);
  assert.match(USAGE, /--token-source/);
});

// ---- the public service answers /mcp without the secret (the owner, 2026-11-01) -----------------------------------------------------------------------------------------------------
test('--access secret (the default) wants the secret on /mcp; open (the public service) answers /mcp without it; it is a setting of the HTTP mode, and anything else is refused by name', () => {
  assert.equal(DEFAULTS.access, 'secret');
  assert.equal(resolveConfig({ db: 'x', http: 8787 }).access, 'secret');
  assert.equal(resolveConfig({ db: 'x', http: 8787, access: 'open', dailyLimit: 4_000, perMinute: 45 }).access, 'open');
  assert.equal(resolveConfig({ db: 'x', http: 8787, access: 'secret' }).access, 'secret');
  assert.throws(() => resolveConfig({ db: 'x', http: 8787, access: 'public' }), (e) => e.name === 'ConfigError' && /--access must be one of secret, open, not "public"/.test(e.message));
  assert.throws(() => resolveConfig({ db: 'x', access: 'open' }), (e) => e.name === 'ConfigError' && /--access only applies in the HTTP mode/.test(e.message), 'a stdio server has no secret to do without');
  assert.deepEqual(parseCli(['--db', 'x', '--http', '0', '--access', 'open'], {}).settings, { db: 'x', http: 0, access: 'open' });
  assert.deepEqual(parseCli(['--db', 'x', '--http', '0'], { JC_MCP_ACCESS: 'open' }).settings, { db: 'x', http: 0, access: 'open' });
  assert.equal(parseCli(['--db', 'x', '--http', '0', '--access', 'secret'], { JC_MCP_ACCESS: 'open' }).settings.access, 'secret', 'the flag beats the variable');
  assert.match(USAGE, /--access <mode>/);
  assert.match(USAGE, /JC_MCP_ACCESS/);
});

test('--access open does not start without both usage limits above 0, and the message names the one that is missing: an open /mcp with no limit would be an unprotected public endpoint', () => {
  const MISSING = { daily: '--daily-limit (JC_MCP_DAILY_LIMIT)', minute: '--per-minute (JC_MCP_PER_MINUTE)' };
  const refused = (settings, missing) => assert.throws(() => resolveConfig({ db: 'x', http: 8787, access: 'open', ...settings }), (e) => {
    assert.equal(e.name, 'ConfigError');
    assert.ok(e.message.startsWith(`--access open needs both usage limits above 0, and ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing or 0: `), e.message);
    assert.match(e.message, /an open \/mcp with no limit would be an unprotected public endpoint/);
    for (const set of Object.values(MISSING).filter((name) => !missing.includes(name))) assert.ok(!e.message.includes(set.split(' ')[0]), `${set} is set, and not named`);
    return true;
  }, JSON.stringify(settings));
  refused({}, [MISSING.daily, MISSING.minute]);
  refused({ dailyLimit: 4_000 }, [MISSING.minute]);
  refused({ perMinute: 45 }, [MISSING.daily]);
  refused({ dailyLimit: 0, perMinute: 45 }, [MISSING.daily]); // 0 is no limit
  refused({ dailyLimit: 4_000, perMinute: '0' }, [MISSING.minute]);
  const open = resolveConfig({ db: 'x', http: 8787, access: 'open', dailyLimit: 4_000, perMinute: 45 });
  assert.deepEqual([open.access, open.dailyLimit, open.perMinute], ['open', 4_000, 45]);
  assert.deepEqual([resolveConfig({ db: 'x', http: 8787, access: 'open', dailyLimit: 1, perMinute: 1 }).access], ['open'], 'any limit above 0 will do: how much is the operator\'s');
  // from the variables, as on Cloud Run: a deploy command that lost one of them makes a server that does not start, and says which
  const fromEnv = (env) => resolveConfig(parseCli(['--db', 'x', '--http', '0'], env).settings);
  const viaEnv = fromEnv({ JC_MCP_ACCESS: 'open', JC_MCP_DAILY_LIMIT: '4000', JC_MCP_PER_MINUTE: '45' });
  assert.deepEqual([viaEnv.access, viaEnv.dailyLimit, viaEnv.perMinute], ['open', 4_000, 45]);
  assert.throws(() => fromEnv({ JC_MCP_ACCESS: 'open', JC_MCP_DAILY_LIMIT: '4000' }), /and --per-minute \(JC_MCP_PER_MINUTE\) is missing or 0: /);
  assert.throws(() => fromEnv({ JC_MCP_ACCESS: 'open', JC_MCP_PER_MINUTE: '45' }), /and --daily-limit \(JC_MCP_DAILY_LIMIT\) is missing or 0: /);
  assert.throws(() => fromEnv({ JC_MCP_ACCESS: 'open', JC_MCP_DAILY_LIMIT: '4000', JC_MCP_PER_MINUTE: 'sixty' }), /--per-minute must be a whole number, not "sixty"/, 'a value that is not a number is refused as before');
  // the secret, the default, needs no limit: a server behind a secret may run with none
  assert.deepEqual([resolveConfig({ db: 'x', http: 8787 }).dailyLimit, resolveConfig({ db: 'x', http: 8787, access: 'secret' }).perMinute], [0, 0]);
  assert.match(USAGE, /--daily-limit, --per-minute\) are then the only gate, and it does not start without both above 0/);
});

// ---- the tools that rank by meaning ----------------------------------------------------------------------------------------------------------------------------
test('--match-resume on (the default) offers match_resume; off leaves it out of the tools, for a public design that takes no resume; anything else is refused by name', () => {
  assert.equal(resolveConfig({ db: 'x' }).matchResume, 'on');
  assert.equal(resolveConfig({ db: 'x', matchResume: 'off' }).matchResume, 'off');
  assert.equal(resolveConfig({ db: 'x', http: 8787, matchResume: 'off' }).matchResume, 'off');
  assert.throws(() => resolveConfig({ db: 'x', matchResume: 'maybe' }), (e) => e.name === 'ConfigError' && /--match-resume must be one of on, off, not "maybe"/.test(e.message));
  assert.deepEqual(parseCli(['--db', 'x', '--match-resume', 'off'], {}).settings, { db: 'x', matchResume: 'off' });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_MATCH_RESUME: 'off' }).settings, { db: 'x', matchResume: 'off' });
  assert.deepEqual(parseCli(['--db', 'x', '--match-resume', 'on'], { JC_MCP_MATCH_RESUME: 'off' }).settings, { db: 'x', matchResume: 'on' }, 'the flag beats the variable');
  assert.match(USAGE, /--match-resume/);
  assert.match(USAGE, /JC_MCP_MATCH_RESUME/);
});

test('--title-note: none by default; a few words, trimmed, by flag or variable; empty, longer than 14 characters, a line break or a bracket is refused by name', () => {
  assert.equal(resolveConfig({ db: 'x' }).titleNote, null);
  assert.equal(TITLE_NOTE_MAX, 14);
  assert.equal(resolveConfig({ db: 'x', titleNote: 'demo service' }).titleNote, 'demo service');
  assert.equal(resolveConfig({ db: 'x', titleNote: '  staging ' }).titleNote, 'staging');
  assert.equal(resolveConfig({ db: 'x', titleNote: 'x'.repeat(14) }).titleNote, 'x'.repeat(14));
  assert.equal(resolveConfig({ db: 'x', http: 8787, titleNote: 'demo service' }).titleNote, 'demo service', 'a setting of the server, not of the HTTP mode only');
  for (const bad of ['', '   ', 'x'.repeat(15), 'demo\nservice', 'demo (service)', 'service)']) {
    assert.throws(() => resolveConfig({ db: 'x', titleNote: bad }), (e) => e.name === 'ConfigError' && /--title-note must be a few words: at most 14 characters/.test(e.message), JSON.stringify(bad));
  }
  assert.deepEqual(parseCli(['--db', 'x', '--title-note', 'demo service'], {}).settings, { db: 'x', titleNote: 'demo service' });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_TITLE_NOTE: 'demo service' }).settings, { db: 'x', titleNote: 'demo service' });
  assert.deepEqual(parseCli(['--db', 'x', '--title-note', 'staging'], { JC_MCP_TITLE_NOTE: 'demo service' }).settings, { db: 'x', titleNote: 'staging' }, 'the flag beats the variable');
  assert.match(USAGE, /--title-note <words>/);
  assert.match(USAGE, /JC_MCP_TITLE_NOTE/);
});

// ---- get_company -----------------------------------------------------------------------------------------------------------------------------------------------
test('--leaders show (default) lets get_company tell who represents a company; hide keeps the names out of every answer, the business summaries that name a person with them; anything else is refused by name; it is a setting of the server and not of the HTTP mode only', () => {
  assert.equal(resolveConfig({ db: 'x' }).leaders, 'show');
  assert.equal(resolveConfig({ db: 'x', leaders: 'hide' }).leaders, 'hide');
  assert.equal(resolveConfig({ db: 'x', http: 8787, leaders: 'hide' }).leaders, 'hide');
  assert.equal(resolveConfig({ db: 'x', leaders: 'hide' }).leaders, 'hide', 'also without --http: a stdio server can hide them');
  assert.throws(() => resolveConfig({ db: 'x', leaders: 'maybe' }), (e) => e.name === 'ConfigError' && /--leaders must be one of show, hide, not "maybe"/.test(e.message));
  assert.deepEqual(parseCli(['--db', 'x', '--leaders', 'hide'], {}).settings, { db: 'x', leaders: 'hide' });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_LEADERS: 'hide' }).settings, { db: 'x', leaders: 'hide' });
  assert.deepEqual(parseCli(['--db', 'x', '--leaders', 'show'], { JC_MCP_LEADERS: 'hide' }).settings, { db: 'x', leaders: 'show' }, 'the flag beats the variable');
  assert.match(USAGE, /--leaders <mode>/);
  assert.match(USAGE, /JC_MCP_LEADERS/);
});

test('--max-request-chars bounds a request of search_by_meaning (default 200: a sentence, not a profile); a setting that makes no sense is refused by name', () => {
  assert.equal(resolveConfig({ db: 'x' }).maxRequestChars, 200);
  assert.equal(resolveConfig({ db: 'x', maxRequestChars: 120 }).maxRequestChars, 120);
  for (const bad of [19, 1001, 150.5, 'long']) assert.throws(() => resolveConfig({ db: 'x', maxRequestChars: bad }), (e) => e.name === 'ConfigError' && e.message.includes('--max-request-chars'), `${bad}`);
  assert.deepEqual(parseCli(['--db', 'x', '--max-request-chars', '120'], {}).settings, { db: 'x', maxRequestChars: 120 });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_MAX_REQUEST_CHARS: '300' }).settings, { db: 'x', maxRequestChars: 300 });
  assert.match(USAGE, /--max-request-chars/);
});

test('the limit of search_by_meaning in the HTTP mode, each call a paid embedding request: 30 a minute and 1,000 a day by default, apart from match_resume\'s; 0 is no limit; without --http the setting is refused', () => {
  const http = resolveConfig({ db: 'x', http: 8787 });
  assert.deepEqual([http.meaningRate, http.meaningDaily, http.matchRate, http.matchDaily], [30, 1000, 10, 300]);
  const tuned = resolveConfig({ db: 'x', http: 80, meaningRate: 0, meaningDaily: 5 });
  assert.deepEqual([tuned.meaningRate, tuned.meaningDaily], [0, 5], '0 is no limit');
  for (const [key, bad, flag] of [['meaningRate', -1, '--meaning-rate'], ['meaningRate', 100_001, '--meaning-rate'], ['meaningDaily', 1.5, '--meaning-daily'], ['meaningDaily', 1_000_001, '--meaning-daily']]) {
    assert.throws(() => resolveConfig({ db: 'x', http: 8787, [key]: bad }), (e) => e.name === 'ConfigError' && e.message.includes(flag), `${key} = ${bad}`);
  }
  assert.throws(() => resolveConfig({ db: 'x', meaningRate: 5, meaningDaily: 9 }), (e) => e.name === 'ConfigError' && /--meaning-rate, --meaning-daily only apply in the HTTP mode: add --http <port>/.test(e.message));
  assert.deepEqual(parseCli(['--db', 'x', '--http', '8787', '--meaning-rate', '4', '--meaning-daily', '20'], {}).settings, { db: 'x', http: 8787, meaningRate: 4, meaningDaily: 20 });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_HTTP: '9000', JC_MCP_MEANING_RATE: '5', JC_MCP_MEANING_DAILY: '50' }).settings, { db: 'x', http: 9000, meaningRate: 5, meaningDaily: 50 });
  assert.match(USAGE, /--meaning-rate/);
  assert.match(USAGE, /--meaning-daily/);
});

test('the usage limit on all tool calls together (usage-limit.mjs) is off by default and set by --daily-limit (calls in a day in Japan) and --per-minute (calls in a minute), by flag or by variable; 0 is no limit; a number that makes no sense is refused by name, and so is a setting without --http', () => {
  const http = resolveConfig({ db: 'x', http: 8787 });
  assert.deepEqual([http.dailyLimit, http.perMinute], [0, 0], 'off: a server that is given no limit limits nothing');
  const tuned = resolveConfig({ db: 'x', http: 80, dailyLimit: 4000, perMinute: 45 });
  assert.deepEqual([tuned.dailyLimit, tuned.perMinute], [4000, 45]);
  assert.deepEqual([resolveConfig({ db: 'x', http: 80, dailyLimit: '4000', perMinute: '45' }).dailyLimit], [4000], 'a number given as text is the number');
  for (const [key, bad, flag] of [['dailyLimit', -1, '--daily-limit'], ['dailyLimit', 1.5, '--daily-limit'], ['dailyLimit', 10_000_001, '--daily-limit'], ['perMinute', -1, '--per-minute'], ['perMinute', 100_001, '--per-minute'], ['perMinute', 'many', '--per-minute']]) {
    assert.throws(() => resolveConfig({ db: 'x', http: 8787, [key]: bad }), (e) => e.name === 'ConfigError' && e.message.includes(flag), `${key} = ${bad}`);
  }
  assert.throws(() => resolveConfig({ db: 'x', dailyLimit: 5, perMinute: 9 }), (e) => e.name === 'ConfigError' && /--daily-limit, --per-minute only apply in the HTTP mode: add --http <port>/.test(e.message));
  assert.deepEqual(parseCli(['--db', 'x', '--http', '8787', '--daily-limit', '4000', '--per-minute', '45'], {}).settings, { db: 'x', http: 8787, dailyLimit: 4000, perMinute: 45 });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_HTTP: '9000', JC_MCP_DAILY_LIMIT: '5000', JC_MCP_PER_MINUTE: '30' }).settings, { db: 'x', http: 9000, dailyLimit: 5000, perMinute: 30 });
  assert.deepEqual(parseCli(['--db', 'x', '--daily-limit', '7'], { JC_MCP_DAILY_LIMIT: '5000' }).settings, { db: 'x', dailyLimit: 7 }, 'the flag beats the variable');
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_DAILY_LIMT: '5000' }), (e) => e.name === 'ConfigError' && /JC_MCP_DAILY_LIMT\b/.test(e.message) && /JC_MCP_DAILY_LIMIT/.test(e.message), 'a typo in the name still stops the server');
  assert.match(USAGE, /--daily-limit N\s.*\[JC_MCP_DAILY_LIMIT\]/);
  assert.match(USAGE, /--per-minute N\s.*\[JC_MCP_PER_MINUTE\]/);
});

test('a cap on the results of one company hides postings that no page lists: in the HTTP mode it is refused unless the operator says --allow-unreachable-cap; on stdio it is allowed (the start warns, see collapse.test.mjs) (review of slices 4 to 6)', () => {
  assert.equal(resolveConfig({ db: 'x' }).allowUnreachableCap, false);
  for (const cap of [{ searchPerCompany: 3 }, { matchPerCompany: 1 }, { searchPerCompany: 200, matchPerCompany: 200 }]) {
    assert.throws(() => resolveConfig({ db: 'x', http: 0, ...cap }), (e) => e.name === 'ConfigError' && /--(search|match)-per-company/.test(e.message) && /HTTP mode/.test(e.message) && /unreachable|no page lists/.test(e.message) && /--allow-unreachable-cap/.test(e.message), JSON.stringify(cap));
    assert.equal(resolveConfig({ db: 'x', http: 0, ...cap, allowUnreachableCap: true }).allowUnreachableCap, true, `${JSON.stringify(cap)}: said so`);
    assert.doesNotThrow(() => resolveConfig({ db: 'x', ...cap }), 'stdio: the operator is at the keyboard');
  }
  assert.doesNotThrow(() => resolveConfig({ db: 'x', http: 0, searchPerCompany: 0, matchPerCompany: 0 }), 'no cap, nothing to refuse');
  assert.doesNotThrow(() => resolveConfig({ db: 'x', http: 0 }));
  assert.throws(() => resolveConfig({ db: 'x', allowUnreachableCap: true }), (e) => e.name === 'ConfigError' && /--allow-unreachable-cap only applies in the HTTP mode: add --http <port>/.test(e.message));
  assert.doesNotThrow(() => resolveConfig({ db: 'x', allowUnreachableCap: false }));
  // the flag is a switch, and so is its variable
  assert.deepEqual(parseCli(['--db', 'x', '--http', '0', '--search-per-company', '3', '--allow-unreachable-cap'], {}).settings, { db: 'x', http: 0, searchPerCompany: 3, allowUnreachableCap: true });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_ALLOW_UNREACHABLE_CAP: '1' }).settings, { db: 'x', allowUnreachableCap: true });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_ALLOW_UNREACHABLE_CAP: 'true' }).settings, { db: 'x', allowUnreachableCap: true });
  assert.deepEqual(parseCli(['--db', 'x'], { JC_MCP_ALLOW_UNREACHABLE_CAP: '0' }).settings, { db: 'x' });
  assert.throws(() => parseCli(['--db', 'x'], { JC_MCP_ALLOW_UNREACHABLE_CAP: 'maybe' }), (e) => e.name === 'ConfigError' && /JC_MCP_ALLOW_UNREACHABLE_CAP/.test(e.message));
  assert.match(USAGE, /--allow-unreachable-cap/);
  assert.match(USAGE, /no page lists/);
});
