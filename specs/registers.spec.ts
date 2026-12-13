import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

const api = '/api/registers/calculate';

async function calculate(request: APIRequestContext, data: object) {
  const response = await request.post(api, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test('enters receivables, clears part of an invoice and reports an independent GL difference', async ({ page }) => {
  await page.goto('/registers.html');
  await page.getByLabel('単位ID').fill('USD');
  await page.getByLabel('金額の小数桁数').fill('2');
  await page.getByLabel('基準日（任意）').fill('2026-04-30');
  await page.getByRole('button', { name: '取引を追加' }).click();
  const invoice = page.getByRole('group', { name: '取引 1', exact: true });
  await invoice.getByLabel('日付').fill('2026-04-01');
  await invoice.getByLabel('請求ID').fill('X-1');
  await invoice.getByLabel('取引先ID').fill('A社');
  await invoice.getByLabel('金額').fill('100.01');
  await invoice.getByLabel('期日（任意）').fill('2026-04-20');

  await page.getByRole('button', { name: '取引を追加' }).click();
  const payment = page.getByRole('group', { name: '取引 2', exact: true });
  await payment.getByLabel('種類').selectOption('payment');
  await payment.getByLabel('日付').fill('2026-04-03');
  await payment.getByLabel('請求ID').fill('X-1');
  await payment.getByLabel('取引先ID').fill('A社');
  await payment.getByLabel('金額').fill('25.03');
  await page.getByLabel('売掛金', { exact: true }).fill('75.00');
  await page.getByRole('button', { name: '台帳を計算' }).click();

  const statement = page.getByRole('table', { name: '統制勘定の照合' });
  const reconciliation = statement.getByRole('row', { name: /売掛金/ });
  await expect(reconciliation.getByRole('cell')).toHaveText([
    '売掛金', '74.98', '74.98', '0.00', '一致', '75.00', '0.02', '差額あり',
  ]);
  await expect(page.getByRole('table', { name: '請求別残高' }).getByRole('row', { name: /X-1/ }).getByRole('cell'))
    .toHaveText(['A社', 'X-1', '2026-04-20', '100.01', '74.98', '10']);
  await page.getByText('仕訳案とCoreの残高', { exact: true }).click();
  await expect(page.getByRole('table', { name: '取引別の仕訳案' }).getByRole('row', { name: /T-002.*cash/ }))
    .toContainText('25.03');
});

test('changes the inventory valuation method on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/registers.html?register=inventory');
  await page.getByRole('button', { name: '記入例を読み込む' }).click();
  await page.getByRole('button', { name: '台帳を計算' }).click();

  const balances = page.getByRole('table', { name: '品目別在庫残高' });
  await expect(balances.getByRole('row', { name: /SKU-A/ }).getByRole('cell')).toHaveText(['SKU-A', '2', '100']);
  await expect(page.getByRole('table', { name: '払出原価のロット別内訳' }).getByRole('row', { name: /T-004/ }))
    .toContainText('T-001');

  await page.getByLabel('払出方法').selectOption('movingAverage');
  await page.getByRole('button', { name: '台帳を計算' }).click();
  await expect(balances.getByRole('row', { name: /SKU-A/ }).getByRole('cell')).toHaveText(['SKU-A', '2', '80']);
  await expect(balances.getByRole('row', { name: /SKU-B/ }).getByRole('cell')).toHaveText(['SKU-B', '1.5', '60']);
  await expect(page.getByRole('table', { name: '統制勘定の照合' }).getByRole('row', { name: /在庫/ }).getByRole('cell'))
    .toHaveText(['在庫', '140', '140', '0', '一致', '—', '—', '未入力']);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('edits a fixed asset disposal and sees an updated loss and control balances', async ({ page }) => {
  await page.goto('/registers.html?register=assets');
  await page.getByRole('button', { name: '記入例を読み込む' }).click();
  const disposal = page.getByRole('group', { name: '取引 4', exact: true });
  await disposal.getByLabel('除却する取得原価（全額なら空欄）').fill('');
  await disposal.getByLabel('売却代金（除却のみは0）').fill('60000');
  await page.getByLabel('固定資産取得原価', { exact: true }).fill('75000');
  await page.getByLabel('減価償却累計額', { exact: true }).fill('0');
  await page.getByRole('button', { name: '台帳を計算' }).click();

  await expect(page.getByRole('table', { name: '資産別残高' }).getByRole('row', { name: /MACHINE-A/ }))
    .toContainText('処分済');
  await expect(page.getByRole('table', { name: '資産の取引履歴' }).getByRole('row', { name: /T-004/ }).getByRole('cell'))
    .toHaveText(['T-004', '2026-04-30', '売却・除却', 'MACHINE-A', '—', '110,000', '40,000', '60,000', '-10,000', '0']);
  await expect(page.getByRole('table', { name: '統制勘定の照合' }).getByRole('row', { name: /固定資産取得原価/ }).getByRole('cell'))
    .toHaveText(['固定資産取得原価', '75,000', '75,000', '0', '一致', '75,000', '0', '一致']);
});

test('reconciles payables by supplier and document with signed GL balances', async ({ request }) => {
  const opening = { id: 'op', date: '2026-04-01', kind: 'opening', item: 'A', party: 'Supplier 1', amount: '10000000000000000.20' };
  const invoice = { id: 'invoice', date: '2026-04-02', kind: 'invoice', item: 'A', party: 'Supplier 2', amount: '10.50' };
  const credit = { id: 'credit', date: '2026-04-02', kind: 'credit', item: 'A', party: 'Supplier 2', amount: '1.25' };
  const payment = { id: 'pay', date: '2026-04-03', kind: 'payment', item: 'A', party: 'Supplier 1', amount: '0.20', offset: 'bank' };
  const result = await calculate(request, {
    register: 'payables', unit: 'EUR', scale: 2, events: [payment, invoice, opening, credit],
    generalLedger: { 'accounts-payable': '-10000000000000009.25' },
  });
  expect(result.source.map((row: { id: string }) => row.id)).toEqual(['pay', 'invoice', 'op', 'credit']);
  expect(result.movements.map((row: { id: string }) => row.id)).toEqual(['op', 'invoice', 'credit', 'pay']);
  expect(result.balances).toMatchObject([
    { party: 'Supplier 1', balance: '1000000000000000000', documents: [{ id: 'A', balance: '1000000000000000000' }] },
    { party: 'Supplier 2', balance: '925', documents: [{ id: 'A', balance: '925' }] },
  ]);
  expect(result.reconciliation).toEqual([{
    account: 'accounts-payable', detail: '-1000000000000000925', draftGl: '-1000000000000000925',
    draftDifference: '0', draftMatches: true, externalGl: '-1000000000000000925',
    externalDifference: '0', externalMatches: true,
  }]);
  expect(result.drafts[2]).toEqual({
    id: 'pay', date: '2026-04-03', postings: [
      { account: 'accounts-payable', unit: 'EUR', amount: '20' }, { account: 'bank', unit: 'EUR', amount: '-20' },
    ],
  });
});

test('conserves FIFO and moving-average value across partial issues and receipts', async ({ request }) => {
  const anchor = { item: 'A', date: '2026-04-01' };
  const events = [
    { ...anchor, id: 'open', kind: 'opening', quantity: '3', amount: '1.00' },
    { ...anchor, id: 'one', kind: 'issue', quantity: '1' },
    { ...anchor, id: 'buy', kind: 'receipt', quantity: '2', amount: '2.00' },
    { ...anchor, id: 'two', kind: 'issue', quantity: '1' },
    { ...anchor, id: 'three', kind: 'issue', quantity: '1' },
    { ...anchor, id: 'last', kind: 'issue', quantity: '2' },
  ];
  const fifo = await calculate(request, { register: 'inventory', method: 'fifo', unit: 'USD', scale: 2, events });
  const average = await calculate(request, { register: 'inventory', method: 'movingAverage', unit: 'USD', scale: 2, events });
  for (const [result, issued] of [[fifo, ['33', '34', '33', '200']], [average, ['33', '67', '67', '133']]] as const) {
    expect(result.movements.filter((row: { kind: string }) => row.kind === 'issue').map((row: { amount: string }) => row.amount))
      .toEqual(issued);
    expect(result.balances).toEqual([{ item: 'A', quantity: '0', amount: '0', layers: [] }]);
    expect(result.ledger.rows).toEqual(expect.arrayContaining([
      { account: 'inventory', unit: 'USD', opening: '100', debit: '200', credit: '300', closing: '0' },
      { account: 'cost-of-goods-sold', unit: 'USD', opening: '0', debit: '300', credit: '0', closing: '300' },
    ]));
  }
  expect(fifo.movements[3].allocations).toEqual([{ receiptId: 'open', quantity: '1', amount: '34' }]);
  expect(fifo.movements[5].allocations).toEqual([{ receiptId: 'buy', quantity: '2', amount: '200' }]);
});

test('keeps a zero-cost issue in movements and dates later drafts by event id', async ({ request }) => {
  const result = await calculate(request, {
    register: 'inventory', method: 'fifo', unit: 'JPY', scale: 0, events: [
      { item: 'A', date: '2026-04-01', id: 'open', kind: 'opening', quantity: '2', amount: '1' },
      { item: 'A', date: '2026-04-02', id: 'first', kind: 'issue', quantity: '1' },
      { item: 'A', date: '2026-04-03', id: 'second', kind: 'issue', quantity: '1' },
      { item: 'A', date: '2026-04-04', id: 'buy', kind: 'receipt', quantity: '1', amount: '100' },
    ],
  });
  expect(result.movements[2]).toMatchObject({ id: 'second', date: '2026-04-03', quantity: '1', amount: '0' });
  expect(result.drafts).toMatchObject([{ id: 'first', date: '2026-04-02' }, { id: 'buy', date: '2026-04-04' }]);
  expect(result.balances).toMatchObject([{ item: 'A', quantity: '1', amount: '100' }]);
});

test('runs straight-line depreciation and partial and full disposals through real Core', async ({ request }) => {
  const a = { item: 'A', date: '2026-04-01' };
  const b = { item: 'B', date: '2026-04-01' };
  const result = await calculate(request, {
    register: 'assets', unit: 'JPY', scale: 0, events: [
      { ...a, id: 'op', kind: 'opening', amount: '1000', residual: '100', life: 4, accumulated: '300', periods: 1 },
      { ...b, id: 'buy', kind: 'acquire', amount: '100', residual: '0', life: 3 },
      { ...a, id: 'dep-a', kind: 'depreciate', periods: 1 },
      { ...b, id: 'dep-b1', kind: 'depreciate', periods: 1 },
      { ...b, id: 'dep-b2', kind: 'depreciate', periods: 1 },
      { ...b, id: 'dep-b3', kind: 'depreciate', periods: 1 },
      { ...a, id: 'part', kind: 'dispose', amount: '400', proceeds: '220' },
      { ...a, id: 'end', kind: 'dispose', proceeds: '0' },
    ],
    generalLedger: { 'fixed-asset-cost': '100', 'accumulated-depreciation': '-100' },
  });
  expect(result.movements.slice(2, 6).map((row: { depreciation: string }) => row.depreciation))
    .toEqual(['200', '33', '34', '33']);
  expect(result.movements.slice(6)).toMatchObject([
    { id: 'part', bookValue: '300', disposedCost: '400', disposedAccumulated: '200', gainOrLoss: '20' },
    { id: 'end', bookValue: '0', disposedCost: '600', disposedAccumulated: '300', gainOrLoss: '-300' },
  ]);
  expect(result.balances).toMatchObject([
    { item: 'A', gross: '0', accumulated: '0', disposed: true },
    { item: 'B', gross: '100', accumulated: '100', disposed: false, bookValue: '0' },
  ]);
  expect(result.reconciliation).toMatchObject([
    { account: 'fixed-asset-cost', draftGl: '100', draftMatches: true, externalMatches: true },
    { account: 'accumulated-depreciation', draftGl: '-100', draftMatches: true, externalMatches: true },
  ]);
  expect(result.ledger.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ account: 'asset-disposal-gain', closing: '-20' }),
    expect.objectContaining({ account: 'asset-disposal-loss', closing: '300' }),
  ]));
});

test('rejects future sources, oversold stock, overapplied settlements, and exhausted depreciation periods', async ({ request }) => {
  const date = '2026-04-02';
  const main = { id: 'opening', date, kind: 'opening', item: 'A' };
  const extra = { id: 'check', date, item: 'A' };
  const stock = { register: 'inventory', method: 'fifo', unit: 'JPY', scale: 0 };
  const checks = [
    { name: 'event after the reporting date', data: { ...stock, asOf: '2026-04-01', events: [{ ...main, quantity: '1', amount: '100' }] }, eventId: 'opening' },
    { name: 'issue exceeds stock', data: { ...stock, events: [{ ...main, quantity: '1', amount: '100' }, { ...extra, kind: 'issue', quantity: '2' }] }, eventId: 'check' },
    { name: 'issue includes a caller-specified cost', data: { ...stock, events: [{ ...main, quantity: '1', amount: '100' }, { ...extra, kind: 'issue', quantity: '1', amount: '90' }] }, eventId: 'check' },
    {
      name: 'payment exceeds the receivable',
      data: { unit: 'JPY', scale: 0, register: 'receivables', events: [
        { ...main, party: 'A', amount: '100' }, { ...extra, kind: 'payment', party: 'A', amount: '101' },
      ] }, eventId: 'check',
    },
    {
      name: 'depreciation exceeds the asset life',
      data: { unit: 'JPY', scale: 0, register: 'assets', events: [
        { ...main, amount: '100', residual: '0', life: 1, accumulated: '100', periods: 1 },
        { ...extra, kind: 'depreciate', periods: 1 },
      ] }, eventId: 'check',
    },
  ];
  for (const { name, data, eventId } of checks) {
    await test.step(name, async () => {
      const response = await request.post(api, { data });
      expect(response.status()).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'INVALID_REGISTER', eventId });
    });
  }
});
