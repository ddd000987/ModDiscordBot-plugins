import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { zipSync, type Zippable } from 'fflate';
import type { LocalizedText, PluginManifest } from '@moddiscordbot/sdk';
import { discoverPluginDirs } from './discover.ts';
import { validateManifest } from './manifest.ts';

export const DEFAULT_RELEASE_BASE_URL =
  'https://github.com/ddd000987/ModDiscordBot-plugins/releases/download';

export const EXTERNAL_MODULES = [
  'cordis',
  'discord.js',
  '@discordjs/*',
  '@moddiscordbot/sdk',
];

/** Fixed local calendar date so DOS zip timestamps are identical across runs and timezones. */
const FIXED_ZIP_MTIME = new Date(2020, 0, 1, 0, 0, 0);

/** Matches host zip extraction limits in apps/desktop/src/main/store/zip.ts. */
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const MAX_FILES = 2_000;

export interface InstallBundledDepsContext {
  pluginId: string;
  pluginDir: string;
  tempDir: string;
  bundledDependencies: string[];
}

export type InstallBundledDepsFn = (context: InstallBundledDepsContext) => void | Promise<void>;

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
  releaseBaseUrl?: string;
  generatedAt?: string;
  maxFiles?: number;
  maxUnpackedBytes?: number;
  installBundledDeps?: InstallBundledDepsFn;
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

async function readBundledDependencies(pluginDir: string, id: string): Promise<string[]> {
  const pkgPath = path.join(pluginDir, 'package.json');
  if (!(await pathExists(pkgPath))) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Plugin "${id}" has invalid package.json: ${message}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Plugin "${id}" package.json must be a JSON object`);
  }

  const raw = (parsed as Record<string, unknown>).bundledDependencies;
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error(`Plugin "${id}" package.json "bundledDependencies" must be an array of non-empty strings`);
  }
  return [...raw];
}

function defaultInstallBundledDeps(context: InstallBundledDepsContext): void {
  const npmArgs = [
    'ci',
    '--omit=dev',
    '--os=win32',
    '--cpu=x64',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ];
  const command = process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...npmArgs] : npmArgs;
  const result = spawnSync(command, args, {
    cwd: context.tempDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new Error(`Failed to run npm ci for plugin "${context.pluginId}": ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(
      `npm ci failed for plugin "${context.pluginId}" (exit ${result.status})${detail ? `: ${detail}` : ''}`,
    );
  }
}

function shouldSkipNodeModulesFile(fileName: string): boolean {
  if (fileName === '.package-lock.json') return true;
  if (/^licen[cs]e/i.test(fileName)) return false;
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.d.ts') ||
    lower.endsWith('.d.mts') ||
    lower.endsWith('.d.cts') ||
    lower.endsWith('.map') ||
    lower.endsWith('.md')
  );
}

async function copyPrunedNodeModules(srcDir: string, destDir: string): Promise<void> {
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  entries.sort((a, b) => compareAscii(a.name, b.name));

  let createdDest = false;
  const ensureDest = async () => {
    if (!createdDest) {
      await fs.mkdir(destDir, { recursive: true });
      createdDest = true;
    }
  };

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === '.bin') continue;
      await copyPrunedNodeModules(srcPath, destPath);
    } else if (entry.isFile()) {
      if (shouldSkipNodeModulesFile(entry.name)) continue;
      await ensureDest();
      await fs.copyFile(srcPath, destPath);
    }
  }
}

function createDeterministicTempDepsPlugin(depsTempDir: string): esbuild.Plugin {
  const normalizedTempDir = path.resolve(depsTempDir);
  const tempPrefix = normalizedTempDir.endsWith(path.sep)
    ? normalizedTempDir
    : `${normalizedTempDir}${path.sep}`;

  return {
    name: 'deterministic-temp-deps',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.skipDeterministicTempDeps) return null;
        const resolved = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: { skipDeterministicTempDeps: true },
        });
        if (resolved.errors.length > 0 || resolved.external || !resolved.path) {
          return resolved;
        }
        const resolvedPath = path.resolve(resolved.path);
        const matchesTemp =
          process.platform === 'win32'
            ? resolvedPath.toLowerCase().startsWith(tempPrefix.toLowerCase())
            : resolvedPath.startsWith(tempPrefix);
        if (!matchesTemp) {
          return resolved;
        }
        const relPath = path.relative(normalizedTempDir, resolvedPath).replaceAll('\\', '/');
        return {
          path: relPath,
          namespace: 'plugin-dep',
          pluginData: { realPath: resolvedPath },
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'plugin-dep' }, async (args) => {
        const realPath = args.pluginData.realPath as string;
        const ext = path.extname(realPath).toLowerCase();
        const contents = await fs.readFile(realPath);
        const loader: esbuild.Loader =
          ext === '.json'
            ? 'json'
            : ext === '.ts' || ext === '.mts' || ext === '.cts'
              ? 'ts'
              : ext === '.wasm'
                ? 'binary'
                : 'js';
        return {
          contents,
          resolveDir: path.dirname(realPath),
          loader,
        };
      });
    },
  };
}

async function buildSinglePlugin(
  pluginDir: string,
  folderName: string,
  pluginsOutDir: string,
  zipsDir: string,
  releaseBaseUrl: string,
  limits: { maxFiles: number; maxUnpackedBytes: number },
  installBundledDeps: InstallBundledDepsFn,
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
  const bundledDependencies = await readBundledDependencies(pluginDir, manifest.id);
  const pluginOutDir = path.join(pluginsOutDir, manifest.id);
  await fs.rm(pluginOutDir, { recursive: true, force: true });
  await fs.mkdir(pluginOutDir, { recursive: true });

  let depsTempDir: string | undefined;
  try {
    let nodePaths: string[] | undefined;
    if (bundledDependencies.length > 0) {
      const lockPath = path.join(pluginDir, 'package-lock.json');
      if (!(await pathExists(lockPath))) {
        throw new Error(
          `Plugin "${manifest.id}" declares bundledDependencies but is missing package-lock.json`,
        );
      }

      depsTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `mdb-deps-${manifest.id}-`));
      await fs.copyFile(path.join(pluginDir, 'package.json'), path.join(depsTempDir, 'package.json'));
      await fs.copyFile(lockPath, path.join(depsTempDir, 'package-lock.json'));

      await installBundledDeps({
        pluginId: manifest.id,
        pluginDir,
        tempDir: depsTempDir,
        bundledDependencies,
      });

      const installedNodeModules = path.join(depsTempDir, 'node_modules');
      if (!(await pathExists(installedNodeModules))) {
        throw new Error(
          `Plugin "${manifest.id}" bundledDependencies install did not produce node_modules`,
        );
      }
      nodePaths = [installedNodeModules];
    }

    const external =
      bundledDependencies.length > 0
        ? Array.from(new Set([...EXTERNAL_MODULES, ...bundledDependencies]))
        : EXTERNAL_MODULES;

    // Plugins with their own npm dependencies may bundle CommonJS code that calls
    // `require()` (e.g. for Node built-ins). esbuild's ESM output cannot do that by
    // itself, so provide a real `require`. Plugins without a package.json keep the
    // exact previous output.
    const hasOwnPackage = await pathExists(path.join(pluginDir, 'package.json'));
    const requireBanner = hasOwnPackage
      ? {
          banner: {
            js: "import { createRequire as __mdbCreateRequire } from 'node:module';\nconst require = __mdbCreateRequire(import.meta.url);",
          },
        }
      : {};

    await esbuild.build({
      ...requireBanner,
      entryPoints: [entryPath],
      outfile: path.join(pluginOutDir, 'index.js'),
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      minify: false,
      sourcemap: false,
      external,
      ...(nodePaths ? { nodePaths } : {}),
      ...(depsTempDir ? { plugins: [createDeterministicTempDepsPlugin(depsTempDir)] } : {}),
      logLevel: 'silent',
    });

    if (depsTempDir) {
      await copyPrunedNodeModules(
        path.join(depsTempDir, 'node_modules'),
        path.join(pluginOutDir, 'node_modules'),
      );
    }
  } finally {
    if (depsTempDir) {
      await fs.rm(depsTempDir, { recursive: true, force: true });
    }
  }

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
  if (filesToZip.length > limits.maxFiles) {
    throw new Error(
      `Plugin "${manifest.id}" exceeds maximum file count (${filesToZip.length} > ${limits.maxFiles})`,
    );
  }
  const unpackedBytes = filesToZip.reduce((sum, file) => sum + file.data.byteLength, 0);
  if (unpackedBytes > limits.maxUnpackedBytes) {
    throw new Error(
      `Plugin "${manifest.id}" exceeds maximum unpacked size (${unpackedBytes} > ${limits.maxUnpackedBytes} bytes)`,
    );
  }

  const zipBytes = createDeterministicZip(filesToZip);
  const zipName = `${manifest.id}-${manifest.version}.zip`;
  const zipPath = path.join(zipsDir, zipName);
  await fs.writeFile(zipPath, zipBytes);

  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  const releaseTag = `${manifest.id}-v${manifest.version}`;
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
    url: `${releaseBaseUrl}/${releaseTag}/${zipName}`,
  };

  return entry;
}

export async function buildPlugins(options: BuildOptions = {}): Promise<BuildResult> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const pluginsDir = options.pluginsDir ?? repoRoot;
  const outDir = options.outDir ?? path.join(repoRoot, 'dist');
  const pluginsOutDir = path.join(outDir, 'plugins');
  const zipsDir = path.join(outDir, 'zips');
  const rawBaseUrl =
    options.releaseBaseUrl ?? process.env.RELEASE_BASE_URL ?? DEFAULT_RELEASE_BASE_URL;
  const releaseBaseUrl = rawBaseUrl.replace(/\/+$/, '');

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
    folderNames = await discoverPluginDirs(pluginsDir);
  }

  await fs.mkdir(pluginsOutDir, { recursive: true });
  await fs.mkdir(zipsDir, { recursive: true });

  const limits = {
    maxFiles: options.maxFiles ?? MAX_FILES,
    maxUnpackedBytes: options.maxUnpackedBytes ?? MAX_UNPACKED_BYTES,
  };
  const installBundledDeps = options.installBundledDeps ?? defaultInstallBundledDeps;

  const builtEntries: StorePluginEntry[] = [];
  for (const folderName of folderNames) {
    const pluginDir = path.join(pluginsDir, folderName);
    const entry = await buildSinglePlugin(
      pluginDir,
      folderName,
      pluginsOutDir,
      zipsDir,
      releaseBaseUrl,
      limits,
      installBundledDeps,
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
