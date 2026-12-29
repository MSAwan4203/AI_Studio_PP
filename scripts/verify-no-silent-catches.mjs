#!/usr/bin/env node
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parse } from '@babel/parser';

const DEFAULT_SCAN_ROOTS = ['core', 'entrypoints', 'packages/local-backend/src'];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

const cliTargets = process.argv.slice(2);
const targets = cliTargets.length > 0 ? cliTargets : DEFAULT_SCAN_ROOTS;

let scannedFiles = 0;
const violations = [];

for (const target of targets) {
  for await (const file of collectFiles(target)) {
    scannedFiles += 1;
    const source = await readFile(file, 'utf8');
    const ast = parse(source, {
      sourceType: 'unambiguous',
      plugins: ['typescript', 'jsx'],
    });
    const fileViolations = findSilentCatches(ast);
    for (const violation of fileViolations) {
      violations.push({
        file: formatPath(file),
        line: violation.line,
        column: violation.column,
        kind: violation.kind,
      });
    }
  }
}

if (scannedFiles === 0) {
  console.error('Silent-catch verification failed: no source files were scanned.');
  process.exit(1);
}

if (violations.length > 0) {
  console.error(`Silent-catch verification failed (${violations.length} violation(s) found):`);
  for (const v of violations) {
    console.error(`- ${v.file}:${v.line}:${v.column} [${v.kind}]`);
  }
  console.error(
    '\nReplace empty catch blocks and no-op .catch(() => {}) / .catch(() => undefined) handlers with ' +
      'recordCaughtError or ignoreBestEffortError (from core/diagnostics/error-reporting.ts), ' +
      'or logBackendWarning / logBackendDebug (from packages/local-backend/src/diagnostics.ts).',
  );
  process.exit(1);
}

console.log(`Silent-catch verification passed (${scannedFiles} files scanned, 0 violations)`);

async function* collectFiles(targetPath) {
  const info = await stat(targetPath);
  if (info.isFile()) {
    if (isSourceFile(targetPath)) yield targetPath;
    return;
  }
  if (info.isDirectory()) {
    for (const entry of await readdir(targetPath, { withFileTypes: true })) {
      const next = join(targetPath, entry.name);
      if (entry.isDirectory()) {
        yield* collectFiles(next);
      } else if (entry.isFile() && isSourceFile(next)) {
        yield next;
      }
    }
  }
}

function isSourceFile(filePath) {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 && SOURCE_EXTENSIONS.has(filePath.slice(dot));
}

function formatPath(filePath) {
  const rel = relative(process.cwd(), filePath);
  return rel && !rel.startsWith('..') ? rel : filePath;
}

function isUndefinedExpr(node) {
  if (!node) return true;
  if (node.type === 'Identifier' && node.name === 'undefined') return true;
  if (
    node.type === 'UnaryExpression' &&
    node.operator === 'void' &&
    (node.argument.type === 'NumericLiteral' ||
      node.argument.type === 'NullLiteral' ||
      node.argument.type === 'Identifier')
  ) {
    return true;
  }
  return false;
}

function isNoopCatchHandler(fn) {
  if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) {
    return false;
  }
  if (fn.body.type === 'BlockStatement') {
    const statements = fn.body.body.filter((stmt) => stmt.type !== 'EmptyStatement');
    if (statements.length === 0) return true;
    if (
      statements.length === 1 &&
      statements[0].type === 'ReturnStatement' &&
      isUndefinedExpr(statements[0].argument)
    ) {
      return true;
    }
    return false;
  }
  return isUndefinedExpr(fn.body);
}

function findSilentCatches(ast) {
  const results = [];
  visit(ast, (node) => {
    if (node.type === 'CatchClause') {
      const nonEmptyStatements = node.body.body.filter((stmt) => stmt.type !== 'EmptyStatement');
      if (nonEmptyStatements.length === 0) {
        results.push({
          line: node.loc?.start.line ?? 0,
          column: (node.loc?.start.column ?? 0) + 1,
          kind: 'empty-catch',
        });
      }
      return;
    }

    if (
      (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
      (node.callee.type === 'MemberExpression' ||
        node.callee.type === 'OptionalMemberExpression') &&
      !node.callee.computed &&
      node.callee.property.type === 'Identifier' &&
      node.callee.property.name === 'catch' &&
      node.arguments.length >= 1 &&
      isNoopCatchHandler(node.arguments[0])
    ) {
      results.push({
        line: node.loc?.start.line ?? 0,
        column: (node.loc?.start.column ?? 0) + 1,
        kind: 'noop-promise-catch',
      });
    }
  });
  return results;
}

function visit(node, callback) {
  if (!node || typeof node !== 'object') return;
  callback(node);
  for (const key of Object.keys(node)) {
    if (
      key === 'loc' ||
      key === 'start' ||
      key === 'end' ||
      key === 'leadingComments' ||
      key === 'trailingComments' ||
      key === 'innerComments'
    ) {
      continue;
    }
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) visit(item, callback);
    } else if (value && typeof value.type === 'string') {
      visit(value, callback);
    }
  }
}
