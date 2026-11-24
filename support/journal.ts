import { expect, type Locator, type Page } from '@playwright/test';
import type { Activity, WebReport } from './reference.js';

export type JournalLine = [
  account: string,
  side: 'debit' | 'credit',
  amount: number | bigint | string,
  activity?: Activity,
];

export function signedLine(account: string, amount: number | bigint, activity?: Activity): JournalLine {
  return [account, amount > 0 ? 'debit' : 'credit', amount < 0 ? -amount : amount, activity];
}

export async function openLesson(page: Page, lessonId: string) {
  await page.goto('/?lesson=' + lessonId);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lessonId);
}

export async function startFromBlank(page: Page) {
  await page.getByTestId('start-from-blank').click();
  await expect(page.locator('#entries .entry')).toHaveCount(0);
}

export async function addJournalEntry(page: Page, index: number) {
  await page.getByTestId('add-entry').click();
  return page.getByTestId('entry-' + index);
}

export async function fillJournalLines(entry: Locator, lines: JournalLine[]) {
  for (const [index, [account, side, amount, activity]] of lines.entries()) {
    if (index > 1) await entry.getByTestId('add-line').click();
    await entry.getByTestId('account-' + index).selectOption(account);
    await entry.getByTestId('side-' + index).selectOption(side);
    await entry.getByTestId('amount-' + index).fill(String(amount));
    if (activity) await entry.getByTestId('activity-' + index).selectOption(activity);
  }
}

export async function calculate(page: Page, lessonId: string, entryCount?: number): Promise<WebReport> {
  const button = page.getByTestId('calculate');
  await expect(button).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST',
    ),
    button.click(),
  ]);
  expect(response.status()).toBe(200);
  const request = response.request().postDataJSON();
  expect(request).toMatchObject({ lessonId });
  if (entryCount !== undefined) expect(request.entries).toHaveLength(entryCount);
  await expect(page.getByTestId('calculation-status')).toHaveText('3表を更新しました。');
  return response.json();
}

export function closingBalances(report: WebReport): Record<string, string> {
  return Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing]));
}

export async function checkExample(page: Page) {
  await page.getByTestId('check-example').click();
  const result = page.getByTestId('example-result');
  await expect(result).toHaveText('例題の仕訳と一致しました。');
  await expect(result).toHaveAttribute('data-match', 'true');
}
