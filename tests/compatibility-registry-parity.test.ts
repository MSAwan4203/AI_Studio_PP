import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { DEEPSEEK_CONTENT_RUNTIME_COMMANDS } from '../core/messaging/runtime-boundary';
import {
  CLIENT_ONLY_RUNTIME_COMMAND_TYPES,
  RUNTIME_COMMAND_CONTRACTS,
  TYPED_RUNTIME_COMMAND_TYPES,
} from '../core/messaging/runtime-command-contracts';
import { createManifest } from '../wxt.config';
import { parseTypeScriptSource } from './helpers/typescript-source';

const ROOT = resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};
const persistenceDoc = readFileSync(
  join(ROOT, 'docs/compatibility/persistence-and-sync.md'),
  'utf8',
);
const promptRuntimeDoc = readFileSync(
  join(ROOT, 'docs/compatibility/prompt-and-runtime.md'),
  'utf8',
);
const runtimeInventoryDoc = readFileSync(
  join(ROOT, 'docs/compatibility/runtime-command-inventory.md'),
  'utf8',
);
const platformDoc = readFileSync(
  join(ROOT, 'docs/compatibility/platform-and-integrations.md'),
  'utf8',
);
const mcpLiveMockDoc = readFileSync(join(ROOT, 'docs/verification/mcp-live-mock.md'), 'utf8');
const mcpOperatorNotesDoc = readFileSync(
  join(ROOT, 'docs/verification/mcp-operator-notes.md'),
  'utf8',
);

interface RegistryStorageRow {
  id: string;
  key: string;
  retired: boolean;
}

describe('compatibility registry parity', () => {
  it('keeps every production chrome.storage.local and chrome.storage.session key in sync with persistence-and-sync.md', () => {
    const { localKeys, sessionKeys } = scanProductionStorageKeys(['core', 'entrypoints']);
    const documentedLocal = parseStorageRegistryRows(persistenceDoc, 'LS');
    const documentedSession = parseStorageRegistryRows(persistenceDoc, 'SS');

    const activeDocumentedLocal = documentedLocal
      .filter((row) => !row.retired)
      .map((row) => row.key);
    const retiredDocumentedLocal = documentedLocal
      .filter((row) => row.retired)
      .map((row) => row.key);
    const activeDocumentedSession = documentedSession
      .filter((row) => !row.retired)
      .map((row) => row.key);

    expect(documentedLocal).toHaveLength(42);
    expect(documentedSession).toHaveLength(3);
    expect(sortedUnique(localKeys)).toEqual(sortedUnique(activeDocumentedLocal));
    expect(sortedUnique(sessionKeys)).toEqual(sortedUnique(activeDocumentedSession));

    for (const retiredKey of retiredDocumentedLocal) {
      expect(
        localKeys,
        `Retired key ${retiredKey} should not have live production storage access`,
      ).not.toContain(retiredKey);
    }

    expect(persistenceDoc).toContain('42 fixed `chrome.storage.local` keys');
    expect(persistenceDoc).toContain('three fixed `chrome.storage.session` keys');
  });

  it('documents sensitive storage keys including aistudio_pp_local_backend_config in the Sensitive-Data Note', () => {
    const noteMatch = persistenceDoc.match(/## Sensitive-Data Note\n\n([\s\S]*?)(?:\n\n## |$)/);
    expect(noteMatch, 'Sensitive-Data Note section must exist').not.toBeNull();
    const note = noteMatch![1];

    for (const id of ['LS-003', 'LS-027', 'LS-028', 'LS-029', 'LS-032', 'LS-036']) {
      expect(note).toContain(`\`${id}\``);
    }
    expect(note).toContain('aistudio_pp_local_backend_config');
    expect(note).toContain('pairingToken');
  });

  it('keeps DEEPSEEK_CONTENT_RUNTIME_COMMANDS and runtime handler counts in sync with prompt-and-runtime.md', () => {
    const liveCount = TYPED_RUNTIME_COMMAND_TYPES.length;
    const clientOnlyCount = CLIENT_ONLY_RUNTIME_COMMAND_TYPES.length;
    const totalCount = Object.keys(RUNTIME_COMMAND_CONTRACTS).length;
    const payloadDecodedCount = Object.values(RUNTIME_COMMAND_CONTRACTS).filter(
      (contract) =>
        contract.owner === 'typed-handler' && contract.request.access === 'payload-decoded',
    ).length;
    const allowlistCount = DEEPSEEK_CONTENT_RUNTIME_COMMANDS.size;

    const rt001Line = promptRuntimeDoc.split('\n').find((line) => line.startsWith('| `RT-001`'));
    const rt002Line = promptRuntimeDoc.split('\n').find((line) => line.startsWith('| `RT-002`'));

    expect(rt001Line).toBeDefined();
    expect(rt002Line).toBeDefined();

    expect(rt001Line).toContain(`${allowlistCount}-command content allowlist`);
    expect(rt001Line).toContain(`one of ${liveCount} typed handlers`);
    expect(rt001Line).toContain(`${totalCount} total contracts`);
    expect(rt001Line).toContain(`All ${payloadDecodedCount} payload-bearing commands`);
    expect(rt002Line).toContain(`All ${liveCount} receiver commands`);
    expect(rt002Line).toContain(`all ${payloadDecodedCount} payload-bearing requests`);
    expect(liveCount + clientOnlyCount).toBe(totalCount);
  });

  it('keeps runtime-command-inventory.md prose counts aligned with RUNTIME_COMMAND_CONTRACTS', () => {
    const contracts = Object.values(RUNTIME_COMMAND_CONTRACTS);
    const total = contracts.length;
    const live = TYPED_RUNTIME_COMMAND_TYPES.length;
    const clientOnly = CLIENT_ONLY_RUNTIME_COMMAND_TYPES.length;
    const declared = contracts.filter((contract) => contract.surface !== 'live-only').length;
    const shared = contracts.filter((contract) => contract.surface === 'live-and-declared').length;
    const liveOnly = contracts.filter((contract) => contract.surface === 'live-only').length;
    const decoded = contracts.filter(
      (contract) =>
        contract.owner === 'typed-handler' && contract.request.access === 'payload-decoded',
    ).length;
    const payloadLess = contracts.filter(
      (contract) => contract.owner === 'typed-handler' && contract.request.access === 'none',
    ).length;

    expect(runtimeInventoryDoc).toContain(`owns ${live} live commands`);
    expect(runtimeInventoryDoc).toContain(`declares ${declared} unique command names`);
    expect(runtimeInventoryDoc).toContain(`single ${total}-name metadata`);
    expect(runtimeInventoryDoc).toContain(
      `\`${live} typed / 0 legacy / ${clientOnly} client-only\``,
    );
    expect(runtimeInventoryDoc).toContain(`## Replanned Cutover Ownership — ${live} Live Commands`);
    expect(runtimeInventoryDoc).toContain(
      `freezes \`${live}/${declared}/${shared}/${liveOnly}/${clientOnly}\`, current \`${decoded}/${payloadLess}\` payload access`,
    );
  });

  it('keeps platform-and-integrations.md aligned with wxt.config.ts and package.json', () => {
    const firefoxManifest = createManifest({ browser: 'firefox' });
    const chromeManifest = createManifest({ browser: 'chrome' });

    const pf001 = platformDoc.split('\n').find((line) => line.startsWith('| `PF-001`')) ?? '';
    const pf002 = platformDoc.split('\n').find((line) => line.startsWith('| `PF-002`')) ?? '';
    const pf003 = platformDoc.split('\n').find((line) => line.startsWith('| `PF-003`')) ?? '';

    expect(pf001).toContain(`v${packageJson.version}`);
    expect(pf002).toContain('*://aistudio.google.com/*');
    expect(pf002).toContain('http://127.0.0.1/*');
    expect(pf002).toContain('http://localhost/*');
    expect(firefoxManifest.permissions).toContain('identity');
    expect(pf002).toContain('Firefox `identity`');

    const geckoId =
      'browser_specific_settings' in firefoxManifest
        ? firefoxManifest.browser_specific_settings?.gecko?.id
        : undefined;
    expect(geckoId).toBe('aistudio-pp@local.extension');
    expect(pf003).toContain(geckoId!);
    expect(chromeManifest.web_accessible_resources).toHaveLength(1);
    expect(pf003).toContain('sidepanel.html');
    expect(pf003).toContain('icon/128.png');
  });

  it('keeps MCP verification runbooks targeted at AI Studio without personal filesystem paths', () => {
    for (const doc of [mcpLiveMockDoc, mcpOperatorNotesDoc]) {
      expect(doc).not.toContain('/Users/zcl/');
      expect(doc).not.toContain('chat.deepseek.com');
      expect(doc).toContain('https://aistudio.google.com/');
    }
    expect(mcpLiveMockDoc).toContain('~/.local/bin/officecli');
    expect(mcpOperatorNotesDoc).toContain('~/.local/bin/officecli');
    expect(mcpOperatorNotesDoc).toContain('AI Studio++ sidepanel');
  });
});

function parseStorageRegistryRows(markdown: string, prefix: 'LS' | 'SS'): RegistryStorageRow[] {
  const regex = new RegExp(`^\\| \`(${prefix}-\\d+)\` \`([^\`]+)\`([^\\n|]*)\\|`, 'gm');
  return [...markdown.matchAll(regex)].map((match) => ({
    id: match[1],
    key: match[2],
    retired: /\(retired\)/i.test(match[3]),
  }));
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function walkTypeScriptFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkTypeScriptFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

type ConstantEnv = Map<string, string | Map<string, string>>;

function scanProductionStorageKeys(roots: readonly string[]): {
  localKeys: string[];
  sessionKeys: string[];
} {
  const files = roots.flatMap((dir) => walkTypeScriptFiles(join(ROOT, dir)));
  const parsedFiles = new Map<string, { program: t.Program; constants: ConstantEnv }>();

  for (const filePath of files) {
    const source = readFileSync(filePath, 'utf8');
    const program = parseTypeScriptSource(relative(ROOT, filePath), source);
    parsedFiles.set(filePath, { program, constants: collectFileConstants(program) });
  }

  const localKeys = new Set<string>();
  const sessionKeys = new Set<string>();

  for (const [filePath, { program, constants }] of parsedFiles) {
    const imports = collectImportBindings(filePath, program, parsedFiles);
    const storageAliases = collectStorageAreaAliases(program);
    const localStringAliases = collectLocalStringAliases(program, constants, imports);
    const resolveExpr = (expr: t.Node | null | undefined): string | null =>
      resolveStringConstant(expr, constants, imports, localStringAliases);

    visitAst(program, (node) => {
      if (!t.isCallExpression(node)) return;

      // 1. createChromeStorageSlot(KEY) -> chrome.storage.local
      if (t.isIdentifier(node.callee, { name: 'createChromeStorageSlot' })) {
        const key = resolveExpr(node.arguments[0]);
        if (key) localKeys.add(key);
        return;
      }

      // 2. chrome.storage.{local,session}.{get,set,remove}(...) or aliased storage.{get,set,remove}(...)
      if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) return;
      const method = node.callee.property.name;
      if (method !== 'get' && method !== 'set' && method !== 'remove') return;

      const area = resolveStorageArea(node.callee.object, storageAliases);
      if (!area) return;

      const targetSet = area === 'local' ? localKeys : sessionKeys;
      const firstArg = node.arguments[0];
      if (!firstArg) return;

      if (method === 'get' || method === 'remove') {
        const direct = resolveExpr(firstArg);
        if (direct) {
          targetSet.add(direct);
        } else if (t.isArrayExpression(firstArg)) {
          for (const el of firstArg.elements) {
            const item = resolveExpr(el);
            if (item) targetSet.add(item);
          }
        }
      } else if (method === 'set' && t.isObjectExpression(firstArg)) {
        for (const prop of firstArg.properties) {
          if (!t.isObjectProperty(prop)) continue;
          if (prop.computed) {
            const computed = resolveExpr(prop.key);
            if (computed) targetSet.add(computed);
          } else if (t.isStringLiteral(prop.key)) {
            targetSet.add(prop.key.value);
          } else if (t.isIdentifier(prop.key)) {
            targetSet.add(prop.key.name);
          }
        }
      }
    });
  }

  return {
    localKeys: [...localKeys],
    sessionKeys: [...sessionKeys],
  };
}

function collectStorageAreaAliases(program: t.Program): Map<string, 'local' | 'session'> {
  const aliases = new Map<string, 'local' | 'session'>();
  visitAst(program, (node) => {
    if (!t.isVariableDeclarator(node) || !t.isIdentifier(node.id) || !node.init) return;
    const area = resolveStorageArea(node.init, aliases);
    if (area) aliases.set(node.id.name, area);
  });
  return aliases;
}

function resolveStorageArea(
  node: t.Expression | t.V8IntrinsicIdentifier,
  aliases: Map<string, 'local' | 'session'>,
): 'local' | 'session' | null {
  if (t.isIdentifier(node)) {
    return aliases.get(node.name) ?? null;
  }
  if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'getChromeLocalStorage' })) {
    return 'local';
  }
  if (t.isOptionalMemberExpression(node) && t.isIdentifier(node.property)) {
    const area = node.property.name;
    if (
      (area === 'local' || area === 'session') &&
      t.isMemberExpression(node.object) &&
      t.isIdentifier(node.object.property, { name: 'storage' })
    ) {
      return area;
    }
  }
  if (!t.isMemberExpression(node) || !t.isIdentifier(node.property)) return null;
  const area = node.property.name;
  if (area !== 'local' && area !== 'session') return null;

  const storageObj = node.object;
  if (
    t.isMemberExpression(storageObj) &&
    t.isIdentifier(storageObj.property, { name: 'storage' })
  ) {
    return area;
  }
  return null;
}

function unwrapExpression(node: t.Node | null | undefined): t.Node | null {
  if (!node) return null;
  if (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node)
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
}

function collectFileConstants(program: t.Program): ConstantEnv {
  const env: ConstantEnv = new Map();
  for (const stmt of program.body) {
    const decl = t.isExportNamedDeclaration(stmt) ? stmt.declaration : stmt;
    if (!t.isVariableDeclaration(decl) || decl.kind !== 'const') continue;
    for (const declarator of decl.declarations) {
      if (!t.isIdentifier(declarator.id)) continue;
      const init = unwrapExpression(declarator.init);
      if (t.isStringLiteral(init)) {
        env.set(declarator.id.name, init.value);
      } else if (t.isObjectExpression(init)) {
        const props = new Map<string, string>();
        for (const prop of init.properties) {
          if (!t.isObjectProperty(prop) || prop.computed) continue;
          const propName = t.isIdentifier(prop.key)
            ? prop.key.name
            : t.isStringLiteral(prop.key)
              ? prop.key.value
              : null;
          const propVal = unwrapExpression(prop.value);
          if (propName && t.isStringLiteral(propVal)) {
            props.set(propName, propVal.value);
          }
        }
        if (props.size > 0) env.set(declarator.id.name, props);
      }
    }
  }
  return env;
}

function collectImportBindings(
  filePath: string,
  program: t.Program,
  parsedFiles: Map<string, { program: t.Program; constants: ConstantEnv }>,
): ConstantEnv {
  const imports: ConstantEnv = new Map();
  for (const stmt of program.body) {
    if (!t.isImportDeclaration(stmt) || !stmt.source.value.startsWith('.')) continue;
    const base = resolve(dirname(filePath), stmt.source.value);
    const targetPath = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(
      (candidate) => parsedFiles.has(candidate),
    );
    if (!targetPath) continue;
    const targetConstants = parsedFiles.get(targetPath)!.constants;
    for (const spec of stmt.specifiers) {
      if (!t.isImportSpecifier(spec)) continue;
      const importedName = t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value;
      const val = targetConstants.get(importedName);
      if (val !== undefined) {
        imports.set(spec.local.name, val);
      }
    }
  }
  return imports;
}

function collectLocalStringAliases(
  program: t.Program,
  constants: ConstantEnv,
  imports: ConstantEnv,
): Map<string, string> {
  const aliases = new Map<string, string>();
  visitAst(program, (node) => {
    if (!t.isVariableDeclarator(node) || !t.isIdentifier(node.id) || !node.init) return;
    const resolved = resolveStringConstant(node.init, constants, imports, aliases);
    if (resolved !== null && !aliases.has(node.id.name)) {
      aliases.set(node.id.name, resolved);
    }
  });
  return aliases;
}

function resolveStringConstant(
  node: t.Node | null | undefined,
  constants: ConstantEnv,
  imports: ConstantEnv,
  localAliases?: Map<string, string>,
): string | null {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (t.isStringLiteral(expr)) return expr.value;
  if (t.isIdentifier(expr)) {
    const local = constants.get(expr.name);
    if (typeof local === 'string') return local;
    const imported = imports.get(expr.name);
    if (typeof imported === 'string') return imported;
    const aliased = localAliases?.get(expr.name);
    if (typeof aliased === 'string') return aliased;
    return null;
  }
  if (
    t.isMemberExpression(expr) &&
    !expr.computed &&
    t.isIdentifier(expr.object) &&
    t.isIdentifier(expr.property)
  ) {
    const obj = constants.get(expr.object.name) ?? imports.get(expr.object.name);
    if (obj instanceof Map) {
      return obj.get(expr.property.name) ?? null;
    }
  }
  return null;
}

function visitAst(node: t.Node | null | undefined, visitor: (node: t.Node) => void): void {
  if (!node) return;
  visitor(node);
  const keys = t.VISITOR_KEYS[node.type];
  if (!keys) return;
  for (const key of keys) {
    const value = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && 'type' in child) {
          visitAst(child as t.Node, visitor);
        }
      }
    } else if (value && typeof value === 'object' && 'type' in value) {
      visitAst(value as t.Node, visitor);
    }
  }
}
