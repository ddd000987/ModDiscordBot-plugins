import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Guild } from 'discord.js';

import { render } from '../src/content.ts';
import { next, skip, upcoming, type Rule } from '../src/time.ts';
import { Store, type Job } from '../src/store.ts';
import { deliver, check } from '../src/delivery.ts';
import { panel, modal, translate, forms, key } from '../src/ui.ts';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };

const now = Date.parse('2026-05-01T12:00:00Z');
const rule: Rule = {
  mode: 'weekly',
  zone: 'Asia/Taipei',
  date: '2026-05-01',
  time: '20:00',
  days: '1,3,5',
  end: '',
};
function job(): Job {
  return {
    id: 'abcdef123456',
    guild: '1',
    channel: '2',
    owner: '3',
    version: 0,
    state: 'active',
    roles: [],
    body: { card: false, text: 'hello' },
    rule: { ...rule },
    used: 0,
    due: now,
  };
}

test('weekly, monthly, inclusive stop, pause consumes scheduled count', () => {
  const j = job();
  assert.deepEqual(
    upcoming(j).map((t) => new Date(t).getUTCDate()),
    [1, 4, 6],
  );
  j.rule.end = '2026-05-04';
  assert.equal(upcoming(j).length, 2);
  j.rule.end = '2';
  skip(j, now, true);
  assert.equal(j.used, 1);
  assert.equal(upcoming(j).length, 1);
  const month: Rule = { ...rule, mode: 'monthly', days: '31' };
  const may = next(month, now);
  assert.equal(new Date(next(month, may)).toISOString(), '2026-07-31T12:00:00.000Z');
  assert.equal(
    new Date(next({ ...month, days: 'last' }, may)).toISOString(),
    '2026-06-30T12:00:00.000Z',
  );
});

test('DST gap skipped, fold fires only at first instant', () => {
  const r: Rule = {
    ...rule,
    zone: 'America/New_York',
    mode: 'daily',
    date: '2026-03-08',
    time: '02:30',
  };
  assert.equal(next(r, 0), Date.parse('2026-03-09T06:30Z'));
  r.time = '01:30';
  r.date = '2026-11-01';
  const at = next(r, 0);
  assert.equal(at, Date.parse('2026-11-01T05:30Z'));
  assert.equal(next(r, at), Date.parse('2026-11-02T06:30Z'));
  assert.equal(next({ ...r, mode: 'once' }, at), 0);
});

test('rendered limits, links and notification allowlist', () => {
  const output = render(
    {
      card: true,
      title: '{server}',
      text: '@everyone <@1> <@&2>',
      description: '{date} {time}',
      fields: 'A|B|inline',
      links: 'Join|https://example.org|🌏\nRules|https://example.org',
    },
    ['7'],
    'Server',
    2,
    '#main',
    rule.zone,
    now,
  );
  assert.deepEqual(output.allowedMentions, { parse: [], roles: ['7'], users: [] });
  assert.equal(output.embeds[0].description, '2026-05-01 20:00');
  assert.equal(output.embeds[0].fields?.[0].inline, true);
  assert.equal(output.components[0].components.length, 2);
  const format = (text: string, links = '') =>
    render({ card: false, text, links }, ['7'], 'Server', 1, '#main', rule.zone, now);
  assert.throws(() => format('x'.repeat(1995)), /length/);
  assert.throws(() => format('{constructor}'), /variable/);
  assert.throws(() => format('ok', 'link|http://example.org'), /url/);
});

test('guild and private draft isolation, stale guard, template snapshots', () => {
  const db = new Store(':memory:');
  const j = job();
  j.state = 'draft';
  db.save(j);
  assert.throws(() => db.get('2', j.id), /missing/);
  assert.equal(db.list(j.guild, '9', '', 0).length, 0);
  const stale = db.get('1', j.id);
  db.save(j);
  assert.throws(() => db.save(stale), /stale/);
  db.save({ ...j, id: 'template', state: 'template', version: 0 });
  j.body.text = 'edited';
  db.save(j);
  assert.equal(db.get('1', 'template').body.text, 'hello');
  db.close();
});

test('English and Traditional Chinese modals and panels serialize', () => {
  for (const locale of ['en-US', 'zh-TW']) {
    const t = (k: string) => translate(locale, k);
    const j = job();
    j.body.card = true;
    for (const form of forms) modal(j, form, t).toJSON();
    for (const state of ['active', 'draft', 'paused', 'template'] as const) {
      j.state = state;
      panel(j, t, locale).components.forEach((c) => c.toJSON());
    }
  }
});

const guild = {} as Guild;
const verify = (async () => ({ payload: () => ({}) })) as unknown as typeof check;
const running = () => false;
test('restart catch-up, expired slots, unknown delivery and durable send marker', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'announcement-'));
  const path = join(dir, 'jobs.db');
  t.mock.timers.enable({ apis: ['Date'], now: now + 600000 });
  let count = 0;
  const post = async () => String(++count);
  let db = new Store(path);
  try {
    for (const id of ['late', 'miss', 'unknown', 'sending']) {
      const j = job();
      j.id = id;
      j.rule.mode = 'once';
      j.sending = id === 'sending';
      db.save(j);
    }
    db.close();
    db = new Store(path);
    await deliver(db, guild, db.get('1', 'late'), post, running, verify);
    await deliver(db, guild, db.get('1', 'sending'), post, running, verify);
    await deliver(
      db,
      guild,
      db.get('1', 'unknown'),
      async () => {
        throw Error('timeout');
      },
      running,
      verify,
    );
    t.mock.timers.tick(360000);
    await deliver(db, guild, db.get('1', 'miss'), post, running, verify);
    assert.equal(count, 1);
    assert.equal(db.ready(Date.now()).length, 0);
    for (const id of ['sending', 'unknown', 'miss'])
      assert.equal(db.log(db.get('1', id), 0)[0].status, id === 'miss' ? 'missed' : 'unknown');
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});

test('role failure pauses, explicit rate limits retry twice, multiday catch-up sends only newest', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const db = new Store(':memory:');
  const j = job();
  db.save(j);
  let count = 0;
  const blocked = async () => {
    count++;
    throw { name: 'RateLimitError[route]', retryAfter: 5000 };
  };
  await deliver(db, guild, j, blocked, running, async () => {
    throw Error('roles');
  });
  assert.equal(j.state, 'error');
  assert.equal(j.reason, 'roles');
  assert.equal(count, 0);
  j.state = 'active';
  j.rule.mode = 'daily';
  db.save(j);
  t.mock.timers.tick(86400000 * 3);
  for (let n = 0; n < 4; n++) {
    await deliver(db, guild, j, blocked, running, verify);
    t.mock.timers.tick(5000);
  }
  assert.equal(count, 3);
  assert.equal(j.used, 4);
  assert.equal(db.log(j, 0).filter((e) => e.status === 'missed').length, 3);
  db.close();
});

test('customId uses plugin prefix, i18n keys match, blank lines in fields/links skipped, check maps API errors, findSent finds older entries', async () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zhTW).sort());

  const j = job();
  assert.ok(key(j, 'body').startsWith('announcement:'));

  // Blank lines in fields and links should be ignored
  const out = render(
    {
      card: true,
      title: 'T',
      fields: 'A | B | inline\n   \nC | D',
      links: 'Join | https://example.org\n\nDocs | https://example.org',
    },
    [],
    'Server',
    1,
    '#main',
    rule.zone,
    now,
  );
  assert.equal(out.embeds[0].fields?.length, 2);
  assert.equal(out.components[0].components.length, 2);

  // check() maps Discord API error codes 10003/10007/50001
  const fakeGuild = (err: unknown) =>
    ({
      channels: { fetch: async () => { throw err; } },
    }) as unknown as Guild;
  await assert.rejects(() => check(fakeGuild({ code: 10003 }), j), /channel/);
  await assert.rejects(() => check(fakeGuild({ code: 10007 }), j), /admin/);
  await assert.rejects(() => check(fakeGuild({ code: 50001 }), j), /bot/);

  // findSent locates a sent message even if pushed past page 0
  const db = new Store(':memory:');
  try {
    const entries = Array.from({ length: 12 }, (_, idx) => ({
      due: now + idx * 1000,
      actual: Date.now(),
      channel: '2',
      status: 'sent',
      message: `msg-${idx}`,
    }));
    db.save(j, entries);
    assert.equal(db.findSent(j, 'msg-0')?.message, 'msg-0');
    assert.equal(db.findSent(j, 'missing'), undefined);
  } finally {
    db.close();
  }
});
