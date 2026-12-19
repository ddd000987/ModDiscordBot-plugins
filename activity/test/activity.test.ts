import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@moddiscordbot/sdk';
import type { Guild } from 'discord.js';
import { Store, rank, midnight, local } from '../src/store.ts';
import plugin, { accept, accessible } from '../src/index.ts';
import { publicPage, report, language } from '../src/reports.ts';

const base = Date.parse('2026-02-01T00:00:00+08:00');
const day = 86400000;
const slot = 300000;
const g = '123';
function setup(s: Store, guild = g) {
  const config = s.get(guild);
  assert.equal(config.enabled, false);
  config.channels = ['1', '2'];
  config.enabled = true;
  s.configure(guild, { config, zone: config.zone, phase: 'preview' }, base);
}
function send(s: Store, user: string, n: number, time: number) {
  for (let i = 0; i < n; i++)
    s.record(g, user, String((i % 2) + 1), user + '-' + time + '-' + i, time, time);
}

test('S1 count once per member per fixed slot across channels, even on redelivery', () => {
  const s = new Store(':memory:');
  setup(s);
  const now = base + 20 * 3600000 + 240000;
  send(s, 'a', 20, now);
  send(s, 'a', 20, now);
  assert.deepEqual(
    { ...s.members(g, base, base + day)[0] },
    { id: 'a', days: 0, slots: 1, score: 1, messages: 20 },
  );
  assert.deepEqual(
    s.breakdown(g, base, base + day, 'channel').map((m) => [m.messages, m.speakers]),
    [
      [10, 1],
      [10, 1],
    ],
  );
  send(s, 'a', 1, now + 60000);
  assert.equal(s.members(g, base, base + day)[0].days, 1);
  s.db.close();
});

test('S2 three-member worked example, daily ranking cap and regulars', () => {
  const s = new Store(':memory:');
  setup(s);
  send(s, 'c', 60, base);
  for (let i = 0; i < 20; i++)
    send(s, 'a', i < 16 ? 2 : 1, base + Math.floor(i / 4) * day + (i % 4) * slot);
  for (let i = 0; i < 30; i++) send(s, 'b', 6, base + 5 * day + i * slot);
  const rows = s.members(g, base, base + 7 * day);
  assert.equal(
    rows.reduce((a, b) => a + b.messages, 0),
    276,
  );
  assert.deepEqual(
    rows.map((r) => [r.id, r.days, r.slots, r.score]),
    [
      ['a', 5, 20, 20],
      ['b', 1, 30, 24],
      ['c', 0, 1, 1],
    ],
  );
  assert.deepEqual(
    [rows.length, rows.filter((r) => r.days).length, rows.filter((r) => r.days >= 3).length],
    [3, 2, 1],
  );
  s.db.close();
});

test('S2 local midnight separates days, DST, ties ignore messages', () => {
  const s = new Store(':memory:');
  setup(s);
  send(s, 'a', 1, base + day - 1);
  send(s, 'a', 2, base + day);
  assert.equal(s.members(g, base, base + 2 * day)[0].days, 0);
  const a = s.members(g, base, base + 2 * day)[0];
  assert.deepEqual(
    rank([a, { ...a, messages: 8 }, { ...a, score: 1 }]).map((r) => r.rank),
    [1, 1, 3],
  );
  const dst = Date.parse('2026-03-08T00:00:00-05:00');
  assert.equal(midnight(dst, 'America/New_York', true) - dst, 23 * 3600000);
  s.db.close();
});

test('S3 allow only human creates and replies, with exact role evidence, without content', () => {
  const c = new Store(':memory:').get(g);
  Object.assign(c, { enabled: true, excluded: ['99'], channels: ['1'] });
  const m = {
    id: '1',
    guild_id: g,
    channel_id: '1',
    author: { id: 'a' },
    member: { roles: [] },
    timestamp: '',
    type: 0,
    get content(): never {
      throw Error('accessed content');
    },
  };
  assert.ok(accept(c, m));
  for (const override of [
    { guild_id: undefined },
    { type: 7 },
    { webhook_id: '2' },
    { author: { id: 'a', bot: true } },
    { member: undefined },
    { member: { roles: ['99'] } },
    { channel_id: '2' },
  ]) {
    const copy = Object.assign(Object.create(m), override);
    assert.equal(accept(c, copy), false);
  }
  assert.ok(accept(c, Object.assign(Object.create(m), { type: 19 })));
  const channel = {
    name: 'ticket-0001',
    type: 0,
    permissionsFor: () => ({ has: () => true }),
    permissionOverwrites: { cache: [] },
  };
  const guild = {
    channels: { cache: new Map([['1', channel]]) },
    members: { me: {} },
    roles: {},
  } as unknown as Guild;
  assert.equal(accessible(guild, '1'), false);
  channel.name = 'general';
  assert.ok(accessible(guild, '1'));
  channel.permissionsFor = () => ({ has: () => false });
  assert.equal(accessible(guild, '1'), false);
});

test('S4 filtered member board removes gaps and keeps ties across pages', async () => {
  const list = Array.from({ length: 15 }, (_, i) => ({
    id: String(i),
    days: i === 0 ? 2 : 1,
    score: 2,
    slots: 2,
    messages: 2,
  }));
  const page = await publicPage(
    list,
    1,
    async (id) => id !== '1',
    (id) => id !== '0',
  );
  assert.equal(page[0].id, '2');
  assert.equal(page[0].rank, 1);
  assert.equal(
    (
      await publicPage(
        list,
        2,
        async () => true,
        () => true,
      )
    ).length,
    5,
  );
});

test('S4 and G1 persistent per-guild settings, hidden users, coverage, expiry, dedup and stale drafts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'activity-'));
  const file = join(dir, 'test.sqlite');
  let s = new Store(file);
  t.after(() => {
    s.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  setup(s);
  setup(s, 'other');
  send(s, 'a', 5, base);
  s.privacy(g, 'a', true);
  const draft = { config: s.get(g), zone: 'UTC', phase: 'confirm' as const };
  const token = s.draft(g, 'u', draft, base);
  s.db.close();
  s = new Store(file);
  s.tick(g, base + 10000, true, [], true);
  assert.ok(s.marks(g, base, base + day).some((m) => m.kind === 'gap'));
  send(s, 'a', 5, base);
  assert.equal(s.members(g, base, base + day, true).length, 0);
  assert.equal(s.members(g, base, base + day, false, 'a')[0].messages, 5);
  assert.equal(s.members('other', base, base + day).length, 0);
  assert.equal(s.read('other', 'u', token, base), undefined);
  assert.equal(s.read(g, 'v', token, base), undefined);
  assert.equal(s.read(g, 'u', token, base + day), undefined);
  s.configure(g, s.read(g, 'u', token, base + 20000)!, base + 20000);
  assert.throws(() => s.configure(g, draft, base + 30000), /stale/);
  assert.equal(s.get(g).zone, 'Asia/Taipei');
  s.tick(g, base + day, true, ['1']);
  assert.equal(s.get(g).zone, 'UTC');
  assert.equal(local(s.days(g)[1].start, s.days(g)[1].zone), '2026-02-01 00:00');
  send(s, 'a', 1, base + day);
  assert.equal(s.members(g, base + day, base + 2 * day).length, 0);
  const embed = await report(
    s,
    { id: g } as Guild,
    s.get(g),
    language('zh-TW'),
    'overview',
    'a',
    base + day + 1,
    7,
    1,
    true,
    () => false,
  );
  const json = JSON.stringify(embed.toJSON());
  assert.match(json, /資料不完整/);
  assert.match(json, /暫停比較/);
  assert.match(json, /時區變更/);
  const c = s.get(g);
  c.enabled = false;
  s.configure(g, { config: c, phase: 'preview', zone: 'UTC' }, base + day + 100);
  send(s, 'a', 1, base + day + 200);
  s.tick(g, base + 62 * day, false, []);
  s.clean(base + 62 * day);
  assert.equal(s.members(g, base, base + 63 * day).length, 0);
  assert.equal(s.days(g).length, 61);
  assert.equal(s.privacy(g, 'a'), true);
  assert.equal(s.privacy('other', 'a'), false);
  s.privacy(g, 'a', false);
  assert.equal(s.privacy(g, 'a'), false);
});

test('G3 three rounds of 3000 synthetic messages in ten minutes', () => {
  const s = new Store(':memory:');
  setup(s);
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < 3000; i++) {
      const at = base + k * day + i * 200;
      s.record(g, String(i % 100), '1', String(k * 3000 + i), at, at);
    }
    const rows = s.members(g, base + k * day, base + (k + 1) * day);
    assert.equal(rows.length, 100);
    assert.ok(rows.every((r) => r.messages === 30 && r.slots === 2 && r.days === 1));
  }
  s.db.close();
});

test('G1 setup requires preview, ownership and live Manage Server on each interaction', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'activity-app-'));
  const handlers = new Map<string, (i: unknown) => Promise<void>>();
  let cleanup: () => void;
  const guild = {
    id: g,
    available: true,
    channels: { cache: new Map() },
    members: { me: {} },
    roles: { cache: new Map() },
  };
  const context = {
    paths: { data: dir },
    discord: {
      client: { isReady: () => true, guilds: { cache: new Map([[g, guild]]) } },
      on: (name: string, fn: (i: unknown) => Promise<void>) => handlers.set(name, fn),
      command: (cmd: { execute: (i: unknown) => Promise<void> }) => handlers.set('slash', cmd.execute),
    },
    effect: (fn: () => () => void) => {
      cleanup = fn();
    },
  };
  plugin.apply(context as unknown as Context, {});
  t.after(() => {
    cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  let reply = '';
  function request(customId = '', admin = true, user = 'u') {
    return handlers.get(customId ? 'interactionCreate' : 'slash')!({
      customId,
      locale: 'en',
      guildId: g,
      user: { id: user },
      guild,
      options: { getSubcommand: () => 'setup', getString: () => null },
      memberPermissions: { has: () => admin },
      inCachedGuild: () => true,
      isChatInputCommand: () => !customId,
      isMessageComponent: () => !!customId,
      deferReply: async () => {},
      deferUpdate: async () => {},
      deferred: true,
      editReply: (data: unknown) => {
        reply = JSON.stringify(data);
      },
    });
  }
  await request();
  const preview = reply.match(/activity:preview:[\w-]+/)![0];
  assert.doesNotMatch(reply, /activity:save:/);
  await request(preview, false);
  assert.match(reply, /Requires Manage Server/);
  await request(preview, true, 'v');
  assert.match(reply, /Expired/);
  await request(preview);
  const save = reply.match(/activity:save:[\w-]+/)![0];
  await request(save, false);
  assert.match(reply, /Requires Manage Server/);
  await request(save);
  assert.match(reply, /Settings saved/);
  await request(save);
  assert.match(reply, /Expired/);
  await request('activity:preview');
  assert.match(reply, /Expired/);
});

test('overview compares complete days only and omits percentage when the prior total is zero', async () => {
  const s = new Store(':memory:');
  setup(s);
  const now = base + 15 * day + 1;
  send(s, 'a', 1, base + 10 * day);
  send(s, 'a', 1, base + 10 * day + slot);
  send(s, 'b', 10, base + 15 * day);
  const guild = { id: g } as Guild;
  const overview = async () =>
    (await report(s, guild, s.get(g), language('en'), 'overview', 'a', now, 7, 1, true, () => true))
      .toJSON()
      .fields!.find((f) => f.name.startsWith('Previous'))!.value;
  const value = await overview();
  assert.match(value, /speakers 0 → 1/);
  assert.match(value, /active members 0 → 1/);
  assert.match(value, /messages 0 → 2/);
  assert.doesNotMatch(value, /%/);
  s.mark(g, base + 3 * day, 'scope');
  assert.match(await overview(), /unavailable/);
  s.db.close();
});
