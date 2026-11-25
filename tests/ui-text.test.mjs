import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

// Purpose: the pages are written in Japanese, and an English page looks every text up in
// translations/en/ui.json (wwwroot/text.js). A text that has no entry would stay Japanese on the English page, and an
// entry nobody asks for is dead weight that hides a renamed text.
//
// What is checked
//  - Every script under wwwroot: each call t("...") whose first argument is a string literal (or a template literal
//    without substitutions) is a key, except in text.js, which defines t. A call whose first argument is not a
//    literal cannot be looked up statically and is reported (`t(variable)` is not allowed outside text.js).
//  - Every HTML file under wwwroot: each text node with Japanese, and each aria-label, title, placeholder, content and
//    alt value with Japanese (template contents included, script and style bodies excluded). The key is built as
//    text.js builds it: a text node is trimmed and its inner white space collapsed to one space; an attribute value
//    has its white space collapsed and is trimmed. HTML character references are decoded first.
//  - ui.json: every key above has an entry; every entry is used by some key; no value has Japanese characters or is
//    empty; every value has the same {n} placeholders as its key.
// What it cannot see: a text the scripts build by joining pieces and show without t(), and a t() whose key is
// computed. Those are covered by the browser tests that scan the English pages (specs/english-pages.spec.ts).

const wwwroot = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/wwwroot');
const dictionaryFile = resolve(import.meta.dirname, '../../qadiff-accounting-tools/apps/AccountingWeb/translations/en/ui.json');
const japanese = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const attributes = ['aria-label', 'title', 'placeholder', 'content', 'alt'];

async function listFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path));
    else files.push(path);
  }
  return files;
}

// The texts t() is called with, and the calls that are not literals.
export function scriptKeys(text, fileName) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const keys = [];
  const dynamic = [];
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
      const [first] = node.arguments;
      if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) keys.push(first.text);
      else {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        dynamic.push(`${fileName}:${line + 1}: ${node.getText(source)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { keys, dynamic };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = value => value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (match, decimal, hex, name) =>
  decimal ? String.fromCodePoint(Number(decimal)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : entities[name.toLowerCase()] ?? match);

// The keys of an HTML file, as text.js builds them.
export function htmlKeys(html) {
  const keys = [];
  const body = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '<!---->');
  // Text between tags; a comment splits text nodes, as in the DOM.
  const tag = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^\s/>]*(?:"[^"]*"|'[^']*'|[^>"'])*>|<![^>]*>/g;
  let last = 0;
  const text = end => {
    const node = decode(body.slice(last, end)).trim();
    if (japanese.test(node)) keys.push(node.replace(/\s+/g, ' '));
  };
  for (const match of body.matchAll(tag)) {
    text(match.index);
    last = match.index + match[0].length;
    if (match[0].startsWith('<!')) continue;
    for (const name of attributes) {
      const value = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(match[0]);
      const attribute = value && decode(value[1] ?? value[2] ?? value[3]);
      if (attribute && japanese.test(attribute)) keys.push(attribute.replace(/\s+/g, ' ').trim());
    }
  }
  text(body.length);
  return keys;
}

const placeholders = text => (text.match(/\{\d+\}/g) ?? []).sort();

async function collect() {
  const files = await listFiles(wwwroot);
  const used = new Map();
  const dynamic = [];
  const add = (key, where) => used.set(key, [...(used.get(key) ?? []), where]);
  for (const path of files) {
    const name = relative(wwwroot, path);
    if (/\.[cm]?js$/.test(name) && name !== 'text.js') {
      const result = scriptKeys(await readFile(path, 'utf8'), name);
      for (const key of result.keys) add(key, name);
      dynamic.push(...result.dynamic);
    } else if (/\.html?$/.test(name)) {
      for (const key of htmlKeys(await readFile(path, 'utf8'))) add(key, name);
    }
  }
  return { used, dynamic };
}

test('the extractors find texts in scripts and in HTML', () => {
  assert.deepEqual(scriptKeys('t("a"); t(`b {0}`, 1); x.t("no"); t(variable);', 'x.js'),
    { keys: ['a', 'b {0}'], dynamic: ['x.js:1: t(variable)'] });
  const html = `<!doctype html><html><head><title>題名</title><script>const a = "日本語";</script></head>
    <body><p title="説明\u3000です"> 一行目
      二行目 </p><!-- 注釈 --><img alt='図' src="x.png"><template><span>中身</span></template>
      <input placeholder=例 aria-label="a &amp; 名前"><p>English only</p></body></html>`;
  assert.deepEqual(htmlKeys(html), ['題名', '説明 です', '一行目 二行目', '図', '中身', 'a & 名前', '例']);
});

test('every text on the pages has an English entry, and every entry is used', async () => {
  const dictionary = JSON.parse(await readFile(dictionaryFile, 'utf8'));
  const { used, dynamic } = await collect();
  assert.ok(used.size > 200, `Only ${used.size} texts found`);
  assert.deepEqual(dynamic, [], 't() needs a string literal');
  const missing = [...used].filter(([key]) => !Object.hasOwn(dictionary, key)).map(([key, where]) => `${JSON.stringify(key)} (${[...new Set(where)].join(', ')})`);
  assert.deepEqual(missing, [], 'Texts without an English entry in ui.json');
  assert.deepEqual(Object.keys(dictionary).filter(key => !used.has(key)), [], 'Entries of ui.json that no page uses');
});

test('every English text is English and keeps its placeholders', async () => {
  const dictionary = JSON.parse(await readFile(dictionaryFile, 'utf8'));
  assert.ok(Object.keys(dictionary).length > 200);
  const problems = [];
  for (const [key, value] of Object.entries(dictionary)) {
    if (typeof value !== 'string' || value.trim() === '') problems.push(`${key}: empty or not text`);
    else if (japanese.test(value)) problems.push(`${key}: Japanese in the English text ${value}`);
    else if (placeholders(key).join() !== placeholders(value).join()) problems.push(`${key}: placeholders differ in ${value}`);
  }
  assert.deepEqual(problems, []);
});
