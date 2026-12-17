import type { GuildSettings } from './settings.ts';
import { t } from './i18n.ts';
import { formatTicketNumber } from './names.ts';

export type TicketLogEvent =
  | 'opened'
  | 'closed'
  | 'autoClosed'
  | 'reopened'
  | 'deleted'
  | 'claimed'
  | 'unclaimed';

export interface LogChannelLike {
  isTextBased?: () => boolean;
  send(payload: { content: string; allowedMentions?: { parse: [] } }): Promise<unknown>;
}

export interface LogGuildLike {
  preferredLocale?: string | null;
  channels: {
    fetch(id: string): Promise<unknown>;
  };
}

export interface LogEntryParams {
  event: TicketLogEvent;
  ticketNumber: number;
  channelId?: string;
  actorId?: string | null;
  typeLabel?: string | null;
  timestampMs?: number;
}

export interface LogLogger {
  warn(message: string, ...args: unknown[]): void;
}

export function formatLogLine(locale: string | null | undefined, params: LogEntryParams): string {
  const num = formatTicketNumber(params.ticketNumber);
  const channel = params.channelId ? `<#${params.channelId}>` : `#${num}`;
  const user = params.actorId ? `<@${params.actorId}>` : 'System';
  const type = params.typeLabel ?? t(locale, 'common.none');
  const unix = Math.floor((params.timestampMs ?? Date.now()) / 1000);
  const time = `<t:${unix}:f>`;

  return t(locale, `log.${params.event}`, {
    number: num,
    channel,
    user,
    type,
    time,
  });
}

export async function postTicketLog(
  guild: LogGuildLike,
  settings: GuildSettings,
  params: LogEntryParams,
  logger?: LogLogger,
): Promise<void> {
  if (!settings.logEnabled || !settings.logChannelId) return;

  try {
    const fetched = await guild.channels.fetch(settings.logChannelId);
    const channel = fetched as LogChannelLike | null;
    if (!channel || typeof channel.send !== 'function') return;
    if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) return;

    const line = formatLogLine(guild.preferredLocale, params);
    await channel.send({
      content: line,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    logger?.warn(`Failed to post ticket log to channel ${settings.logChannelId}:`, err);
  }
}
