import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { clickForResponse } from '../support/requests.js';

const settingsPath = '/api/settings/rounding';
const defaults = { mode: 'halfAwayFromZero', scale: 4, basis: 'total' };

async function saveRounding(page: Page, settings: typeof defaults) {
  await page.getByTestId('rounding-mode').selectOption(settings.mode);
  await page.getByTestId('rounding-scale').fill(String(settings.scale));
  await page.getByTestId('rounding-basis').selectOption(settings.basis);
  const saved = await clickForResponse(page.getByTestId('save-rounding'), 'PUT', settingsPath);
  expect(saved.ok()).toBe(true);
  const updated: typeof defaults & { revision: number } = await saved.json();
  expect(updated).toMatchObject(settings);
  await expect(page.getByTestId('settings-status')).toHaveText('設定を保存しました。');
  return updated.revision;
}

async function calculateRate(page: Page, amounts: string[], percentage: string, expected: string) {
  await page.getByTestId('rate-amounts').fill(amounts.join('\n'));
  await page.getByTestId('rate-percentage').fill(percentage);
  await page.getByTestId('calculate-rate').click();
  await expect(page.getByTestId('rate-detail')).toBeVisible();
  await expect(page.getByTestId('rate-result')).toHaveText(expected);
}

async function checkRateAnswer(page: Page, answer: string, expected: string, correct: boolean) {
  await page.getByTestId('rate-answer').fill(answer);
  await page.getByTestId('check-rate-answer').click();
  const feedback = page.getByTestId('rate-answer-result');
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveAttribute('data-correct', String(correct));
  await expect(page.getByTestId('rate-expected')).toHaveText(expected);
}

test('既定の丸め設定で割合を計算し、誤答を訂正できる', async ({ page, request }) => {
  const settings = await request.get(settingsPath);
  await expect(settings).toBeOK();
  expect(await settings.json()).toMatchObject(defaults);

  await page.goto('/');
  await page.locator('a[href="/rates.html"], a[href="rates.html"]').first().click();
  await expect(page.getByTestId('rate-settings')).toBeVisible();

  // 12320 × 0.0212345 = 261.60904. The fifth decimal digit is 4.
  await calculateRate(page, ['12320'], '2.12345', '261.6090');
  const detail = page.getByTestId('rate-detail');
  await detail.getByText('率と丸めの内訳').click();
  await expect(detail.getByText('261.60904', { exact: true })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-rate').click(),
  ]);
  const record = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(record).toMatchObject({
    amounts: ['12320'], percentage: '2.12345',
    settings: { ...defaults, revision: expect.any(Number) },
    result: { amount: '2616090', scale: 4 },
    steps: [{
      input: { amount: '12320', sourceScale: 0, numerator: '212345', denominator: '10000000' },
      result: { amount: '2616090', scale: 4, exactNumerator: '2616090400', exactDenominator: '10000000' },
    }],
  });
  // −123.4565 × 0.1 = −12.34565. The tie rounds away from zero.
  await calculateRate(page, ['-123.4565'], '10', '-12.3457');

  await page.getByTestId('rate-exercise').selectOption('card-fee');
  await checkRateAnswer(page, '261.6091', '261.6090', false);
  await checkRateAnswer(page, '261.6090', '261.6090', true);
});

test('保存した丸め設定を別のブラウザーセッションと採点に反映する', async ({ page, browser, baseURL, request }) => {
  await page.goto('/');
  await page.locator('a[href="/settings.html"], a[href="settings.html"]').first().click();
  await expect(page.getByTestId('rounding-mode')).toHaveValue(defaults.mode);
  await expect(page.getByTestId('rounding-scale')).toHaveValue(String(defaults.scale));
  await expect(page.getByTestId('rounding-basis')).toHaveValue(defaults.basis);

  const anotherSession = await browser.newContext({ baseURL });
  try {
    // At scale zero, rounding 12.3 twice gives 24 while rounding 24.6 once gives 25.
    const lineRevision = await saveRounding(page, { ...defaults, scale: 0, basis: 'line' });
    const rates = await anotherSession.newPage();
    await rates.goto('/rates.html');
    await calculateRate(rates, ['123', '123'], '10', '24');
    await rates.getByTestId('rate-exercise').selectOption('two-lines');
    await checkRateAnswer(rates, '24', '24', true);

    const totalRevision = await saveRounding(page, { ...defaults, scale: 0 });
    const stale = await clickForResponse(rates.getByTestId('check-rate-answer'), 'POST', '/api/rates/exercises/two-lines/check');
    expect(stale.request().postDataJSON()).toEqual({ answer: '24', revision: lineRevision });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'SETTINGS_CHANGED' });
    await expect(rates.getByText('丸め設定が変更されました。最新の設定で解き直してください。', { exact: true })).toBeVisible();
    await expect(rates.getByTestId('rate-result')).toBeHidden();
    await expect(rates.getByTestId('download-rate')).toBeHidden();
    await expect(rates.getByTestId('rate-answer-result')).toBeHidden();
    await expect(rates.getByTestId('rate-answer')).toHaveValue('');
    await checkRateAnswer(rates, '25', '25', true);
    await calculateRate(rates, ['123', '123'], '10', '25');
    const [download] = await Promise.all([
      rates.waitForEvent('download'),
      rates.getByTestId('download-rate').click(),
    ]);
    expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toMatchObject({
      settings: { basis: 'total', revision: totalRevision },
      result: { amount: '25', scale: 0 },
    });
    await rates.reload();

    // 124.9995 × 0.1 = 12.49995. Direct rounding gives 12. Rounding through 12.5000 would give 13.
    await calculateRate(rates, ['124.9995'], '10', '12');
    await rates.getByTestId('rate-exercise').selectOption('single-round');
    await checkRateAnswer(rates, '13', '12', false);
    await checkRateAnswer(rates, '12', '12', true);

    // Ceiling moves the negative tie toward positive infinity.
    await saveRounding(page, { ...defaults, mode: 'ceiling' });
    await rates.reload();
    await calculateRate(rates, ['-123.4565'], '10', '-12.3456');
    await rates.getByTestId('rate-exercise').selectOption('negative-adjustment');
    await checkRateAnswer(rates, '-12.3456', '-12.3456', true);

    const directedCases = [
      { mode: 'floor', positive: '12.3456', negative: '-12.3457' },
      { mode: 'towardZero', positive: '12.3456', negative: '-12.3456' },
      { mode: 'awayFromZero', positive: '12.3457', negative: '-12.3457' },
    ];
    for (const { mode, positive, negative } of directedCases) {
      await saveRounding(page, { ...defaults, mode });
      await calculateRate(rates, ['123.4565'], '10', positive);
      await calculateRate(rates, ['-123.4565'], '10', negative);
    }

    await saveRounding(page, { ...defaults, scale: 18 });
    await rates.reload();
    await calculateRate(rates, ['1.000000000000000001'], '100', '1.000000000000000001');
  } finally {
    const [restore] = await Promise.all([
      request.put(settingsPath, { data: defaults }),
      anotherSession.close(),
    ]);
    await expect(restore).toBeOK();
  }
});

test('設定を読み直した後に届く旧版の計算結果は表示しない', async ({ page, request }) => {
  const oldCalculation = Promise.withResolvers<APIResponse>();
  const releaseCalculation = Promise.withResolvers<void>();
  await page.route('**/api/rates/calculate', async route => {
    const response = await route.fetch();
    oldCalculation.resolve(response);
    await releaseCalculation.promise;
    await route.fulfill({ response });
  }, { times: 1 });

  try {
    await expect(await request.put(settingsPath, { data: { ...defaults, scale: 0, basis: 'line' } })).toBeOK();
    await page.goto('/rates.html');
    await page.getByTestId('rate-amounts').fill('123\n123');
    await page.getByTestId('rate-percentage').fill('10');
    await page.getByTestId('calculate-rate').click();
    const oldResponse = await oldCalculation.promise;
    await expect(oldResponse).toBeOK();
    expect(await oldResponse.json()).toMatchObject({
      settings: { basis: 'line' },
      result: { amount: '24', scale: 0 },
    });

    await expect(await request.put(settingsPath, { data: { ...defaults, scale: 0 } })).toBeOK();
    await page.getByTestId('rate-exercise').selectOption('two-lines');
    await page.getByTestId('rate-answer').fill('24');
    const stale = await clickForResponse(page.getByTestId('check-rate-answer'), 'POST', '/api/rates/exercises/two-lines/check');
    expect(stale.status()).toBe(409);
    await expect(page.getByTestId('rate-settings')).toContainText('合計後');
    await checkRateAnswer(page, '25', '25', true);

    releaseCalculation.resolve();
    await expect(page.getByTestId('calculate-rate')).toBeEnabled();
    await expect(page.getByTestId('rate-settings')).toContainText('合計後');
    await expect(page.getByTestId('rate-expected')).toBeVisible();
    await expect(page.getByTestId('rate-result')).toBeHidden();
    await expect(page.getByTestId('download-rate')).toBeHidden();
    await calculateRate(page, ['123', '123'], '10', '25');
  } finally {
    releaseCalculation.resolve();
    await expect(await request.put(settingsPath, { data: defaults })).toBeOK();
  }
});

test('設定APIは範囲外の精度と未対応の丸め方法を拒否する', async ({ request }) => {
  const before = await request.get(settingsPath);
  await expect(before).toBeOK();
  const previous = await before.json();
  const same = { mode: previous.mode, scale: previous.scale, basis: previous.basis };
  const unchanged = await request.put(settingsPath, { data: same });
  await expect(unchanged).toBeOK();
  expect(await unchanged.json()).toEqual(previous);
  const invalidSettings = [
    { update: { scale: -1 }, code: 'INVALID_ROUNDING_SETTINGS' },
    { update: { scale: 19 }, code: 'INVALID_ROUNDING_SETTINGS' },
    { update: { mode: 'unknown' }, code: 'INVALID_JSON' },
    { update: { mode: 'ceiling, towardZero' }, code: 'INVALID_JSON' },
    { update: { mode: 'HalfAwayFromZero' }, code: 'INVALID_JSON' },
    { update: { mode: ' halfAwayFromZero ' }, code: 'INVALID_JSON' },
    { update: { mode: '4' }, code: 'INVALID_JSON' },
    { update: { mode: 4 }, code: 'INVALID_JSON' },
    { update: { basis: 'unknown' }, code: 'INVALID_ROUNDING_SETTINGS' },
  ];
  for (const { update, code } of invalidSettings) {
    const response = await request.put(settingsPath, { data: { ...same, ...update } });
    expect(response.status(), await response.text()).toBe(400);
    expect(await response.json()).toMatchObject({ code });
  }
  const after = await request.get(settingsPath);
  await expect(after).toBeOK();
  expect(await after.json()).toEqual(previous);
});

test('大きな金額の割合を合計基準と明細基準の両方でCoreが計算する', async ({ request }) => {
  // Two 100-digit amounts at 50 %. Every line is exact, so both bases give 1.5 × 10^99 at the default scale 4.
  const amounts = ['1' + '0'.repeat(99), '2' + '0'.repeat(99)];
  const expected = { amount: '15' + '0'.repeat(102), scale: 4 };
  const total = await request.post('/api/rates/calculate', { data: { amounts, percentage: '50' } });
  expect(total.status()).toBe(200);
  expect((await total.json()).result).toEqual(expected);
  try {
    await expect(await request.put(settingsPath, { data: { ...defaults, basis: 'line' } })).toBeOK();
    const line = await request.post('/api/rates/calculate', { data: { amounts, percentage: '50' } });
    expect(line.status()).toBe(200);
    const result = await line.json();
    expect(result.steps).toHaveLength(2);
    expect(result.result).toEqual(expected);
  } finally {
    await expect(await request.put(settingsPath, { data: defaults })).toBeOK();
  }
});

test('設定APIは自分以外のホスト名を名乗る要求からの変更を拒否する', async ({ baseURL, request }) => {
  // A page that rebinds its own domain to 127.0.0.1 arrives from loopback but sends its own Host header.
  const before = await (await request.get(settingsPath)).json();
  const url = new URL(settingsPath, baseURL);
  const body = JSON.stringify({ mode: 'floor', scale: 2, basis: 'line' });
  const reply = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const put = httpRequest(url, {
      method: 'PUT',
      headers: { Host: `rebound.example:${url.port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text }));
    });
    put.on('error', reject);
    put.end(body);
  });
  try {
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.text)).toMatchObject({ code: 'SETTINGS_LOCAL_ONLY' });
    expect(await (await request.get(settingsPath)).json()).toEqual(before);
  } finally {
    // If the check ever regresses, the later tests in this project still start from the defaults.
    await expect(await request.put(settingsPath, { data: defaults })).toBeOK();
  }
});
