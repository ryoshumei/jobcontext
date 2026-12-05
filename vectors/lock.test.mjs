// Run: node --test vectors/lock.test.mjs
// The lock file that keeps two builds from running on one database at once.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { acquireLock } from './lock.mjs';

const lockPath = () => join(mkdtempSync(join(tmpdir(), 'vec-lock-')), 'beta.sqlite.vectors.lock');
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid; // the pid of a process that has just exited

test('a lock is refused while a live process holds it, and released by whoever took it: found in a review: two builds at once would each embed everything', () => {
  const path = lockPath();
  const release = acquireLock(path);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
  assert.throws(() => acquireLock(path), /another build \(pid \d+, since .*\) is running on this database/);
  release();
  assert.equal(existsSync(path), false);
  release(); // twice is harmless
  acquireLock(path)(); // and it can be taken again
});

test('a lock left by a process that is gone is taken over; so is an unreadable one; a lock that is not ours is not removed by release', () => {
  const path = lockPath();
  writeFileSync(path, JSON.stringify({ pid: deadPid(), since: '2026-01-01T00:00:00.000Z' }));
  const release = acquireLock(path);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
  release();

  writeFileSync(path, 'not json at all');
  acquireLock(path)();
  assert.equal(existsSync(path), false);
  writeFileSync(path, ''); // an empty file is no lock either
  acquireLock(path)();
  assert.equal(existsSync(path), false);

  const mine = acquireLock(path);
  writeFileSync(path, JSON.stringify({ pid: process.pid + 1, since: 'later' })); // somebody else's by now
  mine();
  assert.equal(existsSync(path), true, 'a release never removes the lock of another process');
});

test('whether a pid is alive is decided by the caller-supplied check when there is one', () => {
  const path = lockPath();
  writeFileSync(path, JSON.stringify({ pid: 424242, since: 'x' }));
  assert.throws(() => acquireLock(path, { alive: (pid) => pid === 424242 }), /pid 424242/);
  acquireLock(path, { alive: () => false })();
});

test('one process sees what a builder has always seen: a free lock holds {pid, since} and nothing else, a live holder is refused in these words, and release leaves nothing', () => {
  const path = lockPath();
  const release = acquireLock(path);
  const held = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(Object.keys(held), ['pid', 'since']);
  assert.equal(held.pid, process.pid);
  assert.equal(new Date(held.since).toISOString(), held.since);
  assert.throws(() => acquireLock(path), (e) => e.message === `another build (pid ${process.pid}, since ${held.since}) is running on this database; wait for it to finish (or delete ${path} if that process is gone)`);
  release();
  assert.deepEqual(readdirSync(dirname(path)), []);
});

// --- the takeover of a leftover: one process at a time claims it, by a name of its own for the leftover's bytes (<lock>.<16 hex characters of their sha256>.claim)
const claimOf = (path) => `${path}.${createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)}.claim`;
const LEFTOVER = JSON.stringify({ pid: 525252, since: '2026-01-01T00:00:00.000Z' });

test('a leftover that a live process has claimed (it is taking the lock over) is refused with that process, as a live lock is; the leftover and the claim stay as they are', () => {
  const path = lockPath();
  writeFileSync(path, LEFTOVER);
  const claim = claimOf(path);
  writeFileSync(claim, JSON.stringify({ pid: 424242, since: '2026-12-01T00:00:00.000Z' }));
  assert.throws(() => acquireLock(path, { alive: (pid) => pid === 424242 }), (e) => e.message.startsWith('another build (pid 424242, since 2026-12-01T00:00:00.000Z) is running on this database'));
  assert.equal(readFileSync(path, 'utf8'), LEFTOVER);
  assert.deepEqual(readdirSync(dirname(path)).sort(), [basename(path), basename(claim)].sort(), 'the claim is kept, and no temporary file is left');
});

test('a claim left by a process that is gone (killed between its claim and its rename) stops the takeover with the two files to delete; once they are deleted, the lock is free', () => {
  const path = lockPath();
  writeFileSync(path, LEFTOVER);
  const claim = claimOf(path);
  writeFileSync(claim, JSON.stringify({ pid: 636363, since: '2026-12-01T00:00:00.000Z' }));
  assert.throws(() => acquireLock(path, { alive: () => false }), (e) => e.message === `a takeover of the lock ${path} was cut short: the process that claimed it (pid 636363) is gone, and no build holds the lock; delete ${claim} and ${path}`);
  assert.deepEqual(readdirSync(dirname(path)).sort(), [basename(path), basename(claim)].sort(), 'nothing is deleted for the operator');
  unlinkSync(claim);
  unlinkSync(path);
  const release = acquireLock(path, { alive: () => false });
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid);
  release();
  assert.deepEqual(readdirSync(dirname(path)), []);
});

test('a leftover that is replaced between the read and the claim is looked at again: a live lock made meanwhile is refused and kept, another leftover is taken over', () => {
  // The caller's check of a pid runs after the lock is read and before it is claimed: here it stands in for a process that replaces the lock in that instant, as a rename does.
  const path = lockPath();
  const replaceWith = (content) => { writeFileSync(`${path}.other`, content); renameSync(`${path}.other`, path); };
  const meanwhile = (content, isLive) => { let once = true; return (pid) => { if (pid === 525252 && once) { once = false; replaceWith(content); } return isLive(pid); }; };
  writeFileSync(path, LEFTOVER);
  const fresh = JSON.stringify({ pid: 424242, since: '2026-12-01T00:00:00.000Z' });
  assert.throws(() => acquireLock(path, { alive: meanwhile(fresh, (pid) => pid === 424242) }), /^Error: another build \(pid 424242, since 2026-12-01T00:00:00\.000Z\)/);
  assert.equal(readFileSync(path, 'utf8'), fresh, 'the live lock made meanwhile is kept');
  assert.deepEqual(readdirSync(dirname(path)), [basename(path)], 'no claim and no temporary file are left');

  writeFileSync(path, LEFTOVER);
  const release = acquireLock(path, { alive: meanwhile(JSON.stringify({ pid: 535353, since: '2026-06-01T00:00:00.000Z' }), () => false) });
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).pid, process.pid, 'the leftover found when it looked again is taken over');
  release();
  assert.deepEqual(readdirSync(dirname(path)), []);
});

// --- the race: processes that try in the same millisecond (found in a second review: both got the lock in 39 of 40 trials of two processes)
const LOCK_URL = new URL('./lock.mjs', import.meta.url).href;
// A contender says READY once it has started (lock.mjs loaded), waits for the instant the test tells it, spins to that millisecond, tries the lock and says GOT or REFUSED; then it
// holds what it got, alive, until the test lets it go (the end of its input). A build holds its lock for minutes: whoever tries late must find the holder alive.
const CHILD = `
import { acquireLock } from ${JSON.stringify(LOCK_URL)};
import { createInterface } from 'node:readline';
const told = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
process.stdout.write('READY\\n');
const at = Number((await told.next()).value);
const gap = at - Date.now();
if (gap > 6) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, gap - 5);
while (Date.now() < at) {} // everybody spins to the same millisecond
let out;
try { acquireLock(process.argv[1]); out = 'GOT'; } catch (e) { out = e.message.startsWith('another build') ? 'REFUSED' : 'ERR ' + e.message; }
process.stdout.write(out + '\\n');
await told.next(); // the end of the input: let go
`;
const contender = (path) => {
  const p = spawn(process.execPath, ['--input-type=module', '-e', CHILD, path]);
  let stderr = '';
  p.stderr.on('data', (d) => { stderr += d; });
  p.stdin.on('error', () => {}); // a contender that died is told by what it said (EXIT), not by a broken pipe
  const said = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  const closed = new Promise((resolve) => p.on('close', resolve));
  return {
    next: async () => { const { value, done } = await said.next(); return done ? `EXIT ${stderr.trim()}` : value; },
    tell: (line) => p.stdin.write(`${line}\n`),
    letGo: () => { p.stdin.end(); return closed; },
  };
};
// `trials` races, one after the other, of `procs` processes each -> for each trial the outcomes of its processes. The instant is set only once every process of the trial has said
// that it is ready, however long it took to start, and all of them spin to it (a few at a time, so that they really do meet; fifteen at once drift apart). No process lets go of
// the lock before every one has said what it got, so a process that tries late finds the winner alive, as it would find a running build: the outcome does not depend on how fast
// the machine starts a process.
async function race({ trials, procs, prepare = () => {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'vec-race-'));
  const outcomes = [];
  for (let t = 0; t < trials; t++) {
    const path = join(dir, `trial-${t}.lock`);
    prepare(path);
    const all = Array.from({ length: procs }, () => contender(path));
    try {
      assert.deepEqual(await Promise.all(all.map((c) => c.next())), Array(procs).fill('READY'), `trial ${t}: every process has started`);
      const at = Date.now() + 200;
      for (const c of all) c.tell(at);
      outcomes.push(await Promise.all(all.map((c) => c.next())));
    } finally {
      await Promise.all(all.map((c) => c.letGo()));
    }
  }
  return outcomes;
}

test('processes that try in the same millisecond never both get the lock: exactly one wins, the others are refused (found in a second review)', async () => {
  const outcomes = await race({ trials: 6, procs: 2 });
  for (const [t, o] of outcomes.entries()) assert.deepEqual(o.slice().sort(), ['GOT', 'REFUSED'], `trial ${t}: ${o.join(' ')}`);
});

test('the same race over a lock left by a dead process: exactly one takes it over, and nobody takes over a lock that a live process has just made', async () => {
  const outcomes = await race({ trials: 4, procs: 3, prepare: (path) => writeFileSync(path, JSON.stringify({ pid: deadPid(), since: '2026-01-01T00:00:00.000Z' })) });
  for (const [t, o] of outcomes.entries()) assert.deepEqual(o.slice().sort(), ['GOT', 'REFUSED', 'REFUSED'], `trial ${t}: ${o.join(' ')}`);
});

test('the lock appears complete or not at all, and no temporary file is left behind', () => {
  const path = lockPath();
  const release = acquireLock(path);
  assert.ok(JSON.parse(readFileSync(path, 'utf8')).since, 'a reader never finds a half-written lock');
  assert.throws(() => acquireLock(path), /another build/);
  release();
  assert.deepEqual(readdirSync(dirname(path)), [], 'the directory is empty again: no lock, no temp file');
});
