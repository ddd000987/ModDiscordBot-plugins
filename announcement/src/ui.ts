import { createTranslator } from '@moddiscordbot/sdk';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ModalSubmitInteraction,
} from 'discord.js';
import en from '../lang/en.json' with { type: 'json' };
import zh from '../lang/zh-TW.json' with { type: 'json' };
import { colors } from './content.ts';
import { local, next, upcoming, type Rule } from './time.ts';
import { states, type Job } from './store.ts';

export const translate = createTranslator({ en, 'zh-TW': zh });
export type T = (key: string) => string;
const desc = (key: keyof typeof en) => ({ 'zh-TW': zh[key] });
const option = (name: keyof typeof en) => ({
  name: en[name],
  name_localizations: desc(name),
  value: name,
});
export const channels = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;
export const command = new SlashCommandBuilder()
  .setName('announce')
  .setNameLocalizations({ 'zh-TW': '公告' })
  .setDescription(en.announce)
  .setDescriptionLocalizations(desc('announce'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addSubcommand((s) =>
    s
      .setName('create')
      .setNameLocalizations({ 'zh-TW': '建立' })
      .setDescription(en.create)
      .setDescriptionLocalizations(desc('create'))
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setNameLocalizations({ 'zh-TW': '頻道' })
          .setDescription(en.channelOption)
          .setDescriptionLocalizations(desc('channelOption'))
          .addChannelTypes(...channels)
          .setRequired(true),
      )
      .addStringOption((o) =>
        o
          .setName('format')
          .setNameLocalizations({ 'zh-TW': '格式' })
          .setDescription(en.format)
          .setDescriptionLocalizations(desc('format'))
          .addChoices(option('plain'), option('card')),
      )
      .addStringOption((o) =>
        o
          .setName('style')
          .setNameLocalizations({ 'zh-TW': '樣式' })
          .setDescription(en.style)
          .setDescriptionLocalizations(desc('style'))
          .addChoices(...Object.keys(colors).map((k) => option(k as keyof typeof colors))),
      )
      .addStringOption((o) =>
        o
          .setName('template')
          .setNameLocalizations({ 'zh-TW': '範本' })
          .setDescription(en.template)
          .setDescriptionLocalizations(desc('template')),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('manage')
      .setNameLocalizations({ 'zh-TW': '管理' })
      .setDescription(en.manage)
      .setDescriptionLocalizations(desc('manage'))
      .addStringOption((o) =>
        o
          .setName('id')
          .setNameLocalizations({ 'zh-TW': '編號' })
          .setDescription('ID')
          .setRequired(true),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('list')
      .setNameLocalizations({ 'zh-TW': '列表' })
      .setDescription(en.list)
      .setDescriptionLocalizations(desc('list'))
      .addStringOption((o) =>
        o
          .setName('status')
          .setNameLocalizations({ 'zh-TW': '狀態' })
          .setDescription(en.filter)
          .setDescriptionLocalizations(desc('filter'))
          .addChoices(...states.map(option)),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('templates')
      .setNameLocalizations({ 'zh-TW': '範本列表' })
      .setDescription(en.templates)
      .setDescriptionLocalizations(desc('templates')),
  )
  .addSubcommand((s) =>
    s
      .setName('timezone')
      .setNameLocalizations({ 'zh-TW': '時區' })
      .setDescription(en.timezone)
      .setDescriptionLocalizations(desc('timezone'))
      .addStringOption((o) =>
        o
          .setName('zone')
          .setNameLocalizations({ 'zh-TW': '時區' })
          .setDescription('Asia/Taipei')
          .setRequired(true)
          .setMaxLength(64),
      ),
  )
  .toJSON();

export const modes = ['now', 'once', 'daily', 'weekly', 'monthly'];
export const forms = ['body', 'appearance', 'details', 'save', 'once', 'daily', 'weekly', 'monthly'];
export const stamp = (ms: number) => '<t:' + Math.floor(ms / 1000) + ':f>';
export const key = (j: Job, action: string) => ['announcement', j.id, j.version, action].join(':');
export const buttons = (items: [string, string, number?][]) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    items.map(([id, label, style]) =>
      new ButtonBuilder()
        .setLabel(label)
        .setCustomId(id)
        .setStyle(style || 2),
    ),
  );
export const menu = (id: string, title: string, choices: [string, string][]) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setPlaceholder(title)
      .setCustomId(id)
      .addOptions(choices.map(([value, label]) => ({ value, label }))),
  );

export function modal(j: Job, action: string, t: T) {
  const form = new ModalBuilder().setCustomId(key(j, 'submit-' + action)).setTitle(t(action));
  const field = (
    id: string,
    label: string,
    initial = '',
    multi = false,
    required = false,
    max = 4000,
    placeholder = '',
  ) => {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(t(label))
      .setRequired(required)
      .setMaxLength(max)
      .setStyle(multi ? TextInputStyle.Paragraph : TextInputStyle.Short);
    if (initial) input.setValue(initial);
    if (placeholder) input.setPlaceholder(placeholder);
    form.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  };
  const c = j.body;
  const r = j.rule;
  if (action === 'body') {
    field(
      'text',
      c.card ? 'intro' : 'text',
      c.text,
      true,
      !c.card,
      2000,
      '{server} {count} {date} {time} {channel}',
    );
    if (c.card) {
      field('title', 'title', c.title, false, false, 256);
      field('description', 'description', c.description, true);
      field('footer', 'footer', c.footer, true, false, 2048);
    }
  } else if (action === 'appearance') {
    field('color', 'hex', c.color, false, false, 12, 'blue purple green orange red');
    for (const k of ['url', 'thumbnail', 'image'] as const)
      field(k, k === 'url' ? 'titleUrl' : k, c[k], false, false, 512, 'https://');
    field('timestamp', 'stamp', c.timestamp, false, false, 3);
  } else if (action === 'details') {
    if (c.card) field('fields', 'fieldLabel', c.fields, true, false, 4000, 'A | B | inline');
    field('links', 'linkLabel', c.links, true, false, 4000, 'Discord | https://discord.com | 🌐');
  } else if (action === 'save') field('name', 'name', '', false, true, 64);
  else {
    field('date', 'start', r.date || local(r.zone, Date.now()).date, false, action === 'once', 10);
    field('time', 'timeLabel', r.time, false, true, 5);
    if (action === 'weekly' || action === 'monthly')
      field(
        'days',
        action === 'weekly' ? 'weekday' : 'monthday',
        action === r.mode ? r.days : '',
        false,
        true,
        20,
      );
    if (action !== 'once') field('end', 'end', r.end, false, false, 10);
  }
  return form;
}

export function submit(i: ModalSubmitInteraction, j: Job, action: string) {
  const val = (k: string) => (i.fields.fields.has(k) ? i.fields.getTextInputValue(k).trim() : '');
  if (modes.includes(action)) {
    j.rule = {
      mode: action as Rule['mode'],
      zone: j.rule.zone,
      time: val('time'),
      date: val('date') || local(j.rule.zone, Date.now()).date,
      days: val('days').replaceAll(' ', ''),
      end: val('end'),
    };
    j.used = 0;
    j.due = next(j.rule, Date.now());
    if (!j.due) throw Error('future');
  } else {
    const fields = [
      'text',
      'title',
      'description',
      'footer',
      'color',
      'url',
      'thumbnail',
      'image',
      'timestamp',
      'fields',
      'links',
    ] as const;
    for (const k of fields) if (i.fields.fields.has(k)) j.body[k] = i.fields.getTextInputValue(k);
  }
}

export function panel(j: Job, t: T, locale: string, review = false, transfer = false) {
  const btn = (...ids: string[]) => buttons(ids.map((a) => [key(j, a), t(a), a === 'preview' ? 1 : 2]));
  const components = [];
  const lines = ['**' + t(j.state) + '**  `' + j.id + '`   ' + t(j.body.card ? 'card' : 'plain')];
  if (j.state === 'template') {
    lines.push(j.name || '', t('use'));
    components.push(btn('body', ...(j.body.card ? ['appearance'] : []), 'details', 'cancel'));
    components.push(
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId(key(j, 'from'))
          .setPlaceholder(t('channelOption'))
          .setChannelTypes(...channels),
      ),
    );
    return { content: lines.join('\n'), components };
  }
  lines.push(
    t('publisher') + ' <@' + j.owner + '>  •  <#' + j.channel + '>  •  ' + t('visible'),
    j.roles.map((id) => '<@&' + id + '>').join(' ') || t('none'),
  );
  if (j.replaces) lines.push(t('replace') + ' ' + j.replaces.id);
  if (j.correction) lines.push(t('fixHint'), link(j.guild, j.channel, j.correction.message));
  else {
    const r = j.rule;
    lines.push(
      [t(r.mode), r.days, r.time, r.zone, r.mode === 'monthly' ? t('skip') : '']
        .filter(Boolean)
        .join(' '),
    );
    if (['daily', 'weekly', 'monthly'].includes(r.mode))
      lines.push(
        !r.end
          ? t('forever')
          : Number(r.end)
            ? t('count') + ' ' + j.used + '/' + r.end
            : t('until') + ' ' + r.end,
      );
    for (const ms of upcoming(j)) {
      const { date, time } = local(r.zone, ms);
      const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: r.zone }).format(ms);
      lines.push(
        date + ' ' + weekday + ' ' + time + ' • ' + stamp(ms) + ' <t:' + Math.floor(ms / 1000) + ':R>',
      );
    }
  }
  if (j.reason) lines.push(t(j.reason));
  if (j.sending) lines.push(t('busy'));
  else if (review)
    components.push(
      buttons([
        [
          key(j, 'confirm:' + j.due + (transfer ? ':take' : '')),
          t(j.correction ? 'correct' : 'confirm'),
          3,
        ],
        [key(j, 'back'), t('back')],
      ]),
    );
  else if (j.state === 'draft') {
    components.push(btn('body', ...(j.body.card ? ['appearance'] : []), 'details', 'preview'));
    if (!j.correction) {
      components.push(
        menu(
          key(j, 'schedule'),
          t('schedule'),
          modes.map((m) => [m, t(m)]),
        ),
      );
      components.push(
        new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
          new RoleSelectMenuBuilder()
            .setCustomId(key(j, 'notify'))
            .setPlaceholder(t('notifications'))
            .setMinValues(0)
            .setMaxValues(3)
            .setDefaultRoles(...j.roles),
        ),
      );
      components.push(
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
          new ChannelSelectMenuBuilder()
            .setCustomId(key(j, 'change'))
            .setPlaceholder(t('change'))
            .setChannelTypes(...channels),
        ),
      );
    }
    components.push(btn('save', 'cancel'));
  } else {
    components.push(btn('preview', 'copy', 'save', 'history'));
    if (['active', 'paused', 'error'].includes(j.state))
      components.push(btn('edit', j.state === 'active' ? 'pause' : 'resume', 'take', 'cancel'));
  }
  return { content: lines.join('\n'), components };
}

export const link = (guild: string, channel: string, message: string) =>
  'https://discord.com/channels/' + guild + '/' + channel + '/' + message;
