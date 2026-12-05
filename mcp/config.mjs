// What the operator decides, never the model: the database, whether postings of sites that bar AI crawlers (ai_restricted) are served, whether postings that offer
// nothing but part-time work are, how many results one company may have in a list, and the size limits.
// resolveConfig() takes the settings (camelCase, from the command line or the environment, see cli.mjs) and fills in the defaults; anything out of range is an error
// that names the setting, so a typo in a `claude mcp add` line fails at start and not in the middle of a conversation.

import { parseCountsAddress } from './counts-writer.mjs';

export const DEFAULTS = Object.freeze({
  aiRestricted: 'serve', // 'serve': postings tagged ai_restricted are found by search_jobs and read by get_job (and match_resume, if they were embedded). 'exclude': public mode, nowhere
  maxResults: 25, // the most postings one search_jobs / match_resume call may return (the `limit` argument cannot go above it)
  maxTextChars: 16_000, // the most characters of a posting's text one get_job call may return (the `max_chars` argument cannot go above it)
  snippetChars: 160, // the length of the snippet / passage shown with each result
  maxResumeChars: 6_000, // the longest resume or profile match_resume accepts; every 3,000 characters are one paid embedding text
  searchIndex: 'auto', // 'auto': search_jobs uses the search index of build-index.mjs when the file has a good one. 'off': never (the slower paths of before the index)
  partTimeOnly: 'hide', // 'hide': postings that offer nothing but part-time work (job_fields.part_time_only, made by the field build) are not found by search_jobs or match_resume (get_job still reads them). 'show': they are
  searchPerCompany: 0, // the most results of one company in a search_jobs list (the rest are counted in `folded`); 0: no limit (the default: the postings of one position are folded by title instead). Not applied when the call names one company
  matchPerCompany: 0, // ... and in a match_resume list
  allowUnreachableCap: false, // a cap hides the postings over it from every page (they are only counted, in folded.company_cap): the HTTP mode refuses one unless the operator says it knows
  matchResume: 'on', // 'on': match_resume is offered. 'off': it is not one of the tools, for a public design that takes no resume (search_by_meaning takes a short request instead)
  maxRequestChars: 200, // the longest request search_by_meaning accepts: a sentence about the job to find, not a profile; every request is one paid embedding text
  sourceText: 'full', // 'full': get_job gives the text of a posting in pages, get_company the words a company wrote about itself as they are stored. 'excerpt' (the public version): get_job gives the facts, the requirement lines as short quotes, the url and the day and no text; get_company cuts the company's own words to one sentence, marked 企業自述
  titleNote: null, // words in brackets after jobContext in the title of the server and in the first words of its instructions: the operator's own note on a deployment (such as its
  // name); null: none, and a server says jobContext. With --source-text excerpt there is none, whatever is set.
  leaders: 'show', // 'show': get_company tells who represents a company (gBizINFO, with the day of the record). 'hide': no representative in any answer, and no business summary or company-type quote that names a person (company-facts.mjs, store.mjs)
  // HTTP mode (--http <port>, http.mjs): the same tools over the Streamable HTTP transport for people who are not on this machine. null: stdio, as before.
  http: null, // the port; 0: any free one
  httpHost: '127.0.0.1', // where it listens: this machine only, unless the operator says otherwise
  access: 'secret', // 'secret': /mcp answers only with the secret (a bearer token, or the first segment of /<secret>/mcp); anything else is a 404. 'open': /mcp answers anyone (the public service), and the secret forms still work; the usage limits are then the only gate
  httpMaxBody: 262_144, // the most bytes of one request body (413 above); a profile of maxResumeChars characters is a quarter of it at the most
  httpMaxConcurrent: 8, // requests being answered at once (503 above)
  httpRate: 120, // requests a minute for one token (429 above); 0: no limit
  matchRate: 10, // match_resume calls a minute for one token: each is a paid embedding request; 0: no limit
  matchDaily: 300, // ... and in 24 hours
  meaningRate: 30, // search_by_meaning calls a minute for one token, apart from match_resume's (a request is short and costs a fraction of a profile); 0: no limit
  meaningDaily: 1_000, // ... and in 24 hours
  dailyLimit: 0, // calls of all the tools together in a day in Japan (00:00 to 24:00 JST), counted in the process: usage-limit.mjs; 0: no limit (the days are counted and logged all the same)
  perMinute: 0, // calls of all the tools together in a minute (a burst), counted in the process; 0: no limit
  countsGcs: null, // gs://<bucket>[/<prefix>]: the daily counts (counters.mjs) are also written there, one object for each aggregate (counts-writer.mjs); null: they are in the log only
  httpTimeoutSeconds: 60, // the longest an answer may take (504 above)
});

export const AI_RESTRICTED_MODES = ['serve', 'exclude'];
export const SEARCH_INDEX_MODES = ['auto', 'off'];
export const PART_TIME_ONLY_MODES = ['hide', 'show'];
export const MATCH_RESUME_MODES = ['on', 'off'];
export const LEADERS_MODES = ['show', 'hide'];
export const SOURCE_TEXT_MODES = ['full', 'excerpt'];
export const ACCESS_MODES = ['secret', 'open'];
export const EXCERPT_MAX_SNIPPET_CHARS = 200; // the longest snippet or passage the public version shows (the default is 160)
// The longest note --title-note takes: the note and its two brackets come before the rules of the instructions, whose last one ends 17 characters short of 512 without a note (tools.mjs), so that
// with a note of 14 every rule is still within the first 512 characters, all that ChatGPT reads (tools.test.mjs holds it)
export const TITLE_NOTE_MAX = 14;
const RANGES = {
  maxResults: [1, 200], maxTextChars: [500, 100_000], snippetChars: [40, 1_000], maxResumeChars: [100, 20_000], maxRequestChars: [20, 1_000], searchPerCompany: [0, 200], matchPerCompany: [0, 200],
  httpMaxBody: [100, 16_777_216], httpMaxConcurrent: [1, 1_000], httpRate: [0, 100_000], matchRate: [0, 100_000], matchDaily: [0, 1_000_000], meaningRate: [0, 100_000], meaningDaily: [0, 1_000_000], dailyLimit: [0, 10_000_000], perMinute: [0, 100_000], httpTimeoutSeconds: [1, 3_600],
};
const FLAGS = {
  aiRestricted: '--ai-restricted', searchIndex: '--search-index', partTimeOnly: '--part-time-only', matchResume: '--match-resume', maxResults: '--max-results', maxTextChars: '--max-text-chars', snippetChars: '--snippet-chars',
  maxResumeChars: '--max-resume-chars', maxRequestChars: '--max-request-chars', leaders: '--leaders', sourceText: '--source-text', titleNote: '--title-note', countsGcs: '--counts-gcs', access: '--access', searchPerCompany: '--search-per-company', matchPerCompany: '--match-per-company', allowUnreachableCap: '--allow-unreachable-cap', http: '--http', httpHost: '--http-host', httpMaxBody: '--http-max-body',
  httpMaxConcurrent: '--http-max-concurrent', httpRate: '--http-rate', matchRate: '--match-rate', matchDaily: '--match-daily', meaningRate: '--meaning-rate', meaningDaily: '--meaning-daily', dailyLimit: '--daily-limit', perMinute: '--per-minute', httpTimeoutSeconds: '--http-timeout',
};

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

export function resolveConfig(settings = {}) {
  const { db } = settings;
  if (typeof db !== 'string' || !db.trim()) throw new ConfigError('the database file is required: give --db <file> (or set JC_MCP_DB)');
  const config = { ...DEFAULTS, db };
  for (const key of Object.keys(DEFAULTS)) {
    if (settings[key] !== undefined && settings[key] !== null) config[key] = settings[key];
  }
  if (!AI_RESTRICTED_MODES.includes(config.aiRestricted)) {
    throw new ConfigError(`${FLAGS.aiRestricted} must be one of ${AI_RESTRICTED_MODES.join(', ')}, not ${JSON.stringify(config.aiRestricted)}`);
  }
  if (!SEARCH_INDEX_MODES.includes(config.searchIndex)) {
    throw new ConfigError(`${FLAGS.searchIndex} must be one of ${SEARCH_INDEX_MODES.join(', ')}, not ${JSON.stringify(config.searchIndex)}`);
  }
  if (!PART_TIME_ONLY_MODES.includes(config.partTimeOnly)) {
    throw new ConfigError(`${FLAGS.partTimeOnly} must be one of ${PART_TIME_ONLY_MODES.join(', ')}, not ${JSON.stringify(config.partTimeOnly)}`);
  }
  if (!MATCH_RESUME_MODES.includes(config.matchResume)) {
    throw new ConfigError(`${FLAGS.matchResume} must be one of ${MATCH_RESUME_MODES.join(', ')}, not ${JSON.stringify(config.matchResume)}`);
  }
  if (!LEADERS_MODES.includes(config.leaders)) {
    throw new ConfigError(`${FLAGS.leaders} must be one of ${LEADERS_MODES.join(', ')}, not ${JSON.stringify(config.leaders)}`);
  }
  if (config.countsGcs !== null) {
    try { parseCountsAddress(config.countsGcs); } catch { throw new ConfigError(`${FLAGS.countsGcs} must be an address of the form gs://<bucket>[/<prefix>] (a bucket, and if wanted a prefix), not ${JSON.stringify(String(config.countsGcs).slice(0, 120))}`); }
  }
  if (!SOURCE_TEXT_MODES.includes(config.sourceText)) {
    throw new ConfigError(`${FLAGS.sourceText} must be one of ${SOURCE_TEXT_MODES.join(', ')}, not ${JSON.stringify(config.sourceText)}`);
  }
  if (config.titleNote !== null) {
    const note = String(config.titleNote).trim();
    if (!note || note.length > TITLE_NOTE_MAX || /[\r\n()]/.test(note)) throw new ConfigError(`${FLAGS.titleNote} must be a few words: at most ${TITLE_NOTE_MAX} characters (so that every rule of the instructions stays within the first 512, all that ChatGPT reads), no line break and no bracket, not ${JSON.stringify(String(config.titleNote).slice(0, 80))}`);
    config.titleNote = note;
  }
  if (!ACCESS_MODES.includes(config.access)) {
    throw new ConfigError(`${FLAGS.access} must be one of ${ACCESS_MODES.join(', ')}, not ${JSON.stringify(config.access)}`);
  }
  // a setting of the HTTP mode without the HTTP mode is a mistake that would start a stdio server where a remote one was meant
  if (config.http === null) {
    const HTTP_ONLY = ['httpHost', 'access', 'httpMaxBody', 'httpMaxConcurrent', 'httpRate', 'matchRate', 'matchDaily', 'meaningRate', 'meaningDaily', 'dailyLimit', 'perMinute', 'httpTimeoutSeconds', 'allowUnreachableCap', 'countsGcs'];
    const stray = HTTP_ONLY.filter((key) => settings[key] !== undefined && settings[key] !== null && settings[key] !== false);
    if (stray.length) throw new ConfigError(`${stray.map((key) => FLAGS[key]).join(', ')} only ${stray.length === 1 ? 'applies' : 'apply'} in the HTTP mode: add --http <port>, or take ${stray.length === 1 ? 'it' : 'them'} away`);
  }
  // HTTP mode is for a server that strangers can reach: public mode unless the operator says otherwise
  if (config.http !== null && (settings.aiRestricted === undefined || settings.aiRestricted === null)) config.aiRestricted = 'exclude';
  if (config.http !== null) {
    const port = typeof config.http === 'string' && config.http.trim() !== '' ? Number(config.http) : config.http;
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new ConfigError(`${FLAGS.http} must be a port number from 0 to 65535, not ${JSON.stringify(config.http)}`);
    config.http = port;
    if (typeof config.httpHost !== 'string' || !config.httpHost.trim()) throw new ConfigError(`${FLAGS.httpHost} must be an address to listen on, such as 127.0.0.1`);
  }
  for (const [key, [low, high]] of Object.entries(RANGES)) {
    const n = typeof config[key] === 'string' && config[key].trim() !== '' ? Number(config[key]) : config[key];
    if (!Number.isInteger(n) || n < low || n > high) throw new ConfigError(`${FLAGS[key]} must be a whole number from ${low} to ${high}, not ${JSON.stringify(config[key])}`);
    config[key] = n;
  }
  // A cap on the results of one company leaves the postings over it out of every page: they are counted in folded.company_cap and no offset reaches them (the pages of a list add up to its
  // total only because they are counted). A server that strangers use is not to hide postings from them without the operator saying that he knows.
  if (config.http !== null && !config.allowUnreachableCap && (config.searchPerCompany > 0 || config.matchPerCompany > 0)) {
    const capped = [config.searchPerCompany > 0 && FLAGS.searchPerCompany, config.matchPerCompany > 0 && FLAGS.matchPerCompany].filter(Boolean).join(' and ');
    throw new ConfigError(`${capped} would make the postings over the cap unreachable in the HTTP mode: no page lists them (they are only counted, in folded.company_cap), and the people who use the server cannot ask for them. Take the cap away, or pass ${FLAGS.allowUnreachableCap} to accept that`);
  }
  // An open /mcp answers anyone, and the usage limits are then all that hold it: it does not start without both of them above 0, so that a deploy command that lost one cannot make an
  // unprotected public endpoint. The message names what is missing, as a flag and as the variable that Cloud Run sets.
  if (config.access === 'open') {
    const missing = [config.dailyLimit > 0 || `${FLAGS.dailyLimit} (JC_MCP_DAILY_LIMIT)`, config.perMinute > 0 || `${FLAGS.perMinute} (JC_MCP_PER_MINUTE)`].filter((name) => name !== true);
    if (missing.length) throw new ConfigError(`${FLAGS.access} open needs both usage limits above 0, and ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing or 0: an open /mcp with no limit would be an unprotected public endpoint`);
  }
  // the public version gives short quotes: a snippet or a passage of a page is one only while it is short; the setting that makes it a page is refused, not cut without a word
  if (config.sourceText === 'excerpt' && config.snippetChars > EXCERPT_MAX_SNIPPET_CHARS) throw new ConfigError(`${FLAGS.snippetChars} must be at most ${EXCERPT_MAX_SNIPPET_CHARS} with ${FLAGS.sourceText} excerpt: a snippet is a short quote, not a page`);
  config.defaultResults = Math.min(10, config.maxResults);
  config.defaultTextChars = Math.min(8_000, config.maxTextChars);
  config.servesRestricted = config.aiRestricted === 'serve';
  config.hidesPartTimeOnly = config.partTimeOnly === 'hide';
  config.excerptsOnly = config.sourceText === 'excerpt'; // the public version: no text of other people's pages, only the facts, short quotes and a link
  return Object.freeze(config);
}
