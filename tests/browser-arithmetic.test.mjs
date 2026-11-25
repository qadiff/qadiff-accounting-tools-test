import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { checkSource } from '../support/browser-arithmetic-check.mjs';

// Purpose: the browser code of the web app must not do accounting arithmetic. Every amount shown to the user is
// calculated by Accounting Core, so the scripts only format, compare strings, pick values by index and convert
// values to canvas pixel positions.
//
// What is checked (support/browser-arithmetic-check.mjs parses every wwwroot/*.js with the TypeScript compiler, so
// comments and string contents never matter). Outside the pixel functions below it reports
//  - number conversions: any use of Number, parseInt, parseFloat or BigInt (Number.isInteger is only a test and is
//    allowed), any Math member that is not an upper-case constant such as Math.PI, and unary + on a non-literal;
//  - arithmetic: binary - * / % ** and bitwise | & ^ << >> >>>, unary - and ~, ++ and --, and the compound
//    assignments of all of these, unless every operand is "positional": a numeric literal, a `.length`, an
//    identifier or property whose name is in positionalNames, a call to a pixelHelpers function, or another such
//    expression;
//  - binary + and +=, which are string building (allowed) when one side is "stringish": a string or template
//    literal, another stringish +, a conditional of two stringish branches, or a call to a textCalls function.
//    Otherwise + is arithmetic and follows the positional rule.
// Inside a pixelFunctions entry (the chart's draw function in cvp.js, which turns Core's values into canvas
// coordinates) nothing is reported.
//
// What it cannot see: it works on names, not on types or data flow. An amount stored in a variable called `page`
// or `start`, a text-returning call that really returns a number, or a calculation hidden in a pixel function
// would pass. Comparisons, destructuring and passing amounts to a library are not looked at. The rule itself is
// kept by code review and the independent reference comparison in the Playwright suite; a new name in any list
// below must be reviewed against the rule.
const config = {
  // Counters, indexes, positions and digit counts. Never amounts.
  positionalNames: new Set([
    'index', 'direction', // tab focus move (statements.js)
    'page', 'pageSize', 'start', 'position', // catalog pagination
    'scale', 'digits', // digit positions of a decimal string
    'counter', 'nextId', 'number', // id counters (registers.js, journal.js) and the period number (app.js)
  ]),
  pixelHelpers: new Set(), // none needed outside the pixel functions
  textCalls: new Set(['formatAmount', 'encodeURIComponent', 'stringify', 'String', 'slice', 'join', 'padStart', 'toString']),
  pixelFunctions: new Set(['draw']), // cvp.js: converts Core's values to canvas pixel positions
};
const wwwroot = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/wwwroot');
const check = (code, fileName = 'snippet.js') => checkSource(code, config, fileName);

test('browser scripts do no accounting arithmetic', async () => {
  const scripts = (await readdir(wwwroot)).filter(name => name.endsWith('.js')).sort();
  assert.ok(scripts.length > 0, 'No scripts found in ' + wwwroot);
  assert.ok(scripts.includes('cvp.js') && scripts.includes('books.js'), 'The expected scripts are missing');
  const violations = [];
  for (const name of scripts) violations.push(...check(await readFile(resolve(wwwroot, name), 'utf8'), name));
  assert.deepEqual(violations, []);
});

test('the checker reports accounting arithmetic', () => {
  for (const code of [
    'const a = row.amount * 2;',
    'const a = Number(total.debit) + Number(total.credit);',
    'const a = +line.amount;',
    'const a = a.balance - b.balance;',
    'const a = rows.reduce((sum, r) => sum + r.amount, 0);',
    'const a = -entry.amount;',
    'const a = x.closing | 0;',
    'total += line.debit;',
    'const a = Math.round(value);',
    'function paint() { return Math.round(value); }', // only draw is a pixel function
    'const a = rows.map(Number);',
    'const a = parseInt(text, 10);',
    'const a = BigInt(text);',
    'balance++;',
    'const a = ~row.amount;',
    'const a = row.amount + row.tax;',
    'const a = `${row.amount * 2} 円`;',
  ]) assert.equal(check(code).length > 0, true, code);
});

test('the checker accepts positions, counters and string building', () => {
  for (const code of [
    'const a = "明細" + (index + 1);',
    'const a = page * pageSize;',
    'const a = items.length - 1;',
    'const a = formatAmount(v) + " 円";',
    'const a = `${x}` + y;',
    'html += "<td>" + y;',
    'const a = Math.PI;',
    'const a = Number.isInteger(digits);',
    'const a = -scale;',
    'function draw(row) { return Math.round(Number(row.amount) / 2) + 1; }',
  ]) assert.deepEqual(check(code), [], code);
  assert.deepEqual(check('/* row.amount * 2 */ const a = "row.amount * 2";'), []);
});
