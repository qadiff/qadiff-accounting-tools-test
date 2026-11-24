import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const isText = value => typeof value === 'string' && value.trim().length > 0;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDuration = value => Number.isFinite(value) && value >= 0;

export function httpUrl(value, label) {
  const url = typeof value === 'string' && /^https?:\/\//i.test(value) ? URL.parse(value) : null;
  assert(url && !url.username && !url.password, `${label} must be an absolute HTTP(S) URL without credentials.`);
  return url.href;
}

function* testSpecs(suite, parentTitles = []) {
  for (const spec of suite.specs) {
    const title = [...parentTitles, spec.title].join(' › ');
    for (const test of spec.tests) yield { spec, test, title };
  }
  for (const child of suite.suites ?? []) yield* testSpecs(child, [...parentTitles, child.title]);
}

function readAttachment(attachment, title) {
  const label = `${attachment.name} attachment in ${title}`;
  assert(attachment.contentType === 'application/json' && isText(attachment.body), `Invalid ${label}.`);
  let payload;
  try {
    payload = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
  } catch (cause) {
    throw new Error(`Could not read JSON from ${label}.`, { cause });
  }
  assert(isRecord(payload), `Invalid ${attachment.name} payload in ${title}.`);
  return payload;
}

function collectEvidence(report) {
  const { stats } = report;
  assert(report.errors.length === 0 && stats.unexpected === 0 && stats.flaky === 0 && stats.skipped === 0,
    'The Playwright report must contain a passing run with no failed, flaky or skipped tests.');
  assert(Number.isFinite(Date.parse(stats.startTime)) && isDuration(stats.duration),
    'The Playwright report is missing run timing.');

  const tests = [];
  const lessons = new Map();
  let curriculum;
  for (const suite of report.suites) {
    for (const { spec, test, title } of testSpecs(suite)) {
      const [result] = test.results;
      assert(spec.ok && test.expectedStatus === 'passed' && test.status === 'expected' &&
        test.results.length === 1 && result.status === 'passed' && result.retry === 0 && result.errors.length === 0,
        `Test did not pass on its first attempt: ${title}`);
      assert(isText(test.projectName) && isText(spec.file) && isText(spec.title) && isDuration(result.duration),
        `Missing Playwright test metadata for ${title}.`);
      const testRecord = { project: test.projectName, file: basename(spec.file), title, durationMs: result.duration };
      tests.push(testRecord);

      const attachments = result.attachments.filter(item => ['curriculum-evidence', 'lesson-evidence'].includes(item.name));
      assert(attachments.length <= 1, `Multiple evidence attachments in ${title}.`);
      const [attachment] = attachments;
      if (!attachment) continue;
      const payload = readAttachment(attachment, title);
      if (attachment.name === 'curriculum-evidence') {
        assert(!curriculum, 'Multiple curriculum evidence attachments.');
        curriculum = payload;
      } else {
        const id = payload.lesson?.id;
        assert(typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id),
          `Invalid lesson ID in ${title}.`);
        assert(!lessons.has(id), `Duplicate lesson evidence for ${id}.`);
        lessons.set(id, { payload, testRecord });
      }
    }
  }
  assert(tests.length > 0 && tests.length === stats.expected, 'Playwright test counts do not match the report.');
  assert(curriculum, 'Missing curriculum evidence.');
  return { tests, lessons, curriculum };
}

function unique(values, label) {
  assert(Array.isArray(values) && values.every(isText), `Invalid IDs in ${label}.`);
  const ids = new Set(values);
  assert(ids.size === values.length, `Duplicate IDs in ${label}.`);
  return ids;
}

function validateCurriculum(curriculum, lessons) {
  const { edition, sourceUrl, officialPositions, topics, lessonIds } = curriculum;
  assert(isText(edition) && Number.isSafeInteger(officialPositions) && officialPositions > 0 &&
    Array.isArray(topics) && topics.length > 0, 'Incomplete curriculum evidence.');
  httpUrl(sourceUrl, 'Curriculum source');
  const declared = unique(lessonIds, 'the curriculum lesson catalog');
  assert(declared.size > 0, 'The curriculum lesson catalog is empty.');
  const missing = lessonIds.filter(id => !lessons.has(id));
  const extra = [...lessons.keys()].filter(id => !declared.has(id));
  assert(missing.length === 0 && extra.length === 0,
    `Lesson evidence does not match the catalog. Missing: ${missing.join(', ') || 'none'}. Extra: ${extra.join(', ') || 'none'}.`);

  unique(topics.map(topic => topic.id), 'the curriculum topics');
  const topicIdsByLesson = new Map(lessonIds.map(id => [id, []]));
  for (const topic of topics) {
    assert(isText(topic.title) && isText(topic.section) && isText(topic.source?.label) &&
      Number.isSafeInteger(topic.page) && topic.page > 0, `Incomplete topic evidence for ${topic.id}.`);
    httpUrl(topic.source.url, `Source for ${topic.id}`);
    assert(unique(topic.lessonIds, `topic ${topic.id}`).size > 0, `Topic ${topic.id} has no lessons.`);
    for (const id of topic.lessonIds) {
      const lesson = lessons.get(id)?.payload.lesson;
      assert(lesson && lesson.grade === topic.grade && lesson.category === topic.category,
        `Lesson ${id} is outside the scope of topic ${topic.id}.`);
      topicIdsByLesson.get(id).push(topic.id);
    }
  }
  return topicIdsByLesson;
}

function lessonSummary(payload, testRecord, linkedTopics) {
  const { lesson, actual, expected, answers } = payload;
  const { id, title, grade, category, topicIds = [], questions = [] } = lesson;
  assert(isText(title) && Number.isSafeInteger(grade) && grade > 0 && isText(category) &&
    Array.isArray(lesson.accounts) && Array.isArray(lesson.opening) && Array.isArray(lesson.entries) &&
    isText(lesson.source?.label) && Array.isArray(questions), `Incomplete lesson evidence for ${id}.`);
  httpUrl(lesson.source.url, `Source for ${id}`);
  const declaredTopics = unique(topicIds, `lesson ${id}`);
  assert(declaredTopics.size === linkedTopics.length && linkedTopics.every(topic => declaredTopics.has(topic)),
    `Lesson ${id} and curriculum topics disagree.`);
  assert(isRecord(answers) && unique(questions.map(question => question.id), `questions for ${id}`).size === Object.keys(answers).length &&
    questions.every(question => isText(question.prompt) && Object.hasOwn(answers, question.id) && typeof answers[question.id] === 'string'),
    `Recorded answers do not match the questions for ${id}.`);
  assert(isText(actual?.unit) && isRecord(actual.profitAndLoss) && isRecord(actual.balanceSheet) && isRecord(actual.cashFlow) &&
    Array.isArray(actual.ledger?.rows) && Array.isArray(actual.ledger?.carryForward) && isDeepStrictEqual(actual, expected),
    `Actual and expected reports are missing or differ for ${id}.`);
  return { id, title, grade, category, questions: questions.length, topicIds, testTitle: testRecord.title, file: testRecord.file, durationMs: testRecord.durationMs };
}

export function readEvidenceReport(report) {
  const { tests, lessons, curriculum } = collectEvidence(report);
  const { edition, sourceUrl, officialPositions, topics, lessonIds } = curriculum;
  const linkedTopics = validateCurriculum(curriculum, lessons);
  const summaries = lessonIds.map(id => {
    const { payload, testRecord } = lessons.get(id);
    return lessonSummary(payload, testRecord, linkedTopics.get(id));
  });
  const payloads = new Map(lessonIds.map(id => [id, lessons.get(id).payload]));
  return { edition, sourceUrl, officialPositions, topics, summaries, payloads, tests };
}
