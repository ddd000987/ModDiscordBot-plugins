import {
  ActionRowBuilder,
  ChannelType,
  ModalBuilder,
  OverwriteType,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type {
  FormAnswer,
  GuildData,
  GuildSettings,
  TicketRecord,
} from './settings.ts';
import type { TicketStore } from './store.ts';
import type { GuildMutex } from './mutex.ts';
import { chooseCategory, openTicketName, type CategoryCandidate } from './names.ts';
import { resolveSupportRoles } from './staff.ts';
import { buildWelcomePayload } from './panel.ts';
import { postTicketLog, type LogGuildLike } from './log.ts';
import { t } from './i18n.ts';

export interface OpenLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface OpenTicketResult {
  ok: true;
  channelId: string;
  ticket: TicketRecord;
}

export interface OpenTicketLimitError {
  ok: false;
  reason: 'limit';
  existingChannelIds: string[];
  max: number;
}

export interface OpenTicketGenericError {
  ok: false;
  reason: 'type_not_found' | 'panel_channel_missing' | 'create_failed';
}

export type OpenTicketOutcome =
  | OpenTicketResult
  | OpenTicketLimitError
  | OpenTicketGenericError;

/**
 * Return channel IDs of all currently open tickets owned by `userId`.
 * Closed tickets do not count.
 */
export function findUserOpenTicketIds(data: GuildData, userId: string): string[] {
  const result: string[] = [];
  for (const [channelId, record] of Object.entries(data.tickets)) {
    if (record.openerId === userId && record.status === 'open') {
      result.push(channelId);
    }
  }
  return result;
}

export function checkUserTicketLimit(
  data: GuildData,
  userId: string,
): { allowed: true } | { allowed: false; existingChannelIds: string[]; max: number } {
  const openIds = findUserOpenTicketIds(data, userId);
  const max = data.settings.maxOpenPerUser;
  if (openIds.length >= max) {
    return { allowed: false, existingChannelIds: openIds, max };
  }
  return { allowed: true };
}

export function buildOpenFormModal(
  settings: GuildSettings,
  typeId: string | null,
  locale?: string | null,
): ModalBuilder {
  const customId = typeId ? `ticket:form:${typeId}` : 'ticket:form';
  const modal = new ModalBuilder()
    .setCustomId(customId)
    .setTitle(t(locale, 'ticket.formTitle').slice(0, 45));

  const questions = settings.formQuestions.slice(0, 5);
  for (const q of questions) {
    const input = new TextInputBuilder()
      .setCustomId(q.id)
      .setLabel(q.label.slice(0, 45))
      .setStyle(q.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(q.required);
    modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  }

  return modal;
}

export interface GuildChannelLike {
  id: string;
  name: string;
  type: number;
  parentId?: string | null;
  send?: (payload: unknown) => Promise<{ id: string }>;
  threads?: {
    create(options: {
      name: string;
      type: number;
      invitable?: boolean;
      reason?: string;
    }): Promise<ThreadLike>;
  };
}

export interface ThreadLike {
  id: string;
  name: string;
  members: {
    add(userId: string): Promise<unknown>;
  };
  send(payload: unknown): Promise<{ id: string }>;
}

export interface OpenGuildLike extends LogGuildLike {
  id: string;
  roles: {
    everyone: { id: string };
  };
  members: {
    me?: { id: string } | null;
  };
  channels: {
    cache: {
      values(): Iterable<GuildChannelLike>;
    };
    fetch(id?: string): Promise<unknown>;
    create(options: Record<string, unknown>): Promise<GuildChannelLike>;
  };
}

export function collectCategoryCandidates(guild: OpenGuildLike): CategoryCandidate[] {
  const channels = [...guild.channels.cache.values()];
  const childCounts = new Map<string, number>();
  for (const ch of channels) {
    if (ch.parentId) {
      childCounts.set(ch.parentId, (childCounts.get(ch.parentId) ?? 0) + 1);
    }
  }
  const categories: CategoryCandidate[] = [];
  for (const ch of channels) {
    if (ch.type === ChannelType.GuildCategory) {
      categories.push({
        id: ch.id,
        name: ch.name,
        childCount: childCounts.get(ch.id) ?? 0,
      });
    }
  }
  return categories;
}

export async function resolveOrCreateCategory(
  guild: OpenGuildLike,
  preferredId: string | null,
): Promise<{ categoryId: string; saveAsDefault: boolean }> {
  const candidates = collectCategoryCandidates(guild);
  const choice = chooseCategory(candidates, preferredId);
  if (choice.kind === 'existing') {
    return { categoryId: choice.id, saveAsDefault: choice.saveAsDefault };
  }
  const created = await guild.channels.create({
    name: choice.name,
    type: ChannelType.GuildCategory,
  });
  return { categoryId: created.id, saveAsDefault: choice.saveAsDefault };
}

export interface OpenTicketDeps {
  store: TicketStore;
  mutex: GuildMutex;
  botUserId?: string | null;
  logger?: OpenLogger;
  now?: () => number;
}

export async function openTicket(
  guild: OpenGuildLike,
  openerId: string,
  typeId: string | null,
  formAnswers: FormAnswer[],
  deps: OpenTicketDeps,
): Promise<OpenTicketOutcome> {
  return deps.mutex.run(guild.id, async () => {
    const data = await deps.store.get(guild.id, guild.preferredLocale);
    const settings = data.settings;

    const typeObj = typeId ? settings.types.find((item) => item.id === typeId) : null;
    if (typeId && !typeObj) {
      return { ok: false, reason: 'type_not_found' };
    }

    const limitCheck = checkUserTicketLimit(data, openerId);
    if (!limitCheck.allowed) {
      return {
        ok: false,
        reason: 'limit',
        existingChannelIds: limitCheck.existingChannelIds,
        max: limitCheck.max,
      };
    }

    const nextNumber = data.counter + 1;
    const channelName = openTicketName(nextNumber);
    const now = deps.now ? deps.now() : Date.now();
    const supportRoles = resolveSupportRoles(settings, typeObj?.id ?? null);

    let createdChannelId: string;
    let sendWelcome: (payload: unknown) => Promise<{ id: string }>;

    if (settings.mode === 'thread') {
      if (!settings.panelChannelId) {
        return { ok: false, reason: 'panel_channel_missing' };
      }
      let panelChannel: GuildChannelLike | null = null;
      try {
        panelChannel = (await guild.channels.fetch(settings.panelChannelId)) as GuildChannelLike | null;
      } catch {
        panelChannel = null;
      }
      if (!panelChannel?.threads || typeof panelChannel.threads.create !== 'function') {
        return { ok: false, reason: 'panel_channel_missing' };
      }
      try {
        const thread = await panelChannel.threads.create({
          name: channelName,
          type: ChannelType.PrivateThread,
          invitable: false,
        });
        await thread.members.add(openerId);
        createdChannelId = thread.id;
        sendWelcome = (payload) => thread.send(payload);
      } catch (err) {
        deps.logger?.error('Failed to create private ticket thread:', err);
        return { ok: false, reason: 'create_failed' };
      }
    } else {
      try {
        const preferredCategoryId = typeObj?.categoryId ?? settings.categoryId;
        const { categoryId, saveAsDefault } = await resolveOrCreateCategory(
          guild,
          preferredCategoryId,
        );
        if (saveAsDefault && !typeObj?.categoryId) {
          settings.categoryId = categoryId;
        }

        const botId = guild.members.me?.id ?? deps.botUserId ?? null;
        const userPerms = [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
        ];
        const botPerms = [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageRoles,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
        ];

        const overwrites: Array<{
          id: string;
          type: number;
          allow?: bigint[];
          deny?: bigint[];
        }> = [
          {
            id: guild.roles.everyone.id,
            type: OverwriteType.Role,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: openerId,
            type: OverwriteType.Member,
            allow: userPerms,
          },
        ];

        for (const roleId of supportRoles) {
          overwrites.push({
            id: roleId,
            type: OverwriteType.Role,
            allow: userPerms,
          });
        }

        if (botId) {
          overwrites.push({
            id: botId,
            type: OverwriteType.Member,
            allow: botPerms,
          });
        }

        const created = await guild.channels.create({
          name: channelName,
          type: ChannelType.GuildText,
          parent: categoryId,
          permissionOverwrites: overwrites,
        });
        createdChannelId = created.id;
        sendWelcome = (payload) =>
          created.send ? created.send(payload) : Promise.resolve({ id: '' });
      } catch (err) {
        deps.logger?.error('Failed to create ticket channel:', err);
        return { ok: false, reason: 'create_failed' };
      }
    }

    const record: TicketRecord = {
      number: nextNumber,
      openerId,
      typeId: typeObj?.id ?? null,
      status: 'open',
      claimedBy: null,
      createdAt: now,
      closedAt: null,
      closedBy: null,
      lastActivityAt: now,
      warnedAt: null,
      formAnswers,
      welcomeMessageId: null,
      mode: settings.mode,
    };

    try {
      const welcomePayload = buildWelcomePayload(record, settings, guild.preferredLocale);
      const sent = await sendWelcome(welcomePayload);
      if (sent?.id) {
        record.welcomeMessageId = sent.id;
      }
    } catch (err) {
      deps.logger?.warn(`Failed to post welcome message in ticket ${createdChannelId}:`, err);
    }

    data.counter = nextNumber;
    data.tickets[createdChannelId] = record;
    await deps.store.save(guild.id, data);

    await postTicketLog(
      guild,
      settings,
      {
        event: 'opened',
        ticketNumber: record.number,
        channelId: createdChannelId,
        actorId: openerId,
        typeLabel: typeObj?.label ?? null,
        timestampMs: now,
      },
      deps.logger,
    );

    return { ok: true, channelId: createdChannelId, ticket: record };
  });
}
