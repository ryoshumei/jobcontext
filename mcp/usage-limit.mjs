// The usage limit of the HTTP mode: a limit on all tool calls together, per day in Japan, and a limit against a burst, per minute. A public service may be one address with no keys, and
// everyone who comes through claude.ai arrives from Anthropic's servers, so a limit per address could not tell two people apart, and there is no person to limit: the limit that can hold is the service's own. It is
// there for a budget, not for fairness: the operator sets the two limits (--daily-limit, --per-minute) so that a day's use stays within what the service may cost in a day.
// Both limits are 0 by default, which is no limit: a server that is not given them limits nothing.
//
//   createUsageLimit({dailyLimit, perMinute, now, log})   now is the clock, in milliseconds (the tests set it); log is the server's log function, which is given the day and the numbers and nothing else
//   check()     -> null when a call may be made now, or {kind, message, retryAfterMs}: kind is daily_limit or burst_limit (a word of errors.mjs ERROR_KINDS, which ends the log line of the call), message the words
//                  the model is given as the result of its call. It charges nothing. Of the two limits the day's is asked first: when both are full its wait is the longer.
//   record()    the call is going to be made: it is counted for the day and for the minute.
//   today()     -> {day, calls}, the day in Japan being counted and its calls so far. tick() is called every minute, close() when the server stops, describe() gives the words of the start line.
//
// Two steps, because a call can be turned away between them by the limit of its own tool (http.mjs: each call of match_resume and of search_by_meaning is a paid embedding request), and a call that any limit turns away
// is counted by none of the others: it does no work, so it does not use up the day it was turned away from, and the window of its tool is not used up by a call the day turned away. The caller asks check() first and records last.
//
// The day is the day in Japan (valid-through.mjs jstDay): the count starts again at 00:00 JST, which is 15:00 UTC, and not at midnight UTC, which is 09:00 in Japan. Japan has no daylight saving, so a day is always 24
// hours. A clock that is set back never gives a day back. The minute is a sliding one, the last 60 seconds as in limits.mjs, so that a burst waits only until the oldest of its calls leaves the minute.
//
// What is counted is a tool call, when it gets to the gate of http.mjs, which is when the MCP server is about to run the tool's code. initialize, tools/list, the notifications, ping, the health check, a tools/call whose arguments
// break the schema (the SDK answers it before the tool runs), a request that the guard of search_by_meaning refuses, and the "jobContext is busy" answers of the rate of the token (429) and of the guard on requests at once
// (503) never get there, so they are neither counted nor turned away. The limit acts at call time and nowhere else: the instructions and the listing of the tools are the same bytes with it off, set or used up
// (usage-limit.test.mjs compares them on the wire, on both routes of the protocol).
//
// The count lives in the memory of the process. A restart (a new revision, a change of a variable, an instance that is recycled, a crash) counts from zero, and so does the start of an instance after the service scaled
// to zero (--min-instances 0: Cloud Run stops an idle instance, and may stop one at any time, and the next call starts a new one with an empty count). So at worst the day's allowance is given again with every start, and the
// limit holds for the life of an instance and not for the day unless the instance lives the day (the operator's deployment has a keep-warm job and --min-instances 1). With more than one instance each would count for itself, and the
// limit would be multiplied by the number of instances: the Cloud Run service is held to --max-instances 1, as the rate limits already need.
// Nothing is stored and nothing is shared, on purpose: a count that survives a restart or holds across instances needs a shared store, which costs money and has a failure of its own, and this is a ceiling on a budget,
// not a meter. What was counted is not lost to the owner, because the log has it.
//
// The log has the limits at the start (describe), one line for each day in Japan that had calls, written when the day is over, and one when the server stops, with the day as it stands. The line of a day that is over is
// written by the first call of the next day or by the tick of the HTTP mode; on Cloud Run an instance with no request in flight is not given the CPU (request-based billing), so the line can wait for the next call. A day
// with no calls has no line. The lines hold the day and the numbers and never a word of what was asked: this module is not given it, so it cannot write it.
//
// The words of a refusal are for an AI client to tell a person: Japanese first and a line of English, short, with no number of the settings in them, and saying that the limit is shared (the person has done nothing
// wrong). The day's names the time it starts again, 00:00 Japan time, and the English line how long that is; the minute's asks for a little waiting, in seconds, and for no loop of calls. The limit of a tool's own
// (http.mjs: toolWords) is said the same way, Japanese first and a line of English, but its day is a sliding window of the last 24 hours and not the day in Japan, so it says that and how long it really is to wait.
import { waitText, waitTextJa } from './limits.mjs';
import { jstDay } from './valid-through.mjs';

const DAY_MS = 86_400_000, MINUTE_MS = 60_000;
// the moment a day in Japan ('YYYY-MM-DD') ends: the next 00:00 there
const dayEnd = (day) => Date.parse(`${day}T00:00:00+09:00`) + DAY_MS;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const dailyWords = (ms) => `jobContext は本日の利用上限に達しました。日本時間 0:00 以降にもう一度お試しください。\njobContext has reached its usage limit for today, shared by everyone who uses it. Try again after 00:00 Japan time (JST), in about ${waitText(ms)}. Do not call again before then.`;
const burstWords = (ms) => `jobContext は現在、呼び出しが集中しています。約${waitTextJa(ms)}待ってから、もう一度お試しください。\njobContext is receiving too many calls in a short time, a limit shared by everyone who uses it. Try again in about ${waitText(ms)}. Do not call again before then, and do not call in a loop.`;

export function createUsageLimit({ dailyLimit = 0, perMinute = 0, now = Date.now, log = () => {} } = {}) {
  let day = jstDay(now()), calls = 0, turned = { daily: 0, burst: 0 };
  const stamps = []; // the times of the calls of the last minute, oldest first: never more than perMinute of them, because a call is recorded only after check() let it through
  const limitsWords = () => [dailyLimit > 0 && `${dailyLimit} a day`, perMinute > 0 && `${perMinute} a minute`].filter(Boolean).join(', ') || 'none';
  // the line of the day being counted: what was counted and what was turned away, and by which limit; null when the day had no call at all
  const summary = (soFar = '') => {
    const away = turned.daily + turned.burst;
    if (calls === 0 && away === 0) return null;
    const by = [turned.daily > 0 && `${turned.daily} by the limit of the day`, turned.burst > 0 && `${turned.burst} by the limit of the minute`].filter(Boolean).join(', ');
    return `usage: ${day} (day in Japan)${soFar}: ${plural(calls, 'call')} counted, ${away === 0 ? 'none turned away' : `${away} turned away (${by})`}; limits: ${limitsWords()}`;
  };
  // The count starts again when the day in Japan is a later one than the one being counted, and the day that is over is written to the log; a clock that is set back never gives a day back.
  const roll = (t) => {
    const today = jstDay(t);
    if (today <= day) return;
    const line = summary();
    if (line) log(line);
    day = today; calls = 0; turned = { daily: 0, burst: 0 };
  };
  const leave = (t) => { while (stamps.length && stamps[0] <= t - MINUTE_MS) stamps.shift(); };
  return {
    check() {
      const t = now();
      roll(t);
      if (dailyLimit > 0 && calls >= dailyLimit) { turned.daily++; const retryAfterMs = dayEnd(day) - t; return { kind: 'daily_limit', message: dailyWords(retryAfterMs), retryAfterMs }; }
      if (perMinute > 0) {
        leave(t);
        if (stamps.length >= perMinute) { turned.burst++; const retryAfterMs = stamps[0] + MINUTE_MS - t; return { kind: 'burst_limit', message: burstWords(retryAfterMs), retryAfterMs }; }
      }
      return null;
    },
    record() {
      const t = now();
      roll(t);
      calls++;
      if (perMinute > 0) { leave(t); stamps.push(t); }
    },
    today() { roll(now()); return { day, calls }; },
    // every minute, from the HTTP mode: writes the line of a day that is over even when no call comes, and forgets the calls that have left the minute
    tick() { const t = now(); roll(t); leave(t); },
    // the day that is going on, as it stands, when the server stops: the count lives in this process and goes with it
    close() { const line = summary(' so far'); if (line) log(`${line}; the server is stopping and this count is not kept`); },
    // the words of the start line
    describe() {
      const set = [dailyLimit > 0 && `${plural(dailyLimit, 'call')} a day in Japan (from 0:00 to 24:00 JST)`, perMinute > 0 && `${plural(perMinute, 'call')} a minute`].filter(Boolean).join(' and ');
      return set ? `all tools together: ${set}; counted in this process, so a restart counts from zero` : 'all tools together: no limit (JC_MCP_DAILY_LIMIT and JC_MCP_PER_MINUTE are 0); the calls of each day in Japan are counted and logged all the same';
    },
  };
}
