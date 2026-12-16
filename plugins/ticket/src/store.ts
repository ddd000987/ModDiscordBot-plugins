import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  createDefaultGuildData,
  normalizeGuildData,
  type GuildData,
} from './settings.ts';

export interface StoreLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

const noopLogger: StoreLogger = {
  warn() {},
  error() {},
};

/**
 * Per-guild JSON store under `<dataDir>/plugin-data/ticket/<guildId>.json`.
 * Loaded lazily, cached in memory, written atomically via temp file + rename.
 */
export class TicketStore {
  private readonly dir: string;
  private readonly cache = new Map<string, GuildData>();
  private readonly logger: StoreLogger;

  constructor(dataDir: string, logger: StoreLogger = noopLogger) {
    this.dir = join(dataDir, 'plugin-data', 'ticket');
    this.logger = logger;
  }

  filePath(guildId: string): string {
    const safeId = guildId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return join(this.dir, `${safeId}.json`);
  }

  async get(guildId: string, defaultLocale?: string | null): Promise<GuildData> {
    const cached = this.cache.get(guildId);
    if (cached) return cached;

    const path = this.filePath(guildId);
    let data: GuildData;
    try {
      const text = await readFile(path, 'utf8');
      const parsed: unknown = JSON.parse(text);
      data = normalizeGuildData(parsed);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Failed to read ticket store for guild ${guildId}, using defaults:`, err);
      }
      data = createDefaultGuildData(defaultLocale);
    }

    this.cache.set(guildId, data);
    return data;
  }

  async save(guildId: string, data?: GuildData): Promise<void> {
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
    mutator: (data: GuildData) => T | Promise<T>,
    defaultLocale?: string | null,
  ): Promise<T> {
    const data = await this.get(guildId, defaultLocale);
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
        this.logger.warn('Failed to list ticket store directory:', err);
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
