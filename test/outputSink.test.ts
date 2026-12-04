import { deepEqual } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import ts = require('typescript');

test('only the output sink calls VS Code text output APIs', () => {
  const root = resolve(__dirname, '../../src');
  const calls = new Set(['append', 'appendLine', 'trace', 'debug', 'info', 'warn', 'error', 'writeText',
    'showInformationMessage', 'showWarningMessage', 'showErrorMessage', 'MarkdownString']);
  const assignments = new Set(['tooltip', 'text', 'name', 'accessibilityInformation', 'items', 'selectedItems', 'activeItems']);
  const exempt = join('ui', 'outputSink.ts');
  const violations: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
    if (!file.endsWith('.ts') || file === exempt) continue;
    const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    function check(node: ts.Node): void {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && calls.has(member(node.expression))) {
        record(node);
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
          assignments.has(member(node.left))) {
        record(node);
      }
      ts.forEachChild(node, check);
    }
    function record(node: ts.Node): void {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push(`${file}:${line + 1} ${node.getText(source)}`);
    }
    check(source);
  }
  deepEqual(violations, []);
});

function member(node: ts.Expression): string {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return ts.isIdentifier(node) ? node.text : '';
}
