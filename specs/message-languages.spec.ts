import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import {
  languageCookie, languageHeader, postAllowance, postJournal, postRate, postRegister,
} from '../support/requests.js';
import { japanese } from '../support/language-scan.js';

// The host writes its messages in the language of the request header `Message-Language`, else the cookie
// `message-language`, else ja. An unknown name is ignored, not rejected. Codes and ids never change.
const day = '2026-04-01';
const invalidAmount = {
  ja: '金額は1円以上の整数を18桁以内で入力してください。',
  en: 'Enter the amount as a whole number of at least 1 yen, with at most 18 digits.',
};

const messageOf = async (response: Pick<APIResponse, 'json'>) => (await response.json()).message as string;
const cookieValue = async (page: Page, name: string) =>
  (await page.context().cookies()).find(item => item.name === name)?.value;

type Case = { name: string; send: (request: APIRequestContext, headers: Record<string, string>) => Promise<APIResponse> };
const cases: Case[] = [];
const add = (name: string, send: Case['send']) => cases.push({ name, send });
const post = (path: string, data: string | object, contentType = 'application/json') =>
  (request: APIRequestContext, headers: Record<string, string>) =>
    request.post(path, { headers: { 'content-type': contentType, ...headers }, data });

add('unknown lesson on calculate', post('/api/calculate', { lessonId: 'no-such-lesson', entries: [] }));
add('unknown lesson on totals', post('/api/journal/totals', { lessonId: 'no-such-lesson', entries: [] }));
add('INVALID_AMOUNT', (request, headers) => postJournal(request, '/api/calculate', '-120000', { headers }));
add('INVALID_JSON', post('/api/calculate', '{"lessonId":'));
add('INVALID_CONTENT_TYPE', post('/api/calculate', 'x', 'text/plain'));
add('UNKNOWN_NUMBER_CULTURE', (request, headers) =>
  postJournal(request, '/api/calculate', '120000', { headers: { ...headers, 'Number-Culture': 'xx-YY' } }));
add('INVALID_PERCENTAGE', (request, headers) =>
  postRate(request, { amounts: ['100'], percentage: 'abc' }, { headers }));
add('indexed INVALID_AMOUNT', (request, headers) =>
  postRate(request, { amounts: ['100', 'abc'], percentage: '10' }, { headers }));
add('MISSING_ANSWERS', post('/api/lessons/g3-basic-equation/answers', { answers: {} }));
add('UNKNOWN_WORKSHEET', post('/api/lessons/no-such-lesson/answers', { answers: { a: '1' } }));
add('INVALID_ALLOWANCE_RATE', (request, headers) => postAllowance(request, [], '-5', { headers }));

const asset = { item: 'M', date: day };
const acquire = { ...asset, id: 'e', kind: 'acquire', amount: '1000', residual: '0', life: 5 };
const opening = { ...acquire, kind: 'opening', accumulated: '0', periods: 0 };
const stock = { item: 'A', date: day };
const bought = { ...stock, id: 'o', kind: 'opening', quantity: '5', amount: '500' };
const registerCases: [string, string, object[]][] = [
  ['receivables invoice amount', 'receivables', [{ id: 'e', date: day, kind: 'invoice', item: 'X-1', party: 'A', amount: '-100' }]],
  ['payables payment amount', 'payables', [
    { id: 'o', date: day, kind: 'opening', item: 'X-1', party: 'S', amount: '100' },
    { id: 'e', date: day, kind: 'payment', item: 'X-1', party: 'S', amount: '-1', offset: 'bank' }]],
  ['inventory receipt quantity', 'inventory', [{ ...stock, id: 'e', kind: 'receipt', quantity: '-1', amount: '100' }]],
  ['inventory receipt cost', 'inventory', [{ ...stock, id: 'e', kind: 'receipt', quantity: '1', amount: '-100' }]],
  ['inventory issue quantity', 'inventory', [bought, { ...stock, id: 'e', kind: 'issue', quantity: '-1' }]],
  ['assets acquisition cost', 'assets', [{ ...acquire, amount: '-1000' }]],
  ['assets residual value', 'assets', [{ ...acquire, residual: '-1' }]],
  ['assets useful life', 'assets', [{ ...acquire, life: -5 }]],
  ['assets opening accumulated', 'assets', [{ ...opening, accumulated: '-1' }]],
  ['assets opening periods', 'assets', [{ ...opening, periods: -1 }]],
  ['assets depreciation periods', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'depreciate', periods: -1 }]],
  ['assets disposal proceeds', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'dispose', proceeds: '-1' }]],
  ['assets disposal cost', 'assets', [{ ...acquire, id: 'a' }, { ...asset, id: 'e', kind: 'dispose', amount: '-1', proceeds: '0' }]],
  ['minor-unit amount 1,0 at scale 0', 'receivables',
    [{ id: 'e', date: day, kind: 'invoice', item: 'X-1', party: 'A', amount: '1,0' }]],
  ['identifier with a leading space', 'receivables',
    [{ id: 'e', date: day, kind: 'invoice', item: ' X-1', party: 'A', amount: '100' }]],
];
for (const [name, register, events] of registerCases) {
  add(`register ${name}`, (request, headers) => postRegister(
    request, { register, method: register === 'inventory' ? 'fifo' : undefined, unit: 'JPY', scale: 0, events }, { headers }));
}

test.describe('/message-language.js', () => {
  // The module has two export lines, `language` and `dictionary`, each a JSON value.
  const load = async (request: APIRequestContext, cookie?: string) => {
    const response = await request.get('/message-language.js', cookie === undefined ? undefined : languageCookie(cookie));
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/javascript');
    expect(response.headers()['cache-control']).toContain('no-store');
    const lines = (await response.text()).split('\n').filter(line => line !== '');
    expect(lines).toHaveLength(2);
    expect(lines[0].startsWith('export const language = ')).toBe(true);
    expect(lines[1].startsWith('export const dictionary = ')).toBe(true);
    const value = (line: string, name: string) => JSON.parse(line.slice(`export const ${name} = `.length).replace(/;\s*$/, ''));
    return { language: value(lines[0], 'language'), dictionary: value(lines[1], 'dictionary') as Record<string, string> };
  };

  test('ja is the default, and an unknown cookie falls back to it', async ({ request }) => {
    for (const cookie of [undefined, 'fr', '']) expect((await load(request, cookie)).language.name).toBe('ja');
  });

  test('the cookie selects the language and the supported list is fixed', async ({ request }) => {
    const { language } = await load(request, 'en');
    expect(language).toEqual({
      name: 'en', supported: [{ name: 'ja', displayName: '日本語' }, { name: 'en', displayName: 'English' }],
    });
    expect((await load(request, 'EN')).language.name).toBe('en');
  });

  test('the English dictionary is English and keeps every placeholder; the Japanese one is empty', async ({ request }) => {
    const { dictionary } = await load(request, 'en');
    const entries = Object.entries(dictionary);
    expect(entries.length).toBeGreaterThan(200);
    const placeholders = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort();
    for (const [key, value] of entries) {
      expect(typeof value, key).toBe('string');
      expect(value, key).not.toBe('');
      expect(value, key).not.toMatch(japanese);
      expect(placeholders(value), key).toEqual(placeholders(key));
    }
    for (const cookie of [undefined, 'ja', 'fr']) expect((await load(request, cookie)).dictionary).toEqual({});
  });

  test('a page can import the module and sees the same values', async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'message-language', value: 'en', url: baseURL! }]);
    await page.goto('/settings.html');
    const loaded = await page.evaluate(async () => {
      const path = '/message-language.js';
      const module = await import(path);
      return { name: module.language.name, size: Object.keys(module.dictionary).length };
    });
    expect(loaded.name).toBe('en');
    expect(loaded.size).toBeGreaterThan(200);
  });
});

test.describe('which language the host picks', () => {
  const send = (request: APIRequestContext, options?: { headers: Record<string, string> }) =>
    postJournal(request, '/api/calculate', '-120000', options);
  const expectIn = async (response: APIResponse, language: 'ja' | 'en') => {
    expect(response.status()).toBe(400);
    expect(await messageOf(response)).toBe(invalidAmount[language]);
  };

  test('no header and no cookie is Japanese', async ({ request }) => expectIn(await send(request), 'ja'));
  test('the header selects English', async ({ request }) => expectIn(await send(request, languageHeader('en')), 'en'));
  test('the header names are case-insensitive', async ({ request }) => {
    await expectIn(await send(request, languageHeader('EN')), 'en');
    await expectIn(await send(request, { headers: { 'Message-Language': 'En', cookie: 'message-language=JA' } }), 'en');
  });
  test('the cookie selects English when there is no header', async ({ request }) =>
    expectIn(await send(request, languageCookie('en')), 'en'));
  test('the header wins over the cookie', async ({ request }) =>
    expectIn(await send(request, { headers: { 'Message-Language': 'ja', cookie: 'message-language=en' } }), 'ja'));
  test('an unknown header is ignored and the cookie decides', async ({ request }) => {
    await expectIn(await send(request, { headers: { 'Message-Language': 'fr', cookie: 'message-language=en' } }), 'en');
    await expectIn(await send(request, languageHeader('fr')), 'ja');
  });
  test('an unknown cookie is ignored', async ({ request }) =>
    expectIn(await send(request, languageCookie('fr')), 'ja'));
});

test.describe('error responses in both languages', () => {
  test('every error keeps its status and ids, and only the message changes language', async ({ request }) => {
    for (const { name, send } of cases) {
      await test.step(name, async () => {
        const ja = await send(request, languageHeader('ja').headers);
        const en = await send(request, languageHeader('en').headers);
        const [jaBody, enBody] = [await ja.json(), await en.json()];
        expect(ja.status(), JSON.stringify(jaBody)).toBeGreaterThanOrEqual(400);
        expect(en.status()).toBe(ja.status());
        const { message: jaMessage, ...jaRest } = jaBody;
        const { message: enMessage, ...enRest } = enBody;
        expect(enRest).toEqual(jaRest);
        expect(jaRest.code).toEqual(expect.any(String));
        expect(enMessage).not.toBe(jaMessage);
        expect(enMessage).not.toMatch(japanese);
        expect(jaMessage).toMatch(japanese);
      });
    }
  });

  test('the codes and ids the cases are expected to return', async ({ request }) => {
    const en = languageHeader('en').headers;
    const expected: [string, number, Record<string, unknown>][] = [
      ['INVALID_AMOUNT', 400, { code: 'INVALID_AMOUNT', entryId: 'sale' }],
      ['UNKNOWN_NUMBER_CULTURE', 409, { code: 'UNKNOWN_NUMBER_CULTURE' }],
      ['MISSING_ANSWERS', 400, { code: 'MISSING_ANSWERS' }],
      ['UNKNOWN_WORKSHEET', 404, { code: 'UNKNOWN_WORKSHEET' }],
      ['INVALID_PERCENTAGE', 400, { code: 'INVALID_PERCENTAGE' }],
      ['indexed INVALID_AMOUNT', 400, { code: 'INVALID_AMOUNT' }],
      ['INVALID_ALLOWANCE_RATE', 400, { code: 'INVALID_ALLOWANCE_RATE' }],
      ['register assets useful life', 400, { code: 'INVALID_REGISTER', eventId: 'e' }],
      ['register minor-unit amount 1,0 at scale 0', 400, { code: 'INVALID_REGISTER', eventId: 'e' }],
      ['register identifier with a leading space', 400, { code: 'INVALID_REGISTER', eventId: 'e' }],
    ];
    for (const [name, status, body] of expected) {
      const response = await cases.find(item => item.name === name)!.send(request, en);
      expect(response.status(), name).toBe(status);
      expect(await response.json(), name).toMatchObject(body);
    }
  });

  test('exact English messages', async ({ request }) => {
    const en = languageHeader('en').headers;
    const message = async (name: string) => messageOf(await cases.find(item => item.name === name)!.send(request, en));
    expect(await message('INVALID_AMOUNT')).toBe(invalidAmount.en);
    expect(await message('register inventory receipt quantity')).toBe('Quantity must be greater than 0.');
    expect(await message('register assets disposal cost')).toBe('Disposed cost must be greater than 0.');
    expect(await message('register assets useful life')).toBe('Useful life must be a whole number from 1 to 1200.');
    expect(await message('UNKNOWN_NUMBER_CULTURE')).toBe('The number format setting has changed. Reload the page.');
    expect(await message('indexed INVALID_AMOUNT')).toBe('Enter amount 2 as a number with at most 18 decimal places.');
    expect(await message('MISSING_ANSWERS')).toBe('Answer at least one question.');
    expect(await message('register minor-unit amount 1,0 at scale 0'))
      .toBe('Amount must be a number with at most 30 integer digits and 0 decimal places.');
    expect(await message('register identifier with a leading space'))
      .toBe('Item ID must be 1 to 128 characters with no space at either end.');
  });

  test('an invalid rounding setting is rejected in the requested language', async ({ request }) => {
    const response = await request.put('/api/settings/rounding', { ...languageHeader('en'), data: { mode: 'bogus' } });
    expect(response.status()).toBeGreaterThanOrEqual(400);
    expect(await messageOf(response)).not.toMatch(japanese);
  });
});

test.describe('pages in English', () => {
  const calculate = (page: Page) => Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/calculate' && response.request().method() === 'POST'),
    page.getByTestId('calculate').click(),
  ]);

  test.describe('with the cookie', () => {
    test.beforeEach(async ({ page, baseURL }) => {
      await page.context().addCookies([{ name: 'message-language', value: 'en', url: baseURL! }]);
    });

    test('the lesson page shows its progress, balance and errors in English', async ({ page }) => {
      await page.goto('/');
      const status = page.getByTestId('calculation-status');
      await expect(status).toHaveText('The financial statements have been updated.');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      const entry = page.getByTestId('entry-0');
      const balance = entry.locator('.entry-balance');
      await expect(balance).toHaveText('Debit 120,000 / Credit 120,000');
      await entry.getByTestId('amount-1').fill('-120000');
      await expect(balance).toHaveText('Check the accounts and amounts');
      await expect(balance).toHaveAttribute('data-state', 'incomplete');

      const [response] = await calculate(page);
      expect(response.status()).toBe(400);
      expect(response.request().headers()['message-language']).toBe('en');
      expect(await messageOf(response)).toBe(invalidAmount.en);
      const error = page.getByTestId('calculation-error');
      await expect(error).toHaveText(invalidAmount.en);
    });

    test('a page keeps its own language after another tab changes the cookie', async ({ page, baseURL }) => {
      await page.goto('/');
      const entry = page.getByTestId('entry-0');
      await expect(entry.locator('.entry-balance')).toHaveAttribute('data-state', 'balanced');
      await page.context().addCookies([{ name: 'message-language', value: 'ja', url: baseURL! }]);
      const totals = page.waitForRequest(request => new URL(request.url()).pathname === '/api/journal/totals' &&
        request.postData()?.includes('"-120000"') === true);
      await entry.getByTestId('amount-1').fill('-120000');
      expect((await totals).headers()['message-language']).toBe('en');
      const [response] = await calculate(page);
      expect(response.request().headers()['message-language']).toBe('en');
      expect(await messageOf(response)).toBe(invalidAmount.en);
      await expect(page.getByTestId('calculation-error')).toHaveText(invalidAmount.en);
    });

    test('the worksheet asks for an answer in English', async ({ page }) => {
      await page.goto('/?lesson=g3-basic-equation');
      await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', 'g3-basic-equation');
      await page.getByTestId('check-answers').click();
      const status = page.getByTestId('answer-status');
      await expect(status).toHaveText('Enter at least one answer.');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    });

    test('the registers page reports a rejected event in English', async ({ page }) => {
      await page.goto('/registers.html');
      await page.locator('[data-register="inventory"]').click();
      await page.locator('#register-example').click();
      await page.getByRole('group', { name: 'Transaction 2', exact: true }).getByLabel('Quantity', { exact: true }).fill('-1');
      await page.locator('#register-calculate').click();
      const status = page.locator('#register-status');
      await expect(status).toHaveText(/ — Quantity must be greater than 0\.$/);
    });
  });

  test('without a cookie the same messages are Japanese', async ({ page }) => {
    await page.goto('/');
    const status = page.getByTestId('calculation-status');
    await expect(status).toHaveText('3表を更新しました。');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    const entry = page.getByTestId('entry-0');
    await expect(entry.locator('.entry-balance')).toHaveText('借方 120,000 ／ 貸方 120,000');
    await entry.getByTestId('amount-1').fill('-120000');
    await expect(entry.locator('.entry-balance')).toHaveText('科目と金額を確認してください');
    const [response] = await calculate(page);
    expect(response.request().headers()['message-language']).toBe('ja');
    await expect(page.getByTestId('calculation-error')).toHaveText(invalidAmount.ja);
  });
});

test.describe('the settings page picks the message language', () => {
  test('lists the languages, each marked with its own lang', async ({ page }) => {
    await page.goto('/settings.html');
    const options = page.getByTestId('message-language').locator('option');
    await expect(options).toHaveText(['日本語', 'English']);
    expect(await options.evaluateAll(nodes => nodes.map(node => [(node as HTMLOptionElement).value, (node as HTMLOptionElement).lang])))
      .toEqual([['ja', 'ja'], ['en', 'en']]);
    await expect(page.getByTestId('message-language')).toHaveValue('ja');
  });

  test('the picker shows the cookie', async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'message-language', value: 'en', url: baseURL! }]);
    await page.goto('/settings.html');
    await expect(page.getByTestId('message-language')).toHaveValue('en');
  });

  test('selecting a language changes nothing until it is applied', async ({ page }) => {
    await page.goto('/settings.html');
    await page.getByTestId('message-language').selectOption('en');
    expect(await cookieValue(page, 'message-language')).toBeUndefined();
    expect(page.url()).not.toContain('#message-language');
  });

  test('applying English reloads, keeps the focus on the picker and changes the other pages', async ({ page }) => {
    await page.goto('/settings.html');
    const picker = page.getByTestId('message-language');
    await picker.selectOption('en');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('apply-message-language').click()]);
    await expect(picker).toHaveValue('en');
    await expect(picker).toBeFocused();
    expect(page.url()).toContain('#message-language');
    expect(await cookieValue(page, 'message-language')).toBe('en');
    await page.goto('/');
    await expect(page.getByTestId('calculation-status')).toHaveText('The financial statements have been updated.');
  });
});
