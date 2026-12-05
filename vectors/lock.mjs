// A lock file (<database>.vectors.lock) so that two builds cannot run on one database at once: each would read the stored hashes once and then embed (and pay for)
// everything the other embeds. It holds the pid of the process that took it. A lock whose process is gone (a build that was killed) is taken over; a live one is refused.
//
// The lock is made by writing a temporary file and hard-linking it to the lock's name. link() is atomic and fails if the name exists, so the lock appears at once, with its
// content, or not at all. (An exclusive create followed by a write lets the loser read the empty file, take it for a leftover and delete it: both processes then held
// the lock, in 39 of 40 trials of two processes started in the same millisecond.) A leftover is taken over by one process only, the one that makes the claim of that
// leftover: <lock>.<16 hex characters of the sha256 of its bytes>.claim, made by a link as the lock is. That process looks once more that the lock is still the leftover
// it claimed and renames its own file over it, so that the name of the lock is never free in between, and then removes its claim. (Moving the leftover aside, and putting
// back a live lock found there, let a third process take the free name: two processes held the lock, in 2 of 30 runs of three processes under load.) A process that finds
// the claim of a live process gives way to it, as to a live lock. A claim whose process is gone (killed between its claim and its rename) stops every takeover of that
// leftover with a message that names the claim and the lock: no build holds the lock then, so the operator deletes both files and starts the build again, which takes a
// free lock. That needs a filesystem with hard links (not FAT or exFAT).
import { createHash, randomBytes } from 'node:crypto';
import { linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // ESRCH: no such process
}

const bytesOf = (path) => { try { return readFileSync(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }; // null: missing
const parse = (bytes) => { try { return JSON.parse(bytes.toString('utf8')); } catch { return null; } }; // null: not a lock
const read = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }; // null: missing, or not a lock
const quietly = (fn) => { try { fn(); } catch { /* already gone */ } };
const live = (held, alive) => Boolean(held) && Number.isInteger(held.pid) && alive(held.pid);
const refusal = (held, path) => new Error(`another build (pid ${held.pid}, since ${held.since}) is running on this database; wait for it to finish (or delete ${path} if that process is gone)`);
const claimOf = (path, bytes) => `${path}.${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.claim`;

// -> release(): removes the lock if it is still ours.
export function acquireLock(path, { pid = process.pid, alive = pidAlive } = {}) {
  const tag = `${pid}.${randomBytes(4).toString('hex')}`;
  const tmp = `${path}.${tag}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid, since: new Date().toISOString() }), { flag: 'wx' });
  const release = () => { if (read(path)?.pid === pid) quietly(() => unlinkSync(path)); };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(tmp, path);
        return release;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      const bytes = bytesOf(path);
      if (bytes === null) continue; // gone since: look again
      const held = parse(bytes);
      if (live(held, alive)) throw refusal(held, path);

      // a leftover: a build that was killed, or a file that is not a lock at all
      const claim = claimOf(path, bytes);
      try {
        linkSync(tmp, claim);
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const claimBytes = bytesOf(claim);
        if (claimBytes === null) continue; // that takeover is over: look again
        const claimant = parse(claimBytes);
        if (live(claimant, alive)) throw refusal(claimant, path); // another process is taking the lock over
        throw new Error(`a takeover of the lock ${path} was cut short: the process that claimed it${Number.isInteger(claimant?.pid) ? ` (pid ${claimant.pid})` : ''} is gone, and no build holds the lock; delete ${claim} and ${path}`);
      }
      try {
        const now = bytesOf(path);
        if (now === null || !now.equals(bytes)) continue; // not that leftover any more: look again
        renameSync(tmp, path); // the leftover is replaced at once: its name is never free
        return release;
      } finally {
        quietly(() => unlinkSync(claim));
      }
    }
    throw new Error(`could not take the lock ${path}`);
  } finally {
    quietly(() => unlinkSync(tmp));
  }
}
