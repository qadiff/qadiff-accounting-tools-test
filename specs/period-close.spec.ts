import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, lesson: string) {
  await page.goto('/?lesson=' + lesson);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lesson);
  await expect(page.getByTestId('calculation-status')).toHaveText('3表を更新しました。');
}

async function closePeriod(page: Page) {
  const completion = page.waitForResponse(response => new URL(response.url()).pathname === '/api/close-period');
  await page.getByTestId('close-period').click();
  const response = await completion;
  expect(response.status()).toBe(200);
  await expect(page.getByTestId('closing-status')).toHaveText('締切仕訳と翌期首の残高を計算しました。');
  return response.json();
}

test('締切前の3表を保持し、締切済み元帳と次期の実残高をつなぐ', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'g3-closing-and-carryforward');
  await expect(page.getByTestId('pl-net-income')).toHaveText('7,800');
  const record = await closePeriod(page);
  expect(record.statements).toMatchObject({
    profitAndLoss: { netIncome: '7800' },
    balanceSheet: { cashAndEquivalents: '68800', totalEquity: '63800' },
    cashFlow: { openingCash: '48000', operating: '20800', closingCash: '68800' },
  });
  expect(record.closingEntries).toHaveLength(2);
  expect(record.closed.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ account: 'fee', closing: '0' }),
    expect.objectContaining({ account: 'salaries', closing: '0' }),
    expect.objectContaining({ account: 'utilities', closing: '0' }),
    expect.objectContaining({ account: record.summaryAccount, closing: '0' }),
    expect.objectContaining({ account: 'retained', closing: '-13800' }),
  ]));
  const retainedRow = page.getByTestId('closing-balances').getByRole('row', { name: /繰越利益剰余金/ });
  await expect(retainedRow.getByRole('cell')).toHaveText(['-6,000', '-6,000', '-13,800']);
  await expect(page.getByTestId('next-opening').getByRole('row', { name: /繰越利益剰余金.*貸方.*13,800/ })).toBeVisible();
  const overflow = await page.locator('#closing-details .scroll-table')
    .evaluateAll(tables => tables.map(table => table.scrollWidth - table.clientWidth));
  expect(overflow).toEqual([0, 0, 0, 0]);
  await expect(page.getByTestId('pl-net-income')).toHaveText('7,800');
  await expect(page.getByTestId('add-entry')).toBeDisabled();

  const pendingDownload = page.waitForEvent('download');
  await page.getByTestId('download-period').click();
  const download = await pendingDownload;
  const downloaded = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(downloaded).toMatchObject({ period: 1, input: { lessonId: 'g3-closing-and-carryforward', opening: expect.any(Array) }, result: record });

  await page.getByTestId('start-next-period').click();
  await expect(page.getByTestId('period-label')).toHaveText('第2期 · 入力中');
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
  await expect(page.locator('#opening-table').getByRole('row', { name: /繰越利益剰余金.*貸方.*13,800/ })).toBeVisible();
  await expect(page.getByTestId('entry-0')).toHaveCount(0);
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('68,800');

  await page.getByTestId('add-entry').click();
  const entry = page.getByTestId('entry-0');
  await entry.getByTestId('account-0').selectOption('cash');
  await entry.getByTestId('activity-0').selectOption('operating');
  await entry.getByTestId('amount-0').fill('2000');
  await entry.getByTestId('account-1').selectOption('fee');
  await entry.getByTestId('amount-1').fill('2000');
  await page.getByTestId('calculate').click();
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('70,800');
  const next = await closePeriod(page);
  expect(next.nextOpening).toContainEqual({ account: 'retained', side: 'credit', amount: '15800' });
  await page.getByTestId('closed-period').selectOption('0');
  await expect(page.getByTestId('next-opening').getByRole('row', { name: /繰越利益剰余金.*13,800/ })).toBeVisible();
});

test('貸倒引当金を戻し入れ、整理前後・締切後・翌期首まで計算する', async ({ page }) => {
  await open(page, 'g3-bad-debt-allowance-reversal');
  const percentage = page.getByTestId('allowance-rate');
  const calculate = page.getByTestId('calculate-allowance');
  await percentage.fill('101');
  await calculate.click();
  await expect(page.getByTestId('allowance-status')).toContainText('0〜100％');
  await percentage.fill('6');
  await calculate.click();
  await expect(page.getByTestId('allowance-increase')).toHaveText('300');
  await expect(page.getByTestId('allowance-proposal').getByRole('row', { name: /貸倒引当金繰入.*300/ })).toBeVisible();

  await percentage.fill('2.5');
  await calculate.click();
  await expect(page.getByTestId('allowance-receivables')).toHaveText('80,000');
  await expect(page.getByTestId('allowance-existing')).toHaveText('4,500');
  await expect(page.getByTestId('allowance-required')).toHaveText('2,000');
  await expect(page.getByTestId('allowance-reversal')).toHaveText('2,500');
  await expect(page.getByTestId('allowance-proposal').getByRole('row', { name: /貸倒引当金戻入.*2,500/ })).toBeVisible();
  await page.getByTestId('apply-allowance').click();
  await expect(page.getByTestId('entry-1').getByTestId('adjusting-entry')).toBeChecked();
  await expect(page.getByTestId('pl-net-income')).toHaveText('2,500');
  await calculate.click();
  await expect(page.getByTestId('allowance-status')).toHaveText('調整額は0円です。');
  await expect(page.getByTestId('apply-allowance')).toBeHidden();

  const record = await closePeriod(page);
  const row = (phase: 'unadjusted' | 'adjusted' | 'closed') => record[phase].rows
    .find((item: { account: string }) => item.account === 'allowance')?.closing;
  expect([row('unadjusted'), row('adjusted'), row('closed')]).toEqual(['-4500', '-2000', '-2000']);
  expect(record.statements).toMatchObject({
    profitAndLoss: { netIncome: '2500' }, balanceSheet: { assets: { total: '118000' } },
    cashFlow: { operating: '20000', closingCash: '40000' },
  });
  expect(record.closed.carryForward.some((posting: { account: string }) => posting.account === 'allowance-reversal')).toBe(false);
  await page.getByTestId('start-next-period').click();
  await expect(page.locator('#opening-table').getByRole('row', { name: /貸倒引当金.*貸方.*2,000/ })).toBeVisible();
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
});

test('損失と損益ゼロの締切を計算し、科目と貸借が不正な入力を拒否する', async ({ request }) => {
  const input = { lessonId: 'g3-closing-and-carryforward', closingAccount: 'retained', entries: [{
    id: 'loss', memo: '当月の追加費用', lines: [
      { account: 'utilities', side: 'debit', amount: '3600' },
      { account: 'cash', side: 'credit', amount: '3600', activity: 'operating' },
    ],
  }] };
  const loss = await request.post('/api/close-period', { data: input });
  await expect(loss).toBeOK();
  expect(await loss.json()).toMatchObject({
    statements: { profitAndLoss: { netIncome: '-3600' } },
    nextOpening: expect.arrayContaining([{ account: 'retained', side: 'credit', amount: '2400' }]),
  });
  const zero = await request.post('/api/close-period', { data: { ...input, entries: [] } });
  await expect(zero).toBeOK();
  expect(await zero.json()).toMatchObject({ closingEntries: [], statements: { profitAndLoss: { netIncome: '0' } } });

  const wrongAccount = await request.post('/api/close-period', { data: { ...input, closingAccount: 'cash' } });
  expect(wrongAccount.status()).toBe(400);
  expect(await wrongAccount.json()).toMatchObject({ code: 'INVALID_CLOSING_ACCOUNT' });
  const unbalanced = await request.post('/api/close-period', { data: { ...input,
    entries: [{ ...input.entries[0], lines: input.entries[0].lines.slice(0, 1) }],
  } });
  expect(unbalanced.status()).toBe(422);
  expect(await unbalanced.json()).toMatchObject({ code: 'UNBALANCED_ENTRY', entryId: 'loss' });
  const temporary = await request.post('/api/calculate', { data: { ...input, entries: [], opening: [
    { account: 'fee', side: 'credit', amount: '1' }, { account: 'cash', side: 'debit', amount: '1' },
  ] } });
  expect(temporary.status()).toBe(400);
  expect(await temporary.json()).toMatchObject({ code: 'INVALID_PERIOD_OPENING' });
});
