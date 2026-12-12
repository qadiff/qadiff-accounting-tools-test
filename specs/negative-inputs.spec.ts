import { expect, test } from '@playwright/test';
import { clickForResponse, postAllowance, postJournal, postRate, postRegister } from '../support/requests.js';
import { fillCreditSaleAmount } from '../support/journal.js';
import { badReceiptQuantity } from '../support/register-errors.js';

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
  await fillCreditSaleAmount(page, '-120000');
  const balance = entry.locator('.entry-balance');
  await expect(balance).toHaveText('科目と金額を確認してください');
  await expect(balance).toHaveAttribute('data-state', 'incomplete');

  const response = await clickForResponse(page.getByTestId('calculate'), 'POST', '/api/calculate');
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

test('仕訳APIは貸借と活動区分に指定された文字列だけを受け付ける', async ({ request }) => {
  const cash = { account: 'cash', side: 'debit', amount: '120000', activity: 'operating' };
  const sale = { account: 'sales', side: 'credit', amount: '120000', activity: null };
  const calculate = (lines: object[]) => request.post('/api/calculate', {
    data: { lessonId: 'credit-sale', entries: [{ id: 'sale', memo: '', lines }] },
  });
  await expect(await calculate([cash, sale])).toBeOK();
  for (const side of ['debit,credit', 'Credit', ' credit ', '1', 1, null]) {
    await test.step(`貸借 ${JSON.stringify(side)}`, async () => {
      const response = await calculate([cash, { ...sale, side }]);
      expect(response.status(), await response.text()).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'INVALID_JSON' });
    });
  }
  for (const activity of ['operating,investing', 'Operating', ' operating ', '0', 0]) {
    await test.step(`活動区分 ${JSON.stringify(activity)}`, async () => {
      const response = await calculate([{ ...cash, activity }, sale]);
      expect(response.status(), await response.text()).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'INVALID_JSON' });
    });
  }
});

test('台帳APIは言語を指定しないと日本語で入力エラーを返す', async ({ request }) => {
  const response = await postRegister(request, badReceiptQuantity.data);
  expect(response.status(), await response.text()).toBe(400);
  expect(await response.json()).toEqual({
    code: 'INVALID_REGISTER', eventId: 'e', message: badReceiptQuantity.japanese,
  });
});

test('総勘定元帳の残高は貸方を負の数で受け取る', async ({ request }) => {
  const events = [{ id: 'op', date: '2026-04-01', kind: 'opening', item: 'A', party: 'S', amount: '100' }];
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
