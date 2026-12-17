import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as DiscordVoice from '@discordjs/voice';
import pluginManifest from '../plugin.json' with { type: 'json' };

export type DiscordVoiceModule = typeof DiscordVoice;

export interface VoiceLoaderOptions {
  dataDir?: string;
  logger?: { warn(message: string, ...args: unknown[]): void };
}

let cachedVoiceModule: DiscordVoiceModule | null = null;

/**
 * Resolve the plugin root directory: the directory containing `index.js` when built,
 * or the `tts/` folder when running directly from `tts/src/` in tests.
 */
export function resolvePluginRoot(moduleUrl: string = import.meta.url): string {
  const dir = path.dirname(fileURLToPath(moduleUrl));
  if (path.basename(dir) === 'src' && fs.existsSync(path.join(dir, '..', 'plugin.json'))) {
    return path.resolve(dir, '..');
  }
  return dir;
}

/**
 * On Windows, loading a `.node` DLL directly from the plugin install folder locks it
 * and prevents updating or uninstalling the plugin while the bot is running.
 * Copy the davey native addon into `<dataDir>/plugin-data/tts/native/<version>-<file>`
 * and prime `require.cache` under the original resolved filename so `@snazzah/davey`
 * uses the copied DLL instead.
 */
function preloadDaveyFromDataDir(
  pluginRequire: NodeJS.Require,
  pluginRoot: string,
  options: VoiceLoaderOptions,
): void {
  if (process.platform !== 'win32' || !options.dataDir) {
    return;
  }

  try {
    const daveyPkgDir = path.join(
      pluginRoot,
      'node_modules',
      '@snazzah',
      'davey-win32-x64-msvc',
    );
    if (!fs.existsSync(daveyPkgDir)) {
      return;
    }

    const originalResolved = pluginRequire.resolve(daveyPkgDir);
    if (pluginRequire.cache[originalResolved]) {
      return;
    }

    const fileName = path.basename(originalResolved);
    const nativeDir = path.join(options.dataDir, 'plugin-data', 'tts', 'native');
    const copyPath = path.join(nativeDir, `${pluginManifest.version}-${fileName}`);

    if (!fs.existsSync(copyPath)) {
      fs.mkdirSync(nativeDir, { recursive: true });
      fs.copyFileSync(originalResolved, copyPath);
    }

    const loadedExports: unknown = pluginRequire(copyPath);
    const cachedCopy = pluginRequire.cache[copyPath];
    if (cachedCopy) {
      pluginRequire.cache[originalResolved] = cachedCopy;
    } else {
      pluginRequire.cache[originalResolved] = {
        id: originalResolved,
        filename: originalResolved,
        path: path.dirname(originalResolved),
        exports: loadedExports,
        loaded: true,
        children: [],
        paths: [],
        parent: null,
        require: pluginRequire,
        isPreloading: false,
      };
    }
  } catch (err) {
    options.logger?.warn('Failed to preload davey native addon from data dir; falling back:', err);
  }
}

/**
 * Lazily load `@discordjs/voice` from the plugin's own shipped `node_modules`
 * using `createRequire` with an absolute path so the host's `@discordjs/*`
 * resolve hook does not intercept it.
 */
export function loadVoiceModule(options: VoiceLoaderOptions = {}): DiscordVoiceModule {
  if (cachedVoiceModule) {
    return cachedVoiceModule;
  }

  const pluginRoot = resolvePluginRoot();
  const pluginRequire = createRequire(path.join(pluginRoot, 'index.js'));

  preloadDaveyFromDataDir(pluginRequire, pluginRoot, options);

  const voicePath = path.join(pluginRoot, 'node_modules', '@discordjs', 'voice');
  cachedVoiceModule = pluginRequire(voicePath) as DiscordVoiceModule;
  return cachedVoiceModule;
}
