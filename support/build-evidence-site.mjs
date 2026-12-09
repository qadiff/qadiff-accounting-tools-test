import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { findLake } from './lake.mjs';
import { httpUrl, readEvidenceReport } from './evidence-report.mjs';
import { repositorySnapshot } from './revisions.mjs';

const testDirectory = resolve(import.meta.dirname, '..');
const repositories = {
  core: resolve(testDirectory, '../qadiff-accounting-core'),
  tools: resolve(testDirectory, '../qadiff-accounting-tools'),
  test: testDirectory,
};
const coreBinary = join(repositories.core, '.lake/build/bin',
  process.platform === 'win32' ? 'accounting-core.exe' : 'accounting-core');
const siteFiles = ['index.html', 'app.js', 'dom.js', 'lesson-view.js', 'styles.css'];

function run(command, args, options, captureOutput = false) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: 'utf8',
    stdio: ['ignore', captureOutput ? 'pipe' : 'inherit', captureOutput ? 'pipe' : 'inherit'],
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  assert(result.status === 0, `${basename(command)} ${args.join(' ')} exited with ${result.signal ?? result.status}.`);
  return [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
}

function runCoreChecks(leanToolchain) {
  const lake = findLake();
  // check_proofs.py reads LAKE, so every check runs the lake found here.
  const env = { ...process.env, ELAN_TOOLCHAIN: leanToolchain, LAKE: lake };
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
    const output = run(command === 'lake' ? lake : command, args, options, true);
    if (name === 'lake env lean --version' && pinnedVersion) {
      assert(output.startsWith(`Lean (version ${pinnedVersion},`),
        `Lake is using ${output}, but Core pins ${leanToolchain}.`);
    }
    return { name, output };
  });
}

async function binaryHash(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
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
  assert(leanToolchain, 'Missing Lean toolchain pin.');
  const siteSource = join(testDirectory, 'site');
  await Promise.all(siteFiles.map(name => access(join(siteSource, name))));
  const snapshot = await repositorySnapshot(repositories);
  const revisions = Object.fromEntries(Object.entries(snapshot).map(([name, { sha, status }]) =>
    [name, { sha, dirty: status !== '' }]));

  const staging = await mkdtemp(join(testDirectory, '.site-build-'));
  try {
    const coreChecks = runCoreChecks(leanToolchain);
    const coreBinarySha256 = await binaryHash(coreBinary);
    const verifiedCore = join(staging, basename(coreBinary));
    await copyFile(coreBinary, verifiedCore);
    await chmod(verifiedCore, (await stat(coreBinary)).mode & 0o777);
    assert(await binaryHash(verifiedCore) === coreBinarySha256, 'The Core executable changed while copying it.');
    const site = join(staging, 'site');
    const jsonReport = join(staging, 'results.json');
    const htmlReport = join(staging, 'playwright-report');
    console.log('> Playwright verification');
    run(process.execPath, [fileURLToPath(import.meta.resolve('@playwright/test/cli')), 'test',
      '--forbid-only', '--fail-on-flaky-tests', '--reporter=list,json,html', '--output', join(staging, 'test-results')], {
      cwd: testDirectory,
      env: {
        ...process.env,
        ACCOUNTING_CORE_BIN: verifiedCore,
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
    const { edition, sourceUrl, officialPositions, topics, summaries, payloads, tests } = readEvidenceReport(report);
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
    for (const [id, payload] of payloads) await writeJson(join(lessonDirectory, `${id}.json`), payload);
    await writeJson(join(site, 'data/index.json'), index);

    assert(await binaryHash(coreBinary) === coreBinarySha256, 'The Core executable changed during verification.');
    assert(isDeepStrictEqual(snapshot, await repositorySnapshot(repositories)),
      'Git revision or working-tree files changed during verification.');
    await publishSite(site, `${staging}-previous-dist`);
    console.log(`Built dist/ from ${tests.length} passing tests and ${payloads.size} verified lessons.`);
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
