import { expect, type Page } from '@playwright/test';

// Japanese characters: kana, CJK, compatibility ideographs, and the full-width forms (the same set text.js uses).
export const japanese = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;

const attributes = ['aria-label', 'title', 'placeholder', 'content', 'alt', 'aria-description'];

// Every text node and attribute of the page that contains Japanese, except inside an element whose nearest [lang]
// ancestor other than <html> names another language than the page (the pickers name languages in their own).
// Script and style text is not page text. The contents of <template> are included.
export async function japaneseOnPage(page: Page): Promise<string[]> {
  return page.evaluate(({ attributes, source }) => {
    const pattern = new RegExp(source);
    const root = document.documentElement;
    const own = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      const marked = element?.closest('[lang]');
      return !marked || marked === root || marked.getAttribute('lang') === root.lang;
    };
    const found: string[] = [];
    const scan = (scope: Node) => {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        if (pattern.test(text) && own(node) && !['SCRIPT', 'STYLE'].includes(node.parentElement?.tagName ?? '')) {
          found.push(`text in <${node.parentElement?.tagName.toLowerCase()}>: ${text.trim()}`);
        }
      }
      const selector = attributes.map(name => `[${name}]`).join(',');
      for (const element of scope instanceof Element || scope instanceof DocumentFragment ? scope.querySelectorAll(selector) : []) {
        for (const name of attributes) {
          const value = element.getAttribute(name);
          if (value && pattern.test(value) && own(element)) found.push(`${name} of <${element.tagName.toLowerCase()}>: ${value}`);
        }
      }
      if (scope instanceof Element || scope instanceof DocumentFragment) {
        for (const template of scope.querySelectorAll('template')) scan(template.content);
      }
    };
    scan(root);
    return found;
  }, { attributes, source: japanese.source });
}

export async function openAllDetails(page: Page) {
  await page.evaluate(() => document.querySelectorAll('details').forEach(details => { details.open = true; }));
}

// Collects page errors for the whole test; call `expectNone()` at the end.
export function watchPageErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  return { expectNone: () => expect(errors).toEqual([]) };
}

// Walks two JSON trees together. Everything that is not Japanese text must be identical; every Japanese string must
// have an English string without Japanese at the same place. Returns the problems found.
export function compareTranslated(ja: unknown, en: unknown, path = '$'): string[] {
  if (typeof ja === 'string') {
    if (typeof en !== 'string') return [`${path}: ${JSON.stringify(en)} is not a string`];
    if (japanese.test(ja)) return !japanese.test(en) && en !== '' ? [] : [`${path}: no English for ${ja}`];
    return ja === en ? [] : [`${path}: ${ja} became ${en}`];
  }
  if (Array.isArray(ja)) {
    if (!Array.isArray(en) || en.length !== ja.length) return [`${path}: array length differs`];
    return ja.flatMap((item, index) => compareTranslated(item, en[index], `${path}[${index}]`));
  }
  if (ja !== null && typeof ja === 'object') {
    if (en === null || typeof en !== 'object' || Array.isArray(en)) return [`${path}: not an object`];
    const jaKeys = Object.keys(ja);
    if (JSON.stringify(jaKeys) !== JSON.stringify(Object.keys(en))) return [`${path}: keys differ`];
    return jaKeys.flatMap(key =>
      compareTranslated((ja as Record<string, unknown>)[key], (en as Record<string, unknown>)[key], `${path}.${key}`));
  }
  return JSON.stringify(ja) === JSON.stringify(en) ? [] : [`${path}: ${JSON.stringify(ja)} became ${JSON.stringify(en)}`];
}

export function anyJapanese(value: unknown, path = '$'): string[] {
  if (typeof value === 'string') return japanese.test(value) ? [`${path}: ${value}`] : [];
  if (Array.isArray(value)) return value.flatMap((item, index) => anyJapanese(item, `${path}[${index}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) =>
      [...(japanese.test(key) ? [`${path} key: ${key}`] : []), ...anyJapanese(item, `${path}.${key}`)]);
  }
  return [];
}
