import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { WebReport } from '../support/reference.js';

type Posting = [
  side: 'debit' | 'credit',
  account: string,
  amount: string,
  activity?: 'operating' | 'investing' | 'financing',
];

interface Entry {
  lines: Posting[];
  adjusting?: boolean;
}

interface Exercise {
  id: string;
  title: string;
  source: string;
  row: RegExp;
  entries: Entry[];
}

interface ExpectedLesson {
  balances: Record<string, string>;
  netIncome: string;
  assets: string;
  liabilities: string;
  cash: string;
  operating: string;
  investing: string;
  financing: string;
}

const expected: Record<string, ExpectedLesson> = JSON.parse(
  readFileSync(new URL('../fixtures/grade-1-reporting.json', import.meta.url), 'utf8'),
);

const exercises: Exercise[] = [
  {
    id: 'g1r-bond-effective-interest',
    title: '利払と利息法の期末評価',
    source: '2年満期の社債契約・支払予定（円）',
    row: /第2年度末の満期額面.*88,400/,
    entries: [
      { lines: [['debit', 'cash', '80000', 'financing'], ['credit', 'bond', '80000']] },
      { lines: [['debit', 'interest', '4000'], ['credit', 'cash', '4000', 'operating']] },
      { lines: [['debit', 'interest', '4000'], ['credit', 'bond', '4000']], adjusting: true },
    ],
  },
  {
    id: 'g1r-step-acquisition',
    title: '段階取得の投資消去と取得時の連結残高',
    source: '段階取得日現在の資料（円）',
    row: /被取得企業の設備.*帳簿価額80,000.*取得日の時価100,000/,
    entries: [
      { lines: [['debit', 'investment', '6000'], ['credit', 'stake-gain', '6000']] },
      { lines: [['debit', 'investment', '84000'], ['credit', 'cash', '84000', 'investing']] },
      {
        lines: [
          ['debit', 'cash', '30000', 'investing'],
          ['debit', 'acquired-equipment', '100000'],
          ['debit', 'goodwill', '30000'],
          ['credit', 'payable', '30000'],
          ['credit', 'investment', '110000'],
          ['credit', 'nci', '20000'],
        ],
        adjusting: true,
      },
    ],
  },
];

async function addEntry(page: Page, index: number, { lines, adjusting }: Entry) {
  await page.getByTestId('add-entry').click();
  const entry = page.getByTestId('entry-' + index);
  for (const [line, [side, account, amount, activity]] of lines.entries()) {
    if (line > 1) await entry.getByTestId('add-line').click();
    await entry.getByTestId('account-' + line).selectOption(account);
    await entry.getByTestId('side-' + line).selectOption(side);
    await entry.getByTestId('amount-' + line).fill(amount);
    if (activity) await entry.getByTestId('activity-' + line).selectOption(activity);
  }
  if (adjusting) await entry.getByTestId('adjusting-entry').check();
}

for (const exercise of exercises) {
  test(exercise.title + 'を資料から白紙で入力する', async ({ page }) => {
    await page.goto('/?lesson=' + exercise.id);
    await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', exercise.id);
    const source = page.getByRole('table', { name: exercise.source, exact: true });
    await expect(source.getByRole('row', { name: exercise.row })).toBeVisible();
    await page.getByTestId('start-from-blank').click();
    await expect(page.locator('#entries .entry')).toHaveCount(0);
    await expect(source).toBeVisible();

    for (const [index, entry] of exercise.entries.entries()) {
      await addEntry(page, index, entry);
    }
    const calculated = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/calculate' &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON().lessonId === exercise.id,
    );
    await page.getByTestId('calculate').click();
    const response = await calculated;
    expect(response.status()).toBe(200);
    const report = await response.json() as WebReport;
    const result = expected[exercise.id];

    expect(report.matchesExample).toBe(true);
    expect(report.profitAndLoss.netIncome).toBe(result.netIncome);
    expect(report.balanceSheet.assets.total).toBe(result.assets);
    expect(report.balanceSheet.liabilities.total).toBe(result.liabilities);
    expect(report.cashFlow).toMatchObject({
      closingCash: result.cash,
      operating: result.operating,
      investing: result.investing,
      financing: result.financing,
    });
    expect(Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing])))
      .toMatchObject(result.balances);
    await page.getByTestId('check-example').click();
    await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');
  });
}
