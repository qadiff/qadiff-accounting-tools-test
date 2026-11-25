#!/usr/bin/env node
// A stand-in for accounting-core that fails on demand, so the web host's failure paths can be exercised through HTTP.
// It reads the JSON request on stdin and chooses its behaviour from two things:
//  - a marker (such as an entry id) found anywhere in the request text: core-timeout, core-crash, core-garbage,
//    core-slow, and the rejections core-reject-uncoded ("rejected without a code") and core-reject-coded
//    ("SIMULATED_CODE:secret detail");
//  - a switch file `reject-<operation>` in the directory FAKE_CORE_SWITCHES (operation = the request's `operation`),
//    which makes every request of that operation a rejection coded with the file's first line (default
//    SIMULATED_REJECTION). Requests the app builds from its own lesson data carry no user text, so only a switch
//    can reject them.
// A request without a failure marker is forwarded to the real Core named by FAKE_CORE_DELEGATE (else it exits 1).
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

let request = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) request += chunk;

function reject(error) {
  process.stdout.write(JSON.stringify({ protocolVersion: 1, ok: false, error }), () => process.exit(0));
  return sleep(10_000);
}

// The operation is read only to find a switch; a request that is not JSON simply has none.
function switchedRejection() {
  const directory = process.env.FAKE_CORE_SWITCHES;
  if (!directory) return undefined;
  let operation;
  try {
    operation = JSON.parse(request).operation;
  } catch {
    return undefined;
  }
  if (typeof operation !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(operation)) return undefined;
  try {
    const code = readFileSync(join(directory, `reject-${operation}`), 'utf8').split(/\r?\n/)[0].trim();
    return `${code || 'SIMULATED_REJECTION'}:simulated rejection`;
  } catch {
    return undefined;
  }
}

const switched = switchedRejection();
if (switched !== undefined) {
  await reject(switched);
} else if (request.includes('core-reject-uncoded')) {
  await reject('rejected without a code');
} else if (request.includes('core-reject-coded')) {
  await reject('SIMULATED_CODE:secret detail');
} else if (request.includes('core-timeout')) {
  await sleep(30_000);
} else if (request.includes('core-crash')) {
  process.stderr.write('fake-core: simulated crash\n');
  process.exit(1);
} else if (request.includes('core-garbage')) {
  process.stdout.write('not json', () => process.exit(0));
  await sleep(10_000);
} else if (request.includes('core-slow')) {
  await sleep(1_500);
  process.exit(1);
} else if (process.env.FAKE_CORE_DELEGATE) {
  const core = spawn(process.env.FAKE_CORE_DELEGATE, [], { stdio: ['pipe', 'inherit', 'inherit'] });
  core.on('error', error => {
    process.stderr.write(`fake-core: cannot run the real Core: ${error.message}\n`);
    process.exit(1);
  });
  core.once('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  core.stdin.on('error', () => {});
  core.stdin.end(request);
  await new Promise(() => {});
}
process.exit(1);
