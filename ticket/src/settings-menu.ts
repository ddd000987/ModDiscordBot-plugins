import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Interaction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { GuildSettings } from './settings.ts';
import {
  MAX_FORM_QUESTIONS,
  MAX_GLOBAL_SUPPORT_ROLES,
  MAX_TYPES,
  generateShortId,
  parseHexColor,
  validateHexColor,
  validateIdleHours,
  validateMaxOpen,
  validateWarnHours,
} from './settings.ts';
import type { TicketStore } from './store.ts';
import type { GuildMutex } from './mutex.ts';
import { hasManageGuild, type StaffMemberLike } from './staff.ts';
import { refreshPanelMessage, type PanelGuildLike, type PanelLogger } from './panel.ts';
import { t } from './i18n.ts';

export type SettingsSection =
  | 'general'
  | 'panel'
  | 'types'
  | 'form'
  | 'roles'
  | 'transcript'
  | 'log'
  | 'claim'
  | 'autoclose';

const ALL_SECTIONS: readonly SettingsSection[] = [
  'general',
  'panel',
  'types',
  'form',
  'roles',
  'transcript',
  'log',
  'claim',
  'autoclose',
];

export interface SettingsViewPayload {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<
    ButtonBuilder | StringSelectMenuBuilder | RoleSelectMenuBuilder | ChannelSelectMenuBuilder
  >[];
}

function buildSectionSelectorRow(
  current: SettingsSection,
  locale: string | null | undefined,
): ActionRowBuilder<StringSelectMenuBuilder> {
  const select = new StringSelectMenuBuilder()
    .setCustomId('ticket:cfg:section')
    .setPlaceholder(t(locale, 'settings.selectPlaceholder'));

  for (const sec of ALL_SECTIONS) {
    select.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(t(locale, `settings.section.${sec}`))
        .setValue(sec)
        .setDefault(sec === current),
    );
  }
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
}

export function buildSettingsView(
  section: SettingsSection,
  settings: GuildSettings,
  locale: string | null | undefined,
): SettingsViewPayload {
  const color = parseHexColor(settings.panel.color);
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(
      t(locale, 'settings.title', {
        section: t(locale, `settings.section.${section}`),
      }),
    )
    .setDescription(t(locale, `settings.${section}.desc`));

  const components: ActionRowBuilder<
    ButtonBuilder | StringSelectMenuBuilder | RoleSelectMenuBuilder | ChannelSelectMenuBuilder
  >[] = [buildSectionSelectorRow(section, locale)];

  const enabledText = (flag: boolean) =>
    flag ? t(locale, 'common.enabled') : t(locale, 'common.disabled');

  switch (section) {
    case 'general': {
      const modeLabel =
        settings.mode === 'thread'
          ? t(locale, 'settings.general.modeThread')
          : t(locale, 'settings.general.modeChannel');
      const categoryValue =
        settings.mode === 'thread'
          ? t(locale, 'settings.general.categoryThreadNote')
          : settings.categoryId
            ? `<#${settings.categoryId}>`
            : t(locale, 'common.none');

      embed.addFields(
        { name: t(locale, 'settings.general.mode'), value: modeLabel, inline: true },
        {
          name: t(locale, 'settings.general.maxOpen'),
          value: String(settings.maxOpenPerUser),
          inline: true,
        },
        {
          name: t(locale, 'settings.general.panelChannel'),
          value: settings.panelChannelId ? `<#${settings.panelChannelId}>` : t(locale, 'common.none'),
          inline: true,
        },
        { name: t(locale, 'settings.general.category'), value: categoryValue, inline: false },
      );

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:general:mode:channel')
            .setLabel(t(locale, 'settings.general.btnModeChannel'))
            .setStyle(settings.mode === 'channel' ? ButtonStyle.Primary : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:general:mode:thread')
            .setLabel(t(locale, 'settings.general.btnModeThread'))
            .setStyle(settings.mode === 'thread' ? ButtonStyle.Primary : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:general:max')
            .setLabel(t(locale, 'settings.general.btnMaxOpen'))
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:general:cat_clear')
            .setLabel(t(locale, 'settings.general.btnClearCategory'))
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!settings.categoryId || settings.mode === 'thread'),
        ),
      );

      if (settings.mode === 'channel') {
        components.push(
          new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
            new ChannelSelectMenuBuilder()
              .setCustomId('ticket:cfg:general:cat')
              .setPlaceholder(t(locale, 'settings.general.selectCategory'))
              .setChannelTypes(ChannelType.GuildCategory)
              .setMaxValues(1),
          ),
        );
      }
      break;
    }

    case 'panel': {
      const btnInfo = [
        settings.panel.buttonEmoji ?? '',
        settings.panel.buttonLabel ?? t(locale, 'panel.defaultButtonLabel'),
      ]
        .filter(Boolean)
        .join(' ');
      embed.addFields(
        {
          name: t(locale, 'settings.panel.titleField'),
          value: (settings.panel.title ?? t(locale, 'panel.defaultTitle')).slice(0, 256),
          inline: true,
        },
        {
          name: t(locale, 'settings.panel.colorField'),
          value: settings.panel.color,
          inline: true,
        },
        {
          name: t(locale, 'settings.panel.styleField'),
          value:
            settings.style === 'select'
              ? t(locale, 'settings.panel.btnStyleSelect')
              : t(locale, 'settings.panel.btnStyleButtons'),
          inline: true,
        },
        {
          name: t(locale, 'settings.panel.descField'),
          value: (settings.panel.description ?? t(locale, 'panel.defaultDescription')).slice(0, 512),
          inline: false,
        },
        {
          name: t(locale, 'settings.panel.buttonField'),
          value: btnInfo.slice(0, 1024),
          inline: false,
        },
        {
          name: t(locale, 'settings.panel.welcomeField'),
          value: (settings.panel.welcomeMessage ?? t(locale, 'panel.defaultWelcome')).slice(0, 512),
          inline: false,
        },
      );

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:panel:text')
            .setLabel(t(locale, 'settings.panel.btnEditText'))
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:panel:btn')
            .setLabel(t(locale, 'settings.panel.btnEditButton'))
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:panel:style:buttons')
            .setLabel(t(locale, 'settings.panel.btnStyleButtons'))
            .setStyle(settings.style === 'buttons' ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:panel:style:select')
            .setLabel(t(locale, 'settings.panel.btnStyleSelect'))
            .setStyle(settings.style === 'select' ? ButtonStyle.Success : ButtonStyle.Secondary),
        ),
      );
      break;
    }

    case 'types': {
      if (settings.types.length === 0) {
        embed.addFields({
          name: t(locale, 'settings.section.types'),
          value: t(locale, 'settings.types.empty'),
        });
      } else {
        const lines = settings.types.map((item, idx) => {
          const prefix = item.emoji ? `${item.emoji} ` : '';
          const desc = item.description ? ` — ${item.description}` : '';
          return `${idx + 1}. **${prefix}${item.label}**${desc}`;
        });
        embed.addFields({
          name: `${t(locale, 'settings.section.types')} (${settings.types.length}/${MAX_TYPES})`,
          value: lines.join('\n').slice(0, 1024),
        });
      }

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:types:add')
            .setLabel(t(locale, 'settings.types.btnAdd'))
            .setStyle(ButtonStyle.Success)
            .setDisabled(settings.types.length >= MAX_TYPES),
        ),
      );

      if (settings.types.length > 0) {
        const editSelect = new StringSelectMenuBuilder()
          .setCustomId('ticket:cfg:types:edit_pick')
          .setPlaceholder(t(locale, 'settings.types.selectEdit'));
        const remSelect = new StringSelectMenuBuilder()
          .setCustomId('ticket:cfg:types:rem_pick')
          .setPlaceholder(t(locale, 'settings.types.selectRemove'));

        for (const item of settings.types.slice(0, 25)) {
          editSelect.addOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel(item.label.slice(0, 100))
              .setValue(item.id),
          );
          remSelect.addOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel(item.label.slice(0, 100))
              .setValue(item.id),
          );
        }

        components.push(
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(editSelect),
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(remSelect),
        );
      }
      break;
    }

    case 'form': {
      embed.addFields({
        name: t(locale, 'settings.form.status'),
        value: enabledText(settings.formEnabled),
        inline: true,
      });

      if (settings.formQuestions.length === 0) {
        embed.addFields({
          name: t(locale, 'settings.form.questions'),
          value: t(locale, 'settings.form.empty'),
        });
      } else {
        const lines = settings.formQuestions.map((q, idx) => {
          const styleTag =
            q.style === 'paragraph'
              ? t(locale, 'settings.form.styleParagraph')
              : t(locale, 'settings.form.styleShort');
          const reqTag = q.required
            ? t(locale, 'settings.form.requiredTag')
            : t(locale, 'settings.form.optionalTag');
          return `${idx + 1}. **${q.label}** (${styleTag}, ${reqTag})`;
        });
        embed.addFields({
          name: `${t(locale, 'settings.form.questions')} (${settings.formQuestions.length}/${MAX_FORM_QUESTIONS})`,
          value: lines.join('\n'),
        });
      }

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:form:toggle')
            .setLabel(t(locale, 'settings.form.btnToggle'))
            .setStyle(settings.formEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:form:add')
            .setLabel(t(locale, 'settings.form.btnAdd'))
            .setStyle(ButtonStyle.Primary)
            .setDisabled(settings.formQuestions.length >= MAX_FORM_QUESTIONS),
        ),
      );

      if (settings.formQuestions.length > 0) {
        const editSelect = new StringSelectMenuBuilder()
          .setCustomId('ticket:cfg:form:edit_pick')
          .setPlaceholder(t(locale, 'settings.form.selectEdit'));
        const remSelect = new StringSelectMenuBuilder()
          .setCustomId('ticket:cfg:form:rem_pick')
          .setPlaceholder(t(locale, 'settings.form.selectRemove'));

        for (const q of settings.formQuestions.slice(0, MAX_FORM_QUESTIONS)) {
          editSelect.addOptions(
            new StringSelectMenuOptionBuilder().setLabel(q.label.slice(0, 100)).setValue(q.id),
          );
          remSelect.addOptions(
            new StringSelectMenuOptionBuilder().setLabel(q.label.slice(0, 100)).setValue(q.id),
          );
        }

        components.push(
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(editSelect),
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(remSelect),
        );
      }
      break;
    }

    case 'roles': {
      const rolesText =
        settings.supportRoleIds.length > 0
          ? settings.supportRoleIds.map((id) => `<@&${id}>`).join(', ')
          : t(locale, 'common.none');
      embed.addFields({
        name: t(locale, 'settings.roles.current'),
        value: rolesText,
      });

      components.push(
        new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
          new RoleSelectMenuBuilder()
            .setCustomId('ticket:cfg:roles:select')
            .setPlaceholder(t(locale, 'settings.roles.select'))
            .setMinValues(0)
            .setMaxValues(MAX_GLOBAL_SUPPORT_ROLES),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:roles:clear')
            .setLabel(t(locale, 'settings.roles.btnClear'))
            .setStyle(ButtonStyle.Danger)
            .setDisabled(settings.supportRoleIds.length === 0),
        ),
      );
      break;
    }

    case 'transcript': {
      embed.addFields(
        {
          name: t(locale, 'settings.transcript.status'),
          value: enabledText(settings.transcriptEnabled),
          inline: true,
        },
        {
          name: t(locale, 'settings.transcript.dmStatus'),
          value: enabledText(settings.dmTranscript),
          inline: true,
        },
        {
          name: t(locale, 'settings.transcript.channel'),
          value: settings.transcriptChannelId
            ? `<#${settings.transcriptChannelId}>`
            : t(locale, 'common.none'),
          inline: false,
        },
      );

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:transcript:toggle')
            .setLabel(t(locale, 'settings.transcript.btnToggle'))
            .setStyle(settings.transcriptEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:transcript:toggle_dm')
            .setLabel(t(locale, 'settings.transcript.btnToggleDm'))
            .setStyle(settings.dmTranscript ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:transcript:clear')
            .setLabel(t(locale, 'settings.transcript.btnClearChannel'))
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!settings.transcriptChannelId),
        ),
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
          new ChannelSelectMenuBuilder()
            .setCustomId('ticket:cfg:transcript:chan')
            .setPlaceholder(t(locale, 'settings.transcript.selectChannel'))
            .setChannelTypes(ChannelType.GuildText)
            .setMaxValues(1),
        ),
      );
      break;
    }

    case 'log': {
      embed.addFields(
        {
          name: t(locale, 'settings.log.status'),
          value: enabledText(settings.logEnabled),
          inline: true,
        },
        {
          name: t(locale, 'settings.log.channel'),
          value: settings.logChannelId ? `<#${settings.logChannelId}>` : t(locale, 'common.none'),
          inline: true,
        },
      );

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:log:toggle')
            .setLabel(t(locale, 'settings.log.btnToggle'))
            .setStyle(settings.logEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:log:clear')
            .setLabel(t(locale, 'settings.log.btnClearChannel'))
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!settings.logChannelId),
        ),
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
          new ChannelSelectMenuBuilder()
            .setCustomId('ticket:cfg:log:chan')
            .setPlaceholder(t(locale, 'settings.log.selectChannel'))
            .setChannelTypes(ChannelType.GuildText)
            .setMaxValues(1),
        ),
      );
      break;
    }

    case 'claim': {
      embed.addFields({
        name: t(locale, 'settings.claim.status'),
        value: enabledText(settings.claimEnabled),
        inline: true,
      });

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:claim:toggle')
            .setLabel(t(locale, 'settings.claim.btnToggle'))
            .setStyle(settings.claimEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
        ),
      );
      break;
    }

    case 'autoclose': {
      embed.addFields(
        {
          name: t(locale, 'settings.autoclose.status'),
          value: enabledText(settings.autoCloseEnabled),
          inline: true,
        },
        {
          name: t(locale, 'settings.autoclose.idleHours'),
          value: String(settings.autoCloseIdleHours),
          inline: true,
        },
        {
          name: t(locale, 'settings.autoclose.warnHours'),
          value: String(settings.autoCloseWarnHours),
          inline: true,
        },
      );

      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('ticket:cfg:autoclose:toggle')
            .setLabel(t(locale, 'settings.autoclose.btnToggle'))
            .setStyle(settings.autoCloseEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('ticket:cfg:autoclose:edit')
            .setLabel(t(locale, 'settings.autoclose.btnEdit'))
            .setStyle(ButtonStyle.Primary),
        ),
      );
      break;
    }
  }

  return { embeds: [embed], components };
}

function buildTypeDetailView(
  typeId: string,
  settings: GuildSettings,
  locale: string | null | undefined,
): SettingsViewPayload | null {
  const item = settings.types.find((x) => x.id === typeId);
  if (!item) return null;

  const rolesVal =
    item.supportRoleIds.length > 0
      ? item.supportRoleIds.map((id) => `<@&${id}>`).join(', ')
      : t(locale, 'common.none');
  const catVal =
    settings.mode === 'thread'
      ? t(locale, 'settings.general.categoryThreadNote')
      : item.categoryId
        ? `<#${item.categoryId}>`
        : t(locale, 'common.none');

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(settings.panel.color))
    .setTitle(t(locale, 'settings.types.editDetailTitle', { label: item.label }))
    .setDescription(t(locale, 'settings.types.editDetailDesc'))
    .addFields(
      { name: t(locale, 'settings.types.rolesField'), value: rolesVal, inline: true },
      { name: t(locale, 'settings.types.categoryField'), value: catVal, inline: true },
    );

  const components: ActionRowBuilder<
    ButtonBuilder | RoleSelectMenuBuilder | ChannelSelectMenuBuilder
  >[] = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket:cfg:types:fields:${item.id}`)
        .setLabel(t(locale, 'settings.types.btnEditFields'))
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`ticket:cfg:types:clear:${item.id}`)
        .setLabel(t(locale, 'settings.types.btnClearOverrides'))
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('ticket:cfg:types:back')
        .setLabel(t(locale, 'settings.types.btnBack'))
        .setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId(`ticket:cfg:types:roles:${item.id}`)
        .setPlaceholder(t(locale, 'settings.types.selectRoles'))
        .setMinValues(0)
        .setMaxValues(MAX_GLOBAL_SUPPORT_ROLES),
    ),
  ];

  if (settings.mode === 'channel') {
    components.push(
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId(`ticket:cfg:types:cat:${item.id}`)
          .setPlaceholder(t(locale, 'settings.types.selectCategory'))
          .setChannelTypes(ChannelType.GuildCategory)
          .setMaxValues(1),
      ),
    );
  }

  return { embeds: [embed], components };
}

export interface SettingsMenuDeps {
  store: TicketStore;
  mutex: GuildMutex;
  logger?: PanelLogger;
}

async function replyModalView(
  interaction: ModalSubmitInteraction,
  view: SettingsViewPayload,
): Promise<void> {
  if (interaction.isFromMessage()) {
    await interaction.update(view);
  } else {
    await interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
  }
}

function parseYesNo(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (['yes', 'y', 'true', '1', '是'].includes(lower)) return true;
  if (['no', 'n', 'false', '0', '否'].includes(lower)) return false;
  return null;
}

export async function handleSettingsInteraction(
  interaction: Interaction,
  deps: SettingsMenuDeps,
): Promise<boolean> {
  if (
    !interaction.isButton() &&
    !interaction.isStringSelectMenu() &&
    !interaction.isRoleSelectMenu() &&
    !interaction.isChannelSelectMenu() &&
    !interaction.isModalSubmit()
  ) {
    return false;
  }

  const customId = interaction.customId;
  if (!customId.startsWith('ticket:cfg:')) return false;

  const locale = interaction.locale;
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: t(locale, 'common.guildOnly'),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (!hasManageGuild(interaction.member as StaffMemberLike | null)) {
    await interaction.reply({
      content: t(locale, 'common.noPermission'),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const guild = interaction.guild;
  const guildId = interaction.guildId;
  const guildLocale = guild.preferredLocale;

  // Section selector
  if (interaction.isStringSelectMenu() && customId === 'ticket:cfg:section') {
    const picked = interaction.values[0] as SettingsSection;
    const section: SettingsSection = ALL_SECTIONS.includes(picked) ? picked : 'general';
    const data = await deps.store.get(guildId, guildLocale);
    await interaction.update(buildSettingsView(section, data.settings, locale));
    return true;
  }

  // --- GENERAL ---
  if (interaction.isButton() && customId === 'ticket:cfg:general:mode:channel') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.mode = 'channel';
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('general', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:general:mode:thread') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.mode = 'thread';
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('general', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:general:cat_clear') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.categoryId = null;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('general', settings, locale));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'ticket:cfg:general:cat') {
    const catId = interaction.values[0] ?? null;
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.categoryId = catId;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('general', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:general:max') {
    const data = await deps.store.get(guildId, guildLocale);
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:max')
      .setTitle(t(locale, 'settings.general.modalMaxTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('max_open')
            .setLabel(t(locale, 'settings.general.modalMaxLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.settings.maxOpenPerUser))
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:max') {
    const raw = interaction.fields.getTextInputValue('max_open');
    const parsed = validateMaxOpen(raw);
    if (parsed === null) {
      await interaction.reply({
        content: t(locale, 'validation.invalidMaxOpen'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.maxOpenPerUser = parsed;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('general', settings, locale));
    return true;
  }

  // --- PANEL ---
  if (interaction.isButton() && customId === 'ticket:cfg:panel:text') {
    const data = await deps.store.get(guildId, guildLocale);
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:panel_text')
      .setTitle(t(locale, 'settings.panel.modalTextTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('title')
            .setLabel(t(locale, 'settings.panel.modalTitleLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setMaxLength(256)
            .setValue(data.settings.panel.title ?? '')
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('description')
            .setLabel(t(locale, 'settings.panel.modalDescLabel').slice(0, 45))
            .setStyle(TextInputStyle.Paragraph)
            .setValue(data.settings.panel.description ?? '')
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('color')
            .setLabel(t(locale, 'settings.panel.modalColorLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(data.settings.panel.color)
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:panel_text') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const colorRaw = interaction.fields.getTextInputValue('color');
    const validColor = validateHexColor(colorRaw);
    if (!validColor) {
      await interaction.reply({
        content: t(locale, 'validation.invalidHex'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.panel.title = title ? title.slice(0, 256) : null;
          d.settings.panel.description = description ? description.slice(0, 4096) : null;
          d.settings.panel.color = validColor;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('panel', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:panel:btn') {
    const data = await deps.store.get(guildId, guildLocale);
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:panel_btn')
      .setTitle(t(locale, 'settings.panel.modalBtnTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('button_label')
            .setLabel(t(locale, 'settings.panel.modalBtnLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setMaxLength(80)
            .setValue(data.settings.panel.buttonLabel ?? '')
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('button_emoji')
            .setLabel(t(locale, 'settings.panel.modalBtnEmoji').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setMaxLength(64)
            .setValue(data.settings.panel.buttonEmoji ?? '')
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('welcome')
            .setLabel(t(locale, 'settings.panel.modalWelcomeLabel').slice(0, 45))
            .setStyle(TextInputStyle.Paragraph)
            .setValue(data.settings.panel.welcomeMessage ?? '')
            .setRequired(false),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:panel_btn') {
    const buttonLabel = interaction.fields.getTextInputValue('button_label').trim();
    const buttonEmoji = interaction.fields.getTextInputValue('button_emoji').trim();
    const welcome = interaction.fields.getTextInputValue('welcome').trim();
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.panel.buttonLabel = buttonLabel ? buttonLabel.slice(0, 80) : null;
          d.settings.panel.buttonEmoji = buttonEmoji ? buttonEmoji.slice(0, 64) : null;
          d.settings.panel.welcomeMessage = welcome ? welcome.slice(0, 4000) : null;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('panel', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  if (
    interaction.isButton() &&
    (customId === 'ticket:cfg:panel:style:buttons' || customId === 'ticket:cfg:panel:style:select')
  ) {
    const nextStyle = customId.endsWith(':select') ? 'select' : 'buttons';
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.style = nextStyle;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('panel', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  // --- TYPES ---
  if (interaction.isButton() && customId === 'ticket:cfg:types:add') {
    const data = await deps.store.get(guildId, guildLocale);
    if (data.settings.types.length >= MAX_TYPES) {
      await interaction.reply({
        content: t(locale, 'settings.types.limitReached'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:type_add')
      .setTitle(t(locale, 'settings.types.modalAddTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('label')
            .setLabel(t(locale, 'settings.types.modalLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('emoji')
            .setLabel(t(locale, 'settings.types.modalEmoji').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('description')
            .setLabel(t(locale, 'settings.types.modalDesc').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(false),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:type_add') {
    const label = interaction.fields.getTextInputValue('label').trim();
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    if (!label) {
      await interaction.reply({
        content: t(locale, 'validation.emptyLabel'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (label.length > 80) {
      await interaction.reply({
        content: t(locale, 'validation.labelTooLong', { max: 80 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (description.length > 100) {
      await interaction.reply({
        content: t(locale, 'validation.descTooLong', { max: 100 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          if (d.settings.types.length < MAX_TYPES) {
            const existing = new Set(d.settings.types.map((x) => x.id));
            const id = generateShortId('t', existing);
            d.settings.types.push({
              id,
              label,
              emoji: emoji || null,
              description: description || null,
              supportRoleIds: [],
              categoryId: null,
            });
          }
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('types', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'ticket:cfg:types:edit_pick') {
    const typeId = interaction.values[0];
    const data = await deps.store.get(guildId, guildLocale);
    const detail = typeId ? buildTypeDetailView(typeId, data.settings, locale) : null;
    await interaction.update(detail ?? buildSettingsView('types', data.settings, locale));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'ticket:cfg:types:rem_pick') {
    const typeId = interaction.values[0];
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.types = d.settings.types.filter((x) => x.id !== typeId);
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('types', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:types:back') {
    const data = await deps.store.get(guildId, guildLocale);
    await interaction.update(buildSettingsView('types', data.settings, locale));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('ticket:cfg:types:fields:')) {
    const typeId = customId.slice('ticket:cfg:types:fields:'.length);
    const data = await deps.store.get(guildId, guildLocale);
    const item = data.settings.types.find((x) => x.id === typeId);
    if (!item) {
      await interaction.update(buildSettingsView('types', data.settings, locale));
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`ticket:cfg:modal:type_edit:${typeId}`)
      .setTitle(t(locale, 'settings.types.modalEditTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('label')
            .setLabel(t(locale, 'settings.types.modalLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(item.label)
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('emoji')
            .setLabel(t(locale, 'settings.types.modalEmoji').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(item.emoji ?? '')
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('description')
            .setLabel(t(locale, 'settings.types.modalDesc').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(item.description ?? '')
            .setRequired(false),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('ticket:cfg:modal:type_edit:')) {
    const typeId = customId.slice('ticket:cfg:modal:type_edit:'.length);
    const label = interaction.fields.getTextInputValue('label').trim();
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    if (!label) {
      await interaction.reply({
        content: t(locale, 'validation.emptyLabel'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (label.length > 80) {
      await interaction.reply({
        content: t(locale, 'validation.labelTooLong', { max: 80 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (description.length > 100) {
      await interaction.reply({
        content: t(locale, 'validation.descTooLong', { max: 100 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          const item = d.settings.types.find((x) => x.id === typeId);
          if (item) {
            item.label = label;
            item.emoji = emoji || null;
            item.description = description || null;
          }
          return d.settings;
        },
        guildLocale,
      ),
    );
    const detail = buildTypeDetailView(typeId, settings, locale);
    await replyModalView(interaction, detail ?? buildSettingsView('types', settings, locale));
    await refreshPanelMessage(guild as unknown as PanelGuildLike, settings, deps.logger);
    return true;
  }

  if (interaction.isRoleSelectMenu() && customId.startsWith('ticket:cfg:types:roles:')) {
    const typeId = customId.slice('ticket:cfg:types:roles:'.length);
    const roleIds = interaction.values
      .filter((id) => id !== guild.roles.everyone.id)
      .slice(0, MAX_GLOBAL_SUPPORT_ROLES);
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          const item = d.settings.types.find((x) => x.id === typeId);
          if (item) item.supportRoleIds = roleIds;
          return d.settings;
        },
        guildLocale,
      ),
    );
    const detail = buildTypeDetailView(typeId, settings, locale);
    await interaction.update(detail ?? buildSettingsView('types', settings, locale));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId.startsWith('ticket:cfg:types:cat:')) {
    const typeId = customId.slice('ticket:cfg:types:cat:'.length);
    const catId = interaction.values[0] ?? null;
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          const item = d.settings.types.find((x) => x.id === typeId);
          if (item) item.categoryId = catId;
          return d.settings;
        },
        guildLocale,
      ),
    );
    const detail = buildTypeDetailView(typeId, settings, locale);
    await interaction.update(detail ?? buildSettingsView('types', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId.startsWith('ticket:cfg:types:clear:')) {
    const typeId = customId.slice('ticket:cfg:types:clear:'.length);
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          const item = d.settings.types.find((x) => x.id === typeId);
          if (item) {
            item.supportRoleIds = [];
            item.categoryId = null;
          }
          return d.settings;
        },
        guildLocale,
      ),
    );
    const detail = buildTypeDetailView(typeId, settings, locale);
    await interaction.update(detail ?? buildSettingsView('types', settings, locale));
    return true;
  }

  // --- FORM ---
  if (interaction.isButton() && customId === 'ticket:cfg:form:toggle') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.formEnabled = !d.settings.formEnabled;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('form', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:form:add') {
    const data = await deps.store.get(guildId, guildLocale);
    if (data.settings.formQuestions.length >= MAX_FORM_QUESTIONS) {
      await interaction.reply({
        content: t(locale, 'settings.form.limitReached'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:form_add')
      .setTitle(t(locale, 'settings.form.modalAddTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('label')
            .setLabel(t(locale, 'settings.form.modalLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('style')
            .setLabel(t(locale, 'settings.form.modalStyle').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue('short')
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('required')
            .setLabel(t(locale, 'settings.form.modalRequired').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue('yes')
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:form_add') {
    const label = interaction.fields.getTextInputValue('label').trim();
    const styleRaw = interaction.fields.getTextInputValue('style').trim().toLowerCase();
    const reqRaw = interaction.fields.getTextInputValue('required');

    if (!label) {
      await interaction.reply({
        content: t(locale, 'validation.emptyLabel'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (label.length > 45) {
      await interaction.reply({
        content: t(locale, 'validation.labelTooLong', { max: 45 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (styleRaw !== 'short' && styleRaw !== 'paragraph') {
      await interaction.reply({
        content: t(locale, 'validation.invalidStyle'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const required = parseYesNo(reqRaw);
    if (required === null) {
      await interaction.reply({
        content: t(locale, 'validation.invalidRequired'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          if (d.settings.formQuestions.length < MAX_FORM_QUESTIONS) {
            const existing = new Set(d.settings.formQuestions.map((q) => q.id));
            const id = generateShortId('q', existing);
            d.settings.formQuestions.push({
              id,
              label,
              style: styleRaw,
              required,
            });
          }
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('form', settings, locale));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'ticket:cfg:form:edit_pick') {
    const qId = interaction.values[0];
    const data = await deps.store.get(guildId, guildLocale);
    const q = data.settings.formQuestions.find((item) => item.id === qId);
    if (!q) {
      await interaction.update(buildSettingsView('form', data.settings, locale));
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`ticket:cfg:modal:form_edit:${q.id}`)
      .setTitle(t(locale, 'settings.form.modalEditTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('label')
            .setLabel(t(locale, 'settings.form.modalLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(q.label)
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('style')
            .setLabel(t(locale, 'settings.form.modalStyle').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(q.style)
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('required')
            .setLabel(t(locale, 'settings.form.modalRequired').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(q.required ? 'yes' : 'no')
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId.startsWith('ticket:cfg:modal:form_edit:')) {
    const qId = customId.slice('ticket:cfg:modal:form_edit:'.length);
    const label = interaction.fields.getTextInputValue('label').trim();
    const styleRaw = interaction.fields.getTextInputValue('style').trim().toLowerCase();
    const reqRaw = interaction.fields.getTextInputValue('required');

    if (!label) {
      await interaction.reply({
        content: t(locale, 'validation.emptyLabel'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (label.length > 45) {
      await interaction.reply({
        content: t(locale, 'validation.labelTooLong', { max: 45 }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    if (styleRaw !== 'short' && styleRaw !== 'paragraph') {
      await interaction.reply({
        content: t(locale, 'validation.invalidStyle'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const required = parseYesNo(reqRaw);
    if (required === null) {
      await interaction.reply({
        content: t(locale, 'validation.invalidRequired'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          const q = d.settings.formQuestions.find((item) => item.id === qId);
          if (q) {
            q.label = label;
            q.style = styleRaw;
            q.required = required;
          }
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('form', settings, locale));
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'ticket:cfg:form:rem_pick') {
    const qId = interaction.values[0];
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.formQuestions = d.settings.formQuestions.filter((item) => item.id !== qId);
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('form', settings, locale));
    return true;
  }

  // --- ROLES ---
  if (interaction.isRoleSelectMenu() && customId === 'ticket:cfg:roles:select') {
    const roleIds = interaction.values
      .filter((id) => id !== guild.roles.everyone.id)
      .slice(0, MAX_GLOBAL_SUPPORT_ROLES);
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.supportRoleIds = roleIds;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('roles', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:roles:clear') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.supportRoleIds = [];
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('roles', settings, locale));
    return true;
  }

  // --- TRANSCRIPT & DM ---
  if (interaction.isButton() && customId === 'ticket:cfg:transcript:toggle') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.transcriptEnabled = !d.settings.transcriptEnabled;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('transcript', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:transcript:toggle_dm') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.dmTranscript = !d.settings.dmTranscript;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('transcript', settings, locale));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'ticket:cfg:transcript:chan') {
    const chId = interaction.values[0] ?? null;
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.transcriptChannelId = chId;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('transcript', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:transcript:clear') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.transcriptChannelId = null;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('transcript', settings, locale));
    return true;
  }

  // --- LOG ---
  if (interaction.isButton() && customId === 'ticket:cfg:log:toggle') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.logEnabled = !d.settings.logEnabled;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('log', settings, locale));
    return true;
  }

  if (interaction.isChannelSelectMenu() && customId === 'ticket:cfg:log:chan') {
    const chId = interaction.values[0] ?? null;
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.logChannelId = chId;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('log', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:log:clear') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.logChannelId = null;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('log', settings, locale));
    return true;
  }

  // --- CLAIM ---
  if (interaction.isButton() && customId === 'ticket:cfg:claim:toggle') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.claimEnabled = !d.settings.claimEnabled;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('claim', settings, locale));
    return true;
  }

  // --- AUTO-CLOSE ---
  if (interaction.isButton() && customId === 'ticket:cfg:autoclose:toggle') {
    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.autoCloseEnabled = !d.settings.autoCloseEnabled;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await interaction.update(buildSettingsView('autoclose', settings, locale));
    return true;
  }

  if (interaction.isButton() && customId === 'ticket:cfg:autoclose:edit') {
    const data = await deps.store.get(guildId, guildLocale);
    const modal = new ModalBuilder()
      .setCustomId('ticket:cfg:modal:autoclose')
      .setTitle(t(locale, 'settings.autoclose.modalTitle').slice(0, 45))
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('idle_hours')
            .setLabel(t(locale, 'settings.autoclose.modalIdleLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.settings.autoCloseIdleHours))
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('warn_hours')
            .setLabel(t(locale, 'settings.autoclose.modalWarnLabel').slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.settings.autoCloseWarnHours))
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && customId === 'ticket:cfg:modal:autoclose') {
    const idleRaw = interaction.fields.getTextInputValue('idle_hours');
    const warnRaw = interaction.fields.getTextInputValue('warn_hours');
    const idle = validateIdleHours(idleRaw);
    if (idle === null) {
      await interaction.reply({
        content: t(locale, 'validation.invalidIdleHours'),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const warn = validateWarnHours(warnRaw, idle);
    if (warn === null) {
      await interaction.reply({
        content: t(locale, 'validation.invalidWarnHours', { max: idle }),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const settings = await deps.mutex.run(guildId, () =>
      deps.store.update(
        guildId,
        (d) => {
          d.settings.autoCloseIdleHours = idle;
          d.settings.autoCloseWarnHours = warn;
          return d.settings;
        },
        guildLocale,
      ),
    );
    await replyModalView(interaction, buildSettingsView('autoclose', settings, locale));
    return true;
  }

  return false;
}
