import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  addJournalEntry, calculate, checkExample, closingBalances, fillJournalLines, openLesson, startFromBlank,
  type JournalLine,
} from '../support/journal.js';

interface Entry {
  lines: JournalLine[];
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
      { lines: [['cash', 'debit', '80000', 'financing'], ['bond', 'credit', '80000']] },
      { lines: [['interest', 'debit', '4000'], ['cash', 'credit', '4000', 'operating']] },
      { lines: [['interest', 'debit', '4000'], ['bond', 'credit', '4000']], adjusting: true },
    ],
  },
  {
    id: 'g1r-step-acquisition',
    title: '段階取得の投資消去と取得時の連結残高',
    source: '段階取得日現在の資料（円）',
    row: /被取得企業の設備.*帳簿価額80,000.*取得日の時価100,000/,
    entries: [
      { lines: [['investment', 'debit', '6000'], ['stake-gain', 'credit', '6000']] },
      { lines: [['investment', 'debit', '84000'], ['cash', 'credit', '84000', 'investing']] },
      {
        lines: [
          ['cash', 'debit', '30000', 'investing'],
          ['acquired-equipment', 'debit', '100000'],
          ['goodwill', 'debit', '30000'],
          ['payable', 'credit', '30000'],
          ['investment', 'credit', '110000'],
          ['nci', 'credit', '20000'],
        ],
        adjusting: true,
      },
    ],
  },
];

for (const exercise of exercises) {
  test(exercise.title + 'を資料から白紙で入力する', async ({ page }) => {
    await openLesson(page, exercise.id);
    const source = page.getByRole('table', { name: exercise.source, exact: true });
    await expect(source.getByRole('row', { name: exercise.row })).toBeVisible();
    await startFromBlank(page);
    await expect(source).toBeVisible();

    for (const [index, { lines, adjusting }] of exercise.entries.entries()) {
      const entry = await addJournalEntry(page, index);
      await fillJournalLines(entry, lines);
      if (adjusting) await entry.getByTestId('adjusting-entry').check();
    }
    const report = await calculate(page, exercise.id);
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
    expect(closingBalances(report)).toMatchObject(result.balances);
    await checkExample(page);
  });
}
