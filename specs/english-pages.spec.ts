import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  anyJapanese, compareTranslated, japanese, japaneseOnPage, openAllDetails, watchPageErrors,
} from '../support/language-scan.js';
import { allowanceLesson, languageHeader, postAllowance } from '../support/requests.js';

// With the language `en` the learner sees no Japanese: not in the pages, not in the lessons, the coverage and the
// rate exercises from the host, and not in the grading. The structure, ids, amounts and formulas stay the same.
const updated = { en: 'The financial statements have been updated.', ja: '3表を更新しました。' };

async function useLanguage(page: Page, name: string, baseURL: string) {
  await page.context().addCookies([{ name: 'message-language', value: name, url: baseURL }]);
}

// Everything a page shows once it has settled: details opened, then scanned.
async function scan(page: Page) {
  await openAllDetails(page);
  return japaneseOnPage(page);
}

async function openLessonPage(page: Page, lessonId: string) {
  await page.goto('/?lesson=' + lessonId);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lessonId);
  await expect(page.getByTestId('calculation-status')).toHaveText(updated.en);
  // The debit and credit totals of each entry arrive after the page has settled.
  await expect(page.locator('.entry-balance:not([data-state="balanced"]):not([data-state="mismatch"]):not([data-state="incomplete"])'))
    .toHaveCount(0);
}

const lessons = [
  ['the first lesson', 'credit-sale'],
  ['the allowance lesson', allowanceLesson],
  ['the basic equation', 'g3-basic-equation'],
  ['a Grade 1 industrial lesson with source tables', 'g1i-special-order-costs'],
  ['a Grade 2 industrial lesson', 'g2i-job-order-costing'],
] as const;

test.describe('no Japanese on the English pages', () => {
  test.beforeEach(async ({ page, baseURL }) => useLanguage(page, 'en', baseURL!));

  for (const [name, lessonId] of lessons) {
    test(`the lesson page: ${name}`, async ({ page }) => {
      const errors = watchPageErrors(page);
      await openLessonPage(page, lessonId);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      expect(await scan(page)).toEqual([]);
      errors.expectNone();
    });
  }

  test('the lesson with source tables shows them', async ({ page }) => {
    await openLessonPage(page, 'g1i-special-order-costs');
    expect(await page.locator('table').count()).toBeGreaterThan(0);
  });

  test('the allowance adjustment', async ({ page }) => {
    const errors = watchPageErrors(page);
    await openLessonPage(page, allowanceLesson);
    await page.getByTestId('allowance-rate').fill('4');
    await page.getByTestId('calculate-allowance').click();
    await expect(page.locator('#allowance-output')).toBeVisible();
    expect(await scan(page)).toEqual([]);
    errors.expectNone();
  });

  test('the settings page', async ({ page }) => {
    const errors = watchPageErrors(page);
    await page.goto('/settings.html');
    await expect(page.getByTestId('message-language')).toHaveValue('en');
    expect(await scan(page)).toEqual([]);
    errors.expectNone();
  });

  test('the rates page after an exercise check', async ({ page }) => {
    const errors = watchPageErrors(page);
    await page.goto('/rates.html');
    await page.getByTestId('calculate-rate').click();
    await expect(page.getByTestId('rate-detail')).toBeVisible();
    await page.getByTestId('rate-answer').fill('1');
    await page.getByTestId('check-rate-answer').click();
    await expect(page.getByTestId('rate-answer-result')).toBeVisible();
    expect(await scan(page)).toEqual([]);
    errors.expectNone();
  });

  for (const register of ['receivables', 'payables', 'inventory', 'assets']) {
    test(`the registers page: ${register}`, async ({ page }) => {
      const errors = watchPageErrors(page);
      await page.goto('/registers.html');
      await page.locator(`[data-register="${register}"]`).click();
      await page.locator('#register-example').click();
      await page.locator('#register-calculate').click();
      await expect(page.locator('#register-output')).toBeVisible();
      await expect(page.locator('#register-status')).not.toBeEmpty();
      expect(await scan(page)).toEqual([]);
      errors.expectNone();
    });
  }

  test('the worksheet after checking answers', async ({ page }) => {
    const errors = watchPageErrors(page);
    await openLessonPage(page, 'g3-basic-equation');
    await page.getByTestId('question-equity').fill('1');
    await page.getByTestId('question-elements').selectOption({ index: 2 });
    await page.getByTestId('check-answers').click();
    await expect(page.getByTestId('answer-equity')).toBeVisible();
    await expect(page.getByTestId('answer-elements')).toBeVisible();
    expect(await scan(page)).toEqual([]);
    errors.expectNone();
  });

  test('the period close flow', async ({ page }) => {
    const errors = watchPageErrors(page);
    await openLessonPage(page, 'g3-closing-and-carryforward');
    await page.getByTestId('close-period').click();
    await expect(page.getByTestId('closing-status')).toHaveText("The closing entries and next period's opening balances have been calculated.");
    await expect(page.getByTestId('next-opening')).toBeVisible();
    expect(await scan(page)).toEqual([]);
    errors.expectNone();
  });

  test('the scan sees Japanese where it exists', async ({ page }) => {
    // A control: the same scan finds a Japanese text and attribute that are not under another language's lang.
    await page.goto('/settings.html');
    await page.evaluate(() => {
      document.body.append(Object.assign(document.createElement('p'), { textContent: '日本語' }));
      document.body.append(Object.assign(document.createElement('p'), { title: 'ひらがな' }));
      document.body.append(Object.assign(document.createElement('p'), { lang: 'ja', textContent: '日本語' }));
    });
    const found = await japaneseOnPage(page);
    expect(found).toHaveLength(2);
  });
});

test.describe('the Japanese pages are Japanese (control)', () => {
  test.beforeEach(async ({ page, baseURL }) => useLanguage(page, 'ja', baseURL!));

  test('a lesson page, the settings page and the registers page have Japanese', async ({ page }) => {
    await page.goto('/?lesson=g3-basic-equation');
    await expect(page.getByTestId('calculation-status')).toHaveText(updated.ja);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    expect((await scan(page)).length).toBeGreaterThan(20);
    await page.goto('/settings.html');
    expect((await scan(page)).length).toBeGreaterThan(5);
    await page.goto('/registers.html');
    expect((await scan(page)).length).toBeGreaterThan(5);
  });
});

test.describe('the API in English', () => {
  const read = async (request: APIRequestContext, path: string, language: 'ja' | 'en') => {
    const response = await request.get(path, languageHeader(language));
    expect(response.status(), path).toBe(200);
    return response.json();
  };

  for (const path of ['/api/lessons', '/api/coverage', '/api/rates/exercises']) {
    test(`${path} has no Japanese and the same structure`, async ({ request }) => {
      const ja = await read(request, path, 'ja');
      const en = await read(request, path, 'en');
      expect(anyJapanese(ja).length, 'the Japanese response is Japanese').toBeGreaterThan(0);
      expect(anyJapanese(en).slice(0, 10)).toEqual([]);
      expect(compareTranslated(ja, en).slice(0, 10)).toEqual([]);
    });
  }

  test('an unknown language gives Japanese', async ({ request }) => {
    expect(anyJapanese(await read(request, '/api/rates/exercises', 'fr' as 'ja')).length).toBeGreaterThan(0);
  });
});

test.describe('grading in English', () => {
  const lessonId = 'g3-basic-equation';
  const grade = async (request: APIRequestContext, language: 'ja' | 'en', answers: object) => {
    const response = await request.post(`/api/lessons/${lessonId}/answers`, { ...languageHeader(language), data: { answers } });
    expect(response.status()).toBe(200);
    return (await response.json()).answers as { id: string; correct: boolean; answer: string; explanation: string }[];
  };
  const questionsOf = async (request: APIRequestContext, language: 'ja' | 'en') => {
    const lessons = await (await request.get('/api/lessons', languageHeader(language))).json();
    return lessons.find((lesson: { id: string }) => lesson.id === lessonId).questions as
      { id: string; options?: string[]; unit?: string }[];
  };

  test('a choice answer is graded in either language and explained in the requested one', async ({ request }) => {
    const [jaQuestions, enQuestions] = [await questionsOf(request, 'ja'), await questionsOf(request, 'en')];
    const jaOptions = jaQuestions.find(question => question.id === 'elements')!.options!;
    const enOptions = enQuestions.find(question => question.id === 'elements')!.options!;
    // The expected answer is what the host returns for any wrong answer.
    const [probe] = await grade(request, 'en', { elements: enOptions[2] });
    const expected = probe.answer;
    expect(enOptions).toContain(expected);
    const index = enOptions.indexOf(expected);
    const [right] = await grade(request, 'en', { elements: enOptions[index] });
    expect(right).toMatchObject({ id: 'elements', correct: true, answer: expected });
    expect(right.explanation).not.toMatch(japanese);
    expect(right.explanation).not.toBe('');
    // A page that another tab switched to Japanese still submits its own options: both languages are accepted.
    const [japaneseOption] = await grade(request, 'en', { elements: jaOptions[index] });
    expect(japaneseOption).toMatchObject({ correct: true, answer: expected });
    expect(japaneseOption.explanation).not.toMatch(japanese);
    const [wrongInJapanese] = await grade(request, 'en', { elements: jaOptions[(index + 1) % jaOptions.length] });
    expect(wrongInJapanese.correct).toBe(false);
    const [inJapanese] = await grade(request, 'ja', { elements: jaOptions[index] });
    expect(inJapanese).toMatchObject({ correct: true, answer: jaOptions[index] });
    expect(inJapanese.explanation).toMatch(japanese);
    const [englishInJapanese] = await grade(request, 'ja', { elements: enOptions[index] });
    expect(englishInJapanese).toMatchObject({ correct: true, answer: jaOptions[index] });
  });

  test('a numeric answer is graded the same in both languages', async ({ request }) => {
    const [probe] = await grade(request, 'en', { equity: '1' });
    expect(probe.correct).toBe(false);
    const expected = probe.answer;
    for (const answer of [expected, '1']) {
      const [en] = await grade(request, 'en', { equity: answer });
      const [ja] = await grade(request, 'ja', { equity: answer });
      expect(en.correct).toBe(answer === expected);
      expect(en.correct).toBe(ja.correct);
      expect(en.answer).toBe(ja.answer);
      expect(en.explanation).not.toMatch(japanese);
      expect(ja.explanation).toMatch(japanese);
    }
  });

  test.describe('in the browser', () => {
    test.beforeEach(async ({ page, baseURL }) => useLanguage(page, 'en', baseURL!));

    test('the worksheet shows the English feedback', async ({ page, request }) => {
      const enOptions = (await questionsOf(request, 'en')).find(question => question.id === 'elements')!.options!;
      const [probe] = await grade(request, 'en', { elements: enOptions[2] });
      await openLessonPage(page, lessonId);
      const select = page.getByTestId('question-elements');
      await expect(select.locator('option')).toHaveText(['Please choose', ...enOptions]);
      await select.selectOption(probe.answer);
      await page.getByTestId('check-answers').click();
      const feedback = page.getByTestId('answer-elements');
      await expect(feedback).toBeVisible();
      await expect(feedback).toHaveAttribute('data-correct', 'true');
      await expect(feedback.locator('strong')).toHaveText('Correct');
      await expect(feedback.locator('span')).toHaveText(probe.explanation);
      await expect(page.getByTestId('answer-status')).toHaveText('1 of 1 correct');
      await select.selectOption(enOptions.find(option => option !== probe.answer)!);
      await page.getByTestId('check-answers').click();
      await expect(feedback).toHaveAttribute('data-correct', 'false');
      await expect(feedback.locator('strong')).toHaveText(`Correct answer: ${probe.answer}`);
    });
  });
});

test.describe('the allowance and the closing account in English', () => {
  test('the proposed entry is named in English', async ({ request }) => {
    const en = languageHeader('en');
    const increase = await (await postAllowance(request, [], '5', en)).json();
    expect(increase.increase).not.toBe('0');
    expect(increase.entry.memo).toBe('Provision for doubtful accounts');
    const reversal = await (await postAllowance(request, [], '4', en)).json();
    expect(reversal.reversal).not.toBe('0');
    expect(reversal.entry.memo).toBe('Reversal of allowance for doubtful accounts');
    const ja = await (await postAllowance(request, [], '5', languageHeader('ja'))).json();
    expect(ja.entry.memo).toMatch(japanese);
    expect(ja.entry.lines).toEqual(increase.entry.lines);
  });

  test('the closing account default exists and is named Retained earnings', async ({ request }) => {
    const lessons = await (await request.get('/api/lessons', languageHeader('en'))).json();
    for (const id of [allowanceLesson, 'g3-closing-and-carryforward']) {
      const lesson = lessons.find((item: { id: string }) => item.id === id);
      const account = lesson.accounts.find((item: { id: string }) => item.id === lesson.closingAccount);
      expect(account, id).toBeDefined();
      expect(account.name).toMatch(/Retained earnings/);
    }
    const lesson = lessons.find((item: { id: string }) => item.id === allowanceLesson);
    expect(lesson.accounts.map((item: { name: string }) => item.name)).toContain('Retained earnings');
  });
});

test.describe('the rates page in English', () => {
  test.beforeEach(async ({ page, baseURL }) => useLanguage(page, 'en', baseURL!));

  test('an exercise is English and its check gives English feedback', async ({ page, request }) => {
    const exercises = await (await request.get('/api/rates/exercises', languageHeader('en'))).json();
    const exercise = exercises[0];
    await page.goto('/rates.html');
    await page.getByTestId('rate-exercise').selectOption(exercise.id);
    await expect(page.locator('#rate-prompt')).toHaveText(exercise.prompt);
    await expect(page.getByTestId('rate-exercise').locator('option').first()).toHaveText(exercise.title);
    expect(exercise.prompt).not.toMatch(japanese);
    await page.getByTestId('rate-answer').fill('1');
    await page.getByTestId('check-rate-answer').click();
    const feedback = page.getByTestId('rate-answer-result');
    await expect(feedback).toBeVisible();
    await expect(feedback).toHaveAttribute('data-correct', 'false');
    expect(await feedback.textContent()).not.toMatch(japanese);
    expect(await page.getByTestId('rate-expected').textContent()).not.toMatch(japanese);
    await expect(feedback).toHaveText(/\S/);
  });
});
