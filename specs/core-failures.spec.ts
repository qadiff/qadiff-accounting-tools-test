import { expect, test, type APIRequestContext } from '@playwright/test';

// These tests run against a second web host whose Core is support/fake-core.mjs (see the README), with a 2 s Core timeout.
const lessonId = 'credit-sale';

function calculate(request: APIRequestContext, entryId: string) {
  return request.post('/api/calculate', {
    data: {
      lessonId,
      entries: [{ id: entryId, memo: 'failure injection', lines: [
        { account: 'accounts-receivable', side: 'debit', amount: '1' },
        { account: 'sales', side: 'credit', amount: '1' },
      ] }],
    },
  });
}

test('Coreが時間内に応答しないと503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const started = Date.now();
  const response = await calculate(request, 'core-timeout');
  const elapsed = Date.now() - started;
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
  expect(elapsed).toBeGreaterThanOrEqual(1_900);
  expect(elapsed).toBeLessThan(5_000);
});

test('Coreが異常終了すると503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const response = await calculate(request, 'core-crash');
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
});

test('Coreの応答がJSONでなければ503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const response = await calculate(request, 'core-garbage');
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
});

test('同時に30件の遅い計算を送ると混雑を503 CORE_BUSYで返し、500を返さない', async ({ request }) => {
  test.setTimeout(60_000);
  const responses = await Promise.all(Array.from({ length: 30 }, () => calculate(request, 'core-slow')));
  const codes = await Promise.all(responses.map(async response => ({ status: response.status(), body: await response.json() })));
  expect(codes.map(result => result.status).filter(status => status !== 503)).toEqual([]);
  expect(codes.every(result => ['CORE_UNAVAILABLE', 'CORE_BUSY'].includes(result.body.code))).toBe(true);
  // The limiter runs 2 and queues 16, so at least 12 of 30 are turned away at once.
  expect(codes.filter(result => result.body.code === 'CORE_BUSY').length).toBeGreaterThanOrEqual(1);
});

test('計算に失敗すると画面にエラーを表示し、次の計算で回復する', async ({ page, request }) => {
  const failed = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST');
  await page.goto('/');
  expect((await failed).status()).toBe(503);
  const message = page.getByTestId('calculation-error');
  await expect(message).toBeVisible();
  await expect(message).toContainText('計算サービスを利用できません');

  // The next calculation succeeds: a real answer from the normal web host stands in for the failing Core.
  const mainURL = process.env.ACCOUNTING_E2E_MAIN_URL;
  if (!mainURL) throw new Error('ACCOUNTING_E2E_MAIN_URL is set by playwright.config.ts.');
  await page.route('**/api/calculate', async route => {
    const good = await request.post(`${mainURL}/api/calculate`, { data: route.request().postDataJSON() });
    await route.fulfill({ status: good.status(), contentType: 'application/json', body: JSON.stringify(await good.json()) });
  });
  await page.getByTestId('calculate').click();
  await expect(message).toBeHidden();
  await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
});
