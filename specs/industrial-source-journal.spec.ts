import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { WebReport } from '../support/reference.js';

interface Golden {
  netIncome: string;
  assets: string;
  liabilities: string;
  cash: string;
  operating: string;
  balances: Record<string, string>;
}

const expectations: Record<string, Golden> = JSON.parse(
  readFileSync(new URL('../fixtures/grade-2-industrial.json', import.meta.url), 'utf8'),
);
const yen = new Intl.NumberFormat('ja-JP');
const format = (amount: string) => yen.format(BigInt(amount));

type Draft = [memo: string, amounts: Record<string, number>, isAdjustment?: boolean];
const source = (page: Page, title: string) => page.getByRole('table', { name: title, exact: true });

function integers(cells: string[]): number[] {
  return cells.flatMap(cell => [...cell.matchAll(/[0-9][0-9,]*/g)].map(match => Number(match[0].replaceAll(',', ''))));
}

async function numbers(table: Locator, rowName: string): Promise<number[]> {
  const row = table.getByRole('row').filter({ has: table.page().getByRole('rowheader', { name: rowName, exact: true }) });
  await expect(row).toBeVisible();
  return integers(await row.getByRole('cell').allTextContents());
}

async function openBlank(page: Page, id: string) {
  await page.goto('/?lesson=' + id);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', id);
  await page.getByTestId('start-from-blank').click();
  await expect(page.locator('#entries .entry')).toHaveCount(0);
  await expect(page.getByTestId('example-result')).toBeEmpty();
}

async function enterDrafts(page: Page, drafts: Draft[]) {
  for (const [draftIndex, [memo, amounts, isAdjustment]] of drafts.entries()) {
    await page.getByTestId('add-entry').click();
    const entry = page.getByTestId('entry-' + draftIndex);
    await entry.getByRole('textbox', { name: /摘要/ }).fill(memo);
    if (isAdjustment) await entry.getByTestId('adjusting-entry').check();
    const lines = Object.entries(amounts);
    for (let row = 2; row < lines.length; row++) await entry.getByTestId('add-line').click();
    for (const [index, [account, amount]] of lines.entries()) {
      await entry.getByTestId('account-' + index).selectOption(account);
      await entry.getByTestId('side-' + index).selectOption(amount > 0 ? 'debit' : 'credit');
      await entry.getByTestId('amount-' + index).fill(String(Math.abs(amount)));
      if (account === 'cash') await entry.getByTestId('activity-' + index).selectOption('operating');
    }
    await expect(entry.locator('.entry-balance')).toHaveAttribute('data-state', 'balanced');
  }
}

async function checkDraft(page: Page, id: string) {
  const responsePromise = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST',
  );
  await page.getByTestId('calculate').click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ lessonId: id });
  const report: WebReport = await response.json();
  const expected = expectations[id];
  expect(report.profitAndLoss.netIncome).toBe(expected.netIncome);
  expect(report.balanceSheet.assets.total).toBe(expected.assets);
  expect(report.balanceSheet.liabilities.total).toBe(expected.liabilities);
  expect(report.cashFlow.closingCash).toBe(expected.cash);
  expect(report.cashFlow.operating).toBe(expected.operating);
  expect(report.cashFlow.investing).toBe('0');
  expect(report.cashFlow.financing).toBe('0');
  expect(report.matchesExample).toBe(true);
  expect(Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing]))).toMatchObject(expected.balances);
  await expect(page.getByTestId('pl-net-income')).toHaveText(format(expected.netIncome));
  await page.getByTestId('tab-bs').click();
  await expect(page.getByTestId('bs-assets')).toHaveText(format(expected.assets));
  await expect(page.getByTestId('bs-liabilities')).toHaveText(format(expected.liabilities));
  await page.getByTestId('tab-cs').click();
  await expect(page.getByTestId('cs-operating')).toHaveText(format(expected.operating));
  await expect(page.getByTestId('cs-closing-cash')).toHaveText(format(expected.cash));
  await page.getByTestId('check-example').click();
  await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');
  return report;
}

test('購入・運送・出庫の証憑から購入副費差異を売上原価へ振り替える', async ({ page }) => {
  const id = 'g2i-purchase-freight-close';
  await openBlank(page, id);
  const table = source(page, '購入・製造・販売の証憑');
  const [purchased, price] = await numbers(table, '仕入請求書');
  const [freightRate] = await numbers(table, '購入副費の予定表');
  const [actualFreight] = await numbers(table, '運送会社の領収書');
  const [issued] = await numbers(table, '材料出庫票');
  const [completed] = await numbers(table, '完成報告書');
  const [sold, salePrice] = await numbers(table, '販売伝票');
  const payable = purchased * price;
  const plannedFreight = payable * freightRate / 100;
  const receipt = payable + plannedFreight;
  const production = receipt * issued / purchased;
  const cogs = production * sold / completed;
  const variance = actualFreight - plannedFreight;
  await enterDrafts(page, [
    ['受入', { materials: receipt, payable: -payable, 'material-freight': -plannedFreight }],
    ['運送', { 'material-freight': actualFreight, cash: -actualFreight }],
    ['出庫', { wip: production, materials: -production }],
    ['完成', { finished: production, wip: -production }],
    ['販売', { cash: sold * salePrice, sales: -sold * salePrice }],
    ['売上原価', { cogs, finished: -cogs }],
    ['購入副費差異', { 'purchase-variance': variance, 'material-freight': -variance }, true],
    ['差異振替', { cogs: variance, 'purchase-variance': -variance }, true],
  ]);
  await checkDraft(page, id);
});

test('作業票と給与台帳から消費賃金・支払い・販売原価を記帳する', async ({ page }) => {
  const id = 'g2i-payroll-job-close';
  await openBlank(page, id);
  const times = source(page, '工員の作業票');
  const [firstRate, firstDirect, firstCleaning, firstWaiting] = await numbers(times, '甲');
  const [secondRate, secondDirect, secondCleaning, secondWaiting] = await numbers(times, '乙');
  const table = source(page, '給与台帳と生産・販売記録');
  const [openingLiability] = await numbers(table, '前月末の未払賃金');
  const [endingLiability] = await numbers(table, '当月末の未払賃金');
  const [withheld] = await numbers(table, '支給時の控除額');
  const [completed] = await numbers(table, '完成報告書');
  const [sold, salePrice] = await numbers(table, '現金売上伝票');
  const direct = firstRate * firstDirect + secondRate * secondDirect;
  const indirect = firstRate * (firstCleaning + firstWaiting) + secondRate * (secondCleaning + secondWaiting);
  const production = direct + indirect;
  const paid = production + openingLiability - endingLiability;
  const cogs = production * sold / completed;
  await enterDrafts(page, [
    ['賃金の発生', { wages: production, accrued: -production }],
    ['給与の支給', { accrued: paid, cash: withheld - paid, 'tax-held': -withheld }],
    ['直接・間接作業', { wip: direct, overhead: indirect, wages: -production }],
    ['間接費配賦', { wip: indirect, overhead: -indirect }],
    ['完成', { finished: production, wip: -production }],
    ['販売', { cash: sold * salePrice, sales: -sold * salePrice }],
    ['売上原価', { cogs, finished: -cogs }],
  ]);
  await checkDraft(page, id);
});

test('補助部門費を製造部門と注文へ流し、過大配賦を売上原価から減額する', async ({ page }) => {
  const id = 'g2i-departments-order-close';
  await openBlank(page, id);
  const departments = source(page, '部門費の集計表');
  const [cut, cutArea, cutPower, plannedCut, plannedCutHours] = await numbers(departments, '切断');
  const [assembly, assemblyArea, assemblyPower, plannedAssembly, plannedAssemblyHours] = await numbers(departments, '組立');
  const [power, powerArea] = await numbers(departments, '動力');
  const [rent] = await numbers(departments, '工場共通賃料');
  const orders = source(page, '製造指図書と販売資料');
  const [materialRate, laborRate] = integers(await orders.getByRole('columnheader').allTextContents());
  const [materialA, laborA, cutA, assemblyA, completed, sold, salePrice] = await numbers(orders, 'A');
  const [materialB, laborB, cutB, assemblyB] = await numbers(orders, 'B');
  const floor = cutArea + assemblyArea + powerArea;
  const allocatedCut = cut + rent * cutArea / floor;
  const allocatedAssembly = assembly + rent * assemblyArea / floor;
  const allocatedPower = power + rent * powerArea / floor;
  const actualPowerCut = allocatedPower * cutPower / (cutPower + assemblyPower);
  const actualPowerAssembly = allocatedPower - actualPowerCut;
  const cutRate = plannedCut / plannedCutHours;
  const assemblyRate = plannedAssembly / plannedAssemblyHours;
  const appliedCut = cutRate * (cutA + cutB);
  const appliedAssembly = assemblyRate * (assemblyA + assemblyB);
  const varianceCut = appliedCut - allocatedCut - actualPowerCut;
  const varianceAssembly = appliedAssembly - allocatedAssembly - actualPowerAssembly;
  const variance = varianceCut + varianceAssembly;
  const materialCost = (materialA + materialB) * materialRate;
  const laborCost = (laborA + laborB) * laborRate;
  const orderA = materialA * materialRate + laborA * laborRate;
  const orderB = materialB * materialRate + laborB * laborRate;
  const appliedA = cutA * cutRate + assemblyA * assemblyRate;
  const appliedB = cutB * cutRate + assemblyB * assemblyRate;
  const completedCost = orderA + appliedA;
  const cogs = completedCost * sold / completed;
  await enterDrafts(page, [
    ['一次集計', { cut: allocatedCut, assembly: allocatedAssembly, power: allocatedPower, accrued: -(cut + assembly + power + rent) }],
    ['二次配賦', { cut: actualPowerCut, assembly: actualPowerAssembly, power: -allocatedPower }],
    ['入荷', { materials: materialCost, payable: -materialCost }],
    ['指図書の直接費', { 'wip-a': orderA, 'wip-b': orderB, materials: -materialCost, accrued: -laborCost }],
    ['指図書への配賦', { 'wip-a': appliedA, 'wip-b': appliedB, cut: -appliedCut, assembly: -appliedAssembly }],
    ['配賦差異', { cut: varianceCut, assembly: varianceAssembly, 'overhead-variance': -variance }, true],
    ['A完成', { 'finished-a': completedCost, 'wip-a': -completedCost }],
    ['掛売上', { rec: sold * salePrice, sales: -sold * salePrice }],
    ['予定売上原価', { cogs, 'finished-a': -cogs }],
    ['配賦差異を締切', { 'overhead-variance': variance, cogs: -variance }, true],
  ]);
  await checkDraft(page, id);
  await page.getByTestId('show-books').click();
  await page.getByRole('combobox', { name: '元帳の勘定科目' }).selectOption('cogs');
  await expect(page.locator('#account-ledger').getByRole('row', { name: /配賦差異を締切/ })).toContainText('2,800');
  await page.getByTestId('close-period').click();
  const closing = page.getByTestId('closing-balances');
  const closingRow = (account: string) => closing.getByRole('row').filter({
    has: page.getByRole('rowheader', { name: account, exact: true }),
  }).getByRole('cell');
  await expect(closingRow('売上原価')).toHaveText(['50,400', '47,600', '0']);
  await expect(closingRow('繰越利益剰余金')).toHaveText(['0', '0', '-36,400']);
  await page.getByTestId('start-next-period').click();
  await expect(page.locator('#opening-table').getByRole('row', { name: /仕掛品・B/ })).toContainText('45,200');
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
});

for (const method of ['average', 'fifo'] as const) {
  test(`正常減損と月初・月末仕掛品から完成原価と売上原価を計算する (${method})`, async ({ page }) => {
    const id = `g2i-shrinkage-${method}-close`;
    await openBlank(page, id);
    const physical = source(page, '工程の数量報告');
    const [openingUnits, openingProgress] = await numbers(physical, '月初仕掛品');
    const [input] = await numbers(physical, '当月投入');
    const [shrinkage] = await numbers(physical, '投入直後の正常減損');
    const [completed] = await numbers(physical, '当月完成');
    const [endingUnits, endingProgress] = await numbers(physical, '月末仕掛品');
    const costs = source(page, '製造原価と販売の資料');
    const [openingMaterials, openingConversion] = await numbers(costs, '月初仕掛品原価');
    // The row gives a per-kg charge, a total of machine hours and a per-hour charge.
    const [, materialRate, hours, hourlyRate] = await numbers(costs, '当月発生（全額未払い）');
    const [sold, salePrice] = await numbers(costs, '現金販売');
    const materials = input * materialRate;
    const conversion = hours * hourlyRate;
    const endingConversionUnits = endingUnits * endingProgress / 100;
    expect(openingUnits + input - shrinkage).toBe(completed + endingUnits);
    let finishedCost, cogs;
    if (method === 'fifo') {
      const openingRemainder = openingUnits * (100 - openingProgress) / 100;
      const newFinished = completed - openingUnits;
      const materialPerUnit = materials / (input - shrinkage);
      const conversionPerUnit = conversion / (openingRemainder + newFinished + endingConversionUnits);
      const openingFinishedCost = openingMaterials + openingConversion + openingRemainder * conversionPerUnit;
      finishedCost = openingFinishedCost + newFinished * (materialPerUnit + conversionPerUnit);
      cogs = openingFinishedCost + (sold - openingUnits) * (materialPerUnit + conversionPerUnit);
    } else {
      const materialPerUnit = (openingMaterials + materials) / (completed + endingUnits);
      const conversionPerUnit = (openingConversion + conversion) / (completed + endingConversionUnits);
      finishedCost = completed * (materialPerUnit + conversionPerUnit);
      cogs = sold * (materialPerUnit + conversionPerUnit);
    }
    await enterDrafts(page, [
      ['原料投入', { wip: materials, payable: -materials }],
      ['加工費', { wip: conversion, accrued: -conversion }],
      ['完成', { finished: finishedCost, wip: -finishedCost }],
      ['現金売上', { cash: sold * salePrice, sales: -sold * salePrice }],
      ['販売分の原価', { cogs, finished: -cogs }],
    ]);
    await checkDraft(page, id);
  });
}

for (const plan of ['single', 'partial'] as const) {
  test(`標準作業時間と月末仕掛品を計算し、費目別差異を締め切る (${plan})`, async ({ page }) => {
    const id = `g2i-standard-${plan}-wip-close`;
    await openBlank(page, id);
    const card = source(page, '標準原価カード');
    const [, kgPerItem, materialRate] = await numbers(card, '直接材料');
    const [, minutesPerItem, laborRate] = await numbers(card, '直接労務');
    const [overheadRate] = await numbers(card, '製造間接費');
    const actual = source(page, '当月の実際資料');
    const [actualKg, actualMaterialRate] = await numbers(actual, '材料出庫票');
    const [actualHours, actualLaborRate] = await numbers(actual, '工員の作業票');
    const [actualOverhead] = await numbers(actual, '製造間接費元帳');
    const [started, completed, endingUnits, endingProgress] = await numbers(actual, '製造日報');
    const [sold, salePrice] = await numbers(actual, '現金売上伝票');
    const [salesExpense] = await numbers(actual, '販売費の領収書');
    const productiveHours = (completed + endingUnits * endingProgress / 100) * minutesPerItem / 60;
    const stdMaterials = started * kgPerItem * materialRate;
    const stdLabor = productiveHours * laborRate;
    const stdOverhead = productiveHours * overheadRate;
    const materials = actualKg * actualMaterialRate;
    const labor = actualHours * actualLaborRate;
    const materialVariance = materials - stdMaterials;
    const laborVariance = labor - stdLabor;
    const overheadVariance = actualOverhead - stdOverhead;
    const totalVariance = materialVariance + laborVariance + overheadVariance;
    const stdItem = kgPerItem * materialRate + minutesPerItem * (laborRate + overheadRate) / 60;
    const completedCost = completed * stdItem;
    const cogs = sold * stdItem;
    const complete: Draft = ['完成', { finished: completedCost, wip: -completedCost }];
    const production: Draft[] = plan === 'single' ? [
      ['材料', { wip: stdMaterials, 'material-variance': materialVariance, payable: -materials }],
      ['労務', { wip: stdLabor, 'labor-variance': laborVariance, accrued: -labor }],
      ['間接費', { wip: stdOverhead, 'overhead-variance': overheadVariance, accrued: -actualOverhead }],
      complete,
    ] : [
      ['材料', { wip: materials, payable: -materials }],
      ['労務', { wip: labor, accrued: -labor }],
      ['間接費', { wip: actualOverhead, accrued: -actualOverhead }],
      complete,
      ['差異を仕掛品から分ける', { wip: -totalVariance, 'material-variance': materialVariance,
        'labor-variance': laborVariance, 'overhead-variance': overheadVariance }, true],
    ];
    await enterDrafts(page, [
      ...production,
      ['現金売上', { cash: sold * salePrice, sales: -sold * salePrice }],
      ['標準売上原価', { cogs, finished: -cogs }],
      ['原価差異を締切', { cogs: totalVariance, 'material-variance': -materialVariance,
        'labor-variance': -laborVariance, 'overhead-variance': -overheadVariance }, true],
      ['販売費', { 'sales-exp': salesExpense, cash: -salesExpense }],
    ]);
    const report = await checkDraft(page, id);
    const wip = report.ledger.rows.find(row => row.account === 'wip');
    expect(wip?.debit).toBe(plan === 'single' ? '50700' : '52440');
  });
}

for (const method of ['absorption', 'variable'] as const) {
  test(`CVPの当月実績を別々の原価計算で記帳する (${method})`, async ({ page }) => {
    const id = `g2i-cvp-${method}-forecast`;
    await openBlank(page, id);
    const table = source(page, '当月実績と翌月の変更案');
    const [produced] = await numbers(table, '生産数量');
    const [sold] = await numbers(table, '販売数量');
    const [salePrice] = await numbers(table, '販売単価');
    const [variableRate] = await numbers(table, '変動製造費');
    const [fixedProduction] = await numbers(table, '固定製造費');
    const [variableSelling] = await numbers(table, '変動販売費');
    const [fixedSelling] = await numbers(table, '固定販売費');
    const selling = sold * variableSelling + fixedSelling;
    const variableProduction = produced * variableRate;
    const inventoryCost = method === 'absorption' ? variableProduction + fixedProduction : variableProduction;
    const cogs = sold * inventoryCost / produced;
    const production: Draft[] = method === 'absorption' ? [
      ['全部製造原価', { wip: inventoryCost, cash: -inventoryCost }],
    ] : [
      ['変動製造原価', { wip: inventoryCost, cash: -inventoryCost }],
      ['固定製造費', { 'fixed-production': fixedProduction, cash: -fixedProduction }],
    ];
    await enterDrafts(page, [
      ...production,
      ['完成', { finished: inventoryCost, wip: -inventoryCost }],
      ['現金売上', { cash: sold * salePrice, sales: -sold * salePrice }],
      ['売上原価', { cogs, finished: -cogs }],
      ['販売費', { 'sales-exp': selling, cash: -selling }],
    ]);
    await checkDraft(page, id);
    const slider = page.getByRole('slider', { name: /販売数量/ });
    await slider.fill(String(sold));
    await expect(page.locator('#cvp-profit')).toHaveText('22,000 円');
    await slider.fill('40');
    await expect(page.locator('#cvp-profit')).toHaveText('0 円');
  });
}

test('工場元帳と本社元帳の内部勘定を取引ごとに突き合わせる', async ({ page }) => {
  const factoryId = 'g2i-factory-mirror-close';
  const headOfficeId = 'g2i-hq-mirror-close';
  await openBlank(page, factoryId);
  const table = source(page, '本社と工場の共通資料');
  const [purchased, materialRate] = await numbers(table, '本社の仕入領収書');
  const [used] = await numbers(table, '工場の出庫票');
  const [laborHours, laborRate] = await numbers(table, '工場作業票・本社給与台帳');
  const [completed, endingUnits, endingProgress] = await numbers(table, '工場の完成報告書');
  const [sent] = await numbers(table, '工場の出荷伝票');
  const [sold, salePrice] = await numbers(table, '本社の販売伝票');
  const purchase = purchased * materialRate;
  const usedMaterials = used * materialRate;
  const labor = laborHours * laborRate;
  const unitCost = usedMaterials / (completed + endingUnits) + labor / (completed + endingUnits * endingProgress / 100);
  const finished = completed * unitCost;
  const transfer = sent * unitCost;
  const cogs = sold * unitCost;
  await enterDrafts(page, [
    ['材料の受入れ', { materials: purchase, 'head-office': -purchase }],
    ['材料の使用', { wip: usedMaterials, materials: -usedMaterials }],
    ['賃金の負担', { wip: labor, 'head-office': -labor }],
    ['完成', { finished, wip: -finished }],
    ['本社へ送付', { 'head-office': transfer, finished: -transfer }],
  ]);
  const factory = await checkDraft(page, factoryId);
  await openBlank(page, headOfficeId);
  await enterDrafts(page, [
    ['材料の購入と送付', { factory: purchase, cash: -purchase }],
    ['賃金の立替払い', { factory: labor, cash: -labor }],
    ['工場より受入れ', { finished: transfer, factory: -transfer }],
    ['外部販売', { cash: sold * salePrice, sales: -sold * salePrice }],
    ['売上原価', { cogs, finished: -cogs }],
  ]);
  const headOffice = await checkDraft(page, headOfficeId);
  const factorySide = factory.ledger.rows.find(row => row.account === 'head-office');
  const headOfficeSide = headOffice.ledger.rows.find(row => row.account === 'factory');
  expect(factorySide?.debit).toBe(headOfficeSide?.credit);
  expect(factorySide?.credit).toBe(headOfficeSide?.debit);
  expect(factorySide?.closing).toBe('-' + headOfficeSide?.closing);
  expect(factory.profitAndLoss.revenue.total).toBe('0');
  expect(headOffice.profitAndLoss.revenue.total).toBe('63000');
});
