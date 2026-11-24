#!/usr/bin/env node
// A stand-in for accounting-core that only fails, so the web host's failure paths can be exercised through HTTP.
// It reads the JSON request on stdin and chooses its behaviour from the entry id found anywhere in the request text.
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
  process.stdout.write('not json');
  process.exit(0);
} else if (request.includes('core-slow')) {
  await sleep(1_500);
}
process.exit(1);
