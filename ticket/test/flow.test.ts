import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelType, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';

import { TicketStore } from '../src/store.ts';
import { GuildMutex } from '../src/mutex.ts';
import { openTicket, type GuildChannelLike, type OpenGuildLike } from '../src/open.ts';
import {
  claimTicket,
  closeTicket,
  deleteTicket,
  reopenTicket,
  unclaimTicket,
  type LifecycleGuildLike,
  type TicketChannelLike,
} from '../src/lifecycle.ts';
import { HOUR_MS, runAutoCloseSweep } from '../src/autoclose.ts';
import type { StaffMemberLike } from '../src/staff.ts';

interface FakeChannel extends GuildChannelLike, Omit<TicketChannelLike, 'name' | 'send'> {
  deleted: boolean;
  locked: boolean;
  archived: boolean;
  sentMessages: Array<{ id: string; payload: unknown }>;
  overwriteEdits: Array<{ id: string; options: Record<string, boolean | null> }>;
  addedMembers: string[];
  removedMembers: string[];
  failRename?: boolean;
  deleteError?: unknown;
}

function createFakeGuild(guildId: string) {
  let seq = 1;
  const channels = new Map<string, FakeChannel>();
  const dmMessages: Array<{ userId: string; payload: unknown }> = [];

  function makeChannel(opts: {
    id?: string;
    name: string;
    type: number;
    parentId?: string | null;
    isThread?: boolean;
  }): FakeChannel {
    const id = opts.id ?? `ch-${seq++}`;
    const sentMessages: Array<{ id: string; payload: unknown }> = [];
    const overwriteEdits: Array<{ id: string; options: Record<string, boolean | null> }> = [];
    const addedMembers: string[] = [];
    const removedMembers: string[] = [];

    const ch: FakeChannel = {
      id,
      name: opts.name,
      type: opts.type,
      parentId: opts.parentId ?? null,
      deleted: false,
      locked: false,
      archived: false,
      sentMessages,
      overwriteEdits,
      addedMembers,
      removedMembers,
      isThread: () => Boolean(opts.isThread),
      async setName(newName: string) {
        if (ch.failRename) throw new Error('Rate limited');
        ch.name = newName;
      },
      async send(payload: unknown) {
        const msgId = `msg-${seq++}`;
        sentMessages.push({ id: msgId, payload });
        return { id: msgId };
      },
      async delete() {
        if (ch.deleteError) throw ch.deleteError;
        ch.deleted = true;
        channels.delete(id);
      },
      permissionOverwrites: {
        async edit(targetId, options) {
          overwriteEdits.push({ id: targetId, options });
        },
      },
      members: {
        async add(userId) {
          addedMembers.push(userId);
        },
        async remove(userId) {
          removedMembers.push(userId);
        },
      },
      async setLocked(val: boolean) {
        ch.locked = val;
      },
      async setArchived(val: boolean) {
        ch.archived = val;
      },
      messages: {
        async fetch(arg: unknown) {
          if (typeof arg === 'string') {
            const found = sentMessages.find((m) => m.id === arg);
            return {
              async edit(newPayload: unknown) {
                if (found) found.payload = newPayload;
              },
            };
          }
          // Paginated fetch for transcript
          const items = sentMessages.map((m, idx) => ({
            id: m.id,
            author: { tag: 'User#0001', bot: false },
            createdTimestamp: 1_700_000_000_000 + idx * 1000,
            content:
              typeof (m.payload as { content?: unknown })?.content === 'string'
                ? ((m.payload as { content: string }).content)
                : '',
            attachments: { values: () => [] },
            embeds: [],
          }));
          return {
            size: items.length,
            values: () => items,
            last: () => items[items.length - 1],
          };
        },
      } as FakeChannel['messages'],
      threads: {
        async create(threadOpts) {
          const thread = makeChannel({
            name: threadOpts.name,
            type: ChannelType.PrivateThread,
            parentId: id,
            isThread: true,
          });
          channels.set(thread.id, thread);
          return thread as unknown as {
            id: string;
            name: string;
            members: { add(u: string): Promise<unknown> };
            send(p: unknown): Promise<{ id: string }>;
          };
        },
      },
    };
    return ch;
  }

  const guild: OpenGuildLike & LifecycleGuildLike = {
    id: guildId,
    name: 'Test Server',
    preferredLocale: 'en-US',
    roles: { everyone: { id: guildId } },
    members: { me: { id: 'bot-1' } },
    client: {
      users: {
        async fetch(userId: string) {
          return {
            async send(payload: unknown) {
              dmMessages.push({ userId, payload });
            },
          };
        },
      },
    },
    channels: {
      cache: {
        values: () => channels.values(),
      },
      async fetch(id?: string) {
        if (!id) return channels;
        return channels.get(id) ?? null;
      },
      async create(opts: Record<string, unknown>) {
        const ch = makeChannel({
          name: String(opts.name ?? 'unnamed'),
          type: Number(opts.type ?? ChannelType.GuildText),
          parentId: typeof opts.parent === 'string' ? opts.parent : null,
        });
        channels.set(ch.id, ch);
        return ch;
      },
    },
  };

  return { guild, channels, dmMessages, makeChannel };
}

describe('ticket lifecycle flows', () => {
  it('runs open -> claim -> unclaim -> close -> reopen -> delete in channel mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-flow-ch-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      const { guild, channels, dmMessages, makeChannel } = createFakeGuild('g-channel');

      const logChannel = makeChannel({ id: 'log-1', name: 'ticket-logs', type: ChannelType.GuildText });
      const transcriptChannel = makeChannel({
        id: 'trans-1',
        name: 'transcripts',
        type: ChannelType.GuildText,
      });
      channels.set(logChannel.id, logChannel);
      channels.set(transcriptChannel.id, transcriptChannel);

      await store.update('g-channel', (d) => {
        d.settings.mode = 'channel';
        d.settings.supportRoleIds = ['role-staff'];
        d.settings.claimEnabled = true;
        d.settings.logEnabled = true;
        d.settings.logChannelId = logChannel.id;
        d.settings.transcriptEnabled = true;
        d.settings.transcriptChannelId = transcriptChannel.id;
        d.settings.dmTranscript = true;
      });

      const openerMember: StaffMemberLike = { permissions: { has: () => false }, roles: [] };
      const staffMember: StaffMemberLike = { permissions: { has: () => false }, roles: ['role-staff'] };
      const adminMember: StaffMemberLike = {
        permissions: { has: (p) => p === PermissionFlagsBits.ManageChannels },
        roles: [],
      };

      // 1. Open (concurrent double-click only opens one because of mutex + limit 1)
      const [open1, open2] = await Promise.all([
        openTicket(guild, 'user-1', null, [{ questionId: 'subject', label: 'Subject', value: 'Help!' }], {
          store,
          mutex,
        }),
        openTicket(guild, 'user-1', null, [], { store, mutex }),
      ]);
      assert.equal(open1.ok, true);
      assert.equal(open2.ok, false);
      if (!open1.ok) return;

      const ticketChannel = channels.get(open1.channelId)!;
      assert.equal(ticketChannel.name, 'ticket-0001');
      assert.equal(ticketChannel.sentMessages.length, 1);

      // Category "Tickets" was created and saved as default
      const afterOpen = await store.get('g-channel');
      assert.ok(afterOpen.settings.categoryId);
      assert.equal(channels.get(afterOpen.settings.categoryId!)?.name, 'Tickets');

      // 2. Claim & Unclaim
      const nonStaffClaim = await claimTicket(guild, ticketChannel, 'user-1', openerMember, {
        store,
        mutex,
      });
      assert.deepEqual(nonStaffClaim, { ok: false, reason: 'staff_only' });

      const staffClaim = await claimTicket(guild, ticketChannel, 'staff-1', staffMember, {
        store,
        mutex,
      });
      assert.deepEqual(staffClaim, { ok: true });
      assert.equal((await store.get('g-channel')).tickets[ticketChannel.id].claimedBy, 'staff-1');

      // Another staff without ManageChannels cannot unclaim
      const otherStaffUnclaim = await unclaimTicket(guild, ticketChannel, 'staff-2', staffMember, {
        store,
        mutex,
      });
      assert.deepEqual(otherStaffUnclaim, { ok: false, reason: 'denied' });

      // Admin with ManageChannels can unclaim
      const adminUnclaim = await unclaimTicket(guild, ticketChannel, 'admin-1', adminMember, {
        store,
        mutex,
      });
      assert.deepEqual(adminUnclaim, { ok: true });
      assert.equal((await store.get('g-channel')).tickets[ticketChannel.id].claimedBy, null);

      // 3. Close (opener can close; simulate rename rate-limit failure does not block close)
      ticketChannel.failRename = true;
      const closeRes = await closeTicket(guild, ticketChannel, 'user-1', openerMember, {
        store,
        mutex,
      });
      assert.deepEqual(closeRes, { ok: true });
      assert.equal((await store.get('g-channel')).tickets[ticketChannel.id].status, 'closed');
      assert.ok(
        ticketChannel.overwriteEdits.some(
          (e) => e.id === 'user-1' && e.options.ViewChannel === false,
        ),
      );
      assert.equal(transcriptChannel.sentMessages.length, 1);
      assert.equal(dmMessages.length, 1);
      assert.equal(dmMessages[0].userId, 'user-1');

      // 4. Reopen (non-staff denied; staff allowed)
      ticketChannel.failRename = false;
      const nonStaffReopen = await reopenTicket(guild, ticketChannel, 'user-1', openerMember, {
        store,
        mutex,
      });
      assert.deepEqual(nonStaffReopen, { ok: false, reason: 'staff_only' });

      const staffReopen = await reopenTicket(guild, ticketChannel, 'staff-1', staffMember, {
        store,
        mutex,
      });
      assert.deepEqual(staffReopen, { ok: true });
      assert.equal(ticketChannel.name, 'ticket-0001');
      assert.equal((await store.get('g-channel')).tickets[ticketChannel.id].status, 'open');

      // 5. Delete (non-staff denied; staff deletes channel & drops record)
      const nonStaffDelete = await deleteTicket(guild, ticketChannel, 'user-1', openerMember, {
        store,
        mutex,
      });
      assert.deepEqual(nonStaffDelete, { ok: false, reason: 'staff_only' });

      const staffDelete = await deleteTicket(guild, ticketChannel, 'staff-1', staffMember, {
        store,
        mutex,
      });
      assert.deepEqual(staffDelete, { ok: true });
      assert.equal(ticketChannel.deleted, true);
      assert.equal((await store.get('g-channel')).tickets[ticketChannel.id], undefined);

      // Log channel received entries for opened, claimed, unclaimed, closed, reopened, deleted
      assert.equal(logChannel.sentMessages.length, 6);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('runs open -> close -> reopen -> delete in thread mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-flow-th-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      const { guild, channels, makeChannel } = createFakeGuild('g-thread');

      const panelChannel = makeChannel({
        id: 'panel-1',
        name: 'support',
        type: ChannelType.GuildText,
      });
      channels.set(panelChannel.id, panelChannel);

      await store.update('g-thread', (d) => {
        d.settings.mode = 'thread';
        d.settings.panelChannelId = panelChannel.id;
        d.settings.supportRoleIds = ['role-staff'];
      });

      const openerMember: StaffMemberLike = { permissions: { has: () => false }, roles: [] };
      const staffMember: StaffMemberLike = { permissions: { has: () => false }, roles: ['role-staff'] };

      // 1. Open private thread
      const openRes = await openTicket(guild, 'user-2', null, [], { store, mutex });
      assert.equal(openRes.ok, true);
      if (!openRes.ok) return;

      const thread = channels.get(openRes.channelId)!;
      assert.equal(thread.name, 'ticket-0001');
      assert.equal(thread.isThread?.(), true);
      assert.deepEqual(thread.addedMembers, ['user-2']);
      assert.equal(thread.sentMessages.length, 1);

      // 2. Close -> remove opener, rename, post closed msg, lock + archive
      const closeRes = await closeTicket(guild, thread, 'user-2', openerMember, { store, mutex });
      assert.deepEqual(closeRes, { ok: true });
      assert.deepEqual(thread.removedMembers, ['user-2']);
      assert.equal(thread.name, 'closed-0001');
      assert.equal(thread.locked, true);
      assert.equal(thread.archived, true);
      assert.equal(thread.sentMessages.length, 2);

      // 3. Reopen -> unarchive, unlock, add opener, rename back, ping opener
      const reopenRes = await reopenTicket(guild, thread, 'staff-1', staffMember, { store, mutex });
      assert.deepEqual(reopenRes, { ok: true });
      assert.equal(thread.archived, false);
      assert.equal(thread.locked, false);
      assert.deepEqual(thread.addedMembers, ['user-2', 'user-2']);
      assert.equal(thread.name, 'ticket-0001');
      assert.equal(thread.sentMessages.length, 3);

      // 4. Delete -> delete thread & drop record
      const deleteRes = await deleteTicket(guild, thread, 'staff-1', staffMember, { store, mutex });
      assert.deepEqual(deleteRes, { ok: true });
      assert.equal(thread.deleted, true);
      assert.equal((await store.get('g-thread')).tickets[thread.id], undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deleteTicket keeps record on delete failure and drops record on UnknownChannel (10003)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-flow-del-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      const { guild, channels, makeChannel } = createFakeGuild('g-del');

      const logChannel = makeChannel({ id: 'log-1', name: 'ticket-logs', type: ChannelType.GuildText });
      channels.set(logChannel.id, logChannel);

      await store.update('g-del', (d) => {
        d.settings.supportRoleIds = ['role-staff'];
        d.settings.logEnabled = true;
        d.settings.logChannelId = logChannel.id;
      });

      const staffMember: StaffMemberLike = { permissions: { has: () => false }, roles: ['role-staff'] };
      const openRes = await openTicket(guild, 'user-1', null, [], { store, mutex });
      assert.equal(openRes.ok, true);
      if (!openRes.ok) return;

      const ticketChannel = channels.get(openRes.channelId)!;
      const warnings: string[] = [];
      const logger = { warn: (m: string) => warnings.push(m), error: () => {} };

      // Non-10003 failure keeps record, logs warn, does not post deleted log
      ticketChannel.deleteError = Object.assign(new Error('Missing Permissions'), { code: 50013 });
      const failedRes = await deleteTicket(guild, ticketChannel, 'staff-1', staffMember, {
        store,
        mutex,
        logger,
      });
      assert.deepEqual(failedRes, { ok: false, reason: 'delete_failed' });
      assert.ok((await store.get('g-del')).tickets[ticketChannel.id]);
      assert.equal(warnings.length, 1);
      assert.equal(logChannel.sentMessages.length, 1); // only the 'opened' log

      // 10003 Unknown Channel means already gone -> drops record, posts deleted log, returns ok:true
      ticketChannel.deleteError = Object.assign(new Error('Unknown Channel'), {
        code: RESTJSONErrorCodes.UnknownChannel,
      });
      const goneRes = await deleteTicket(guild, ticketChannel, 'staff-1', staffMember, {
        store,
        mutex,
        logger,
      });
      assert.deepEqual(goneRes, { ok: true });
      assert.equal((await store.get('g-del')).tickets[ticketChannel.id], undefined);
      assert.equal(logChannel.sentMessages.length, 2); // 'opened' + 'deleted'
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('auto-close only drops ticket record on null or UnknownChannel (10003), not transient errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-flow-ac-fetch-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      const { guild } = createFakeGuild('g-ac-fetch');
      const base = 1_700_000_000_000;

      await store.update('g-ac-fetch', (d) => {
        d.settings.autoCloseEnabled = true;
        d.settings.autoCloseIdleHours = 24;
        d.settings.autoCloseWarnHours = 6;
        d.tickets['ch-missing'] = {
          number: 1,
          openerId: 'u1',
          typeId: null,
          status: 'open',
          claimedBy: null,
          createdAt: base,
          closedAt: null,
          closedBy: null,
          lastActivityAt: base,
          warnedAt: null,
          formAnswers: [],
          welcomeMessageId: null,
          mode: 'channel',
        };
      });

      const warnings: string[] = [];
      const logger = { warn: (m: string) => warnings.push(m), error: () => {} };
      const client = { guilds: { cache: new Map([[guild.id, guild]]) } };

      // Transient API error -> warn and keep record
      let fetchError: unknown = Object.assign(new Error('Service Unavailable'), { code: 500 });
      guild.channels.fetch = async () => {
        throw fetchError;
      };

      await runAutoCloseSweep({
        getClient: () => client,
        store,
        mutex,
        logger,
        now: () => base + 25 * HOUR_MS,
      });
      assert.ok((await store.get('g-ac-fetch')).tickets['ch-missing']);
      assert.equal(warnings.length, 1);

      // 10003 Unknown Channel -> drop stale record
      fetchError = Object.assign(new Error('Unknown Channel'), {
        code: RESTJSONErrorCodes.UnknownChannel,
      });
      await runAutoCloseSweep({
        getClient: () => client,
        store,
        mutex,
        logger,
        now: () => base + 25 * HOUR_MS,
      });
      assert.equal((await store.get('g-ac-fetch')).tickets['ch-missing'], undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('auto-close re-checks inactivity inside mutex and skips if activity arrived in between', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-flow-ac-race-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      const { guild, channels } = createFakeGuild('g-ac-race');
      const base = 1_700_000_000_000;
      const nowMs = base + 25 * HOUR_MS;

      await store.update('g-ac-race', (d) => {
        d.settings.autoCloseEnabled = true;
        d.settings.autoCloseIdleHours = 24;
        d.settings.autoCloseWarnHours = 6;
      });

      const openRes = await openTicket(guild, 'u1', null, [], {
        store,
        mutex,
        now: () => base,
      });
      assert.equal(openRes.ok, true);
      if (!openRes.ok) return;

      const ticketChannel = channels.get(openRes.channelId)!;
      const initialMessages = ticketChannel.sentMessages.length;

      // Simulate a user message updating lastActivityAt between sweep decision and closeTicket lock
      const origFetch = guild.channels.fetch.bind(guild.channels);
      guild.channels.fetch = async (id?: string) => {
        if (id === ticketChannel.id) {
          await store.update('g-ac-race', (d) => {
            d.tickets[ticketChannel.id].lastActivityAt = nowMs - 1000;
            d.tickets[ticketChannel.id].warnedAt = null;
          });
        }
        return origFetch(id);
      };

      const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
      await runAutoCloseSweep({
        getClient: () => client,
        store,
        mutex,
        now: () => nowMs,
      });

      // Ticket must remain open and untouched
      const afterSweep = (await store.get('g-ac-race')).tickets[ticketChannel.id];
      assert.equal(afterSweep.status, 'open');
      assert.equal(ticketChannel.sentMessages.length, initialMessages);

      // Direct closeTicket call with autoClose also returns not_idle
      const direct = await closeTicket(
        guild,
        ticketChannel,
        null,
        null,
        { store, mutex, now: () => nowMs },
        { asBot: true, autoClose: { nowMs } },
      );
      assert.deepEqual(direct, { ok: false, reason: 'not_idle' });
      assert.equal((await store.get('g-ac-race')).tickets[ticketChannel.id].status, 'open');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
