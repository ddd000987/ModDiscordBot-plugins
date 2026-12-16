import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { StoreIndex, StorePluginEntry } from './build.ts';

const execFileAsync = promisify(execFile);

export const RELEASE_TAG = 'store';
export const RELEASE_TITLE = 'Plugin store';
export const RELEASE_NOTES =
  'ModDiscordBot plugin store release. Contains `index.json` and packaged plugin `.zip` archives.';

export interface PublishDecision {
  id: string;
  version: string;
  zipName: string;
  action: 'upload' | 'skip';
}

export interface PublishPlan {
  decisions: PublishDecision[];
  toUpload: PublishDecision[];
  toSkip: PublishDecision[];
}

export function zipAssetName(plugin: Pick<StorePluginEntry, 'id' | 'version'>): string {
  return `${plugin.id}-${plugin.version}.zip`;
}

/**
 * Pure decision logic for publishing built plugin zips to the GitHub `store` release.
 *
 * - If `<id>-<version>.zip` is not yet an asset on the release, schedule it for upload.
 * - If it already exists and its sha256 matches the current live `index.json`, skip it.
 * - If it already exists and its sha256 differs (or cannot be verified in live `index.json`),
 *   throw an error requiring a version bump.
 */
export function planPublish(
  localIndex: StoreIndex,
  existingAssets: Iterable<string>,
  liveIndex: StoreIndex | null,
): PublishPlan {
  const assetSet = new Set(existingAssets);
  const liveByZip = new Map<string, StorePluginEntry>();
  if (liveIndex) {
    for (const entry of liveIndex.plugins) {
      liveByZip.set(zipAssetName(entry), entry);
    }
  }

  const decisions: PublishDecision[] = [];
  const toUpload: PublishDecision[] = [];
  const toSkip: PublishDecision[] = [];

  for (const plugin of localIndex.plugins) {
    const zipName = zipAssetName(plugin);
    if (assetSet.has(zipName)) {
      const liveEntry = liveByZip.get(zipName);
      if (liveEntry && liveEntry.sha256 === plugin.sha256) {
        const decision: PublishDecision = {
          id: plugin.id,
          version: plugin.version,
          zipName,
          action: 'skip',
        };
        decisions.push(decision);
        toSkip.push(decision);
      } else {
        throw new Error(
          `plugin ${plugin.id} changed but version ${plugin.version} was already published: bump the version`,
        );
      }
    } else {
      const decision: PublishDecision = {
        id: plugin.id,
        version: plugin.version,
        zipName,
        action: 'upload',
      };
      decisions.push(decision);
      toUpload.push(decision);
    }
  }

  return { decisions, toUpload, toSkip };
}

interface ExecError extends Error {
  stderr?: string;
  stdout?: string;
  code?: number | string;
}

async function runGh(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('gh', args, { encoding: 'utf8' });
}

function isReleaseNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const execErr = err as ExecError;
  const combined = `${execErr.message ?? ''}\n${execErr.stderr ?? ''}`.toLowerCase();
  return combined.includes('release not found') || combined.includes('not found');
}

async function ensureStoreReleaseAndListAssets(): Promise<string[]> {
  try {
    const { stdout } = await runGh(['release', 'view', RELEASE_TAG, '--json', 'assets']);
    const parsed = JSON.parse(stdout) as { assets?: Array<{ name: string }> };
    return (parsed.assets ?? []).map((a) => a.name);
  } catch (err) {
    if (!isReleaseNotFoundError(err)) {
      throw err;
    }
    console.log(`Release "${RELEASE_TAG}" not found; creating it...`);
    await runGh([
      'release',
      'create',
      RELEASE_TAG,
      '--title',
      RELEASE_TITLE,
      '--notes',
      RELEASE_NOTES,
    ]);
    return [];
  }
}

async function downloadLiveIndex(): Promise<StoreIndex> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moddiscordbot-store-'));
  try {
    await runGh([
      'release',
      'download',
      RELEASE_TAG,
      '--pattern',
      'index.json',
      '--dir',
      tmpDir,
      '--clobber',
    ]);
    const text = await fs.readFile(path.join(tmpDir, 'index.json'), 'utf8');
    return JSON.parse(text) as StoreIndex;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function publishStore(distDir?: string): Promise<PublishPlan> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const resolvedDist = distDir ?? path.join(repoRoot, 'dist');
  const indexPath = path.join(resolvedDist, 'index.json');
  const zipsDir = path.join(resolvedDist, 'zips');

  const localIndex = JSON.parse(await fs.readFile(indexPath, 'utf8')) as StoreIndex;
  const existingAssets = await ensureStoreReleaseAndListAssets();
  const liveIndex = existingAssets.includes('index.json') ? await downloadLiveIndex() : null;

  const plan = planPublish(localIndex, existingAssets, liveIndex);

  for (const item of plan.toSkip) {
    console.log(`Skipping ${item.zipName} (unchanged)`);
  }

  for (const item of plan.toUpload) {
    const zipPath = path.join(zipsDir, item.zipName);
    console.log(`Uploading ${item.zipName}...`);
    await runGh(['release', 'upload', RELEASE_TAG, zipPath]);
  }

  console.log('Uploading index.json...');
  await runGh(['release', 'upload', RELEASE_TAG, indexPath, '--clobber']);

  return plan;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const plan = await publishStore();
    console.log(
      `Published store: ${plan.toUpload.length} uploaded, ${plan.toSkip.length} skipped`,
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
