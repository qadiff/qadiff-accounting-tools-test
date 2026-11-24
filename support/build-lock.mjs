import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

export const defaultLockPath = resolve(tmpdir(), 'accounting-web-e2e-build.lock');

const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH'; // EPERM: the process exists but belongs to someone else.
  }
}

const readOwner = lock => readFile(resolve(lock, 'pid'), 'utf8').catch(() => '');

// A lock is stale when its owner is gone, or when it is old enough that the PID may have been reused. Returns the
// stale lock's inode, which survives a rename and so identifies it, or undefined when the lock is live or gone.
async function staleLock(lock, { maxAge, pidGrace }) {
  const info = await stat(lock, { bigint: true }).catch(() => undefined);
  if (!info) return undefined; // Released meanwhile; the next mkdir will tell.
  const age = Date.now() - Number(info.mtimeMs);
  const pid = Number.parseInt(await readOwner(lock), 10);
  // Without a PID file the owner is between mkdir and the PID write, unless that took longer than the grace period.
  const stale = age > maxAge || (Number.isInteger(pid) && pid > 0 ? !isRunning(pid) : age > pidGrace);
  return stale ? info.ino : undefined;
}

// Builds from concurrent runs (for example two Playwright runs on different ports) share the tools project's obj
// directory, so one builds at a time. Within one run Playwright already starts web servers one after another.
// Returns false without running the action when shutdown is requested while waiting.
export async function withBuildLock(action, {
  lock = defaultLockPath,
  shuttingDown = () => false,
  pollMilliseconds = 250,
  maxAge = 10 * 60_000,
  pidGrace = 30_000,
} = {}) {
  for (;;) {
    if (shuttingDown()) return false;
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stale = await staleLock(lock, { maxAge, pidGrace });
    if (stale !== undefined) {
      // Move the lock aside atomically; a waiter that loses this race gets ENOENT and retries. Another waiter may
      // have replaced the stale lock with its own since the check, so the inode decides: a live lock is put back.
      // This closes the race between two runs. With three or more runs contending for a crashed run's lock, or on a
      // file system that reuses inodes at once, one build can still overlap another; that build fails loudly.
      const taken = `${lock}.stale-${process.pid}-${Date.now()}`;
      try {
        await rename(lock, taken);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        continue;
      }
      if ((await stat(taken, { bigint: true })).ino === stale) await rm(taken, { recursive: true, force: true });
      else await rename(taken, lock).catch(() => rm(taken, { recursive: true, force: true }));
      continue;
    }
    await sleep(pollMilliseconds);
  }
  try {
    await writeFile(resolve(lock, 'pid'), String(process.pid));
    await action();
    return true;
  } finally {
    // Remove the lock only while it is ours; after a takeover (past maxAge) it belongs to another run.
    if (await readOwner(lock) === String(process.pid)) await rm(lock, { recursive: true, force: true });
  }
}
