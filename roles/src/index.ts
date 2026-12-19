import { definePlugin } from '@moddiscordbot/sdk';
import {
  ChannelType,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type Interaction,
  type Message,
  type PartialMessage,
  type ReadonlyCollection,
  type Role,
  type Snowflake,
} from 'discord.js';
import {
  auditGuildRoles,
  collectConfiguredRoleIds,
  formatAuditFinding,
  type AuditGuildRoleInput,
} from './audit.ts';
import {
  BULK_CANCEL_PREFIX,
  BULK_CONFIRM_PREFIX,
  BULK_LARGE_JOB_THRESHOLD,
  BulkManager,
  computeBulkAffectedMemberIds,
  type BulkAction,
} from './bulk.ts';
import { parseEmojiInput } from './emoji.ts';
import { t } from './i18n.ts';
import { buildMessageLink, parseMessageLink, parseMessageTarget } from './links.ts';
import {
  addPanelButton,
  buildPanelActionRows,
  buildPanelEmbed,
  computePanelRoleDiff,
  extractPanelButtonsFromComponents,
  PANEL_CUSTOM_ID_PREFIX,
  parsePanelCustomId,
  removePanelButton,
  resolveButtonStyle,
  rewritePanelButtonsMode,
  updatePanelEmbedFooter,
  type ComponentRowLike,
  type PanelButtonData,
  type PanelButtonStyleName,
} from './panel.ts';
import {
  addReactionEntry,
  findCachedReactionByEmojiKey,
  handleReactionChange,
  listReactionEntries,
  removeMessagesFromData,
  removeReactionEntry,
} from './reaction.ts';
import {
  checkAssignable,
  getAssignableErrorMessage,
  toRoleCheckSubject,
  type CheckAssignableOptions,
} from './safety.ts';
import { GuildMutex, RolesStore, StoreCorruptError, type PanelMode } from './store.ts';

const MODE_CHOICES = [
  { name: 'Toggle', name_localizations: { 'zh-TW': '切換' }, value: 'toggle' },
  { name: 'Add only', name_localizations: { 'zh-TW': '僅新增' }, value: 'add' },
  { name: 'Unique', name_localizations: { 'zh-TW': '單選' }, value: 'unique' },
] as const;

const STYLE_CHOICES = [
  { name: 'Primary (Blue)', name_localizations: { 'zh-TW': '主要（藍）' }, value: 'primary' },
  { name: 'Secondary (Gray)', name_localizations: { 'zh-TW': '次要（灰）' }, value: 'secondary' },
  { name: 'Success (Green)', name_localizations: { 'zh-TW': '成功（綠）' }, value: 'success' },
  { name: 'Danger (Red)', name_localizations: { 'zh-TW': '危險（紅）' }, value: 'danger' },
] as const;

function buildRolesCommand() {
  return new SlashCommandBuilder()
    .setName('roles')
    .setNameLocalizations({ 'zh-TW': '身份組' })
    .setDescription('Manage self-assign role panels, reaction roles, and role assignments')
    .setDescriptionLocalizations({ 'zh-TW': '管理自助身份組面板、反應身份組與身份組指派' })
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setContexts(InteractionContextType.Guild)
    .addSubcommandGroup((group) =>
      group
        .setName('panel')
        .setNameLocalizations({ 'zh-TW': '面板' })
        .setDescription('Create and manage button role panels')
        .setDescriptionLocalizations({ 'zh-TW': '建立與管理按鈕身份組面板' })
        .addSubcommand((sub) =>
          sub
            .setName('create')
            .setNameLocalizations({ 'zh-TW': '建立' })
            .setDescription('Create a new button role panel')
            .setDescriptionLocalizations({ 'zh-TW': '建立新的按鈕身份組面板' })
            .addChannelOption((opt) =>
              opt
                .setName('channel')
                .setNameLocalizations({ 'zh-TW': '頻道' })
                .setDescription('Text channel to post the panel in')
                .setDescriptionLocalizations({ 'zh-TW': '發布面板的文字頻道' })
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('title')
                .setNameLocalizations({ 'zh-TW': '標題' })
                .setDescription('Panel embed title')
                .setDescriptionLocalizations({ 'zh-TW': '面板嵌入標題' })
                .setMaxLength(256)
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('description')
                .setNameLocalizations({ 'zh-TW': '說明' })
                .setDescription('Optional panel embed description')
                .setDescriptionLocalizations({ 'zh-TW': '選填的面板嵌入說明' })
                .setMaxLength(4000)
                .setRequired(false),
            )
            .addStringOption((opt) =>
              opt
                .setName('mode')
                .setNameLocalizations({ 'zh-TW': '模式' })
                .setDescription('Role selection mode (default: Toggle)')
                .setDescriptionLocalizations({ 'zh-TW': '身份組選擇模式（預設：切換）' })
                .addChoices(...MODE_CHOICES)
                .setRequired(false),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('add-button')
            .setNameLocalizations({ 'zh-TW': '新增按鈕' })
            .setDescription('Add a role button to an existing panel')
            .setDescriptionLocalizations({ 'zh-TW': '在現有面板上新增身份組按鈕' })
            .addStringOption((opt) =>
              opt
                .setName('message')
                .setNameLocalizations({ 'zh-TW': '訊息' })
                .setDescription('Panel message link, or message ID (requires channel option)')
                .setDescriptionLocalizations({ 'zh-TW': '面板訊息連結，或訊息 ID（需同時指定頻道）' })
                .setRequired(true),
            )
            .addRoleOption((opt) =>
              opt
                .setName('role')
                .setNameLocalizations({ 'zh-TW': '身份組' })
                .setDescription('Role to assign when clicked')
                .setDescriptionLocalizations({ 'zh-TW': '點擊按鈕時給予的身份組' })
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('label')
                .setNameLocalizations({ 'zh-TW': '標籤' })
                .setDescription('Button label (default: role name)')
                .setDescriptionLocalizations({ 'zh-TW': '按鈕文字（預設為身份組名稱）' })
                .setMaxLength(80)
                .setRequired(false),
            )
            .addStringOption((opt) =>
              opt
                .setName('emoji')
                .setNameLocalizations({ 'zh-TW': '表情符號' })
                .setDescription('Optional Unicode or custom emoji')
                .setDescriptionLocalizations({ 'zh-TW': '選填的 Unicode 或自訂表情符號' })
                .setRequired(false),
            )
            .addStringOption((opt) =>
              opt
                .setName('style')
                .setNameLocalizations({ 'zh-TW': '樣式' })
                .setDescription('Button color style (default: Secondary)')
                .setDescriptionLocalizations({ 'zh-TW': '按鈕顏色樣式（預設：次要）' })
                .addChoices(...STYLE_CHOICES)
                .setRequired(false),
            )
            .addChannelOption((opt) =>
              opt
                .setName('channel')
                .setNameLocalizations({ 'zh-TW': '頻道' })
                .setDescription('Channel containing the panel (required if message is an ID)')
                .setDescriptionLocalizations({ 'zh-TW': '面板所在頻道（訊息為 ID 時必填）' })
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove-button')
            .setNameLocalizations({ 'zh-TW': '移除按鈕' })
            .setDescription('Remove a role button from a panel')
            .setDescriptionLocalizations({ 'zh-TW': '從面板移除指定的身份組按鈕' })
            .addStringOption((opt) =>
              opt
                .setName('message')
                .setNameLocalizations({ 'zh-TW': '訊息' })
                .setDescription('Panel message link, or message ID (requires channel option)')
                .setDescriptionLocalizations({ 'zh-TW': '面板訊息連結，或訊息 ID（需同時指定頻道）' })
                .setRequired(true),
            )
            .addRoleOption((opt) =>
              opt
                .setName('role')
                .setNameLocalizations({ 'zh-TW': '身份組' })
                .setDescription('Role button to remove')
                .setDescriptionLocalizations({ 'zh-TW': '要移除按鈕的身份組' })
                .setRequired(true),
            )
            .addChannelOption((opt) =>
              opt
                .setName('channel')
                .setNameLocalizations({ 'zh-TW': '頻道' })
                .setDescription('Channel containing the panel (required if message is an ID)')
                .setDescriptionLocalizations({ 'zh-TW': '面板所在頻道（訊息為 ID 時必填）' })
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('mode')
            .setNameLocalizations({ 'zh-TW': '模式' })
            .setDescription('Change the selection mode of an existing panel')
            .setDescriptionLocalizations({ 'zh-TW': '變更現有面板的選擇模式' })
            .addStringOption((opt) =>
              opt
                .setName('message')
                .setNameLocalizations({ 'zh-TW': '訊息' })
                .setDescription('Panel message link, or message ID (requires channel option)')
                .setDescriptionLocalizations({ 'zh-TW': '面板訊息連結，或訊息 ID（需同時指定頻道）' })
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('mode')
                .setNameLocalizations({ 'zh-TW': '模式' })
                .setDescription('New role selection mode')
                .setDescriptionLocalizations({ 'zh-TW': '新的身份組選擇模式' })
                .addChoices(...MODE_CHOICES)
                .setRequired(true),
            )
            .addChannelOption((opt) =>
              opt
                .setName('channel')
                .setNameLocalizations({ 'zh-TW': '頻道' })
                .setDescription('Channel containing the panel (required if message is an ID)')
                .setDescriptionLocalizations({ 'zh-TW': '面板所在頻道（訊息為 ID 時必填）' })
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false),
            ),
        ),
    )
    .addSubcommandGroup((group) =>
      group
        .setName('reaction')
        .setNameLocalizations({ 'zh-TW': '反應' })
        .setDescription('Configure reaction roles on existing messages')
        .setDescriptionLocalizations({ 'zh-TW': '在現有訊息上設定反應身份組' })
        .addSubcommand((sub) =>
          sub
            .setName('add')
            .setNameLocalizations({ 'zh-TW': '新增' })
            .setDescription('Add a reaction role to a message')
            .setDescriptionLocalizations({ 'zh-TW': '為訊息新增反應身份組' })
            .addStringOption((opt) =>
              opt
                .setName('message')
                .setNameLocalizations({ 'zh-TW': '訊息' })
                .setDescription('Message link')
                .setDescriptionLocalizations({ 'zh-TW': '訊息連結' })
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('emoji')
                .setNameLocalizations({ 'zh-TW': '表情符號' })
                .setDescription('Unicode or custom emoji')
                .setDescriptionLocalizations({ 'zh-TW': 'Unicode 或自訂表情符號' })
                .setRequired(true),
            )
            .addRoleOption((opt) =>
              opt
                .setName('role')
                .setNameLocalizations({ 'zh-TW': '身份組' })
                .setDescription('Role to grant on reaction')
                .setDescriptionLocalizations({ 'zh-TW': '點擊反應時給予的身份組' })
                .setRequired(true),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove')
            .setNameLocalizations({ 'zh-TW': '移除' })
            .setDescription('Remove a reaction role from a message')
            .setDescriptionLocalizations({ 'zh-TW': '從訊息移除反應身份組' })
            .addStringOption((opt) =>
              opt
                .setName('message')
                .setNameLocalizations({ 'zh-TW': '訊息' })
                .setDescription('Message link')
                .setDescriptionLocalizations({ 'zh-TW': '訊息連結' })
                .setRequired(true),
            )
            .addStringOption((opt) =>
              opt
                .setName('emoji')
                .setNameLocalizations({ 'zh-TW': '表情符號' })
                .setDescription('Emoji to remove')
                .setDescriptionLocalizations({ 'zh-TW': '要移除的表情符號' })
                .setRequired(true),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('list')
            .setNameLocalizations({ 'zh-TW': '列表' })
            .setDescription('List all reaction roles configured in this server')
            .setDescriptionLocalizations({ 'zh-TW': '列出此伺服器中所有已設定的反應身份組' }),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('give')
        .setNameLocalizations({ 'zh-TW': '給予' })
        .setDescription('Give a role to a member')
        .setDescriptionLocalizations({ 'zh-TW': '給予指定成員一個身份組' })
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setNameLocalizations({ 'zh-TW': '成員' })
            .setDescription('Target member')
            .setDescriptionLocalizations({ 'zh-TW': '目標成員' })
            .setRequired(true),
        )
        .addRoleOption((opt) =>
          opt
            .setName('role')
            .setNameLocalizations({ 'zh-TW': '身份組' })
            .setDescription('Role to give')
            .setDescriptionLocalizations({ 'zh-TW': '要給予的身份組' })
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('take')
        .setNameLocalizations({ 'zh-TW': '收回' })
        .setDescription('Remove a role from a member')
        .setDescriptionLocalizations({ 'zh-TW': '從指定成員身上移除一個身份組' })
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setNameLocalizations({ 'zh-TW': '成員' })
            .setDescription('Target member')
            .setDescriptionLocalizations({ 'zh-TW': '目標成員' })
            .setRequired(true),
        )
        .addRoleOption((opt) =>
          opt
            .setName('role')
            .setNameLocalizations({ 'zh-TW': '身份組' })
            .setDescription('Role to remove')
            .setDescriptionLocalizations({ 'zh-TW': '要移除的身份組' })
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('bulk-give')
        .setNameLocalizations({ 'zh-TW': '批次給予' })
        .setDescription('Give a role to all members who have another role')
        .setDescriptionLocalizations({ 'zh-TW': '為所有擁有特定身份組的成員批次給予身份組' })
        .addRoleOption((opt) =>
          opt
            .setName('has')
            .setNameLocalizations({ 'zh-TW': '條件身份組' })
            .setDescription('Members must have this role (use @everyone for all members)')
            .setDescriptionLocalizations({ 'zh-TW': '成員必須擁有的身份組（選 @everyone 代表所有成員）' })
            .setRequired(true),
        )
        .addRoleOption((opt) =>
          opt
            .setName('give')
            .setNameLocalizations({ 'zh-TW': '給予身份組' })
            .setDescription('Role to give to matching members')
            .setDescriptionLocalizations({ 'zh-TW': '要給予符合條件成員的身份組' })
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('bulk-take')
        .setNameLocalizations({ 'zh-TW': '批次收回' })
        .setDescription('Remove a role from all members who have another role')
        .setDescriptionLocalizations({ 'zh-TW': '從所有擁有特定身份組的成員批次移除身份組' })
        .addRoleOption((opt) =>
          opt
            .setName('has')
            .setNameLocalizations({ 'zh-TW': '條件身份組' })
            .setDescription('Members must have this role (use @everyone for all members)')
            .setDescriptionLocalizations({ 'zh-TW': '成員必須擁有的身份組（選 @everyone 代表所有成員）' })
            .setRequired(true),
        )
        .addRoleOption((opt) =>
          opt
            .setName('take')
            .setNameLocalizations({ 'zh-TW': '移除身份組' })
            .setDescription('Role to remove from matching members')
            .setDescriptionLocalizations({ 'zh-TW': '要從符合條件成員移除的身份組' })
            .setRequired(true),
        ),
    )
    .toJSON();
}

async function fetchGuildMessage(
  guild: Guild,
  channelId: string,
  messageId: string,
): Promise<Message | null> {
  try {
    const channel = await guild.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) return null;
    return await channel.messages.fetch(messageId);
  } catch {
    return null;
  }
}

export default definePlugin({
  name: 'roles',
  inject: ['discord'],
  apply(ctx) {
    const logger = ctx.logger('roles');
    const store = new RolesStore(ctx.paths.data, logger);
    const mutex = new GuildMutex();
    const bulkManager = new BulkManager(logger);
    let disposed = false;

    async function replyError(
      interaction: ChatInputCommandInteraction | ButtonInteraction,
      err: unknown,
    ): Promise<void> {
      const content =
        err instanceof StoreCorruptError
          ? t(interaction.locale, 'common.storeCorrupt')
          : t(interaction.locale, 'common.genericError');
      try {
        if (interaction.deferred) {
          await interaction.editReply({ content, components: [] });
        } else if (interaction.replied) {
          await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
        } else {
          await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
      } catch {
        // Ignore secondary reply errors
      }
    }

    async function verifyRoleAssignableForCommand(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
      roleId: string,
      checkDangerous: boolean,
    ): Promise<{ ok: true; role: Role } | { ok: false; message: string }> {
      const locale = interaction.locale;
      const role = await guild.roles.fetch(roleId).catch(() => null);
      if (!role) {
        return { ok: false, message: t(locale, 'common.roleNotFound') };
      }

      const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      if (!botMember) {
        return { ok: false, message: t(locale, 'common.botMemberMissing') };
      }

      const actorMember = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!actorMember) {
        return { ok: false, message: t(locale, 'common.memberNotFound') };
      }

      const opts: CheckAssignableOptions = {
        actor: {
          highestPosition: actorMember.roles.highest.position,
          isOwner: guild.ownerId === interaction.user.id,
        },
        checkDangerous,
      };

      const check = checkAssignable(
        toRoleCheckSubject(role),
        botMember.roles.highest.position,
        opts,
      );
      if (!check.ok) {
        return { ok: false, message: getAssignableErrorMessage(locale, check.reason) };
      }

      return { ok: true, role };
    }

    async function resolvePanelMessage(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<
      | { ok: true; message: Message; channelId: string; mode: PanelMode }
      | { ok: false; message: string }
    > {
      const locale = interaction.locale;
      const rawMessage = interaction.options.getString('message', true);
      const channelOpt = interaction.options.getChannel('channel');

      const parsed = parseMessageTarget(rawMessage, guild.id, channelOpt?.id);
      if (!parsed.ok) {
        if (parsed.reason === 'wrong-guild') {
          return { ok: false, message: t(locale, 'common.wrongGuildLink') };
        }
        if (parsed.reason === 'channel-required') {
          return { ok: false, message: t(locale, 'common.channelRequiredForId') };
        }
        return { ok: false, message: t(locale, 'common.invalidMessageLink') };
      }

      const message = await fetchGuildMessage(guild, parsed.channelId, parsed.messageId);
      if (!message) {
        return { ok: false, message: t(locale, 'common.messageNotFound') };
      }

      const botUserId = ctx.discord.client.user?.id;
      if (!botUserId || message.author.id !== botUserId) {
        return { ok: false, message: t(locale, 'panel.notPanel') };
      }

      const data = await store.get(guild.id);
      const storedMode = data.panels[message.id];
      const existingButtons = extractPanelButtonsFromComponents(
        message.components as unknown as ReadonlyArray<ComponentRowLike>,
      );

      if (!storedMode && existingButtons.length === 0) {
        return { ok: false, message: t(locale, 'panel.notPanel') };
      }

      const mode: PanelMode = storedMode ?? existingButtons[0]?.mode ?? 'toggle';
      return { ok: true, message, channelId: parsed.channelId, mode };
    }

    async function handlePanelCreate(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const channel = interaction.options.getChannel('channel', true);
      if (
        channel.type !== ChannelType.GuildText ||
        !('send' in channel) ||
        typeof channel.send !== 'function'
      ) {
        await interaction.reply({
          content: t(locale, 'common.channelNotText'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const title = interaction.options.getString('title', true);
      const description = interaction.options.getString('description');
      const mode = (interaction.options.getString('mode') as PanelMode | null) ?? 'toggle';

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const embed = buildPanelEmbed(title, description, mode, guild.preferredLocale);
      let sent: Message;
      try {
        sent = await channel.send({ embeds: [embed] });
      } catch (err) {
        logger.warn(`Failed to create role panel in channel ${channel.id}:`, err);
        await interaction.editReply({
          content: t(locale, 'panel.createFailed', { channel: `<#${channel.id}>` }),
        });
        return;
      }

      await mutex.run(guild.id, async () => {
        await store.update(guild.id, (data) => {
          data.panels[sent.id] = mode;
          (data.panelChannels ??= {})[sent.id] = channel.id;
        });
      });

      const link = buildMessageLink(guild.id, channel.id, sent.id);
      await interaction.editReply({
        content: t(locale, 'panel.created', { link }),
      });
    }

    async function handlePanelAddButton(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const optRole = interaction.options.getRole('role', true);
      const labelOpt = interaction.options.getString('label');
      const emojiOpt = interaction.options.getString('emoji');
      const styleOpt = interaction.options.getString('style') as PanelButtonStyleName | null;

      let parsedEmoji = null;
      if (emojiOpt) {
        parsedEmoji = parseEmojiInput(emojiOpt);
        if (!parsedEmoji) {
          await interaction.reply({
            content: t(locale, 'common.invalidEmoji'),
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const roleCheck = await verifyRoleAssignableForCommand(interaction, guild, optRole.id, true);
      if (!roleCheck.ok) {
        await interaction.editReply({ content: roleCheck.message });
        return;
      }

      await mutex.run(guild.id, async () => {
        const resolved = await resolvePanelMessage(interaction, guild);
        if (!resolved.ok) {
          await interaction.editReply({ content: resolved.message });
          return;
        }

        const existingButtons = extractPanelButtonsFromComponents(
          resolved.message.components as unknown as ReadonlyArray<ComponentRowLike>,
        );

        const nextResult = addPanelButton(existingButtons, {
          roleId: roleCheck.role.id,
          mode: resolved.mode,
          label: labelOpt?.trim() || roleCheck.role.name,
          style: resolveButtonStyle(styleOpt),
          ...(parsedEmoji ? { emoji: parsedEmoji.buttonEmoji } : {}),
        });

        if (!nextResult.ok) {
          const msgKey =
            nextResult.reason === 'max-buttons' ? 'panel.maxButtons' : 'panel.duplicateRole';
          await interaction.editReply({
            content: t(locale, msgKey, { role: `<@&${roleCheck.role.id}>` }),
            allowedMentions: { parse: [] },
          });
          return;
        }

        try {
          await resolved.message.edit({
            components: buildPanelActionRows(nextResult.buttons),
          });
        } catch (err) {
          logger.warn(`Failed to add button to panel ${resolved.message.id}:`, err);
          await interaction.editReply({ content: t(locale, 'panel.editFailed') });
          return;
        }

        await store.update(guild.id, (data) => {
          data.panels[resolved.message.id] = resolved.mode;
          (data.panelChannels ??= {})[resolved.message.id] = resolved.channelId;
        });

        const link = buildMessageLink(guild.id, resolved.channelId, resolved.message.id);
        await interaction.editReply({
          content: t(locale, 'panel.buttonAdded', {
            role: `<@&${roleCheck.role.id}>`,
            link,
          }),
          allowedMentions: { parse: [] },
        });
      });
    }

    async function handlePanelRemoveButton(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const optRole = interaction.options.getRole('role', true);

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      await mutex.run(guild.id, async () => {
        const resolved = await resolvePanelMessage(interaction, guild);
        if (!resolved.ok) {
          await interaction.editReply({ content: resolved.message });
          return;
        }

        const existingButtons = extractPanelButtonsFromComponents(
          resolved.message.components as unknown as ReadonlyArray<ComponentRowLike>,
        );
        const nextResult = removePanelButton(existingButtons, optRole.id);
        if (!nextResult.ok) {
          await interaction.editReply({
            content: t(locale, 'panel.buttonNotFound', { role: `<@&${optRole.id}>` }),
            allowedMentions: { parse: [] },
          });
          return;
        }

        try {
          await resolved.message.edit({
            components: buildPanelActionRows(nextResult.buttons),
          });
        } catch (err) {
          logger.warn(`Failed to remove button from panel ${resolved.message.id}:`, err);
          await interaction.editReply({ content: t(locale, 'panel.editFailed') });
          return;
        }

        const link = buildMessageLink(guild.id, resolved.channelId, resolved.message.id);
        await interaction.editReply({
          content: t(locale, 'panel.buttonRemoved', {
            role: `<@&${optRole.id}>`,
            link,
          }),
          allowedMentions: { parse: [] },
        });
      });
    }

    async function handlePanelMode(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const newMode = interaction.options.getString('mode', true) as PanelMode;

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      await mutex.run(guild.id, async () => {
        const resolved = await resolvePanelMessage(interaction, guild);
        if (!resolved.ok) {
          await interaction.editReply({ content: resolved.message });
          return;
        }

        const existingButtons = extractPanelButtonsFromComponents(
          resolved.message.components as unknown as ReadonlyArray<ComponentRowLike>,
        );
        const rewritten = rewritePanelButtonsMode(existingButtons, newMode);
        const updatedEmbed = updatePanelEmbedFooter(
          resolved.message.embeds[0],
          newMode,
          guild.preferredLocale,
        );

        try {
          await resolved.message.edit({
            embeds: [updatedEmbed],
            components: buildPanelActionRows(rewritten),
          });
        } catch (err) {
          logger.warn(`Failed to update mode on panel ${resolved.message.id}:`, err);
          await interaction.editReply({ content: t(locale, 'panel.editFailed') });
          return;
        }

        await store.update(guild.id, (data) => {
          data.panels[resolved.message.id] = newMode;
          (data.panelChannels ??= {})[resolved.message.id] = resolved.channelId;
        });

        const link = buildMessageLink(guild.id, resolved.channelId, resolved.message.id);
        await interaction.editReply({
          content: t(locale, 'panel.modeUpdated', {
            mode: t(locale, `panel.modeName.${newMode}`),
            link,
          }),
        });
      });
    }

    async function handleReactionAdd(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const rawMessage = interaction.options.getString('message', true);
      const rawEmoji = interaction.options.getString('emoji', true);
      const optRole = interaction.options.getRole('role', true);

      const link = parseMessageLink(rawMessage);
      if (!link) {
        await interaction.reply({
          content: t(locale, 'common.invalidMessageLink'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (link.guildId !== guild.id) {
        await interaction.reply({
          content: t(locale, 'common.wrongGuildLink'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const parsedEmoji = parseEmojiInput(rawEmoji);
      if (!parsedEmoji) {
        await interaction.reply({
          content: t(locale, 'common.invalidEmoji'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const roleCheck = await verifyRoleAssignableForCommand(interaction, guild, optRole.id, true);
      if (!roleCheck.ok) {
        await interaction.editReply({ content: roleCheck.message });
        return;
      }

      const message = await fetchGuildMessage(guild, link.channelId, link.messageId);
      if (!message) {
        await interaction.editReply({ content: t(locale, 'common.messageNotFound') });
        return;
      }

      await mutex.run(guild.id, async () => {
        const data = await store.get(guild.id);
        const existing = data.reactions[message.id]?.entries.find(
          (e) => e.emojiKey === parsedEmoji.key,
        );
        if (existing) {
          await interaction.editReply({
            content: t(locale, 'reaction.duplicate', { emoji: parsedEmoji.display }),
          });
          return;
        }

        try {
          await message.react(parsedEmoji.reactIdentifier);
        } catch (err) {
          logger.warn(
            `Failed to react with ${parsedEmoji.display} on message ${message.id}:`,
            err,
          );
          await interaction.editReply({
            content: t(locale, 'reaction.reactFailed', { emoji: parsedEmoji.display }),
          });
          return;
        }

        await store.update(guild.id, (fresh) => {
          addReactionEntry(fresh, message.id, link.channelId, {
            emojiKey: parsedEmoji.key,
            emojiDisplay: parsedEmoji.display,
            roleId: roleCheck.role.id,
          });
        });

        const url = buildMessageLink(guild.id, link.channelId, message.id);
        await interaction.editReply({
          content: t(locale, 'reaction.added', {
            emoji: parsedEmoji.display,
            role: `<@&${roleCheck.role.id}>`,
            link: url,
          }),
          allowedMentions: { parse: [] },
        });
      });
    }

    async function handleReactionRemove(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      const rawMessage = interaction.options.getString('message', true);
      const rawEmoji = interaction.options.getString('emoji', true);

      const link = parseMessageLink(rawMessage);
      if (!link) {
        await interaction.reply({
          content: t(locale, 'common.invalidMessageLink'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (link.guildId !== guild.id) {
        await interaction.reply({
          content: t(locale, 'common.wrongGuildLink'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const parsedEmoji = parseEmojiInput(rawEmoji);
      if (!parsedEmoji) {
        await interaction.reply({
          content: t(locale, 'common.invalidEmoji'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      await mutex.run(guild.id, async () => {
        const removed = await store.update(guild.id, (data) =>
          removeReactionEntry(data, link.messageId, parsedEmoji.key),
        );

        if (!removed.ok) {
          await interaction.editReply({
            content: t(locale, 'reaction.notFound', { emoji: parsedEmoji.display }),
          });
          return;
        }

        // Best-effort remove the bot's own reaction
        const botUserId = ctx.discord.client.user?.id;
        if (botUserId) {
          const message = await fetchGuildMessage(guild, link.channelId, link.messageId);
          if (message) {
            const reaction =
              message.reactions.cache.get(parsedEmoji.key) ??
              findCachedReactionByEmojiKey(message.reactions.cache.values(), parsedEmoji.key);
            if (reaction) {
              try {
                await reaction.users.remove(botUserId);
              } catch (err) {
                logger.warn(
                  `Failed to remove bot reaction ${parsedEmoji.key} on message ${link.messageId}:`,
                  err,
                );
              }
            }
          }
        }

        const url = buildMessageLink(guild.id, link.channelId, link.messageId);
        await interaction.editReply({
          content: t(locale, 'reaction.removed', {
            emoji: removed.removed.emojiDisplay,
            link: url,
          }),
        });
      });
    }

    async function handleReactionList(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
    ): Promise<void> {
      const locale = interaction.locale;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const data = await store.get(guild.id);
      const entries = listReactionEntries(data, guild.id);
      if (entries.length === 0) {
        await interaction.editReply({ content: t(locale, 'reaction.listEmpty') });
        return;
      }

      const header = t(locale, 'reaction.listHeader', { count: entries.length });
      const lines: string[] = [header];
      let shown = 0;

      for (const entry of entries) {
        const line = `• ${entry.emojiDisplay} → <@&${entry.roleId}> (${entry.link})`;
        if (lines.join('\n').length + line.length + 60 > 1950) {
          lines.push(t(locale, 'reaction.listTruncated', { more: entries.length - shown }));
          break;
        }
        lines.push(line);
        shown++;
      }

      await interaction.editReply({
        content: lines.join('\n'),
        allowedMentions: { parse: [] },
      });
    }

    async function handleManualRole(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
      action: 'give' | 'take',
    ): Promise<void> {
      const locale = interaction.locale;
      const targetUser = interaction.options.getUser('user', true);
      const optRole = interaction.options.getRole('role', true);

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const roleCheck = await verifyRoleAssignableForCommand(interaction, guild, optRole.id, false);
      if (!roleCheck.ok) {
        await interaction.editReply({ content: roleCheck.message });
        return;
      }

      const member = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!member) {
        await interaction.editReply({ content: t(locale, 'common.memberNotFound') });
        return;
      }

      const hasRole = member.roles.cache.has(roleCheck.role.id);
      const params = { user: `<@${member.id}>`, role: `<@&${roleCheck.role.id}>` };

      if (action === 'give') {
        if (hasRole) {
          await interaction.editReply({
            content: t(locale, 'manual.giveAlreadyHas', params),
            allowedMentions: { parse: [] },
          });
          return;
        }
        try {
          await member.roles.add(roleCheck.role.id, `Manual role give by ${interaction.user.tag}`);
          await interaction.editReply({
            content: t(locale, 'manual.giveSuccess', params),
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          logger.warn(`Failed to give role ${roleCheck.role.id} to ${member.id}:`, err);
          await interaction.editReply({
            content: t(locale, 'manual.giveFailed', params),
            allowedMentions: { parse: [] },
          });
        }
      } else {
        if (!hasRole) {
          await interaction.editReply({
            content: t(locale, 'manual.takeMissing', params),
            allowedMentions: { parse: [] },
          });
          return;
        }
        try {
          await member.roles.remove(
            roleCheck.role.id,
            `Manual role take by ${interaction.user.tag}`,
          );
          await interaction.editReply({
            content: t(locale, 'manual.takeSuccess', params),
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          logger.warn(`Failed to remove role ${roleCheck.role.id} from ${member.id}:`, err);
          await interaction.editReply({
            content: t(locale, 'manual.takeFailed', params),
            allowedMentions: { parse: [] },
          });
        }
      }
    }

    async function handleBulkCommand(
      interaction: ChatInputCommandInteraction,
      guild: Guild,
      action: BulkAction,
    ): Promise<void> {
      const locale = interaction.locale;
      if (bulkManager.isGuildBusy(guild.id)) {
        await interaction.reply({
          content: t(locale, 'bulk.jobAlreadyRunning'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const hasRoleOpt = interaction.options.getRole('has', true);
      const targetRoleOpt = interaction.options.getRole(action === 'give' ? 'give' : 'take', true);

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const roleCheck = await verifyRoleAssignableForCommand(
        interaction,
        guild,
        targetRoleOpt.id,
        false,
      );
      if (!roleCheck.ok) {
        await interaction.editReply({ content: roleCheck.message });
        return;
      }

      let members;
      try {
        members = await guild.members.fetch();
      } catch (err) {
        logger.warn(`Failed to fetch members for bulk ${action} in guild ${guild.id}:`, err);
        await interaction.editReply({ content: t(locale, 'bulk.fetchMembersFailed') });
        return;
      }

      const affectedIds = computeBulkAffectedMemberIds(
        Array.from(members.values(), (m) => ({
          id: m.id,
          roleIds: new Set(m.roles.cache.keys()),
        })),
        hasRoleOpt.id,
        roleCheck.role.id,
        guild.id,
        action,
      );

      if (affectedIds.length === 0) {
        await interaction.editReply({ content: t(locale, 'bulk.noMatches') });
        return;
      }

      const { row } = bulkManager.createPendingJob({
        guildId: guild.id,
        channelId: interaction.channelId,
        invokerId: interaction.user.id,
        invokerTag: interaction.user.tag,
        action,
        targetRoleId: roleCheck.role.id,
        memberIds: affectedIds,
        locale,
        guildLocale: guild.preferredLocale,
      });

      const hasLabel = hasRoleOpt.id === guild.id ? '@everyone' : `<@&${hasRoleOpt.id}>`;
      const confirmKey = action === 'give' ? 'bulk.confirmGive' : 'bulk.confirmTake';

      const confirmText = t(locale, confirmKey, {
        count: affectedIds.length,
        has: hasLabel,
        target: `<@&${roleCheck.role.id}>`,
      });

      await interaction.editReply({
        content:
          affectedIds.length >= BULK_LARGE_JOB_THRESHOLD
            ? `${confirmText}\n${t(locale, 'bulk.largeJobNote')}`
            : confirmText,
        components: [row],
        allowedMentions: { parse: [] },
      });
    }

    async function handlePanelButtonClick(interaction: ButtonInteraction): Promise<void> {
      const locale = interaction.locale;
      const parsed = parsePanelCustomId(interaction.customId);
      if (!parsed) return;

      if (!interaction.guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const guild = interaction.guild;
      const role = await guild.roles.fetch(parsed.roleId).catch(() => null);
      if (!role) {
        await interaction.editReply({ content: t(locale, 'common.roleNotFound') });
        return;
      }

      const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      if (!botMember) {
        await interaction.editReply({ content: t(locale, 'common.botMemberMissing') });
        return;
      }

      const check = checkAssignable(
        toRoleCheckSubject(role),
        botMember.roles.highest.position,
        { checkDangerous: true },
      );
      if (!check.ok) {
        await interaction.editReply({
          content: getAssignableErrorMessage(locale, check.reason),
        });
        return;
      }

      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) {
        await interaction.editReply({ content: t(locale, 'common.memberNotFound') });
        return;
      }

      const panelButtons = extractPanelButtonsFromComponents(
        interaction.message.components as unknown as ReadonlyArray<ComponentRowLike>,
      );
      const panelRoleIds = panelButtons.map((b) => b.roleId);
      const memberRoleIds = new Set(member.roles.cache.keys());

      const diff = computePanelRoleDiff(parsed.mode, role.id, memberRoleIds, panelRoleIds);
      const roleMention = `<@&${role.id}>`;

      if (diff.action === 'already-has') {
        await interaction.editReply({
          content: t(locale, 'panel.roleAlreadyHas', { role: roleMention }),
          allowedMentions: { parse: [] },
        });
        return;
      }

      try {
        if (diff.toRemove.length > 0) {
          for (const removeId of diff.toRemove) {
            if (removeId === role.id) {
              await member.roles.remove(removeId, 'Self-assign role panel');
            } else {
              // In unique mode, best-effort remove other panel roles if assignable
              const otherRole = await guild.roles.fetch(removeId).catch(() => null);
              if (
                otherRole &&
                checkAssignable(
                  toRoleCheckSubject(otherRole),
                  botMember.roles.highest.position,
                  { checkDangerous: true },
                ).ok
              ) {
                await member.roles.remove(removeId, 'Self-assign role panel (unique mode)');
              }
            }
          }
        }
        if (diff.toAdd.length > 0) {
          for (const addId of diff.toAdd) {
            await member.roles.add(addId, 'Self-assign role panel');
          }
        }
      } catch (err) {
        logger.warn(
          `Panel button role update failed for user ${member.id} role ${role.id} in guild ${guild.id}:`,
          err,
        );
        await interaction.editReply({
          content: t(locale, 'panel.roleChangeFailed', { role: roleMention }),
          allowedMentions: { parse: [] },
        });
        return;
      }

      const msgKey = diff.action === 'add' ? 'panel.roleAdded' : 'panel.roleRemoved';
      await interaction.editReply({
        content: t(locale, msgKey, { role: roleMention }),
        allowedMentions: { parse: [] },
      });
    }

    ctx.discord.command({
      data: buildRolesCommand(),
      execute: async (interaction: ChatInputCommandInteraction) => {
        try {
          if (!interaction.guild) {
            await interaction.reply({
              content: t(interaction.locale, 'common.guildOnly'),
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const guild = interaction.guild;
          const group = interaction.options.getSubcommandGroup(false);
          const sub = interaction.options.getSubcommand(true);

          if (group === 'panel') {
            if (sub === 'create') {
              await handlePanelCreate(interaction, guild);
            } else if (sub === 'add-button') {
              await handlePanelAddButton(interaction, guild);
            } else if (sub === 'remove-button') {
              await handlePanelRemoveButton(interaction, guild);
            } else if (sub === 'mode') {
              await handlePanelMode(interaction, guild);
            }
            return;
          }

          if (group === 'reaction') {
            if (sub === 'add') {
              await handleReactionAdd(interaction, guild);
            } else if (sub === 'remove') {
              await handleReactionRemove(interaction, guild);
            } else if (sub === 'list') {
              await handleReactionList(interaction, guild);
            }
            return;
          }

          if (sub === 'give') {
            await handleManualRole(interaction, guild, 'give');
          } else if (sub === 'take') {
            await handleManualRole(interaction, guild, 'take');
          } else if (sub === 'bulk-give') {
            await handleBulkCommand(interaction, guild, 'give');
          } else if (sub === 'bulk-take') {
            await handleBulkCommand(interaction, guild, 'take');
          }
        } catch (err) {
          logger.error('Slash command /roles failed:', err);
          await replyError(interaction, err);
        }
      },
    });

    ctx.discord.on(Events.InteractionCreate, async (interaction: Interaction) => {
      if (!interaction.isButton()) return;
      const customId = interaction.customId;
      if (
        !customId.startsWith(PANEL_CUSTOM_ID_PREFIX) &&
        !customId.startsWith(BULK_CONFIRM_PREFIX) &&
        !customId.startsWith(BULK_CANCEL_PREFIX)
      ) {
        return;
      }

      try {
        if (customId.startsWith(PANEL_CUSTOM_ID_PREFIX)) {
          await handlePanelButtonClick(interaction);
        } else {
          await bulkManager.handleButtonInteraction(interaction);
        }
      } catch (err) {
        logger.error(`Roles button interaction "${customId}" failed:`, err);
        await replyError(interaction, err);
      }
    });

    ctx.discord.on(Events.MessageReactionAdd, (reaction, user) => {
      void handleReactionChange('add', reaction, user, { store, logger });
    });

    ctx.discord.on(Events.MessageReactionRemove, (reaction, user) => {
      void handleReactionChange('remove', reaction, user, { store, logger });
    });

    async function handleMessagesDeleted(
      guildId: string | null | undefined,
      messageIds: Iterable<string>,
    ): Promise<void> {
      if (!guildId) return;
      const ids = Array.from(messageIds);
      if (ids.length === 0) return;
      try {
        const data = await store.get(guildId);
        const hasAny = ids.some((id) => Boolean(data.reactions[id] || data.panels[id]));
        if (!hasAny) return;
        await mutex.run(guildId, async () => {
          const fresh = await store.get(guildId);
          if (removeMessagesFromData(fresh, ids)) {
            await store.save(guildId, fresh);
          }
        });
      } catch (err) {
        logger.warn(`Failed to clean up deleted messages in guild ${guildId}:`, err);
      }
    }

    ctx.discord.on(Events.MessageDelete, (message: Message | PartialMessage) => {
      void handleMessagesDeleted(message.guildId, [message.id]);
    });

    ctx.discord.on(
      Events.MessageBulkDelete,
      (messages: ReadonlyCollection<Snowflake, Message | PartialMessage>) => {
        const first = messages.first();
        void handleMessagesDeleted(first?.guildId, messages.keys());
      },
    );

    async function fetchPanelMessageForAudit(
      guild: Guild,
      messageId: string,
      knownChannelId: string | undefined,
    ): Promise<Message | null> {
      // Panels always record their channel; without one the message cannot be located cheaply.
      if (!knownChannelId) return null;
      return fetchGuildMessage(guild, knownChannelId, messageId);
    }

    async function auditGuild(guild: Guild): Promise<void> {
      if (disposed) return;
      try {
        const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
        if (!botMember) {
          logger.warn(
            `[roles] Guild "${guild.name}" (${guild.id}): could not resolve bot member during role audit.`,
          );
          return;
        }

        const data = await store.get(guild.id);
        const panelButtonSets: PanelButtonData[][] = [];
        for (const messageId of Object.keys(data.panels)) {
          if (disposed) return;
          const msg = await fetchPanelMessageForAudit(
            guild,
            messageId,
            data.panelChannels?.[messageId],
          );
          if (!msg) continue;
          panelButtonSets.push(
            extractPanelButtonsFromComponents(
              msg.components as unknown as ReadonlyArray<ComponentRowLike>,
            ),
          );
        }

        const configuredRoleIds = collectConfiguredRoleIds(data, panelButtonSets);
        const rolesById = new Map<string, AuditGuildRoleInput>();

        if (configuredRoleIds.length > 0) {
          const fetchedRoles = await guild.roles.fetch().catch(() => null);
          const sourceRoles = fetchedRoles ?? guild.roles.cache;
          for (const role of sourceRoles.values()) {
            if (!role) continue;
            rolesById.set(role.id, {
              ...toRoleCheckSubject(role),
              name: role.name,
            });
          }
        }

        const findings = auditGuildRoles({
          guildId: guild.id,
          guildName: guild.name,
          botHighestPosition: botMember.roles.highest.position,
          botHasManageRoles: botMember.permissions.has(PermissionFlagsBits.ManageRoles),
          configuredRoleIds,
          rolesById,
        });

        for (const finding of findings) {
          logger.warn(formatAuditFinding(finding));
        }
      } catch (err) {
        logger.warn(
          `[roles] Guild "${guild.name}" (${guild.id}): failed to audit configured roles:`,
          err,
        );
      }
    }

    async function auditAllGuilds(): Promise<void> {
      const guilds = Array.from(ctx.discord.client.guilds.cache.values());
      for (const guild of guilds) {
        if (disposed) return;
        await auditGuild(guild);
      }
    }

    ctx.discord.on(Events.ClientReady, () => {
      void auditAllGuilds();
    });

    ctx.discord.on(Events.GuildCreate, (guild: Guild) => {
      void auditGuild(guild);
    });

    if (ctx.discord.client.isReady()) {
      void auditAllGuilds();
    }

    ctx.effect(() => {
      return () => {
        disposed = true;
        bulkManager.dispose();
      };
    }, 'roles:cleanup');
  },
});
