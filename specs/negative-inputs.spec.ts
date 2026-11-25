import { expect, test } from '@playwright/test';
import { postAllowance, postJournal, postRate, postRegister } from '../support/requests.js';

// How the app rejects negative numbers typed by a learner. Requests carry no culture cookie, so the host reads ja-JP.
const amountMessage = '金額は1円以上の整数を18桁以内で入力してください。';

test('仕訳の金額に負の数・0・小数を入力するとINVALID_AMOUNTで拒否する', async ({ request }) => {
  for (const amount of ['-120000', '−120000', '－１２００００', '0', '120000.5']) {
    await test.step(`金額 ${amount}`, async () => {
      const response = await postJournal(request, '/api/calculate', amount);
      expect(response.status()).toBe(400);
      expect(await response.json()).toEqual({ code: 'INVALID_AMOUNT', message: amountMessage, entryId: 'sale' });
    });
  }
  await test.step('対照: 120,000は受理する', async () => {
    const response = await postJournal(request, '/api/calculate', '120,000');
    expect(response.status(), await response.text()).toBe(200);
  });
});

test('仕訳の貸方に負の数を入力すると未完成と表示し、計算でエラーを示す', async ({ page }) => {
  await page.goto('/');
  const entry = page.getByTestId('entry-0');
  const totals = page.waitForRequest(request =>
    new URL(request.url()).pathname === '/api/journal/totals' && request.method() === 'POST' &&
    request.postData()?.includes('"-120000"') === true);
  await entry.getByTestId('amount-1').fill('-120000');
  const body = (await totals).postDataJSON();
  expect(body.entries[0].lines[1].amount).toBe('-120000');
  const balance = entry.locator('.entry-balance');
  await expect(balance).toHaveText('科目と金額を確認してください');
  await expect(balance).toHaveAttribute('data-state', 'incomplete');

  const [response] = await Promise.all([
    page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST'),
    page.getByTestId('calculate').click(),
  ]);
  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ code: 'INVALID_AMOUNT', entryId: 'sale' });
  await expect(page.getByTestId('calculation-error')).toBeVisible();
  await expect(page.getByTestId('calculation-error')).toContainText(amountMessage);
  await expect(entry).toHaveAttribute('aria-invalid', 'true');
});

test('合計の途中計算は負の金額の仕訳を未完成として返す', async ({ request }) => {
  const response = await postJournal(request, '/api/journal/totals', '-120000');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ totals: [], incomplete: ['sale'] });
});

const day = '2026-04-01';
const registerCases: { name: string; register: string; events: object[]; eventId: string; message: string }[] = [];
const reject = (name: string, register: string, events: object[], eventId: string, message: string) =>
  registerCases.push({ name, register, events, eventId, message });
const positive = (what: string) => `${what}は0より大きい値を入力してください。`;
const quantity = '数量は0より大きい値を入力してください。';
const asset = { item: 'M', date: day };
const acquire = { ...asset, id: 'e', kind: 'acquire', amount: '1000', residual: '0', life: 5 };
const opening = { ...asset, id: 'e', kind: 'opening', amount: '1000', residual: '0', life: 5, accumulated: '0', periods: 0 };
const stock = { item: 'A', date: day };
const bought = { ...stock, id: 'o', kind: 'opening', quantity: '5', amount: '500' };

reject('売掛金 請求の金額', 'receivables',
  [{ id: 'e', date: day, kind: 'invoice', item: 'X-1', party: 'A社', amount: '-100' }], 'e', positive('金額'));
reject('買掛金 支払の金額', 'payables', [
  { id: 'o', date: day, kind: 'opening', item: 'X-1', party: 'S', amount: '100' },
  { id: 'e', date: day, kind: 'payment', item: 'X-1', party: 'S', amount: '-1', offset: 'bank' },
], 'e', positive('金額'));
reject('在庫 受入の数量', 'inventory', [{ ...stock, id: 'e', kind: 'receipt', quantity: '-1', amount: '100' }], 'e', quantity);
reject('在庫 受入の受入原価', 'inventory', [{ ...stock, id: 'e', kind: 'receipt', quantity: '1', amount: '-100' }], 'e',
  '受入原価は0以上を入力してください。');
reject('在庫 払出の数量', 'inventory', [bought, { ...stock, id: 'e', kind: 'issue', quantity: '-1' }], 'e', quantity);
reject('固定資産 取得の取得原価', 'assets', [{ ...acquire, amount: '-1000' }], 'e', positive('取得原価'));
reject('固定資産 取得の残存価額', 'assets', [{ ...acquire, residual: '-1' }], 'e', '残存価額は0以上を入力してください。');
reject('固定資産 取得の耐用期間数', 'assets', [{ ...acquire, life: -5 }], 'e', '耐用期間数は1〜1200の整数を入力してください。');
reject('固定資産 期首の償却累計額', 'assets', [{ ...opening, accumulated: '-1' }], 'e', '期首の償却累計額は0以上を入力してください。');
reject('固定資産 期首の償却済期間数', 'assets', [{ ...opening, periods: -1 }], 'e', '期首までに償却した期間数は0〜1200の整数を入力してください。');
reject('固定資産 償却の期間数', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'depreciate', periods: -1 }], 'e',
  '今回の償却期間数は1〜1200の整数を入力してください。');
reject('固定資産 除却の売却代金', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'dispose', proceeds: '-1' }], 'e',
  '売却代金は0以上を入力してください。');
reject('固定資産 除却の取得原価', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'dispose', amount: '-1', proceeds: '0' }], 'e',
  positive('除却する取得原価'));

test('台帳APIはCoreの負の値の拒否を台帳ごとの日本語メッセージで返す', async ({ request }) => {
  for (const { name, register, events, eventId, message } of registerCases) {
    await test.step(name, async () => {
      const response = await postRegister(request, { register, method: register === 'inventory' ? 'fifo' : undefined, unit: 'JPY', scale: 0, events });
      expect(response.status(), await response.text()).toBe(400);
      expect(await response.json()).toEqual({ code: 'INVALID_REGISTER', message, eventId });
    });
  }
});

test('総勘定元帳の残高は貸方を負の数で受け取る', async ({ request }) => {
  const events = [{ id: 'op', date: day, kind: 'opening', item: 'A', party: 'S', amount: '100' }];
  for (const [typed, stored, matches] of [['-100', '-100', true], ['−100', '-100', true], ['−10,000', '-10000', false]] as const) {
    await test.step(`貸方残高 ${typed}`, async () => {
      const response = await postRegister(request, { register: 'payables', unit: 'JPY', scale: 0, events, generalLedger: { 'accounts-payable': typed } });
      expect(response.status(), await response.text()).toBe(200);
      expect((await response.json()).reconciliation[0]).toMatchObject({ externalGl: stored, externalMatches: matches });
    });
  }
});

test('貸倒引当金の見積率が負の数、または売掛金が貸方残高だと拒否する', async ({ request }) => {
  await test.step('見積率 -5', async () => {
    const response = await postAllowance(request, [], '-5');
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ code: 'INVALID_ALLOWANCE_RATE', message: '見積率は0〜100％の数値で入力してください。' });
  });
  await test.step('売掛金が貸方残高', async () => {
    // The opening receivable is 100,000; crediting 500,000 leaves it 400,000 on the credit side.
    const entry = { id: 'over-collect', memo: '', lines: [
      { account: 'cash', side: 'debit', amount: '500000', activity: 'operating' },
      { account: 'ar', side: 'credit', amount: '500000' },
    ] };
    const response = await postAllowance(request, [entry], '2.5');
    expect(response.status(), await response.text()).toBe(400);
    expect(await response.json()).toEqual({
      code: 'INVALID_ALLOWANCE_BALANCE', message: '売掛金の借方残高と貸倒引当金の貸方残高を確認してください。',
    });
  });
});

test('利率計算は負の百分率を受け付け、負の結果を返す', async ({ request }) => {
  const response = await postRate(request, { amounts: ['123.4565'], percentage: '-10' });
  expect(response.status(), await response.text()).toBe(200);
  expect((await response.json()).result.amount).toMatch(/^-/);
});
