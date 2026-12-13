import { expect, test } from '@playwright/test';
import { addJournalEntry, calculate, closingBalances, fillJournalLines, openLesson } from '../support/journal.js';
import { clickForResponse } from '../support/requests.js';

test('営業外支払手形を満期に預金で決済できる', async ({ page }) => {
  const lesson = 'g2c-non-operating-notes';
  await openLesson(page, lesson);
  await fillJournalLines(await addJournalEntry(page, 2), [
    ['nontrade-note-payable', 'debit', 60_000], ['bank', 'credit', 60_000, 'investing'],
  ]);
  const report = await calculate(page, lesson, 3);
  expect(closingBalances(report)).toMatchObject({ 'nontrade-note-payable': '0', bank: '-60000' });
  expect(report.cashFlow.investing).toBe('-60000');
});

test('期中の設備売却を未収から現金受取に変更できる', async ({ page }) => {
  const lesson = 'g2c-midyear-equipment-sale';
  await openLesson(page, lesson);
  const sale = page.getByTestId('entry-1');
  await sale.getByTestId('account-0').selectOption('cash');
  await sale.getByTestId('activity-0').selectOption('investing');
  const report = await calculate(page, lesson);
  expect(report.cashFlow).toMatchObject({ investing: '82000', closingCash: '82000' });
  expect(closingBalances(report)).toMatchObject({ 'asset-sale-loss': '8000' });
});

test('第2年度の利息を加算した債権を預金で回収できる', async ({ page }) => {
  const lesson = 'g1t-contract-significant-financing';
  await openLesson(page, lesson);
  const close = await clickForResponse(page.getByTestId('close-period'), 'POST', '/api/close-period');
  expect(close.status()).toBe(200);
  await page.getByTestId('start-next-period').click();
  await fillJournalLines(await addJournalEntry(page, 0), [
    ['financed-receivable', 'debit', 22_000], ['interest-income', 'credit', 22_000],
  ]);
  expect(closingBalances(await calculate(page, lesson, 1))['financed-receivable']).toBe('242000');
  await fillJournalLines(await addJournalEntry(page, 1), [
    ['bank', 'debit', 242_000, 'operating'], ['financed-receivable', 'credit', 242_000],
  ]);
  const report = await calculate(page, lesson, 2);
  expect(closingBalances(report)['financed-receivable']).toBe('0');
  expect(report.cashFlow.operating).toBe('242000');
});

test('家賃と地代の支払を翌月に延ばすと、利益を変えずに未払金が増える', async ({ page }) => {
  const lesson = 'g3-operating-accounts';
  await openLesson(page, lesson);
  const payment = page.getByTestId('entry-1');
  await payment.getByTestId('account-2').selectOption('other-ap');
  await expect(payment.getByTestId('activity-2')).toBeDisabled();
  const report = await calculate(page, lesson);
  expect(closingBalances(report)['other-ap']).toBe('-18000');
  expect(report.profitAndLoss.netIncome).toBe('10500');
  expect(report.cashFlow.operating).toBe('28500');
});
