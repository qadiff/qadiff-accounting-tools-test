import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

// Purpose: the browser code of the web app must not do accounting arithmetic. Every amount shown to the user is
// calculated by Accounting Core, so the scripts only format, compare strings, pick values by index and convert
// values to canvas pixel positions.
//
// BigInt, parseInt( and parseFloat( are the usual routes to summing or comparing amounts in JavaScript, so no
// script may use them. Number( is also forbidden, except in cvp.js, whose chart converts Core's values to pixel
// positions only. A new use of any of these must be reviewed against that rule before the list is relaxed.
const wwwroot = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/wwwroot');
const forbidden = [
  { pattern: /BigInt/, files: () => true },
  { pattern: /parseInt\(/, files: () => true },
  { pattern: /parseFloat\(/, files: () => true },
  { pattern: /Number\(/, files: name => name !== 'cvp.js' },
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
  }
  assert.deepEqual(violations, []);
});
