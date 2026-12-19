import { EmbedBuilder, type MessageCreateOptions } from 'discord.js';
import { t } from './i18n.ts';
import type { MemberLogSettings, NotificationStyle } from './settings.ts';

export const NEW_ACCOUNT_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ROLES_FIELD_LENGTH = 1024;
export const MAX_TEXT_CONTENT_LENGTH = 2000;
export const MAX_EMBED_DESCRIPTION_LENGTH = 4096;
export const JOIN_EMBED_COLOR = 0x57f287;
export const LEAVE_EMBED_COLOR = 0xed4245;
export const STATUS_EMBED_COLOR = 0x5865f2;

function clampText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

export interface TemplateContext {
  userId: string;
  displayName: string;
  username: string;
  serverName: string;
  memberCount: number;
}

export interface JoinMemberData {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  createdTimestamp: number;
  guildName: string;
  memberCount: number;
}

export interface LeaveMemberData {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  joinedTimestamp: number | null;
  /** Role IDs excluding @everyone, or null if unknown (e.g. partial member). */
  roleIds: string[] | null;
  guildName: string;
  memberCount: number;
}

/**
 * Render a notification template with single-pass placeholder substitution.
 * Unknown placeholders are left untouched.
 */
export function renderTemplate(template: string, ctx: TemplateContext): string {
  const user = ctx.displayName || ctx.username;
  const map: Record<string, string> = {
    mention: `<@${ctx.userId}>`,
    user,
    tag: ctx.username,
    server: ctx.serverName,
    count: String(ctx.memberCount),
  };

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key: string) =>
    Object.prototype.hasOwnProperty.call(map, key) ? map[key] : full,
  );
}

/**
 * Returns true if the account age at `nowMs` is strictly less than 7 days.
 */
export function isNewAccount(createdTimestamp: number, nowMs: number = Date.now()): boolean {
  return nowMs - createdTimestamp < NEW_ACCOUNT_THRESHOLD_MS;
}

/**
 * Format role IDs as `<@&id>` mentions, truncating cleanly at `maxLength` characters.
 * Returns null if `roleIds` is null or empty.
 */
export function formatRoleMentions(
  roleIds: string[] | null,
  maxLength: number = MAX_ROLES_FIELD_LENGTH,
): string | null {
  if (!roleIds || roleIds.length === 0) return null;

  const mentions = roleIds.map((id) => `<@&${id}>`);
  const full = mentions.join(' ');
  if (full.length <= maxLength) return full;

  const parts: string[] = [];
  let length = 0;
  for (let i = 0; i < mentions.length; i++) {
    const mention = mentions[i];
    const remaining = mentions.length - i;
    const suffix = ` … (+${remaining})`;
    const addedLen = (parts.length > 0 ? 1 : 0) + mention.length;
    if (length + addedLen + suffix.length > maxLength) {
      const finalSuffix = `… (+${remaining})`;
      if (parts.length === 0) {
        return finalSuffix.slice(0, maxLength);
      }
      return `${parts.join(' ')} ${finalSuffix}`;
    }
    parts.push(mention);
    length += addedLen;
  }

  return parts.join(' ');
}

export function buildJoinPayload(
  data: JoinMemberData,
  style: NotificationStyle,
  customMessage: string | null,
  locale: string | null | undefined,
  nowMs: number = Date.now(),
): MessageCreateOptions {
  const template = customMessage ?? t(locale, 'default.join');
  const rendered = renderTemplate(template, {
    userId: data.userId,
    displayName: data.displayName,
    username: data.username,
    serverName: data.guildName,
    memberCount: data.memberCount,
  });

  const newAccount = isNewAccount(data.createdTimestamp, nowMs);
  const allowedMentions = { parse: [] as [], users: [data.userId] };

  if (style === 'text') {
    const warning = newAccount ? `\n${t(locale, 'text.newAccountWarning')}` : '';
    const content = newAccount
      ? `${clampText(rendered, MAX_TEXT_CONTENT_LENGTH - warning.length)}${warning}`
      : clampText(rendered, MAX_TEXT_CONTENT_LENGTH);
    return {
      content,
      allowedMentions,
    };
  }

  const createdUnix = Math.floor(data.createdTimestamp / 1000);
  const embed = new EmbedBuilder()
    .setColor(JOIN_EMBED_COLOR)
    .setAuthor({
      name: data.username,
      iconURL: data.avatarUrl ?? undefined,
    })
    .setDescription(clampText(rendered, MAX_EMBED_DESCRIPTION_LENGTH))
    .addFields(
      { name: t(locale, 'embed.userId'), value: data.userId, inline: true },
      {
        name: t(locale, 'embed.accountCreated'),
        value: `<t:${createdUnix}:F> (<t:${createdUnix}:R>)`,
        inline: true,
      },
    )
    .setFooter({ text: t(locale, 'embed.memberCount', { count: data.memberCount }) })
    .setTimestamp(nowMs);

  if (newAccount) {
    embed.addFields({
      name: t(locale, 'embed.newAccountTitle'),
      value: t(locale, 'embed.newAccountDesc'),
      inline: false,
    });
  }

  if (data.avatarUrl) {
    embed.setThumbnail(data.avatarUrl);
  }

  return {
    embeds: [embed],
    allowedMentions,
  };
}

export function buildLeavePayload(
  data: LeaveMemberData,
  style: NotificationStyle,
  customMessage: string | null,
  locale: string | null | undefined,
  nowMs: number = Date.now(),
): MessageCreateOptions {
  const template = customMessage ?? t(locale, 'default.leave');
  const rendered = renderTemplate(template, {
    userId: data.userId,
    displayName: data.displayName,
    username: data.username,
    serverName: data.guildName,
    memberCount: data.memberCount,
  });

  const allowedMentions = { parse: [] as [] };

  if (style === 'text') {
    return {
      content: clampText(rendered, MAX_TEXT_CONTENT_LENGTH),
      allowedMentions,
    };
  }

  const embed = new EmbedBuilder()
    .setColor(LEAVE_EMBED_COLOR)
    .setAuthor({
      name: data.username,
      iconURL: data.avatarUrl ?? undefined,
    })
    .setDescription(clampText(rendered, MAX_EMBED_DESCRIPTION_LENGTH))
    .addFields({ name: t(locale, 'embed.userId'), value: data.userId, inline: true })
    .setFooter({ text: t(locale, 'embed.memberCount', { count: data.memberCount }) })
    .setTimestamp(nowMs);

  if (data.joinedTimestamp !== null) {
    const joinedUnix = Math.floor(data.joinedTimestamp / 1000);
    embed.addFields({
      name: t(locale, 'embed.timeInServer'),
      value: `<t:${joinedUnix}:R>`,
      inline: true,
    });
  }

  const rolesText = formatRoleMentions(data.roleIds);
  if (rolesText) {
    embed.addFields({
      name: t(locale, 'embed.roles'),
      value: rolesText,
      inline: false,
    });
  }

  if (data.avatarUrl) {
    embed.setThumbnail(data.avatarUrl);
  }

  return {
    embeds: [embed],
    allowedMentions,
  };
}

export function buildStatusEmbed(
  settings: MemberLogSettings,
  locale: string | null | undefined,
): EmbedBuilder {
  const formatEvent = (cfg: MemberLogSettings['join']): string => {
    const state = cfg.enabled ? t(locale, 'status.enabled') : t(locale, 'status.disabled');
    const channel = cfg.channelId ? `<#${cfg.channelId}>` : t(locale, 'status.notSet');
    const msg = cfg.message
      ? cfg.message.length > 200
        ? `${cfg.message.slice(0, 197)}...`
        : cfg.message
      : t(locale, 'status.defaultMessage');
    return [
      `**${state}**`,
      `${t(locale, 'status.channel')}: ${channel}`,
      `${t(locale, 'status.message')}: ${msg}`,
    ].join('\n');
  };

  const styleLabel =
    settings.style === 'text' ? t(locale, 'style.text') : t(locale, 'style.embed');

  return new EmbedBuilder()
    .setColor(STATUS_EMBED_COLOR)
    .setTitle(t(locale, 'status.title'))
    .addFields(
      { name: t(locale, 'status.style'), value: styleLabel, inline: false },
      { name: t(locale, 'status.join'), value: formatEvent(settings.join), inline: false },
      { name: t(locale, 'status.leave'), value: formatEvent(settings.leave), inline: false },
    );
}
