import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { reference, type Lesson } from '../support/reference.js';

const evidenceUrl = 'http://evidence.test/';
const source = { label: '演習資料', url: `${evidenceUrl}source` };
const topicId = 'sample-topic';
const lessons = [
  { id: 'lesson-a', title: '演習A', description: '演習Aの結果' },
  { id: 'lesson-b', title: '演習B', description: '演習Bの結果' },
].map(lesson => ({
  ...lesson, grade: 3, category: '商業簿記', topicIds: [topicId], accounts: [], opening: [], entries: [], source,
})) satisfies Lesson[];
const [firstLesson, secondLesson] = lessons;
const lessonPath = (id: string) => `/data/lessons/${id}.json`;
const lessonResults = new Map(lessons.map(lesson => {
  const report = reference(lesson);
  return [lessonPath(lesson.id), { lesson, actual: report, expected: report, answers: {} }];
}));
const revision = { sha: '0'.repeat(40), dirty: false };
const evidenceIndex = {
  schemaVersion: 1,
  edition: 'テスト版',
  worksheetUrl: `${evidenceUrl}worksheet/`,
  sourceUrl: source.url,
  officialPositions: 1,
  topics: [{
    id: topicId, title: '仕訳', grade: 3, category: '商業簿記', section: '第1項', page: 1,
    source, lessonIds: lessons.map(({ id }) => id),
  }],
  lessons: lessons.map(({ id, title, grade, category, topicIds }) => ({
    id, title, grade, category, topicIds, questions: 0, durationMs: 0,
  })),
  run: {
    startedAt: '2026-01-01T00:00:00Z', passed: 0, coreBinarySha256: '0'.repeat(64),
    coreChecks: [], leanToolchain: 'Lean', revisions: { core: revision, tools: revision, test: revision },
  },
  tests: [],
};
const siteAssets = new Map([
  ['/', 'index.html'], ['/app.js', 'app.js'], ['/styles.css', 'styles.css'],
  ['/dom.js', 'dom.js'], ['/lesson-view.js', 'lesson-view.js'],
]);

test.beforeEach(async ({ page }) => {
  await page.route(`${evidenceUrl}**`, async route => {
    const { pathname } = new URL(route.request().url());
    const asset = siteAssets.get(pathname);
    if (asset) {
      await route.fulfill({ path: fileURLToPath(new URL(`../site/${asset}`, import.meta.url)) });
      return;
    }
    const json = pathname === '/data/index.json' ? evidenceIndex : lessonResults.get(pathname);
    await route.fulfill(json ? { json } : { status: 404 });
  });
});

test('ignores an older failure after switching away from and back to a lesson', async ({ page }) => {
  const firstResultPath = lessonPath(firstLesson.id);
  const firstResultUrl = new URL(firstResultPath, evidenceUrl).href;
  const releaseFailure = Promise.withResolvers<void>();
  await page.route(firstResultUrl, async route => {
    await releaseFailure.promise;
    await route.fulfill({ status: 503 });
  }, { times: 1 });

  // Let the first request reach the app even after cancellation so the stale error path runs.
  await page.addInitScript(path => {
    const fetch = window.fetch.bind(window);
    let firstRequest = true;
    window.fetch = async (input, options) => {
      if (firstRequest && typeof input === 'string' && new URL(input, location.href).pathname === path) {
        firstRequest = false;
        const response = await fetch(input, { ...options, signal: undefined });
        // The app's rejection handler runs before the next frame.
        requestAnimationFrame(() => { document.documentElement.dataset.staleResponseDelivered = 'true'; });
        return response;
      }
      return fetch(input, options);
    };
  }, firstResultPath);

  const firstRequest = page.waitForRequest(firstResultUrl);
  try {
    await page.goto(evidenceUrl);
    await firstRequest;
    await page.getByRole('link', { name: secondLesson.title }).click();
    await expect(page.locator('#lesson-description')).toHaveText(secondLesson.description);
    await page.getByRole('link', { name: firstLesson.title }).click();
    await expect(page.locator('#lesson-description')).toHaveText(firstLesson.description);
    await expect(page.getByRole('tabpanel')).toBeVisible();
  } finally {
    releaseFailure.resolve();
  }

  await expect(page.locator('html')).toHaveAttribute('data-stale-response-delivered', 'true');
  await expect(page.locator('#lesson-status')).toBeEmpty();
  await expect(page.getByRole('tabpanel')).toBeVisible();
});

test('retries a failed lesson and goes back after selecting the same URL again', async ({ page }) => {
  await page.route(new URL(lessonPath(secondLesson.id), evidenceUrl).href,
    route => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto(evidenceUrl);
  await expect(page.locator('#lesson-description')).toHaveText(firstLesson.description);

  const secondLink = page.getByRole('link', { name: secondLesson.title });
  await secondLink.click();
  await expect(page.locator('#lesson-status')).toContainText('読み込めませんでした');
  await expect(page.getByRole('tabpanel')).toBeHidden();

  await secondLink.click();
  await expect(page.locator('#lesson-description')).toHaveText(secondLesson.description);
  await expect(page.locator('#lesson-status')).toBeEmpty();
  await expect(page.getByRole('tabpanel')).toBeVisible();

  await secondLink.click();
  await page.goBack();
  await expect(page).toHaveURL(evidenceUrl);
  await expect(page.locator('#lesson-description')).toHaveText(firstLesson.description);
  await expect(page.getByRole('tabpanel')).toBeVisible();
});
