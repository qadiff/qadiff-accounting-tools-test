import { expect, test } from '@playwright/test';

// Core calculates the draft entry totals and the cost-volume-profit table; these are the API-level checks.
const totalsFor = (entries: unknown[]) => ({ data: { lessonId: 'credit-sale', entries } });
const line = (account: string, side: 'debit' | 'credit', amount: string) => ({ account, side, amount });

test('仕訳の借方・貸方の合計をCoreが計算し、貸借の一致を返す', async ({ request }) => {
  const response = await request.post('/api/journal/totals', totalsFor([
    { id: 'balanced', memo: '', lines: [line('cash', 'debit', '1000'), line('sales', 'credit', '1000')] },
    { id: 'draft', memo: '', lines: [line('cash', 'debit', '9007199254740993'), line('sales', 'credit', '40')] },
    { id: 'split', memo: '', lines: [
      line('cash', 'debit', '30'), line('cash', 'debit', '70'), line('sales', 'credit', '100'),
    ] },
  ]));
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ totals: [
    { entry: 'balanced', debit: '1000', credit: '1000', balanced: true },
    { entry: 'draft', debit: '9007199254740993', credit: '40', balanced: false },
    { entry: 'split', debit: '100', credit: '100', balanced: true },
  ], incomplete: [] });
});

test('未完成の仕訳は合計せず incomplete に挙げ、未知の科目やレッスンは拒否する', async ({ request }) => {
  const partial = await request.post('/api/journal/totals', totalsFor([
    { id: 'partial', memo: '', lines: [
      line('cash', 'debit', '500'), line('', 'credit', '500'), line('sales', 'credit', ''), line('sales', 'credit', '0'),
    ] },
    { id: 'empty', memo: '', lines: [line('', 'debit', '1')] },
  ]));
  expect(partial.status()).toBe(200);
  // An entry with any unusable line is not totalled; it is listed as incomplete instead.
  expect(await partial.json()).toEqual({ totals: [], incomplete: ['partial', 'empty'] });

  const unknownAccount = await request.post('/api/journal/totals', totalsFor([
    { id: 'bad', memo: '', lines: [line('no-such-account', 'debit', '1')] },
  ]));
  expect(unknownAccount.status()).toBe(400);
  expect(await unknownAccount.json()).toMatchObject({ code: 'INVALID_ACCOUNT', entryId: 'bad' });

  const duplicate = await request.post('/api/journal/totals', totalsFor([
    { id: 'same', memo: '', lines: [line('cash', 'debit', '1')] },
    { id: 'same', memo: '', lines: [line('cash', 'debit', '1')] },
  ]));
  expect(duplicate.status()).toBe(400);
  expect(await duplicate.json()).toMatchObject({ code: 'DUPLICATE_ENTRY_ID' });

  const unknownLesson = await request.post('/api/journal/totals', { data: { lessonId: 'no-such-lesson', entries: [] } });
  expect(unknownLesson.status()).toBe(404);
});

test('損益分岐点の表をCoreから受け取る', async ({ request }) => {
  const response = await request.get('/api/lessons/g2i-cvp-chart/break-even');
  expect(response.status()).toBe(200);
  const table = await response.json();
  expect(table.rows).toHaveLength(401);
  expect(table.rows[0]).toEqual({ quantity: 0, sales: '0', totalCost: '96000', profit: '-96000' });
  expect(table.rows[400]).toEqual({ quantity: 400, sales: '480000', totalCost: '384000', profit: '96000' });
  expect(table.maxAmount).toBe('480000');
  expect(table.breakEven.quantity).toMatchObject({ numerator: '200', denominator: '1', scale: 4 });
  expect(table.breakEven.sales).toMatchObject({ numerator: '240000', denominator: '1', scale: 4 });
});

test('損益分岐図のない例題は404を返す', async ({ request }) => {
  expect((await request.get('/api/lessons/credit-sale/break-even')).status()).toBe(404);
  expect((await request.get('/api/lessons/no-such-lesson/break-even')).status()).toBe(404);
});
