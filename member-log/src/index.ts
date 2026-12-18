import { definePlugin } from '@moddiscordbot/sdk';
import {
  ChannelType,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type PartialGuildMember,
} from 'discord.js';
import { t } from './i18n.ts';
import {
  buildJoinPayload,
  buildLeavePayload,
  buildStatusEmbed,
  type JoinMemberData,
  type LeaveMemberData,
} from './render.ts';
import { MAX_MESSAGE_LENGTH, type NotificationStyle } from './settings.ts';
import { MemberLogStore, StoreCorruptError } from './store.ts';

const REQUIRED_CHANNEL_PERMISSIONS = [
  { flag: PermissionFlagsBits.ViewChannel, key: 'perm.ViewChannel' },
  { flag: PermissionFlagsBits.SendMessages, key: 'perm.SendMessages' },
  { flag: PermissionFlagsBits.EmbedLinks, key: 'perm.EmbedLinks' },
] as const;

function buildMemberLogCommand() {
  return new SlashCommandBuilder()
    .setName('member-log')
    .setNameLocalizations({ 'zh-TW': '成員通知' })
    .setDescription('Configure member join and leave notifications')
    .setDescriptionLocalizations({ 'zh-TW': '設定成員加入與離開通知' })
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('join')
        .setNameLocalizations({ 'zh-TW': '加入' })
        .setDescription('Enable join notifications in a channel')
        .setDescriptionLocalizations({ 'zh-TW': '在指定頻道啟用成員加入通知' })
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setNameLocalizations({ 'zh-TW': '頻道' })
            .setDescription('Text channel to post join notifications in')
            .setDescriptionLocalizations({ 'zh-TW': '發送加入通知的文字頻道' })
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('message')
            .setNameLocalizations({ 'zh-TW': '訊息' })
            .setDescription('Custom message template (use "default" to restore default)')
            .setDescriptionLocalizations({ 'zh-TW': '自訂訊息範本（輸入 default 還原預設）' })
            .setMaxLength(MAX_MESSAGE_LENGTH)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('leave')
        .setNameLocalizations({ 'zh-TW': '離開' })
        .setDescription('Enable leave notifications in a channel')
        .setDescriptionLocalizations({ 'zh-TW': '在指定頻道啟用成員離開通知' })
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setNameLocalizations({ 'zh-TW': '頻道' })
            .setDescription('Text channel to post leave notifications in')
            .setDescriptionLocalizations({ 'zh-TW': '發送離開通知的文字頻道' })
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('message')
            .setNameLocalizations({ 'zh-TW': '訊息' })
            .setDescription('Custom message template (use "default" to restore default)')
            .setDescriptionLocalizations({ 'zh-TW': '自訂訊息範本（輸入 default 還原預設）' })
            .setMaxLength(MAX_MESSAGE_LENGTH)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('style')
        .setNameLocalizations({ 'zh-TW': '樣式' })
        .setDescription('Set notification message style')
        .setDescriptionLocalizations({ 'zh-TW': '設定通知訊息樣式' })
        .addStringOption((opt) =>
          opt
            .setName('value')
            .setNameLocalizations({ 'zh-TW': '樣式' })
            .setDescription('Message style')
            .setDescriptionLocalizations({ 'zh-TW': '訊息樣式' })
            .addChoices(
              { name: 'Embed', name_localizations: { 'zh-TW': '嵌入訊息' }, value: 'embed' },
              { name: 'Plain text', name_localizations: { 'zh-TW': '純文字' }, value: 'text' },
            )
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('off')
        .setNameLocalizations({ 'zh-TW': '關閉' })
        .setDescription('Disable join and/or leave notifications')
        .setDescriptionLocalizations({ 'zh-TW': '關閉加入或離開通知' })
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setNameLocalizations({ 'zh-TW': '類型' })
            .setDescription('Which notifications to disable')
            .setDescriptionLocalizations({ 'zh-TW': '要關閉的通知類型' })
            .addChoices(
              { name: 'Join', name_localizations: { 'zh-TW': '加入通知' }, value: 'join' },
              { name: 'Leave', name_localizations: { 'zh-TW': '離開通知' }, value: 'leave' },
              { name: 'Both', name_localizations: { 'zh-TW': '全部' }, value: 'both' },
            )
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('test')
        .setNameLocalizations({ 'zh-TW': '測試' })
        .setDescription('Preview a join or leave notification using your own profile')
        .setDescriptionLocalizations({ 'zh-TW': '以你的帳號預覽加入或離開通知' })
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setNameLocalizations({ 'zh-TW': '類型' })
            .setDescription('Which notification to preview')
            .setDescriptionLocalizations({ 'zh-TW': '要預覽的通知類型' })
            .addChoices(
              { name: 'Join', name_localizations: { 'zh-TW': '加入通知' }, value: 'join' },
              { name: 'Leave', name_localizations: { 'zh-TW': '離開通知' }, value: 'leave' },
            )
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setNameLocalizations({ 'zh-TW': '狀態' })
        .setDescription('Show current member log settings')
        .setDescriptionLocalizations({ 'zh-TW': '顯示目前的成員進出通知設定' }),
    )
    .toJSON();
}

function getMissingChannelPermissions(
  guild: Guild,
  channel: GuildBasedChannel,
): Array<(typeof REQUIRED_CHANNEL_PERMISSIONS)[number]['key']> {
  const me = guild.members.me;
  if (!me) {
    return REQUIRED_CHANNEL_PERMISSIONS.map((p) => p.key);
  }
  const perms = channel.permissionsFor(me);
  if (!perms) {
    return REQUIRED_CHANNEL_PERMISSIONS.map((p) => p.key);
  }
  const missing: Array<(typeof REQUIRED_CHANNEL_PERMISSIONS)[number]['key']> = [];
  for (const req of REQUIRED_CHANNEL_PERMISSIONS) {
    if (!perms.has(req.flag)) {
      missing.push(req.key);
    }
  }
  return missing;
}

export default definePlugin({
  name: 'member-log',
  inject: ['discord'],
  apply(ctx) {
    const logger = ctx.logger('member-log');
    const store = new MemberLogStore(ctx.paths.data, logger);
    /** Tracks `${guildId}:${channelId}` warnings already logged until settings change for that guild. */
    const warnedChannels = new Set<string>();

    function clearGuildWarnings(guildId: string): void {
      const prefix = `${guildId}:`;
      for (const key of warnedChannels) {
        if (key.startsWith(prefix)) {
          warnedChannels.delete(key);
        }
      }
    }

    function warnChannelOnce(guildId: string, channelId: string, reason: string): void {
      const key = `${guildId}:${channelId}`;
      if (warnedChannels.has(key)) return;
      warnedChannels.add(key);
      logger.warn(`Skipping member-log message for guild ${guildId} channel ${channelId}: ${reason}`);
    }

    async function resolveSendableChannel(guild: Guild, channelId: string) {
      let channel: GuildBasedChannel | null = guild.channels.cache.get(channelId) ?? null;
      if (!channel) {
        try {
          channel = await guild.channels.fetch(channelId);
        } catch {
          channel = null;
        }
      }
      if (!channel) {
        warnChannelOnce(guild.id, channelId, 'channel not found');
        return null;
      }
      if (!channel.isTextBased() || !('send' in channel) || typeof channel.send !== 'function') {
        warnChannelOnce(guild.id, channelId, 'channel is not text-based');
        return null;
      }
      const missing = getMissingChannelPermissions(guild, channel);
      if (missing.length > 0) {
        warnChannelOnce(
          guild.id,
          channelId,
          `missing permissions (${missing.map((k) => k.replace('perm.', '')).join(', ')})`,
        );
        return null;
      }
      return channel;
    }

    async function handleSetEvent(
      interaction: ChatInputCommandInteraction,
      kind: 'join' | 'leave',
    ): Promise<void> {
      const locale = interaction.locale;
      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawChannel = interaction.options.getChannel('channel', true);
      let channel: GuildBasedChannel | null = guild.channels.cache.get(rawChannel.id) ?? null;
      if (!channel) {
        try {
          channel = await guild.channels.fetch(rawChannel.id);
        } catch {
          channel = null;
        }
      }

      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        await interaction.reply({
          content: t(locale, 'cmd.invalidChannel'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const missing = getMissingChannelPermissions(guild, channel);
      if (missing.length > 0) {
        const permNames = missing.map((key) => t(locale, key)).join(', ');
        await interaction.reply({
          content: t(locale, 'cmd.missingPermissions', {
            channel: `<#${channel.id}>`,
            permissions: permNames,
          }),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const messageOpt = interaction.options.getString('message');
      if (messageOpt !== null && messageOpt.length > MAX_MESSAGE_LENGTH) {
        await interaction.reply({
          content: t(locale, 'cmd.messageTooLong', { max: MAX_MESSAGE_LENGTH }),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const updated = await store.update(guild.id, (settings) => {
        const target = settings[kind];
        target.enabled = true;
        target.channelId = channel.id;
        if (messageOpt !== null) {
          const trimmed = messageOpt.trim();
          if (trimmed.length === 0 || trimmed.toLowerCase() === 'default') {
            target.message = null;
          } else {
            target.message = messageOpt;
          }
        }
        return target.message;
      });

      clearGuildWarnings(guild.id);

      const templateLabel = updated
        ? t(locale, 'cmd.templateCustom')
        : t(locale, 'cmd.templateDefault');
      const key = kind === 'join' ? 'cmd.joinUpdated' : 'cmd.leaveUpdated';
      await interaction.reply({
        content: t(locale, key, {
          channel: `<#${channel.id}>`,
          template: templateLabel,
        }),
        flags: MessageFlags.Ephemeral,
      });
    }

    async function handleStyle(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const value = interaction.options.getString('value', true) as NotificationStyle;
      await store.update(guild.id, (settings) => {
        settings.style = value === 'text' ? 'text' : 'embed';
      });
      clearGuildWarnings(guild.id);

      const styleLabel = value === 'text' ? t(locale, 'style.text') : t(locale, 'style.embed');
      await interaction.reply({
        content: t(locale, 'cmd.styleUpdated', { style: styleLabel }),
        flags: MessageFlags.Ephemeral,
      });
    }

    async function handleOff(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const type = interaction.options.getString('type', true);
      await store.update(guild.id, (settings) => {
        if (type === 'join' || type === 'both') {
          settings.join.enabled = false;
        }
        if (type === 'leave' || type === 'both') {
          settings.leave.enabled = false;
        }
      });
      clearGuildWarnings(guild.id);

      const key =
        type === 'join' ? 'cmd.offJoin' : type === 'leave' ? 'cmd.offLeave' : 'cmd.offBoth';
      await interaction.reply({
        content: t(locale, key),
        flags: MessageFlags.Ephemeral,
      });
    }

    async function handleTest(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const type = interaction.options.getString('type', true);
      const settings = await store.get(guild.id);

      let member: GuildMember | null = null;
      try {
        member = await guild.members.fetch(interaction.user.id);
      } catch {
        member = null;
      }

      const user = member?.user ?? interaction.user;
      const displayName = member?.displayName ?? user.displayName ?? user.username;
      const avatarUrl = user.displayAvatarURL();

      if (type === 'join') {
        const data: JoinMemberData = {
          userId: user.id,
          username: user.username,
          displayName,
          avatarUrl,
          createdTimestamp: user.createdTimestamp,
          guildName: guild.name,
          memberCount: guild.memberCount,
        };
        const payload = buildJoinPayload(
          data,
          settings.style,
          settings.join.message,
          guild.preferredLocale,
        );
        await interaction.reply({
          content: payload.content,
          embeds: payload.embeds,
          allowedMentions: payload.allowedMentions,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const roleIds = member
        ? [...member.roles.cache.values()]
            .filter((role) => role.id !== guild.id)
            .map((role) => role.id)
        : null;
      const data: LeaveMemberData = {
        userId: user.id,
        username: user.username,
        displayName,
        avatarUrl,
        joinedTimestamp: member?.joinedTimestamp ?? null,
        roleIds,
        guildName: guild.name,
        memberCount: guild.memberCount,
      };
      const payload = buildLeavePayload(
        data,
        settings.style,
        settings.leave.message,
        guild.preferredLocale,
      );
      await interaction.reply({
        content: payload.content,
        embeds: payload.embeds,
        allowedMentions: payload.allowedMentions,
        flags: MessageFlags.Ephemeral,
      });
    }

    async function handleStatus(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const settings = await store.get(guild.id);
      const embed = buildStatusEmbed(settings, locale);
      await interaction.reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
      });
    }

    async function replyInteractionError(
      interaction: ChatInputCommandInteraction,
      err: unknown,
    ): Promise<void> {
      const content =
        err instanceof StoreCorruptError
          ? t(interaction.locale, 'common.storeCorrupt')
          : t(interaction.locale, 'common.error');
      const payload = { content, flags: MessageFlags.Ephemeral } as const;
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

    ctx.discord.command({
      data: buildMemberLogCommand(),
      async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        try {
          if (sub === 'join') {
            await handleSetEvent(interaction, 'join');
          } else if (sub === 'leave') {
            await handleSetEvent(interaction, 'leave');
          } else if (sub === 'style') {
            await handleStyle(interaction);
          } else if (sub === 'off') {
            await handleOff(interaction);
          } else if (sub === 'test') {
            await handleTest(interaction);
          } else if (sub === 'status') {
            await handleStatus(interaction);
          }
        } catch (err) {
          logger.error(`Member log command "/member-log ${sub}" failed:`, err);
          await replyInteractionError(interaction, err);
        }
      },
    });

    ctx.discord.on(Events.GuildMemberAdd, async (rawMember: GuildMember | PartialGuildMember) => {
      try {
        let member: GuildMember | PartialGuildMember = rawMember;
        if (member.partial) {
          try {
            member = await member.fetch();
          } catch (err) {
            logger.warn(`Failed to fetch partial joining member ${member.id}:`, err);
          }
        }

        const guild = member.guild;
        const settings = await store.get(guild.id);
        if (!settings.join.enabled || !settings.join.channelId) return;

        const channel = await resolveSendableChannel(guild, settings.join.channelId);
        if (!channel) return;

        const user = member.user;
        const data: JoinMemberData = {
          userId: user.id,
          username: user.username,
          displayName: member.partial
            ? (user.displayName ?? user.username)
            : (member.displayName || user.username),
          avatarUrl: user.displayAvatarURL(),
          createdTimestamp: user.createdTimestamp,
          guildName: guild.name,
          memberCount: guild.memberCount,
        };

        const payload = buildJoinPayload(
          data,
          settings.style,
          settings.join.message,
          guild.preferredLocale,
        );
        await channel.send(payload);
      } catch (err) {
        logger.warn(`Failed to handle GuildMemberAdd in guild ${rawMember.guild.id}:`, err);
      }
    });

    ctx.discord.on(Events.GuildMemberRemove, async (member: GuildMember | PartialGuildMember) => {
      try {
        const guild = member.guild;
        const settings = await store.get(guild.id);
        if (!settings.leave.enabled || !settings.leave.channelId) return;

        const channel = await resolveSendableChannel(guild, settings.leave.channelId);
        if (!channel) return;

        let user = member.user;
        if (user.partial) {
          try {
            user = await user.fetch();
          } catch (err) {
            logger.warn(`Failed to fetch partial leaving user ${user.id}:`, err);
          }
        }

        const roleIds = member.partial
          ? null
          : [...member.roles.cache.values()]
              .filter((role) => role.id !== guild.id)
              .map((role) => role.id);

        const data: LeaveMemberData = {
          userId: user.id,
          username: user.username,
          displayName: member.partial
            ? (user.displayName ?? user.username)
            : (member.displayName || user.username),
          avatarUrl: user.displayAvatarURL(),
          joinedTimestamp: member.partial ? null : member.joinedTimestamp,
          roleIds,
          guildName: guild.name,
          memberCount: guild.memberCount,
        };

        const payload = buildLeavePayload(
          data,
          settings.style,
          settings.leave.message,
          guild.preferredLocale,
        );
        await channel.send(payload);
      } catch (err) {
        logger.warn(`Failed to handle GuildMemberRemove in guild ${member.guild.id}:`, err);
      }
    });
  },
});
