import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { unzipSync } from 'fflate';
import { buildPlugins, parseBuildArgs } from '../build.ts';

async function createTempPlugin(
  pluginsDir: string,
  id: string,
  opts: {
    version?: string;
    main?: string;
    readme?: string;
    withLang?: boolean;
    source?: string;
  } = {},
): Promise<void> {
  const dir = path.join(pluginsDir, id);
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });

  const manifest: Record<string, unknown> = {
    id,
    version: opts.version ?? '0.1.0',
    apiVersion: 1,
    name: { en: `Plugin ${id}` },
    description: { en: `Description for ${id}` },
    author: 'Test Author',
    intents: ['Guilds'],
    permissions: ['SendMessages'],
  };
  if (opts.main !== undefined) {
    manifest.main = opts.main;
  }
  await fs.writeFile(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');

  if (opts.withLang) {
    await fs.mkdir(path.join(dir, 'lang'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'lang', 'en.json'),
      JSON.stringify({ msg: 'Hello from lang' }),
      'utf8',
    );
  }

  const source =
    opts.source ??
    (opts.withLang
      ? [
          "import { createTranslator, definePlugin } from '@moddiscordbot/sdk';",
          "import en from '../lang/en.json' with { type: 'json' };",
          'const t = createTranslator({ en });',
          `export default definePlugin({ name: '${id}', apply() { return t('en', 'msg'); } });`,
        ].join('\n')
      : [
          "import { definePlugin } from '@moddiscordbot/sdk';",
          `export default definePlugin({ name: '${id}', apply() {} });`,
        ].join('\n'));

  await fs.writeFile(path.join(dir, 'src', 'index.ts'), source, 'utf8');

  if (opts.readme !== undefined) {
    await fs.writeFile(path.join(dir, 'README.md'), opts.readme, 'utf8');
  }
}

describe('buildPlugins', () => {
  let tmpRoot: string;
  let pluginsDir: string;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mdb-build-test-'));
    pluginsDir = path.join(tmpRoot, 'plugins');
    await fs.mkdir(pluginsDir, { recursive: true });
    await createTempPlugin(pluginsDir, 'zeta', {
      version: '0.2.0',
      main: 'src/index.ts',
      readme: '# Zeta\n',
      withLang: true,
    });
    await createTempPlugin(pluginsDir, 'alpha', {
      version: '1.0.0',
    });
    // Non-plugin directories that discovery must ignore
    await fs.mkdir(path.join(pluginsDir, '.github', 'store'), { recursive: true });
    await fs.mkdir(path.join(pluginsDir, 'node_modules', 'fake'), { recursive: true });
    await fs.writeFile(
      path.join(pluginsDir, 'node_modules', 'plugin.json'),
      JSON.stringify({ id: 'node_modules' }),
      'utf8',
    );
    await fs.mkdir(path.join(pluginsDir, 'dist'), { recursive: true });
    await fs.writeFile(
      path.join(pluginsDir, 'dist', 'plugin.json'),
      JSON.stringify({ id: 'dist' }),
      'utf8',
    );
    await fs.mkdir(path.join(pluginsDir, 'docs'), { recursive: true });
    await fs.writeFile(path.join(pluginsDir, 'docs', 'README.md'), '# Docs\n', 'utf8');
  });

  after(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('builds plugins, sorts index.json by id, forces main to index.js, and zips root entries', async () => {
    const outDir = path.join(tmpRoot, 'out-1');
    const result = await buildPlugins({
      pluginsDir,
      outDir,
      releaseBaseUrl: 'https://example.test/releases/download/',
      generatedAt: '2026-01-01T00:00:00.000Z',
    });

    assert.equal(result.index.schemaVersion, 1);
    assert.equal(result.index.generatedAt, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(
      result.index.plugins.map((p) => p.id),
      ['alpha', 'zeta'],
    );

    const alpha = result.index.plugins[0]!;
    assert.equal(alpha.url, 'https://example.test/releases/download/alpha-v1.0.0/alpha-1.0.0.zip');

    const zeta = result.index.plugins[1]!;
    assert.equal(zeta.version, '0.2.0');
    assert.equal(zeta.url, 'https://example.test/releases/download/zeta-v0.2.0/zeta-0.2.0.zip');
    assert.match(zeta.sha256, /^[0-9a-f]{64}$/);

    // Verify zip hash, size, and root-level contents (no wrapping folder)
    const zipBytes = await fs.readFile(path.join(outDir, 'zips', 'zeta-0.2.0.zip'));
    assert.equal(zipBytes.byteLength, zeta.size);
    assert.equal(createHash('sha256').update(zipBytes).digest('hex'), zeta.sha256);

    const unzipped = unzipSync(zipBytes);
    assert.deepEqual(Object.keys(unzipped).sort(), ['README.md', 'index.js', 'plugin.json']);

    // Verify main forced to index.js in built plugin.json
    const builtManifest = JSON.parse(new TextDecoder().decode(unzipped['plugin.json'])) as {
      main: string;
    };
    assert.equal(builtManifest.main, 'index.js');

    // Verify lang json is bundled in and sdk stays external
    const builtCode = new TextDecoder().decode(unzipped['index.js']);
    assert.ok(builtCode.includes('Hello from lang'));
    assert.ok(builtCode.includes('@moddiscordbot/sdk'));
  });

  it('produces deterministic zip bytes and sha256 across repeated builds', async () => {
    const outA = path.join(tmpRoot, 'out-det-a');
    const outB = path.join(tmpRoot, 'out-det-b');

    const resA = await buildPlugins({ pluginsDir, outDir: outA });
    const resB = await buildPlugins({ pluginsDir, outDir: outB });

    assert.equal(resA.index.plugins.length, resB.index.plugins.length);
    for (let i = 0; i < resA.index.plugins.length; i++) {
      assert.equal(resA.index.plugins[i]!.sha256, resB.index.plugins[i]!.sha256);
      assert.equal(resA.index.plugins[i]!.size, resB.index.plugins[i]!.size);
    }

    const zipA = await fs.readFile(path.join(outA, 'zips', 'zeta-0.2.0.zip'));
    const zipB = await fs.readFile(path.join(outB, 'zips', 'zeta-0.2.0.zip'));
    assert.ok(zipA.equals(zipB));
  });

  it('supports --only to build a single plugin', async () => {
    const outOnly = path.join(tmpRoot, 'out-only');
    const result = await buildPlugins({ pluginsDir, outDir: outOnly, only: 'alpha' });
    assert.deepEqual(
      result.index.plugins.map((p) => p.id),
      ['alpha'],
    );
  });

  it('fails with a clear error when a plugin manifest is invalid', async () => {
    const badPluginsDir = path.join(tmpRoot, 'bad-plugins');
    const badDir = path.join(badPluginsDir, 'broken');
    await fs.mkdir(path.join(badDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(badDir, 'plugin.json'),
      JSON.stringify({ id: 'wrong-id', version: '0.1.0', apiVersion: 1 }),
      'utf8',
    );
    await fs.writeFile(path.join(badDir, 'src', 'index.ts'), 'export default {};\n', 'utf8');

    await assert.rejects(
      () => buildPlugins({ pluginsDir: badPluginsDir, outDir: path.join(tmpRoot, 'bad-out') }),
      /broken.*manifest validation failed/i,
    );
  });

  it('ships pruned node_modules for bundledDependencies, keeps them external, and bundles other deps', async () => {
    const bundledPluginsDir = path.join(tmpRoot, 'bundled-plugins');
    await fs.mkdir(bundledPluginsDir, { recursive: true });
    await createTempPlugin(bundledPluginsDir, 'with-deps', {
      version: '1.0.0',
      source: [
        "import { definePlugin } from '@moddiscordbot/sdk';",
        "import { helperValue } from 'inlined-helper';",
        "import { extValue } from 'shipped-runtime';",
        "export default definePlugin({ name: 'with-deps', apply() { return helperValue + extValue; } });",
      ].join('\n'),
    });

    const pluginDir = path.join(bundledPluginsDir, 'with-deps');
    await fs.writeFile(
      path.join(pluginDir, 'package.json'),
      JSON.stringify(
        {
          name: 'with-deps',
          private: true,
          dependencies: {
            'inlined-helper': '1.0.0',
            'shipped-runtime': '1.0.0',
          },
          bundledDependencies: ['shipped-runtime'],
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.writeFile(
      path.join(pluginDir, 'package-lock.json'),
      JSON.stringify({ name: 'with-deps', lockfileVersion: 3 }, null, 2),
      'utf8',
    );

    const stubInstall = async ({ tempDir }: { tempDir: string }) => {
      const nm = path.join(tempDir, 'node_modules');
      await fs.mkdir(path.join(nm, '.bin'), { recursive: true });
      await fs.writeFile(path.join(nm, '.bin', 'cli'), '#!/usr/bin/env node\n', 'utf8');
      await fs.writeFile(path.join(nm, '.package-lock.json'), '{}', 'utf8');

      const inlinedDir = path.join(nm, 'inlined-helper');
      await fs.mkdir(inlinedDir, { recursive: true });
      await fs.writeFile(
        path.join(inlinedDir, 'package.json'),
        JSON.stringify({ name: 'inlined-helper', main: 'index.js' }),
        'utf8',
      );
      await fs.writeFile(
        path.join(inlinedDir, 'index.js'),
        'exports.helperValue = "INLINED_OK";\n',
        'utf8',
      );

      const shippedDir = path.join(nm, 'shipped-runtime');
      await fs.mkdir(shippedDir, { recursive: true });
      await fs.writeFile(
        path.join(shippedDir, 'package.json'),
        JSON.stringify({ name: 'shipped-runtime', main: 'index.js' }),
        'utf8',
      );
      await fs.writeFile(
        path.join(shippedDir, 'index.js'),
        'exports.extValue = "SHIPPED_OK";\n',
        'utf8',
      );
      await fs.writeFile(path.join(shippedDir, 'index.d.ts'), 'export const extValue: string;\n', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'index.d.mts'), 'export const extValue: string;\n', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'index.d.cts'), 'export const extValue: string;\n', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'index.js.map'), '{}', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'README.md'), '# Shipped\n', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'LICENSE'), 'MIT\n', 'utf8');
      await fs.writeFile(path.join(shippedDir, 'LICENSE.md'), 'MIT MD\n', 'utf8');
    };

    const outA = path.join(tmpRoot, 'out-bundled-a');
    const outB = path.join(tmpRoot, 'out-bundled-b');
    const resA = await buildPlugins({
      pluginsDir: bundledPluginsDir,
      outDir: outA,
      installBundledDeps: stubInstall,
    });
    const resB = await buildPlugins({
      pluginsDir: bundledPluginsDir,
      outDir: outB,
      installBundledDeps: stubInstall,
    });

    assert.equal(resA.index.plugins[0]!.sha256, resB.index.plugins[0]!.sha256);

    const zipBytes = await fs.readFile(path.join(outA, 'zips', 'with-deps-1.0.0.zip'));
    const unzipped = unzipSync(zipBytes);
    const names = Object.keys(unzipped).sort();

    assert.ok(names.includes('node_modules/shipped-runtime/index.js'));
    assert.ok(names.includes('node_modules/shipped-runtime/LICENSE'));
    assert.ok(names.includes('node_modules/shipped-runtime/LICENSE.md'));
    assert.ok(!names.some((n) => n.includes('/.bin/')));
    assert.ok(!names.includes('node_modules/.package-lock.json'));
    assert.ok(!names.some((n) => n.endsWith('.d.ts') || n.endsWith('.d.mts') || n.endsWith('.d.cts')));
    assert.ok(!names.some((n) => n.endsWith('.map')));
    assert.ok(!names.includes('node_modules/shipped-runtime/README.md'));

    const builtCode = new TextDecoder().decode(unzipped['index.js']);
    assert.ok(builtCode.includes('INLINED_OK'));
    assert.ok(builtCode.includes('shipped-runtime'));
    assert.ok(!builtCode.includes('SHIPPED_OK'));
  });

  it('fails when bundledDependencies is declared without package-lock.json', async () => {
    const missingLockDir = path.join(tmpRoot, 'missing-lock-plugins');
    await fs.mkdir(missingLockDir, { recursive: true });
    await createTempPlugin(missingLockDir, 'no-lock');
    await fs.writeFile(
      path.join(missingLockDir, 'no-lock', 'package.json'),
      JSON.stringify({ name: 'no-lock', bundledDependencies: ['foo'] }),
      'utf8',
    );

    await assert.rejects(
      () => buildPlugins({ pluginsDir: missingLockDir, outDir: path.join(tmpRoot, 'out-no-lock') }),
      /missing package-lock\.json/i,
    );
  });

  it('fails when plugin output exceeds maxFiles or maxUnpackedBytes', async () => {
    await assert.rejects(
      () =>
        buildPlugins({
          pluginsDir,
          outDir: path.join(tmpRoot, 'out-max-files'),
          only: 'alpha',
          maxFiles: 1,
        }),
      /exceeds maximum file count/i,
    );

    await assert.rejects(
      () =>
        buildPlugins({
          pluginsDir,
          outDir: path.join(tmpRoot, 'out-max-bytes'),
          only: 'alpha',
          maxUnpackedBytes: 10,
        }),
      /exceeds maximum unpacked size/i,
    );
  });
});

describe('parseBuildArgs', () => {
  it('parses --only forms and rejects unknown flags', () => {
    assert.deepEqual(parseBuildArgs([]), { only: undefined });
    assert.deepEqual(parseBuildArgs(['--only', 'hello']), { only: 'hello' });
    assert.deepEqual(parseBuildArgs(['--only=hello']), { only: 'hello' });
    assert.deepEqual(parseBuildArgs(['--', '--only', 'hello']), { only: 'hello' });
    assert.throws(() => parseBuildArgs(['--only']), /requires a plugin id/);
    assert.throws(() => parseBuildArgs(['--bogus']), /Unknown argument/);
  });
});
