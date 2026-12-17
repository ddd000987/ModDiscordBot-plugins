import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { StoreIndex, StorePluginEntry } from './build.ts';

const execFileAsync = promisify(execFile);

export const MAIN_BRANCH = 'main';
export const MAX_PUSH_ATTEMPTS = 3;
export const STORE_COMMIT_AUTHOR_NAME = 'github-actions[bot]';
export const STORE_COMMIT_AUTHOR_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';
export const STORE_COMMIT_MESSAGE = 'Update store index';

export const LEGACY_STORE_RELEASE_TAG = 'store';
export const LEGACY_STORE_RELEASE_TITLE = 'Plugin store';
export const LEGACY_STORE_RELEASE_NOTES =
  'ModDiscordBot plugin store release. Contains `index.json` and packaged plugin `.zip` archives.';

export type PublishAction = 'create' | 'upload' | 'skip';

export interface RemoteReleaseState {
  exists: boolean;
  hasAsset: boolean;
  assetSha256?: string;
}

export interface PublishDecision {
  id: string;
  version: string;
  tag: string;
  title: string;
  zipName: string;
  action: PublishAction;
  notes?: string;
}

export interface PublishPlan {
  decisions: PublishDecision[];
  toCreate: PublishDecision[];
  toUpload: PublishDecision[];
  toSkip: PublishDecision[];
}

export function releaseTag(plugin: Pick<StorePluginEntry, 'id' | 'version'>): string {
  return `${plugin.id}-v${plugin.version}`;
}

export function releaseTitle(plugin: Pick<StorePluginEntry, 'name' | 'version'>): string {
  return `${plugin.name.en} ${plugin.version}`;
}

export function zipAssetName(plugin: Pick<StorePluginEntry, 'id' | 'version'>): string {
  return `${plugin.id}-${plugin.version}.zip`;
}

/**
 * Extract the trimmed markdown body of a `## <version>` section from a plugin's CHANGELOG.md,
 * stopping at the next `## ` heading or EOF. Returns `null` if the content is missing or the
 * section is missing/empty.
 */
export function extractChangelogSection(
  markdown: string | null | undefined,
  version: string,
): string | null {
  if (!markdown) {
    return null;
  }

  const lines = markdown.split(/\r?\n/);
  const heading = `## ${version}`;
  let startIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trimEnd() === heading) {
      startIndex = i + 1;
      break;
    }
  }

  if (startIndex === -1) {
    return null;
  }

  const bodyLines: string[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('## ')) {
      break;
    }
    bodyLines.push(line);
  }

  const body = bodyLines.join('\n').trim();
  return body.length > 0 ? body : null;
}

/**
 * Pure decision logic for publishing per-version GitHub Releases for built plugins.
 *
 * - Release tag missing -> create release with changelog notes and upload zip.
 * - Release exists, zip asset missing -> upload zip (recovers from a half-finished run).
 * - Release exists with asset -> compare remote asset sha256 with local build:
 *   equal -> skip; different -> throw requiring a version bump.
 *
 * All plugins are validated before returning so callers never create partial releases on error.
 */
export function planPublish(
  localIndex: StoreIndex,
  remoteReleases: ReadonlyMap<string, RemoteReleaseState>,
  changelogs: ReadonlyMap<string, string | null>,
): PublishPlan {
  const decisions: PublishDecision[] = [];
  const toCreate: PublishDecision[] = [];
  const toUpload: PublishDecision[] = [];
  const toSkip: PublishDecision[] = [];

  for (const plugin of localIndex.plugins) {
    const tag = releaseTag(plugin);
    const title = releaseTitle(plugin);
    const zipName = zipAssetName(plugin);
    const remote = remoteReleases.get(tag);

    if (!remote || !remote.exists) {
      const notes = extractChangelogSection(changelogs.get(plugin.id), plugin.version);
      if (!notes) {
        throw new Error(
          `Missing or empty changelog section "## ${plugin.version}" in ${plugin.id}/CHANGELOG.md`,
        );
      }
      const decision: PublishDecision = {
        id: plugin.id,
        version: plugin.version,
        tag,
        title,
        zipName,
        action: 'create',
        notes,
      };
      decisions.push(decision);
      toCreate.push(decision);
    } else if (!remote.hasAsset) {
      const decision: PublishDecision = {
        id: plugin.id,
        version: plugin.version,
        tag,
        title,
        zipName,
        action: 'upload',
      };
      decisions.push(decision);
      toUpload.push(decision);
    } else if (remote.assetSha256 === plugin.sha256) {
      const decision: PublishDecision = {
        id: plugin.id,
        version: plugin.version,
        tag,
        title,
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
  }

  return { decisions, toCreate, toUpload, toSkip };
}

interface ExecError extends Error {
  stderr?: string;
  stdout?: string;
  code?: number | string;
}

async function runGh(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('gh', args, { encoding: 'utf8' });
}

async function runGit(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, { cwd, encoding: 'utf8', env });
}

function isReleaseNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const execErr = err as ExecError;
  const combined = `${execErr.message ?? ''}\n${execErr.stderr ?? ''}`.toLowerCase();
  return combined.includes('release not found') || combined.includes('not found');
}

async function inspectRemoteRelease(tag: string, zipName: string): Promise<RemoteReleaseState> {
  let assetNames: string[];
  try {
    const { stdout } = await runGh(['release', 'view', tag, '--json', 'assets']);
    const parsed = JSON.parse(stdout) as { assets?: Array<{ name: string }> };
    assetNames = (parsed.assets ?? []).map((a) => a.name);
  } catch (err) {
    if (isReleaseNotFoundError(err)) {
      return { exists: false, hasAsset: false };
    }
    throw err;
  }

  if (!assetNames.includes(zipName)) {
    return { exists: true, hasAsset: false };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moddiscordbot-asset-'));
  try {
    await runGh([
      'release',
      'download',
      tag,
      '--pattern',
      zipName,
      '--dir',
      tmpDir,
      '--clobber',
    ]);
    const bytes = await fs.readFile(path.join(tmpDir, zipName));
    const assetSha256 = createHash('sha256').update(bytes).digest('hex');
    return { exists: true, hasAsset: true, assetSha256 };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function readChangelog(pluginsDir: string, pluginId: string): Promise<string | null> {
  const changelogPath = path.join(pluginsDir, pluginId, 'CHANGELOG.md');
  try {
    return await fs.readFile(changelogPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

async function resolveTargetCommit(repoRoot: string): Promise<string> {
  // The workflow checks out the latest main, which may be newer than GITHUB_SHA.
  const { stdout } = await runGit(['rev-parse', 'HEAD'], repoRoot);
  return stdout.trim();
}

async function createPluginRelease(
  decision: PublishDecision,
  zipPath: string,
  targetCommit: string,
): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moddiscordbot-notes-'));
  try {
    const notesPath = path.join(tmpDir, 'notes.md');
    await fs.writeFile(notesPath, decision.notes ?? '', 'utf8');
    await runGh([
      'release',
      'create',
      decision.tag,
      zipPath,
      '--title',
      decision.title,
      '--notes-file',
      notesPath,
      '--latest=false',
      '--target',
      targetCommit,
    ]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function isNonFastForwardError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const execErr = err as ExecError;
  const combined = `${execErr.message ?? ''}\n${execErr.stderr ?? ''}`.toLowerCase();
  return (
    combined.includes('non-fast-forward') ||
    combined.includes('fetch first') ||
    combined.includes('[rejected]') ||
    combined.includes('cannot lock ref')
  );
}

async function hasStagedIndexDiff(repoRoot: string): Promise<boolean> {
  try {
    await runGit(['diff', '--cached', '--quiet', '--', 'index.json'], repoRoot);
    return false;
  } catch (err) {
    const execErr = err as ExecError;
    if (execErr.code === 1) {
      return true;
    }
    throw err;
  }
}

export interface PublishIndexToMainOptions {
  repoRoot: string;
  indexPath: string;
  branch?: string;
  maxAttempts?: number;
}

/**
 * Copy `dist/index.json` to `index.json` at repo root, commit only that file if changed vs HEAD,
 * and push to `origin` (`HEAD:<branch>`). Retries with `git pull --rebase origin <branch>` on
 * non-fast-forward rejection. Returns `true` if a new commit was pushed.
 */
export async function publishIndexToMain(options: PublishIndexToMainOptions): Promise<boolean> {
  const branch = options.branch ?? MAIN_BRANCH;
  const maxAttempts = options.maxAttempts ?? MAX_PUSH_ATTEMPTS;
  const rootIndexPath = path.join(options.repoRoot, 'index.json');

  await fs.copyFile(options.indexPath, rootIndexPath);
  await runGit(['add', '--', 'index.json'], options.repoRoot);

  if (!(await hasStagedIndexDiff(options.repoRoot))) {
    console.log(`Root index.json unchanged on "${branch}"; skipping commit and push`);
    return false;
  }

  const commitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: STORE_COMMIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: STORE_COMMIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: STORE_COMMIT_AUTHOR_NAME,
    GIT_COMMITTER_EMAIL: STORE_COMMIT_AUTHOR_EMAIL,
  };
  await runGit(
    ['commit', '--only', '-m', STORE_COMMIT_MESSAGE, '--', 'index.json'],
    options.repoRoot,
    commitEnv,
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await runGit(['push', 'origin', `HEAD:${branch}`], options.repoRoot);
      console.log(`Pushed updated index.json to "${branch}"`);
      return true;
    } catch (err) {
      if (!isNonFastForwardError(err)) {
        throw err;
      }
      if (attempt >= maxAttempts) {
        const execErr = err as ExecError;
        const detail = (execErr.stderr || execErr.message || String(err)).trim();
        throw new Error(
          `Failed to push index.json to "${branch}" after ${maxAttempts} attempts: ${detail}`,
        );
      }
      console.log(
        `Push to "${branch}" rejected (attempt ${attempt}/${maxAttempts}); rebasing onto origin/${branch}...`,
      );
      // Rebasing rewrites the index commit, so it needs a committer identity too.
      await runGit(['pull', '--rebase', 'origin', branch], options.repoRoot, commitEnv);
    }
  }

  return false;
}

async function ensureLegacyStoreRelease(): Promise<void> {
  try {
    await runGh(['release', 'view', LEGACY_STORE_RELEASE_TAG, '--json', 'tagName']);
  } catch (err) {
    if (!isReleaseNotFoundError(err)) {
      throw err;
    }
    console.log(`Release "${LEGACY_STORE_RELEASE_TAG}" not found; creating it...`);
    await runGh([
      'release',
      'create',
      LEGACY_STORE_RELEASE_TAG,
      '--title',
      LEGACY_STORE_RELEASE_TITLE,
      '--notes',
      LEGACY_STORE_RELEASE_NOTES,
    ]);
  }
}

export async function publishStore(distDir?: string): Promise<PublishPlan> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const resolvedDist = distDir ?? path.join(repoRoot, 'dist');
  const pluginsDir = repoRoot;
  const indexPath = path.join(resolvedDist, 'index.json');
  const zipsDir = path.join(resolvedDist, 'zips');

  const localIndex = JSON.parse(await fs.readFile(indexPath, 'utf8')) as StoreIndex;

  const remoteReleases = new Map<string, RemoteReleaseState>();
  const changelogs = new Map<string, string | null>();
  for (const plugin of localIndex.plugins) {
    const tag = releaseTag(plugin);
    const zipName = zipAssetName(plugin);
    remoteReleases.set(tag, await inspectRemoteRelease(tag, zipName));
    changelogs.set(plugin.id, await readChangelog(pluginsDir, plugin.id));
  }

  const plan = planPublish(localIndex, remoteReleases, changelogs);

  const targetCommit = plan.toCreate.length > 0 ? await resolveTargetCommit(repoRoot) : '';

  for (const item of plan.toSkip) {
    console.log(`Skipping ${item.tag} (${item.zipName} unchanged)`);
  }

  for (const item of plan.toCreate) {
    const zipPath = path.join(zipsDir, item.zipName);
    console.log(`Creating release ${item.tag} (${item.title}) with ${item.zipName}...`);
    await createPluginRelease(item, zipPath, targetCommit);
  }

  for (const item of plan.toUpload) {
    const zipPath = path.join(zipsDir, item.zipName);
    console.log(`Uploading missing asset ${item.zipName} to release ${item.tag}...`);
    await runGh(['release', 'upload', item.tag, zipPath]);
  }

  // Only publish index.json after every plugin release/asset succeeded
  await publishIndexToMain({ repoRoot, indexPath });

  await ensureLegacyStoreRelease();
  console.log(`Uploading index.json to legacy "${LEGACY_STORE_RELEASE_TAG}" release...`);
  await runGh(['release', 'upload', LEGACY_STORE_RELEASE_TAG, indexPath, '--clobber']);

  return plan;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const plan = await publishStore();
    console.log(
      `Published store: ${plan.toCreate.length} created, ${plan.toUpload.length} uploaded, ${plan.toSkip.length} skipped`,
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
