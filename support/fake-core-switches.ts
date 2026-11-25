import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The failure web host's directory (env FAKE_CORE_SWITCHES). A file named `reject-<operation>` there makes the fake
// Core (support/fake-core.mjs) reject every request of that operation on that host, and `web.log` holds the host's
// output.

// For playwright.config.ts. Playwright loads the config in the main process and again in every worker; only the
// main process, which has no directory yet, creates a fresh one and removes it when the run ends. The workers
// inherit the variable. A directory set from outside is created if missing and never removed.
export function failureDirectory(): string {
  if (!process.env.FAKE_CORE_SWITCHES) {
    const directory = mkdtempSync(join(tmpdir(), 'accounting-e2e-fake-core-'));
    process.env.FAKE_CORE_SWITCHES = directory;
    process.on('exit', () => {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        // Best effort: on Windows a host that outlives the run can still hold web.log open.
      }
    });
  }
  mkdirSync(process.env.FAKE_CORE_SWITCHES, { recursive: true });
  return process.env.FAKE_CORE_SWITCHES;
}

function currentDirectory(): string {
  const directory = process.env.FAKE_CORE_SWITCHES;
  if (!directory) throw new Error('FAKE_CORE_SWITCHES is not set; run through playwright.config.ts.');
  return directory;
}

const switchName = /^reject-[A-Za-z][A-Za-z0-9]*$/;

// Runs the action while the fake Core rejects `operation` (with `code` as the first line of the switch file, if given),
// and switches it off again. A test that times out inside the action relies on clearSwitches in afterEach instead.
export async function withRejected<T>(operation: string, action: () => Promise<T>, code = ''): Promise<T> {
  const name = `reject-${operation}`;
  if (!switchName.test(name)) throw new Error(`Invalid operation name: ${operation}`);
  const file = join(currentDirectory(), name);
  writeFileSync(file, code);
  try {
    return await action();
  } finally {
    rmSync(file, { force: true });
  }
}

// Removes every switch. Playwright runs afterEach hooks even after a test timeout.
export function clearSwitches(): void {
  const directory = currentDirectory();
  for (const name of readdirSync(directory)) if (switchName.test(name)) rmSync(join(directory, name), { force: true });
}

export function failureHostLog(directory = currentDirectory()): string {
  return join(directory, 'web.log');
}

// The failure host's output so far ('' before it has written any).
export function readFailureHostLog(): string {
  try {
    return readFileSync(failureHostLog(), 'utf8');
  } catch {
    return '';
  }
}
