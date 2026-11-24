import { expect, test, type Page } from '@playwright/test';
import { attachEvidence } from '../support/evidence.js';
import { reference, sortedReport } from '../support/reference.js';
import { readLessonCatalog, waitForExampleCalculation } from '../support/worksheet.js';

interface Statements {
  netIncome: number;
  assets: number;
  liabilities: number;
  equity: number;
  cash: number;
  openingCash: number;
  operating: number;
  investing: number;
  financing: number;
  netChange: number;
}

interface StatementLines {
  pl: Record<string, number>;
  bs: Record<string, number>;
}

const lessons: Array<Statements & { id: string; title: string; lines: StatementLines }> = [
  {
    id: 'credit-sale', title: '掛売上と売掛金の回収',
    netIncome: 120_000, assets: 420_000, liabilities: 0, equity: 420_000, cash: 390_000,
    openingCash: 300_000, operating: 90_000, investing: 0, financing: 0, netChange: 90_000,
    lines: { pl: { 売上: 120_000 }, bs: { 売掛金: 30_000, 資本金: 300_000 } },
  },
  {
    id: 'depreciation', title: '備品の購入と減価償却',
    netIncome: -60_000, assets: 440_000, liabilities: 0, equity: 440_000, cash: 260_000,
    openingCash: 500_000, operating: 0, investing: -240_000, financing: 0, netChange: -240_000,
    lines: { pl: { 減価償却費: 60_000 }, bs: { 備品: 240_000, 備品減価償却累計額: -60_000 } },
  },
  {
    id: 'bad-debt-allowance', title: '貸倒引当金の差額補充',
    netIncome: -3_000, assets: 345_000, liabilities: 0, equity: 345_000, cash: 100_000,
    openingCash: 100_000, operating: 0, investing: 0, financing: 0, netChange: 0,
    lines: { pl: { 貸倒引当金繰入: 3_000 }, bs: { 売掛金: 250_000, 貸倒引当金: -5_000 } },
  },
  {
    id: 'asset-sale', title: '備品の売却',
    netIncome: -15_000, assets: 145_000, liabilities: 0, equity: 145_000, cash: 145_000,
    openingCash: 100_000, operating: 0, investing: 45_000, financing: 0, netChange: 45_000,
    lines: { pl: { 固定資産売却損: 15_000 }, bs: { 備品: 0, 備品減価償却累計額: 0 } },
  },
  {
    id: 'construction', title: '建設仮勘定と建物の完成',
    netIncome: 0, assets: 560_000, liabilities: 160_000, equity: 400_000, cash: 260_000,
    openingCash: 400_000, operating: 0, investing: -300_000, financing: 160_000, netChange: -140_000,
    lines: { pl: { 収益合計: 0, 費用合計: 0 }, bs: { 建設仮勘定: 0, 建物: 300_000, 借入金: 160_000 } },
  },
  {
    id: 'manufacturing', title: '製造原価と売上原価',
    netIncome: 90_000, assets: 390_000, liabilities: 0, equity: 390_000, cash: 310_000,
    openingCash: 300_000, operating: 10_000, investing: 0, financing: 0, netChange: 10_000,
    lines: { pl: { 売上: 150_000, 売上原価: 60_000 }, bs: { 材料: 20_000, 仕掛品: 30_000, 製品: 30_000 } },
  },
];

async function expectStatements(page: Page, statements: Statements & { lines?: StatementLines }) {
  const { lines } = statements;
  const tabs = [
    { id: 'pl', numbers: { 'pl-net-income': statements.netIncome }, rows: lines?.pl },
    {
      id: 'bs',
      numbers: {
        'bs-assets': statements.assets,
        'bs-liabilities': statements.liabilities,
        'bs-total-equity': statements.equity,
        'bs-period-net-income': statements.netIncome,
        'bs-cash': statements.cash,
      },
      rows: lines?.bs,
    },
    {
      id: 'cs',
      numbers: {
        'cs-opening-cash': statements.openingCash,
        'cs-operating': statements.operating,
        'cs-investing': statements.investing,
        'cs-financing': statements.financing,
        'cs-net-change': statements.netChange,
        'cs-closing-cash': statements.cash,
      },
    },
  ];

  const formatter = new Intl.NumberFormat('ja-JP');
  for (const { id, numbers, rows } of tabs) {
    const tab = page.getByTestId(`tab-${id}`);
    const panel = page.getByTestId(`panel-${id}`);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toBeVisible();
    for (const [metric, expected] of Object.entries(numbers)) {
      await expect(panel.getByTestId(metric)).toHaveText(formatter.format(expected));
    }
    for (const [account, expected] of Object.entries(rows ?? {})) {
      const row = panel.getByRole('row').filter({
        has: page.getByRole('rowheader', { name: account, exact: true }),
      });
      await expect(row.getByRole('cell')).toHaveText(formatter.format(expected));
    }
  }
}

async function expectRejectedDraft(page: Page, code: string, entryId: string) {
  const [response] = await Promise.all([
    page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST',
    ),
    page.getByTestId('calculate').click(),
  ]);
  expect(response.status()).toBe(422);
  expect(await response.json()).toMatchObject({ code, entryId });
  await expect(page.getByTestId('calculation-error')).toBeVisible();
}

for (const lesson of lessons) {
  test(`${lesson.title}の3表と出典を表示する`, async ({ page }, testInfo) => {
    const initial = lesson.id === lessons[0].id ? lessons[1] : lessons[0];
    const [catalog] = await Promise.all([
      readLessonCatalog(page),
      page.goto(`/?lesson=${initial.id}`),
    ]);
    const title = page.getByTestId('lesson-title');
    await expect(title).toHaveAttribute('data-lesson-id', initial.id);

    const [report] = await Promise.all([
      waitForExampleCalculation(page, lesson.id),
      page.getByTestId(`lesson-${lesson.id}`).click(),
    ]);
    await expect(title).toBeVisible();
    await expect(title).toHaveText(lesson.title);
    await expect(title).toHaveAttribute('data-lesson-id', lesson.id);
    await expectStatements(page, lesson);

    const selected = catalog.get(lesson.id);
    if (!selected) throw new Error(`Missing lesson ${lesson.id}`);
    const sourceUrl = new URL(selected.source.url);
    expect(sourceUrl.protocol).toBe('https:');
    expect(sourceUrl.hostname).toBe('www.kentei.ne.jp');
    expect(sourceUrl.pathname).toMatch(/\.pdf$/i);
    const sourceLink = page.getByTestId('source-link');
    await expect(sourceLink).toHaveAccessibleName(selected.source.label);
    await expect(sourceLink).toHaveAttribute('href', selected.source.url);
    expect(report.status()).toBe(200);
    const actual = sortedReport(await report.json());
    const expected = reference(selected);
    expect(actual).toEqual(expected);
    await attachEvidence(testInfo, 'lesson-evidence', { lesson: selected, actual, expected, answers: {} });
  });
}

test('仕訳を編集し、貸借不一致を修正してから初期状態に戻す', async ({ page }) => {
  const initial = lessons[0];
  await page.goto('/');
  const netIncome = page.getByTestId('pl-net-income');
  await expect(netIncome).toBeVisible();
  await expect(netIncome).toHaveText('120,000');

  const opening = page.locator('#opening');
  await expect(opening.getByRole('table', { includeHidden: true })).toBeHidden();
  await opening.getByText('期首残高を見る', { exact: true }).click();
  await expect(opening.getByRole('row', { name: '現金 借方 300,000' })).toBeVisible();
  await expect(opening.getByRole('row', { name: '資本金 貸方 300,000' })).toBeVisible();

  const journal = page.getByTestId('journal');
  const sale = journal.getByTestId('entry-0');
  const debit = sale.getByTestId('amount-0');
  const calculate = page.getByTestId('calculate');
  await expect(debit).toHaveValue('120000');
  await debit.fill('119000');
  await expect(netIncome).toBeHidden();

  await expectRejectedDraft(page, 'UNBALANCED_ENTRY', 'sale');
  const error = page.getByTestId('calculation-error');
  await expect(error).toContainText('借方');
  await expect(error).toContainText('貸方');
  await expect(netIncome).toBeHidden();

  await sale.getByTestId('add-line').click();
  await sale.getByTestId('account-2').selectOption('accounts-receivable');
  await sale.getByTestId('side-2').selectOption('debit');
  await sale.getByTestId('amount-2').fill('1000');
  await calculate.click();
  await expect(error).toBeHidden();
  await expect(netIncome).toBeVisible();
  await expect(netIncome).toHaveText('120,000');
  await page.getByTestId('check-example').click();
  await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');

  await journal.getByTestId('add-entry').click();
  const entry = journal.getByTestId('entry-2');
  await entry.getByTestId('account-0').selectOption('cash');
  await entry.getByTestId('side-0').selectOption('debit');
  await entry.getByTestId('amount-0').fill('2000');
  await entry.getByTestId('activity-0').selectOption('operating');
  await entry.getByTestId('account-1').selectOption('sales');
  await entry.getByTestId('side-1').selectOption('credit');
  await entry.getByTestId('amount-1').fill('2000');
  await calculate.click();
  await expectStatements(page, {
    netIncome: 122_000, assets: 422_000, liabilities: 0, equity: 422_000, cash: 392_000,
    openingCash: 300_000, operating: 92_000, investing: 0, financing: 0, netChange: 92_000,
  });

  await page.getByTestId('reset').click();
  await expect(debit).toHaveValue('120000');
  await expect(sale.getByTestId('amount-2')).toHaveCount(0);
  await expect(entry).toHaveCount(0);
  await expectStatements(page, initial);

  const plTab = page.getByTestId('tab-pl');
  await page.getByTestId('tab-cs').press('ArrowRight');
  await expect(plTab).toBeFocused();
  await expect(plTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('panel-pl')).toBeVisible();
  await expect(page.getByTestId('panel-cs')).toBeHidden();
});

test('現金を普通預金へ振り替えるとBSの内訳が変わり、CSの現金合計は一致する', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
  await page.getByTestId('add-entry').click();
  const transfer = page.getByTestId('entry-2');
  await transfer.getByTestId('account-0').selectOption('bank-deposits');
  await transfer.getByTestId('account-1').selectOption('cash');
  await transfer.getByTestId('amount-0').fill('１０，０００');
  await transfer.getByTestId('amount-1').fill('10000');
  await transfer.getByTestId('activity-0').selectOption('transfer');
  await transfer.getByTestId('activity-1').selectOption('operating');

  const entryId = await transfer.getAttribute('data-entry-id');
  if (!entryId) throw new Error('Missing transfer entry ID.');
  await expectRejectedDraft(page, 'CASH_TRANSFER_UNBALANCED', entryId);
  await expect(transfer).toHaveAttribute('aria-invalid', 'true');
  await transfer.getByTestId('activity-1').selectOption('transfer');
  await page.getByTestId('calculate').click();

  await expectStatements(page, {
    ...lessons[0],
    lines: { pl: { 売上: 120_000 }, bs: { 現金: 380_000, 普通預金: 10_000, 売掛金: 30_000 } },
  });
});

test('大きな整数金額を桁落ちせず3表に反映する', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
  const sale = page.getByTestId('entry-0');
  await sale.getByTestId('amount-0').fill('9007199254740993');
  await sale.getByTestId('amount-1').fill('9,007,199,254,740,993');
  await page.getByTestId('calculate').click();

  await expect(page.getByTestId('pl-net-income')).toHaveText('9,007,199,254,740,993');
  await page.getByTestId('tab-bs').click();
  await expect(page.getByTestId('bs-assets')).toHaveText('9,007,199,255,040,993');
  await expect(page.getByTestId('bs-period-net-income')).toHaveText('9,007,199,254,740,993');
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('390,000');
});

test('390px幅でも教材の選択と3表の切り替えができる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByTestId('lesson-credit-sale')).toBeVisible();
  const gradeTwo = page.getByTestId('grade-2');
  await gradeTwo.click();
  await expect(gradeTwo).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('lesson-credit-sale')).toBeHidden();
  await expect(page.getByTestId('lesson-manufacturing')).toBeVisible();
  await page.getByTestId('lesson-construction').click();
  await expect(page.getByRole('heading', { name: '建設仮勘定と建物の完成', exact: true })).toBeVisible();
  await expectStatements(page, lessons[4]);
  await expect.poll(() => page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  })).toBe(0);
});

test('入力が原因のCoreの拒否を、計算サービスの停止ではなく422で返す', async ({ request }) => {
  // The opening accepts 1024 digits for a debit and 1023 for a credit, so eleven credits balance one debit of
  // 1024 nines. A journal adding 1 then makes a total of 1025 characters, which Core rejects with LIMIT_RESULT.
  const credits = [
    'bank', 'trade-receivable', 'subsidiary-stock', 'equipment', 'trade-payable', 'capital', 'earnings',
    'subsidiary-capital', 'subsidiary-earnings', 'minority', 'minority-allocation',
  ];
  const opening = [
    { account: 'goodwill', side: 'debit', amount: '9'.repeat(1024) },
    ...credits.map((account, index) => ({ account, side: 'credit', amount: index < 10 ? '9'.repeat(1023) : '9' })),
  ];
  const data = {
    lessonId: 'g2c-second-year-consolidated-worksheet',
    opening,
    entries: [{ id: 'add-one', memo: '1円を加える', lines: [
      { account: 'goodwill', side: 'debit', amount: '1' },
      { account: 'service-sales', side: 'credit', amount: '1' },
    ] }],
  };
  const response = await request.post('/api/calculate', { data });
  expect(response.status()).toBe(422);
  expect(await response.json()).toEqual({
    code: 'CORE_REJECTED',
    message: '入力をCoreが受け付けませんでした。内容を確認してください。',
    coreCode: 'LIMIT_RESULT',
  });

  // Without the extra yen the same opening is accepted.
  await expect(await request.post('/api/calculate', { data: { ...data, entries: [] } })).toBeOK();
});
