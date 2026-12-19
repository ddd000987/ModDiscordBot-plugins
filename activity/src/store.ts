import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const DAY = 86400000;
const formats = new Map<string, Intl.DateTimeFormat>();
export function local(ms: number, timeZone: string) {
  let fmt = formats.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' });
    if (formats.size >= 64) formats.clear();
    formats.set(timeZone, fmt);
  }
  return fmt.format(ms);
}

// Find a local calendar boundary without assuming every day has 24 hours.
export function midnight(ms: number, zone: string, next = false) {
  const date = local(ms, zone).slice(0, 10);
  let lo = next ? ms : ms - 2 * DAY;
  let hi = next ? ms + 2 * DAY : ms;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    const d = local(mid, zone).slice(0, 10);
    if (next ? d <= date : d < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

export interface Config {
  enabled: boolean;
  channels: string[];
  excluded: string[];
  board: string;
  zone: string;
  pending?: { at: number; zone: string };
  version: number;
  blocked: string[];
  since: number;
  scopeStart: number;
  seen: number;
  online: boolean;
}
export interface Draft {
  config: Config;
  zone: string;
  phase: 'edit' | 'preview' | 'confirm';
}
export interface Day {
  start: number;
  end: number;
  zone: string;
}
export interface Member {
  id: string;
  days: number;
  slots: number;
  score: number;
  messages: number;
}
export function rank(list: Member[]) {
  let rank = 0;
  return list.map((m, index) => {
    const prev = list[index - 1];
    if (!prev || prev.days !== m.days || prev.score !== m.score) rank = index + 1;
    return { ...m, rank };
  });
}

export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA cache_size=-1024;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS config(g TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE IF NOT EXISTS drafts(g TEXT, u TEXT, token TEXT PRIMARY KEY, expires INTEGER, data TEXT);
      CREATE TABLE IF NOT EXISTS hidden(g TEXT, u TEXT, PRIMARY KEY(g,u));
      CREATE TABLE IF NOT EXISTS days(g TEXT, start INTEGER, end INTEGER, zone TEXT, PRIMARY KEY(g,start));
      CREATE TABLE IF NOT EXISTS marks(g TEXT, start INTEGER, end INTEGER, kind TEXT);
      CREATE TABLE IF NOT EXISTS seen(g TEXT, id TEXT, at INTEGER, PRIMARY KEY(g,id));
      CREATE INDEX IF NOT EXISTS expiry ON seen(at);
      CREATE TABLE IF NOT EXISTS slots(g TEXT, day INTEGER, u TEXT, slot TEXT, PRIMARY KEY(g,day,u,slot)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS counts(g TEXT, day INTEGER, u TEXT, channel TEXT, n INTEGER, PRIMARY KEY(g,day,u,channel)) WITHOUT ROWID;
    `);
  }

  atomic(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  get(g: string): Config {
    const row = this.db.prepare('SELECT data FROM config WHERE g=?').get(g);
    return row
      ? JSON.parse(String(row.data))
      : {
          enabled: false,
          channels: [],
          excluded: [],
          board: '',
          zone: 'Asia/Taipei',
          version: 0,
          blocked: [],
          since: 0,
          scopeStart: 0,
          seen: 0,
          online: false,
        };
  }

  save(g: string, c: Config) {
    this.db.prepare('INSERT OR REPLACE INTO config VALUES(?,?)').run(g, JSON.stringify(c));
  }

  draft(g: string, u: string, d: Draft, now: number) {
    const token = randomUUID();
    this.db.prepare('DELETE FROM drafts WHERE g=? AND u=?').run(g, u);
    this.db
      .prepare('INSERT INTO drafts VALUES(?,?,?,?,?)')
      .run(g, u, token, now + 900000, JSON.stringify(d));
    return token;
  }

  read(g: string, u: string, token: string, now: number): Draft | undefined {
    const row = this.db
      .prepare('SELECT data FROM drafts WHERE g=? AND u=? AND token=? AND expires>?')
      .get(g, u, token, now);
    return row && JSON.parse(String(row.data));
  }

  privacy(g: string, u: string, hide?: boolean) {
    if (hide !== undefined) {
      this.db
        .prepare(
          hide ? 'INSERT OR IGNORE INTO hidden VALUES(?,?)' : 'DELETE FROM hidden WHERE g=? AND u=?',
        )
        .run(g, u);
    }
    return !!this.db.prepare('SELECT 1 FROM hidden WHERE g=? AND u=?').get(g, u);
  }

  mark(g: string, at: number, kind: string, end = at) {
    this.db.prepare('INSERT INTO marks VALUES(?,?,?,?)').run(g, at, end, kind);
  }

  marks(g: string, start: number, end: number) {
    return this.db
      .prepare('SELECT * FROM marks WHERE g=? AND start<? AND end>=? ORDER BY start DESC LIMIT 5')
      .all(g, end, start) as unknown as { start: number; end: number; kind: string }[];
  }

  coverage(g: string, days: Day[], c: Config) {
    const gap = this.db.prepare("SELECT 1 FROM marks WHERE g=? AND kind='gap' AND start<=? AND end>=?");
    return days.filter((d) => !gap.get(g, d.start, d.end) && (c.enabled || d.start < c.since)).length;
  }

  configure(g: string, d: Draft, now: number) {
    const c = d.config;
    const old = this.get(g);
    if (old.version !== c.version) throw Error('stale');
    this.atomic(() => {
      if (!old.enabled && c.enabled && old.since) this.mark(g, old.since, 'gap', now);
      if (!old.version && !c.enabled) c.since = now;
      if (old.enabled !== c.enabled) c.since = now;
      if (
        old.channels.join() !== c.channels.join() ||
        old.excluded.join() !== c.excluded.join() ||
        old.enabled !== c.enabled ||
        old.blocked.length
      ) {
        c.scopeStart = now;
        this.mark(g, now, 'scope');
      } else c.scopeStart = old.scopeStart;
      c.pending = d.zone === c.zone ? undefined : { zone: d.zone, at: midnight(now, c.zone, true) };
      c.blocked = [];
      c.seen = now;
      c.online = true;
      c.version++;
      this.save(g, c);
      this.advance(g, c, now);
    });
  }

  days(g: string, limit = 61) {
    return this.db
      .prepare('SELECT start,end,zone FROM days WHERE g=? ORDER BY start DESC LIMIT ?')
      .all(g, limit) as unknown as Day[];
  }

  // Continue the old calendar up to its midnight. The first new day may be short.
  advance(g: string, c: Config, now: number) {
    let last = this.days(g, 1)[0];
    if (last?.end > now) return;
    let at = last?.end ?? midnight(now, c.zone);
    if (now - at > 65 * DAY) {
      if (c.pending && c.pending.at < now - 64 * DAY) {
        c.zone = c.pending.zone;
        c.pending = undefined;
        c.version++;
      }
      at = midnight(now - 63 * DAY, c.zone);
    }
    const insert = this.db.prepare('INSERT INTO days VALUES(?,?,?,?)');
    while (at <= now) {
      if (c.pending && at >= c.pending.at) {
        c.zone = c.pending.zone;
        c.pending = undefined;
        c.version++;
        this.mark(g, at, 'timezone');
      }
      const end = midnight(at, c.zone, true);
      insert.run(g, at, end, c.zone);
      at = end;
    }
    this.save(g, c);
    const oldest = this.days(g).at(-1)!.start;
    for (const [table, field] of [
      ['slots', 'day'],
      ['counts', 'day'],
      ['days', 'start'],
      ['marks', 'end'],
    ]) {
      this.db.prepare(`DELETE FROM ${table} WHERE g=? AND ${field}<?`).run(g, oldest);
    }
  }

  tick(g: string, now: number, online: boolean, blocked: string[], restart = false) {
    const c = this.get(g);
    if (!c.version) return;
    this.atomic(() => {
      this.advance(g, c, now);
      if (online) {
        if (c.enabled && (restart || !c.online || now - c.seen > 90000))
          this.mark(g, c.seen, 'gap', now);
        c.seen = now;
        if (c.enabled && c.blocked.join() !== blocked.join()) {
          c.blocked = blocked;
          c.scopeStart = now;
          c.version++;
          this.mark(g, now, 'scope');
        }
      }
      c.online = online;
      this.save(g, c);
    });
  }

  clean(now: number) {
    this.db.prepare('DELETE FROM seen WHERE at<?').run(now - DAY);
    this.db.prepare('DELETE FROM drafts WHERE expires<=?').run(now);
  }

  record(g: string, u: string, channel: string, id: string, at: number, now: number) {
    const c = this.get(g);
    if (
      !c.enabled ||
      !c.channels.includes(channel) ||
      c.blocked.includes(channel) ||
      at < c.scopeStart ||
      at < now - DAY ||
      at > now + 60000
    )
      return;
    this.atomic(() => {
      this.advance(g, c, now);
      const day = this.db
        .prepare('SELECT start,zone FROM days WHERE g=? AND start<=? AND end>?')
        .get(g, at, at);
      if (!day || !this.db.prepare('INSERT OR IGNORE INTO seen VALUES(?,?,?)').run(g, id, now).changes)
        return;
      const time = local(at, String(day.zone)).slice(-5);
      const slot = Number(time.slice(0, 2)) * 12 + Math.floor(Number(time.slice(-2)) / 5);
      this.db.prepare('INSERT OR IGNORE INTO slots VALUES(?,?,?,?)').run(g, day.start, u, slot);
      this.db
        .prepare(
          `INSERT INTO counts VALUES(?,?,?,?,1)
        ON CONFLICT(g,day,u,channel) DO UPDATE SET n=n+1`,
        )
        .run(g, day.start, u, channel);
    });
  }

  members(g: string, start: number, end: number, publicOnly = false, user = '') {
    return this.db
      .prepare(
        `WITH daily AS (
      SELECT u,day,count(*) n FROM slots WHERE g=? AND day>=? AND day<? AND (?='' OR u=?)
      GROUP BY u,day
    ), totals AS (
      SELECT u,sum(n) messages FROM counts WHERE g=? AND day>=? AND day<? AND (?='' OR u=?) GROUP BY u
    )
    SELECT u id,sum(n>=2) days,sum(n) slots,sum(min(n,24)) score,messages
    FROM daily JOIN totals USING(u)
    WHERE (?=0 OR u NOT IN (SELECT u FROM hidden WHERE g=?))
    GROUP BY u ORDER BY days DESC, score DESC, u`,
      )
      .all(
        g,
        start,
        end,
        user,
        user,
        g,
        start,
        end,
        user,
        user,
        Number(publicOnly),
        g,
      ) as unknown as Member[];
  }

  breakdown(g: string, start: number, end: number, field: 'channel' | 'day') {
    return this.db
      .prepare(
        `SELECT ${field} id, sum(n) messages, count(distinct u) speakers FROM counts
      WHERE g=? AND day>=? AND day<? GROUP BY ${field} ORDER BY speakers DESC, messages DESC`,
      )
      .all(g, start, end) as unknown as { id: string | number; messages: number; speakers: number }[];
  }
}
