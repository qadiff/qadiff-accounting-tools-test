import { expect, test } from '@playwright/test';
import { checkExample, openLesson } from '../support/journal.js';
import type { Lesson, WebReport } from '../support/reference.js';
import { allowanceLesson, clickForResponse } from '../support/requests.js';
import { readLessonCatalog, waitForExampleCalculation } from '../support/worksheet.js';

test('貸倒引当金の例題は取引と2.5％の決算整理をそろえると一致する', async ({ page }) => {
  const [catalog, initial] = await Promise.all([
    readLessonCatalog(page),
    waitForExampleCalculation(page, allowanceLesson),
    openLesson(page, allowanceLesson),
  ]);
  expect(catalog.get(allowanceLesson)?.entries.map(entry => entry.id)).toEqual(['collection']);
  expect(catalog.get(allowanceLesson)).not.toHaveProperty('answerEntries');
  expect(initial.status()).toBe(200);
  expect(await initial.json()).toMatchObject({ matchesExample: false, profitAndLoss: { netIncome: '0' } });

  const check = page.getByTestId('check-example');
  const feedback = page.getByTestId('example-result');
  await check.click();
  await expect(feedback).toHaveAttribute('data-match', 'false');

  const rate = page.getByTestId('allowance-rate');
  const propose = page.getByTestId('calculate-allowance');
  const apply = page.getByTestId('apply-allowance');
  await expect(rate).toHaveValue('2.5');
  await propose.click();
  const completed = await clickForResponse(apply, 'POST', '/api/calculate');
  expect(completed.status()).toBe(200);
  expect(await completed.json()).toMatchObject({
    matchesExample: true,
    profitAndLoss: { netIncome: '2500' },
    balanceSheet: { assets: { total: '118000' } },
  });
  await expect(page.getByTestId('entry-1').getByTestId('adjusting-entry')).toBeChecked();
  await checkExample(page);

  const reset = await clickForResponse(page.getByTestId('reset'), 'POST', '/api/calculate');
  expect(reset.status()).toBe(200);
  await rate.fill('6');
  await propose.click();
  const alternative = await clickForResponse(apply, 'POST', '/api/calculate');
  expect(alternative.status()).toBe(200);
  expect(await alternative.json()).toMatchObject({ matchesExample: false, profitAndLoss: { netIncome: '-300' } });
});

test('仕訳の並べ替えや明細の分割は一致し、決算整理の指定を変えると一致しない', async ({ request }) => {
  const lessonId = 'g3-eight-column-worksheet';
  const catalog = await request.get('/api/lessons');
  await expect(catalog).toBeOK();
  const lessons: Lesson[] = await catalog.json();
  const lesson = lessons.find(item => item.id === lessonId);
  if (!lesson) throw new Error('Missing eight-column worksheet lesson');

  const entries = lesson.entries.toReversed().map(entry => ({
    ...entry,
    id: 'renamed-' + entry.id,
    memo: '',
    lines: entry.lines.toReversed().flatMap(line =>
      entry.id === 'e1' && line.account === 'cash'
        ? [{ ...line, amount: '10000' }, { ...line, amount: '20000' }]
        : [line]),
  }));
  const calculate = async (drafts: Lesson['entries']): Promise<WebReport> => {
    const response = await request.post('/api/calculate', { data: { lessonId, entries: drafts } });
    await expect(response).toBeOK();
    return response.json();
  };

  const correct = await calculate(entries);
  expect(correct.matchesExample).toBe(true);
  for (const [id, isAdjustment] of [['renamed-e1', true], ['renamed-e4', false]] as const) {
    const edited = entries.map(entry => entry.id === id ? { ...entry, isAdjustment } : entry);
    const result = await calculate(edited);
    expect(result.matchesExample).toBe(false);
    expect(result.ledger).toEqual(correct.ledger);
  }
});
