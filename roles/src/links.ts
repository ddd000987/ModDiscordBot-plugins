export interface ParsedMessageLink {
  guildId: string;
  channelId: string;
  messageId: string;
}

const MESSAGE_LINK_RE =
  /^https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/i;

const SNOWFLAKE_RE = /^\d{17,20}$/;

export function isSnowflake(value: string): boolean {
  return SNOWFLAKE_RE.test(value);
}

/**
 * Parses a Discord message URL into guildId, channelId, and messageId.
 */
export function parseMessageLink(input: string): ParsedMessageLink | null {
  const trimmed = input.trim();
  const match = MESSAGE_LINK_RE.exec(trimmed);
  if (!match) return null;
  return {
    guildId: match[1]!,
    channelId: match[2]!,
    messageId: match[3]!,
  };
}

export type MessageTargetResult =
  | { ok: true; guildId: string; channelId: string; messageId: string }
  | { ok: false; reason: 'invalid' | 'wrong-guild' | 'channel-required' };

/**
 * Parses a message link or raw message ID (which requires a channelId) for the given guild.
 */
export function parseMessageTarget(
  input: string,
  expectedGuildId: string,
  channelOptionId?: string | null,
): MessageTargetResult {
  const trimmed = input.trim();
  const link = parseMessageLink(trimmed);
  if (link) {
    if (link.guildId !== expectedGuildId) {
      return { ok: false, reason: 'wrong-guild' };
    }
    return {
      ok: true,
      guildId: link.guildId,
      channelId: link.channelId,
      messageId: link.messageId,
    };
  }

  if (SNOWFLAKE_RE.test(trimmed)) {
    if (!channelOptionId) {
      return { ok: false, reason: 'channel-required' };
    }
    return {
      ok: true,
      guildId: expectedGuildId,
      channelId: channelOptionId,
      messageId: trimmed,
    };
  }

  return { ok: false, reason: 'invalid' };
}

export function buildMessageLink(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}
