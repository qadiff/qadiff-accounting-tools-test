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

// `config`: { positionalNames, pixelHelpers, textCalls, pixelFunctions } (all Sets of names).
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
    if (ts.isPropertyAccessExpression(node)) return node.name.text === 'length' || config.positionalNames.has(node.name.text);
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
    if (functionName && config.pixelFunctions.has(functionName)) pixel = true;
    if (!pixel) inspect(node);
    ts.forEachChild(node, child => visit(child, pixel));
  };

  const inspect = node => {
    const access = node.parent && ts.isPropertyAccessExpression(node.parent) ? node.parent : undefined;
    const isMemberName = access?.name === node;
    // Number.isInteger only tests a value; it converts nothing.
    const isPredicate = access?.name.text === 'isInteger';
    if (ts.isIdentifier(node) && numberConversions.has(node.text) && !isMemberName && !isPredicate) {
      report(node, 'number conversion');
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Math'
      && !/^[A-Z0-9_]+$/.test(node.name.text)) {
      report(node, 'Math member');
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
