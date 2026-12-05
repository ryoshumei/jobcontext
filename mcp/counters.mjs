// The daily counters of the HTTP mode (the owner's decision on what to count, and on the words): what the owner needs to know about how the service is used, counted in the memory of the process, written once for each day in Japan when the
// day is over and once more when the server stops, as one aggregate line of the log (and, if the operator sets it, as one object of Cloud Storage: counts-writer.mjs). Nothing is stored for a request.
//
//   what is counted, per day
//     starts   the conversations that began: an `initialize` request, by the kind of client (CLIENT_KINDS: claude.ai, Claude Desktop, Claude Code, ChatGPT, other), from clientInfo.name, which is looked at
//              and not kept
//     calls    the calls of each tool that ran (a call that a limit turned away is in the usage line of usage-limit.mjs, not here)
//     zero     the calls of each search tool (search_jobs, filter_jobs, search_by_meaning, match_resume, similar_jobs) that found nothing
//     words    how often a word of the requests of the search tools was asked for, only the words that are in the fixed vocabulary of search-words.mjs (made from the server's own postings), and only a word that
//              was asked for MIN_WORD_USES times or more in the day. Each word once for a request; which words came together in a request is not kept (a word is a key with a number, never a pair)
//   what is never counted
//     the resume of match_resume, the company of get_company, an id, the text of a location, a company argument: only the request terms of the three tools in WORD_ARGUMENTS are read at all, and a word
//     that is not in the vocabulary is dropped on the spot and never stored (held() says how many words are held, and there are never more than the vocabulary has); the string a client calls itself;
//     the time of a request (the only time in an aggregate is its day); the address a request came from (this module is never given one); the arguments of any call beyond the words above
//
// The count lives in the memory of the process, like the usage limit's (usage-limit.mjs): a restart counts from zero, with more than one instance each counts for itself, and what an instance did not
// write before it was stopped by the platform is lost. The line is `counts: {json}`; the JSON is {day, starts, calls, zero, words} with the keys of each object in order, and `so_far: true` when it is the
// day as it stands at the stop. A day with no conversation and no call has no line. The line of a day that is over is written by the first thing that happens on the next day or by the tick of the HTTP mode.
import { fold } from './fold.mjs';
import { wordsOf } from './search-words.mjs';
import { jstDay } from './valid-through.mjs';

export const CLIENT_KINDS = Object.freeze(['claude_ai', 'claude_desktop', 'claude_code', 'chatgpt', 'other']);
export const MIN_WORD_USES = 10; // a word is reported once it was asked for this many times in the day (so that no rare word points at one person)
export const SEARCH_TOOLS = Object.freeze(['search_jobs', 'filter_jobs', 'search_by_meaning', 'match_resume', 'similar_jobs']);
const MAX_NAME_CHARS = 200; // the part of a client's name that is looked at

// The kind of client that a clientInfo.name belongs to, by what the name says (claude-ai, claude-code, Claude Desktop, openai-mcp ...); anything else is "other". Only the kind leaves this function.
// Claude Desktop and the web and mobile apps of claude.ai connect to a remote server through Anthropic's servers and may all say claude-ai; whatever they say is bucketed by it.
export function clientKindOf(name) {
  if (typeof name !== 'string') return 'other';
  const text = fold(name.slice(0, MAX_NAME_CHARS)).replace(/[\s_.-]+/g, ' ');
  if (/\bclaude code\b|\bclaudecode\b/.test(text)) return 'claude_code';
  if (/\bclaude desktop\b|\bclaudedesktop\b/.test(text)) return 'claude_desktop';
  if (/^claude\b|^claude ?ai\b/.test(text)) return 'claude_ai';
  if (/chatgpt|openai/.test(text)) return 'chatgpt';
  return 'other';
}

// The request terms of the search tools: the texts whose words are looked at, from the arguments of a call. A prefecture is a place name from a list, and is a word like the others. Nothing else of a call.
const stringsOf = (value) => (Array.isArray(value) ? value : [value]).filter((one) => typeof one === 'string');
export const WORD_ARGUMENTS = Object.freeze({
  search_jobs: (args) => [...stringsOf(args?.query), ...stringsOf(args?.filter?.prefecture)],
  filter_jobs: (args) => [...stringsOf(args?.query), ...stringsOf(args?.prefecture)],
  search_by_meaning: (args) => [...stringsOf(args?.request), ...stringsOf(args?.keywords), ...stringsOf(args?.filter?.prefecture)],
});

// Did a search find nothing? The answer says so with total: 0, or, where it has no total (match_resume, similar_jobs), with no result. An error, a count that lists nothing (total 7, limit 0) and what is no
// answer of a search tool are not.
export function zeroResult(tool, result) {
  if (!SEARCH_TOOLS.includes(tool) || !result || result.isError === true) return false;
  const text = result.content?.[0]?.text;
  if (typeof text !== 'string' || text.length > 2_000_000) return false;
  let answer;
  try { answer = JSON.parse(text); } catch { return false; }
  if (answer === null || typeof answer !== 'object') return false;
  return typeof answer.total === 'number' ? answer.total === 0 : Array.isArray(answer.results) && answer.results.length === 0;
}

const sorted = (counts) => Object.fromEntries([...counts].filter(([, n]) => n > 0).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));

// tools: the names of the tools the server has (a call of any other name is not counted); vocabulary: a Set of words, or null (no word is counted); now: the clock in milliseconds; log: the server's log
// function; sink: called with the record of each day that is written (it may return a promise; a failure of it is its own); minWordUses: the threshold of the words; closeWaitMs: how long close()
// waits for the sink
export function createCounters({ tools = [], vocabulary = null, now = Date.now, log = () => {}, sink = null, minWordUses = MIN_WORD_USES, closeWaitMs = 5_000 } = {}) {
  const known = new Set(tools);
  let day = jstDay(now()), closed = false;
  let starts, calls, zero, words;
  const reset = () => { starts = new Map(); calls = new Map(); zero = new Map(); words = new Map(); };
  reset();
  const pending = new Set();
  const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
  const empty = () => starts.size === 0 && calls.size === 0;
  const record = (soFar) => ({
    day, starts: sorted(starts), calls: sorted(calls), zero: sorted(zero),
    words: sorted(new Map([...words].filter(([, n]) => n >= minWordUses))), // below the threshold a word is held for the day and never written
    ...(soFar ? { so_far: true } : {}),
  });
  const write = (soFar) => {
    if (empty()) return;
    const made = record(soFar);
    log(`counts: ${JSON.stringify(made)}`);
    if (!sink) return;
    try {
      const done = sink(made);
      if (done && typeof done.then === 'function') {
        const tracked = Promise.resolve(done).catch(() => {}).finally(() => pending.delete(tracked));
        pending.add(tracked);
      }
    } catch { /* the sink's failure is its own: the line is in the log, and counting goes on */ }
  };
  // The count starts again when the day in Japan is a later one than the one being counted, and the day that is over is written; a clock that is set back never gives a day back.
  const roll = () => {
    const today = jstDay(now());
    if (today <= day) return;
    write(false);
    day = today;
    reset();
  };
  return {
    start(clientName) { if (closed) return; roll(); bump(starts, clientKindOf(clientName)); },
    // a tool call that ran: counted by name; for a search tool that found nothing, once more in zero; for the three tools in WORD_ARGUMENTS the words of its request terms that the vocabulary has
    served(tool, args, result) {
      if (closed || typeof tool !== 'string' || !known.has(tool)) return;
      roll();
      bump(calls, tool);
      if (!result || result.isError === true) return;
      if (zeroResult(tool, result)) bump(zero, tool);
      const terms = vocabulary && Object.hasOwn(WORD_ARGUMENTS, tool) ? WORD_ARGUMENTS[tool](args) : null;
      if (!terms) return;
      const asked = new Set();
      for (const text of terms) for (const word of wordsOf(text)) if (vocabulary.has(word)) asked.add(word);
      for (const word of asked) bump(words, word);
    },
    tick() { if (!closed) roll(); }, // every minute, from the HTTP mode: writes the line of a day that is over even when no call comes
    // when the server stops: the day as it stands, once; resolves when the sink has finished, or after closeWaitMs (the platform gives a stopping instance seconds, not minutes)
    async close() {
      if (closed) return;
      closed = true;
      write(true);
      let timer;
      await Promise.race([Promise.all([...pending]), new Promise((resolve) => { timer = setTimeout(resolve, closeWaitMs); })]);
      clearTimeout(timer);
    },
    held: () => ({ words: words.size }),
    describe() {
      const base = `per day in Japan, ${sink ? 'in memory, in this log and in the bucket of the operator (--counts-gcs)' : 'in memory and in this log only'}: conversations by kind of client, calls and empty results of each tool`;
      return vocabulary
        ? `${base}, and words of the requests of the search tools that are in a fixed vocabulary of ${vocabulary.size} words, reported from ${minWordUses} uses a day; nothing is stored for a request, no time of day, no address, no pair of words`
        : `${base}; words: not counted (no vocabulary); nothing is stored for a request, no time of day, no address`;
    },
  };
}
