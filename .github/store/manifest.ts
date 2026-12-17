import path from 'node:path';
import {
  API_VERSION,
  type ConfigField,
  type ConfigFieldType,
  type ConfigSelectOption,
  type LocalizedText,
  type PluginManifest,
} from '@moddiscordbot/sdk';

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CONFIG_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CONFIG_FIELD_TYPES = new Set<ConfigFieldType>([
  'string',
  'text',
  'number',
  'boolean',
  'select',
]);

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

function validateConfigSchema(value: unknown): ConfigField[] {
  if (!Array.isArray(value)) {
    throw new Error('Manifest field "configSchema" must be an array');
  }

  const seenKeys = new Set<string>();
  const fields: ConfigField[] = [];

  for (let i = 0; i < value.length; i++) {
    const prefix = `configSchema[${i}]`;
    const rawEntry: unknown = value[i];
    if (!isPlainObject(rawEntry)) {
      throw new Error(`Manifest field "${prefix}" must be an object`);
    }

    if (typeof rawEntry.key !== 'string' || !CONFIG_KEY_RE.test(rawEntry.key)) {
      throw new Error(
        `Manifest field "${prefix}.key" must match /^[A-Za-z_][A-Za-z0-9_]*$/`,
      );
    }
    if (seenKeys.has(rawEntry.key)) {
      throw new Error(`Manifest field "${prefix}.key" ("${rawEntry.key}") is duplicated`);
    }
    seenKeys.add(rawEntry.key);

    if (
      typeof rawEntry.type !== 'string' ||
      !CONFIG_FIELD_TYPES.has(rawEntry.type as ConfigFieldType)
    ) {
      throw new Error(
        `Manifest field "${prefix}.type" must be one of: string, text, number, boolean, select`,
      );
    }
    const type = rawEntry.type as ConfigFieldType;
    const label = validateLocalizedText(rawEntry.label, `${prefix}.label`);

    const field: ConfigField = {
      key: rawEntry.key,
      type,
      label,
    };

    if (rawEntry.description !== undefined) {
      field.description = validateLocalizedText(rawEntry.description, `${prefix}.description`);
    }

    if (rawEntry.placeholder !== undefined) {
      if (type !== 'string' && type !== 'text' && type !== 'number') {
        throw new Error(
          `Manifest field "${prefix}.placeholder" is only allowed for string, text, or number fields`,
        );
      }
      field.placeholder = validateLocalizedText(rawEntry.placeholder, `${prefix}.placeholder`);
    }

    if (rawEntry.required !== undefined) {
      if (type === 'boolean') {
        throw new Error(`Manifest field "${prefix}.required" is not allowed for boolean fields`);
      }
      if (typeof rawEntry.required !== 'boolean') {
        throw new Error(`Manifest field "${prefix}.required" must be a boolean`);
      }
      field.required = rawEntry.required;
    }

    if (rawEntry.min !== undefined) {
      if (type !== 'number') {
        throw new Error(`Manifest field "${prefix}.min" is only allowed for number fields`);
      }
      if (typeof rawEntry.min !== 'number' || !Number.isFinite(rawEntry.min)) {
        throw new Error(`Manifest field "${prefix}.min" must be a finite number`);
      }
      field.min = rawEntry.min;
    }

    if (rawEntry.max !== undefined) {
      if (type !== 'number') {
        throw new Error(`Manifest field "${prefix}.max" is only allowed for number fields`);
      }
      if (typeof rawEntry.max !== 'number' || !Number.isFinite(rawEntry.max)) {
        throw new Error(`Manifest field "${prefix}.max" must be a finite number`);
      }
      field.max = rawEntry.max;
    }

    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      throw new Error(`Manifest field "${prefix}.min" must be less than or equal to "max"`);
    }

    if (rawEntry.integer !== undefined) {
      if (type !== 'number') {
        throw new Error(`Manifest field "${prefix}.integer" is only allowed for number fields`);
      }
      if (typeof rawEntry.integer !== 'boolean') {
        throw new Error(`Manifest field "${prefix}.integer" must be a boolean`);
      }
      field.integer = rawEntry.integer;
    }

    const optionValues = new Set<string>();
    if (type === 'select') {
      if (!Array.isArray(rawEntry.options) || rawEntry.options.length === 0) {
        throw new Error(`Manifest field "${prefix}.options" must be a non-empty array`);
      }
      const options: ConfigSelectOption[] = [];
      for (let j = 0; j < rawEntry.options.length; j++) {
        const optPrefix = `${prefix}.options[${j}]`;
        const rawOpt: unknown = rawEntry.options[j];
        if (!isPlainObject(rawOpt)) {
          throw new Error(`Manifest field "${optPrefix}" must be an object`);
        }
        if (typeof rawOpt.value !== 'string' || rawOpt.value.length === 0) {
          throw new Error(`Manifest field "${optPrefix}.value" must be a non-empty string`);
        }
        if (optionValues.has(rawOpt.value)) {
          throw new Error(`Manifest field "${optPrefix}.value" ("${rawOpt.value}") is duplicated`);
        }
        optionValues.add(rawOpt.value);
        const optLabel = validateLocalizedText(rawOpt.label, `${optPrefix}.label`);
        options.push({ value: rawOpt.value, label: optLabel });
      }
      field.options = options;
    } else if (rawEntry.options !== undefined) {
      throw new Error(`Manifest field "${prefix}.options" is only allowed for select fields`);
    }

    if (rawEntry.default !== undefined) {
      if (type === 'string' || type === 'text') {
        if (typeof rawEntry.default !== 'string') {
          throw new Error(`Manifest field "${prefix}.default" must be a string`);
        }
        field.default = rawEntry.default;
      } else if (type === 'number') {
        if (typeof rawEntry.default !== 'number' || !Number.isFinite(rawEntry.default)) {
          throw new Error(`Manifest field "${prefix}.default" must be a finite number`);
        }
        if (field.integer && !Number.isInteger(rawEntry.default)) {
          throw new Error(`Manifest field "${prefix}.default" must be an integer`);
        }
        if (field.min !== undefined && rawEntry.default < field.min) {
          throw new Error(`Manifest field "${prefix}.default" must be >= ${field.min}`);
        }
        if (field.max !== undefined && rawEntry.default > field.max) {
          throw new Error(`Manifest field "${prefix}.default" must be <= ${field.max}`);
        }
        field.default = rawEntry.default;
      } else if (type === 'boolean') {
        if (typeof rawEntry.default !== 'boolean') {
          throw new Error(`Manifest field "${prefix}.default" must be a boolean`);
        }
        field.default = rawEntry.default;
      } else if (type === 'select') {
        if (typeof rawEntry.default !== 'string' || !optionValues.has(rawEntry.default)) {
          throw new Error(
            `Manifest field "${prefix}.default" must be one of the declared option values`,
          );
        }
        field.default = rawEntry.default;
      }
    }

    fields.push(field);
  }

  return fields;
}

/**
 * Validate a parsed `plugin.json` object against the plugin manifest schema.
 * Mirrors the rules enforced by `@moddiscordbot/core`.
 * Throws an Error with a descriptive message if invalid.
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

  if (raw.configSchema !== undefined) {
    manifest.configSchema = validateConfigSchema(raw.configSchema);
  }

  if (raw.settingsNote !== undefined) {
    manifest.settingsNote = validateLocalizedText(raw.settingsNote, 'settingsNote');
  }

  return manifest;
}
