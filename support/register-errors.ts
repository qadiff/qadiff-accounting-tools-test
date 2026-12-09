type Register = 'receivables' | 'payables' | 'inventory' | 'assets';

function invalidRegister(name: string, register: Register, events: object[], japanese?: string, english?: string) {
  return {
    name, japanese, english,
    data: { register, method: register === 'inventory' ? 'fifo' : undefined, unit: 'JPY', scale: 0, events },
  };
}

const date = '2026-04-01';
const invoice = { id: 'e', date, kind: 'invoice', item: 'X-1', party: 'A社', amount: '100' };
const stock = { item: 'A', date };
const bought = { ...stock, id: 'o', kind: 'opening', quantity: '5', amount: '500' };
const asset = { item: 'M', date };
const acquire = { ...asset, id: 'e', kind: 'acquire', amount: '1000', residual: '0', life: 5 };
const acquired = { ...acquire, id: 'a' };
const opening = { ...acquire, kind: 'opening', accumulated: '0', periods: 0 };
const positive = (field: string) => `${field}は0より大きい値を入力してください。`;

export const badReceiptQuantity = invalidRegister('inventory receipt quantity', 'inventory',
  [{ ...stock, id: 'e', kind: 'receipt', quantity: '-1', amount: '100' }],
  positive('数量'), 'Quantity must be greater than 0.');

export const registerErrors = [
  invalidRegister('receivables invoice amount', 'receivables', [{ ...invoice, amount: '-100' }], positive('金額')),
  invalidRegister('payables payment amount', 'payables', [
    { id: 'o', date, kind: 'opening', item: 'X-1', party: 'S', amount: '100' },
    { id: 'e', date, kind: 'payment', item: 'X-1', party: 'S', amount: '-1', offset: 'bank' },
  ], positive('金額')),
  badReceiptQuantity,
  invalidRegister('inventory receipt cost', 'inventory',
    [{ ...stock, id: 'e', kind: 'receipt', quantity: '1', amount: '-100' }], '受入原価は0以上を入力してください。'),
  invalidRegister('inventory issue quantity', 'inventory',
    [bought, { ...stock, id: 'e', kind: 'issue', quantity: '-1' }], positive('数量')),
  invalidRegister('assets acquisition cost', 'assets', [{ ...acquire, amount: '-1000' }], positive('取得原価')),
  invalidRegister('assets residual value', 'assets', [{ ...acquire, residual: '-1' }], '残存価額は0以上を入力してください。'),
  invalidRegister('assets useful life', 'assets', [{ ...acquire, life: -5 }],
    '耐用期間数は1〜1200の整数を入力してください。', 'Useful life must be a whole number from 1 to 1200.'),
  invalidRegister('assets opening accumulated', 'assets', [{ ...opening, accumulated: '-1' }],
    '期首の償却累計額は0以上を入力してください。'),
  invalidRegister('assets opening periods', 'assets', [{ ...opening, periods: -1 }],
    '期首までに償却した期間数は0〜1200の整数を入力してください。'),
  invalidRegister('assets depreciation periods', 'assets',
    [acquired, { ...asset, id: 'e', kind: 'depreciate', periods: -1 }], '今回の償却期間数は1〜1200の整数を入力してください。'),
  invalidRegister('assets disposal proceeds', 'assets',
    [acquired, { ...asset, id: 'e', kind: 'dispose', proceeds: '-1' }], '売却代金は0以上を入力してください。'),
  invalidRegister('assets disposal cost', 'assets',
    [acquired, { ...asset, id: 'e', kind: 'dispose', amount: '-1', proceeds: '0' }],
    positive('除却する取得原価'), 'Disposed cost must be greater than 0.'),
  invalidRegister('minor-unit amount 1,0 at scale 0', 'receivables', [{ ...invoice, amount: '1,0' }], undefined,
    'Amount must be a number with at most 30 integer digits and 0 decimal places.'),
  invalidRegister('identifier with a leading space', 'receivables', [{ ...invoice, item: ' X-1' }], undefined,
    'Item ID must be 1 to 128 characters with no space at either end.'),
];
