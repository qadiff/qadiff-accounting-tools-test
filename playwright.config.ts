import { defineConfig, devices } from '@playwright/test';

const port = process.env.ACCOUNTING_E2E_PORT ?? '45879';
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
  throw new Error('ACCOUNTING_E2E_PORT must be a TCP port number between 1 and 65535.');
}
const baseURL = `http://127.0.0.1:${Number(port)}`;
const roundingSpec = '**/rounding.spec.ts';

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
    { name: 'chromium', testIgnore: roundingSpec, use: { ...devices['Desktop Chrome'] } },
    { name: 'chromium-rounding', testMatch: roundingSpec, workers: 1, use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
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
});
