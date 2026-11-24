import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = process.env.ACCOUNTING_E2E_PORT ?? '45879';
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
  throw new Error('ACCOUNTING_E2E_PORT must be a TCP port number between 1 and 65535.');
}
const baseURL = `http://127.0.0.1:${Number(port)}`;
const failurePort = Number(port) + 1;
if (failurePort > 65_535) throw new Error('ACCOUNTING_E2E_PORT must leave room for the failure server on the next port.');
const failureURL = `http://127.0.0.1:${failurePort}`;
// The failure specs also read from the normal server, so they need its address.
process.env.ACCOUNTING_E2E_MAIN_URL = baseURL;
const roundingSpec = '**/rounding.spec.ts';
const failureSpec = '**/core-failures.spec.ts';

export default defineConfig({
  testDir: './specs',
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  captureGitInfo: process.env.ACCOUNTING_EVIDENCE_EXPORT === '1' ? { commit: false, diff: false } : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    locale: 'ja-JP',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', testIgnore: [roundingSpec, failureSpec], use: { ...devices['Desktop Chrome'] } },
    { name: 'chromium-rounding', testMatch: roundingSpec, workers: 1, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'chromium-core-failures',
      testMatch: failureSpec,
      workers: 1,
      use: { ...devices['Desktop Chrome'], baseURL: failureURL },
    },
  ],
  webServer: [
    {
      command: 'node support/start-web.mjs',
      url: `${baseURL}/health`,
      cwd: import.meta.dirname,
      env: {
        ACCOUNTING_E2E_URL: baseURL,
        Logging__LogLevel__Default: 'Warning',
      },
      reuseExistingServer: false,
      timeout: 180_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // The same web host, wired to a Core that only fails and a 2 s Core timeout.
      command: 'node support/start-web.mjs',
      url: `${failureURL}/health`,
      cwd: import.meta.dirname,
      env: {
        ACCOUNTING_E2E_URL: failureURL,
        ACCOUNTING_CORE_BIN: resolve(import.meta.dirname, 'support/fake-core.mjs'),
        Accounting__CoreTimeoutSeconds: '2',
        Logging__LogLevel__Default: 'Warning',
      },
      reuseExistingServer: false,
      timeout: 180_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
