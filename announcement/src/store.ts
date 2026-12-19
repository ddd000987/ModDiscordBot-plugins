import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import type { Content } from './content.ts';
import type { Cursor } from './time.ts';

export const states = ['draft', 'active', 'paused', 'error', 'done', 'cancelled'] as const;
export interface Job extends Cursor {
  id: string;
  guild: string;
  owner: string;
  channel: string;
  roles: string[];
  body: Content;
  version: number;
  state: (typeof states)[number] | 'template';
  name?: string;
  replaces?: { id: string; version: number };
  correction?: { message: string; due: number };
  sending?: boolean;
  retry?: number;
  attempts?: number;
  reason?: string;
}
export interface Entry {
  due: number;
  actual: number;
  channel: string;
  status: string;
  message?: string;
}

export const identifier = () => randomBytes(6).toString('hex');

export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs(guild TEXT, id TEXT, version INTEGER, state TEXT, due INTEGER, data TEXT, PRIMARY KEY(guild,id));
      CREATE INDEX IF NOT EXISTS queue ON jobs(state,due);
      CREATE TABLE IF NOT EXISTS history(guild TEXT,id TEXT,due INTEGER,actual INTEGER,channel TEXT,status TEXT,message TEXT);
      CREATE INDEX IF NOT EXISTS records ON history(guild,id,actual);
      CREATE TABLE IF NOT EXISTS zones(guild TEXT PRIMARY KEY, zone TEXT);
    `);
  }
  discard(j: Job) {
    if (
      !this.db
        .prepare('DELETE FROM jobs WHERE guild=? AND id=? AND version=?')
        .run(j.guild, j.id, j.version).changes
    )
      throw Error('stale');
  }
  addCorrection(j: Job, entry: Entry) {
    this.db
      .prepare('INSERT INTO history VALUES(?,?,?,?,?,?,?)')
      .run(j.guild, j.id, entry.due, entry.actual, entry.channel, entry.status, entry.message!);
  }
  close() {
    this.db.close();
  }
  zone(guild: string, zone?: string) {
    if (zone) this.db.prepare('INSERT OR REPLACE INTO zones VALUES(?,?)').run(guild, zone);
    return String(
      this.db.prepare('SELECT zone FROM zones WHERE guild=?').get(guild)?.zone ?? 'Asia/Taipei',
    );
  }
  get(guild: string, id: string, version?: number) {
    const row = this.db.prepare('SELECT data FROM jobs WHERE guild=? AND id=?').get(guild, id);
    if (!row) throw Error('missing');
    const j: Job = JSON.parse(String(row.data));
    if (version !== undefined && j.version !== version) throw Error('stale');
    return j;
  }
  list(guild: string, owner: string, state: string, page: number) {
    return this.db
      .prepare(
        `SELECT data FROM jobs WHERE guild=? AND (?='' AND state!='template' OR state=?)
      AND (state!='draft' OR json_extract(data,'$.owner')=?) ORDER BY rowid DESC LIMIT 11 OFFSET ?`,
      )
      .all(guild, state, state, owner, page * 10)
      .map((r) => JSON.parse(String(r.data)) as Job);
  }
  ready(now: number) {
    return this.db
      .prepare("SELECT guild,id FROM jobs WHERE state='active' AND due<=? ORDER BY due")
      .all(now);
  }
  log(j: Job, page: number) {
    return this.db
      .prepare(
        'SELECT * FROM history WHERE guild=? AND id=? AND actual>=? ORDER BY rowid DESC LIMIT 11 OFFSET ?',
      )
      .all(j.guild, j.id, Date.now() - 30 * 86400000, page * 10) as unknown as Entry[];
  }
  findSent(j: Job, message: string) {
    return this.db
      .prepare(
        "SELECT * FROM history WHERE guild=? AND id=? AND status='sent' AND message=? AND actual>=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(j.guild, j.id, message, Date.now() - 30 * 86400000) as unknown as Entry | undefined;
  }
  prune(now: number) {
    this.db.prepare('DELETE FROM history WHERE actual < ?').run(now - 30 * 86400000);
  }

  // Replace a schedule and consume the editing draft in one transaction.
  save(j: Job, entries: Entry[] = [], consume?: Job) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (
        consume &&
        !this.db
          .prepare('DELETE FROM jobs WHERE guild=? AND id=? AND version=?')
          .run(consume.guild, consume.id, consume.version).changes
      )
        throw Error('stale');
      const version = j.version + 1;
      const data = JSON.stringify({ ...j, version });
      if (j.version === 0) {
        this.db
          .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?)')
          .run(j.guild, j.id, version, j.state, j.due, data);
      } else if (
        !this.db
          .prepare('UPDATE jobs SET version=?,state=?,due=?,data=? WHERE guild=? AND id=? AND version=?')
          .run(version, j.state, j.due, data, j.guild, j.id, j.version).changes
      )
        throw Error('stale');
      if (entries.length) {
        const insert = this.db.prepare('INSERT INTO history VALUES(?,?,?,?,?,?,?)');
        for (const e of entries)
          insert.run(j.guild, j.id, e.due, e.actual, e.channel, e.status, e.message ?? null);
      }
      this.db.exec('COMMIT');
      j.version = version;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
