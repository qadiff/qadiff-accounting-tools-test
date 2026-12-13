import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { addJournalEntry, calculate, fillJournalLines, openLesson } from '../support/journal.js';
import type { Lesson, WebReport } from '../support/reference.js';
import { allowanceLesson, clickForResponse, postAllowance } from '../support/requests.js';

interface ClosedPeriod {
  summaryAccount: string;
  closingAccount: string;
  statements: Omit<WebReport, 'ledger' | 'matchesExample'>;
  unadjusted: WebReport['ledger'];
  adjusted: WebReport['ledger'];
  closed: WebReport['ledger'];
  closingEntries: { id: string; postings: WebReport['ledger']['carryForward'] }[];
  nextOpening: Lesson['opening'];
}

async function closePeriod(page: Page): Promise<ClosedPeriod> {
  const response = await clickForResponse(page.getByTestId('close-period'), 'POST', '/api/close-period');
  expect(response.status()).toBe(200);
  await expect(page.getByTestId('closing-status')).toHaveText('締切仕訳と翌期首の残高を計算しました。');
  return response.json();
}

async function downloadRecord(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-period').click(),
  ]);
  return JSON.parse(await readFile(await download.path(), 'utf8'));
}

test('問題文から求めた整理前後の残高を初期仕訳の締切結果と照合する', async ({ request }) => {
  const response = await request.get('/api/lessons');
  await expect(response).toBeOK();
  const catalog: Lesson[] = await response.json();
  const balances = [
    // Lesson, account, signed balances before and after adjustment.
    ['depreciation', 'accumulated-depreciation', '0', '-60000'],
    ['bad-debt-allowance', 'bad-debt-allowance', '-2000', '-5000'],
    ['g3-allowance-estimate', 'allowance', '-1200', '-3000'],
    ['g3-three-account-inventory', 'purchases', '43000', '40000'],
    ['g3-corporate-tax-settlement', 'income-tax-payable', '0', '-26600'],
    ['g3-supplies-at-close', 'communications', '6400', '4650'],
    ['g3-accrued-income-expenses', 'interest-expense', '0', '6000'],
    ['g2c-closing-reports', 'wages-payable', '0', '-6000'],
    ['g2c-bank-reconciliation', 'bank', '100000', '102500'],
    ['g2c-midyear-equipment-sale', 'depreciation', '20000', '20000'],
    ['g2i-material-stocktake', 'materials', '5760', '5400'],
    ['g1r-equity-method', 'associate-investment', '57300', '73500'],
  ];
  for (const [lessonId, account, before, after] of balances) {
    const lesson = catalog.find(item => item.id === lessonId)!;
    const close = await request.post('/api/close-period', {
      data: { lessonId, entries: lesson.entries, closingAccount: lesson.closingAccount },
    });
    await expect(close).toBeOK();
    const { unadjusted, adjusted }: ClosedPeriod = await close.json();
    const balance = (ledger: WebReport['ledger']) => ledger.rows.find(row => row.account === account)?.closing ?? '0';
    expect([balance(unadjusted), balance(adjusted)], lessonId).toEqual([before, after]);
  }
});

test('貸倒引当金の差額は精算表の修正記入に入り、整理の指定を外すと照合に失敗する', async ({ page }) => {
  const lessonId = 'g3-allowance-estimate';
  await openLesson(page, lessonId);
  const flag = page.getByTestId('entry-0').getByTestId('adjusting-entry');
  await expect(flag).toBeChecked();
  await page.getByTestId('show-workpaper').click();
  const row = page.locator('#workpaper-table').getByRole('row').filter({
    has: page.getByRole('rowheader', { name: '貸倒引当金', exact: true }),
  });
  await expect(row.getByRole('cell')).toHaveText(['0', '1,200', '0', '1,800', '0', '0', '0', '3,000']);
  await flag.uncheck();
  expect((await calculate(page, lessonId)).matchesExample).toBe(false);
  await expect(page.getByTestId('show-workpaper')).toBeHidden();
  await flag.check();
  expect((await calculate(page, lessonId)).matchesExample).toBe(true);
});

test('締切前の3表を保持し、締切済み元帳と次期の実残高をつなぐ', async ({ page }) => {
  const lessonId = 'g3-closing-and-carryforward';
  await page.setViewportSize({ width: 390, height: 844 });
  await openLesson(page, lessonId);
  await expect(page.getByTestId('pl-net-income')).toHaveText('7,800');
  const record = await closePeriod(page);
  expect(record.statements).toMatchObject({
    profitAndLoss: { netIncome: '7800' },
    balanceSheet: { cashAndEquivalents: '68800', totalEquity: '63800' },
    cashFlow: { openingCash: '48000', operating: '20800', closingCash: '68800' },
  });
  expect(record.closingEntries).toHaveLength(2);
  expect(record.closingAccount).toBe('retained');
  expect(record.closingEntries[1].postings).toHaveLength(2);
  expect(record.closingEntries[1].postings).toEqual(expect.arrayContaining([
    { account: record.summaryAccount, unit: 'JPY', amount: '7800' },
    { account: 'retained', unit: 'JPY', amount: '-7800' },
  ]));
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
  await page.getByTestId('tab-bs').click();
  await expect(page.getByTestId('bs-period-net-income')).toHaveText('7,800');
  await expect(page.getByTestId('bs-total-equity')).toHaveText('63,800');
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-operating')).toHaveText('20,800');
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('68,800');
  await expect(page.getByTestId('add-entry')).toBeDisabled();

  await page.reload();
  await expect(page.getByTestId('period-label')).toHaveText('第1期 · 締切済み');
  await expect(page.getByTestId('add-entry')).toBeDisabled();
  await expect(page.getByTestId('pl-net-income')).toHaveText('7,800');
  const downloaded = await downloadRecord(page);
  expect(downloaded).toMatchObject({
    period: 1,
    numberCulture: 'ja-JP',
    input: { lessonId, opening: expect.arrayContaining([{ account: 'retained', side: 'credit', amount: '6000' }]) },
  });
  expect(downloaded.input.entries).toHaveLength(4);
  expect(downloaded.result).toEqual(record);

  await page.getByTestId('start-next-period').click();
  await expect(page.getByTestId('period-label')).toHaveText('第2期 · 入力中');
  await page.reload();
  await expect(page.getByTestId('period-label')).toHaveText('第2期 · 入力中');
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
  await expect(page.locator('#opening-table').getByRole('row', { name: /繰越利益剰余金.*貸方.*13,800/ })).toBeVisible();
  await expect(page.getByTestId('entry-0')).toHaveCount(0);
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('68,800');

  const entry = await addJournalEntry(page, 0);
  await fillJournalLines(entry, [['cash', 'debit', 2000, 'operating'], ['fee', 'credit', 2000]]);
  await calculate(page, lessonId, 1);
  await expect(page.getByTestId('cs-closing-cash')).toHaveText('70,800');
  const next = await closePeriod(page);
  expect(next.nextOpening).toContainEqual({ account: 'retained', side: 'credit', amount: '15800' });
  await page.reload();
  await expect(page.getByTestId('period-label')).toHaveText('第2期 · 締切済み');
  await expect(page.getByTestId('entry-0').getByTestId('amount-0')).toHaveValue('2000');
  await expect(page.getByTestId('entry-0').getByTestId('amount-0')).toBeDisabled();
  await page.getByTestId('closed-period').selectOption('0');
  await expect(page.getByTestId('next-opening').getByRole('row', { name: /繰越利益剰余金.*13,800/ })).toBeVisible();
  expect(await downloadRecord(page)).toEqual(downloaded);
});

test('締切済みの仕訳は数値書式が変更されても再解釈せず、再開操作は教材単位に限る', async ({ page, baseURL }) => {
  await openLesson(page, allowanceLesson);
  await closePeriod(page);
  await openLesson(page, 'credit-sale');
  const entry = page.getByTestId('entry-0');
  await entry.getByTestId('amount-1').fill('120,000');
  await closePeriod(page);
  await page.context().addCookies([{ name: 'number-culture', value: 'de-DE', url: baseURL! }]);
  await page.reload();
  await expect(entry.getByTestId('amount-1')).toHaveValue('120,000');
  await expect(entry.locator('.entry-balance')).toHaveText('借方 120.000 ／ 貸方 120.000');
  expect((await downloadRecord(page)).numberCulture).toBe('ja-JP');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByTestId('restart-lesson').click();
  await expect(page.getByTestId('add-entry')).toBeDisabled();
  page.once('dialog', dialog => dialog.accept());
  await page.getByTestId('restart-lesson').click();
  await page.reload();
  await expect(page.getByTestId('period-label')).toHaveText('第1期 · 入力中');
  await expect(page.getByTestId('add-entry')).toBeEnabled();
  await expect(page.getByTestId('download-period')).toBeHidden();
  await openLesson(page, allowanceLesson);
  await expect(page.getByTestId('period-label')).toHaveText('第1期 · 締切済み');
});

test('タブの保存領域が使えなくても締切結果の表示とダウンロードを続けられる', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError'); };
  });
  await openLesson(page, 'credit-sale');
  const result = await closePeriod(page);
  await expect(page.locator('#period-storage-warning')).toBeVisible();
  await expect(page.getByTestId('add-entry')).toBeDisabled();
  expect((await downloadRecord(page)).result).toEqual(result);
});

test('締切に失敗した仕訳を直すとエラーが消え、再計算と締切をやり直せる', async ({ page }) => {
  await openLesson(page, 'credit-sale');
  const credit = page.getByTestId('entry-0').getByTestId('amount-1');
  const status = page.getByTestId('closing-status');
  await credit.fill('110000');
  const response = await clickForResponse(page.getByTestId('close-period'), 'POST', '/api/close-period');
  expect(response.status()).toBe(422);
  const { message } = await response.json();
  await expect(status).toHaveText(message);
  await credit.fill('120000');
  await expect(status).toBeEmpty();
  await calculate(page, 'credit-sale');
  await expect(status).toBeEmpty();
  await closePeriod(page);
});

for (const damage of ['JSON構文エラー', '締切後の元帳なし', '資産明細なし', '参照先の仕訳なし']) {
  test(`壊れた締切記録（${damage}）は警告を出し、初期仕訳から再度締め切れる`, async ({ page }) => {
    await openLesson(page, 'credit-sale');
    await closePeriod(page);
    await page.evaluate(damage => {
      const key = Object.keys(sessionStorage).find(name => name.endsWith(':credit-sale'))!;
      const saved = JSON.parse(sessionStorage.getItem(key)!);
      const { result } = saved.history[0];
      if (damage === '締切後の元帳なし') delete result.closed;
      if (damage === '資産明細なし') delete result.statements.balanceSheet.assets.lines;
      if (damage === '参照先の仕訳なし') {
        result.accountLedgers.find((book: { lines: unknown[] }) => book.lines.length).lines[0].entry = 'missing';
      }
      sessionStorage.setItem(key, damage === 'JSON構文エラー' ? '{' : JSON.stringify(saved));
    }, damage);
    await page.reload();
    await expect(page.locator('#period-storage-warning')).toBeVisible();
    await expect(page.getByTestId('period-label')).toHaveText('第1期 · 入力中');
    await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
    await closePeriod(page);
    await page.reload();
    await expect(page.getByTestId('period-label')).toHaveText('第1期 · 締切済み');
    await expect(page.locator('#period-storage-warning')).toBeHidden();
  });
}

test('途中の締切記録が壊れていたら、直前までの連続した記録を残す', async ({ page }) => {
  await openLesson(page, 'credit-sale');
  const first = await closePeriod(page);
  for (let period = 2; period <= 3; period++) {
    await page.getByTestId('start-next-period').click();
    await closePeriod(page);
  }
  await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find(name => name.endsWith(':credit-sale'))!;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    delete saved.history[1].result.closed.rows;
    sessionStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator('#period-storage-warning')).toBeVisible();
  await expect(page.getByTestId('period-label')).toHaveText('第1期 · 締切済み');
  await expect(page.getByTestId('closed-period').locator('option')).toHaveCount(1);
  expect((await downloadRecord(page)).result).toEqual(first);
  await page.getByTestId('start-next-period').click();
  await page.reload();
  await expect(page.getByTestId('period-label')).toHaveText('第2期 · 入力中');
  await expect(page.locator('#period-storage-warning')).toBeHidden();
});

test('貸倒引当金を戻し入れ、整理前後・締切後・翌期首まで計算する', async ({ page }) => {
  await openLesson(page, allowanceLesson);
  await expect(page.getByTestId('calculation-status')).toHaveText('3表を更新しました。');
  const percentage = page.getByTestId('allowance-rate');
  const calculate = page.getByTestId('calculate-allowance');
  await percentage.fill('101');
  await calculate.click();
  await expect(page.getByTestId('allowance-status')).toContainText('0〜100％');
  await percentage.fill('6');
  await calculate.click();
  await expect(page.getByTestId('allowance-increase')).toHaveText('300');
  await expect(page.getByTestId('allowance-proposal').getByRole('row', { name: /貸倒引当金繰入.*300/ })).toBeVisible();

  await percentage.fill('2.50');
  const proposal = await (await clickForResponse(calculate, 'POST', '/api/adjust-allowance')).json();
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
    .find(item => item.account === 'allowance')?.closing;
  expect([row('unadjusted'), row('adjusted'), row('closed')]).toEqual(['-4500', '-2000', '-2000']);
  expect(record.statements).toMatchObject({
    profitAndLoss: { netIncome: '2500' }, balanceSheet: { assets: { total: '118000' } },
    cashFlow: { operating: '20000', closingCash: '40000' },
  });
  expect(record.closed.carryForward).not.toContainEqual(expect.objectContaining({ account: 'allowance-reversal' }));
  await page.reload();
  await expect(percentage).toHaveValue('2.50');
  await expect(percentage).toBeDisabled();
  const saved = await downloadRecord(page);
  expect(saved.allowanceAdjustments).toEqual([{ allowanceRate: '2.50', ...proposal }]);
  expect(saved.allowanceAdjustments[0]).toMatchObject({
    entry: { id: saved.input.entries[1].id }, roundingRevision: expect.any(Number),
    rateInput: { amount: '80000', rounding: { mode: expect.any(String), scale: 0 } },
    rateResult: { amount: '2000', exactNumerator: expect.any(String), exactDenominator: expect.any(String) },
  });
  await page.getByTestId('start-next-period').click();
  await expect(page.locator('#opening-table').getByRole('row', { name: /貸倒引当金.*貸方.*2,000/ })).toBeVisible();
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
});

test('仕訳案の削除で根拠も除き、採用後の手修正は元の計算と分けて記録する', async ({ page }) => {
  await openLesson(page, allowanceLesson);
  const rate = page.getByTestId('allowance-rate');
  const entry = page.getByTestId('entry-1');
  for (const text of ['6', '2.5']) {
    await rate.fill(text);
    await page.getByTestId('calculate-allowance').click();
    await page.getByTestId('apply-allowance').click();
    if (text === '6') await entry.getByTestId('remove-entry').click();
  }
  await entry.getByTestId('amount-0').fill('2400');
  await entry.getByTestId('amount-1').fill('2400');
  await closePeriod(page);
  const saved = await downloadRecord(page);
  expect(saved.allowanceAdjustments).toHaveLength(1);
  expect(saved.allowanceAdjustments[0].entry.lines[0].amount).toBe('2500');
  expect(saved.input.entries[1].lines[0].amount).toBe('2400');
});

test('貸倒引当金の調整額が0円でも現金振替の片側だけの指定を拒否する', async ({ request }) => {
  const collection = (activity: string) => ({ id: 'collection', memo: '', lines: [
    { account: 'cash', side: 'debit', amount: '20000', activity },
    { account: 'ar', side: 'credit', amount: '20000' },
  ] });
  for (const rate of ['5.625', '2.5']) {
    const invalid = await postAllowance(request, [collection('transfer')], rate);
    expect(invalid.status()).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: 'CASH_TRANSFER_UNBALANCED', entryId: 'collection' });
  }
  const valid = await postAllowance(request, [collection('operating')], '5.625');
  await expect(valid).toBeOK();
  const result = await valid.json();
  expect(result).toMatchObject({ required: '4500', increase: '0', reversal: '0' });
  expect(result).not.toHaveProperty('entry');
});

test('貸倒引当金の残高がない期首では既存額を0として補充し、桁の大きい売掛金もCoreで計算する', async ({ request }) => {
  // The opening has no allowance row. 100,000 × 2% = 2,000 exactly, so no rounding setting changes the result.
  const post = (receivable: string) => request.post('/api/adjust-allowance', {
    data: {
      lessonId: 'g3-bad-debt-allowance-reversal',
      opening: [
        { account: 'ar', side: 'debit', amount: receivable },
        { account: 'capital', side: 'credit', amount: receivable },
      ],
      entries: [],
      allowanceRate: '2',
    },
  });
  const response = await post('100000');
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({ receivables: '100000', existing: '0', required: '2000', increase: '2000', reversal: '0' });
  expect(result.entry.lines).toMatchObject([
    { account: 'allowance-charge', side: 'debit', amount: '2000' },
    { account: 'allowance', side: 'credit', amount: '2000' },
  ]);

  // An 80-digit receivable gives a 78-digit target. Core calculates it; only the proposed journal line, which
  // learners enter with at most 18 digits, is refused.
  const large = await post('1' + '0'.repeat(79));
  expect(large.status()).toBe(400);
  expect(await large.json()).toMatchObject({ code: 'ALLOWANCE_LIMIT' });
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
