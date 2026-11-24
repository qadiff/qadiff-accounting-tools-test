import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repositorySnapshot } from '../support/revisions.mjs';

test('detects edits to already changed files with the same Git status', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'qadiff-revision-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const write = (file, text) => writeFile(join(cwd, file), text);
  git('init', '-q');
  await write('tracked.txt', 'committed');
  git('add', 'tracked.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline');
  const snapshot = async () => (await repositorySnapshot({ test: cwd })).test;

  await write('tracked.txt', 'one');
  await write('new file.txt', 'one');
  const before = await snapshot();
  await write('tracked.txt', 'two');
  const trackedEdit = await snapshot();
  await write('new file.txt', 'two');
  const untrackedEdit = await snapshot();

  assert.match(before.status, / M tracked\.txt/);
  assert.match(before.status, /\?\? new file\.txt/);
  assert.equal(trackedEdit.status, before.status);
  assert.equal(untrackedEdit.status, before.status);
  assert.notEqual(trackedEdit.fingerprint, before.fingerprint);
  assert.notEqual(untrackedEdit.fingerprint, trackedEdit.fingerprint);
});
