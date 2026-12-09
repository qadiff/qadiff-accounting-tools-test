import type { APIRequestContext, APIResponse, Locator, Page, Request } from '@playwright/test';

// Request builders shared by the API-level specs. The pages send the culture in the `Number-Culture` header, so the
// helpers do too; `cultureCookie` is for the tests of the cookie fallback.
export const cultureHeader = (name: string) => ({ headers: { 'Number-Culture': name } });
export const cultureCookie = (name: string) => ({ headers: { cookie: `number-culture=${name}` } });

// The message language is chosen the same way: the `Message-Language` header, else the `message-language` cookie.
export const languageHeader = (name: string) => ({ headers: { 'Message-Language': name } });
export const languageCookie = (name: string) => ({ headers: { cookie: `message-language=${name}` } });

export type RequestOptions = { headers: Record<string, string> };

// The credit-sale lesson's draft: a receivable of 120,000 against a sales line whose amount the test chooses.
export const saleEntry = (amount: string) => ({
  id: 'sale', memo: '', lines: [
    { account: 'accounts-receivable', side: 'debit', amount: '120000' },
    { account: 'sales', side: 'credit', amount },
  ],
});

export const postJournal = (
  request: APIRequestContext, path: '/api/calculate' | '/api/journal/totals', amount: string, options?: RequestOptions,
): Promise<APIResponse> =>
  request.post(path, { ...options, data: { lessonId: 'credit-sale', entries: [saleEntry(amount)] } });

export const postRegister = (request: APIRequestContext, data: object, options?: RequestOptions) =>
  request.post('/api/registers/calculate', { ...options, data });

export const allowanceLesson = 'g3-bad-debt-allowance-reversal';

export const postAllowance = (request: APIRequestContext, entries: object[], allowanceRate: string, options?: RequestOptions) =>
  request.post('/api/adjust-allowance', { ...options, data: { lessonId: allowanceLesson, entries, allowanceRate } });

export const postRate = (request: APIRequestContext, body: { amounts: string[]; percentage: string }, options?: RequestOptions) =>
  request.post('/api/rates/calculate', { ...options, data: body });

export function waitForResponse(page: Page, method: string, path: string, matches?: (request: Request) => boolean) {
  return page.waitForResponse(response => new URL(response.url()).pathname === path &&
    response.request().method() === method && (matches?.(response.request()) ?? true));
}

export async function clickForResponse(button: Locator, method: string, path: string) {
  const [response] = await Promise.all([waitForResponse(button.page(), method, path), button.click()]);
  return response;
}
