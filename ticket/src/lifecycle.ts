import { RESTJSONErrorCodes } from 'discord.js';
import type { TicketStore } from './store.ts';
import type { GuildMutex } from './mutex.ts';
import type { StaffMemberLike } from './staff.ts';
import { hasManageChannels, isStaff } from './staff.ts';
import { closedTicketName, openTicketName } from './names.ts';
import { buildClosedControlsRow, buildWelcomePayload } from './panel.ts';
import {
  generateAndDispatchTranscript,
  type MessageFetcherChannelLike,
  type TranscriptGuildLike,
} from './transcript.ts';
import { postTicketLog, type LogGuildLike } from './log.ts';
import { evaluateAutoClose } from './autoclose.ts';
import { t } from './i18n.ts';

export function isUnknownChannelError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === RESTJSONErrorCodes.UnknownChannel
  );
}

export interface LifecycleLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface TicketChannelLike extends MessageFetcherChannelLike {
  id: string;
  name?: string;
  isThread?: () => boolean;
  setName?: (name: string) => Promise<unknown>;
  send?: (payload: unknown) => Promise<unknown>;
  delete?: () => Promise<unknown>;
  permissionOverwrites?: {
    edit(id: string, options: Record<string, boolean | null>): Promise<unknown>;
  };
  members?: {
    add(id: string): Promise<unknown>;
    remove(id: string): Promise<unknown>;
  };
  setLocked?: (locked: boolean) => Promise<unknown>;
  setArchived?: (archived: boolean) => Promise<unknown>;
  messages?: MessageFetcherChannelLike['messages'] & {
    fetch(id: string): Promise<{ edit(payload: unknown): Promise<unknown> }>;
  };
}

export interface LifecycleGuildLike extends LogGuildLike, TranscriptGuildLike {
  id: string;
}

export interface LifecycleDeps {
  store: TicketStore;
  mutex: GuildMutex;
  logger?: LifecycleLogger;
  now?: () => number;
}

export type CloseOutcome =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'already_closed' | 'no_permission' | 'not_idle' };

export type ReopenOutcome =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'already_open' | 'staff_only' };

export type DeleteOutcome =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'staff_only' | 'delete_failed' };

export type ClaimOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_found' | 'disabled' | 'staff_only' | 'already_claimed';
      claimedBy?: string;
    };

export type UnclaimOutcome =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_claimed' | 'denied' };

async function safeRename(
  channel: TicketChannelLike,
  newName: string,
  logger?: LifecycleLogger,
): Promise<void> {
  if (typeof channel.setName !== 'function') return;
  try {
    await channel.setName(newName);
  } catch (err) {
    logger?.warn(`Failed to rename ticket channel ${channel.id} to ${newName}:`, err);
  }
}

async function refreshWelcomeMessage(
  channel: TicketChannelLike,
  welcomeMessageId: string | null,
  payload: unknown,
  logger?: LifecycleLogger,
): Promise<void> {
  if (!welcomeMessageId || !channel.messages) return;
  try {
    const fetchFn = channel.messages.fetch as (
      id: string,
    ) => Promise<{ edit(p: unknown): Promise<unknown> }>;
    const msg = await fetchFn.call(channel.messages, welcomeMessageId);
    if (msg && typeof msg.edit === 'function') {
      await msg.edit(payload);
    }
  } catch (err) {
    logger?.warn(`Failed to update welcome message ${welcomeMessageId}:`, err);
  }
}

export async function closeTicket(
  guild: LifecycleGuildLike,
  channel: TicketChannelLike,
  actorId: string | null,
  member: StaffMemberLike | null,
  deps: LifecycleDeps,
  options: { asBot?: boolean; autoClose?: { nowMs: number } } = {},
): Promise<CloseOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const ticket = data.tickets[channel.id];
    if (!ticket) return { ok: false, reason: 'not_found' };
    if (ticket.status === 'closed') return { ok: false, reason: 'already_closed' };

    if (options.autoClose) {
      const recheck = evaluateAutoClose(ticket, data.settings, options.autoClose.nowMs);
      if (recheck.action !== 'close') {
        return { ok: false, reason: 'not_idle' };
      }
    }

    if (!options.asBot) {
      const isOpener = actorId !== null && actorId === ticket.openerId;
      const staff = isStaff(member, data.settings, ticket.typeId);
      if (!isOpener && !staff) {
        return { ok: false, reason: 'no_permission' };
      }
    }

    const now = deps.now ? deps.now() : Date.now();
    const isThread =
      ticket.mode === 'thread' || (typeof channel.isThread === 'function' && channel.isThread());

    // Generate transcript while channel/thread is still open & readable
    await generateAndDispatchTranscript(
      guild,
      channel,
      ticket,
      data.settings,
      options.asBot ? null : actorId,
      now,
      deps.logger,
    );

    ticket.status = 'closed';
    ticket.closedAt = now;
    ticket.closedBy = options.asBot ? null : actorId;
    await deps.store.save(guild.id, data);

    const locale = guild.preferredLocale;
    const closedText = options.asBot
      ? t(locale, 'ticket.autoClosedBy')
      : t(locale, 'ticket.closedBy', { user: actorId ? `<@${actorId}>` : 'System' });
    const controlsRow = buildClosedControlsRow(locale);

    if (isThread) {
      if (channel.members && typeof channel.members.remove === 'function') {
        try {
          await channel.members.remove(ticket.openerId);
        } catch (err) {
          deps.logger?.warn(`Failed to remove opener from thread ${channel.id}:`, err);
        }
      }
      await safeRename(channel, closedTicketName(ticket.number), deps.logger);
      if (typeof channel.send === 'function') {
        try {
          await channel.send({ content: closedText, components: [controlsRow] });
        } catch (err) {
          deps.logger?.warn(`Failed to post closed message in thread ${channel.id}:`, err);
        }
      }
      if (typeof channel.setLocked === 'function') {
        try {
          await channel.setLocked(true);
        } catch (err) {
          deps.logger?.warn(`Failed to lock thread ${channel.id}:`, err);
        }
      }
      if (typeof channel.setArchived === 'function') {
        try {
          await channel.setArchived(true);
        } catch (err) {
          deps.logger?.warn(`Failed to archive thread ${channel.id}:`, err);
        }
      }
    } else {
      if (channel.permissionOverwrites && typeof channel.permissionOverwrites.edit === 'function') {
        try {
          await channel.permissionOverwrites.edit(ticket.openerId, { ViewChannel: false });
        } catch (err) {
          deps.logger?.warn(`Failed to deny opener view on channel ${channel.id}:`, err);
        }
      }
      await safeRename(channel, closedTicketName(ticket.number), deps.logger);
      if (typeof channel.send === 'function') {
        try {
          await channel.send({ content: closedText, components: [controlsRow] });
        } catch (err) {
          deps.logger?.warn(`Failed to post closed message in channel ${channel.id}:`, err);
        }
      }
    }

    await postTicketLog(
      guild,
      data.settings,
      {
        event: options.asBot ? 'autoClosed' : 'closed',
        ticketNumber: ticket.number,
        channelId: channel.id,
        actorId: options.asBot ? null : actorId,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true };
  });
}

export async function reopenTicket(
  guild: LifecycleGuildLike,
  channel: TicketChannelLike,
  actorId: string,
  member: StaffMemberLike | null,
  deps: LifecycleDeps,
): Promise<ReopenOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const ticket = data.tickets[channel.id];
    if (!ticket) return { ok: false, reason: 'not_found' };
    if (!isStaff(member, data.settings, ticket.typeId)) {
      return { ok: false, reason: 'staff_only' };
    }
    if (ticket.status === 'open') return { ok: false, reason: 'already_open' };

    const now = deps.now ? deps.now() : Date.now();
    const isThread =
      ticket.mode === 'thread' || (typeof channel.isThread === 'function' && channel.isThread());

    if (isThread) {
      if (typeof channel.setArchived === 'function') {
        try {
          await channel.setArchived(false);
        } catch (err) {
          deps.logger?.warn(`Failed to unarchive thread ${channel.id}:`, err);
        }
      }
      if (typeof channel.setLocked === 'function') {
        try {
          await channel.setLocked(false);
        } catch (err) {
          deps.logger?.warn(`Failed to unlock thread ${channel.id}:`, err);
        }
      }
      if (channel.members && typeof channel.members.add === 'function') {
        try {
          await channel.members.add(ticket.openerId);
        } catch (err) {
          deps.logger?.warn(`Failed to re-add opener to thread ${channel.id}:`, err);
        }
      }
    } else if (
      channel.permissionOverwrites &&
      typeof channel.permissionOverwrites.edit === 'function'
    ) {
      try {
        await channel.permissionOverwrites.edit(ticket.openerId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        });
      } catch (err) {
        deps.logger?.warn(`Failed to restore opener permissions on ${channel.id}:`, err);
      }
    }

    await safeRename(channel, openTicketName(ticket.number), deps.logger);

    ticket.status = 'open';
    ticket.closedAt = null;
    ticket.closedBy = null;
    ticket.lastActivityAt = now;
    ticket.warnedAt = null;
    await deps.store.save(guild.id, data);

    if (typeof channel.send === 'function') {
      try {
        await channel.send({
          content: t(guild.preferredLocale, 'ticket.reopenedBy', {
            user: `<@${actorId}>`,
            opener: `<@${ticket.openerId}>`,
          }),
        });
      } catch (err) {
        deps.logger?.warn(`Failed to post reopen message in ${channel.id}:`, err);
      }
    }

    await postTicketLog(
      guild,
      data.settings,
      {
        event: 'reopened',
        ticketNumber: ticket.number,
        channelId: channel.id,
        actorId,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true };
  });
}

export async function deleteTicket(
  guild: LifecycleGuildLike,
  channel: TicketChannelLike,
  actorId: string,
  member: StaffMemberLike | null,
  deps: LifecycleDeps,
): Promise<DeleteOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const ticket = data.tickets[channel.id];
    if (!ticket) return { ok: false, reason: 'not_found' };
    if (!isStaff(member, data.settings, ticket.typeId)) {
      return { ok: false, reason: 'staff_only' };
    }

    if (typeof channel.delete === 'function') {
      try {
        await channel.delete();
      } catch (err) {
        if (!isUnknownChannelError(err)) {
          deps.logger?.warn(`Failed to delete ticket channel ${channel.id}:`, err);
          return { ok: false, reason: 'delete_failed' };
        }
      }
    }

    const ticketNumber = ticket.number;
    const now = deps.now ? deps.now() : Date.now();
    delete data.tickets[channel.id];
    await deps.store.save(guild.id, data);

    await postTicketLog(
      guild,
      data.settings,
      {
        event: 'deleted',
        ticketNumber,
        actorId,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true };
  });
}

export async function claimTicket(
  guild: LifecycleGuildLike,
  channel: TicketChannelLike,
  actorId: string,
  member: StaffMemberLike | null,
  deps: LifecycleDeps,
): Promise<ClaimOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const ticket = data.tickets[channel.id];
    if (!ticket) return { ok: false, reason: 'not_found' };
    if (!data.settings.claimEnabled) return { ok: false, reason: 'disabled' };
    if (!isStaff(member, data.settings, ticket.typeId)) {
      return { ok: false, reason: 'staff_only' };
    }
    if (ticket.claimedBy) {
      return { ok: false, reason: 'already_claimed', claimedBy: ticket.claimedBy };
    }

    const now = deps.now ? deps.now() : Date.now();
    ticket.claimedBy = actorId;
    await deps.store.save(guild.id, data);

    const welcomePayload = buildWelcomePayload(ticket, data.settings, guild.preferredLocale);
    await refreshWelcomeMessage(channel, ticket.welcomeMessageId, welcomePayload, deps.logger);

    await postTicketLog(
      guild,
      data.settings,
      {
        event: 'claimed',
        ticketNumber: ticket.number,
        channelId: channel.id,
        actorId,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true };
  });
}

export async function unclaimTicket(
  guild: LifecycleGuildLike,
  channel: TicketChannelLike,
  actorId: string,
  member: StaffMemberLike | null,
  deps: LifecycleDeps,
): Promise<UnclaimOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const ticket = data.tickets[channel.id];
    if (!ticket) return { ok: false, reason: 'not_found' };
    if (!ticket.claimedBy) return { ok: false, reason: 'not_claimed' };

    const canUnclaim = ticket.claimedBy === actorId || hasManageChannels(member);
    if (!canUnclaim) {
      return { ok: false, reason: 'denied' };
    }

    const now = deps.now ? deps.now() : Date.now();
    ticket.claimedBy = null;
    await deps.store.save(guild.id, data);

    const welcomePayload = buildWelcomePayload(ticket, data.settings, guild.preferredLocale);
    await refreshWelcomeMessage(channel, ticket.welcomeMessageId, welcomePayload, deps.logger);

    await postTicketLog(
      guild,
      data.settings,
      {
        event: 'unclaimed',
        ticketNumber: ticket.number,
        channelId: channel.id,
        actorId,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true };
  });
}
