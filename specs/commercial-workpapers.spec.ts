import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { Activity, WebReport } from '../support/reference.js';

interface Line {
  account: string;
  amount: number;
  side: 'debit' | 'credit';
  activity?: Activity;
}

interface Case {
  id: string;
  source: { table: string; row: RegExp };
  entries: Line[][];
  beforeElimination?: number;
  workpaper?: { adjusting: number[]; account: string; amounts: string[] };
}

const debit = (account: string, amount: number, activity?: Activity): Line =>
  ({ account, amount, side: 'debit', activity });
const credit = (account: string, amount: number, activity?: Activity): Line =>
  ({ account, amount, side: 'credit', activity });

const exercises: Case[] = [
  {
    id: 'g2c-bank-two-sided-workpaper',
    source: { table: '未照合明細（円）', row: /小切手 106号 振出.*14,700.*1月処理/ },
    workpaper: {
      adjusting: [0, 1, 2, 3, 4], account: '当座預金',
      amounts: ['182,400', '0', '19,500', '16,250', '0', '0', '185,650', '0'],
    },
    entries: [
      [debit('bank', 18_600, 'operating'), credit('trade-receivable', 18_600)],
      [debit('trade-receivable', 7_200), credit('bank', 7_200, 'operating')],
      [debit('trade-payable', 8_400), credit('bank', 8_400, 'operating')],
      [debit('bank-fee', 650), credit('bank', 650, 'operating')],
      [debit('bank', 900, 'operating'), credit('trade-payable', 900)],
    ],
  },
  {
    id: 'g2c-bond-seller-trade-cutoff',
    source: { table: '債券売却の約定票', row: /約定日／受渡日.*12月29日／翌年1月4日/ },
    entries: [
      [
        debit('bond-settlement-receivable', 240_000),
        credit('trading-security', 232_000),
        credit('bond-interest-receivable', 1_440),
        credit('security-interest', 960),
        credit('security-gain', 5_600),
      ],
    ],
  },
  {
    id: 'g2c-bond-seller-settlement',
    source: { table: '12月末の請求資料と1月の銀行明細（円）', row: /1月4日の入金.*240,000/ },
    entries: [[debit('bank', 240_000, 'operating'), credit('bond-settlement-receivable', 240_000)]],
  },
  {
    id: 'g2c-shipment-receipt-year-end',
    source: { table: '倉庫・配送・検収の記録（円）', row: /C・新田.*検収時.*12\/28.*12\/31.*1\/5/ },
    entries: [
      [debit('bank', 24_000, 'operating'), credit('contract-liability', 24_000)],
      [debit('trade-receivable', 72_000), credit('sales', 72_000)],
      [debit('cogs', 39_000), credit('stock', 39_000)],
      [debit('trade-receivable', 64_000), credit('sales', 64_000)],
      [debit('cogs', 37_500), credit('stock', 37_500)],
    ],
  },
  {
    id: 'g2c-temporary-differences-reversal',
    source: { table: '期首と当期の資料（円）', row: /設備の税務基準額.*100,000.*16,000/ },
    workpaper: {
      adjusting: [0, 2, 3], account: '繰延税金負債',
      amounts: ['0', '8,400', '2,800', '0', '0', '0', '0', '5,600'],
    },
    entries: [
      [debit('depreciation', 26_000), credit('accum-equipment', 26_000)],
      [debit('warranty', 18_000), credit('bank', 18_000, 'operating')],
      [debit('deferred-tax-liability', 2_800), credit('tax-adjustment', 2_800)],
      [debit('tax-adjustment', 5_040), credit('deferred-tax-asset', 5_040)],
    ],
  },
  {
    id: 'g2c-branch-close-corrections',
    source: { table: '当期取引と決算日の追加資料（円）', row: /支店の販売費支払.*2,300.*3,200/ },
    workpaper: {
      adjusting: [5, 6, 7, 8], account: '支店（本店帳簿）',
      amounts: ['39,200', '0', '0', '39,200', '0', '0', '0', '0'],
    },
    entries: [
      [debit('head-cash', 55_000, 'operating'), credit('head-sales', 55_000), debit('head-cogs', 28_000), credit('head-inventory', 28_000)],
      [debit('branch-receivable', 42_000), credit('branch-sales', 42_000), debit('branch-cogs', 19_000), credit('branch-inventory', 19_000)],
      [debit('branch-account', 18_000), credit('head-inventory', 18_000)],
      [debit('branch-account', 5_200), credit('head-cash', 5_200, 'operating')],
      [debit('branch-expense', 2_300), credit('branch-cash', 2_300, 'operating')],
      [debit('branch-inventory', 18_000), credit('head-account', 18_000)],
      [debit('branch-trade-payable', 5_200), credit('head-account', 5_200)],
      [debit('branch-expense', 900), credit('branch-cash', 900, 'operating')],
      [debit('head-account', 39_200), credit('branch-account', 39_200)],
    ],
  },
  {
    id: 'g2c-consolidated-downstream-land-workpaper',
    source: { table: '当期の個別取引（円）', row: /土地の内部売買.*42,000の土地を67,000で売却.*67,000で購入/ },
    beforeElimination: 6,
    workpaper: {
      adjusting: [6, 7, 8, 9], account: '土地',
      amounts: ['67,000', '0', '0', '25,000', '0', '0', '42,000', '0'],
    },
    entries: [
      [debit('group-receivable', 67_000), credit('land', 42_000), credit('land-sale-gain', 25_000)],
      [debit('land', 67_000), credit('group-payable', 67_000)],
      [debit('bank', 45_000, 'operating'), credit('service-sales', 45_000)],
      [debit('parent-wages', 22_000), credit('bank', 22_000, 'operating')],
      [debit('trade-receivable', 36_000), credit('service-sales', 36_000)],
      [debit('subsidiary-wages', 16_000), credit('bank', 16_000, 'operating')],
      [debit('subsidiary-capital', 100_000), debit('subsidiary-earnings', 20_000), credit('subsidiary-stock', 90_000), credit('minority', 30_000)],
      [debit('group-payable', 67_000), credit('group-receivable', 67_000)],
      [debit('land-sale-gain', 25_000), credit('land', 25_000)],
      [debit('minority-allocation', 5_000), credit('minority', 5_000)],
    ],
  },
  {
    id: 'g2c-equity-rollforward',
    source: { table: '当期の取引（円）', row: /配当.*14,500を配当とする決議.*10,000を支払/ },
    entries: [
      [debit('bank', 36_000, 'financing'), credit('capital', 24_000), credit('share-premium', 12_000)],
      [debit('earnings', 14_500), credit('dividend-payable', 14_500)],
      [debit('dividend-payable', 10_000), credit('bank', 10_000, 'financing')],
      [debit('earnings', 7_200), credit('voluntary-reserve', 7_200)],
      [debit('bank', 68_500, 'operating'), credit('service-sales', 68_500)],
      [debit('wages', 35_800), credit('bank', 35_800, 'operating')],
      [debit('fair-value-reserve', 1_900), credit('other-security', 1_900)],
    ],
  },
  {
    id: 'g2c-double-declining-threshold',
    source: { table: '3台の設備台帳（円）', row: /C（使用5年目）.*250,000.*223,000.*改定取得価額54,000/ },
    workpaper: {
      adjusting: [0, 1, 2], account: '備品減価償却累計額',
      amounts: ['0', '579,000', '0', '89,999', '0', '0', '0', '668,999'],
    },
    entries: [
      [debit('depreciation', 36_000), credit('accum-equipment', 36_000)],
      [debit('depreciation', 27_000), credit('accum-equipment', 27_000)],
      [debit('depreciation', 26_999), credit('accum-equipment', 26_999)],
    ],
  },
];

const expected: Record<string, { netIncome: string; assets: string; cash: string; balances: Record<string, string> }> =
  JSON.parse(readFileSync(new URL('../fixtures/grade-2-commercial.json', import.meta.url), 'utf8'));
const yen = new Intl.NumberFormat('ja-JP');

async function addEntry(page: Page, index: number, lines: Line[]) {
  await page.getByTestId('add-entry').click();
  const entry = page.getByTestId('entry-' + index);
  await expect(entry.getByTestId('amount-0')).toHaveValue('');
  for (const [lineIndex, line] of lines.entries()) {
    if (lineIndex > 1) await entry.getByTestId('add-line').click();
    await entry.getByTestId('account-' + lineIndex).selectOption(line.account);
    await entry.getByTestId('side-' + lineIndex).selectOption(line.side);
    await entry.getByTestId('amount-' + lineIndex).fill(String(line.amount));
    if (line.activity) await entry.getByTestId('activity-' + lineIndex).selectOption(line.activity);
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

test.describe.configure({ mode: 'parallel' });

for (const exercise of exercises) {
  test(exercise.id + 'を資料から白紙で解く', async ({ page }) => {
    await page.goto('/?lesson=' + exercise.id);
    await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', exercise.id);
    const source = page.getByRole('table', { name: exercise.source.table, exact: true });
    await expect(source.getByRole('row', { name: exercise.source.row })).toBeVisible();
    await page.getByTestId('start-from-blank').click();
    await expect(page.locator('#entries .entry')).toHaveCount(0);
    await expect(source).toBeVisible();

    for (const [index, lines] of exercise.entries.entries()) {
      if (index === exercise.beforeElimination) {
        const combined = await calculate(page);
        expect(combined.matchesExample).toBe(false);
        expect(combined.profitAndLoss.netIncome).toBe('68000');
        expect(combined.balanceSheet.assets.lines).toContainEqual({ account: 'land', amount: '67000' });
        expect(combined.balanceSheet.liabilities.total).toBe('127000');
      }
      await addEntry(page, index, lines);
      if (exercise.workpaper?.adjusting.includes(index)) {
        await page.getByTestId('entry-' + index).getByTestId('adjusting-entry').check();
      }
    }
    const actual = await calculate(page);
    const example = expected[exercise.id];
    expect(actual.matchesExample).toBe(true);
    expect(Object.fromEntries(actual.ledger.rows.map(row => [row.account, row.closing]))).toMatchObject(example.balances);
    await page.getByTestId('check-example').click();
    await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');
    await expect(page.getByTestId('pl-net-income')).toHaveText(yen.format(BigInt(example.netIncome)));
    await page.getByTestId('tab-bs').click();
    await expect(page.getByTestId('bs-assets')).toHaveText(yen.format(BigInt(example.assets)));
    await expect(page.getByTestId('bs-cash')).toHaveText(yen.format(BigInt(example.cash)));
    if (exercise.workpaper) {
      await page.getByTestId('show-workpaper').click();
      const row = page.locator('#workpaper-table').getByRole('row').filter({
        has: page.getByRole('rowheader', { name: exercise.workpaper.account, exact: true }),
      });
      await expect(row.getByRole('cell')).toHaveText(exercise.workpaper.amounts);
    }
  });
}
