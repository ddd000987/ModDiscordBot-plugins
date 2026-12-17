import { AttachmentBuilder, EmbedBuilder } from 'discord.js';
import type { GuildSettings, TicketRecord } from './settings.ts';
import { formatTicketNumber, transcriptFilename } from './names.ts';
import { parseHexColor } from './settings.ts';
import { t } from './i18n.ts';

export interface TranscriptAttachment {
  name: string;
  url: string;
}

export interface TranscriptEmbed {
  title?: string | null;
  description?: string | null;
}

export interface TranscriptMessage {
  id: string;
  authorTag: string;
  authorBot: boolean;
  createdTimestamp: number;
  content: string;
  attachments: TranscriptAttachment[];
  embeds: TranscriptEmbed[];
}

export interface TranscriptMetadata {
  guildName: string;
  channelName: string;
  ticketNumber: number;
  openerLabel: string;
  typeLabel: string;
  openedAt: number;
  closedAt: number;
  closedByLabel: string;
  claimedByLabel: string;
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

function safeHref(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return '#';
}

function formatIso(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

export function renderTranscriptHtml(
  meta: TranscriptMetadata,
  messages: readonly TranscriptMessage[],
): string {
  const sorted = [...messages].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const numStr = formatTicketNumber(meta.ticketNumber);

  const rows = sorted
    .map((msg) => {
      const botBadge = msg.authorBot ? '<span class="badge">BOT</span>' : '';
      const contentHtml = msg.content
        ? `<div class="content">${escapeHtml(msg.content).replace(/\r?\n/g, '<br>')}</div>`
        : '';

      const attachmentsHtml =
        msg.attachments.length > 0
          ? `<div class="attachments">${msg.attachments
              .map(
                (att) =>
                  `<a href="${safeHref(att.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(att.name || att.url)}</a>`,
              )
              .join(' ')}</div>`
          : '';

      const embedsHtml =
        msg.embeds.length > 0
          ? `<div class="embeds">${msg.embeds
              .map((emb) => {
                const title = emb.title ? `<div class="embed-title">${escapeHtml(emb.title)}</div>` : '';
                const desc = emb.description
                  ? `<div class="embed-desc">${escapeHtml(emb.description).replace(/\r?\n/g, '<br>')}</div>`
                  : '';
                return `<div class="embed">${title}${desc}</div>`;
              })
              .join('')}</div>`
          : '';

      return [
        '<div class="msg">',
        `  <div class="msg-head"><span class="author">${escapeHtml(msg.authorTag)}</span>${botBadge}<span class="time">${escapeHtml(formatIso(msg.createdTimestamp))}</span></div>`,
        contentHtml ? `  ${contentHtml}` : '',
        attachmentsHtml ? `  ${attachmentsHtml}` : '',
        embedsHtml ? `  ${embedsHtml}` : '',
        '</div>',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Transcript - ticket-${escapeHtml(numStr)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #1e1f22; color: #dbdee1; margin: 0; padding: 24px; }
  .wrap { max-width: 900px; margin: 0 auto; }
  header { background: #2b2d31; border-radius: 8px; padding: 16px 20px; margin-bottom: 16px; }
  header h1 { margin: 0 0 8px; font-size: 20px; color: #f2f3f5; }
  .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 6px 16px; font-size: 13px; color: #b5bac1; }
  .msg { background: #2b2d31; border-radius: 6px; padding: 10px 14px; margin-bottom: 8px; }
  .msg-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 4px; }
  .author { font-weight: 600; color: #f2f3f5; }
  .badge { background: #5865f2; color: #fff; font-size: 10px; padding: 1px 5px; border-radius: 3px; }
  .time { font-size: 12px; color: #949ba4; }
  .content { white-space: pre-wrap; word-break: break-word; line-height: 1.45; }
  .attachments { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px; }
  .attachments a { color: #00a8fc; text-decoration: none; font-size: 13px; }
  .attachments a:hover { text-decoration: underline; }
  .embed { border-left: 3px solid #5865f2; background: #232428; padding: 8px 10px; margin-top: 6px; border-radius: 4px; }
  .embed-title { font-weight: 600; color: #f2f3f5; margin-bottom: 2px; }
  .embed-desc { font-size: 13px; color: #dbdee1; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>${escapeHtml(meta.guildName)} — #${escapeHtml(meta.channelName)} (Ticket #${escapeHtml(numStr)})</h1>
    <div class="meta">
      <div><strong>Opener:</strong> ${escapeHtml(meta.openerLabel)}</div>
      <div><strong>Type:</strong> ${escapeHtml(meta.typeLabel)}</div>
      <div><strong>Opened:</strong> ${escapeHtml(formatIso(meta.openedAt))}</div>
      <div><strong>Closed:</strong> ${escapeHtml(formatIso(meta.closedAt))}</div>
      <div><strong>Closed by:</strong> ${escapeHtml(meta.closedByLabel)}</div>
      <div><strong>Claimed by:</strong> ${escapeHtml(meta.claimedByLabel)}</div>
    </div>
  </header>
  <main>
${rows || '    <div class="msg"><div class="content">(No messages)</div></div>'}
  </main>
</div>
</body>
</html>
`;
}

export interface DiscordMessageLike {
  id: string;
  author?: { tag?: string; username?: string; bot?: boolean } | null;
  createdTimestamp: number;
  content?: string | null;
  attachments?: { values(): Iterable<{ name?: string | null; url: string }> } | null;
  embeds?: ReadonlyArray<{ title?: string | null; description?: string | null }> | null;
}

export interface MessageFetcherChannelLike {
  name?: string;
  messages?: {
    fetch(options: { limit: number; before?: string }): Promise<{
      size: number;
      values(): Iterable<DiscordMessageLike>;
      last(): DiscordMessageLike | undefined;
    }>;
  };
}

export async function fetchAllMessages(
  channel: MessageFetcherChannelLike,
  maxMessages = 2000,
): Promise<TranscriptMessage[]> {
  if (!channel.messages || typeof channel.messages.fetch !== 'function') {
    return [];
  }

  const collected: TranscriptMessage[] = [];
  let before: string | undefined;

  while (collected.length < maxMessages) {
    const batch = await channel.messages.fetch(
      before ? { limit: 100, before } : { limit: 100 },
    );
    if (!batch || batch.size === 0) break;

    let oldestId: string | undefined;
    for (const msg of batch.values()) {
      const attachments: TranscriptAttachment[] = [];
      if (msg.attachments && typeof msg.attachments.values === 'function') {
        for (const att of msg.attachments.values()) {
          attachments.push({ name: att.name ?? att.url, url: att.url });
        }
      }
      const embeds: TranscriptEmbed[] = [];
      if (Array.isArray(msg.embeds)) {
        for (const emb of msg.embeds) {
          if (emb.title || emb.description) {
            embeds.push({ title: emb.title ?? null, description: emb.description ?? null });
          }
        }
      }
      collected.push({
        id: msg.id,
        authorTag: msg.author?.tag ?? msg.author?.username ?? 'Unknown',
        authorBot: Boolean(msg.author?.bot),
        createdTimestamp: msg.createdTimestamp,
        content: msg.content ?? '',
        attachments,
        embeds,
      });
      oldestId = msg.id;
    }

    const last = typeof batch.last === 'function' ? batch.last() : undefined;
    before = last?.id ?? oldestId;
    if (batch.size < 100 || !before) break;
  }

  collected.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  return collected;
}

export interface TranscriptGuildLike {
  name: string;
  preferredLocale?: string | null;
  channels: {
    fetch(id: string): Promise<unknown>;
  };
  client?: {
    users?: {
      fetch(id: string): Promise<{ send(payload: unknown): Promise<unknown> }>;
    };
  };
}

export interface TranscriptLogger {
  warn(message: string, ...args: unknown[]): void;
}

/**
 * Generate HTML transcript if either `transcriptEnabled` or `dmTranscript` is on,
 * post it to the transcript channel (if enabled and configured), and DM it to the opener (if enabled).
 */
export async function generateAndDispatchTranscript(
  guild: TranscriptGuildLike,
  ticketChannel: MessageFetcherChannelLike,
  ticket: TicketRecord,
  settings: GuildSettings,
  closedById: string | null,
  closedAt: number,
  logger?: TranscriptLogger,
): Promise<void> {
  const shouldPostToChannel = settings.transcriptEnabled && Boolean(settings.transcriptChannelId);
  const shouldDm = settings.dmTranscript;
  if (!shouldPostToChannel && !shouldDm) return;

  const locale = guild.preferredLocale;
  const numStr = formatTicketNumber(ticket.number);
  const typeObj = ticket.typeId ? settings.types.find((x) => x.id === ticket.typeId) : undefined;
  const typeLabel = typeObj?.label ?? t(locale, 'common.none');

  let messages: TranscriptMessage[] = [];
  try {
    messages = await fetchAllMessages(ticketChannel);
  } catch (err) {
    logger?.warn(`Failed to fetch messages for transcript of ticket #${numStr}:`, err);
  }

  const html = renderTranscriptHtml(
    {
      guildName: guild.name,
      channelName: ticketChannel.name ?? `ticket-${numStr}`,
      ticketNumber: ticket.number,
      openerLabel: ticket.openerId,
      typeLabel,
      openedAt: ticket.createdAt,
      closedAt,
      closedByLabel: closedById ?? 'System',
      claimedByLabel: ticket.claimedBy ?? 'None',
    },
    messages,
  );

  const filename = transcriptFilename(ticket.number);
  const buffer = Buffer.from(html, 'utf8');

  if (shouldPostToChannel && settings.transcriptChannelId) {
    try {
      const target = (await guild.channels.fetch(settings.transcriptChannelId)) as {
        send?: (payload: unknown) => Promise<unknown>;
        isTextBased?: () => boolean;
      } | null;
      if (target && typeof target.send === 'function' && (!target.isTextBased || target.isTextBased())) {
        const openedUnix = Math.floor(ticket.createdAt / 1000);
        const closedUnix = Math.floor(closedAt / 1000);
        const embed = new EmbedBuilder()
          .setColor(parseHexColor(settings.panel.color))
          .setTitle(t(locale, 'transcript.summaryTitle', { number: numStr }))
          .addFields(
            { name: t(locale, 'transcript.fieldOpener'), value: `<@${ticket.openerId}>`, inline: true },
            { name: t(locale, 'transcript.fieldType'), value: typeLabel, inline: true },
            { name: t(locale, 'transcript.fieldOpenedAt'), value: `<t:${openedUnix}:f>`, inline: true },
            { name: t(locale, 'transcript.fieldClosedAt'), value: `<t:${closedUnix}:f>`, inline: true },
            {
              name: t(locale, 'transcript.fieldClosedBy'),
              value: closedById ? `<@${closedById}>` : 'System',
              inline: true,
            },
            {
              name: t(locale, 'transcript.fieldClaimedBy'),
              value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : t(locale, 'common.none'),
              inline: true,
            },
          );
        const attachment = new AttachmentBuilder(buffer, { name: filename });
        await target.send({ embeds: [embed], files: [attachment] });
      }
    } catch (err) {
      logger?.warn(`Failed to post transcript to channel ${settings.transcriptChannelId}:`, err);
    }
  }

  if (shouldDm && guild.client?.users) {
    try {
      const user = await guild.client.users.fetch(ticket.openerId);
      const attachment = new AttachmentBuilder(buffer, { name: filename });
      await user.send({
        content: t(locale, 'transcript.dmMessage', { number: numStr, guild: guild.name }),
        files: [attachment],
      });
    } catch (err) {
      logger?.warn(`Failed to DM transcript to user ${ticket.openerId}:`, err);
    }
  }
}
