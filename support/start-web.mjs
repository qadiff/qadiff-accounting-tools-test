import { spawn } from 'node:child_process';
import { accessSync, constants, createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { withBuildLock } from './build-lock.mjs';

const coreDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-core');
const toolsDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-tools');
const coreExecutable = process.platform === 'win32' ? 'accounting-core.exe' : 'accounting-core';
// elan's default location, for shells that do not have ~/.elan/bin on PATH.
const elanLake = resolve(homedir(), '.elan/bin', process.platform === 'win32' ? 'lake.exe' : 'lake');
const lake = process.env.LAKE ?? (existsSync(elanLake) ? elanLake : 'lake');
const configuredCore = process.env.ACCOUNTING_CORE_BIN;
const coreBinary = configuredCore
  ? resolve(configuredCore)
  : resolve(coreDirectory, '.lake/build/bin', coreExecutable);
let activeChild;
let shutdownSignal;

function stop(signal) {
  shutdownSignal = signal;
  activeChild?.kill(signal);
}

// With `logFile`, the child's output also goes to that file, so specs can read the host's log.
async function run(command, args, options, logFile) {
  if (shutdownSignal) return;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: logFile ? ['inherit', 'pipe', 'pipe'] : 'inherit', ...options });
    if (logFile) {
      // Losing the copy, or Playwright closing its pipe first during shutdown, must not stop this script before it
      // cleans up; a lost copy is reported once.
      const log = createWriteStream(logFile, { flags: 'a' })
        .on('error', error => console.error(`start-web: cannot copy the host output to ${logFile}: ${error.message}`));
      for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        to.on('error', () => {});
        from.on('data', chunk => {
          to.write(chunk);
          if (!log.destroyed) log.write(chunk);
        });
      }
      child.once('close', () => log.end());
    }
    activeChild = child;
    let childError;
    child.on('error', error => { childError ??= error; });
    child.once('close', (code, signal) => {
      activeChild = undefined;
      if (shutdownSignal || (!childError && code === 0)) {
        resolve();
      } else {
        reject(childError ?? new Error(`${command} exited with ${signal ?? code}`));
      }
    });
  });
}

async function startServer() {
  const sandbox = await mkdtemp(resolve(tmpdir(), 'accounting-web-e2e-'));
  try {
    if (!configuredCore) {
      try {
        accessSync(coreBinary, constants.X_OK);
      } catch {
        await run(lake, ['build', 'accounting-core'], { cwd: coreDirectory });
      }
    }
    if (shutdownSignal) return;
    accessSync(coreBinary, constants.X_OK);

    const options = {
      cwd: toolsDirectory,
      env: {
        ...process.env,
        ACCOUNTING_CORE_BIN: coreBinary,
        ACCOUNTING_SETTINGS_PATH: resolve(sandbox, 'rounding-settings.json'),
      },
    };
    const outputDirectory = resolve(sandbox, 'app');
    await withBuildLock(
      () => run('dotnet', ['build', 'apps/AccountingWeb', '--output', outputDirectory], { cwd: toolsDirectory }),
      { shuttingDown: () => Boolean(shutdownSignal) });
    await run('dotnet', [resolve(outputDirectory, 'AccountingWeb.dll'), '--urls', process.env.ACCOUNTING_E2E_URL], options,
      process.env.ACCOUNTING_E2E_LOG);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  await startServer();
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
