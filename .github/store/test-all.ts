import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverPluginDirs } from './discover.ts';

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function collectTestFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  entries.sort((a, b) => compareAscii(a.name, b.name));
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTestFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

const storeDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(storeDir, '..', '..');

const pluginIds = await discoverPluginDirs(repoRoot);
const testFiles: string[] = [];

for (const id of pluginIds) {
  testFiles.push(...(await collectTestFiles(path.join(repoRoot, id, 'test'))));
}
testFiles.push(...(await collectTestFiles(path.join(storeDir, 'test'))));

if (testFiles.length === 0) {
  console.error('No test files found');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
  cwd: repoRoot,
  stdio: 'inherit',
});

if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
