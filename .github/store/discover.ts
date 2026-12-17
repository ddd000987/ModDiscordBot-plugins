import fs from 'node:fs/promises';
import path from 'node:path';

export const IGNORED_ROOT_DIRS = new Set(['node_modules', 'dist']);

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Discover plugin directory names under `rootDir`.
 * A plugin is any top-level directory containing `plugin.json`,
 * ignoring names starting with `.`, `node_modules`, and `dist`.
 */
export async function discoverPluginDirs(rootDir: string): Promise<string[]> {
  if (!(await pathExists(rootDir))) {
    return [];
  }
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || IGNORED_ROOT_DIRS.has(entry.name)) continue;
    if (await pathExists(path.join(rootDir, entry.name, 'plugin.json'))) {
      names.push(entry.name);
    }
  }
  names.sort(compareAscii);
  return names;
}
