import { createTranslator } from '@moddiscordbot/sdk';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  ModalBuilder,
  RoleSelectMenuBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };
import { results, type Poll, type Rules } from './model.ts';

export const t = createTranslator({ en, 'zh-TW': zhTW });
const desc = (key: keyof typeof en) => [en[key], { 'zh-TW': zhTW[key] }] as const;

export function command() {
  const data = new SlashCommandBuilder()
    .setName('poll')
    .setNameLocalizations({ 'zh-TW': '投票' })
    .setContexts(InteractionContextType.Guild)
    .setDescription(en.command)
    .setDescriptionLocalizations(desc('command')[1]);
  return data
    .addSubcommand((s) =>
      s
        .setName('create')
        .setNameLocalizations({ 'zh-TW': '建立' })
        .setDescription(en.create)
        .setDescriptionLocalizations(desc('create')[1])
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setNameLocalizations({ 'zh-TW': '頻道' })
            .setDescription(en.channel)
            .setDescriptionLocalizations(desc('channel')[1])
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName('mode')
            .setNameLocalizations({ 'zh-TW': '模式' })
            .setDescription(en.mode)
            .setDescriptionLocalizations(desc('mode')[1])
            .setRequired(true)
            .addChoices(
              ...(['anonymous', 'named'] as const).map((value) => ({
                name: en[value],
                name_localizations: desc(value)[1],
                value,
              })),
            ),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('manage')
        .setNameLocalizations({ 'zh-TW': '管理' })
        .setDescription(en.manage)
        .setDescriptionLocalizations(desc('manage')[1])
        .addStringOption((o) =>
          o
            .setName('id')
            .setNameLocalizations({ 'zh-TW': '編號' })
            .setDescription(en.id)
            .setDescriptionLocalizations(desc('id')[1])
            .setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('list')
        .setNameLocalizations({ 'zh-TW': '列表' })
        .setDescription(en.list)
        .setDescriptionLocalizations(desc('list')[1]),
    )
    .addSubcommand((s) =>
      s
        .setName('settings')
        .setNameLocalizations({ 'zh-TW': '設定' })
        .setDescription(en.settings)
        .setDescriptionLocalizations(desc('settings')[1])
        .addStringOption((o) =>
          o
            .setName('zone')
            .setNameLocalizations({ 'zh-TW': '時區' })
            .setDescription(en.zone)
            .setDescriptionLocalizations(desc('zone')[1])
            .setRequired(true),
        ),
    )
    .toJSON();
}

export type Draft = Rules & { duration: string; owner: string; expires: number };
export const buttons = (...items: ButtonBuilder[]) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(items);
export const btn = (l: string, key: string, action: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder()
    .setCustomId('poll:' + action)
    .setLabel(t(l, key))
    .setStyle(style);
export const mentions = (ids: string[]) => ids.map((id) => '<@&' + id + '>').join(' ');
export const silent = { parse: [] };

function input(l: string, key: string, size: number, value = '', multi = false) {
  const box = new TextInputBuilder()
    .setCustomId(key)
    .setLabel(t(l, key))
    .setMaxLength(size)
    .setStyle(multi ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setRequired(key !== 'description');
  if (value) box.setValue(value);
  if (key === 'duration') box.setPlaceholder('24h / 2030-01-01T12:00+08:00');
  return new ActionRowBuilder<TextInputBuilder>().addComponents(box);
}

export function editor(l: string, id: string, d: Draft) {
  return new ModalBuilder()
    .setCustomId('poll:form:' + id)
    .setTitle(t(l, 'create'))
    .addComponents(
      input(l, 'title', 160, d.title),
      input(l, 'description', 600, d.description, true),
      input(l, 'options', 1000, d.options.join('\n'), true),
      input(l, 'max', 2, String(d.max)),
      input(l, 'duration', 30, d.duration),
    );
}

export function voidForm(l: string, id: string) {
  return new ModalBuilder()
    .setCustomId('poll:cancel:' + id)
    .setTitle(t(l, 'void'))
    .addComponents(input(l, 'reason', 300, '', true));
}

export function card(p: Poll) {
  const l = p.locale;
  const anonymous = p.anonymous;
  const end = Math.floor((p.ended ?? p.deadline) / 1000);
  const result = results(p);
  const date = new Intl.DateTimeFormat(l, {
    timeZone: p.zone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(end * 1000);
  const rows = [
    '**' + t(l, anonymous ? 'anonymous' : 'named') + '** · ' + t(l, 'limit', { max: p.max }),
    p.include.length ? t(l, p.all ? 'all' : 'any') + ' ' + mentions(p.include) : t(l, 'everyone'),
    p.exclude.length ? t(l, 'exclude') + ' ' + mentions(p.exclude) : '',
    !p.ended ? t(l, anonymous ? 'privacy' : 'public') : '',
    p.paused ? '⚠ ' + t(l, 'paused') : '',
    p.description,
    ...p.options.map(
      (o, i) =>
        '**' +
        (i + 1) +
        '**　' +
        o +
        (result ? '　**' + p.counts[i] + ' · ' + result.percentages[i] + '%**' : ''),
    ),
    (p.ended ? t(l, 'closed') : t(l, 'deadline')) + ' · ' + date + ' ' + p.zone,
    '<t:' + end + ':F> · <t:' + end + ':R>',
    p.operator ? '<@' + p.operator + '> · ' + t(l, p.reason ? 'void' : 'close') : '',
    p.reason || (p.ended && !result ? t(l, 'hidden') : ''),
    result
      ? p.voters
        ? t(l, 'total', { people: p.voters, total: result.total }) +
          '\n' +
          t(l, 'winner') +
          ' · ' +
          result.leaders.map((n) => '#' + n).join(', ')
        : t(l, 'zero')
      : '',
  ];
  const embed = new EmbedBuilder()
    .setTitle(p.title)
    .setDescription(rows.filter(Boolean).join('\n'))
    .setFooter({ text: t(l, 'footer', { id: p.id }) })
    .setColor(p.reason ? 0xa93434 : p.ended ? 0x148267 : 0x5259cb);
  const components = p.ended
    ? p.named && p.voters
      ? [buttons(btn(l, 'namedList', 'names:' + p.id))]
      : []
    : [
        buttons(
          btn(l, 'vote', 'vote:' + p.id, ButtonStyle.Primary).setDisabled(!!p.paused),
          btn(l, 'rules', 'rules:' + p.id),
        ),
      ];
  return { embeds: [embed], components, allowedMentions: silent };
}

export function preview(l: string, id: string, d: Draft, p: Poll) {
  const role = (key: 'include' | 'exclude') =>
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId('poll:' + key + ':' + id)
        .setMinValues(0)
        .setMaxValues(10)
        .setDefaultRoles(...d[key])
        .setPlaceholder(t(l, key === 'exclude' ? key : d.all ? 'all' : 'any')),
    );
  const rendered = card(p);
  rendered.embeds[0].setFooter(null);
  return {
    ...rendered,
    content: t(l, 'target', { id: d.channel }) + ' · ' + d.duration,
    components: [
      role('include'),
      role('exclude'),
      buttons(
        btn(l, d.all ? 'any' : 'all', 'toggle:' + id),
        btn(l, 'edit', 'edit:' + id),
        btn(l, 'publish', 'publish:' + id, ButtonStyle.Success),
      ),
    ],
  };
}

export function ballot(l: string, p: Poll, picks: string[] = []) {
  const select = new StringSelectMenuBuilder()
    .setCustomId('poll:select:' + p.id)
    .setPlaceholder(t(l, 'choose'))
    .setMinValues(1)
    .setMaxValues(p.max)
    .addOptions(
      p.options.map((label, i) => ({
        label: i + 1 + '. ' + label,
        value: String(i),
        default: picks.includes(String(i)),
      })),
    );
  const confirm = btn(
    l,
    p.anonymous ? 'final' : 'confirm',
    'submit:' + p.id,
    ButtonStyle.Success,
  ).setDisabled(!picks.length);
  return {
    content:
      '**' +
      p.title +
      '**\n' +
      t(l, p.anonymous ? 'privacy' : 'public') +
      '\n' +
      t(l, 'limit', { max: p.max }),
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
      buttons(confirm),
    ],
    allowedMentions: silent,
  };
}
