import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export type PanelMode = 'toggle' | 'add' | 'unique';

export interface ReactionEntry {
  emojiKey: string;
  emojiDisplay: string;
  roleId: string;
}

export interface ReactionMessageRecord {
  channelId: string;
  entries: ReactionEntry[];
}

export interface GuildRolesData {
  version: 1;
  /** Panel message ID -> mode (marks bot-created role panels even when they have 0 buttons). */
  panels: Record<string, PanelMode>;
  /** Panel message ID -> channel ID (allows fetching panel messages directly during audits). */
  panelChannels?: Record<string, string>;
  /** Message ID -> reaction role mappings. */
  reactions: Record<string, ReactionMessageRecord>;
}

export function isPanelMode(value: unknown): value is PanelMode {
  return value === 'toggle' || value === 'add' || value === 'unique';
}

export function createDefaultGuildData(): GuildRolesData {
  return {
    version: 1,
    panels: {},
    reactions: {},
  };
}

export function normalizeGuildData(raw: unknown): GuildRolesData {
  const data = createDefaultGuildData();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return data;
  }
  const obj = raw as Record<string, unknown>;

  if (obj.panels && typeof obj.panels === 'object' && !Array.isArray(obj.panels)) {
    for (const [msgId, mode] of Object.entries(obj.panels as Record<string, unknown>)) {
      if (typeof msgId === 'string' && msgId.length > 0 && isPanelMode(mode)) {
        data.panels[msgId] = mode;
      }
    }
  }

  if (
    obj.panelChannels &&
    typeof obj.panelChannels === 'object' &&
    !Array.isArray(obj.panelChannels)
  ) {
    const panelChannels: Record<string, string> = {};
    for (const [msgId, channelId] of Object.entries(
      obj.panelChannels as Record<string, unknown>,
    )) {
      if (
        typeof msgId === 'string' &&
        msgId.length > 0 &&
        typeof channelId === 'string' &&
        channelId.length > 0 &&
        data.panels[msgId]
      ) {
        panelChannels[msgId] = channelId;
      }
    }
    if (Object.keys(panelChannels).length > 0) {
      data.panelChannels = panelChannels;
    }
  }

  if (obj.reactions && typeof obj.reactions === 'object' && !Array.isArray(obj.reactions)) {
    for (const [msgId, rec] of Object.entries(obj.reactions as Record<string, unknown>)) {
      if (!msgId || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      const r = rec as Record<string, unknown>;
      if (typeof r.channelId !== 'string' || !r.channelId) continue;
      if (!Array.isArray(r.entries)) continue;
      const entries: ReactionEntry[] = [];
      for (const item of r.entries) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const e = item as Record<string, unknown>;
        if (
          typeof e.emojiKey === 'string' &&
          e.emojiKey.length > 0 &&
          typeof e.roleId === 'string' &&
          e.roleId.length > 0
        ) {
          entries.push({
            emojiKey: e.emojiKey,
            emojiDisplay:
              typeof e.emojiDisplay === 'string' && e.emojiDisplay.length > 0
                ? e.emojiDisplay
                : e.emojiKey,
            roleId: e.roleId,
          });
        }
      }
      if (entries.length > 0) {
        data.reactions[msgId] = {
          channelId: r.channelId,
          entries,
        };
      }
    }
  }

  return data;
}

export class StoreCorruptError extends Error {
  readonly guildId: string;
  readonly filePath: string;
  readonly backupPath: string | null;

  constructor(guildId: string, filePath: string, backupPath: string | null, cause: unknown) {
    super(`Failed to load roles store for guild ${guildId}`, { cause });
    this.name = 'StoreCorruptError';
    this.guildId = guildId;
    this.filePath = filePath;
    this.backupPath = backupPath;
  }
}

export interface StoreLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

const noopLogger: StoreLogger = {
  warn() {},
  error() {},
};

/**
 * Simple per-guild async mutex so concurrent mutations cannot race.
 */
export class GuildMutex {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(guildId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.chains.set(guildId, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(guildId) === tail) {
        this.chains.delete(guildId);
      }
    }
  }
}

/**
 * Per-guild JSON store under `<dataDir>/plugin-data/roles/<guildId>.json`.
 * Loaded lazily, cached in memory, written atomically via temp file + rename.
 */
export class RolesStore {
  private readonly dir: string;
  private readonly cache = new Map<string, GuildRolesData>();
  private readonly logger: StoreLogger;
  private readonly corruptBackups = new Map<string, string | null>();

  constructor(dataDir: string, logger: StoreLogger = noopLogger) {
    this.dir = join(dataDir, 'plugin-data', 'roles');
    this.logger = logger;
  }

  filePath(guildId: string): string {
    const safeId = guildId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return join(this.dir, `${safeId}.json`);
  }

  async get(guildId: string): Promise<GuildRolesData> {
    const cached = this.cache.get(guildId);
    if (cached) return cached;

    const path = this.filePath(guildId);
    let data: GuildRolesData;
    try {
      const text = await readFile(path, 'utf8');
      const parsed: unknown = JSON.parse(text);
      data = normalizeGuildData(parsed);
      this.corruptBackups.delete(guildId);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        data = createDefaultGuildData();
      } else {
        if (this.corruptBackups.has(guildId)) {
          throw new StoreCorruptError(guildId, path, this.corruptBackups.get(guildId) ?? null, err);
        }
        const candidateBackup = `${path}.corrupt-${Date.now()}`;
        let backupPath: string | null = null;
        try {
          await copyFile(path, candidateBackup);
          backupPath = candidateBackup;
        } catch (copyErr) {
          this.logger.warn(`Failed to back up corrupt roles store for guild ${guildId}:`, copyErr);
        }
        this.corruptBackups.set(guildId, backupPath);
        this.logger.error(
          backupPath
            ? `Failed to read roles store for guild ${guildId}; backed up to ${backupPath}:`
            : `Failed to read roles store for guild ${guildId}:`,
          err,
        );
        throw new StoreCorruptError(guildId, path, backupPath, err);
      }
    }

    this.cache.set(guildId, data);
    return data;
  }

  async save(guildId: string, data?: GuildRolesData): Promise<void> {
    const toWrite = data ?? this.cache.get(guildId);
    if (!toWrite) return;
    this.cache.set(guildId, toWrite);

    await mkdir(this.dir, { recursive: true });
    const target = this.filePath(guildId);
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const serialized = `${JSON.stringify(toWrite, null, 2)}\n`;

    try {
      await writeFile(tmp, serialized, 'utf8');
      await rename(tmp, target);
    } catch (err) {
      try {
        await rm(tmp, { force: true });
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  async update<T>(
    guildId: string,
    mutator: (data: GuildRolesData) => T | Promise<T>,
  ): Promise<T> {
    const data = await this.get(guildId);
    const result = await mutator(data);
    await this.save(guildId, data);
    return result;
  }

  async listGuildIds(): Promise<string[]> {
    const ids = new Set<string>(this.cache.keys());
    try {
      const entries = await readdir(this.dir);
      for (const entry of entries) {
        if (entry.endsWith('.json')) {
          ids.add(entry.slice(0, -5));
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') {
        this.logger.warn('Failed to list roles store directory:', err);
      }
    }
    return [...ids];
  }

  clearCache(guildId?: string): void {
    if (guildId) {
      this.cache.delete(guildId);
    } else {
      this.cache.clear();
    }
  }
}
