import { expect, test } from '@playwright/test';
import type { WebReport } from '../support/reference.js';

test('1級の非度外視法を資料から仕訳し、正常仕損と異常仕損の負担先を確認する', async ({ page }) => {
  const lessonId = 'g1i-process-normal-abnormal-loss';
  await page.goto('/?lesson=' + lessonId);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lessonId);
  await page.getByTestId('start-from-blank').click();
  await expect(page.locator('#entries .entry')).toHaveCount(0);

  async function readNumbers(title: string, item: string) {
    const table = page.getByRole('table', { name: title, exact: true });
    const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: item, exact: true }) });
    await expect(row).toBeVisible();
    return (await row.getByRole('cell').allTextContents()).flatMap(cell =>
      Array.from(cell.matchAll(/[0-9][0-9,]*/g), match => Number(match[0].replaceAll(',', ''))),
    );
  }

  const production = '数量報告と仕損品評価';
  const costs = '工程費の発生報告';
  const [input] = await readNumbers(production, '当月投入');
  const [completed] = await readNumbers(production, '良品完成');
  const [ending, endingProgress] = await readNumbers(production, '月末仕掛品');
  const [normal, normalProgress, normalRecovery] = await readNumbers(production, '正常仕損');
  const [abnormal, abnormalProgress, abnormalRecovery] = await readNumbers(production, '異常仕損');
  const [materials] = await readNumbers(costs, '材料費');
  const [conversion] = await readNumbers(costs, '加工費');
  const materialRate = materials / input;
  const conversionRate = conversion /
    (completed + (ending * endingProgress + normal * normalProgress + abnormal * abnormalProgress) / 100);
  const itemCost = (progress: number) => materialRate + conversionRate * progress / 100;
  const normalCost = normal * itemCost(normalProgress) - normalRecovery;
  const abnormalCost = abnormal * itemCost(abnormalProgress);
  const completedCost = completed * (itemCost(100) + normalCost / (completed + ending));

  const drafts = [
    { memo: '原価を集計', postings: { wip: materials + conversion, payable: -(materials + conversion) } },
    { memo: '正常仕損の回収', postings: { scrap: normalRecovery, wip: -normalRecovery } },
    {
      memo: '異常仕損の分離',
      postings: { abnormal: abnormalCost - abnormalRecovery, scrap: abnormalRecovery, wip: -abnormalCost },
      adjustment: true,
    },
    { memo: '良品完成', postings: { finished: completedCost, wip: -completedCost } },
  ];
  for (const [index, draft] of drafts.entries()) {
    await page.getByTestId('add-entry').click();
    const entry = page.getByTestId('entry-' + index);
    await entry.getByRole('textbox', { name: /摘要/ }).fill(draft.memo);
    if (draft.adjustment) await entry.getByTestId('adjusting-entry').check();
    const postings = Object.entries(draft.postings);
    if (postings.length > 2) await entry.getByTestId('add-line').click();
    for (const [index, [account, amount]] of postings.entries()) {
      await entry.getByTestId('account-' + index).selectOption(account);
      await entry.getByTestId('side-' + index).selectOption(amount > 0 ? 'debit' : 'credit');
      await entry.getByTestId('amount-' + index).fill(String(Math.abs(amount)));
    }
  }

  const calculation = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/calculate' &&
    response.request().postDataJSON().lessonId === lessonId,
  );
  await page.getByTestId('calculate').click();
  const response = await calculation;
  expect(response.status()).toBe(200);
  const report: WebReport = await response.json();
  expect(report.matchesExample).toBe(true);
  expect(report.profitAndLoss.netIncome).toBe('-3300');
  expect(report.balanceSheet.assets.total).toBe('142300');
  expect(report.balanceSheet.liabilities.total).toBe('145600');
  expect(report.cashFlow.closingCash).toBe('0');
  expect(Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing]))).toMatchObject({
    wip: '24000', finished: '117600', scrap: '700', abnormal: '3300',
  });
  await expect(page.getByTestId('pl-net-income')).toHaveText('-3,300');
});
