import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { definePlugin } from '@moddiscordbot/sdk';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  Events,
  InteractionContextType,
  MessageFlags,
  MessageType,
  PermissionFlagsBits as P,
  RoleSelectMenuBuilder,
  SlashCommandBuilder,
  time,
  type ChatInputCommandInteraction,
  type Guild,
  type Interaction,
  type MessageComponentInteraction,
} from 'discord.js';
import { local, midnight, Store, type Config, type Draft } from './store.ts';
import { channels, language, report } from './reports.ts';

const en = language('en');
const zh = language('zh-TW');
const command = new SlashCommandBuilder()
  .setName('activity')
  .setNameLocalization('zh-TW', '活躍統計')
  .setDescription(en('activity'))
  .setDescriptionLocalization('zh-TW', zh('activity'))
  .setContexts(InteractionContextType.Guild);
for (const [name, label] of Object.entries({
  setup: '設定',
  me: '我的統計',
  overview: '總覽',
  top: '排行榜',
  regulars: '常態活躍',
  privacy: '隱私',
})) {
  command.addSubcommand((sub) => {
    sub
      .setName(name)
      .setNameLocalization('zh-TW', label)
      .setDescription(en(name))
      .setDescriptionLocalization('zh-TW', zh(name));
    if (name === 'setup')
      sub.addStringOption((o) =>
        o
          .setName('timezone')
          .setNameLocalization('zh-TW', '時區')
          .setDescription(en('zone'))
          .setDescriptionLocalization('zh-TW', zh('zone'))
          .setMaxLength(64),
      );
    if (['overview', 'top'].includes(name))
      sub.addIntegerOption((o) =>
        o
          .setName('days')
          .setNameLocalization('zh-TW', '天數')
          .setDescription(en('period'))
          .setDescriptionLocalization('zh-TW', zh('period'))
          .addChoices(...[1, 7, 30].map((value) => ({ name: String(value), value }))),
      );
    if (['regulars', 'top'].includes(name))
      sub.addIntegerOption((o) =>
        o
          .setName('page')
          .setNameLocalization('zh-TW', '頁碼')
          .setDescription(en('page'))
          .setDescriptionLocalization('zh-TW', zh('page'))
          .setMinValue(1)
          .setMaxValue(10000),
      );
    return sub;
  });
}

export function accessible(guild: Guild, id: string) {
  const ch = guild.channels.cache.get(id);
  const me = guild.members.me;
  return !!(
    me &&
    ch?.type === ChannelType.GuildText &&
    !/^ticket-\d+$/.test(ch.name) &&
    ch.permissionsFor(me)?.has(P.ViewChannel) &&
    ch.permissionsFor(guild.roles.everyone, false)?.has([P.ViewChannel, P.SendMessages], false) &&
    !ch.permissionOverwrites.cache.some((o) => o.deny.has(P.ViewChannel, false))
  );
}

interface EventData {
  id: string;
  guild_id?: string;
  channel_id: string;
  timestamp: string;
  type: number;
  webhook_id?: string;
  author?: { id: string; bot?: boolean; system?: boolean };
  member?: { roles?: string[] };
}

export function accept(c: Config, m: EventData) {
  if (
    !m.guild_id ||
    !m.author?.id ||
    m.author.bot ||
    m.author.system ||
    m.webhook_id ||
    ![MessageType.Default, MessageType.Reply].includes(m.type) ||
    !c.enabled ||
    !c.channels.includes(m.channel_id)
  )
    return false;
  const roles = m.member?.roles;
  return (
    !c.excluded.length ||
    (Array.isArray(roles) && !c.excluded.some((id) => id === m.guild_id || roles.includes(id)))
  );
}

type Text = ReturnType<typeof language>;
function panel(d: Draft, token: string, t: Text, saved = false) {
  const c = d.config;
  const embed = new EmbedBuilder()
    .setTitle(t(saved ? 'saved' : d.phase) + ' · ' + t(c.enabled ? 'on' : 'off'))
    .setColor(saved ? 0x137f78 : 0x5865f2)
    .addFields(
      { name: t('channels'), value: channels(c.channels) },
      { name: t('excluded'), value: c.excluded.map((id) => '<@&' + id + '>').join(' ') || '—' },
      { name: t('board'), value: c.board ? channels([c.board]) : t('off') },
      { name: t('zone'), value: c.zone },
    );
  if (c.blocked.length) embed.addFields({ name: t('blocked'), value: channels(c.blocked) });
  if (d.zone !== c.zone || (c.pending && d.zone !== c.pending.zone)) {
    embed.addFields({
      name: t('timezone'),
      value: d.zone + ' · ' + time(new Date(midnight(Date.now(), c.zone, true))) + '\n' + t('zoneHint'),
    });
  }
  if (c.enabled) embed.setDescription(t('notice'));
  const id = (key: string) => 'activity:' + key + ':' + token;
  const button = (key: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(id(key)).setLabel(t(key)).setStyle(style);
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  const select = (key: string, values: string[], max: number) =>
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId(id(key))
        .setChannelTypes(ChannelType.GuildText)
        .setMinValues(0)
        .setMaxValues(max)
        .setPlaceholder(t(key))
        .setDefaultChannels(...values),
    );
  const editing = d.phase === 'edit';
  if (editing)
    buttons.addComponents(
      button(c.enabled ? 'disable' : 'enable'),
      button('preview', ButtonStyle.Primary),
    );
  else {
    const confirm = d.phase === 'preview' && d.zone !== (c.pending?.zone ?? c.zone);
    buttons.addComponents(button('back'), button(confirm ? 'confirm' : 'save', ButtonStyle.Success));
  }
  const components = saved
    ? []
    : editing
      ? [
          select('channels', c.channels, 25),
          new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
            new RoleSelectMenuBuilder()
              .setCustomId(id('excluded'))
              .setPlaceholder(t('excluded'))
              .setMinValues(0)
              .setMaxValues(25)
              .setDefaultRoles(...c.excluded),
          ),
          select('board', c.board ? [c.board] : [], 1),
          buttons,
        ]
      : [buttons];
  return { embeds: [embed], components };
}

export default definePlugin({
  name: 'activity',
  inject: ['discord'],
  apply(ctx) {
    const folder = join(ctx.paths.data, 'plugin-data', 'activity');
    mkdirSync(folder, { recursive: true });
    const store = new Store(join(folder, 'activity.sqlite'));
    let disposed = false;
    function audit(g: string, now: number, restart = false, disconnect = false) {
      const guild = ctx.discord.client.guilds.cache.get(g);
      const online = !!guild?.available && !disconnect && ctx.discord.client.isReady();
      const blocked =
        guild && online ? store.get(g).channels.filter((id) => !accessible(guild, id)) : [];
      store.tick(g, now, online, blocked, restart);
    }
    function sweep(restart = false, disconnect = false) {
      if (disposed) return;
      try {
        const now = Date.now();
        for (const row of store.db.prepare('SELECT g FROM config').all())
          audit(String(row.g), now, restart, disconnect);
        store.clean(now);
      } catch {
        console.error('[activity] Maintenance failed');
      }
    }
    sweep(true);
    const interval = setInterval(sweep, 30000);
    interval.unref?.();
    ctx.discord.on(Events.ClientReady, () => sweep());
    ctx.discord.on(Events.ShardDisconnect, () => sweep(false, true));
    ctx.discord.on(Events.ShardResume, () => sweep());
    ctx.discord.on(Events.ChannelUpdate, (_, ch) => {
      if (ch.guild) sweep();
    });
    ctx.discord.on(Events.ChannelDelete, (ch) => {
      if (ch.guild) sweep();
    });

    // Use only the create dispatch. Role exclusions depend on this exact event,
    // not a possibly stale GuildMember from the shared client's cache.
    ctx.discord.on(Events.Raw, (packet: { t: string; d: EventData }) => {
      if (disposed || packet.t !== 'MESSAGE_CREATE') return;
      const m = packet.d;
      const g = m.guild_id;
      if (!g || !m.author) return;
      try {
        const guild = ctx.discord.client.guilds.cache.get(g);
        const c = store.get(g);
        if (!guild || !accept(c, m) || !accessible(guild, m.channel_id)) return;
        const at = Date.parse(m.timestamp);
        if (Number.isFinite(at)) store.record(g, m.author.id, m.channel_id, m.id, at, Date.now());
      } catch {
        console.error('[activity] Could not record message event');
      }
    });

    async function handle(i: ChatInputCommandInteraction | MessageComponentInteraction) {
      if (disposed) return;
      const t = language(i.locale);
      const slash = i.isChatInputCommand();
      const [, action = '', token = ''] = slash ? [] : i.customId.split(':');
      const mode = slash ? i.options.getSubcommand() : action === 'privacy' ? 'privacy' : 'setup';
      if (slash) await i.deferReply({ flags: MessageFlags.Ephemeral });
      else await i.deferUpdate();
      if (disposed) return;
      const error = (key: string) => i.editReply({ content: t(key), embeds: [], components: [] });
      if (!i.inCachedGuild()) return error('denied');
      const g = i.guildId,
        u = i.user.id,
        now = Date.now();
      const admin = i.memberPermissions.has(P.ManageGuild);
      if (mode === 'privacy') {
        if (!slash && token !== g) return error('denied');
        const hide = store.privacy(g, u, slash ? undefined : i.customId.endsWith(':hide'));
        const button = new ButtonBuilder()
          .setLabel(t(hide ? 'show' : 'hide'))
          .setStyle(ButtonStyle.Primary)
          .setCustomId('activity:privacy:' + g + (hide ? ':show' : ':hide'));
        return i.editReply({
          content: t(hide ? 'hidden' : 'visible') + '\n' + t('privacyHint'),
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
        });
      }
      if (!admin && !['me', 'top'].includes(mode)) return error('denied');
      audit(g, now);
      const c = store.get(g);
      const safe = (id: string) => accessible(i.guild, id);
      if (mode === 'setup') {
        const d: Draft | undefined = slash
          ? {
              config: c,
              zone: i.options.getString('timezone')?.trim() ?? c.pending?.zone ?? c.zone,
              phase: 'edit',
            }
          : store.read(g, u, token, now);
        if (!d || d.config.version !== c.version) return error('stale');
        try {
          local(now, d.zone);
        } catch {
          return error('badZone');
        }
        const cfg = d.config;
        if (!slash) {
          if (action === 'back') d.phase = 'edit';
          else if (d.phase === 'edit') {
            if (action === 'channels' && i.isChannelSelectMenu()) cfg.channels = i.values.sort();
            if (action === 'board' && i.isChannelSelectMenu()) cfg.board = i.values[0] ?? '';
            if (action === 'excluded' && i.isRoleSelectMenu()) cfg.excluded = i.values.sort();
            if (action === 'enable' || action === 'disable') cfg.enabled = action === 'enable';
            if (action === 'preview') d.phase = 'preview';
          } else if (action === 'confirm') d.phase = 'confirm';
          else if (action === 'save') {
            if (d.phase !== 'confirm' && d.zone !== (c.pending?.zone ?? c.zone)) return error('stale');
            if (
              (cfg.enabled &&
                (!cfg.channels.length ||
                  !cfg.channels.every(safe) ||
                  !cfg.excluded.every((id) => i.guild.roles.cache.has(id)))) ||
              (cfg.board && !safe(cfg.board))
            )
              return error('invalid');
            store.configure(g, d, now);
            return i.editReply(panel(d, '', t, true));
          }
        }
        return i.editReply(panel(d, store.draft(g, u, d, now), t));
      }
      if (!slash) return error('denied');
      if (mode === 'top' && !admin && (c.board !== i.channelId || !safe(c.board)))
        return error('denied');
      const period = mode === 'me' ? 30 : (i.options.getInteger('days') ?? 7);
      const result = await report(
        store,
        i.guild,
        c,
        t,
        mode,
        u,
        now,
        period,
        i.options.getInteger('page') ?? 1,
        admin,
        safe,
      );
      if (disposed) return;
      if (!admin && mode === 'top' && (store.get(g).version !== c.version || !safe(c.board)))
        return error('denied');
      return i.editReply({ embeds: [result], allowedMentions: { parse: [] } });
    }

    async function run(i: ChatInputCommandInteraction | MessageComponentInteraction) {
      try {
        await handle(i);
      } catch {
        if (!disposed && i.deferred)
          await i
            .editReply({ content: language(i.locale)('error'), embeds: [], components: [] })
            .catch(() => {});
      }
    }
    ctx.discord.command({ data: command.toJSON(), execute: run });
    ctx.discord.on(Events.InteractionCreate, (i: Interaction) => {
      if (i.isMessageComponent() && i.customId.startsWith('activity:')) return run(i);
    });
    ctx.effect(
      () => () => {
        clearInterval(interval);
        sweep(false, true);
        disposed = true;
        store.db.close();
      },
      'activity:cleanup',
    );
  },
});
