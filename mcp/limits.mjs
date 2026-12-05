// The rate limits of the HTTP mode: a sliding window per key. take(key, [[name, max, windowMs], ...]) checks every window and charges them all, or charges none when one is
// full. max 0 is no limit. What is remembered is the times of the calls that fall in each window, never more than max of them. (The limit on all tool calls together is usage-limit.mjs.)

// How long to wait, in words: seconds under two minutes, minutes under two hours, hours after that. Every message that says "try again in about ..." uses it. The seconds are rounded up, so that a caller is never
// sent back before the wait is over and is never told 0; the minutes and the hours are rounded to the nearest, because it is "about" (5 hours and 1 second to go are about 5 hours, not 6; the review of the usage limit).
const waitParts = (ms) => {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 120) return [seconds, 'second'];
  if (seconds < 7200) return [Math.round(seconds / 60), 'minute'];
  return [Math.round(seconds / 3600), 'hour'];
};
export const waitText = (ms) => { const [n, unit] = waitParts(ms); return `${n} ${unit}${n === 1 ? '' : 's'}`; };
// the same, in Japanese (the Japanese line of a refusal): 40秒, 3分, 5時間
export const waitTextJa = (ms) => { const [n, unit] = waitParts(ms); return `${n}${{ second: '秒', minute: '分', hour: '時間' }[unit]}`; };

export function createLimiter({ now = Date.now } = {}) {
  const calls = new Map(); // key -> Map(rule name -> {windowMs, stamps: [times, oldest first]})
  const drop = (entry, t) => { while (entry.stamps.length && entry.stamps[0] <= t - entry.windowMs) entry.stamps.shift(); };
  return {
    // -> {ok: true} | {ok: false, rule, retryAfterMs}: the rule that refused (the one that makes the longest wait when several are full) and when its oldest call leaves its window
    take(key, rules) {
      const t = now();
      const mine = calls.get(key) ?? new Map();
      let refusal = null;
      for (const [name, max, windowMs] of rules) {
        if (!(max > 0)) continue;
        const entry = mine.get(name) ?? { windowMs, stamps: [] };
        entry.windowMs = windowMs;
        mine.set(name, entry);
        drop(entry, t);
        if (entry.stamps.length >= max) {
          const retryAfterMs = entry.stamps[0] + windowMs - t;
          if (!refusal || retryAfterMs > refusal.retryAfterMs) refusal = { ok: false, rule: name, retryAfterMs };
        }
      }
      calls.set(key, mine);
      if (refusal) return refusal;
      for (const [name, max] of rules) if (max > 0) mine.get(name).stamps.push(t);
      return { ok: true };
    },
    // forgets the calls that have left their windows, and the keys that have none left
    prune() {
      const t = now();
      for (const [key, mine] of calls) {
        for (const [name, entry] of mine) { drop(entry, t); if (!entry.stamps.length) mine.delete(name); }
        if (!mine.size) calls.delete(key);
      }
    },
    size() { let n = 0; for (const mine of calls.values()) for (const entry of mine.values()) n += entry.stamps.length; return n; },
  };
}
