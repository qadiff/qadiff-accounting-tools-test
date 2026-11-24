#!/usr/bin/env node
// A stand-in for accounting-core that fails on demand, so the web host's failure paths can be exercised through HTTP.
// It reads the JSON request on stdin and chooses its behaviour from the entry id found anywhere in the request text.
// A request without a failure marker is forwarded to the real Core named by FAKE_CORE_DELEGATE (else it exits 1).
import { spawn } from 'node:child_process';

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

let request = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) request += chunk;

if (request.includes('core-timeout')) {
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
