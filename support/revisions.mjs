import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

async function snapshotRepository(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const sha = git('rev-parse', '--verify', 'HEAD').trim();
  const status = git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all');
  const contents = createHash('sha256');
  // With rename detection disabled, each record has one literal path after the status columns.
  for (const record of status.split('\0').filter(Boolean)) {
    const path = join(cwd, record.slice(3));
    try {
      const stat = await lstat(path);
      let bytes;
      if (stat.isSymbolicLink()) bytes = await readlink(path, { encoding: 'buffer' });
      else if (stat.isFile()) bytes = await readFile(path);
      contents.update(JSON.stringify([record, stat.mode, bytes?.length ?? 0]));
      if (bytes) contents.update(bytes);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      contents.update(JSON.stringify([record, null, 0]));
    }
  }
  return { sha, status, fingerprint: contents.digest('hex') };
}

export async function repositorySnapshot(repositories) {
  const snapshots = await Promise.all(Object.entries(repositories).map(async ([name, cwd]) => {
    const snapshot = await snapshotRepository(cwd);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(snapshot.sha)) {
      throw new Error(`Invalid Git revision for ${name}.`);
    }
    return [name, snapshot];
  }));
  return Object.fromEntries(snapshots);
}
