import { expect, type Page } from '@playwright/test';
import type { Lesson } from './reference.js';
import { waitForResponse } from './requests.js';

export async function readLessonCatalog(page: Page): Promise<Map<string, Lesson>> {
  const response = await waitForResponse(page, 'GET', '/api/lessons');
  expect(response.status()).toBe(200);
  const lessons: Lesson[] = await response.json();
  return new Map(lessons.map(lesson => [lesson.id, lesson]));
}

export function waitForExampleCalculation(page: Page, lessonId: string) {
  return waitForResponse(page, 'POST', '/api/calculate', request => request.postDataJSON().lessonId === lessonId);
}
