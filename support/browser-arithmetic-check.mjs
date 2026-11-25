import ts from 'typescript';

// Name-based AST checker for "no accounting arithmetic in browser scripts". See tests/browser-arithmetic.test.mjs
// for what it guarantees and what it cannot see.
const { SyntaxKind: K } = ts;

const numberConversions = new Set(['Number', 'parseInt', 'parseFloat', 'BigInt']);
// Names that convert values or run code from text: reported as identifiers and as string keys in element access.
const bannedName = name => numberConversions.has(name) || ['eval', 'Function', 'WebAssembly', 'DataView', 'importScripts'].includes(name)
  || /^(Big)?(Int|Uint|Float)\d+(Clamped)?Array$/.test(name);
// Browsers read \ as / and drop tabs and newlines in URLs, so "/\host" or "/<tab>/host" would leave the site.
const leavesSite = url => /[\\\t\r\n]/.test(url);
// A module specifier is local only when it is a string literal starting with ./ ../ or a single /.
const localSpecifier = node => node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  && /^(\.\/|\.\.\/|\/(?!\/))/.test(node.text) && !leavesSite(node.text);
const arithmeticOperators = new Set([K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken,
  K.BarToken, K.AmpersandToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken,
  K.GreaterThanGreaterThanGreaterThanToken]);
const compoundArithmetic = new Set([K.PlusEqualsToken, K.MinusEqualsToken, K.AsteriskEqualsToken, K.SlashEqualsToken,
  K.PercentEqualsToken, K.AsteriskAsteriskEqualsToken, K.BarEqualsToken, K.AmpersandEqualsToken, K.CaretEqualsToken,
  K.LessThanLessThanEqualsToken, K.GreaterThanGreaterThanEqualsToken, K.GreaterThanGreaterThanGreaterThanEqualsToken]);

const nameOf = node => {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return undefined;
};
const strip = node => ts.isParenthesizedExpression(node) ? strip(node.expression) : node;

// `config`: { positionalNames, positionalProperties, pixelHelpers, textCalls, pixelFunctions } (all Sets of strings;
// pixelFunctions entries are '<file>:<function>').
export function checkSource(text, config, fileName = 'snippet.js') {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const violations = [];

  const stringish = node => {
    node = strip(node);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.PlusToken) {
      return stringish(node.left) || stringish(node.right);
    }
    if (ts.isConditionalExpression(node)) return stringish(node.whenTrue) && stringish(node.whenFalse);
    return ts.isCallExpression(node) && config.textCalls.has(nameOf(node.expression));
  };

  const positional = node => {
    node = strip(node);
    if (ts.isNumericLiteral(node)) return true;
    if (ts.isIdentifier(node)) return config.positionalNames.has(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      return node.name.text === 'length' || config.positionalProperties.has(node.getText(source).replace(/\s+/g, ''));
    }
    if (ts.isCallExpression(node)) return config.pixelHelpers.has(nameOf(node.expression));
    if (ts.isPrefixUnaryExpression(node)) return node.operator === K.MinusToken && positional(node.operand);
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      return (arithmeticOperators.has(operator) || operator === K.PlusToken) && positional(node.left) && positional(node.right);
    }
    return false;
  };

  const report = (node, reason) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push(`${fileName}:${line + 1} ${reason}: ${node.getText(source).split('\n')[0].slice(0, 80)}`);
  };

  const visit = (node, pixel) => {
    const functionName = ts.isFunctionLike(node) && !ts.isConstructorDeclaration(node)
      ? (node.name && ts.isIdentifier(node.name) ? node.name.text
        : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : undefined)
      : undefined;
    if (functionName && config.pixelFunctions.has(`${fileName}:${functionName}`)) pixel = true;
    if (!pixel) inspect(node);
    ts.forEachChild(node, child => visit(child, pixel));
  };

  const inspect = node => {
    if (ts.isIdentifier(node) && bannedName(node.text)) {
      const access = ts.isPropertyAccessExpression(node.parent) ? node.parent : undefined;
      // Number.isInteger only tests a value; it converts nothing.
      const isPredicate = node.text === 'Number' && access?.expression === node && access.name.text === 'isInteger';
      if (!isPredicate) report(node, 'number conversion or code evaluation');
    } else if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if ((ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) && (bannedName(key.text) || key.text === 'Math')) {
        report(node, 'banned global by string key');
      }
    } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !localSpecifier(node.moduleSpecifier)) report(node, 'module from outside the site');
    } else if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      if (!localSpecifier(node.arguments[0])) report(node, 'dynamic import from outside the site');
    } else if (ts.isIdentifier(node) && node.text === 'Math') {
      let target = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
      if (target !== node && target.expression === node && /^[A-Z0-9_]+$/.test(target.name.text)) return; // Math.PI
      if (target !== node && ts.isCallExpression(target.parent) && target.parent.expression === target) target = target.parent;
      report(target, 'Math');
    } else if (ts.isPrefixUnaryExpression(node)) {
      const operator = node.operator;
      if (operator === K.PlusToken && !ts.isNumericLiteral(strip(node.operand))) report(node, 'unary +');
      else if (operator === K.MinusToken && !ts.isNumericLiteral(strip(node.operand)) && !positional(node.operand)) report(node, 'unary -');
      else if (operator === K.TildeToken && !positional(node.operand)) report(node, 'bitwise ~');
      else if ((operator === K.PlusPlusToken || operator === K.MinusMinusToken) && !positional(node.operand)) report(node, 'increment');
    } else if (ts.isPostfixUnaryExpression(node)) {
      if (!positional(node.operand)) report(node, 'increment');
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      const operands = positional(node.left) && positional(node.right);
      if (arithmeticOperators.has(operator) && !operands) report(node, 'arithmetic');
      else if (operator === K.PlusToken && !stringish(node) && !operands) report(node, 'arithmetic +');
      else if (compoundArithmetic.has(operator) && !operands && !(operator === K.PlusEqualsToken && stringish(node.right))) {
        report(node, 'compound assignment');
      }
    }
  };

  visit(source, false);
  return violations;
}

// Checks an HTML file with regular expressions (not a parser). Comments are blanked first (newlines kept). Every tag
// is matched with quoted attribute values skipped, so a quoted '>' or '<script>' inside a value is not a tag end or
// a script. Reported: a tag with no closing '>'; an on<name>= attribute (also after '/' or a closing quote);
// "javascript:" anywhere in a tag; a srcdoc attribute; a <base> element; a <script> without a same-site src (a
// scheme such as https: or data:, a protocol-relative //, a backslash, tab or newline, or any '&' entity is
// rejected) or with a body that is not whitespace. A data block such as <script type="application/json"> or an
// import map therefore counts as an inline body: that is intended. Entities are not decoded elsewhere.
export function checkHtml(text, fileName = 'snippet.html') {
  const violations = [];
  // <!--> and <!---> are complete (empty) comments in HTML.
  const blanked = text.replace(/<!--(?:>|->|[\s\S]*?-->)/g, m => m.replace(/[^\n]/g, ' '));
  const add = (index, reason, snippet) => violations.push(
    `${fileName}:${blanked.slice(0, index).split('\n').length} ${reason}: ${snippet.split('\n')[0].slice(0, 80)}`);
  for (const match of blanked.matchAll(/<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)(>?)/g)) {
    const [whole, name, attributes, close] = match;
    if (close === '') add(match.index, 'unterminated tag', whole);
    if (/(^|[\s/"'])on[a-z]+\s*=/i.test(attributes)) add(match.index, 'inline event handler', whole);
    if (/javascript:/i.test(attributes)) add(match.index, 'javascript: URL', whole);
    if (/(^|[\s/"'])srcdoc\s*=/i.test(attributes)) add(match.index, 'srcdoc', whole);
    if (name.toLowerCase() === 'base') add(match.index, 'base element', whole);
    if (name.toLowerCase() !== 'script') continue;
    // The first real src attribute, so a value that only contains 'src=' is not taken for it.
    const src = [...attributes.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)]
      .find(attribute => attribute[1].toLowerCase() === 'src');
    const url = src && (src[2] ?? src[3] ?? src[4] ?? '');
    if (!src) add(match.index, 'script without src', whole);
    // An entity could spell a scheme or //, so a script src may not contain one at all.
    else if (/^\s*([a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(url) || leavesSite(url) || url.includes('&')) {
      add(match.index, 'script from outside the site', whole);
    }
    if (close === '') continue;
    const rest = blanked.slice(match.index + whole.length);
    const end = rest.search(/<\/script/i);
    const body = end < 0 ? rest : rest.slice(0, end);
    if (body.trim() !== '') add(match.index, 'inline script body', whole + body.trim());
  }
  return violations;
}
