import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import { clearSwitches, readFailureHostLog, withRejected } from '../support/fake-core-switches.js';
import { waitForResponse } from '../support/requests.js';

// These tests run against a second web host whose Core is support/fake-core.mjs (see the README), with a 2 s Core timeout.
// They run in declaration order in one worker even with --fully-parallel, because the lesson-data tests need this
// host's first request for their lessons. Switches are cleared before the file and after every test, including one
// that timed out.
test.describe.configure({ mode: 'default' });
test.beforeAll(clearSwitches);
test.afterEach(clearSwitches);

const lessonId = 'credit-sale';

function calculate(request: APIRequestContext, entryId: string, headers?: Record<string, string>) {
  return request.post('/api/calculate', {
    headers,
    data: {
      lessonId,
      entries: [{ id: entryId, memo: 'failure injection', lines: [
        { account: 'accounts-receivable', side: 'debit', amount: '1' },
        { account: 'sales', side: 'credit', amount: '1' },
      ] }],
    },
  });
}

// A balanced entry with an ordinary id reaches the real Core, which shows the host recovered and freed its limiter permits.
async function expectHostRecovered(request: APIRequestContext) {
  const response = await calculate(request, 'ordinary-entry');
  expect(response.status()).toBe(200);
}

test('Coreが入力を理由なしで拒否すると422 CORE_REJECTEDを返し、coreCodeはUNKNOWNで詳細を含めない', async ({ request }) => {
  const response = await calculate(request, 'core-reject-uncoded');
  expect(response.status()).toBe(422);
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ code: 'CORE_REJECTED', coreCode: 'UNKNOWN' });
  expect(text).not.toContain('rejected without a code');
  await expectHostRecovered(request);
});

test('Coreが符号付きで入力を拒否すると422 CORE_REJECTEDにそのcoreCodeだけを返す', async ({ request }) => {
  const response = await calculate(request, 'core-reject-coded');
  expect(response.status()).toBe(422);
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({ code: 'CORE_REJECTED', coreCode: 'SIMULATED_CODE' });
  expect(text).not.toContain('secret detail');
  await expectHostRecovered(request);
});

test('Coreの拒否と障害もMessage-Languageの言語で返し、codeとcoreCodeは変わらない', async ({ request }) => {
  const english = { 'Message-Language': 'en' };
  const rejected = await calculate(request, 'core-reject-coded', english);
  expect(rejected.status()).toBe(422);
  expect(await rejected.json()).toEqual({
    code: 'CORE_REJECTED', coreCode: 'SIMULATED_CODE', message: 'Core did not accept the input. Check what you entered.',
  });
  const crashed = await calculate(request, 'core-crash', english);
  expect(crashed.status()).toBe(503);
  expect(await crashed.json()).toEqual({
    code: 'CORE_UNAVAILABLE', message: 'The calculation service is unavailable. Try again later.',
  });
  await expectHostRecovered(request);
});

// Core rejecting the app's own lesson data is a defect of the lesson, not of the learner's input: 503, never 422,
// without Core's code or message in the response but with the message in the host's log, so the defect can be
// found. Both results are cached per lesson only after a success, so the same request must succeed once the switch
// is off; this host's first request for each of these lessons is the rejected one, so nothing is cached before it.
async function expectLessonDataRejected(operation: string, code: string, send: () => Promise<APIResponse>) {
  const logStart = readFailureHostLog().length;
  const responses = await withRejected(operation, () => Promise.all([send(), send()]), code);
  for (const rejected of responses) {
    expect(rejected.status(), 'the lesson must not be cached on this host yet').toBe(503);
    const text = await rejected.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ code: 'CORE_UNAVAILABLE' });
    expect(body).not.toHaveProperty('coreCode');
    expect(text).not.toContain(code);
    expect(text).not.toContain('simulated rejection');
  }
  await expect.poll(() => readFailureHostLog().slice(logStart))
    .toContain(`Accounting Core rejected lesson data: ${code}:simulated rejection`);
}

async function recoverAndReadCache(operation: string, send: () => Promise<APIResponse>) {
  const recovered = await send();
  expect(recovered.status()).toBe(200);
  const result = await recovered.json();

  const cached = await withRejected(operation, send);
  expect(cached.status()).toBe(200);
  expect(await cached.json()).toEqual(result);
  return result;
}

test('損益分岐点の表をCoreが拒否すると503 CORE_UNAVAILABLEを返し、失敗を覚えずに次は200を返す', async ({ request }) => {
  const operation = 'calculateCostVolumeProfit';
  const send = () => request.get('/api/lessons/g2i-cvp-chart/break-even');
  await expectLessonDataRejected(operation, 'BREAK_EVEN_CHECK', send);

  expect((await recoverAndReadCache(operation, send)).rows).toHaveLength(401);
  await expectHostRecovered(request);
});

test('計算式の答えをCoreが拒否すると503 CORE_UNAVAILABLEを返し、失敗を覚えずに次は200を返す', async ({ request }) => {
  const operation = 'calculateExpressions';
  const data = { answers: { equity: '141000' } };
  const send = () => request.post('/api/lessons/g3-basic-equation/answers', { data });
  await expectLessonDataRejected(operation, 'FORMULA_CHECK', send);

  expect(await recoverAndReadCache(operation, send))
    .toMatchObject({ answers: [{ id: 'equity', correct: true, answer: '141000' }] });
  await expectHostRecovered(request);
});

test('Coreが時間内に応答しないと503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const started = Date.now();
  const response = await calculate(request, 'core-timeout');
  const elapsed = Date.now() - started;
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
  expect(elapsed).toBeGreaterThanOrEqual(1_900);
  expect(elapsed).toBeLessThan(10_000); // The fake sleeps 30 s, so any bound well below that shows the 2 s deadline.
  await expectHostRecovered(request);
});

test('Coreが異常終了すると503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const response = await calculate(request, 'core-crash');
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
  await expectHostRecovered(request);
});

test('Coreの応答がJSONでなければ503 CORE_UNAVAILABLEを返す', async ({ request }) => {
  const response = await calculate(request, 'core-garbage');
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'CORE_UNAVAILABLE' });
  await expectHostRecovered(request);
});

test('同時に30件の遅い計算を送ると混雑を503 CORE_BUSYで返し、500を返さない', async ({ request }) => {
  test.setTimeout(60_000);
  const responses = await Promise.all(Array.from({ length: 30 }, () => calculate(request, 'core-slow')));
  const codes = await Promise.all(responses.map(async response => ({ status: response.status(), body: await response.json() })));
  expect(codes.map(result => result.status).filter(status => status !== 503)).toEqual([]);
  expect(codes.every(result => ['CORE_UNAVAILABLE', 'CORE_BUSY'].includes(result.body.code))).toBe(true);
  // How many are turned away depends on arrival timing (the limiter runs 2 and queues 16), so require at least one.
  expect(codes.filter(result => result.body.code === 'CORE_BUSY').length).toBeGreaterThanOrEqual(1);
  await expectHostRecovered(request);
});

test('計算に失敗すると画面にエラーを表示し、次の計算で回復する', async ({ page }) => {
  // Tag only the first calculation as a crash; the next one is untouched and the fake forwards it to the real Core.
  await page.route('**/api/calculate', async route => {
    const body = route.request().postDataJSON();
    body.entries[0].id = `${body.entries[0].id}-core-crash`;
    await route.continue({ postData: JSON.stringify(body) });
  });
  const failed = waitForResponse(page, 'POST', '/api/calculate');
  await page.goto('/');
  expect((await failed).status()).toBe(503);
  await page.unroute('**/api/calculate');
  const message = page.getByTestId('calculation-error');
  await expect(message).toBeVisible();
  await expect(message).toContainText('計算サービスを利用できません');

  await page.getByTestId('calculate').click();
  await expect(message).toBeHidden();
  await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
});
