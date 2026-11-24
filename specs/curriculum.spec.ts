import { readFileSync, readdirSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { attachEvidence, type CoverageTopic } from '../support/evidence.js';
import { reference, sortedReport, type Lesson, type WebReport } from '../support/reference.js';
import { readLessonCatalog, waitForExampleCalculation } from '../support/worksheet.js';

interface ExpectedLesson {
  netIncome: string;
  assets: string;
  liabilities: string;
  cash: string;
  operating: string;
  investing: string;
  financing: string;
  balances?: Record<string, string>;
  answers: Record<string, string>;
}

interface RequiredRows {
  grade: number;
  category: string;
  rows: { page: number; chapter: string; items: string[] }[];
}

const fixtureDirectory = new URL('../fixtures/', import.meta.url);
const courseFiles = readdirSync(fixtureDirectory).filter(name => /^grade-[123](?:-[a-z]+)*\.json$/.test(name)).sort();
const requiredRows: RequiredRows[] = JSON.parse(
  readFileSync(new URL('../fixtures/required-syllabus.json', import.meta.url), 'utf8'),
);
const expectedLessons = new Map<string, ExpectedLesson>();
for (const course of courseFiles) {
  const expectations: Record<string, ExpectedLesson> = JSON.parse(
    readFileSync(new URL(course, fixtureDirectory), 'utf8'),
  );
  if (!Object.keys(expectations).length) throw new Error('No expectations in ' + course);
  for (const [id, example] of Object.entries(expectations)) {
    if (expectedLessons.has(id)) throw new Error('Duplicate fixture ID ' + id);
    expectedLessons.set(id, example);
  }
}

const yen = new Intl.NumberFormat('ja-JP');
const format = (amount: string) => yen.format(BigInt(amount));

async function getJson<T>(request: APIRequestContext, url: string): Promise<T> {
  const response = await request.get(url);
  await expect(response).toBeOK();
  return response.json();
}

async function openExample(page: Page, lessonId: string): Promise<WebReport> {
  const [response] = await Promise.all([
    waitForExampleCalculation(page, lessonId),
    page.goto('/?lesson=' + encodeURIComponent(lessonId)),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lessonId);
  await expect(page.getByTestId('calculation-status')).toHaveText('3表を更新しました。');
  return response.json();
}

function expectGolden(report: WebReport, expected: ExpectedLesson) {
  expect(report.profitAndLoss.netIncome).toBe(expected.netIncome);
  expect(report.balanceSheet.assets.total).toBe(expected.assets);
  expect(report.balanceSheet.liabilities.total).toBe(expected.liabilities);
  expect(report.cashFlow.closingCash).toBe(expected.cash);
  expect(report.cashFlow.operating).toBe(expected.operating);
  expect(report.cashFlow.investing).toBe(expected.investing);
  expect(report.cashFlow.financing).toBe(expected.financing);
  const closing = Object.fromEntries(report.ledger.rows.map(row => [row.account, row.closing]));
  expect(closing).toMatchObject(expected.balances ?? {});
  const bs = report.balanceSheet;
  const cf = report.cashFlow;
  expect(BigInt(bs.assets.total)).toBe(BigInt(bs.liabilities.total) + BigInt(bs.totalEquity));
  expect(bs.periodNetIncome).toBe(report.profitAndLoss.netIncome);
  expect(bs.cashAndEquivalents).toBe(cf.closingCash);
  expect(BigInt(cf.openingCash) + BigInt(cf.netChange)).toBe(BigInt(cf.closingCash));
}

function sectionMatches(section: string, chapter: string, item: string) {
  const actual = section.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const expected = [chapter, item].filter(Boolean).join(' ');
  if (actual === expected || actual.startsWith(expected + ' ')) return true;
  const [number, letter, clause] = item.split(' ');
  const prefix = chapter + ' ' + number + ' ';
  return !clause && letter && actual.startsWith(prefix) &&
    actual.slice(prefix.length).split(/[・、/ ]+/).includes(letter);
}

async function answerQuestions(page: Page, lesson: Lesson, expected: ExpectedLesson) {
  const questions = lesson.questions ?? [];
  expect(questions.map(question => question.id).sort()).toEqual(Object.keys(expected.answers).sort());
  for (const question of questions) {
    const field = page.getByTestId('question-' + question.id);
    const answer = expected.answers[question.id];
    if (question.options) await field.selectOption(answer);
    else await field.fill(answer);
  }
  await page.getByTestId('check-answers').click();
  await expect(page.getByTestId('answer-status')).toHaveText(questions.length + '問中 ' + questions.length + '問正解');
  for (const question of questions) {
    const feedback = page.getByTestId('answer-' + question.id);
    await expect(feedback).toHaveAttribute('data-correct', 'true');
    await expect(feedback).toContainText('正解');
  }
}

test.describe.configure({ mode: 'parallel' });

test('2026年度の出題論点・教材・独立期待値が相互に対応する', async ({ request }, testInfo) => {
  const [coverage, lessons] = await Promise.all([
    getJson<{ edition: string; sourceUrl: string; lessonCount: number; topics: CoverageTopic[] }>(request, '/api/coverage'),
    getJson<Lesson[]>(request, '/api/lessons'),
  ]);
  expect(coverage.edition).toBe('2026年度');
  expect(coverage.sourceUrl).toBe('https://www.kentei.ne.jp/bookkeeping/exam-list');
  expect(coverage.lessonCount).toBe(lessons.length);
  expect(new Set(coverage.topics.map(topic => topic.id)).size).toBe(coverage.topics.length);
  const missingRows = requiredRows.flatMap(course => {
    const scoped = coverage.topics.filter(topic => topic.grade === course.grade && topic.category === course.category);
    return course.rows.flatMap(row => row.items
      .filter(item => !scoped.some(topic => topic.page === row.page && sectionMatches(topic.section, row.chapter, item)))
      .map(item => [course.grade + '級', course.category, 'p.' + row.page, row.chapter, item].join(' ').trim()));
  });
  expect(missingRows).toEqual([]);
  const indexed = new Map(lessons.map(lesson => [lesson.id, lesson]));
  const topics = new Map(coverage.topics.map(topic => [topic.id, topic]));
  const linked = new Set<string>();
  for (const topic of coverage.topics) {
    const source = new URL(topic.source.url);
    expect(source.protocol).toBe('https:');
    expect(source.hostname).toBe('www.kentei.ne.jp');
    expect(source.hash).toBe('#page=' + topic.page);
    expect(topic.section.trim()).not.toBe('');
    expect(topic.lessonIds.length).toBeGreaterThan(0);
    for (const id of topic.lessonIds) {
      const lesson = indexed.get(id);
      expect(lesson?.grade).toBe(topic.grade);
      expect(lesson?.category).toBe(topic.category);
      expect(lesson?.topicIds).toContain(topic.id);
      expect(expectedLessons.has(id)).toBe(true);
      linked.add(id);
    }
  }
  expect([...linked].sort()).toEqual([...expectedLessons.keys()].sort());
  for (const lesson of lessons.filter(item => item.topicIds)) {
    expect(expectedLessons.has(lesson.id)).toBe(true);
    if (lesson.grade === 1) {
      expect(lesson.sourceTables?.length ?? 0, lesson.id).toBeGreaterThan(0);
      for (const table of lesson.sourceTables ?? []) {
        expect(table.title.trim()).not.toBe('');
        expect(table.rows.length).toBeGreaterThan(0);
      }
    }
    for (const topicId of lesson.topicIds ?? [])
      expect(topics.get(topicId)?.lessonIds).toContain(lesson.id);
    for (const question of lesson.questions ?? []) {
      expect(question).not.toHaveProperty('answer');
      expect(question).not.toHaveProperty('formula');
    }
  }
  await attachEvidence(testInfo, 'curriculum-evidence', {
    edition: coverage.edition,
    sourceUrl: coverage.sourceUrl,
    officialPositions: requiredRows.flatMap(course => course.rows).reduce((sum, row) => sum + row.items.length, 0),
    topics: coverage.topics,
    lessonIds: lessons.map(lesson => lesson.id),
  });
});

for (const [id, expected] of expectedLessons) {
  test(id + 'の仕訳、帳簿、3表、確認問題を照合する', async ({ page }, testInfo) => {
    const [catalog, report] = await Promise.all([
      readLessonCatalog(page),
      openExample(page, id),
    ]);
    const lesson = catalog.get(id);
    if (!lesson) throw new Error('Missing lesson ' + id);
    expectGolden(report, expected);
    const actual = sortedReport(report);
    const referenceReport = reference(lesson);
    expect(actual).toEqual(referenceReport);
    await expect(page.getByTestId('pl-net-income')).toHaveText(format(expected.netIncome));
    await page.getByTestId('tab-bs').click();
    await expect(page.getByTestId('bs-assets')).toHaveText(format(expected.assets));
    await expect(page.getByTestId('bs-liabilities')).toHaveText(format(expected.liabilities));
    await expect(page.getByTestId('bs-period-net-income')).toHaveText(format(expected.netIncome));
    await expect(page.getByTestId('bs-cash')).toHaveText(format(expected.cash));
    await page.getByTestId('tab-cs').click();
    await expect(page.getByTestId('cs-operating')).toHaveText(format(expected.operating));
    await expect(page.getByTestId('cs-investing')).toHaveText(format(expected.investing));
    await expect(page.getByTestId('cs-financing')).toHaveText(format(expected.financing));
    await expect(page.getByTestId('cs-closing-cash')).toHaveText(format(expected.cash));
    await expect(page.getByTestId('source-link')).toHaveAttribute('href', lesson.source.url);
    await answerQuestions(page, lesson, expected);
    await attachEvidence(testInfo, 'lesson-evidence', { lesson, actual, expected: referenceReport, answers: expected.answers });
  });
}

test('借貸が一致していても例題と異なる科目を識別し、元帳に実際の転記を表示する', async ({ page }) => {
  await openExample(page, 'credit-sale');
  await page.getByTestId('check-example').click();
  await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'true');
  const sale = page.getByTestId('entry-0');
  await sale.getByTestId('account-1').selectOption('capital');
  await page.getByTestId('calculate').click();
  await expect(page.getByTestId('pl-net-income')).toHaveText('0');
  await page.getByTestId('check-example').click();
  await expect(page.getByTestId('example-result')).toHaveAttribute('data-match', 'false');
  await expect(page.getByTestId('calculation-error')).toBeHidden();
  await page.getByTestId('show-books').click();
  const trial = page.locator('#trial-balance');
  await expect(trial.getByRole('row', { name: '資本金 -300,000 0 120,000 -420,000' })).toBeVisible();
  await page.getByLabel('元帳の勘定科目').selectOption('accounts-receivable');
  const ledger = page.locator('#account-ledger');
  await expect(ledger.getByRole('row').last().getByRole('cell')).toHaveText(['0', '90,000', '30,000']);
  await page.getByTestId('reset').click();
  await expect(page.getByTestId('pl-net-income')).toHaveText('120,000');
});

test('論点検索から例題に進み、誤答から途中式を確認できる', async ({ page, request }) => {
  const coverage = await getJson<{ topics: CoverageTopic[] }>(request, '/api/coverage');
  const topic = coverage.topics.find(item => item.category === '工業簿記' && item.title.includes('損益分岐'));
  if (!topic) throw new Error('Missing break-even topic');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('grade-2').click();
  await page.getByRole('combobox', { name: '科目', exact: true }).selectOption('工業簿記');
  await page.getByTestId('lesson-search').fill('損益分岐');
  const lessonId = topic.lessonIds[0];
  await page.getByTestId('lesson-' + lessonId).click();
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', lessonId);
  await expect(page.locator('#cvp-profit')).toHaveText('-96,000 円');
  await page.getByRole('slider', { name: /販売数量/ }).press('End');
  await expect(page.locator('#cvp-sales')).toHaveText('480,000 円');
  await expect(page.locator('#cvp-cost')).toHaveText('384,000 円');
  await expect(page.locator('#cvp-profit')).toHaveText('96,000 円');
  const intersection = page.getByTestId('question-intersection');
  await intersection.fill('201');
  await page.getByTestId('check-answers').click();
  const feedback = page.getByTestId('answer-intersection');
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveAttribute('data-correct', 'false');
  await expect(feedback).toContainText('正答 200個');
  await expect(feedback).toContainText('1個当たり限界利益は480円です。固定費96,000円を回収するには200個が必要');
  await intersection.fill('200');
  await page.getByTestId('check-answers').click();
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveAttribute('data-correct', 'true');
  await page.getByRole('link', { name: '出題範囲から探す' }).click();
  await expect(page.getByRole('heading', { name: '出題範囲と例題' })).toBeVisible();
  const otherTopic = coverage.topics.find(item => item.category === '工業簿記' && !item.lessonIds.includes(lessonId));
  if (!otherTopic) throw new Error('Expected a second industrial topic');
  const group = page.locator('.coverage-group').filter({ hasText: '2級 工業簿記' });
  await group.locator('summary').click();
  await group.locator('#topic-' + otherTopic.id).getByRole('button').first().click();
  await expect(page.getByTestId('lesson-title')).toHaveAttribute('data-lesson-id', otherTopic.lessonIds[0]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('決算整理を変更すると8桁精算表とPLの利益が連動する', async ({ page }) => {
  await openExample(page, 'g3-eight-column-worksheet');
  await page.getByTestId('show-books').click();
  await page.getByRole('link', { name: '8桁精算表を見る' }).click();
  const paper = page.locator('#workpaper-table');
  await expect(paper).toBeVisible();
  const result = (name: string) => paper.getByRole('row').filter({
    has: page.getByRole('rowheader', { name, exact: true }),
  }).getByRole('cell');
  await expect(result('仕入')).toHaveText(['22,000', '0', '11,000', '8,000', '25,000', '0', '0', '0']);
  await expect(result('通信費')).toHaveText(['6,000', '0', '0', '1,400', '4,600', '0', '0', '0']);
  await expect(result('当期純利益')).toHaveText(['0', '0', '0', '0', '400', '0', '0', '400']);
  const entry = page.getByTestId('entry-5');
  const adjustments = [
    { amount: '1000', expense: '5,000', income: '0',
      row: '当期純利益', balance: ['0', '0', '0', '0'] },
    { amount: '600', expense: '5,400', income: '-400',
      row: '当期純損失', balance: ['0', '400', '400', '0'] },
  ];
  for (const adjustment of adjustments) {
    await entry.getByTestId('amount-0').fill(adjustment.amount);
    await entry.getByTestId('amount-1').fill(adjustment.amount);
    await page.getByTestId('calculate').click();
    await expect(page.getByTestId('pl-net-income')).toHaveText(adjustment.income);
    await expect(result('通信費')).toHaveText(['6,000', '0', '0', format(adjustment.amount), adjustment.expense, '0', '0', '0']);
    await expect(result(adjustment.row)).toHaveText(['0', '0', '0', '0', ...adjustment.balance]);
  }
});

test('最大明細数の元帳と並行計算で金額・開閉残高を保持する', async ({ request }) => {
  const lessons = await getJson<Lesson[]>(request, '/api/lessons');
  const basis = lessons.find(lesson => lesson.id === 'credit-sale');
  if (!basis) throw new Error('Missing credit sale');
  const amount = '9007199254740993';
  const fullEntries: Lesson['entries'] = Array.from({ length: 100 }, (_, index) => ({
    id: 'book-' + index, memo: '一括記帳の検証',
    lines: Array.from({ length: 10 }, () => [
      { account: 'cash', side: 'debit', amount, activity: 'operating' } as const,
      { account: 'sales', side: 'credit', amount } as const,
    ]).flat(),
  }));
  const books = [fullEntries, [], basis.entries, basis.entries.slice(0, 1)];
  await Promise.all(books.map(async (entries, index) => {
    const response = await request.post('/api/calculate', { data: { lessonId: basis.id, entries } });
    await expect(response).toBeOK();
    const expected = reference({ ...basis, entries });
    expect(sortedReport(await response.json())).toEqual({ ...expected, matchesExample: index === 2 });
  }));

  const tooMany = [...fullEntries, { ...fullEntries[0], id: 'overflow' }];
  const rejected = await request.post('/api/calculate', { data: { lessonId: basis.id, entries: tooMany } });
  expect(rejected.status()).toBe(400);
  expect(await rejected.json()).toMatchObject({ code: 'INVALID_DRAFT' });
});
