import { definePlugin, type BotState } from '@moddiscordbot/sdk';
import {
  Events,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type VoiceState,
} from 'discord.js';
import { MAX_QUEUE_PER_GUILD, resolveTtsConfig } from './config.ts';
import { t } from './i18n.ts';
import { TtsError, TtsSpeaker } from './synth.ts';
import { prepareSpeech } from './text.ts';
import { VoiceJoinError, VoiceManager, type RequiredVoicePermission } from './voice.ts';

function buildTtsCommand() {
  return new SlashCommandBuilder()
    .setName('tts')
    .setDescription('Text-to-speech voice channel controls')
    .setDescriptionLocalizations({ 'zh-TW': '文字轉語音頻道控制' })
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('join')
        .setNameLocalizations({ 'zh-TW': '加入' })
        .setDescription('Join your current voice channel and read its chat aloud')
        .setDescriptionLocalizations({ 'zh-TW': '加入你所在的語音頻道並朗讀頻道聊天室訊息' }),
    )
    .addSubcommand((sub) =>
      sub
        .setName('leave')
        .setNameLocalizations({ 'zh-TW': '離開' })
        .setDescription('Leave the current voice channel')
        .setDescriptionLocalizations({ 'zh-TW': '離開目前的語音頻道' }),
    )
    .addSubcommand((sub) =>
      sub
        .setName('say')
        .setNameLocalizations({ 'zh-TW': '朗讀' })
        .setDescription('Speak a message in the current voice channel')
        .setDescriptionLocalizations({ 'zh-TW': '在目前的語音頻道朗讀指定文字' })
        .addStringOption((opt) =>
          opt
            .setName('text')
            .setNameLocalizations({ 'zh-TW': '文字' })
            .setDescription('Text to speak aloud')
            .setDescriptionLocalizations({ 'zh-TW': '要朗讀的文字' })
            .setRequired(true),
        ),
    )
    .toJSON();
}

function formatMissingPermissions(
  locale: string | null | undefined,
  missing: readonly RequiredVoicePermission[],
): string {
  const sep = locale?.toLowerCase().startsWith('zh') ? '、' : ', ';
  return missing.map((perm) => t(locale, `perm.${perm}`)).join(sep);
}

function formatJoinError(locale: string | null | undefined, err: unknown): string {
  if (err instanceof VoiceJoinError) {
    switch (err.code) {
      case 'not_in_vc':
        return t(locale, 'join.notInVc');
      case 'already_in':
        return t(locale, 'join.alreadyIn');
      case 'stage_channel':
        return t(locale, 'join.stageChannel');
      case 'no_permission':
        return t(locale, 'join.noPermission', {
          permissions: formatMissingPermissions(locale, err.missingPermissions),
        });
      case 'timeout':
        return t(locale, 'join.timeout');
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return t(locale, 'join.failed', { error: message });
}

export default definePlugin<Record<string, unknown>>({
  name: 'tts',
  inject: ['discord'],
  apply(ctx, rawConfig) {
    const logger = ctx.logger('tts');
    const config = resolveTtsConfig(rawConfig);
    const speaker = new TtsSpeaker();
    let activeClient: Client | null = ctx.discord.client;

    const voiceManager = new VoiceManager({
      config,
      dataDir: ctx.paths.data,
      logger,
      getClient: () => ctx.discord.client,
    });

    function ensureCurrentClient(): void {
      const current = ctx.discord.client;
      if (activeClient && current !== activeClient) {
        logger.info('Discord client replaced; destroying existing voice connections');
        voiceManager.destroyAll();
      }
      activeClient = current;
    }

    async function handleJoin(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      if (!interaction.guild || !interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      ensureCurrentClient();
      const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) {
        await interaction.reply({
          content: t(locale, 'join.notInVc'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { channel } = await voiceManager.joinUserVc(member as GuildMember);
        await interaction.editReply({
          content: t(locale, 'join.success', { channel: channel.name }),
        });
      } catch (err) {
        await interaction.editReply({
          content: formatJoinError(locale, err),
        });
      }
    }

    async function handleLeave(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      if (!interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      ensureCurrentClient();
      if (!voiceManager.isConnected(interaction.guildId)) {
        await interaction.reply({
          content: t(locale, 'leave.notInVc'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      voiceManager.leaveGuild(interaction.guildId);
      await interaction.reply({
        content: t(locale, 'leave.success'),
        flags: MessageFlags.Ephemeral,
      });
    }

    async function handleSay(interaction: ChatInputCommandInteraction): Promise<void> {
      const locale = interaction.locale;
      if (!interaction.guildId) {
        await interaction.reply({
          content: t(locale, 'common.guildOnly'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      ensureCurrentClient();
      const connection = voiceManager.getConnection(interaction.guildId);
      if (!connection || !voiceManager.isConnected(interaction.guildId)) {
        await interaction.reply({
          content: t(locale, 'say.notInVc'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawText = interaction.options.getString('text', true);
      const member = interaction.member as { displayName?: string } | null;
      const speakerName = member?.displayName ?? interaction.user.displayName ?? interaction.user.username;
      const speech = prepareSpeech(rawText, speakerName, config);
      if (!speech) {
        await interaction.reply({
          content: t(locale, 'say.empty'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      voiceManager.notifyActivity(interaction.guildId);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        await speaker.speak(voiceManager.getVoiceModule(), connection, speech);
        await interaction.editReply({
          content: t(locale, 'say.success'),
        });
      } catch (err) {
        if (err instanceof TtsError && err.code === 'queue_full') {
          await interaction.editReply({
            content: t(locale, 'say.queueFull', { max: MAX_QUEUE_PER_GUILD }),
          });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(`Failed to speak via /tts say in guild ${interaction.guildId}:`, err);
        await interaction.editReply({
          content: t(locale, 'say.failed', { error: message }),
        });
      }
    }

    ctx.discord.command({
      data: buildTtsCommand(),
      async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        try {
          if (sub === 'join') {
            await handleJoin(interaction);
          } else if (sub === 'leave') {
            await handleLeave(interaction);
          } else if (sub === 'say') {
            await handleSay(interaction);
          }
        } catch (err) {
          logger.error(`TTS command "/tts ${sub}" failed:`, err);
          const payload = {
            content: t(interaction.locale, 'common.error'),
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
      },
    });

    ctx.discord.on(Events.MessageCreate, async (message: Message) => {
      ensureCurrentClient();
      const client = ctx.discord.client;
      if (!message.guildId) return;
      if (client.user && message.author?.id === client.user.id) return;
      if (message.webhookId) return;
      if (client.user && message.mentions?.has?.(client.user)) return;

      const connectedChannelId = voiceManager.getConnectedChannelId(message.guildId);
      if (!connectedChannelId || message.channelId !== connectedChannelId) return;

      if (config.ignoreBots && message.author?.bot) return;
      if (config.ignoreAttachments) {
        if (message.attachments.size > 0 || message.stickers.size > 0) return;
      }

      const content = (message.content ?? '').trim();
      if (!content) return;

      const speakerName = message.member?.displayName ?? message.author.username;
      const speech = prepareSpeech(content, speakerName, config);
      if (!speech) return;

      const connection = voiceManager.getConnection(message.guildId);
      if (!connection) return;

      voiceManager.notifyActivity(message.guildId);
      logger.info(
        `Speaking user=${message.author.username}(${message.author.id}) guild=${message.guildId} channel=${message.channelId} chars=${speech.text.length}`,
      );
      try {
        await speaker.speak(voiceManager.getVoiceModule(), connection, speech);
      } catch (err) {
        logger.warn(`Failed to speak message in guild ${message.guildId}:`, err);
      }
    });

    ctx.discord.on(Events.VoiceStateUpdate, (oldState: VoiceState, newState: VoiceState) => {
      ensureCurrentClient();
      voiceManager.handleVoiceStateUpdate(oldState, newState);
    });

    ctx.discord.on(Events.GuildDelete, (guild: Guild) => {
      voiceManager.leaveGuild(guild.id);
    });

    ctx.discord.on(Events.ClientReady, () => {
      ensureCurrentClient();
    });

    ctx.on('discord/state' as never, (state: BotState) => {
      if (state.status === 'stopped' || state.status === 'error') {
        voiceManager.destroyAll();
      } else {
        ensureCurrentClient();
      }
    });

    ctx.effect(() => {
      return () => {
        voiceManager.destroyAll();
      };
    }, 'tts:cleanup');
  },
});
