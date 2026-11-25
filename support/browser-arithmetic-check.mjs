import ts from 'typescript';

// Name-based AST checker for "no accounting arithmetic in browser scripts". See tests/browser-arithmetic.test.mjs
// for what it guarantees and what it cannot see.
const { SyntaxKind: K } = ts;

const numberConversions = new Set(['Number', 'parseInt', 'parseFloat', 'BigInt']);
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
    if (ts.isIdentifier(node) && numberConversions.has(node.text)) {
      const access = ts.isPropertyAccessExpression(node.parent) ? node.parent : undefined;
      // Number.isInteger only tests a value; it converts nothing.
      const isPredicate = node.text === 'Number' && access?.expression === node && access.name.text === 'isInteger';
      if (!isPredicate) report(node, 'number conversion');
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

// Checks an HTML file: every <script> needs a src attribute and no inline body, and no element may carry an inline
// event-handler attribute (on<name>=). Regex-based, not a full HTML parser: comments are blanked first, a tag it
// cannot parse is reported when it starts with <script, and other malformed markup is not looked at.
export function checkHtml(text, fileName = 'snippet.html') {
  const violations = [];
  const blanked = text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  const lineOf = index => blanked.slice(0, index).split('\n').length;
  const add = (index, reason, snippet) => violations.push(`${fileName}:${lineOf(index)} ${reason}: ${snippet.split('\n')[0].slice(0, 80)}`);
  const attribute = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g;
  const tag = /<([a-zA-Z][\w-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g;
  const parsedScripts = new Set();
  for (const match of blanked.matchAll(tag)) {
    const [whole, name, attributes] = match;
    const names = [...attributes.matchAll(attribute)].map(a => a[1].toLowerCase());
    for (const attr of names) if (/^on[a-z]+$/.test(attr)) add(match.index, 'inline event handler', whole);
    if (name.toLowerCase() === 'script') {
      parsedScripts.add(match.index);
      if (!names.includes('src')) add(match.index, 'script without src', whole);
      const end = blanked.slice(match.index + whole.length).search(/<\/script/i);
      const body = end < 0 ? blanked.slice(match.index + whole.length) : blanked.slice(match.index + whole.length, match.index + whole.length + end);
      if (body.trim() !== '') add(match.index, 'inline script body', whole + body.trim());
    }
  }
  for (const match of blanked.matchAll(/<script\b/gi)) {
    if (!parsedScripts.has(match.index)) add(match.index, 'unparsable script tag', blanked.slice(match.index));
  }
  return violations;
}
