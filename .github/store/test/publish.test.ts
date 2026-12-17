import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { StoreIndex, StorePluginEntry } from '../build.ts';
import {
  extractChangelogSection,
  planPublish,
  publishIndexToMain,
  STORE_COMMIT_AUTHOR_EMAIL,
  STORE_COMMIT_AUTHOR_NAME,
  STORE_COMMIT_MESSAGE,
  type RemoteReleaseState,
} from '../publish.ts';

const execFileAsync = promisify(execFile);

function makeEntry(
  id: string,
  version: string,
  sha256: string,
  englishName = id,
): StorePluginEntry {
  return {
    id,
    version,
    apiVersion: 1,
    name: { en: englishName },
    description: { en: `${id} plugin` },
    size: 100,
    sha256,
    url: `https://example.test/releases/download/${id}-v${version}/${id}-${version}.zip`,
  };
}

function makeIndex(plugins: StorePluginEntry[]): StoreIndex {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    plugins,
  };
}

const SAMPLE_CHANGELOG = [
  '# Changelog',
  '',
  '## 1.0.1',
  '',
  '### Fixed',
  '- Fix thread auto-close.',
  '',
  '---',
  '',
  '### 修正',
  '- 修正討論串自動關閉問題。',
  '',
  '## 1.0.0',
  '',
  'Initial release.',
  '',
  '---',
  '',
  '初次發布。',
  '',
].join('\n');

describe('extractChangelogSection', () => {
  it('extracts a matching section up to the next ## heading, preserving ### subheadings', () => {
    const body = extractChangelogSection(SAMPLE_CHANGELOG, '1.0.1');
    assert.equal(
      body,
      ['### Fixed', '- Fix thread auto-close.', '', '---', '', '### 修正', '- 修正討論串自動關閉問題。'].join(
        '\n',
      ),
    );
  });

  it('extracts the last section through EOF', () => {
    const body = extractChangelogSection(SAMPLE_CHANGELOG, '1.0.0');
    assert.equal(body, ['Initial release.', '', '---', '', '初次發布。'].join('\n'));
  });

  it('handles CRLF line endings', () => {
    const crlf = SAMPLE_CHANGELOG.replace(/\n/g, '\r\n');
    const body = extractChangelogSection(crlf, '1.0.0');
    assert.equal(body, ['Initial release.', '', '---', '', '初次發布。'].join('\n'));
  });

  it('returns null when the version section is missing or empty', () => {
    assert.equal(extractChangelogSection(SAMPLE_CHANGELOG, '2.0.0'), null);
    assert.equal(extractChangelogSection(SAMPLE_CHANGELOG, '1.0'), null);
    assert.equal(extractChangelogSection('# Changelog\n\n## 1.0.1\n\n## 1.0.0\nBody\n', '1.0.1'), null);
  });

  it('returns null when file content is missing or empty', () => {
    assert.equal(extractChangelogSection(null, '1.0.0'), null);
    assert.equal(extractChangelogSection(undefined, '1.0.0'), null);
    assert.equal(extractChangelogSection('', '1.0.0'), null);
  });
});

describe('planPublish', () => {
  it('creates releases when tags are missing and attaches extracted changelog notes', () => {
    const local = makeIndex([
      makeEntry('alpha', '0.1.0', 'aaa', 'Alpha'),
      makeEntry('ticket', '1.0.1', 'bbb', 'Tickets'),
    ]);
    const remote = new Map<string, RemoteReleaseState>();
    const changelogs = new Map<string, string | null>([
      ['alpha', '# Changelog\n\n## 0.1.0\n\nFirst release.\n'],
      ['ticket', SAMPLE_CHANGELOG],
    ]);

    const plan = planPublish(local, remote, changelogs);
    assert.equal(plan.toCreate.length, 2);
    assert.deepEqual(plan.toUpload, []);
    assert.deepEqual(plan.toSkip, []);

    assert.deepEqual(plan.toCreate[0], {
      id: 'alpha',
      version: '0.1.0',
      tag: 'alpha-v0.1.0',
      title: 'Alpha 0.1.0',
      zipName: 'alpha-0.1.0.zip',
      action: 'create',
      notes: 'First release.',
    });
    assert.equal(plan.toCreate[1]!.tag, 'ticket-v1.0.1');
    assert.equal(plan.toCreate[1]!.title, 'Tickets 1.0.1');
    assert.ok(plan.toCreate[1]!.notes?.includes('Fix thread auto-close.'));
  });

  it('uploads zip when the release exists but the zip asset is missing', () => {
    const local = makeIndex([makeEntry('ticket', '1.0.1', 'bbb', 'Tickets')]);
    const remote = new Map<string, RemoteReleaseState>([
      ['ticket-v1.0.1', { exists: true, hasAsset: false }],
    ]);
    // Changelog is not needed when the release already exists
    const changelogs = new Map<string, string | null>([['ticket', null]]);

    const plan = planPublish(local, remote, changelogs);
    assert.deepEqual(plan.toCreate, []);
    assert.deepEqual(plan.toSkip, []);
    assert.deepEqual(plan.toUpload, [
      {
        id: 'ticket',
        version: '1.0.1',
        tag: 'ticket-v1.0.1',
        title: 'Tickets 1.0.1',
        zipName: 'ticket-1.0.1.zip',
        action: 'upload',
      },
    ]);
  });

  it('skips plugins whose release and asset exist with a matching sha256', () => {
    const local = makeIndex([
      makeEntry('hello', '0.1.0', 'same-hash', 'Hello'),
      makeEntry('ticket', '1.0.1', 'new-hash', 'Tickets'),
    ]);
    const remote = new Map<string, RemoteReleaseState>([
      ['hello-v0.1.0', { exists: true, hasAsset: true, assetSha256: 'same-hash' }],
      ['ticket-v1.0.1', { exists: false, hasAsset: false }],
    ]);
    const changelogs = new Map<string, string | null>([
      ['hello', null],
      ['ticket', SAMPLE_CHANGELOG],
    ]);

    const plan = planPublish(local, remote, changelogs);
    assert.deepEqual(
      plan.toSkip.map((d) => d.tag),
      ['hello-v0.1.0'],
    );
    assert.deepEqual(
      plan.toCreate.map((d) => d.tag),
      ['ticket-v1.0.1'],
    );
    assert.deepEqual(plan.toUpload, []);
  });

  it('throws when an existing release asset has a different sha256', () => {
    const local = makeIndex([makeEntry('hello', '0.1.0', 'modified-hash')]);
    const remote = new Map<string, RemoteReleaseState>([
      ['hello-v0.1.0', { exists: true, hasAsset: true, assetSha256: 'original-hash' }],
    ]);
    const changelogs = new Map<string, string | null>();

    assert.throws(() => planPublish(local, remote, changelogs), {
      message: 'plugin hello changed but version 0.1.0 was already published: bump the version',
    });
  });

  it('throws before creating anything when a plugin needing a new release lacks a changelog section', () => {
    const local = makeIndex([
      makeEntry('alpha', '0.1.0', 'aaa'),
      makeEntry('beta', '0.2.0', 'bbb'),
    ]);
    const remote = new Map<string, RemoteReleaseState>();
    const changelogs = new Map<string, string | null>([
      ['alpha', '# Changelog\n\n## 0.1.0\n\nValid.\n'],
      ['beta', '# Changelog\n\n## 0.1.0\n\nOld version only.\n'],
    ]);

    assert.throws(
      () => planPublish(local, remote, changelogs),
      /Missing or empty changelog section "## 0\.2\.0" in beta\/CHANGELOG\.md/,
    );
  });
});

describe('publishIndexToMain', () => {
  let tmpRoot: string;
  let bareOrigin: string;
  let checkoutDir: string;
  let otherCloneDir: string;
  let indexPath: string;

  const testCommitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test User',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test User',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };

  async function git(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
    const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8', env });
    return stdout.trim();
  }

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mdb-publish-main-test-'));
    bareOrigin = path.join(tmpRoot, 'origin.git');
    checkoutDir = path.join(tmpRoot, 'checkout');
    otherCloneDir = path.join(tmpRoot, 'other');
    indexPath = path.join(tmpRoot, 'dist-index.json');

    await fs.mkdir(bareOrigin, { recursive: true });
    await git(['init', '--bare', '--initial-branch=main'], bareOrigin);

    const seedDir = path.join(tmpRoot, 'seed');
    await fs.mkdir(seedDir, { recursive: true });
    await git(['init', '--initial-branch=main'], seedDir);
    await git(['config', '--local', 'core.autocrlf', 'false'], seedDir);
    await git(['remote', 'add', 'origin', bareOrigin], seedDir);
    await fs.writeFile(path.join(seedDir, 'README.md'), '# Initial\n', 'utf8');
    await git(['add', 'README.md'], seedDir);
    await git(['commit', '-m', 'Initial commit'], seedDir, testCommitEnv);
    await git(['push', '-u', 'origin', 'main'], seedDir);

    await git(['clone', '-c', 'core.autocrlf=false', bareOrigin, checkoutDir], tmpRoot);
    await git(['clone', '-c', 'core.autocrlf=false', bareOrigin, otherCloneDir], tmpRoot);
  });

  after(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('commits index.json to main, skips unchanged runs, and rebases on push rejection', async () => {
    const v1 = `${JSON.stringify(makeIndex([makeEntry('alpha', '1.0.0', 'aaa')]), null, 2)}\n`;
    await fs.writeFile(indexPath, v1, 'utf8');

    // Leave an unrelated untracked file to verify only index.json is committed
    await fs.writeFile(path.join(checkoutDir, 'scratch.tmp'), 'ignore me\n', 'utf8');

    const pushedFirst = await publishIndexToMain({ repoRoot: checkoutDir, indexPath });
    assert.equal(pushedFirst, true);

    const committedFiles = (
      await git(['diff-tree', '--no-commit-id', '--name-only', '-r', 'refs/heads/main'], bareOrigin)
    )
      .split(/\r?\n/)
      .filter(Boolean);
    assert.deepEqual(committedFiles, ['index.json']);

    const meta = await git(
      ['log', '-1', '--format=%an|%ae|%cn|%ce|%s', 'refs/heads/main'],
      bareOrigin,
    );
    assert.equal(
      meta,
      `${STORE_COMMIT_AUTHOR_NAME}|${STORE_COMMIT_AUTHOR_EMAIL}|${STORE_COMMIT_AUTHOR_NAME}|${STORE_COMMIT_AUTHOR_EMAIL}|${STORE_COMMIT_MESSAGE}`,
    );
    assert.equal(await git(['show', 'refs/heads/main:index.json'], bareOrigin), v1.trimEnd());

    const firstSha = await git(['rev-parse', 'refs/heads/main'], bareOrigin);

    // Re-running with identical index.json should not commit or push
    const pushedSecond = await publishIndexToMain({ repoRoot: checkoutDir, indexPath });
    assert.equal(pushedSecond, false);
    assert.equal(await git(['rev-parse', 'refs/heads/main'], bareOrigin), firstSha);

    // Simulate a concurrent push to main from another clone before our next index update
    await git(['pull', '--ff-only', 'origin', 'main'], otherCloneDir);
    await fs.writeFile(path.join(otherCloneDir, 'README.md'), '# Updated concurrently\n', 'utf8');
    await git(['add', 'README.md'], otherCloneDir);
    await git(['commit', '-m', 'Concurrent docs update'], otherCloneDir, testCommitEnv);
    await git(['push', 'origin', 'main'], otherCloneDir);
    const concurrentSha = await git(['rev-parse', 'refs/heads/main'], bareOrigin);

    // Updating index.json in the stale checkout should reject, rebase onto origin/main, and succeed
    const v2 = `${JSON.stringify(makeIndex([makeEntry('alpha', '1.0.1', 'bbb')]), null, 2)}\n`;
    await fs.writeFile(indexPath, v2, 'utf8');

    const pushedThird = await publishIndexToMain({ repoRoot: checkoutDir, indexPath });
    assert.equal(pushedThird, true);

    const finalSha = await git(['rev-parse', 'refs/heads/main'], bareOrigin);
    assert.notEqual(finalSha, concurrentSha);
    assert.equal(await git(['rev-parse', 'refs/heads/main^'], bareOrigin), concurrentSha);
    assert.equal(await git(['show', 'refs/heads/main:index.json'], bareOrigin), v2.trimEnd());
    assert.equal(
      await git(['show', 'refs/heads/main:README.md'], bareOrigin),
      '# Updated concurrently',
    );
  });
});
