import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { resolve } from 'node:path';

const coreDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-core');
const toolsDirectory = resolve(import.meta.dirname, '../../qadiff-accounting-tools');
const coreExecutable = process.platform === 'win32' ? 'accounting-core.exe' : 'accounting-core';
const configuredCore = process.env.ACCOUNTING_CORE_BIN;
const coreBinary = configuredCore
  ? resolve(configuredCore)
  : resolve(coreDirectory, '.lake/build/bin', coreExecutable);

async function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with ${signal ?? code}`));
      }
    });
  });
}

if (!configuredCore) {
  try {
    accessSync(coreBinary, constants.X_OK);
  } catch {
    await run('lake', ['build', 'accounting-core'], { cwd: coreDirectory });
  }
}
accessSync(coreBinary, constants.X_OK);

await run(
  'dotnet',
  ['run', '--project', 'apps/AccountingWeb', '--no-launch-profile', '--', '--urls', process.env.ACCOUNTING_E2E_URL],
  { cwd: toolsDirectory, env: { ...process.env, ACCOUNTING_CORE_BIN: coreBinary } },
);
