import { expect, type Page } from '@playwright/test';
import { type Lesson } from './reference.js';

export async function readLessonCatalog(page: Page): Promise<Map<string, Lesson>> {
  const response = await page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/lessons' && response.request().method() === 'GET');
  expect(response.status()).toBe(200);
  const lessons: Lesson[] = await response.json();
  return new Map(lessons.map(lesson => [lesson.id, lesson]));
}

export function waitForExampleCalculation(page: Page, lessonId: string) {
  return page.waitForResponse(response => new URL(response.url()).pathname === '/api/calculate' &&
    response.request().method() === 'POST' && response.request().postDataJSON().lessonId === lessonId);
}
