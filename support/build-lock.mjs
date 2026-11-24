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

// A lock is stale when its owner is gone, or when it is old enough that the PID may have been reused.
async function isStale(lock, { maxAge, pidGrace }) {
  const age = await stat(lock).then(info => Date.now() - info.mtimeMs, () => undefined);
  if (age === undefined) return false; // Released meanwhile; the next mkdir will tell.
  if (age > maxAge) return true;
  const pid = Number.parseInt(await readFile(resolve(lock, 'pid'), 'utf8').catch(() => ''), 10);
  if (!Number.isInteger(pid) || pid <= 0) return age > pidGrace; // Between mkdir and the PID write.
  return !isRunning(pid);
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
    if (await isStale(lock, { maxAge, pidGrace })) {
      // Renaming is atomic: only one waiter wins; the others get ENOENT and simply retry.
      const taken = `${lock}.stale-${process.pid}-${Date.now()}`;
      try {
        await rename(lock, taken);
        await rm(taken, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      continue;
    }
    await sleep(pollMilliseconds);
  }
  try {
    await writeFile(resolve(lock, 'pid'), String(process.pid));
    await action();
    return true;
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
