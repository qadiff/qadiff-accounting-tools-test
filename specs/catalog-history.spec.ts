import { expect, test } from '@playwright/test';
import { calculate, openLesson } from '../support/journal.js';

test('ページ内リンクをたどった履歴を戻る・進むと、URLと仕訳の教材がそろう', async ({ page }) => {
  let documentRequests = 0;
  page.on('request', request => {
    if (request.isNavigationRequest()) documentRequests++;
  });
  const title = page.getByTestId('lesson-title');
  const search = page.getByTestId('lesson-search');
  const status = page.getByTestId('calculation-status');
  const memo = page.getByTestId('entry-0').getByRole('textbox', { name: /摘要/ });
  const guide = page.getByRole('link', { name: '解説', exact: true });

  await openLesson(page, 'credit-sale');
  await expect(status).toHaveText('3表を更新しました。');
  await memo.fill('掛売の下書き');
  await guide.click();
  await expect(page).toHaveURL(/\?lesson=credit-sale#guide$/);

  await search.fill('減価償却');
  await expect(page.getByTestId('lesson-credit-sale')).toHaveCount(0);
  await page.getByTestId('lesson-depreciation').click();
  await expect(page).toHaveURL(/\?lesson=depreciation#guide$/);
  await expect(status).toHaveText('3表を更新しました。');
  await memo.fill('減価償却の下書き');
  await page.getByRole('link', { name: '仕訳帳', exact: true }).click();
  await expect(page).toHaveURL(/\?lesson=depreciation#journal$/);

  await page.goBack();
  await expect(page).toHaveURL(/\?lesson=depreciation#guide$/);
  await expect(title).toHaveAttribute('data-lesson-id', 'depreciation');
  await expect(memo).toHaveValue('減価償却の下書き');
  await expect(search).toHaveValue('減価償却');
  await expect(status).toBeEmpty();

  await page.goBack();
  await expect(page).toHaveURL(/\?lesson=credit-sale$/);
  await expect(title).toHaveAttribute('data-lesson-id', 'credit-sale');
  await expect(page.getByTestId('lesson-credit-sale')).toHaveAttribute('aria-current', 'true');
  await expect(search).toHaveValue('');
  await expect(memo).toHaveValue('掛売の下書き');
  await calculate(page, 'credit-sale');

  await page.goForward();
  await expect(page).toHaveURL(/\?lesson=depreciation#guide$/);
  await expect(title).toHaveAttribute('data-lesson-id', 'depreciation');
  await expect(page.getByTestId('lesson-depreciation')).toHaveAttribute('aria-current', 'true');
  await expect(memo).toHaveValue('減価償却の下書き');
  await calculate(page, 'depreciation');
  expect(documentRequests).toBe(1);
});

test('存在しない教材を開くと、URLと計算は既定の教材を使う', async ({ page }) => {
  await page.goto('/?lesson=unknown-lesson&source=bookmark#guide');
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', 'credit-sale');
  await expect(page).toHaveURL(/\?lesson=credit-sale&source=bookmark#guide$/);
  await calculate(page, 'credit-sale');
});
