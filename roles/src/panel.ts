import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  type APIEmbed,
  type ButtonComponent,
  type Embed,
} from 'discord.js';
import type { ButtonEmojiData } from './emoji.ts';
import { isSnowflake } from './links.ts';
import { isPanelMode, type PanelMode } from './store.ts';
import { t } from './i18n.ts';

export const PANEL_CUSTOM_ID_PREFIX = 'roles:btn:';
export const MAX_PANEL_BUTTONS = 25;
export const BUTTONS_PER_ROW = 5;
export const MAX_BUTTON_LABEL_LENGTH = 80;

export type PanelButtonStyleName = 'primary' | 'secondary' | 'success' | 'danger';

export interface PanelButtonData {
  roleId: string;
  mode: PanelMode;
  label: string;
  style: ButtonStyle;
  emoji?: ButtonEmojiData;
}

export interface ParsedPanelCustomId {
  mode: PanelMode;
  roleId: string;
}

export function buildPanelCustomId(mode: PanelMode, roleId: string): string {
  return `${PANEL_CUSTOM_ID_PREFIX}${mode}:${roleId}`;
}

export function parsePanelCustomId(customId: string): ParsedPanelCustomId | null {
  if (!customId.startsWith(PANEL_CUSTOM_ID_PREFIX)) return null;
  const rest = customId.slice(PANEL_CUSTOM_ID_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 2) return null;
  const [mode, roleId] = parts;
  if (!isPanelMode(mode) || !roleId || !isSnowflake(roleId)) return null;
  return { mode, roleId };
}

export function resolveButtonStyle(style: PanelButtonStyleName | null | undefined): ButtonStyle {
  switch (style) {
    case 'primary':
      return ButtonStyle.Primary;
    case 'success':
      return ButtonStyle.Success;
    case 'danger':
      return ButtonStyle.Danger;
    case 'secondary':
    default:
      return ButtonStyle.Secondary;
  }
}

export interface ComponentRowLike {
  components?: ReadonlyArray<{
    type?: number;
    customId?: string | null;
    label?: string | null;
    style?: number;
    emoji?: {
      id?: string | null;
      name?: string | null;
      animated?: boolean | null;
    } | null;
  }>;
}

/**
 * Extracts panel button definitions from a Discord message's component rows.
 */
export function extractPanelButtonsFromComponents(
  rows: ReadonlyArray<ComponentRowLike>,
): PanelButtonData[] {
  const buttons: PanelButtonData[] = [];
  for (const row of rows) {
    if (!row.components) continue;
    for (const comp of row.components) {
      if (comp.type !== ComponentType.Button) continue;
      if (!comp.customId) continue;
      const parsed = parsePanelCustomId(comp.customId);
      if (!parsed) continue;
      const style =
        comp.style === ButtonStyle.Primary ||
        comp.style === ButtonStyle.Secondary ||
        comp.style === ButtonStyle.Success ||
        comp.style === ButtonStyle.Danger
          ? comp.style
          : ButtonStyle.Secondary;
      const emoji: ButtonEmojiData | undefined =
        comp.emoji && (comp.emoji.id || comp.emoji.name)
          ? {
              ...(comp.emoji.id ? { id: comp.emoji.id } : {}),
              ...(comp.emoji.name ? { name: comp.emoji.name } : {}),
              ...(comp.emoji.animated ? { animated: true } : {}),
            }
          : undefined;

      buttons.push({
        roleId: parsed.roleId,
        mode: parsed.mode,
        label: (comp.label ?? '').slice(0, MAX_BUTTON_LABEL_LENGTH),
        style,
        ...(emoji ? { emoji } : {}),
      });
    }
  }
  return buttons;
}

export type AddPanelButtonResult =
  | { ok: true; buttons: PanelButtonData[] }
  | { ok: false; reason: 'max-buttons' | 'duplicate-role' };

export function addPanelButton(
  existing: readonly PanelButtonData[],
  next: PanelButtonData,
): AddPanelButtonResult {
  if (existing.some((b) => b.roleId === next.roleId)) {
    return { ok: false, reason: 'duplicate-role' };
  }
  if (existing.length >= MAX_PANEL_BUTTONS) {
    return { ok: false, reason: 'max-buttons' };
  }
  return {
    ok: true,
    buttons: [
      ...existing,
      {
        ...next,
        label: next.label.slice(0, MAX_BUTTON_LABEL_LENGTH),
      },
    ],
  };
}

export type RemovePanelButtonResult =
  | { ok: true; buttons: PanelButtonData[] }
  | { ok: false; reason: 'not-found' };

export function removePanelButton(
  existing: readonly PanelButtonData[],
  roleId: string,
): RemovePanelButtonResult {
  const filtered = existing.filter((b) => b.roleId !== roleId);
  if (filtered.length === existing.length) {
    return { ok: false, reason: 'not-found' };
  }
  return { ok: true, buttons: filtered };
}

export function rewritePanelButtonsMode(
  existing: readonly PanelButtonData[],
  newMode: PanelMode,
): PanelButtonData[] {
  return existing.map((b) => ({
    ...b,
    mode: newMode,
  }));
}

export function chunkPanelButtons(buttons: readonly PanelButtonData[]): PanelButtonData[][] {
  const rows: PanelButtonData[][] = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
    rows.push(buttons.slice(i, i + BUTTONS_PER_ROW));
  }
  return rows;
}

export function buildPanelActionRows(
  buttons: readonly PanelButtonData[],
): ActionRowBuilder<ButtonBuilder>[] {
  return chunkPanelButtons(buttons).map((chunk) => {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (const btn of chunk) {
      const builder = new ButtonBuilder()
        .setCustomId(buildPanelCustomId(btn.mode, btn.roleId))
        .setStyle(btn.style);
      if (btn.label) {
        builder.setLabel(btn.label.slice(0, MAX_BUTTON_LABEL_LENGTH));
      }
      if (btn.emoji && (btn.emoji.id || btn.emoji.name)) {
        builder.setEmoji(btn.emoji);
      }
      row.addComponents(builder);
    }
    return row;
  });
}

export function buildPanelEmbed(
  title: string,
  description: string | null | undefined,
  mode: PanelMode,
  guildLocale: string | null | undefined,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(0x5865f2)
    .setFooter({ text: t(guildLocale, `panel.footer.${mode}`) });
  if (description) {
    embed.setDescription(description);
  }
  return embed;
}

export function updatePanelEmbedFooter(
  existing: Embed | APIEmbed | undefined,
  mode: PanelMode,
  guildLocale: string | null | undefined,
): EmbedBuilder {
  const embed = existing ? EmbedBuilder.from(existing) : new EmbedBuilder().setColor(0x5865f2);
  embed.setFooter({ text: t(guildLocale, `panel.footer.${mode}`) });
  return embed;
}

export type PanelRoleDiff =
  | { action: 'add'; toAdd: string[]; toRemove: string[] }
  | { action: 'remove'; toAdd: string[]; toRemove: string[] }
  | { action: 'already-has'; toAdd: string[]; toRemove: string[] };

/**
 * Pure computation of which roles to add and remove when a user clicks a panel button.
 */
export function computePanelRoleDiff(
  mode: PanelMode,
  clickedRoleId: string,
  memberRoleIds: ReadonlySet<string> | readonly string[],
  panelRoleIds: readonly string[],
): PanelRoleDiff {
  const memberSet =
    memberRoleIds instanceof Set ? memberRoleIds : new Set<string>(memberRoleIds);
  const hasClicked = memberSet.has(clickedRoleId);

  if (mode === 'toggle') {
    return hasClicked
      ? { action: 'remove', toAdd: [], toRemove: [clickedRoleId] }
      : { action: 'add', toAdd: [clickedRoleId], toRemove: [] };
  }

  if (mode === 'add') {
    return hasClicked
      ? { action: 'already-has', toAdd: [], toRemove: [] }
      : { action: 'add', toAdd: [clickedRoleId], toRemove: [] };
  }

  // mode === 'unique'
  if (hasClicked) {
    return { action: 'remove', toAdd: [], toRemove: [clickedRoleId] };
  }

  const toRemove: string[] = [];
  const seen = new Set<string>();
  for (const roleId of panelRoleIds) {
    if (roleId === clickedRoleId || seen.has(roleId)) continue;
    if (memberSet.has(roleId)) {
      seen.add(roleId);
      toRemove.push(roleId);
    }
  }
  return { action: 'add', toAdd: [clickedRoleId], toRemove };
}

/** Helper type guard for runtime message components if needed. */
export function isRolePanelButtonComponent(comp: ButtonComponent): boolean {
  return comp.customId !== null && parsePanelCustomId(comp.customId) !== null;
}
