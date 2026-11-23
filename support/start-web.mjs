import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const coreDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-core');
const toolsDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-tools');
const coreExecutable = process.platform === 'win32' ? 'accounting-core.exe' : 'accounting-core';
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
    child.once('error', reject);
    child.once('close', (code, signal) => {
      activeChild = undefined;
      if (shutdownSignal || code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with ${signal ?? code}`));
      }
    });
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
const sandbox = await mkdtemp(resolve(tmpdir(), 'accounting-web-e2e-'));
try {
  if (!configuredCore) {
    try {
      accessSync(coreBinary, constants.X_OK);
    } catch {
      await run('lake', ['build', 'accounting-core'], { cwd: coreDirectory });
    }
  }
  if (!shutdownSignal) accessSync(coreBinary, constants.X_OK);

  const outputDirectory = resolve(sandbox, 'app');
  await run('dotnet', ['build', 'apps/AccountingWeb', '--output', outputDirectory], { cwd: toolsDirectory });
  await run(
    'dotnet',
    [resolve(outputDirectory, 'AccountingWeb.dll'), '--urls', process.env.ACCOUNTING_E2E_URL],
    {
      cwd: toolsDirectory,
      env: {
        ...process.env,
        ACCOUNTING_CORE_BIN: coreBinary,
        ACCOUNTING_SETTINGS_PATH: resolve(sandbox, 'rounding-settings.json'),
      },
    },
  );
} finally {
  await rm(sandbox, { recursive: true, force: true });
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
