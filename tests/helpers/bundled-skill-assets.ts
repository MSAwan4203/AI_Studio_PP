import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectBundledSkillInventory,
  type BundledSkillInventoryGroup,
} from '../../scripts/bundled-skill-inventory.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const extensionOrigin = 'chrome-extension://test-extension/';

const { schemaVersion, groups, sourceRoots } = collectBundledSkillInventory(rootDir);

export function getBundledSkillAssetUrl(path: string): string {
  return new URL(path, extensionOrigin).href;
}

export async function fetchBundledSkillAsset(input: string | URL | Request): Promise<Response> {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.protocol !== 'chrome-extension:' || url.host !== 'test-extension') {
    return new Response('', { status: 404 });
  }
  const path = url.pathname.slice(1);
  if (path === 'bundled-skills/catalog.json') {
    return new Response(JSON.stringify({ schemaVersion, groups }), { status: 200 });
  }

  for (const group of Object.keys(groups) as BundledSkillInventoryGroup[]) {
    const prefix = `bundled-skills/${group}/`;
    if (!path.startsWith(prefix)) continue;
    const relativePath = path.slice(prefix.length);
    if (!groups[group].includes(relativePath)) return new Response('', { status: 404 });
    return new Response(
      readFileSync(resolve(sourceRoots[group], relativePath)),
      { status: 200 },
    );
  }

  return new Response('', { status: 404 });
}
