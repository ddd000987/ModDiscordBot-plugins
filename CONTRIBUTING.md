# Contributing to ModDiscordBot Plugins

This repository holds the source code for plugins published to the ModDiscordBot plugin store.

## Plugin Layout

Each plugin lives in its own top-level folder `<id>/` at the repository root (any top-level directory containing `plugin.json`, ignoring dot-prefixed directories, `node_modules`, and `dist`):

```text
<id>/
  plugin.json        Manifest (`id` must match the folder name; `main` is ignored by the build and set to "index.js")
  src/index.ts       Entry point (or `src/index.js`), default export = `definePlugin({...})`
  lang/*.json        Optional translation files imported by source (bundled into `index.js`)
  test/*.test.ts     Optional unit tests run with `node:test`
  CHANGELOG.md       Release notes per version (`## <version>` sections, required when publishing)
  README.md          Optional documentation copied into the built zip
  package.json       Optional, only if the plugin needs its own npm dependencies (bundled by esbuild, or shipped via `bundledDependencies`)
  package-lock.json  Required when `package.json` declares `bundledDependencies`
```

To start a new plugin, copy `.github/store/template/` to `<id>/` and change `id` in `plugin.json`. `.github/store/template/` is typechecked but never built or published to the store.

### Manifest (`plugin.json`)

The build validates `plugin.json` using the same schema as `@moddiscordbot/core`:

- `id`: lowercase `[a-z0-9][a-z0-9-]*`, must equal the folder name.
- `version`: strict `x.y.z` semver string.
- `apiVersion`: must equal `1` (`API_VERSION` from `@moddiscordbot/sdk`).
- `name` and `description`: localized objects with at least an `en` non-empty string (e.g. `{ "en": "Hello", "zh-TW": "哈囉" }`).
- `author` (optional): string.
- `intents` (optional): array of `discord.js` `GatewayIntentBits` names (e.g. `["Guilds"]`).
- `permissions` (optional): array of `discord.js` `PermissionFlagsBits` names (e.g. `["SendMessages"]`).
- `dependencies` (optional): map of plugin id to semver range.
- `configSchema` (optional): array of editable fields shown on the plugin's settings page in the app (`string`, `text`, `number`, `boolean`, `select`); values are stored under `plugins.<id>.config`. See `ConfigField` in `@moddiscordbot/sdk`.
- `settingsNote` (optional): localized text shown at the top of the plugin's settings page. A plugin may declare only a note to explain where its settings live (for example, a slash command). Requires desktop app 0.2.1 or later; older versions ignore it.

`main` is forced to `"index.js"` in the built output regardless of what is in source `plugin.json`.

## Writing a Plugin with the SDK

Import from `@moddiscordbot/sdk` (and `discord.js` if needed). At runtime, the host app provides shared copies of `cordis`, `discord.js`, `@discordjs/*`, and `@moddiscordbot/sdk`.

```ts
import path from 'node:path';
import { definePlugin } from '@moddiscordbot/sdk';
import { SlashCommandBuilder } from 'discord.js';

export default definePlugin({
  name: 'my-plugin',
  inject: ['discord'],
  apply(ctx) {
    // Persistent plugin data directory: <data>/plugin-data/<id>/
    const dataDir = path.join(ctx.paths.data, 'plugin-data', 'my-plugin');

    // Register slash commands (automatically removed on unload)
    ctx.discord.command({
      data: new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Check bot latency')
        .toJSON(),
      execute: async (interaction) => {
        // Always read ctx.discord.client fresh inside handlers!
        const ping = ctx.discord.client.ws.ping;
        await interaction.reply(`Pong! (${ping}ms)`);
      },
    });

    // Listen to discord.js client events (automatically removed on unload)
    ctx.discord.on('messageCreate', (message) => {
      if (message.author.bot) return;
      // Handle message using dataDir or ctx.discord.client
    });
  },
});
```

### Important Runtime Rules

- **Always access `ctx.discord.client` fresh** when you need the client. After a reconnect, the core replaces the underlying `Client` instance, so caching `const client = ctx.discord.client` inside `apply()` will hold a stale client.
- **Use `ctx.discord.on(...)` instead of `ctx.discord.client.on(...)`** so listeners survive reconnects and are automatically cleaned up when your plugin unloads.
- **Store persistent files under `path.join(ctx.paths.data, 'plugin-data', '<id>')`**. Do not write into the plugin install folder.
- **TypeScript runs directly on Node 24** with type stripping (`erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, explicit `.ts` extensions on relative imports).

## Internationalization (i18n)

Use `createTranslator` from `@moddiscordbot/sdk` together with JSON files in `lang/`:

```ts
import { createTranslator } from '@moddiscordbot/sdk';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };

const t = createTranslator({ en, 'zh-TW': zhTW });

// Inside a command handler:
t(interaction.locale, 'greeting', { user: interaction.user.displayName });
```

`en` is required and acts as the fallback for unknown locales or missing keys. Traditional Chinese locales (`zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant*`) automatically map to `zh-TW` when provided. esbuild bundles imported JSON files directly into `index.js`.

## Testing

Write tests under `<id>/test/*.test.ts` using Node's built-in `node:test` and `node:assert/strict` modules.

```sh
pnpm typecheck
pnpm test
```

## Building

Build all plugins or a single plugin locally:

```sh
pnpm build
pnpm build --only ticket
```

The build writes:

- `dist/plugins/<id>/index.js`, `plugin.json`, `README.md` (if present), and `node_modules/` (if `bundledDependencies` is declared)
- `dist/zips/<id>-<version>.zip` (deterministic archive with files at zip root)
- `dist/index.json` (store catalog with `size`, `sha256`, and download `url`)

`cordis`, `discord.js`, `@discordjs/*`, and `@moddiscordbot/sdk` are kept external; all other imports (including `lang/*.json` and any plugin-local dependencies) are bundled into `index.js`.

### Shipping Runtime `node_modules` (`bundledDependencies`)

If a plugin requires native addons, WebAssembly assets, or packages that cannot be bundled into `index.js` (or that conflict with the host's `@discordjs/*` resolve hook), declare them in `<id>/package.json` under `bundledDependencies` and commit `<id>/package-lock.json`:

- During `pnpm build`, the build installs production dependencies for Windows x64 into a temporary directory using `npm ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts --no-audit --no-fund`, then copies the resulting `node_modules/` into `dist/plugins/<id>/node_modules` so it is included in the zip.
- `.bin` directories, `.package-lock.json`, `*.d.ts`, `*.d.mts`, `*.d.cts`, `*.map`, and `*.md` files are stripped from the shipped `node_modules` (while `LICENSE*` files are kept).
- Packages listed in `bundledDependencies` are treated as external by esbuild; other dependencies in `<id>/package.json` are still bundled into `index.js`.
- Built plugin output must stay within the host archive limits: at most 2,000 files and 50 MB unpacked.

## Releasing

1. Bump `version` in `<id>/plugin.json` whenever a plugin's built output changes, and add a matching `## <version>` section to `<id>/CHANGELOG.md` (English first, then `---`, then Traditional Chinese).
2. Open a pull request. The CI workflow runs typecheck, tests, and a full build.
3. Once merged to `main`, the Release workflow builds all plugins, creates a per-version GitHub Release (`<id>-v<version>`) containing `<id>-<version>.zip` and the extracted changelog notes, and then commits and pushes the updated `index.json` to the repository root on `main` (and mirrors `index.json` to the legacy `store` GitHub Release for app versions `<= 0.1.1`).
4. **Never reuse a published version.** If a plugin's zip changed without a version bump, the publish step fails to protect existing installations and sha256 verification.
