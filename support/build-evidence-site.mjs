import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const testDirectory = resolve(import.meta.dirname, '..');
const repositories = {
  core: resolve(testDirectory, '../qadiff-accounting-core'),
  tools: resolve(testDirectory, '../qadiff-accounting-tools'),
  test: testDirectory,
};
const coreBinary = join(repositories.core, '.lake/build/bin',
  process.platform === 'win32' ? 'accounting-core.exe' : 'accounting-core');
const siteFiles = ['index.html', 'app.js', 'dom.js', 'lesson-view.js', 'styles.css'];

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

const isText = value => typeof value === 'string' && value.trim().length > 0;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDuration = value => Number.isFinite(value) && value >= 0;

function httpUrl(value, label) {
  const url = typeof value === 'string' && /^https?:\/\//i.test(value) ? URL.parse(value) : null;
  requireEvidence(url && !url.username && !url.password, `${label} must be an absolute HTTP(S) URL without credentials.`);
  return url.href;
}

function repositorySnapshot() {
  return Object.fromEntries(Object.entries(repositories).map(([name, cwd]) => {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    const sha = git('rev-parse', '--verify', 'HEAD').trim();
    requireEvidence(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha), `Invalid Git revision for ${name}.`);
    const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all');
    return [name, { sha, status }];
  }));
}

function run(command, args, options, captureOutput = false) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: 'utf8',
    stdio: ['ignore', captureOutput ? 'pipe' : 'inherit', captureOutput ? 'pipe' : 'inherit'],
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  requireEvidence(result.status === 0, `${basename(command)} ${args.join(' ')} exited with ${result.signal ?? result.status}.`);
  return [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
}

function runCoreChecks(leanToolchain) {
  const env = { ...process.env, ELAN_TOOLCHAIN: leanToolchain };
  const options = { cwd: repositories.core, env };
  const pinnedVersion = /:v([0-9][^\s]*)$/.exec(leanToolchain)?.[1];
  const checks = [
    ['lake', 'env', 'lean', '--version'],
    ['lake', 'build'],
    ['lake', 'exe', 'core-tests'],
    ['python3', 'scripts/check_proofs.py'],
  ];
  return checks.map(([command, ...args]) => {
    const name = [command, ...args].join(' ');
    console.log(`> ${name}`);
    const output = run(command, args, options, true);
    if (name === 'lake env lean --version' && pinnedVersion) {
      requireEvidence(output.startsWith(`Lean (version ${pinnedVersion},`),
        `Lake is using ${output}, but Core pins ${leanToolchain}.`);
    }
    return { name, output };
  });
}

async function hashCoreBinary() {
  return createHash('sha256').update(await readFile(coreBinary)).digest('hex');
}

function* testSpecs(suite, parentTitles = []) {
  for (const spec of suite.specs) {
    const title = [...parentTitles, spec.title].join(' › ');
    for (const test of spec.tests) yield { spec, test, title };
  }
  for (const child of suite.suites ?? []) yield* testSpecs(child, [...parentTitles, child.title]);
}

function readAttachment(attachment, title) {
  requireEvidence(attachment.contentType === 'application/json' && isText(attachment.body),
    `Invalid ${attachment.name} attachment in ${title}.`);
  const payload = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
  requireEvidence(isRecord(payload), `Invalid ${attachment.name} payload in ${title}.`);
  return payload;
}

function collectEvidence(report) {
  const { stats } = report;
  requireEvidence(report.errors.length === 0 && stats.unexpected === 0 && stats.flaky === 0 && stats.skipped === 0,
    'The Playwright report must contain a passing run with no failed, flaky or skipped tests.');
  requireEvidence(Number.isFinite(Date.parse(stats.startTime)) && isDuration(stats.duration),
    'The Playwright report is missing run timing.');

  const tests = [];
  const lessons = new Map();
  let curriculum;
  for (const suite of report.suites) {
    for (const { spec, test, title } of testSpecs(suite)) {
      const [result] = test.results;
      requireEvidence(spec.ok && test.expectedStatus === 'passed' && test.status === 'expected' &&
        test.results.length === 1 && result.status === 'passed' && result.retry === 0 && result.errors.length === 0,
        `Test did not pass on its first attempt: ${title}`);
      requireEvidence(isText(test.projectName) && isText(spec.file) && isText(spec.title) && isDuration(result.duration),
        `Missing Playwright test metadata for ${title}.`);
      const testRecord = { project: test.projectName, file: basename(spec.file), title, durationMs: result.duration };
      tests.push(testRecord);

      const attachments = result.attachments.filter(item => ['curriculum-evidence', 'lesson-evidence'].includes(item.name));
      requireEvidence(attachments.length <= 1, `Multiple evidence attachments in ${title}.`);
      const [attachment] = attachments;
      if (!attachment) continue;
      const payload = readAttachment(attachment, title);
      if (attachment.name === 'curriculum-evidence') {
        requireEvidence(!curriculum, 'Multiple curriculum evidence attachments.');
        curriculum = payload;
      } else {
        const id = payload.lesson?.id;
        requireEvidence(typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id),
          `Invalid lesson ID in ${title}.`);
        requireEvidence(!lessons.has(id), `Duplicate lesson evidence for ${id}.`);
        lessons.set(id, { payload, testRecord });
      }
    }
  }
  requireEvidence(tests.length > 0 && tests.length === stats.expected, 'Playwright test counts do not match the report.');
  requireEvidence(curriculum, 'Missing curriculum evidence.');
  return { tests, lessons, curriculum };
}

function unique(values, label) {
  requireEvidence(Array.isArray(values) && values.every(isText), `Invalid IDs in ${label}.`);
  const ids = new Set(values);
  requireEvidence(ids.size === values.length, `Duplicate IDs in ${label}.`);
  return ids;
}

function validateCurriculum(curriculum, lessons) {
  const { edition, sourceUrl, officialPositions, topics, lessonIds } = curriculum;
  requireEvidence(isText(edition) && Number.isSafeInteger(officialPositions) && officialPositions > 0 &&
    Array.isArray(topics) && topics.length > 0, 'Incomplete curriculum evidence.');
  httpUrl(sourceUrl, 'Curriculum source');
  const declared = unique(lessonIds, 'the curriculum lesson catalog');
  requireEvidence(declared.size > 0, 'The curriculum lesson catalog is empty.');
  const missing = lessonIds.filter(id => !lessons.has(id));
  const extra = [...lessons.keys()].filter(id => !declared.has(id));
  requireEvidence(missing.length === 0 && extra.length === 0,
    `Lesson evidence does not match the catalog. Missing: ${missing.join(', ') || 'none'}. Extra: ${extra.join(', ') || 'none'}.`);

  unique(topics.map(topic => topic.id), 'the curriculum topics');
  const topicIdsByLesson = new Map(lessonIds.map(id => [id, []]));
  for (const topic of topics) {
    requireEvidence(isText(topic.title) && isText(topic.section) && isText(topic.source?.label) &&
      Number.isSafeInteger(topic.page) && topic.page > 0, `Incomplete topic evidence for ${topic.id}.`);
    httpUrl(topic.source.url, `Source for ${topic.id}`);
    requireEvidence(unique(topic.lessonIds, `topic ${topic.id}`).size > 0, `Topic ${topic.id} has no lessons.`);
    for (const id of topic.lessonIds) {
      const lesson = lessons.get(id)?.payload.lesson;
      requireEvidence(lesson && lesson.grade === topic.grade && lesson.category === topic.category,
        `Lesson ${id} is outside the scope of topic ${topic.id}.`);
      topicIdsByLesson.get(id).push(topic.id);
    }
  }
  return topicIdsByLesson;
}

function lessonSummary(payload, testRecord, linkedTopics) {
  const { lesson, actual, expected, answers } = payload;
  const { id, title, grade, category, topicIds = [], questions = [] } = lesson;
  requireEvidence(isText(title) && Number.isSafeInteger(grade) && grade > 0 && isText(category) &&
    Array.isArray(lesson.accounts) && Array.isArray(lesson.opening) && Array.isArray(lesson.entries) &&
    isText(lesson.source?.label) && Array.isArray(questions), `Incomplete lesson evidence for ${id}.`);
  httpUrl(lesson.source.url, `Source for ${id}`);
  const declaredTopics = unique(topicIds, `lesson ${id}`);
  requireEvidence(declaredTopics.size === linkedTopics.length && linkedTopics.every(topic => declaredTopics.has(topic)),
    `Lesson ${id} and curriculum topics disagree.`);
  requireEvidence(isRecord(answers) && unique(questions.map(question => question.id), `questions for ${id}`).size === Object.keys(answers).length &&
    questions.every(question => isText(question.prompt) && Object.hasOwn(answers, question.id) && typeof answers[question.id] === 'string'),
    `Recorded answers do not match the questions for ${id}.`);
  requireEvidence(isText(actual?.unit) && isRecord(actual.profitAndLoss) && isRecord(actual.balanceSheet) && isRecord(actual.cashFlow) &&
    Array.isArray(actual.ledger?.rows) && Array.isArray(actual.ledger?.carryForward) && isDeepStrictEqual(actual, expected),
    `Actual and expected reports are missing or differ for ${id}.`);
  return { id, title, grade, category, questions: questions.length, topicIds, testTitle: testRecord.title, file: testRecord.file, durationMs: testRecord.durationMs };
}

async function writeJson(file, value) {
  await writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

async function removeTemporarySite(directory) {
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Could not remove ${directory}: ${error.message}`);
  }
}

async function publishSite(staged, backup) {
  const published = join(testDirectory, 'dist');
  let hasPrevious = false;
  try {
    await rename(published, backup);
    hasPrevious = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    await rename(staged, published);
  } catch (publishError) {
    if (hasPrevious) {
      try {
        await rename(backup, published);
      } catch (restoreError) {
        throw new Error(`Could not install the evidence site (${publishError.message}) or restore dist/ ` +
          `(${restoreError.message}). The previous site is at ${backup}.`);
      }
    }
    throw publishError;
  }
  if (hasPrevious) await removeTemporarySite(backup);
}

async function buildSite() {
  const worksheetUrl = httpUrl(process.env.ACCOUNTING_WORKSHEET_URL ?? 'http://localhost:5080/', 'ACCOUNTING_WORKSHEET_URL');
  const leanToolchain = (await readFile(join(repositories.core, 'lean-toolchain'), 'utf8')).trim();
  requireEvidence(isText(leanToolchain), 'Missing Lean toolchain pin.');
  const siteSource = join(testDirectory, 'site');
  await Promise.all(siteFiles.map(name => access(join(siteSource, name))));
  const snapshot = repositorySnapshot();
  const revisions = Object.fromEntries(Object.entries(snapshot).map(([name, { sha, status }]) =>
    [name, { sha, dirty: status !== '' }]));

  const staging = await mkdtemp(join(testDirectory, '.site-build-'));
  try {
    const coreChecks = runCoreChecks(leanToolchain);
    const coreBinarySha256 = await hashCoreBinary();
    const site = join(staging, 'site');
    const jsonReport = join(staging, 'results.json');
    const htmlReport = join(staging, 'playwright-report');
    console.log('> Playwright verification');
    run(process.execPath, [fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test',
      '--forbid-only', '--fail-on-flaky-tests', '--reporter=list,json,html', '--output', join(staging, 'test-results')], {
      cwd: testDirectory,
      env: {
        ...process.env,
        ACCOUNTING_CORE_BIN: coreBinary,
        ACCOUNTING_EVIDENCE_EXPORT: '1',
        PLAYWRIGHT_JSON_OUTPUT_FILE: jsonReport,
        PLAYWRIGHT_JSON_ONLY_FAILURES: '0',
        PLAYWRIGHT_HTML_OUTPUT_DIR: htmlReport,
        PLAYWRIGHT_HTML_ONLY_FAILURES: '0',
        PLAYWRIGHT_HTML_ATTACHMENTS_BASE_URL: 'data/',
        PLAYWRIGHT_HTML_OPEN: 'never',
      },
    });

    const report = JSON.parse(await readFile(jsonReport, 'utf8'));
    const { tests, lessons, curriculum } = collectEvidence(report);
    const { edition, sourceUrl, officialPositions, topics, lessonIds } = curriculum;
    const linkedTopics = validateCurriculum(curriculum, lessons);
    const summaries = lessonIds.map(id => {
      const { payload, testRecord } = lessons.get(id);
      return lessonSummary(payload, testRecord, linkedTopics.get(id));
    });
    const { startTime, duration, expected, unexpected, flaky, skipped } = report.stats;
    const index = {
      schemaVersion: 1, worksheetUrl, edition, sourceUrl, officialPositions, topics, lessons: summaries,
      run: {
        startedAt: startTime, durationMs: duration, total: tests.length, passed: expected, failed: unexpected,
        flaky, skipped, revisions, coreBinarySha256, leanToolchain, coreChecks,
      },
      tests,
    };

    const lessonDirectory = join(site, 'data/lessons');
    await access(join(htmlReport, 'index.html'));
    await mkdir(lessonDirectory, { recursive: true });
    for (const name of siteFiles) await copyFile(join(siteSource, name), join(site, name));
    await rename(htmlReport, join(site, 'report'));
    for (const [id, { payload }] of lessons) await writeJson(join(lessonDirectory, `${id}.json`), payload);
    await writeJson(join(site, 'data/index.json'), index);

    requireEvidence(await hashCoreBinary() === coreBinarySha256, 'The Core executable changed during verification.');
    requireEvidence(isDeepStrictEqual(snapshot, repositorySnapshot()), 'Git revision or working-tree status changed during verification.');
    await publishSite(site, `${staging}-previous-dist`);
    console.log(`Built dist/ from ${tests.length} passing tests and ${lessons.size} verified lessons.`);
  } finally {
    await removeTemporarySite(staging);
  }
}

try {
  await buildSite();
} catch (error) {
  console.error(`Evidence site build failed: ${error.message}`);
  process.exitCode = 1;
}
