import { expect, test, type Page } from '@playwright/test';
import type { Activity, WebReport } from '../support/reference.js';

test('1級の科目を絞り込み、観測資料を使った回帰の誤答を訂正する', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('grade-1').click();
  const subject = page.getByRole('combobox', { name: '科目', exact: true });
  await subject.selectOption('工業簿記・原価計算');
  const search = page.getByTestId('lesson-search');
  await search.fill('最小二乗');
  await page.getByTestId('lesson-g1m-scatter-regression').click();
  await expect(page.getByTestId('lesson-title')).toHaveText('散布図のデータと最小二乗による原価予測');
  await expect(page.getByRole('table', { name: '観測値', exact: true }).getByRole('row', { name: 'B 2 32' })).toBeVisible();
  const slope = page.getByTestId('question-slope');
  await slope.fill('6');
  await page.getByTestId('check-answers').click();
  await expect(page.getByTestId('answer-slope')).toHaveAttribute('data-correct', 'false');
  await expect(page.getByTestId('answer-slope')).toContainText('正答 8千円');
  await slope.fill('8');
  await page.getByTestId('check-answers').click();
  await expect(page.getByTestId('answer-slope')).toHaveAttribute('data-correct', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

  await search.clear();
  await page.getByTestId('grade-3').click();
  await expect(subject).toHaveValue('');
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', 'credit-sale');
});

async function rowNumbers(page: Page, tableName: string, rowName: string) {
  const table = page.getByRole('table', { name: tableName, exact: true });
  const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: rowName, exact: true }) });
  return (await row.getByRole('cell').allTextContents()).map(value => BigInt(value.trim().replaceAll(',', '')));
}

type Posting = [account: string, amount: bigint, activity?: Activity];

async function submitFromBlank(page: Page, entries: Posting[][]): Promise<WebReport> {
  await page.getByTestId('start-from-blank').click();
  await expect(page.getByTestId('entry-0')).toHaveCount(0);
  for (const [index, lines] of entries.entries()) {
    await page.getByTestId('add-entry').click();
    const entry = page.getByTestId('entry-' + index);
    for (let count = 2; count < lines.length; count++) await entry.getByTestId('add-line').click();
    for (const [row, [account, amount, activity]] of lines.entries()) {
      await entry.getByTestId('account-' + row).selectOption(account);
      await entry.getByTestId('side-' + row).selectOption(amount > 0n ? 'debit' : 'credit');
      await entry.getByTestId('amount-' + row).fill(String(amount > 0n ? amount : -amount));
      if (activity) await entry.getByTestId('activity-' + row).selectOption(activity);
    }
    await expect(entry.locator('.entry-balance')).toHaveAttribute('data-state', 'balanced');
  }
  const calculation = page.waitForResponse(response => new URL(response.url()).pathname === '/api/calculate' &&
    response.request().postDataJSON().entries.length === entries.length);
  await page.getByTestId('calculate').click();
  const response = await calculation;
  expect(response.status()).toBe(200);
  return response.json();
}

test('活動量を読み取って原価を配賦し、白紙の仕訳から売上原価と3表を検証する', async ({ page }) => {
  await page.goto('/?lesson=g1m-activity-based-costing');
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', 'g1m-activity-based-costing');
  const activities = '活動費と活動量';
  const production = '製品別資料';
  const [setup, setupA, setupB] = await rowNumbers(page, activities, '段取り');
  const [inspection, inspectionA, inspectionB] = await rowNumbers(page, activities, '検査');
  const [producedA, producedB] = await rowNumbers(page, production, '当月完成数');
  const [directA, directB] = await rowNumbers(page, production, '直接費');
  const [soldA, soldB] = await rowNumbers(page, production, '当月販売数');
  const [priceA, priceB] = await rowNumbers(page, production, '売価');
  const indirectA = setup * setupA / (setupA + setupB) + inspection * inspectionA / (inspectionA + inspectionB);
  const indirectB = setup + inspection - indirectA;
  const cogsA = (directA + indirectA) * soldA / producedA;
  const cogsB = (directB + indirectB) * soldB / producedB;
  const receipts = soldA * priceA + soldB * priceB;

  const report = await submitFromBlank(page, [
    [['product-a', directA], ['product-b', directB], ['cash', -(directA + directB), 'operating']],
    [['overhead', setup + inspection], ['cash', -(setup + inspection), 'operating']],
    [['product-a', indirectA], ['product-b', indirectB], ['overhead', -(indirectA + indirectB)]],
    [['cash', receipts, 'operating'], ['sales', -receipts]],
    [['cost-of-sales', cogsA + cogsB], ['product-a', -cogsA], ['product-b', -cogsB]],
  ]);
  expect(report).toMatchObject({
    matchesExample: true,
    profitAndLoss: { netIncome: '16200' },
    balanceSheet: { assets: { total: '76200' }, totalEquity: '76200' },
    cashFlow: { closingCash: '61000', operating: '1000', investing: '0', financing: '0' },
  });
  expect(Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing]))).toMatchObject({
    overhead: '0', 'product-a': '6000', 'product-b': '9200', 'cost-of-sales': '37800',
  });
  await expect(page.getByTestId('pl-net-income')).toHaveText('16,200');
  await page.getByTestId('tab-bs').click();
  await expect(page.getByTestId('bs-assets')).toHaveText('76,200');
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-operating')).toHaveText('1,000');
});
