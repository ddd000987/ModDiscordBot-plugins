import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelType, Events, MessageFlags, PermissionFlagsBits } from 'discord.js';
import plugin from '../src/index.ts';
import { Store, create } from '../src/model.ts';
import { ballot } from '../src/ui.ts';

test('A private menu belongs to its viewer and role checks repeat after selection', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'poll-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const db = new Store(join(data, 'plugin-data', 'poll'));
  const p = create(
    {
      anonymous: true,
      channel: '11',
      locale: 'en',
      zone: 'Asia/Taipei',
      title: 'Game?',
      options: ['Chess', 'Go'],
      max: 1,
      description: '',
      all: false,
      include: ['9'],
      exclude: [],
    },
    Date.now() + 600000,
  );
  db.save('22', p);
  let interact!: (i: unknown) => Promise<void>;
  const permissions = { has: (bit: bigint) => bit !== PermissionFlagsBits.ManageGuild };
  const roleCache = new Map([['9', true]]);
  const guild = {
    id: '22',
    available: true,
    roles: { cache: roleCache },
    channels: {
      cache: new Map([['11', { type: ChannelType.GuildText, permissionsFor: () => permissions }]]),
    },
  };
  const discord = {
    command: () => {},
    state: { status: 'offline' },
    on: (event: string, handler: typeof interact) => {
      if (event === Events.InteractionCreate) interact = handler;
    },
  };
  plugin.apply(
    { paths: { data }, discord, effect: (start: () => () => void) => t.after(start()) } as never,
    {},
  );
  const selected = ballot('en', p, ['1']).components[0].toJSON().components[0];
  assert.ok('custom_id' in selected);
  const message = {
    flags: { has: (n: number) => n === MessageFlags.Ephemeral },
    interactionMetadata: { user: { id: '33' } },
    components: [{ type: 1, components: [{ ...selected, customId: selected.custom_id }] }],
  };
  let result = '';
  const reply = (body: { content: string }) => {
    result = body.content;
  };
  const click = (id: string, action = 'submit') =>
    interact({
      guild,
      user: { id },
      channelId: '11',
      locale: 'en',
      memberPermissions: permissions,
      member: { permissions, roles: { cache: roleCache } },
      message,
      customId: 'poll:' + action + ':' + p.id,
      inCachedGuild: () => true,
      isChatInputCommand: () => false,
      isMessageComponent: () => true,
      isButton: () => true,
      isModalSubmit: () => false,
      isStringSelectMenu: () => false,
      deferReply: () => {},
      deferUpdate: () => {},
      reply,
      editReply: reply,
    });
  await click('44');
  assert.match(result, /Access denied/);
  assert.equal(db.read('22', p.id).voters, 0);
  await click('33', 'vote');
  assert.match(result, /Game/);
  guild.roles.cache = new Map(roleCache);
  roleCache.clear();
  await click('33');
  assert.match(result, /Missing required roles/);
  assert.equal(db.read('22', p.id).voters, 0);
  roleCache.set('9', true);
  await Promise.all([click('33'), click('33')]);
  assert.deepEqual(db.read('22', p.id).counts, [0, 1]);
  assert.match(result, /Already voted/);
});

test('Restores the existing result card on shard resume after an offline deadline', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'poll-resume-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const db = new Store(join(data, 'plugin-data', 'poll'));
  const p = create(
    {
      anonymous: true,
      channel: '11',
      locale: 'en',
      zone: 'Asia/Taipei',
      title: 'Which day?',
      options: ['Fri', 'Sat'],
      max: 1,
      description: '',
      all: false,
      include: [],
      exclude: [],
    },
    Date.now() - 500,
  );
  p.message = '77';
  db.save('22', p);
  const edits: string[] = [];
  const channel = {
    type: ChannelType.GuildText,
    messages: {
      edit: async (id: string) => {
        edits.push(id);
      },
    },
  };
  const guild = {
    id: '22',
    available: true,
    roles: { cache: new Map() },
    channels: { cache: new Map([['11', channel]]) },
  };
  const hooks = new Map<string, () => void>();
  const discord = {
    command: () => {},
    state: { status: 'connecting' },
    on: (name: string, cb: () => void) => hooks.set(name, cb),
    client: { guilds: { cache: new Map([['22', guild]]) } },
  };
  plugin.apply(
    { paths: { data }, discord, effect: (start: () => () => void) => t.after(start()) } as never,
    {},
  );
  const closed = db.read('22', p.id);
  assert.ok(closed.ended && closed.dirty && !closed.used);
  assert.equal(edits.length, 0);
  discord.state.status = 'online';
  hooks.get(Events.ShardResume)!();
  await new Promise((r) => setImmediate(r));
  assert.equal(db.read('22', p.id).dirty, false);
  hooks.get(Events.ShardResume)!();
  assert.deepEqual(edits, ['77']);
});
