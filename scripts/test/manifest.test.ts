import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateManifest } from '../manifest.ts';

function validRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sample-plugin',
    version: '1.2.3',
    apiVersion: 1,
    name: { en: 'Sample Plugin', 'zh-TW': '範例插件' },
    description: { en: 'A sample plugin.' },
    author: 'Tester',
    intents: ['Guilds'],
    permissions: ['SendMessages'],
    dependencies: { other: '^1.0.0' },
    ...overrides,
  };
}

describe('validateManifest', () => {
  it('accepts a valid manifest and defaults main to index.js', () => {
    const manifest = validateManifest(validRaw(), 'sample-plugin');
    assert.equal(manifest.id, 'sample-plugin');
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.apiVersion, 1);
    assert.equal(manifest.main, 'index.js');
    assert.deepEqual(manifest.intents, ['Guilds']);
    assert.deepEqual(manifest.permissions, ['SendMessages']);
    assert.deepEqual(manifest.dependencies, { other: '^1.0.0' });
  });

  it('rejects non-object manifest', () => {
    assert.throws(() => validateManifest(null, 'sample-plugin'), /JSON object/);
    assert.throws(() => validateManifest([], 'sample-plugin'), /JSON object/);
  });

  it('rejects invalid id format or folder mismatch', () => {
    assert.throws(() => validateManifest(validRaw({ id: 'Bad_Id' }), 'Bad_Id'), /"id"/);
    assert.throws(() => validateManifest(validRaw({ id: '-bad' }), '-bad'), /"id"/);
    assert.throws(() => validateManifest(validRaw({ id: 'other' }), 'sample-plugin'), /folder name/);
  });

  it('rejects invalid semver version', () => {
    assert.throws(() => validateManifest(validRaw({ version: '1.2' }), 'sample-plugin'), /semver/);
    assert.throws(
      () => validateManifest(validRaw({ version: '01.2.3' }), 'sample-plugin'),
      /semver/,
    );
    assert.throws(
      () => validateManifest(validRaw({ version: '1.2.3-beta.1' }), 'sample-plugin'),
      /semver/,
    );
  });

  it('rejects mismatched apiVersion', () => {
    assert.throws(
      () => validateManifest(validRaw({ apiVersion: 2 }), 'sample-plugin'),
      /apiVersion/,
    );
    assert.throws(
      () => validateManifest(validRaw({ apiVersion: '1' }), 'sample-plugin'),
      /apiVersion/,
    );
  });

  it('rejects missing or invalid localized fields', () => {
    assert.throws(
      () => validateManifest(validRaw({ name: { 'zh-TW': '只有中文' } }), 'sample-plugin'),
      /name\.en/,
    );
    assert.throws(
      () => validateManifest(validRaw({ description: { en: '   ' } }), 'sample-plugin'),
      /description\.en/,
    );
    assert.throws(
      () => validateManifest(validRaw({ name: { en: 'Ok', 'zh-TW': 123 } }), 'sample-plugin'),
      /name\.zh-TW/,
    );
  });

  it('rejects unsafe main paths', () => {
    assert.throws(() => validateManifest(validRaw({ main: '../escape.js' }), 'sample-plugin'), /inside/);
    assert.throws(() => validateManifest(validRaw({ main: '/abs.js' }), 'sample-plugin'), /relative/);
    assert.throws(() => validateManifest(validRaw({ main: '' }), 'sample-plugin'), /non-empty/);
  });

  it('rejects invalid optional fields', () => {
    assert.throws(() => validateManifest(validRaw({ author: 42 }), 'sample-plugin'), /author/);
    assert.throws(() => validateManifest(validRaw({ intents: [1] }), 'sample-plugin'), /intents/);
    assert.throws(
      () => validateManifest(validRaw({ permissions: 'SendMessages' }), 'sample-plugin'),
      /permissions/,
    );
    assert.throws(
      () => validateManifest(validRaw({ dependencies: { a: 1 } }), 'sample-plugin'),
      /dependencies\.a/,
    );
  });
});
