import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { checkHtml, checkSource } from '../support/browser-arithmetic-check.mjs';

// Purpose: the browser code of the web app must not do accounting arithmetic. Every amount shown to the user is
// calculated by Accounting Core, so the scripts only format, compare strings, pick values by index and (only in
// the chart's draw function in cvp.js) convert values to canvas pixel positions.
//
// What is checked
// Every .js and .mjs file under wwwroot, recursively, is parsed with the TypeScript compiler
// (support/browser-arithmetic-check.mjs), so comments and string contents never matter. Outside the pixelFunctions
// entries ('<file>:<function>', only cvp.js:draw; the file name is part of the match) it reports
//  - the identifiers Number, parseInt, parseFloat and BigInt wherever they appear: called, aliased, passed as a
//    value, or as a member such as window.parseInt or Number.parseFloat. The one exception is the object of
//    Number.isInteger, which only tests a value;
//  - the identifier Math wherever it appears (Math.round, Math["round"], const { round } = Math, const M = Math,
//    window.Math.round), except as the object of an upper-case constant such as Math.PI;
//  - unary + on a non-literal;
//  - arithmetic: binary - * / % ** and | & ^ << >> >>>, unary - and ~, ++ and --, and the compound assignments of
//    these, unless every operand is "positional": a numeric literal, a `.length`, a bare identifier in
//    positionalNames, a property access whose whole text (for example period.number) is in positionalProperties,
//    a call to a pixelHelpers function, or another such expression. A property name alone is never positional,
//    so row.start or unit.scale is checked;
//  - binary + and +=, which are string building (allowed) when one side is "stringish": a string or template
//    literal, another stringish +, a conditional of two stringish branches, or a call to a textCalls function.
//    Otherwise + is arithmetic and follows the positional rule.
// Every .html file under wwwroot is checked with regular expressions (checkHtml, not a full HTML parser): each
// <script> needs a src attribute and an empty body, and no element may have an on<name>= attribute.
//
// What it cannot see
//  - It works on names, not on types or data flow. An amount stored in a variable whose name is in positionalNames
//    (index, page, start, ...) passes, and so does a property path listed in positionalProperties.
//  - A textCalls function (formatAmount, slice, ...) that actually returns a number makes a + look like string
//    building.
//  - Nothing inside cvp.js draw is checked, so a calculation there is invisible.
//  - Comparisons, and passing amounts to library functions or to the server, are not looked at.
//  - Computed global access such as window['parse' + 'Int'] or eval/new Function is not detected.
//  - Code outside wwwroot, and files there that are not .js, .mjs or .html, are not scanned. Markup the regular
//    expressions cannot read is skipped, except that an unreadable <script tag is reported.
// The rule itself is kept by code review and the independent reference comparison in the Playwright suite; a new
// name in any list below must be reviewed against the rule.
const config = {
  // Bare identifiers only (never property names) that are indexes, positions or digit counts. Never amounts.
  positionalNames: new Set([
    'index', // array index (books.js, closing.js, statements.js)
    'direction', // +1/-1 tab focus step (statements.js)
    'page', 'pageSize', // catalog pagination: page number and rows per page (catalog.js)
    'position', // row position within the catalog (catalog.js)
    'start', // first row of the shown catalog page (catalog.js)
    'scale', // number of decimal digits of a decimal string (rounding-ui.js)
    'digits', // the digit part of a decimal string, used as a position (rounding-ui.js)
    'nextId', // counter that numbers manual journal entries (journal.js)
  ]),
  // Property paths (whole text) that are counters or positions. Never amounts. `.length` is always positional.
  positionalProperties: new Set([
    'period.number', // app.js: ++ on the period number (1, 2, 3, ...) when a period is added; a label, never an amount
    'state.counter', // registers.js: += 1 on the counter that numbers new register rows (newId); never an amount
  ]),
  pixelHelpers: new Set(), // none needed outside the pixel functions
  textCalls: new Set(['formatAmount', 'encodeURIComponent', 'stringify', 'String', 'slice', 'join', 'padStart', 'toString']),
  pixelFunctions: new Set(['cvp.js:draw']), // '<file>:<function>'; cvp.js draw converts Core's values to canvas pixel positions
};
const wwwroot = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/wwwroot');
const check = (code, fileName = 'snippet.js') => checkSource(code, config, fileName);

const listFiles = async (directory, prefix = '') => {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) files.push(...await listFiles(resolve(directory, entry.name), prefix + entry.name + '/'));
    else files.push(prefix + entry.name);
  }
  return files.sort();
};

test('browser scripts do no accounting arithmetic', async () => {
  const files = await listFiles(wwwroot);
  const scripts = files.filter(name => /\.m?js$/.test(name));
  const pages = files.filter(name => name.endsWith('.html'));
  assert.ok(scripts.includes('cvp.js') && scripts.includes('books.js'), 'The expected scripts are missing');
  assert.ok(pages.length > 0, 'No HTML pages found in ' + wwwroot);
  const violations = [];
  for (const name of scripts) violations.push(...check(await readFile(resolve(wwwroot, name), 'utf8'), name));
  for (const name of pages) violations.push(...checkHtml(await readFile(resolve(wwwroot, name), 'utf8'), name));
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
    'function paint() { return Math.round(value); }', // only cvp.js draw is a pixel function
    'const a = rows.map(Number);',
    'const a = parseInt(text, 10);',
    'const a = BigInt(text);',
    'balance++;',
    'const a = ~row.amount;',
    'const a = row.amount + row.tax;',
    'const a = `${row.amount * 2} 円`;',
    'const a = window.parseInt(x);',
    'const a = globalThis.Number(x);',
    'const a = Number.parseFloat(x);',
    'const n = Number;',
    'const { round } = Math;',
    'const { round, max } = Math;',
    'const a = Math["round"](x);',
    'const M = Math;',
    'const a = [Math][0].round(x);',
    'const a = window.Math.round(x);',
    'function draw(row) { return row.amount * 2; }', // draw is exempt only in cvp.js
    'const a = row.start * 2;', // a property name is not positional unless listed in positionalProperties
    'const a = unit.scale * row.amount;',
    'const a = x.number + 1;',
    'const a = row.page - 1;',
  ]) assert.equal(check(code).length > 0, true, code);
  assert.equal(check('function draw(row) { return row.amount * 2; }', 'books.js').length > 0, true, 'draw in books.js');
  assert.match(check('const a = Math.round(value);')[0], /Math\.round\(value\)/);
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
    'const a = "明細 " + (row.amount);',
  ]) assert.deepEqual(check(code), [], code);
  assert.deepEqual(check('function draw(row) { return Math.round(Number(row.amount) / 2) + 1; }', 'cvp.js'), []);
  assert.deepEqual(check('/* row.amount * 2 */ const a = "row.amount * 2";'), []);
});

test('the HTML check reports inline scripts and event handlers', () => {
  assert.deepEqual(checkHtml('<html><script src="app.js"></script><!-- <script>x</script> --></html>'), []);
  assert.deepEqual(checkHtml('<script type="module" src="a.mjs">\n</script>'), []);
  for (const html of [
    '<script>let a = 1</script>',
    '<script src="a.js">let a = 1</script>',
    '<script type="module"></script>',
    '<button onclick="go()">Go</button>',
    '<a href="#" onMouseOver=\'go()\'>x</a>',
  ]) assert.equal(checkHtml(html).length > 0, true, html);
  assert.match(checkHtml('<p>\n<button onclick="go()">')[0], /^snippet\.html:2 inline event handler: /);
});
