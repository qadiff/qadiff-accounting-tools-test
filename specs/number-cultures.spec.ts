import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fillCreditSaleAmount, openLesson } from '../support/journal.js';
import {
  cultureCookie, cultureHeader, type RequestOptions, postAllowance, postJournal, postRate, postRegister,
} from '../support/requests.js';

// The host reads typed numbers in the culture of the request header `Number-Culture`, else the cookie
// `number-culture`, else ja-JP. The pages send the header; most API tests do the same.
const invalidAmount = '1 件目の金額を小数点以下 18 桁以内の数値で入力してください。';
const cultures = ['ja-JP', 'en-US', 'en-IN', 'de-DE', 'de-CH', 'fr-FR', 'sv-SE'];
const balancedTotals = { totals: [{ entry: 'sale', debit: '120000', credit: '120000', balanced: true }], incomplete: [] };
// fr-FR and sv-SE group with a narrow no-break space in current ICU data and a no-break space in older data.
const space = '[\\u00a0\\u202f]';
// Test titles show characters outside printable ASCII as escapes, so invisible and bidirectional ones stay visible.
const visible = (text: string) => text.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const unknownCulture = { code: 'UNKNOWN_NUMBER_CULTURE', message: '数値の書式の設定が変わりました。ページを読み込み直してください。' };

type Supported = { name: string; displayName: string; example: string };

test.describe('/api/culture', () => {
  test('ja-JP is the default, and an unknown cookie falls back to it', async ({ request }) => {
    for (const options of [undefined, cultureCookie('xx-XX'), cultureCookie('')]) {
      const response = await request.get('/api/culture', options);
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({
        name: 'ja-JP', decimalSeparator: '.', groupSeparator: ',', negativeSign: '-', groupSizes: [3],
      });
    }
  });

  test('de-DE, also in lower case, gives de-DE symbols from the header or the cookie', async ({ request }) => {
    for (const options of [cultureHeader('de-DE'), cultureHeader('de-de'), cultureCookie('de-DE')]) {
      const response = await request.get('/api/culture', options);
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({
        name: 'de-DE', decimalSeparator: ',', groupSeparator: '.', negativeSign: '-',
      });
    }
  });

  test('the header beats the cookie, and an unknown header is refused', async ({ request }) => {
    const both = (header: string) =>
      request.get('/api/culture', { headers: { 'Number-Culture': header, cookie: 'number-culture=de-DE' } });
    expect((await (await both('sv-SE')).json()).name).toBe('sv-SE');
    const unknown = await both('xx-XX');
    expect(unknown.status()).toBe(409);
    expect(await unknown.json()).toMatchObject(unknownCulture);
  });

  test('lists the supported cultures in order with examples', async ({ request }) => {
    const response = await request.get('/api/culture');
    expect(response.status()).toBe(200);
    const supported: Supported[] = (await response.json()).supported;
    expect(supported.map(item => item.name)).toEqual(cultures);
    for (const item of supported) expect(item.displayName).toBeTruthy();
    const example = (name: string) => supported.find(item => item.name === name)!.example;
    expect(example('ja-JP')).toBe('-1,234,567.5');
    expect(example('en-US')).toBe('-1,234,567.5');
    expect(example('en-IN')).toBe('-12,34,567.5');
    expect(example('de-DE')).toBe('-1.234.567,5');
    expect(example('de-CH')).toMatch(/^-1(?<q>['\u2019])234\k<q>567\.5$/);
    expect(example('fr-FR')).toMatch(new RegExp(`^-1${space}234${space}567,5$`));
    expect(example('sv-SE')).toMatch(new RegExp(`^\\u22121${space}234${space}567,5$`));
  });
});

test.describe('/number-culture.js', () => {
  const load = async (request: APIRequestContext, name: string) => {
    const response = await request.get('/number-culture.js', cultureCookie(name));
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/javascript');
    expect(response.headers()['cache-control']).toContain('no-store');
    const body = await response.text();
    expect(body.startsWith('export const culture = ')).toBe(true);
    return { body, culture: JSON.parse(body.slice('export const culture = '.length).replace(/;\s*$/, '')) };
  };

  test('is the same culture object as /api/culture, with the group sizes', async ({ request }) => {
    for (const [name, groupSizes] of [['de-DE', [3]], ['en-IN', [3, 2]]] as const) {
      const { culture } = await load(request, name);
      expect(culture.name).toBe(name);
      expect(culture.groupSizes).toEqual(groupSizes);
      expect(culture).toEqual(await (await request.get('/api/culture', cultureCookie(name))).json());
    }
  });
});

test.describe('the browser writes what the host reads', () => {
  for (const name of cultures) {
    test(`${name} round trip`, async ({ page, request, baseURL }) => {
      const supported: Supported[] = (await (await request.get('/api/culture')).json()).supported;
      await page.context().addCookies([{ name: 'number-culture', value: name, url: baseURL! }]);
      await page.goto('/settings.html');
      const text = await page.evaluate(path => import(path).then(module => module.formatNumber('-1234567.5')), '/dom.js');
      expect(text).toBe(supported.find(item => item.name === name)!.example);
      const response = await postRate(request, { amounts: [text], percentage: '10' }, cultureHeader(name));
      expect(response.status(), await response.text()).toBe(200);
      expect((await response.json()).steps[0].input).toMatchObject({ amount: '-12345675', sourceScale: 1 });
    });
  }
});

// Reading rules, observed through the amount of the first rate step.
// The fifth field is the source scale when it is not 1 (digits after the decimal separator).
const readingTable: Array<[culture: string, text: string, label: string, expected: string | null, scale?: number]> = [
  ['ja-JP', '1,234.5', 'grouped', '12345'],
  ['ja-JP', '−1,234.5', 'U+2212 minus', '-12345'],
  ['ja-JP', '+1,234.5', 'plus sign', '12345'],
  ['ja-JP', '１，２３４．５', 'full-width digits', '12345'],
  ['ja-JP', '1.234,5', 'swapped separators', null],
  ['ja-JP', '1,23', 'bad group size', null],
  ['ja-JP', '0,500', 'grouped digits starting with 0', null],
  ['ja-JP', '007', 'ungrouped leading zeros', '7', 0],
  ['ja-JP', '.5', 'no digits before the separator', '5'],
  ['ja-JP', '\u200e-1,234', 'LRM dropped', '-1234', 0],
  ['ja-JP', '120000¹', 'superscript digit', null],
  ['ja-JP', '①②', 'circled digits', null],
  ['ja-JP', '⒈' + '5', 'digit full stop', null],
  ['ja-JP', '\u202e0001', 'RLO override', null],
  ['ja-JP', '1\u200f20\u200f000', 'RLM, which can reorder the digits shown', null],
  ['ja-JP', '1\u061c20000', 'ALM', null],
  ['ja-JP', '\t1,234.5\n', 'white space around the number', '12345'],
  ['en-US', '1,234.5', 'grouped', '12345'],
  ['en-IN', '12,34,567.5', '3 then 2 groups', '12345675'],
  ['en-IN', '1,234,567.5', 'western groups', null],
  ['de-DE', '1.234,5', 'grouped', '12345'],
  ['de-DE', '1,234.5', 'swapped separators', null],
  ['de-DE', '1.23', 'bad group size', null],
  ['de-DE', '0.125', 'grouped digits starting with 0', null],
  ['de-DE', '-1.234,5', 'negative', '-12345'],
  ['fr-FR', '1 234,5', 'space', '12345'],
  ['fr-FR', '1\u00a0234,5', 'NBSP', '12345'],
  ['fr-FR', '1\u202f234,5', 'U+202F', '12345'],
  ['fr-FR', '1\u2009234,5', 'U+2009', '12345'],
  ['fr-FR', '1\u2007234,5', 'U+2007', '12345'],
  ['fr-FR', '1\u3000234,5', 'U+3000', '12345'],
  ['fr-FR', '1234,5', 'ungrouped', '12345'],
  ['de-CH', "1'234.5", 'apostrophe', '12345'],
  ['de-CH', '1’234.5', 'right quote', '12345'],
  ['sv-SE', '−1\u00a0234,5', 'U+2212 minus and NBSP', '-12345'],
  ['sv-SE', '-1 234,5', 'hyphen minus and space', '-12345'],
  ['sv-SE', '\ufeff\u200b1 234,5', 'BOM and ZWSP dropped', '12345'],
];

test.describe('reading amounts', () => {
  for (const [culture, text, label, expected, scale = 1] of readingTable) {
    test(`${culture} "${visible(text)}" (${label}) is ${expected === null ? 'rejected' : 'read'}`, async ({ request }) => {
      const response = await postRate(request, { amounts: [text], percentage: '10' }, cultureHeader(culture));
      if (expected === null) {
        expect(response.status()).toBe(400);
        expect((await response.json()).message).toBe(invalidAmount);
      } else {
        expect(response.status(), await response.text()).toBe(200);
        expect((await response.json()).steps[0].input).toMatchObject({ amount: expected, sourceScale: scale });
      }
    });
  }

  test('the percentage is read in the culture too', async ({ request }) => {
    const send = (percentage: string) => postRate(request, { amounts: ['1000'], percentage }, cultureHeader('de-DE'));
    expect((await send('2,12345')).status()).toBe(200);
    expect((await send('2.12345')).status()).toBe(400);
  });

  test('the 128-character limit applies to each typed amount and percentage', async ({ request }) => {
    const amount = '1' + '0'.repeat(127);
    const percentage = '0'.repeat(125) + '100';
    const valid = await postRate(request, { amounts: [amount, '1'], percentage });
    await expect(valid).toBeOK();
    expect((await valid.json()).amounts).toEqual([amount, '1']);
    for (const [value, rate, code] of [[amount + '0', percentage, 'INVALID_AMOUNT'],
      [amount, '0' + percentage, 'INVALID_PERCENTAGE']]) {
      const invalid = await postRate(request, { amounts: [value], percentage: rate });
      expect(invalid.status()).toBe(400);
      expect(await invalid.json()).toMatchObject({ code });
    }
  });

  test('the response echoes amounts and percentage as canonical decimal text', async ({ request }) => {
    const response = await postRate(
      request, { amounts: ['1.234,5', '12.320'], percentage: '2,12345' }, cultureHeader('de-DE'));
    expect(response.status(), await response.text()).toBe(200);
    expect(await response.json()).toMatchObject({ amounts: ['1234.5', '12320'], percentage: '2.12345' });
  });
});

test.describe('which culture a request is read in', () => {
  const status = async (request: APIRequestContext, options?: RequestOptions) =>
    (await postRate(request, { amounts: ['1.234,5'], percentage: '10' }, options)).status();

  test('the cookie works without a header', async ({ request }) => {
    expect(await status(request, cultureCookie('de-DE'))).toBe(200);
  });

  test('the header beats the cookie', async ({ request }) => {
    expect(await status(request, { headers: { 'Number-Culture': 'de-DE', cookie: 'number-culture=ja-JP' } })).toBe(200);
    expect(await status(request, { headers: { 'Number-Culture': 'ja-JP', cookie: 'number-culture=de-DE' } })).toBe(400);
  });

  test('an unknown header is refused with 409', async ({ request }) => {
    const response = await postRate(request, { amounts: ['1.234,5'], percentage: '10' },
      { headers: { 'Number-Culture': 'xx-XX', cookie: 'number-culture=de-DE' } });
    expect(response.status()).toBe(409);
    expect(await response.json()).toMatchObject(unknownCulture);
  });

  test('reloads the new culture without resubmitting the old amounts', async ({ page, baseURL }) => {
    await page.goto('/rates.html');
    const percentage = page.getByTestId('rate-percentage');
    await percentage.fill('1.23');
    await page.context().addCookies([{ name: 'number-culture', value: 'de-DE', url: baseURL! }]);
    let submissions = 0;
    await page.route('**/api/rates/calculate', route => {
      submissions++;
      return route.continue({ headers: { ...route.request().headers(), 'number-culture': 'xx-XX' } });
    });
    await Promise.all([page.waitForEvent('load'), page.getByTestId('calculate-rate').click()]);
    await expect(percentage).toHaveValue('2,12345');
    await expect(page.getByTestId('calculate-rate')).toBeEnabled();
    expect(submissions).toBe(1);
  });
});

test.describe('journal amounts are whole numbers in the culture', () => {
  test('totals', async ({ request }) => {
    const table: Array<[string, string, unknown]> = [
      ['de-DE', '120.000', balancedTotals],
      ['de-DE', '120,000', { totals: [], incomplete: ['sale'] }],
      ['fr-FR', '120 000', balancedTotals],
    ];
    for (const [culture, amount, expected] of table) {
      const response = await postJournal(request, '/api/journal/totals', amount, cultureHeader(culture));
      expect(response.status(), `${culture} ${amount}`).toBe(200);
      expect(await response.json(), `${culture} ${amount}`).toEqual(expected);
    }
  });

  test('a decimal separator is rejected even when the fraction is zero', async ({ request }) => {
    const response = await postJournal(request, '/api/journal/totals', '120.000,0', cultureHeader('de-DE'));
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ totals: [], incomplete: ['sale'] });
  });

  test('calculate rejects an unreadable amount', async ({ request }) => {
    const response = await postJournal(request, '/api/calculate', '120,000', cultureHeader('de-DE'));
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_AMOUNT' });
  });
});

test.describe('registers in de-DE', () => {
  const de = cultureHeader('de-DE');

  test('inventory reads quantity and amount, and names the culture it read them in', async ({ request }) => {
    const response = await postRegister(request, {
      register: 'inventory', unit: 'EUR', scale: 2, method: 'fifo',
      events: [{ id: 'r1', date: '2026-04-01', kind: 'opening', item: 'X', quantity: '1,5', amount: '10,25' }],
    }, de);
    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    expect(body.balances[0]).toMatchObject({ quantity: '1.5', amount: '1025' });
    expect(body.numberCulture).toBe('de-DE');
  });

  test('the register response names ja-JP by default', async ({ request }) => {
    const response = await postRegister(request, { register: 'payables', unit: 'JPY', scale: 0, events: [] });
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).numberCulture).toBe('ja-JP');
  });

  test('payables general ledger reads a signed balance', async ({ request }) => {
    const response = await postRegister(request, {
      register: 'payables', unit: 'EUR', scale: 0, events: [], generalLedger: { 'accounts-payable': '−10.000' },
    }, de);
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).reconciliation[0].externalGl).toBe('-10000');
  });

  test('a decimal general ledger balance at scale 0 is rejected', async ({ request }) => {
    const response = await postRegister(request, {
      register: 'payables', unit: 'EUR', scale: 0, events: [], generalLedger: { 'accounts-payable': '-100,5' },
    }, de);
    expect(response.status()).toBe(400);
    expect((await response.json()).message).toBe('総勘定元帳残高は整数部30桁以内、小数部0桁以内の数値を入力してください。');
  });
});

test.describe('answers and allowance rate', () => {
  const answer = (request: APIRequestContext, culture: string, value: string) =>
    request.post('/api/lessons/g3-basic-equation/answers', { ...cultureHeader(culture), data: { answers: { equity: value } } });

  for (const [culture, value, correct] of [
    // 14100.0 has the digits of 141000 in minor units: only the whole-number rule tells them apart.
    ['ja-JP', '141,000', true], ['ja-JP', '141000.0', false], ['ja-JP', '14100.0', false],
    ['de-DE', '141.000', true], ['de-DE', '141,000', false],
    ['en-IN', '1,41,000', true],
  ] as const) {
    test(`answer ${culture} ${value} is ${correct ? 'correct' : 'incorrect'}`, async ({ request }) => {
      const response = await answer(request, culture, value);
      expect(response.status()).toBe(200);
      expect((await response.json()).answers[0].correct).toBe(correct);
    });
  }

  test('allowance rate 2,5 is 25/1000 in de-DE and 2.5 is invalid', async ({ request }) => {
    const ok = await postAllowance(request, [], '2,5', cultureHeader('de-DE'));
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await ok.json()).rateInput).toMatchObject({ numerator: '25', denominator: '1000' });
    const bad = await postAllowance(request, [], '2.5', cultureHeader('de-DE'));
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'INVALID_ALLOWANCE_RATE' });
  });
});

test.describe('pages show numbers in the culture', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'number-culture', value: 'de-DE', url: baseURL! }]);
  });
  const cultureCookieValue = async (page: Page) =>
    (await page.context().cookies()).find(item => item.name === 'number-culture')?.value;

  test('de-DE net income and the journal balance indicator', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('pl-net-income')).toHaveText('120.000');
    const balance = page.getByTestId('entry-0').locator('.entry-balance');
    await expect(balance).toHaveText('借方 120.000 ／ 貸方 120.000');
    await expect(balance).toHaveAttribute('data-state', 'balanced');
    await page.getByTestId('entry-0').getByTestId('amount-1').fill('120,000');
    await expect(balance).toHaveText('科目と金額を確認してください');
    await expect(balance).toHaveAttribute('data-state', 'incomplete');
  });

  test('a page keeps reading in its own culture after another tab applies a different one', async ({ page, baseURL }) => {
    await page.goto('/');
    const entry = page.getByTestId('entry-0');
    await expect(entry.locator('.entry-balance')).toHaveAttribute('data-state', 'balanced');
    await page.context().addCookies([{ name: 'number-culture', value: 'ja-JP', url: baseURL! }]);
    const totals = await fillCreditSaleAmount(page, '100.000');
    expect(totals.headers()['number-culture']).toBe('de-DE');
    // Read in ja-JP, 100.000 would be a decimal and leave the entry incomplete.
    await expect(entry.locator('.entry-balance')).toHaveText('借方 120.000 ／ 貸方 100.000');
    await expect(entry.locator('.entry-balance')).toHaveAttribute('data-state', 'mismatch');
  });

  test('an empty amount is incomplete, and fixing it balances the entry again', async ({ page }) => {
    await page.goto('/');
    const entry = page.getByTestId('entry-0');
    const balance = entry.locator('.entry-balance');
    await entry.getByTestId('amount-1').fill('');
    await expect(balance).toHaveText('科目と金額を確認してください');
    await expect(balance).toHaveAttribute('data-state', 'incomplete');
    await entry.getByTestId('amount-1').fill('120.000');
    await expect(balance).toHaveText('借方 120.000 ／ 貸方 120.000');
    await expect(balance).toHaveAttribute('data-state', 'balanced');
  });

  test('the allowance rate is pre-filled in the culture', async ({ page }) => {
    await openLesson(page, 'g3-bad-debt-allowance-reversal');
    await expect(page.getByTestId('allowance-rate')).toHaveValue('2,5');
  });

  test('the settings page shows the example numbers in the culture', async ({ page }) => {
    await page.goto('/settings.html');
    await expect(page.getByRole('complementary')).toContainText('12,49995');
    await expect(page.getByRole('complementary')).toContainText('12,5000');
  });

  test('selecting a culture changes nothing until it is applied', async ({ page }) => {
    await page.goto('/settings.html');
    const picker = page.getByTestId('number-culture');
    await expect(picker).toHaveValue('de-DE');
    await expect(picker.locator('option')).toHaveCount(7);
    await picker.selectOption('sv-SE');
    expect(await cultureCookieValue(page)).toBe('de-DE');
    expect(page.url()).not.toContain('#number-culture');
  });

  test('applying sv-SE reloads every page in it and leaves the focus on the picker', async ({ page }) => {
    await page.goto('/settings.html');
    const picker = page.getByTestId('number-culture');
    await picker.selectOption('sv-SE');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('apply-number-culture').click()]);
    await expect(picker).toHaveValue('sv-SE');
    await expect(picker).toBeFocused();
    expect(page.url()).toContain('#number-culture');
    expect(await cultureCookieValue(page)).toBe('sv-SE');
    await page.goto('/');
    await expect(page.getByTestId('pl-net-income')).toHaveText(new RegExp(`^120${space}000$`));
  });

  test('the registers inventory example shows the quantity with a decimal comma', async ({ page }) => {
    await page.goto('/registers.html');
    await page.locator('[data-register="inventory"]').click();
    await page.locator('#register-example').click();
    await page.locator('#register-calculate').click();
    const balances = page.locator('#register-balances table').filter({ hasText: '在庫数量' });
    const row = balances.locator('tr').filter({ hasText: 'SKU-B' });
    await expect(row).toHaveCount(1);
    await expect(row.locator('th, td')).toHaveText(['SKU-B', '1,5', '60']);
  });

  test('the rates page pre-fills its percentage in the culture', async ({ page }) => {
    await page.goto('/rates.html');
    await expect(page.getByTestId('rate-percentage')).toHaveValue('2,12345');
  });
});
