import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

// The one lookup rule for lake (scripts/verify-all.sh uses the same order): `LAKE`, then PATH, then elan's
// default ~/.elan/bin, which a shell installed with `--no-modify-path` does not have on PATH.
export function findLake(env = process.env, home = homedir()) {
  if (env.LAKE) return resolve(env.LAKE);
  const name = process.platform === 'win32' ? 'lake.exe' : 'lake';
  const candidates = [...(env.PATH ?? '').split(delimiter).filter(Boolean), join(home, '.elan/bin')]
    .map(directory => resolve(directory, name));
  // Like `command -v`, only an executable file counts.
  const found = candidates.find(candidate => {
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (!found) throw new Error('lake not found: put lake on PATH, install elan in ~/.elan, or set LAKE to its path.');
  return found;
}
