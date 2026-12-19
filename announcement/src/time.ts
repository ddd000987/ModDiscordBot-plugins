export interface Rule {
  zone: string;
  mode: 'now' | 'once' | 'daily' | 'weekly' | 'monthly';
  date: string;
  time: string;
  days: string;
  end: string;
}

const day = 86400000;
const clocks = new Map<string, Intl.DateTimeFormat>();
export function local(zone: string, ms: number) {
  let fmt = clocks.get(zone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
    } catch {
      throw Error('zone');
    }
    if (clocks.size >= 32) clocks.clear();
    clocks.set(zone, fmt);
  }
  const [date, time] = fmt.format(ms).split(' ');
  return { date, time };
}

function midnight(date: string) {
  const n = Date.parse(date + 'T00:00Z');
  if (
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(n) ||
    new Date(n).toISOString().slice(0, 10) !== date
  )
    throw Error('date');
  return n;
}

// Sample offsets on both sides of a transition. Round-trip rejects gaps,
// taking the earliest match disambiguates repeated local minutes.
function instant(zone: string, date: string, time: string) {
  const wall = Date.parse(date + 'T' + time + 'Z');
  let first = Infinity;
  for (const sample of [wall - day, wall, wall + day]) {
    const value = local(zone, sample);
    const ms = wall + sample - Date.parse(value.date + 'T' + value.time + 'Z');
    const actual = local(zone, ms);
    if (actual.date === date && actual.time === time) first = Math.min(first, ms);
  }
  return first;
}

export function next(r: Rule, after: number, used = 0): number {
  if (r.mode === 'now') return 0;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) throw Error('time');
  const start = midnight(r.date);
  if (r.mode === 'once') {
    const at = instant(r.zone, r.date, r.time);
    return !used && isFinite(at) && at > after ? at : 0;
  }
  const until = !r.end || /^[1-9]\d{0,8}$/.test(r.end) ? Infinity : midnight(r.end);
  if (r.end && used >= Number(r.end)) return 0;
  if (r.mode === 'weekly' && !/^[1-7](,[1-7])*$/.test(r.days)) throw Error('days');
  if (r.mode === 'monthly' && !/^(last|[1-9]|[12]\d|3[01])$/.test(r.days)) throw Error('days');
  let cursor = Math.max(start, midnight(local(r.zone, after).date));
  for (let i = 0; i < 370 && cursor <= until; i++, cursor += day) {
    const d = new Date(cursor);
    if (r.mode === 'weekly' && !r.days.includes(String(d.getUTCDay() || 7))) continue;
    if (
      r.mode === 'monthly' &&
      (r.days === 'last' ? new Date(cursor + day).getUTCDate() !== 1 : d.getUTCDate() !== Number(r.days))
    )
      continue;
    const at = instant(r.zone, d.toISOString().slice(0, 10), r.time);
    if (isFinite(at) && at > after) return at;
  }
  return 0;
}

export interface Cursor {
  rule: Rule;
  due: number;
  used: number;
}
export function advance(job: Cursor) {
  job.due = next(job.rule, job.due, ++job.used);
}

export function upcoming(job: Cursor) {
  const copy = { ...job };
  const times: number[] = [];
  while (copy.due && times.length < 3) {
    times.push(copy.due);
    advance(copy);
  }
  return times;
}

export function skip(job: Cursor, now: number, paused: boolean) {
  const missed: number[] = [];
  while (job.due && job.due <= now) {
    const following = next(job.rule, job.due, job.used + 1);
    if (!paused && now - job.due <= 900000 && (!following || following > now)) break;
    missed.push(job.due);
    advance(job);
  }
  return missed;
}
