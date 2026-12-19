import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const month = 30 * 86400000;
export const uid = () => randomBytes(8).toString('hex');
export type Rules = {
  channel: string;
  title: string;
  description: string;
  options: string[];
  anonymous: boolean;
  max: number;
  include: string[];
  exclude: string[];
  all: boolean;
  zone: string;
  locale: string;
};
export type Poll = Rules & {
  id: string;
  deadline: number;
  message?: string;
  paused?: boolean;
  counts: number[];
  voters: number;
  used?: string[];
  named?: Record<string, number[]>;
  ended?: number;
  operator?: string;
  reason?: string;
  dirty?: boolean;
};

export function validate(title: string, options: string[], max: number) {
  return (
    title &&
    options.length >= 2 &&
    options.length <= 10 &&
    options.every((o) => o && o.length <= 90) &&
    new Set(options).size === options.length &&
    Number.isInteger(max) &&
    max >= 1 &&
    max <= options.length
  );
}

export function deadline(value: string, now: number) {
  const match = /^(\d+)([mhd])$/.exec(value);
  if (!match) {
    const date = new Date(value.slice(0, 10));
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value.slice(0, 10) ||
      Number(value.slice(11, 13)) >= 24
    )
      return null;
  }
  const end = match
    ? now + Number(match[1]) * (match[2] === 'm' ? 60000 : match[2] === 'h' ? 3600000 : 86400000)
    : /^\d{4}-\d\d-\d\dT\d\d:\d\d(Z|[+-]\d\d:\d\d)$/.test(value)
      ? Date.parse(value)
      : NaN;
  return end >= now + 300000 && end <= now + month ? end : null;
}

export function create(rules: Rules, deadline: number): Poll {
  return {
    ...rules,
    id: uid(),
    deadline,
    counts: rules.options.map(() => 0),
    voters: 0,
    ...(rules.anonymous ? { used: [] } : { named: {} }),
  };
}

export function eligibility(p: Rules, roles: Set<string>) {
  const blocked = p.exclude.filter((r) => roles.has(r));
  const missing = p.include.filter((r) => !roles.has(r));
  if (blocked.length) return { key: 'blocked', roles: blocked };
  if (missing.length && (p.all || missing.length === p.include.length))
    return { key: 'missing', roles: missing };
}

// No I/O or awaits between reading the latest snapshot, validating and committing.
export function vote(p: Poll, user: string, roles: Set<string>, picks: number[] | null, now: number) {
  if (p.ended || now >= p.deadline) return 'closed';
  if (p.used?.includes(user)) return 'already';
  const old = p.named?.[user];
  if (picks === null) {
    if (!old) return 'absent';
  } else {
    if (p.paused) return 'paused';
    const denied = eligibility(p, roles);
    if (denied) return denied.key;
    if (
      !picks.length ||
      picks.length > p.max ||
      new Set(picks).size !== picks.length ||
      picks.some((n) => !Number.isInteger(n) || n < 0 || n >= p.options.length)
    )
      return 'invalid';
  }
  if (old && p.named) {
    for (const n of old) p.counts[n]--;
    p.voters--;
    delete p.named[user];
  }
  if (!picks) return 'withdrawn';
  if (p.named) p.named[user] = picks;
  // Keep the membership set in canonical order so insertion order carries no timing data.
  if (p.used) {
    p.used.push(user);
    p.used.sort();
  }
  for (const n of picks) p.counts[n]++;
  p.voters++;
  return 'saved';
}

export function settle(p: Poll, now: number, operator?: string, reason?: string) {
  if (p.ended) return false;
  if (now < p.deadline && !operator) return false;
  p.ended = Math.min(now, p.deadline);
  if (now < p.deadline) {
    p.operator = operator;
    p.reason = reason;
  }
  delete p.used;
  if (p.reason || (p.anonymous && p.voters < 3)) {
    p.counts.fill(0);
    p.voters = 0;
    delete p.named;
  }
  p.dirty = true;
  return true;
}

export function refresh(p: Poll, now: number, missingRole = false) {
  let changed = false;
  if (!p.ended && !p.paused && missingRole) {
    p.paused = true;
    p.dirty = changed = true;
  }
  if (settle(p, now)) changed = true;
  if (p.ended && p.named && now >= p.ended + month) {
    delete p.named;
    p.dirty = changed = true;
  }
  return changed;
}

export function results(p: Poll) {
  if (!p.ended || p.reason || (p.anonymous && p.voters < 3)) return null;
  const best = Math.max(...p.counts);
  return {
    total: p.counts.reduce((a, b) => a + b, 0),
    leaders: p.counts.flatMap((n, i) => (n && n === best ? [i + 1] : [])),
    percentages: p.counts.map((n) => (p.voters ? ((100 * n) / p.voters).toFixed(1) : '0.0')),
  };
}

export function atomic(file: string, value: unknown) {
  const temp = file + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flush: true });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

export class Store {
  root: string;
  // Never retain ballot contents between interactions.
  dirty = new Set<string>();
  due = new Map<string, number>();
  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true });
    for (const guild of readdirSync(root).filter((n) => /^\d+$/.test(n))) {
      for (const id of this.ids(guild)) {
        try {
          this.track(guild, this.read(guild, id));
        } catch {
          console.warn('[poll] Cannot open poll', guild, id);
        }
      }
    }
  }

  ids(guild: string) {
    const dir = join(this.root, guild);
    return existsSync(dir)
      ? readdirSync(dir)
          .filter((n) => /^[a-f0-9]{16}\.json$/.test(n))
          .map((n) => n.slice(0, 16))
      : [];
  }

  zone(guild: string, value?: string) {
    const file = join(this.root, guild + '.json');
    if (value) atomic(file, value);
    if (!existsSync(file)) return 'Asia/Taipei';
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof parsed === 'string') {
        new Intl.DateTimeFormat('en', { timeZone: parsed });
        return parsed;
      }
    } catch {
      /* Fall back to default time zone on corrupt or invalid file. */
    }
    return 'Asia/Taipei';
  }

  read(guild: string, id: string): Poll {
    if (!/^[a-f0-9]{16}$/.test(id)) throw new Error('Invalid poll');
    return JSON.parse(readFileSync(join(this.root, guild, id + '.json'), 'utf8'));
  }

  save(guild: string, p: Poll) {
    mkdirSync(join(this.root, guild), { recursive: true });
    atomic(join(this.root, guild, p.id + '.json'), p);
    this.track(guild, p);
  }

  private track(guild: string, p: Poll) {
    const key = guild + ':' + p.id;
    if (p.dirty && p.message) this.dirty.add(key);
    else this.dirty.delete(key);
    if (!p.ended) this.due.set(key, p.deadline);
    else if (p.named) this.due.set(key, p.ended + month);
    else this.due.delete(key);
  }
}
