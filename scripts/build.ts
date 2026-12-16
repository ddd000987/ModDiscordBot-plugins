import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { zipSync, type Zippable } from 'fflate';
import type { LocalizedText, PluginManifest } from '@moddiscordbot/sdk';
import { validateManifest } from './manifest.ts';

export const DEFAULT_STORE_BASE_URL =
  'https://github.com/ddd000987/ModDiscordBot-plugins/releases/download/store';

export const EXTERNAL_MODULES = [
  'cordis',
  'discord.js',
  '@discordjs/*',
  '@moddiscordbot/sdk',
];

/** Fixed local calendar date so DOS zip timestamps are identical across runs and timezones. */
const FIXED_ZIP_MTIME = new Date(2020, 0, 1, 0, 0, 0);

export interface StorePluginEntry {
  id: string;
  version: string;
  apiVersion: number;
  name: LocalizedText;
  description: LocalizedText;
  author?: string;
  intents?: string[];
  permissions?: string[];
  dependencies?: Record<string, string>;
  size: number;
  sha256: string;
  url: string;
}

export interface StoreIndex {
  schemaVersion: 1;
  generatedAt: string;
  plugins: StorePluginEntry[];
}

export interface BuildOptions {
  pluginsDir?: string;
  outDir?: string;
  only?: string;
  storeBaseUrl?: string;
  generatedAt?: string;
}

export interface BuildResult {
  index: StoreIndex;
  indexPath: string;
  zipsDir: string;
  pluginsOutDir: string;
}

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

async function collectFiles(dir: string, prefix = ''): Promise<Array<{ name: string; data: Uint8Array }>> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => compareAscii(a.name, b.name));

  const files: Array<{ name: string; data: Uint8Array }> = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relName = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const nested = await collectFiles(fullPath, relName);
      files.push(...nested);
    } else if (entry.isFile()) {
      const data = await fs.readFile(fullPath);
      files.push({ name: relName, data });
    }
  }
  return files;
}

/**
 * Create a deterministic ZIP archive from a flat map of relative file paths to bytes.
 * Entries are sorted lexicographically and assigned a fixed modification time.
 */
export function createDeterministicZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const sorted = [...files].sort((a, b) => compareAscii(a.name, b.name));
  const zippable: Zippable = {};
  for (const file of sorted) {
    zippable[file.name] = [file.data, { level: 6, mtime: FIXED_ZIP_MTIME }];
  }
  return zipSync(zippable, { level: 6, mtime: FIXED_ZIP_MTIME });
}

async function findPluginEntry(pluginDir: string, id: string): Promise<string> {
  const tsEntry = path.join(pluginDir, 'src', 'index.ts');
  if (await pathExists(tsEntry)) return tsEntry;
  const jsEntry = path.join(pluginDir, 'src', 'index.js');
  if (await pathExists(jsEntry)) return jsEntry;
  throw new Error(`Plugin "${id}" is missing entry file: expected src/index.ts or src/index.js`);
}

async function buildSinglePlugin(
  pluginDir: string,
  folderName: string,
  pluginsOutDir: string,
  zipsDir: string,
  storeBaseUrl: string,
): Promise<StorePluginEntry> {
  const manifestPath = path.join(pluginDir, 'plugin.json');
  if (!(await pathExists(manifestPath))) {
    throw new Error(`Plugin "${folderName}" is missing plugin.json`);
  }

  let rawManifest: unknown;
  try {
    const text = await fs.readFile(manifestPath, 'utf8');
    rawManifest = JSON.parse(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Plugin "${folderName}" has invalid plugin.json: ${message}`);
  }

  let manifest: PluginManifest;
  try {
    manifest = validateManifest(rawManifest, folderName);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Plugin "${folderName}" manifest validation failed: ${message}`);
  }

  const entryPath = await findPluginEntry(pluginDir, manifest.id);
  const pluginOutDir = path.join(pluginsOutDir, manifest.id);
  await fs.rm(pluginOutDir, { recursive: true, force: true });
  await fs.mkdir(pluginOutDir, { recursive: true });

  await esbuild.build({
    entryPoints: [entryPath],
    outfile: path.join(pluginOutDir, 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: false,
    sourcemap: false,
    external: EXTERNAL_MODULES,
    logLevel: 'silent',
  });

  const builtManifest: PluginManifest = {
    ...manifest,
    main: 'index.js',
  };
  await fs.writeFile(
    path.join(pluginOutDir, 'plugin.json'),
    `${JSON.stringify(builtManifest, null, 2)}\n`,
    'utf8',
  );

  const readmePath = path.join(pluginDir, 'README.md');
  if (await pathExists(readmePath)) {
    await fs.copyFile(readmePath, path.join(pluginOutDir, 'README.md'));
  }

  const filesToZip = await collectFiles(pluginOutDir);
  const zipBytes = createDeterministicZip(filesToZip);
  const zipName = `${manifest.id}-${manifest.version}.zip`;
  const zipPath = path.join(zipsDir, zipName);
  await fs.writeFile(zipPath, zipBytes);

  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  const entry: StorePluginEntry = {
    id: manifest.id,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    name: manifest.name,
    description: manifest.description,
    ...(manifest.author !== undefined ? { author: manifest.author } : {}),
    ...(manifest.intents !== undefined ? { intents: manifest.intents } : {}),
    ...(manifest.permissions !== undefined ? { permissions: manifest.permissions } : {}),
    ...(manifest.dependencies !== undefined ? { dependencies: manifest.dependencies } : {}),
    size: zipBytes.byteLength,
    sha256,
    url: `${storeBaseUrl}/${zipName}`,
  };

  return entry;
}

export async function buildPlugins(options: BuildOptions = {}): Promise<BuildResult> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pluginsDir = options.pluginsDir ?? path.join(repoRoot, 'plugins');
  const outDir = options.outDir ?? path.join(repoRoot, 'dist');
  const pluginsOutDir = path.join(outDir, 'plugins');
  const zipsDir = path.join(outDir, 'zips');
  const rawBaseUrl = options.storeBaseUrl ?? process.env.STORE_BASE_URL ?? DEFAULT_STORE_BASE_URL;
  const storeBaseUrl = rawBaseUrl.replace(/\/+$/, '');

  let folderNames: string[];
  if (options.only) {
    const targetDir = path.join(pluginsDir, options.only);
    if (!(await pathExists(targetDir))) {
      throw new Error(`Plugin folder not found: ${targetDir}`);
    }
    const stat = await fs.stat(targetDir);
    if (!stat.isDirectory()) {
      throw new Error(`Plugin path is not a directory: ${targetDir}`);
    }
    folderNames = [options.only];
  } else {
    if (!(await pathExists(pluginsDir))) {
      folderNames = [];
    } else {
      const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
      folderNames = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort(compareAscii);
    }
  }

  await fs.mkdir(pluginsOutDir, { recursive: true });
  await fs.mkdir(zipsDir, { recursive: true });

  const builtEntries: StorePluginEntry[] = [];
  for (const folderName of folderNames) {
    const pluginDir = path.join(pluginsDir, folderName);
    const entry = await buildSinglePlugin(
      pluginDir,
      folderName,
      pluginsOutDir,
      zipsDir,
      storeBaseUrl,
    );
    builtEntries.push(entry);
  }

  builtEntries.sort((a, b) => compareAscii(a.id, b.id));

  const index: StoreIndex = {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    plugins: builtEntries,
  };

  const indexPath = path.join(outDir, 'index.json');
  await fs.writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');

  return { index, indexPath, zipsDir, pluginsOutDir };
}

export function parseBuildArgs(argv: string[]): { only?: string } {
  let only: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      continue;
    } else if (arg === '--only') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Option "--only" requires a plugin id');
      }
      only = next;
      i++;
    } else if (arg.startsWith('--only=')) {
      const value = arg.slice('--only='.length);
      if (!value) {
        throw new Error('Option "--only" requires a plugin id');
      }
      only = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { only };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const { only } = parseBuildArgs(process.argv.slice(2));
    const result = await buildPlugins({ only });
    for (const plugin of result.index.plugins) {
      console.log(
        `Built ${plugin.id}@${plugin.version} (${plugin.size} bytes, sha256=${plugin.sha256})`,
      );
    }
    console.log(`Wrote ${result.indexPath} (${result.index.plugins.length} plugin(s))`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
