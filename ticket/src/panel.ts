import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type { GuildSettings, TicketRecord } from './settings.ts';
import { parseHexColor } from './settings.ts';
import { formatTicketNumber } from './names.ts';
import { resolveSupportRoles } from './staff.ts';
import { t } from './i18n.ts';

export interface PanelPayload {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

export function buildPanelPayload(
  settings: GuildSettings,
  guildLocale?: string | null,
): PanelPayload {
  const title = settings.panel.title ?? t(guildLocale, 'panel.defaultTitle');
  const description = settings.panel.description ?? t(guildLocale, 'panel.defaultDescription');
  const color = parseHexColor(settings.panel.color);

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title.slice(0, 256))
    .setDescription(description.slice(0, 4096));

  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];

  if (settings.types.length === 0) {
    const label = settings.panel.buttonLabel ?? t(guildLocale, 'panel.defaultButtonLabel');
    const btn = new ButtonBuilder()
      .setCustomId('ticket:open')
      .setLabel(label.slice(0, 80))
      .setStyle(ButtonStyle.Primary);
    if (settings.panel.buttonEmoji) {
      try {
        btn.setEmoji(settings.panel.buttonEmoji);
      } catch {
        // Ignore invalid emoji
      }
    }
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
  } else if (settings.style === 'select') {
    const select = new StringSelectMenuBuilder()
      .setCustomId('ticket:open_select')
      .setPlaceholder(t(guildLocale, 'panel.selectPlaceholder'));

    for (const type of settings.types.slice(0, 25)) {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(type.label.slice(0, 100))
        .setValue(type.id);
      if (type.description) {
        option.setDescription(type.description.slice(0, 100));
      }
      if (type.emoji) {
        try {
          option.setEmoji(type.emoji);
        } catch {
          // Ignore invalid emoji
        }
      }
      select.addOptions(option);
    }

    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  } else {
    const types = settings.types.slice(0, 25);
    for (let i = 0; i < types.length; i += 5) {
      const slice = types.slice(i, i + 5);
      const row = new ActionRowBuilder<ButtonBuilder>();
      for (const type of slice) {
        const btn = new ButtonBuilder()
          .setCustomId(`ticket:open:${type.id}`)
          .setLabel(type.label.slice(0, 80))
          .setStyle(ButtonStyle.Primary);
        if (type.emoji) {
          try {
            btn.setEmoji(type.emoji);
          } catch {
            // Ignore invalid emoji
          }
        }
        row.addComponents(btn);
      }
      components.push(row);
    }
  }

  return { embeds: [embed], components };
}

export interface WelcomeMessagePayload {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions: {
    users: string[];
    roles: string[];
  };
}

export function buildWelcomePayload(
  ticket: TicketRecord,
  settings: GuildSettings,
  guildLocale?: string | null,
): WelcomeMessagePayload {
  const numStr = formatTicketNumber(ticket.number);
  const typeObj = ticket.typeId
    ? settings.types.find((item) => item.id === ticket.typeId)
    : undefined;
  const typeLabel = typeObj?.label ?? t(guildLocale, 'common.none');

  const supportRoles = resolveSupportRoles(settings, ticket.typeId);
  const roleMentions = supportRoles.map((id) => `<@&${id}>`).join(' ');

  const template = settings.panel.welcomeMessage ?? t(guildLocale, 'panel.defaultWelcome');
  const welcomeText = template
    .replace(/\{user\}/g, `<@${ticket.openerId}>`)
    .replace(/\{number\}/g, numStr)
    .replace(/\{type\}/g, typeLabel);

  const mentionLine = [`<@${ticket.openerId}>`, roleMentions].filter(Boolean).join(' ');

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(settings.panel.color))
    .setTitle(t(guildLocale, 'ticket.welcomeTitle', { number: numStr }))
    .setDescription(welcomeText.slice(0, 4096))
    .addFields({
      name: t(guildLocale, 'ticket.fieldOpener'),
      value: `<@${ticket.openerId}>`,
      inline: true,
    });

  if (typeObj) {
    embed.addFields({
      name: t(guildLocale, 'ticket.fieldType'),
      value: typeObj.emoji ? `${typeObj.emoji} ${typeObj.label}` : typeObj.label,
      inline: true,
    });
  }

  if (ticket.claimedBy) {
    embed.addFields({
      name: t(guildLocale, 'ticket.fieldClaimedBy'),
      value: `<@${ticket.claimedBy}>`,
      inline: true,
    });
  }

  for (const answer of ticket.formAnswers) {
    const val = answer.value.trim() || t(guildLocale, 'common.none');
    embed.addFields({
      name: answer.label.slice(0, 256),
      value: val.slice(0, 1024),
      inline: false,
    });
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:close')
      .setLabel(t(guildLocale, 'ticket.buttonClose'))
      .setStyle(ButtonStyle.Danger),
  );

  if (settings.claimEnabled) {
    if (ticket.claimedBy) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId('ticket:unclaim')
          .setLabel(t(guildLocale, 'ticket.buttonUnclaim'))
          .setStyle(ButtonStyle.Secondary),
      );
    } else {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId('ticket:claim')
          .setLabel(t(guildLocale, 'ticket.buttonClaim'))
          .setStyle(ButtonStyle.Success),
      );
    }
  }

  return {
    content: mentionLine,
    embeds: [embed],
    components: [row],
    allowedMentions: {
      users: [ticket.openerId],
      roles: supportRoles,
    },
  };
}

export function buildClosedControlsRow(
  guildLocale?: string | null,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:reopen')
      .setLabel(t(guildLocale, 'ticket.buttonReopen'))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('ticket:delete')
      .setLabel(t(guildLocale, 'ticket.buttonDelete'))
      .setStyle(ButtonStyle.Danger),
  );
}

export interface PanelGuildLike {
  preferredLocale?: string | null;
  channels: {
    fetch(id: string): Promise<unknown>;
  };
}

export interface PanelLogger {
  warn(message: string, ...args: unknown[]): void;
}

/**
 * Re-render the existing panel message in place after panel-related settings change.
 */
export async function refreshPanelMessage(
  guild: PanelGuildLike,
  settings: GuildSettings,
  logger?: PanelLogger,
): Promise<boolean> {
  if (!settings.panelChannelId || !settings.panelMessageId) return false;
  try {
    const channel = (await guild.channels.fetch(settings.panelChannelId)) as {
      messages?: {
        fetch(id: string): Promise<{ edit(payload: unknown): Promise<unknown> }>;
      };
    } | null;
    if (!channel?.messages) return false;
    const msg = await channel.messages.fetch(settings.panelMessageId);
    const payload = buildPanelPayload(settings, guild.preferredLocale);
    await msg.edit(payload);
    return true;
  } catch (err) {
    logger?.warn('Failed to refresh ticket panel message:', err);
    return false;
  }
}
