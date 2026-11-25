import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The directory of the failure web host (env FAKE_CORE_SWITCHES). A file named `reject-<operation>` there makes the
// fake Core (support/fake-core.mjs) reject every request of that operation, and `web.log` holds the host's output.
export function switchDirectory(failurePort: number): string {
  return join(tmpdir(), `accounting-e2e-fake-core-${failurePort}`);
}

// Creates the directory if needed and removes switches left behind by an earlier run.
export function resetSwitchDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(directory)) rmSync(join(directory, name), { force: true, recursive: true });
}

// The config sets FAKE_CORE_SWITCHES in the test process too, so the spec and the web server agree on the directory.
function currentDirectory(): string {
  const directory = process.env.FAKE_CORE_SWITCHES;
  if (!directory) throw new Error('FAKE_CORE_SWITCHES is not set; run through playwright.config.ts.');
  return directory;
}

// Runs the action while the fake Core rejects `operation` (with `code` as the first line of the switch file, if given),
// and always switches it off again.
export async function withRejected<T>(operation: string, action: () => Promise<T>, code = ''): Promise<T> {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(operation)) throw new Error(`Invalid operation name: ${operation}`);
  const file = join(currentDirectory(), `reject-${operation}`);
  writeFileSync(file, code);
  try {
    return await action();
  } finally {
    rmSync(file, { force: true });
  }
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
