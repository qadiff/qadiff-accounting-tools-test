import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import test from 'node:test';
import { findLake } from '../support/lake.mjs';

const name = process.platform === 'win32' ? 'lake.exe' : 'lake';

// A temporary directory holding a fake lake when `withLake`, removed after the test.
async function directory(t, withLake) {
  const dir = await mkdtemp(resolve(tmpdir(), 'lake-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (withLake) {
    await mkdir(resolve(dir, '.elan/bin'), { recursive: true });
    await writeFile(resolve(dir, '.elan/bin', name), '');
    await chmod(resolve(dir, '.elan/bin', name), 0o755);
    await writeFile(resolve(dir, name), '');
    await chmod(resolve(dir, name), 0o755);
  }
  return dir;
}

test('LAKE wins over PATH and ~/.elan/bin, as an absolute path', async t => {
  const onPath = await directory(t, true);
  const home = await directory(t, true);
  assert.equal(findLake({ LAKE: '/custom/lake', PATH: onPath }, home), resolve('/custom/lake'));
});

test('PATH comes before ~/.elan/bin', async t => {
  const empty = await directory(t, false);
  const onPath = await directory(t, true);
  const home = await directory(t, true);
  assert.equal(findLake({ PATH: [empty, onPath].join(delimiter) }, home), resolve(onPath, name));
});

test('~/.elan/bin is the fallback when PATH has no lake', async t => {
  const empty = await directory(t, false);
  const home = await directory(t, true);
  assert.equal(findLake({ PATH: empty }, home), resolve(home, '.elan/bin', name));
});

test('a directory or a file that cannot run is not lake', async t => {
  const notRunnable = await directory(t, false);
  await writeFile(resolve(notRunnable, name), '');
  const folder = await directory(t, false);
  await mkdir(resolve(folder, name));
  const home = await directory(t, true);
  assert.equal(findLake({ PATH: [notRunnable, folder].join(delimiter) }, home), resolve(home, '.elan/bin', name));
});

test('a clear error when lake is nowhere', async t => {
  const empty = await directory(t, false);
  const home = await directory(t, false);
  assert.throws(() => findLake({ PATH: empty }, home), /PATH.*~\/\.elan.*LAKE/);
  assert.throws(() => findLake({}, home), /LAKE/);
});
