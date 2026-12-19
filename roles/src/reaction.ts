import type {
  MessageReaction,
  PartialMessageReaction,
  PartialUser,
  User,
} from 'discord.js';
import { getReactionEmojiKey } from './emoji.ts';
import { buildMessageLink } from './links.ts';
import { checkAssignable, toRoleCheckSubject } from './safety.ts';
import type { GuildRolesData, ReactionEntry, RolesStore, StoreLogger } from './store.ts';

export type AddReactionEntryResult =
  | { ok: true }
  | { ok: false; reason: 'duplicate' };

export function addReactionEntry(
  data: GuildRolesData,
  messageId: string,
  channelId: string,
  entry: ReactionEntry,
): AddReactionEntryResult {
  const existing = data.reactions[messageId];
  if (existing) {
    if (existing.entries.some((e) => e.emojiKey === entry.emojiKey)) {
      return { ok: false, reason: 'duplicate' };
    }
    existing.channelId = channelId;
    existing.entries.push(entry);
    return { ok: true };
  }
  data.reactions[messageId] = {
    channelId,
    entries: [entry],
  };
  return { ok: true };
}

export type RemoveReactionEntryResult =
  | { ok: true; removed: ReactionEntry }
  | { ok: false; reason: 'not-found' };

export function removeReactionEntry(
  data: GuildRolesData,
  messageId: string,
  emojiKey: string,
): RemoveReactionEntryResult {
  const record = data.reactions[messageId];
  if (!record) return { ok: false, reason: 'not-found' };
  const idx = record.entries.findIndex((e) => e.emojiKey === emojiKey);
  if (idx === -1) return { ok: false, reason: 'not-found' };
  const [removed] = record.entries.splice(idx, 1);
  if (record.entries.length === 0) {
    delete data.reactions[messageId];
  }
  return { ok: true, removed: removed! };
}

export function findReactionEntry(
  data: GuildRolesData,
  messageId: string,
  emojiKey: string,
): ReactionEntry | null {
  const record = data.reactions[messageId];
  if (!record) return null;
  return record.entries.find((e) => e.emojiKey === emojiKey) ?? null;
}

/**
 * Finds a cached Discord reaction matching the normalized emoji key (handles
 * Unicode emojis whose cached name includes or omits variation selector U+FE0F).
 */
export function findCachedReactionByEmojiKey<
  T extends { emoji: { id?: string | null; name?: string | null } },
>(reactions: Iterable<T>, emojiKey: string): T | undefined {
  for (const reaction of reactions) {
    if (getReactionEmojiKey(reaction.emoji) === emojiKey) {
      return reaction;
    }
  }
  return undefined;
}

export function removeMessagesFromData(
  data: GuildRolesData,
  messageIds: Iterable<string>,
): boolean {
  let changed = false;
  for (const id of messageIds) {
    if (data.reactions[id]) {
      delete data.reactions[id];
      changed = true;
    }
    if (data.panels[id]) {
      delete data.panels[id];
      changed = true;
    }
    if (data.panelChannels?.[id]) {
      delete data.panelChannels[id];
      changed = true;
    }
  }
  return changed;
}

export interface ListedReactionEntry {
  messageId: string;
  channelId: string;
  link: string;
  emojiDisplay: string;
  roleId: string;
}

export function listReactionEntries(
  data: GuildRolesData,
  guildId: string,
): ListedReactionEntry[] {
  const result: ListedReactionEntry[] = [];
  for (const [messageId, rec] of Object.entries(data.reactions)) {
    const link = buildMessageLink(guildId, rec.channelId, messageId);
    for (const entry of rec.entries) {
      result.push({
        messageId,
        channelId: rec.channelId,
        link,
        emojiDisplay: entry.emojiDisplay,
        roleId: entry.roleId,
      });
    }
  }
  return result;
}

export interface ReactionHandlerDeps {
  store: RolesStore;
  logger: StoreLogger;
}

export async function handleReactionChange(
  action: 'add' | 'remove',
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  deps: ReactionHandlerDeps,
): Promise<void> {
  try {
    if (!user.partial && user.bot) return;

    let resolvedReaction: MessageReaction;
    if (reaction.partial) {
      try {
        resolvedReaction = await reaction.fetch();
      } catch (err) {
        deps.logger.warn('Failed to fetch partial reaction:', err);
        return;
      }
    } else {
      resolvedReaction = reaction;
    }

    let resolvedUser: User | PartialUser = user;
    if (user.partial) {
      try {
        resolvedUser = await user.fetch();
      } catch (err) {
        deps.logger.warn(`Failed to fetch partial user ${user.id}:`, err);
        return;
      }
    }
    if (resolvedUser.bot) return;

    const message = resolvedReaction.message;
    const guild = message.guild;
    if (!guild) return;

    const emojiKey = getReactionEmojiKey(resolvedReaction.emoji);
    if (!emojiKey) return;

    const data = await deps.store.get(guild.id);
    const entry = findReactionEntry(data, message.id, emojiKey);
    if (!entry) return;

    const role = await guild.roles.fetch(entry.roleId).catch(() => null);
    if (!role) {
      deps.logger.warn(
        `Reaction role ${entry.roleId} not found in guild ${guild.id} for message ${message.id}`,
      );
      return;
    }

    const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!botMember) {
      deps.logger.warn(`Could not resolve bot member in guild ${guild.id}`);
      return;
    }

    const check = checkAssignable(
      toRoleCheckSubject(role),
      botMember.roles.highest.position,
      { checkDangerous: true },
    );
    if (!check.ok) {
      deps.logger.warn(
        `Skipping reaction role ${role.id} in guild ${guild.id}: ${check.reason}`,
      );
      return;
    }

    const member = await guild.members.fetch(resolvedUser.id).catch(() => null);
    if (!member) return;

    if (action === 'add') {
      if (!member.roles.cache.has(role.id)) {
        await member.roles.add(role.id, 'Reaction role');
      }
    } else {
      if (member.roles.cache.has(role.id)) {
        await member.roles.remove(role.id, 'Reaction role');
      }
    }
  } catch (err) {
    deps.logger.warn(`Reaction role ${action} failed:`, err);
  }
}
