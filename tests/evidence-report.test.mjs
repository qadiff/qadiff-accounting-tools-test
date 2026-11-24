import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEvidenceReport } from '../support/evidence-report.mjs';

const source = { label: 'Curriculum', url: 'https://example.invalid/curriculum#page=1' };
const lesson = {
  id: 'sample-lesson', title: 'Sample', grade: 3, category: 'Bookkeeping',
  source, accounts: [], opening: [], entries: [], topicIds: ['sample-topic'],
  questions: [{ id: 'sample-question', prompt: 'What is net income?' }],
};

function attachment(name, payload) {
  return { name, contentType: 'application/json', body: Buffer.from(JSON.stringify(payload)).toString('base64') };
}

function spec(title, evidence) {
  return {
    title, file: 'specs/curriculum.spec.ts', ok: true,
    tests: [{
      projectName: 'chromium', expectedStatus: 'passed', status: 'expected',
      results: [{ status: 'passed', retry: 0, duration: 10, errors: [], attachments: [evidence] }],
    }],
  };
}

function reportWithEvidence() {
  const actual = {
    unit: 'JPY', profitAndLoss: { netIncome: '0' }, balanceSheet: {},
    cashFlow: { closingCash: '0' }, ledger: { rows: [], carryForward: [] },
  };
  const payload = { lesson, actual, expected: structuredClone(actual), answers: { 'sample-question': '0' } };
  const curriculum = spec('curriculum', attachment('curriculum-evidence', {
    edition: '2026', sourceUrl: source.url, officialPositions: 1, lessonIds: [lesson.id],
    topics: [{
      id: 'sample-topic', title: 'Double entry', grade: 3, category: 'Bookkeeping',
      section: 'I', page: 1, source, lessonIds: [lesson.id],
    }],
  }));
  const exercise = spec('sample lesson', attachment('lesson-evidence', payload));
  const report = {
    errors: [],
    stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0, duration: 20, startTime: '2026-11-24T00:00:00Z' },
    suites: [{ specs: [curriculum], suites: [{ title: 'exercises', specs: [exercise] }] }],
  };
  return { report, result: exercise.tests[0].results[0], payload };
}

test('keeps lesson payloads and test metadata from a complete report', () => {
  const { report, payload } = reportWithEvidence();
  const evidence = readEvidenceReport(report);
  assert.equal(evidence.payloads.size, 1);
  assert.deepEqual(evidence.payloads.get(lesson.id), payload);
  assert.equal(evidence.officialPositions, 1);
  assert.equal(evidence.summaries[0].questions, 1);
  assert.equal(evidence.summaries[0].testTitle, 'exercises › sample lesson');
  assert.equal(evidence.tests[1].file, 'curriculum.spec.ts');
});

test('rejects a retried test even when the report summary says it passed', () => {
  const { report, result } = reportWithEvidence();
  result.retry = 1;
  assert.throws(() => readEvidenceReport(report), /did not pass on its first attempt: exercises › sample lesson/);
});

test('rejects a passing test whose declared lesson has no attachment', () => {
  const { report, result } = reportWithEvidence();
  result.attachments = [];
  assert.throws(() => readEvidenceReport(report), /Missing: sample-lesson/);
});

test('identifies the source test and attachment when JSON is malformed', () => {
  const { report, result } = reportWithEvidence();
  result.attachments[0].body = Buffer.from('{').toString('base64');
  assert.throws(() => readEvidenceReport(report), /Could not read JSON from lesson-evidence attachment in exercises › sample lesson/);
});

test('rejects an attached result that disagrees with its expected amounts', () => {
  const { report, result, payload } = reportWithEvidence();
  payload.actual.cashFlow.closingCash = '1';
  result.attachments = [attachment('lesson-evidence', payload)];
  assert.throws(() => readEvidenceReport(report), /Actual and expected reports are missing or differ for sample-lesson/);
});
