// Run: node --test mcp/limits.test.mjs
// The rate limits of the HTTP mode: a sliding window per key, several windows at once, nothing counted for a call that is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createLimiter, waitText, waitTextJa } = await import('./limits.mjs');

// "about": seconds under two minutes are rounded up (a caller is never sent back before the wait is over, and never told 0), minutes under two hours and hours after that are rounded to the nearest, so that
// 5 hours and 1 second to go are about 5 hours and not 6 (found in a review of the usage limit).
test('a wait is told in words: seconds under two minutes rounded up and never less than a second, minutes under two hours and hours after that rounded to the nearest', () => {
  assert.deepEqual([0, 1, 1_001, 119_000].map(waitText), ['1 second', '1 second', '2 seconds', '119 seconds']);
  assert.deepEqual([119_001, 120_000, 149_000, 150_000, 3_600_000, 7_199_000].map(waitText), ['2 minutes', '2 minutes', '2 minutes', '3 minutes', '60 minutes', '120 minutes']);
  assert.deepEqual([7_200_000, 5 * 3_600_000, 86_399_000].map(waitText), ['2 hours', '5 hours', '24 hours']);
  assert.deepEqual([5 * 3_600_000 + 1_000, 5 * 3_600_000 + 1_799_000, 5 * 3_600_000 + 1_800_000].map(waitText), ['5 hours', '5 hours', '6 hours'], '5 h 0 m 1 s is about 5 hours, 5 h 29 m 59 s is, and 5 h 30 m is about 6');
});

test('the same wait in Japanese, with the same rounding: 秒, 分, 時間', () => {
  assert.deepEqual([0, 1_001, 40_000, 119_000].map(waitTextJa), ['1秒', '2秒', '40秒', '119秒']);
  assert.deepEqual([120_000, 150_000, 3_600_000].map(waitTextJa), ['2分', '3分', '60分']);
  assert.deepEqual([7_200_000, 5 * 3_600_000 + 1_000, 5 * 3_600_000 + 1_800_000, 86_399_000].map(waitTextJa), ['2時間', '5時間', '6時間', '24時間']);
});

test('a window lets max calls through and refuses the next until the oldest has left it; the answer says how long to wait', () => {
  let clock = 1_000;
  const limiter = createLimiter({ now: () => clock });
  const rules = [['minute', 3, 60_000]];
  for (let i = 0; i < 3; i++) { assert.deepEqual(limiter.take('a', rules), { ok: true }); clock += 1_000; }
  assert.deepEqual(limiter.take('a', rules), { ok: false, rule: 'minute', retryAfterMs: 57_000 }, 'the first call, at 1,000, leaves at 61,000; it is 4,000 now');
  assert.equal(limiter.take('a', rules).ok, false, 'a refused call is not counted: still waiting for the same one');
  clock = 62_001;
  assert.deepEqual(limiter.take('a', rules), { ok: true }, 'the two oldest (1,000 and 2,000) left the window');
  assert.equal(limiter.take('a', rules).ok, true);
  assert.equal(limiter.take('a', rules).ok, false, 'and the third did not');
});

test('keys are independent, and a rule with max 0 is no limit', () => {
  const limiter = createLimiter({ now: () => 5 });
  for (let i = 0; i < 4; i++) assert.equal(limiter.take('a', [['m', 4, 1000]]).ok, true);
  assert.equal(limiter.take('a', [['m', 4, 1000]]).ok, false);
  assert.equal(limiter.take('b', [['m', 4, 1000]]).ok, true, 'another key');
  for (let i = 0; i < 1000; i++) assert.equal(limiter.take('c', [['m', 0, 1000]]).ok, true);
  assert.equal(limiter.take('d', []).ok, true, 'no rule, no limit');
});

test('several windows are checked together and none is charged when one refuses: 10 a minute and 300 a day', () => {
  let clock = 0;
  const limiter = createLimiter({ now: () => clock });
  const rules = [['minute', 10, 60_000], ['day', 300, 86_400_000]];
  let allowed = 0;
  for (let minute = 0; minute < 40; minute++) {
    clock = minute * 60_000;
    for (let i = 0; i < 12; i++) if (limiter.take('t', rules).ok) allowed++;
  }
  assert.equal(allowed, 300, 'ten a minute until the day is full at 300; the refused calls of the minute did not use up the day');
  clock = 41 * 60_000;
  const refused = limiter.take('t', rules);
  assert.equal(refused.ok, false);
  assert.equal(refused.rule, 'day');
  assert.equal(refused.retryAfterMs, 86_400_000 - 41 * 60_000, 'the first call was at 0, it is minute 41');
  clock = 86_400_001;
  assert.equal(limiter.take('t', rules).ok, true, 'a day later');
});

test('what is remembered is bounded by the rules, not by the number of calls', () => {
  let clock = 0;
  const limiter = createLimiter({ now: () => clock });
  for (let i = 0; i < 100_000; i++) { clock += 10; limiter.take('k', [['m', 5, 1000]]); }
  assert.ok(limiter.size() <= 5 + 1, `kept ${limiter.size()} timestamps`);
  clock += 10_000_000;
  limiter.prune();
  assert.equal(limiter.size(), 0, 'prune forgets keys that have been quiet');
});
