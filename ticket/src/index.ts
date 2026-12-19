import { definePlugin } from '@moddiscordbot/sdk';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type Interaction,
  type Message,
} from 'discord.js';
import { StoreCorruptError, TicketStore } from './store.ts';
import { GuildMutex } from './mutex.ts';
import { buildPanelPayload } from './panel.ts';
import {
  buildOpenFormModal,
  checkUserTicketLimit,
  openTicket,
  type OpenGuildLike,
  type OpenTicketOutcome,
} from './open.ts';
import {
  claimTicket,
  closeTicket,
  deleteTicket,
  reopenTicket,
  unclaimTicket,
  type LifecycleGuildLike,
  type TicketChannelLike,
} from './lifecycle.ts';
import {
  AUTOCLOSE_INTERVAL_MS,
  runAutoCloseSweep,
  type AutoCloseClientLike,
} from './autoclose.ts';
import {
  buildSettingsView,
  handleSettingsInteraction,
} from './settings-menu.ts';
import { hasManageGuild, isStaff, type StaffMemberLike } from './staff.ts';
import { t } from './i18n.ts';
import type { FormAnswer, PanelStyle, TicketMode } from './settings.ts';

function buildTicketCommand() {
  return new SlashCommandBuilder()
    .setName('ticket')
    .setNameLocalizations({ 'zh-TW': '工單' })
    .setDescription('Configure and manage support tickets')
    .setDescriptionLocalizations({ 'zh-TW': '設定與管理客服工單' })
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setNameLocalizations({ 'zh-TW': '初始設定' })
        .setDescription('Post the ticket panel and save initial settings')
        .setDescriptionLocalizations({ 'zh-TW': '發布開單面板並儲存設定' })
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setNameLocalizations({ 'zh-TW': '頻道' })
            .setDescription('Text channel to post the ticket panel in (default: current)')
            .setDescriptionLocalizations({ 'zh-TW': '發布開單面板的文字頻道（預設為目前頻道）' })
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('category')
            .setNameLocalizations({ 'zh-TW': '類別' })
            .setDescription('Category for new ticket channels')
            .setDescriptionLocalizations({ 'zh-TW': '建立工單頻道的類別' })
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(false),
        )
        .addRoleOption((opt) =>
          opt
            .setName('support_role')
            .setNameLocalizations({ 'zh-TW': '客服身份組' })
            .setDescription('Primary support staff role')
            .setDescriptionLocalizations({ 'zh-TW': '主要客服人員身分組' })
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('mode')
            .setNameLocalizations({ 'zh-TW': '模式' })
            .setDescription('Ticket creation mode')
            .setDescriptionLocalizations({ 'zh-TW': '工單建立模式' })
            .addChoices(
              { name: 'channel', name_localizations: { 'zh-TW': '文字頻道' }, value: 'channel' },
              { name: 'thread', name_localizations: { 'zh-TW': '私人討論串' }, value: 'thread' },
            )
            .setRequired(false),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('form')
            .setNameLocalizations({ 'zh-TW': '表單' })
            .setDescription('Require a modal form before opening a ticket')
            .setDescriptionLocalizations({ 'zh-TW': '開單前是否需填寫表單' })
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('style')
            .setNameLocalizations({ 'zh-TW': '樣式' })
            .setDescription('Panel style when multiple ticket types are configured')
            .setDescriptionLocalizations({ 'zh-TW': '多工單類型的面板樣式' })
            .addChoices(
              { name: 'buttons', name_localizations: { 'zh-TW': '按鈕' }, value: 'buttons' },
              { name: 'select', name_localizations: { 'zh-TW': '下拉選單' }, value: 'select' },
            )
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('settings')
        .setNameLocalizations({ 'zh-TW': '設定' })
        .setDescription('Open the interactive ticket settings menu')
        .setDescriptionLocalizations({ 'zh-TW': '開啟互動式客服工單設定選單' }),
    )
    .toJSON();
}

function formatOpenOutcomeMessage(
  locale: string | null | undefined,
  outcome: OpenTicketOutcome,
): string {
  if (outcome.ok) {
    return t(locale, 'ticket.opened', { channel: `<#${outcome.channelId}>` });
  }
  switch (outcome.reason) {
    case 'limit': {
      const links = outcome.existingChannelIds.map((id) => `<#${id}>`).join(', ');
      return outcome.max === 1
        ? t(locale, 'ticket.alreadyOpen', { channels: links })
        : t(locale, 'ticket.limitReached', { max: outcome.max, channels: links });
    }
    case 'type_not_found':
      return t(locale, 'ticket.typeNotFound');
    case 'panel_channel_missing':
      return t(locale, 'ticket.panelChannelMissing');
    case 'create_failed':
      return t(locale, 'ticket.openFailed');
  }
}

export default definePlugin({
  name: 'ticket',
  inject: ['discord'],
  apply(ctx) {
    const logger = ctx.logger('ticket');
    const store = new TicketStore(ctx.paths.data, logger);
    const mutex = new GuildMutex();

    async function handleSetup(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      if (!interaction.guild || !interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!hasManageGuild(interaction.member as StaffMemberLike | null)) {
        await interaction.reply({
          content: t(locale, 'common.noPermission'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const guild = interaction.guild;
      const targetChannel = interaction.options.getChannel('channel') ?? interaction.channel;
      if (
        !targetChannel ||
        targetChannel.type !== ChannelType.GuildText ||
        !('send' in targetChannel) ||
        typeof targetChannel.send !== 'function'
      ) {
        await interaction.reply({
          content: t(locale, 'setup.invalidChannel'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const category = interaction.options.getChannel('category');
      const supportRole = interaction.options.getRole('support_role');
      const mode = interaction.options.getString('mode') as TicketMode | null;
      const form = interaction.options.getBoolean('form');
      const style = interaction.options.getString('style') as PanelStyle | null;

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      await mutex.run(guild.id, async () => {
        const data = await store.get(guild.id, guild.preferredLocale);
        const oldChannelId = data.settings.panelChannelId;
        const oldMessageId = data.settings.panelMessageId;

        if (category) data.settings.categoryId = category.id;
        if (
          supportRole &&
          supportRole.id !== guild.roles.everyone.id &&
          !data.settings.supportRoleIds.includes(supportRole.id)
        ) {
          data.settings.supportRoleIds = [supportRole.id, ...data.settings.supportRoleIds].slice(
            0,
            10,
          );
        }
        if (mode) data.settings.mode = mode;
        if (form !== null) data.settings.formEnabled = form;
        if (style) data.settings.style = style;

        const panelPayload = buildPanelPayload(data.settings, guild.preferredLocale);
        let postedMessageId: string;
        try {
          const sent = await targetChannel.send(panelPayload);
          postedMessageId = sent.id;
        } catch (err) {
          logger.warn(`Failed to post panel in channel ${targetChannel.id}:`, err);
          await interaction.editReply({
            content: t(locale, 'setup.panelFailed', { channel: `<#${targetChannel.id}>` }),
          });
          return;
        }

        // Delete old panel message if it still exists
        if (oldChannelId && oldMessageId) {
          try {
            const oldChannel = await guild.channels.fetch(oldChannelId);
            if (oldChannel && oldChannel.isTextBased()) {
              const oldMsg = await oldChannel.messages.fetch(oldMessageId);
              await oldMsg.delete();
            }
          } catch {
            // Old panel message or channel may already be gone
          }
        }

        data.settings.panelChannelId = targetChannel.id;
        data.settings.panelMessageId = postedMessageId;
        await store.save(guild.id, data);

        await interaction.editReply({
          content: t(locale, 'setup.success', { channel: `<#${targetChannel.id}>` }),
        });
      });
    }

    async function handleSettingsCommand(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      if (!interaction.guild || !interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!hasManageGuild(interaction.member as StaffMemberLike | null)) {
        await interaction.reply({
          content: t(locale, 'common.noPermission'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const data = await store.get(interaction.guildId, interaction.guild.preferredLocale);
      const view = buildSettingsView('general', data.settings, locale);
      await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
    }

    async function handleOpenTrigger(
      interaction: Interaction,
      typeId: string | null,
    ): Promise<void> {
      if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
      const locale = interaction.locale;
      if (!interaction.guild || !interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const guild = interaction.guild;
      const data = await store.get(guild.id, guild.preferredLocale);

      if (typeId && !data.settings.types.some((item) => item.id === typeId)) {
        await interaction.reply({
          content: t(locale, 'ticket.typeNotFound'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (data.settings.formEnabled && data.settings.formQuestions.length > 0) {
        const limit = checkUserTicketLimit(data, interaction.user.id);
        if (!limit.allowed) {
          const msg = formatOpenOutcomeMessage(locale, {
            ok: false,
            reason: 'limit',
            existingChannelIds: limit.existingChannelIds,
            max: limit.max,
          });
          await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
          return;
        }
        const modal = buildOpenFormModal(data.settings, typeId, locale);
        await interaction.showModal(modal);
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const outcome = await openTicket(
        guild as unknown as OpenGuildLike,
        interaction.user.id,
        typeId,
        [],
        {
          store,
          mutex,
          botUserId: ctx.discord.client.user?.id ?? null,
          logger,
        },
      );
      await interaction.editReply({ content: formatOpenOutcomeMessage(locale, outcome) });
    }

    async function handleFormSubmit(interaction: Interaction): Promise<void> {
      if (!interaction.isModalSubmit()) return;
      const locale = interaction.locale;
      if (!interaction.guild || !interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const typeId = interaction.customId.startsWith('ticket:form:')
        ? interaction.customId.slice('ticket:form:'.length) || null
        : null;

      const guild = interaction.guild;
      const data = await store.get(guild.id, guild.preferredLocale);
      const answers: FormAnswer[] = [];
      for (const q of data.settings.formQuestions.slice(0, 5)) {
        try {
          const val = interaction.fields.getTextInputValue(q.id);
          answers.push({ questionId: q.id, label: q.label, value: val });
        } catch {
          // Question might have been removed while modal was open
        }
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const outcome = await openTicket(
        guild as unknown as OpenGuildLike,
        interaction.user.id,
        typeId,
        answers,
        {
          store,
          mutex,
          botUserId: ctx.discord.client.user?.id ?? null,
          logger,
        },
      );
      await interaction.editReply({ content: formatOpenOutcomeMessage(locale, outcome) });
    }

    async function handleTicketAction(interaction: Interaction): Promise<void> {
      if (!interaction.isButton()) return;
      const locale = interaction.locale;
      const customId = interaction.customId;

      if (!interaction.guild || !interaction.guildId || !interaction.channel) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const guild = interaction.guild as unknown as LifecycleGuildLike;
      const channel = interaction.channel as unknown as TicketChannelLike;
      const member = interaction.member as StaffMemberLike | null;

      if (customId === 'ticket:close:cancel' || customId === 'ticket:delete:cancel') {
        await interaction.update({ content: t(locale, 'common.cancelled'), components: [] });
        return;
      }

      if (customId === 'ticket:close') {
        const data = await store.get(interaction.guildId, interaction.guild.preferredLocale);
        const ticket = data.tickets[channel.id];
        if (!ticket) {
          await interaction.reply({
            content: t(locale, 'common.notTicketChannel'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (ticket.status === 'closed') {
          await interaction.reply({
            content: t(locale, 'ticket.alreadyClosed'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const canClose =
          interaction.user.id === ticket.openerId ||
          isStaff(member, data.settings, ticket.typeId);
        if (!canClose) {
          await interaction.reply({
            content: t(locale, 'common.noPermission'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:close:confirm')
            .setLabel(t(locale, 'common.confirm'))
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('ticket:close:cancel')
            .setLabel(t(locale, 'common.cancel'))
            .setStyle(ButtonStyle.Secondary),
        );
        await interaction.reply({
          content: t(locale, 'ticket.closeConfirm'),
          components: [row],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (customId === 'ticket:close:confirm') {
        await interaction.deferUpdate();
        const outcome = await closeTicket(guild, channel, interaction.user.id, member, {
          store,
          mutex,
          logger,
        });
        let text: string;
        if (outcome.ok) {
          text = t(locale, 'ticket.closeDone');
        } else if (outcome.reason === 'already_closed') {
          text = t(locale, 'ticket.alreadyClosed');
        } else if (outcome.reason === 'no_permission') {
          text = t(locale, 'common.noPermission');
        } else {
          text = t(locale, 'common.ticketNotFound');
        }
        await interaction.editReply({ content: text, components: [] });
        return;
      }

      if (customId === 'ticket:reopen') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const outcome = await reopenTicket(guild, channel, interaction.user.id, member, {
          store,
          mutex,
          logger,
        });
        let text: string;
        if (outcome.ok) {
          text = t(locale, 'ticket.reopenDone');
        } else if (outcome.reason === 'staff_only') {
          text = t(locale, 'common.staffOnly');
        } else if (outcome.reason === 'already_open') {
          text = t(locale, 'ticket.alreadyOpenStatus');
        } else {
          text = t(locale, 'common.ticketNotFound');
        }
        await interaction.editReply({ content: text });
        return;
      }

      if (customId === 'ticket:delete') {
        const data = await store.get(interaction.guildId, interaction.guild.preferredLocale);
        const ticket = data.tickets[channel.id];
        if (!ticket) {
          await interaction.reply({
            content: t(locale, 'common.ticketNotFound'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (!isStaff(member, data.settings, ticket.typeId)) {
          await interaction.reply({
            content: t(locale, 'common.staffOnly'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:delete:confirm')
            .setLabel(t(locale, 'common.confirm'))
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('ticket:delete:cancel')
            .setLabel(t(locale, 'common.cancel'))
            .setStyle(ButtonStyle.Secondary),
        );
        await interaction.reply({
          content: t(locale, 'ticket.deleteConfirm'),
          components: [row],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (customId === 'ticket:delete:confirm') {
        await interaction.deferUpdate();
        const outcome = await deleteTicket(guild, channel, interaction.user.id, member, {
          store,
          mutex,
          logger,
        });
        let text: string;
        if (outcome.ok) {
          text = t(locale, 'ticket.deleteDone');
        } else if (outcome.reason === 'staff_only') {
          text = t(locale, 'common.staffOnly');
        } else if (outcome.reason === 'delete_failed') {
          text = t(locale, 'ticket.deleteFailed');
        } else {
          text = t(locale, 'common.ticketNotFound');
        }
        try {
          await interaction.editReply({ content: text, components: [] });
        } catch {
          // Channel may already be deleted, so editing the confirmation message can fail
        }
        return;
      }

      if (customId === 'ticket:claim') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const outcome = await claimTicket(guild, channel, interaction.user.id, member, {
          store,
          mutex,
          logger,
        });
        let text: string;
        if (outcome.ok) {
          text = t(locale, 'ticket.claimed', { user: `<@${interaction.user.id}>` });
        } else if (outcome.reason === 'disabled') {
          text = t(locale, 'ticket.claimDisabled');
        } else if (outcome.reason === 'staff_only') {
          text = t(locale, 'common.staffOnly');
        } else if (outcome.reason === 'already_claimed') {
          text = t(locale, 'ticket.alreadyClaimed', { user: `<@${outcome.claimedBy ?? ''}>` });
        } else {
          text = t(locale, 'common.ticketNotFound');
        }
        await interaction.editReply({ content: text });
        return;
      }

      if (customId === 'ticket:unclaim') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const outcome = await unclaimTicket(guild, channel, interaction.user.id, member, {
          store,
          mutex,
          logger,
        });
        let text: string;
        if (outcome.ok) {
          text = t(locale, 'ticket.unclaimed', { user: `<@${interaction.user.id}>` });
        } else if (outcome.reason === 'not_claimed') {
          text = t(locale, 'ticket.notClaimed');
        } else if (outcome.reason === 'denied') {
          text = t(locale, 'ticket.unclaimDenied');
        } else {
          text = t(locale, 'common.ticketNotFound');
        }
        await interaction.editReply({ content: text });
      }
    }

    async function replyInteractionError(
      interaction: {
        locale: string;
        replied: boolean;
        deferred: boolean;
        reply(payload: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
        followUp(payload: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
      },
      err: unknown,
    ): Promise<void> {
      const content =
        err instanceof StoreCorruptError
          ? t(interaction.locale, 'common.storeCorrupt')
          : t(interaction.locale, 'common.error');
      const payload = {
        content,
        flags: MessageFlags.Ephemeral,
      } as const;
      try {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(payload);
        } else {
          await interaction.reply(payload);
        }
      } catch {
        // Ignore follow-up errors
      }
    }

    // Register /ticket command
    ctx.discord.command({
      data: buildTicketCommand(),
      async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        try {
          if (sub === 'setup') {
            await handleSetup(interaction);
          } else if (sub === 'settings') {
            await handleSettingsCommand(interaction);
          }
        } catch (err) {
          logger.error(`Ticket command "/ticket ${sub}" failed:`, err);
          await replyInteractionError(interaction, err);
        }
      },
    });

    // Listen to component & modal interactions with `ticket:` prefix
    ctx.discord.on(Events.InteractionCreate, async (interaction: Interaction) => {
      if (interaction.isChatInputCommand()) return;
      if (
        !interaction.isButton() &&
        !interaction.isStringSelectMenu() &&
        !interaction.isRoleSelectMenu() &&
        !interaction.isChannelSelectMenu() &&
        !interaction.isModalSubmit()
      ) {
        return;
      }

      const customId = interaction.customId;
      if (!customId.startsWith('ticket:')) return;

      try {
        if (customId.startsWith('ticket:cfg:')) {
          await handleSettingsInteraction(interaction, { store, mutex, logger });
          return;
        }
        if (interaction.isButton() && customId === 'ticket:open') {
          await handleOpenTrigger(interaction, null);
          return;
        }
        if (interaction.isButton() && customId.startsWith('ticket:open:')) {
          const typeId = customId.slice('ticket:open:'.length) || null;
          await handleOpenTrigger(interaction, typeId);
          return;
        }
        if (interaction.isStringSelectMenu() && customId === 'ticket:open_select') {
          const typeId = interaction.values[0] ?? null;
          await handleOpenTrigger(interaction, typeId);
          return;
        }
        if (
          interaction.isModalSubmit() &&
          (customId === 'ticket:form' || customId.startsWith('ticket:form:'))
        ) {
          await handleFormSubmit(interaction);
          return;
        }
        if (interaction.isButton()) {
          await handleTicketAction(interaction);
        }
      } catch (err) {
        logger.error(`Ticket interaction "${customId}" failed:`, err);
        await replyInteractionError(interaction, err);
      }
    });

    // Track ticket activity for auto-close (GuildMessages intent, no content needed)
    ctx.discord.on(Events.MessageCreate, async (message: Message) => {
      if (!message.guildId || message.author?.bot) return;
      try {
        const data = await store.get(message.guildId, message.guild?.preferredLocale);
        const ticket = data.tickets[message.channelId];
        if (!ticket || ticket.status !== 'open') return;
        await mutex.run(message.guildId, async () => {
          const fresh = await store.get(message.guildId!, message.guild?.preferredLocale);
          const freshTicket = fresh.tickets[message.channelId];
          if (!freshTicket || freshTicket.status !== 'open') return;
          freshTicket.lastActivityAt = message.createdTimestamp || Date.now();
          freshTicket.warnedAt = null;
          await store.save(message.guildId!, fresh);
        });
      } catch (err) {
        logger.warn(`Failed to update ticket activity for channel ${message.channelId}:`, err);
      }
    });

    // Drop ticket record when a ticket channel or thread is deleted manually
    async function handleDeletedChannel(channel: { id?: string; guildId?: string | null; guild?: Guild | null }): Promise<void> {
      if (!channel.id || !channel.guildId) return;
      try {
        const data = await store.get(channel.guildId, channel.guild?.preferredLocale);
        if (!data.tickets[channel.id]) return;
        await mutex.run(channel.guildId, async () => {
          const fresh = await store.get(channel.guildId!, channel.guild?.preferredLocale);
          if (fresh.tickets[channel.id!]) {
            delete fresh.tickets[channel.id!];
            await store.save(channel.guildId!, fresh);
          }
        });
      } catch (err) {
        logger.warn(`Failed to drop deleted ticket record ${channel.id}:`, err);
      }
    }

    ctx.discord.on(Events.ChannelDelete, (channel: { id?: string; guildId?: string | null; guild?: Guild | null }) => {
      void handleDeletedChannel(channel);
    });
    ctx.discord.on(Events.ThreadDelete, (thread: { id?: string; guildId?: string | null; guild?: Guild | null }) => {
      void handleDeletedChannel(thread);
    });

    // Auto-close sweep: once at start/ready and every 10 minutes
    const triggerSweep = () => {
      void runAutoCloseSweep({
        getClient: () => ctx.discord.client as unknown as AutoCloseClientLike,
        store,
        mutex,
        logger,
      }).catch((err) => logger.warn('Auto-close sweep failed:', err));
    };

    ctx.discord.on(Events.ClientReady, () => {
      triggerSweep();
    });

    ctx.effect(() => {
      if (ctx.discord.state.status === 'online') {
        triggerSweep();
      }
      const timer = setInterval(triggerSweep, AUTOCLOSE_INTERVAL_MS);
      timer.unref?.();
      return () => {
        clearInterval(timer);
      };
    }, 'ticket:autoclose');
  },
});
