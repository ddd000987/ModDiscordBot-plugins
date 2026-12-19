import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REST } from 'discord.js';
import plugin from '../src/index.ts';

test('private create → content → preview → duplicate confirmation → one POST, scheduled card survives reload', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'announcement-'));
  const now = Date.parse('2026-05-01T12:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const permissions = { has: () => true };
  const member = { permissions, isCommunicationDisabled: () => false };
  const channel = { type: 0, guildId: '1', permissionsFor: () => permissions };
  const guild = {
    id: '1',
    name: 'Server',
    available: true,
    memberCount: 11,
    client: { token: 'test' },
    channels: { fetch: async () => channel },
    members: { fetch: async () => member, fetchMe: async () => member },
    roles: { fetch: async () => new Map() },
  };
  const listeners: Record<string, (i?: unknown) => Promise<void>> = {};
  let close: () => void = () => {};
  const ctx = {
    paths: { data: dir },
    discord: {
      client: { isReady: () => true, guilds: { cache: new Map([['1', guild]]) } },
      on: (event: string, handler: (typeof listeners)[string]) => (listeners[event] = handler),
      command: (cmd: { execute: (typeof listeners)[string] }) => (listeners.slash = cmd.execute),
    },
    effect: (f: () => () => void) => {
      close = f();
    },
  };
  const posts: unknown[] = [];
  t.mock.method(REST.prototype, 'post', async (_: string, data: unknown) => {
    posts.push(data);
    return { id: '987' };
  });
  async function interact(
    customId = '',
    input: Record<string, string> = {},
    values: string[] = [],
    card = false,
  ) {
    const responses: any[] = [];
    const respond = async (data: unknown) => responses.push(data);
    const submit = Object.keys(input).length > 0;
    const i = {
      guild,
      user: { id: '3' },
      memberPermissions: permissions,
      locale: 'en-US',
      customId,
      values,
      options: {
        getSubcommand: () => 'create',
        getChannel: () => ({ id: '2' }),
        getString: (k: string) => (card && k === 'format' ? 'card' : null),
      },
      fields: { fields: new Map(Object.entries(input)), getTextInputValue: (k: string) => input[k] },
      isChatInputCommand: () => !customId,
      isMessageComponent: () => !submit,
      isModalSubmit: () => submit,
      isAnySelectMenu: () => values.length > 0,
      deferReply: async (d: { flags: number }) => assert.equal(d.flags, 64),
      editReply: respond,
      followUp: respond,
      reply: respond,
      showModal: respond,
    };
    await listeners[customId ? 'interactionCreate' : 'slash'](i);
    return responses;
  }
  const button = (v: any, action: string) =>
    v.components
      .flatMap((r: any) => r.toJSON().components)
      .find((b: any) => b.custom_id?.split(':')[3] === action).custom_id;
  try {
    plugin.apply(ctx as never, {});
    for (const card of [false, true]) {
      let [view] = await interact('', {}, [], card);
      const [body] = await interact(button(view, 'body'));
      [view] = await interact(
        body.toJSON().custom_id,
        card ? { title: 'Card' } : { text: 'Hello @everyone' },
      );
      if (card) {
        const [schedule] = await interact(button(view, 'schedule'), {}, ['once']);
        [view] = await interact(schedule.toJSON().custom_id, { date: '2026-05-01', time: '20:01' });
      }
      const [preview, confirm] = await interact(button(view, 'preview'));
      assert.deepEqual(preview.allowedMentions, { parse: [] });
      const id = button(confirm, 'confirm');
      await Promise.all([interact(id), interact(id)]);
      assert.equal(posts.length, 1);
    }
    close();
    t.mock.timers.tick(60000);
    plugin.apply(ctx as never, {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(posts.length, 2);
    assert.equal((posts[1] as any).body.embeds[0].title, 'Card');
  } finally {
    close();
    rmSync(dir, { recursive: true });
  }
});
