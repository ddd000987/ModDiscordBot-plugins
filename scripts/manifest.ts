import path from 'node:path';
import { API_VERSION, type LocalizedText, type PluginManifest } from '@moddiscordbot/sdk';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateLocalizedText(value: unknown, field: string): LocalizedText {
  if (!isPlainObject(value)) {
    throw new Error(`Manifest field "${field}" must be an object`);
  }
  if (typeof value.en !== 'string' || value.en.trim().length === 0) {
    throw new Error(`Manifest field "${field}.en" must be a non-empty string`);
  }
  const result: Record<string, string> = {};
  for (const [lang, text] of Object.entries(value)) {
    if (typeof text !== 'string') {
      throw new Error(`Manifest field "${field}.${lang}" must be a string`);
    }
    result[lang] = text;
  }
  return result as LocalizedText;
}

function validateStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`Manifest field "${field}" must be an array of strings`);
  }
  return [...value];
}

function validateMain(value: unknown): string {
  if (value === undefined) {
    return 'index.js';
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Manifest field "main" must be a non-empty string');
  }
  if (path.isAbsolute(value) || value.startsWith('/') || value.startsWith('\\')) {
    throw new Error('Manifest field "main" must be a relative path');
  }
  const segments = value.split(/[/\\]/);
  if (segments.includes('..')) {
    throw new Error('Manifest field "main" must stay inside the plugin folder');
  }
  const dummyRoot = path.resolve('plugin-root');
  const resolved = path.resolve(dummyRoot, value);
  const rel = path.relative(dummyRoot, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Manifest field "main" must stay inside the plugin folder');
  }
  return value;
}

/**
 * Validate a parsed `plugin.json` object against the plugin manifest schema.
 * Mirrors the rules enforced by `@moddiscordbot/core`.
 */
export function validateManifest(raw: unknown, folderName: string): PluginManifest {
  if (!isPlainObject(raw)) {
    throw new Error('Manifest must be a JSON object');
  }

  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
    throw new Error('Manifest field "id" must match /^[a-z0-9][a-z0-9-]*$/');
  }
  if (raw.id !== folderName) {
    throw new Error(`Manifest "id" ("${raw.id}") must match folder name ("${folderName}")`);
  }

  if (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version)) {
    throw new Error('Manifest field "version" must be a valid x.y.z semver string');
  }

  if (raw.apiVersion !== API_VERSION) {
    throw new Error(
      `Manifest field "apiVersion" must equal ${API_VERSION} (got ${String(raw.apiVersion)})`,
    );
  }

  const name = validateLocalizedText(raw.name, 'name');
  const description = validateLocalizedText(raw.description, 'description');
  const main = validateMain(raw.main);

  const manifest: PluginManifest = {
    id: raw.id,
    version: raw.version,
    apiVersion: raw.apiVersion,
    main,
    name,
    description,
  };

  if (raw.author !== undefined) {
    if (typeof raw.author !== 'string') {
      throw new Error('Manifest field "author" must be a string');
    }
    manifest.author = raw.author;
  }

  if (raw.intents !== undefined) {
    manifest.intents = validateStringArray(raw.intents, 'intents');
  }

  if (raw.permissions !== undefined) {
    manifest.permissions = validateStringArray(raw.permissions, 'permissions');
  }

  if (raw.dependencies !== undefined) {
    if (!isPlainObject(raw.dependencies)) {
      throw new Error('Manifest field "dependencies" must be an object mapping id to version range');
    }
    const deps: Record<string, string> = {};
    for (const [depId, range] of Object.entries(raw.dependencies)) {
      if (typeof range !== 'string') {
        throw new Error(`Manifest field "dependencies.${depId}" must be a string`);
      }
      deps[depId] = range;
    }
    manifest.dependencies = deps;
  }

  return manifest;
}
