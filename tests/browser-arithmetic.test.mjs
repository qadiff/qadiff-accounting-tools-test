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
// Every script under wwwroot (recursively, file name /\.[cm]?js$/) is parsed with the TypeScript compiler
// (support/browser-arithmetic-check.mjs), so comments never matter and string contents matter only as element-access
// keys and module specifiers. Outside the pixelFunctions
// entries ('<file>:<function>', only cvp.js:draw; the file name is part of the match) it reports
//  - the identifiers Number, parseInt, parseFloat, BigInt, eval, Function, WebAssembly, DataView, importScripts and
//    the typed arrays
//    (Int8Array ... Float64Array, BigInt64Array, Uint8ClampedArray, ...), as an identifier, or as a string key in
//    element access (window['parseInt'], globalThis["Number"]); called, aliased, passed as a value, or as a member
//    such as window.parseInt or Number.parseFloat. The one exception is the object of Number.isInteger, which only
//    tests a value;
//  - the identifier Math wherever it appears (Math.round, Math["round"], const { round } = Math, const M = Math,
//    window.Math.round) and Math as a string key (window["Math"]), except as the object of an upper-case constant
//    such as Math.PI;
//  - an import or export-from declaration, and a dynamic import(...) call, unless the specifier is a string literal
//    starting with "./", "../" or a single "/" and holding no backslash, tab or newline (a bare name, a URL, "//host",
//    "/\\host" and a non-literal argument are reported);
//  - unary + on a non-literal;
//  - arithmetic: binary - * / % ** and | & ^ << >> >>>, unary - and ~, ++ and --, and the compound assignments of
//    these, unless every operand is "positional": a numeric literal, a `.length`, a bare identifier in
//    positionalNames, a property access whose whole text (for example period.number) is in positionalProperties,
//    a call to a pixelHelpers function, or another such expression. A property name alone is never positional,
//    so row.start or unit.scale is checked;
//  - binary + and +=, which are string building (allowed) when one side is "stringish": a string or template
//    literal, another stringish +, a conditional of two stringish branches, or a call to a textCalls function.
//    Otherwise + is arithmetic and follows the positional rule.
// Every markup file (/\.(html?|xhtml|svg)$/) is checked with regular expressions (checkHtml, not a parser): comments
// are blanked, then every tag is matched with quoted values skipped. Reported: a tag with no closing '>'; an
// on<name>= attribute (also after '/' or a closing quote); "javascript:" in a tag; srcdoc; a <script> with no src,
// with a src that has a scheme (https:, data:) or starts with "//", or with a body that is not whitespace (so an
// inline JSON data block or import map is reported too, on purpose).
// File types: any other file under wwwroot whose extension is not in the inert list (css, png, jpg, jpeg, gif, webp,
// ico, woff, woff2, txt, json) fails the test as "unchecked file type", so a new kind of file must be reviewed.
//
// What it cannot see
//  - It works on names, not on types or data flow. An amount stored in a variable whose name is in positionalNames
//    (index, page, start, ...) passes, and so does an amount under a property path listed in positionalProperties.
//  - A textCalls function (formatAmount, slice, ...) that actually returns a number makes a + look like string
//    building.
//  - Nothing inside cvp.js draw is checked, so a calculation there is invisible.
//  - Comparisons, and passing amounts to library functions or to the server, are not looked at.
//  - Names built at run time (window['parse' + 'Int'], a template with substitutions, a string argument to setTimeout
//    or setInterval) are not detected; only literal string keys are. A property key or parameter that happens to
//    use a banned name is reported too.
//  - Network requests and workers are not followed: fetch or XMLHttpRequest to another site, and new Worker(url),
//    are not looked at. ArrayBuffer is allowed; DataView and the typed arrays are not.
//  - HTML entities are decoded nowhere: an attribute that spells javascript: or // with entities passes, except in a
//    <script> src, where any '&' is reported.
//  - The HTML check is regex-based, not a parser: it interprets only tags and comments (not CDATA or processing
//    instructions), and an attribute value that merely looks like an attribute (title="a onx=b") may be reported.
//  - Code outside wwwroot is not scanned, and neither are the inert file types (a .json or .css file is not read).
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
    'scale', // number of decimal digits of a decimal string (dom.js decimalText)
    'digits', // the rounding scale in digits (settings.js) and the digit part of a decimal string (dom.js decimalText)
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
  const scripts = files.filter(name => /\.[cm]?js$/.test(name));
  const pages = files.filter(name => /\.(html?|xhtml|svg)$/.test(name));
  const inert = new Set(['css', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'woff', 'woff2', 'txt', 'json']);
  assert.ok(scripts.includes('cvp.js') && scripts.includes('books.js'), 'The expected scripts are missing');
  assert.ok(pages.length > 0, 'No HTML pages found in ' + wwwroot);
  const violations = [];
  for (const name of scripts) violations.push(...check(await readFile(resolve(wwwroot, name), 'utf8'), name));
  for (const name of pages) violations.push(...checkHtml(await readFile(resolve(wwwroot, name), 'utf8'), name));
  for (const name of files) {
    if (scripts.includes(name) || pages.includes(name)) continue;
    if (!inert.has(name.includes('.') ? name.split('.').pop().toLowerCase() : '')) violations.push(`${name}: unchecked file type`);
  }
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
    "const a = window['parseInt'](x);",
    "const a = globalThis['Number'](x);",
    'const a = window["Math"].round(x);',
    'const a = window[`Number`](x);',
    'eval(code);',
    "const f = new Function('a', 'return a');",
    'const a = new Float64Array([row.amount]);',
    'const a = new BigInt64Array(2);',
    'const a = new Uint8ClampedArray(2);',
    'WebAssembly.instantiate(bytes);',
    "import Decimal from 'https://cdn.example/decimal.mjs';",
    "import('https://cdn.example/x.mjs');",
    'import(name);',
    "import { x } from 'decimal.js';",
    "import { x } from '//cdn.example/x.js';",
    "export * from 'lib';",
    "import x from '/\\\\evil.com/x.js';", // a browser reads \ as /
    'importScripts("x.js");',
    'const view = new DataView(buffer);',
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
    'import { byId } from "./dom.js";',
    'export { a } from "../b.js";',
    "import('/app.js');",
    "const a = window['name'];",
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
    '<img/onerror=go()>',
    '<button class="a"onclick="go()">',
    '<a href="javascript:go()">x</a>',
    '<iframe srcdoc="<p>x</p>"></iframe>',
    '<script src="https://cdn.example/decimal.js"></script>',
    '<script src="//cdn.example/decimal.js"></script>',
    '<script src="data:text/javascript,1"></script>',
    '<script type="application/json">{"a":1}</script>',
    '<script src="a.js"',
    '<img src="a.png"',
    '<!--><script>let a = 1</script>', // <!--> is a complete empty comment
    '<script data-x=\' src="ok.js"\' src="https://cdn.example/x.js"></script>',
    '<script src="&#x2f;&#x2f;cdn.example/x.js"></script>',
    '<script src="/\t/cdn.example/x.js"></script>',
    '<base href="https://cdn.example/">',
  ]) assert.equal(checkHtml(html).length > 0, true, html);
  for (const html of [
    '<script type="module" src="/app.js"></script>',
    '<script src="./x.js"></script>',
    '<a title="<script>">x</a>',
    '<a title="a > b" href="/x">x</a>',
    '<p>a < b</p>',
    '<!---><p>x</p>',
  ]) assert.deepEqual(checkHtml(html), [], html);
  assert.match(checkHtml('<p>\n<button onclick="go()">')[0], /^snippet\.html:2 inline event handler: /);
});
