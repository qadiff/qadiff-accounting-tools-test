import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';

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

async function run(command, args, options) {
  if (shutdownSignal) return;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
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

// Two web servers can start together; their builds share the project's obj directory, so one builds at a time.
async function withBuildLock(action) {
  const lock = resolve(tmpdir(), 'accounting-web-e2e-build.lock');
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const age = await stat(lock).then(info => Date.now() - info.mtimeMs, () => 0);
      if (age > 10 * 60_000) await rm(lock, { recursive: true, force: true });
      else await new Promise(resolve => setTimeout(resolve, 250));
      if (shutdownSignal) return;
    }
  }
  try {
    await action();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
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
    await withBuildLock(() => run('dotnet', ['build', 'apps/AccountingWeb', '--output', outputDirectory], { cwd: toolsDirectory }));
    await run('dotnet', [resolve(outputDirectory, 'AccountingWeb.dll'), '--urls', process.env.ACCOUNTING_E2E_URL], options);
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
