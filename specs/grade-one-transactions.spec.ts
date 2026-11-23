import { expect, test, type Page } from '@playwright/test';
import type { Activity, WebReport } from '../support/reference.js';

type Line = [account: string, side: 'debit' | 'credit', amount: number, activity?: Activity];

async function enterJournal(page: Page, entries: Line[][]) {
  for (const [index, lines] of entries.entries()) {
    await page.getByTestId('add-entry').click();
    const entry = page.getByTestId('entry-' + index);
    for (const [lineIndex, [account, side, amount, activity]] of lines.entries()) {
      if (lineIndex > 1) await entry.getByTestId('add-line').click();
      await entry.getByTestId('account-' + lineIndex).selectOption(account);
      await entry.getByTestId('side-' + lineIndex).selectOption(side);
      await entry.getByTestId('amount-' + lineIndex).fill(String(amount));
      if (activity) await entry.getByTestId('activity-' + lineIndex).selectOption(activity);
    }
  }
}

async function calculate(page: Page): Promise<WebReport> {
  const result = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST',
  );
  await page.getByTestId('calculate').click();
  const response = await result;
  expect(response.status()).toBe(200);
  return response.json();
}

test('割賦購入を白紙から解き、貸借が一致しても元本と利息の活動区分の入違いを識別する', async ({ page }) => {
  await page.goto('/?lesson=g1t-equipment-installment-interest');
  const source = page.getByRole('table', { name: '割賦購入契約・設備台帳（円）' });
  await expect(source.getByRole('row', { name: /第1年度末の支払.*60,000/ })).toBeVisible();
  await page.getByTestId('start-from-blank').click();
  await expect(page.locator('#entries .entry')).toHaveCount(0);
  await expect(source.getByRole('row', { name: /実効年利率.*10%/ })).toBeVisible();

  await enterJournal(page, [
    [['equipment', 'debit', 100_000], ['installment-payable', 'credit', 100_000]],
    [
      ['installment-payable', 'debit', 50_000], ['interest-expense', 'debit', 10_000],
      ['bank', 'credit', 50_000, 'financing'], ['bank', 'credit', 10_000, 'operating'],
    ],
    [['depreciation', 'debit', 20_000], ['accum-depreciation', 'credit', 20_000]],
  ]);
  await page.getByTestId('entry-2').getByTestId('adjusting-entry').check();
  const correct = await calculate(page);
  expect(correct.matchesExample).toBe(true);
  expect(correct.profitAndLoss.netIncome).toBe('-30000');
  expect(correct.balanceSheet.liabilities.total).toBe('50000');
  expect(correct.cashFlow).toMatchObject({ operating: '-10000', financing: '-50000', closingCash: '20000' });

  await page.getByTestId('entry-1').getByTestId('activity-3').selectOption('financing');
  const wrong = await calculate(page);
  expect(wrong.matchesExample).toBe(false);
  expect(wrong.profitAndLoss).toEqual(correct.profitAndLoss);
  expect(wrong.balanceSheet).toEqual(correct.balanceSheet);
  expect(wrong.cashFlow).toMatchObject({ operating: '0', financing: '-60000', closingCash: '20000' });
});

test('工事契約を白紙から解き、期末の契約資産と請求後の売掛金を区別する', async ({ page }) => {
  await page.goto('/?lesson=g1t-construction-cost-progress');
  const source = page.getByRole('table', { name: '工事の累計と当期資料（円）' });
  await expect(source.getByRole('row', { name: /見積総原価.*500,000.*600,000/ })).toBeVisible();
  await page.getByTestId('start-from-blank').click();
  await expect(page.locator('#entries .entry')).toHaveCount(0);
  await expect(source.getByRole('row', { name: /請求額.*200,000.*100,000/ })).toBeVisible();

  await enterJournal(page, [
    [['construction-cost', 'debit', 140_000], ['bank', 'credit', 140_000, 'operating']],
    [['contract-asset', 'debit', 135_000], ['construction-revenue', 'credit', 135_000]],
    [['trade-receivable', 'debit', 100_000], ['contract-asset', 'credit', 100_000]],
    [['bank', 'debit', 80_000, 'operating'], ['trade-receivable', 'credit', 80_000]],
  ]);
  await page.getByTestId('entry-1').getByTestId('adjusting-entry').check();
  const report = await calculate(page);
  expect(report.matchesExample).toBe(true);
  expect(report.profitAndLoss.netIncome).toBe('-5000');
  expect(report.balanceSheet.assets.lines).toEqual(expect.arrayContaining([
    { account: 'contract-asset', amount: '75000' }, { account: 'trade-receivable', amount: '20000' },
  ]));
  expect(report.cashFlow).toMatchObject({ operating: '-60000', closingCash: '190000' });

  await page.getByTestId('check-example').click();
  await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');
});
