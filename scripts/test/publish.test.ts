import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoreIndex, StorePluginEntry } from '../build.ts';
import { planPublish } from '../publish.ts';

function makeEntry(id: string, version: string, sha256: string): StorePluginEntry {
  return {
    id,
    version,
    apiVersion: 1,
    name: { en: id },
    description: { en: `${id} plugin` },
    size: 100,
    sha256,
    url: `https://example.test/store/${id}-${version}.zip`,
  };
}

function makeIndex(plugins: StorePluginEntry[]): StoreIndex {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    plugins,
  };
}

describe('planPublish', () => {
  it('uploads all plugins when the release has no assets yet', () => {
    const local = makeIndex([
      makeEntry('alpha', '0.1.0', 'aaa'),
      makeEntry('beta', '0.1.0', 'bbb'),
    ]);

    const plan = planPublish(local, [], null);
    assert.deepEqual(
      plan.toUpload.map((d) => d.zipName),
      ['alpha-0.1.0.zip', 'beta-0.1.0.zip'],
    );
    assert.deepEqual(plan.toSkip, []);
  });

  it('skips unchanged plugins whose zip exists and sha256 matches live index.json', () => {
    const local = makeIndex([
      makeEntry('hello', '0.1.0', 'same-hash'),
      makeEntry('ticket', '0.2.0', 'new-hash'),
    ]);
    const live = makeIndex([
      makeEntry('hello', '0.1.0', 'same-hash'),
      makeEntry('ticket', '0.1.0', 'old-hash'),
    ]);
    const existingAssets = ['index.json', 'hello-0.1.0.zip', 'ticket-0.1.0.zip'];

    const plan = planPublish(local, existingAssets, live);
    assert.deepEqual(
      plan.toSkip.map((d) => d.zipName),
      ['hello-0.1.0.zip'],
    );
    assert.deepEqual(
      plan.toUpload.map((d) => d.zipName),
      ['ticket-0.2.0.zip'],
    );
  });

  it('fails when an existing version changed its sha256', () => {
    const local = makeIndex([makeEntry('hello', '0.1.0', 'modified-hash')]);
    const live = makeIndex([makeEntry('hello', '0.1.0', 'original-hash')]);
    const existingAssets = ['index.json', 'hello-0.1.0.zip'];

    assert.throws(
      () => planPublish(local, existingAssets, live),
      {
        message: 'plugin hello changed but version 0.1.0 was already published: bump the version',
      },
    );
  });

  it('fails when reusing an older published version zip no longer in live index.json', () => {
    const local = makeIndex([makeEntry('hello', '0.1.0', 'old-or-new-hash')]);
    const live = makeIndex([makeEntry('hello', '0.2.0', 'newer-hash')]);
    const existingAssets = ['index.json', 'hello-0.1.0.zip', 'hello-0.2.0.zip'];

    assert.throws(
      () => planPublish(local, existingAssets, live),
      {
        message: 'plugin hello changed but version 0.1.0 was already published: bump the version',
      },
    );
  });
});
