import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { withBuildLock } from '../support/build-lock.mjs';

const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));

async function temporaryLock(t) {
  const directory = await mkdtemp(resolve(tmpdir(), 'build-lock-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return resolve(directory, 'build.lock');
}

async function deadPid() {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise(done => child.once('exit', done));
  return child.pid;
}

const options = lock => ({ lock, pollMilliseconds: 20 });

test('acquires, records the owner PID and releases the lock', async t => {
  const lock = await temporaryLock(t);
  let seen;
  const ran = await withBuildLock(async () => { seen = await readFile(resolve(lock, 'pid'), 'utf8'); }, options(lock));
  assert.equal(ran, true);
  assert.equal(seen, String(process.pid));
  await assert.rejects(readFile(resolve(lock, 'pid')), { code: 'ENOENT' });
});

test('takes over a lock whose owner process is gone at once', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  await writeFile(resolve(lock, 'pid'), String(await deadPid()));
  const started = Date.now();
  let ran = false;
  await withBuildLock(() => { ran = true; }, { ...options(lock), pollMilliseconds: 5_000 });
  assert.equal(ran, true);
  assert.ok(Date.now() - started < 2_000);
});

test('waits while a live process holds the lock', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  await writeFile(resolve(lock, 'pid'), String(process.pid));
  let ran = false;
  const waiting = withBuildLock(() => { ran = true; }, options(lock));
  await sleep(300);
  assert.equal(ran, false);
  await rm(lock, { recursive: true, force: true });
  await waiting;
  assert.equal(ran, true);
});

test('waits while a lock without a PID file is younger than the grace period', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  let ran = false;
  const waiting = withBuildLock(() => { ran = true; }, options(lock));
  await sleep(300);
  assert.equal(ran, false);
  await rm(lock, { recursive: true, force: true });
  await waiting;
  assert.equal(ran, true);
});

test('takes over a lock without a PID file once the grace period has passed', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  let ran = false;
  await withBuildLock(() => { ran = true; }, { ...options(lock), pidGrace: 50 });
  assert.equal(ran, true);
});

test('stops waiting when shutdown is requested', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  await writeFile(resolve(lock, 'pid'), String(process.pid));
  let stop = false;
  setTimeout(() => { stop = true; }, 100);
  let ran = false;
  const result = await withBuildLock(() => { ran = true; }, { ...options(lock), shuttingDown: () => stop });
  assert.equal(result, false);
  assert.equal(ran, false);
});

test('lets only one of two concurrent callers build at a time', async t => {
  const lock = await temporaryLock(t);
  let active = 0;
  let most = 0;
  const build = () => withBuildLock(async () => {
    most = Math.max(most, ++active);
    await sleep(100);
    active -= 1;
  }, options(lock));
  assert.deepEqual(await Promise.all([build(), build()]), [true, true]);
  assert.equal(most, 1);
});

test('releases the lock when the build fails', async t => {
  const lock = await temporaryLock(t);
  await assert.rejects(withBuildLock(() => { throw new Error('build failed'); }, options(lock)), /build failed/);
  await assert.rejects(readFile(resolve(lock, 'pid')), { code: 'ENOENT' });
});

test('takes over a live lock older than maxAge', async t => {
  const lock = await temporaryLock(t);
  await mkdir(lock);
  await writeFile(resolve(lock, 'pid'), String(process.pid));
  let ran = false;
  await withBuildLock(() => { ran = true; }, { ...options(lock), maxAge: 0 });
  assert.equal(ran, true);
});

test('leaves a lock that another run took over while this one was building', async t => {
  const lock = await temporaryLock(t);
  await withBuildLock(async () => {
    await rm(lock, { recursive: true, force: true });
    await mkdir(lock);
    await writeFile(resolve(lock, 'pid'), 'other-run');
  }, options(lock));
  assert.equal(await readFile(resolve(lock, 'pid'), 'utf8'), 'other-run');
});
