import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

// Purpose: the browser code of the web app must not do accounting arithmetic. Every amount shown to the user is
// calculated by Accounting Core, so the scripts only format, compare strings, pick values by index and convert
// values to canvas pixel positions.
//
// This is a coarse guard, not a proof. It looks for a few tokens in the source text; it does not parse the code,
// so `+`, `-`, `*`, `/`, `reduce`, string tricks or a renamed helper still pass, and it cannot tell a pixel
// conversion from an amount calculation. It only catches the usual routes: BigInt, parseInt( and parseFloat( are
// forbidden everywhere. Number( and Math. are forbidden except in cvp.js, whose chart converts Core's values to
// pixel positions; there only Math.PI (for the break-even dot) is allowed. A new use of any of these must be
// reviewed against the rule before the list is relaxed, and the rule itself is kept by code review and the
// independent reference comparison in the Playwright suite.
const wwwroot = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/wwwroot');
const forbidden = [
  { pattern: /BigInt/, files: () => true },
  { pattern: /parseInt\(/, files: () => true },
  { pattern: /parseFloat\(/, files: () => true },
  { pattern: /Number\(/, files: name => name !== 'cvp.js' },
  { pattern: /Math\./, files: name => name !== 'cvp.js' },
];

test('browser scripts do no accounting arithmetic', async () => {
  const scripts = (await readdir(wwwroot)).filter(name => name.endsWith('.js')).sort();
  assert.ok(scripts.length > 0, 'No scripts found in ' + wwwroot);
  assert.ok(scripts.includes('cvp.js') && scripts.includes('books.js'), 'The expected scripts are missing');
  const violations = [];
  for (const name of scripts) {
    const text = await readFile(resolve(wwwroot, name), 'utf8');
    for (const { pattern, files } of forbidden) {
      if (files(name) && pattern.test(text)) violations.push(`${name} contains ${pattern.source}`);
    }
    // cvp.js may use only Math.PI.
    if (name === 'cvp.js') {
      for (const [member] of text.matchAll(/Math\.\w+/g)) {
        if (member !== 'Math.PI') violations.push(`${name} contains ${member}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
