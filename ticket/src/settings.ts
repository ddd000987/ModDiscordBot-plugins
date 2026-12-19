import { t } from './i18n.ts';

export type TicketMode = 'channel' | 'thread';
export type PanelStyle = 'buttons' | 'select';
export type FormQuestionStyle = 'short' | 'paragraph';
export type TicketStatus = 'open' | 'closed';

export interface TicketType {
  id: string;
  label: string;
  emoji: string | null;
  description: string | null;
  supportRoleIds: string[];
  categoryId: string | null;
}

export interface FormQuestion {
  id: string;
  label: string;
  style: FormQuestionStyle;
  required: boolean;
}

export interface PanelCustomization {
  title: string | null;
  description: string | null;
  color: string;
  buttonLabel: string | null;
  buttonEmoji: string | null;
  welcomeMessage: string | null;
}

export interface GuildSettings {
  panelChannelId: string | null;
  panelMessageId: string | null;
  categoryId: string | null;
  mode: TicketMode;
  style: PanelStyle;
  maxOpenPerUser: number;
  supportRoleIds: string[];
  types: TicketType[];
  formEnabled: boolean;
  formQuestions: FormQuestion[];
  transcriptEnabled: boolean;
  transcriptChannelId: string | null;
  dmTranscript: boolean;
  logEnabled: boolean;
  logChannelId: string | null;
  claimEnabled: boolean;
  autoCloseEnabled: boolean;
  autoCloseIdleHours: number;
  autoCloseWarnHours: number;
  panel: PanelCustomization;
}

export interface FormAnswer {
  questionId: string;
  label: string;
  value: string;
}

export interface TicketRecord {
  number: number;
  openerId: string;
  typeId: string | null;
  status: TicketStatus;
  claimedBy: string | null;
  createdAt: number;
  closedAt: number | null;
  closedBy: string | null;
  lastActivityAt: number;
  warnedAt: number | null;
  formAnswers: FormAnswer[];
  welcomeMessageId: string | null;
  mode: TicketMode;
}

export interface GuildData {
  version: 1;
  settings: GuildSettings;
  counter: number;
  tickets: Record<string, TicketRecord>;
}

export const DEFAULT_PANEL_COLOR = '#5865F2';
export const MAX_CUSTOM_ID_LENGTH = 100;
export const MAX_TYPES = 25;
export const MAX_FORM_QUESTIONS = 5;
export const MAX_GLOBAL_SUPPORT_ROLES = 10;

export function createDefaultFormQuestions(locale?: string | null): FormQuestion[] {
  return [
    {
      id: 'subject',
      label: t(locale, 'ticket.formDefaultSubject'),
      style: 'short',
      required: true,
    },
    {
      id: 'description',
      label: t(locale, 'ticket.formDefaultDescription'),
      style: 'paragraph',
      required: false,
    },
  ];
}

export function createDefaultSettings(locale?: string | null): GuildSettings {
  return {
    panelChannelId: null,
    panelMessageId: null,
    categoryId: null,
    mode: 'channel',
    style: 'buttons',
    maxOpenPerUser: 1,
    supportRoleIds: [],
    types: [],
    formEnabled: false,
    formQuestions: createDefaultFormQuestions(locale),
    transcriptEnabled: false,
    transcriptChannelId: null,
    dmTranscript: false,
    logEnabled: false,
    logChannelId: null,
    claimEnabled: false,
    autoCloseEnabled: false,
    autoCloseIdleHours: 48,
    autoCloseWarnHours: 12,
    panel: {
      title: null,
      description: null,
      color: DEFAULT_PANEL_COLOR,
      buttonLabel: null,
      buttonEmoji: null,
      welcomeMessage: null,
    },
  };
}

export function createDefaultGuildData(locale?: string | null): GuildData {
  return {
    version: 1,
    settings: createDefaultSettings(locale),
    counter: 0,
    tickets: {},
  };
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item.trim())) {
      seen.add(item.trim());
      out.push(item.trim());
      if (out.length >= max) break;
    }
  }
  return out;
}

function asIntInRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.trunc(value);
  if (n < min || n > max) return fallback;
  return n;
}

function normalizeTicketType(raw: unknown): TicketType | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = asStringOrNull(rec.id);
  const label = asStringOrNull(rec.label);
  if (!id || !label) return null;
  return {
    id: id.slice(0, 32),
    label: label.slice(0, 80),
    emoji: asStringOrNull(rec.emoji),
    description: asStringOrNull(rec.description)?.slice(0, 100) ?? null,
    supportRoleIds: asStringArray(rec.supportRoleIds, MAX_GLOBAL_SUPPORT_ROLES),
    categoryId: asStringOrNull(rec.categoryId),
  };
}

function normalizeFormQuestion(raw: unknown): FormQuestion | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = asStringOrNull(rec.id);
  const label = asStringOrNull(rec.label);
  if (!id || !label) return null;
  const style: FormQuestionStyle = rec.style === 'paragraph' ? 'paragraph' : 'short';
  const required = typeof rec.required === 'boolean' ? rec.required : true;
  return {
    id: id.slice(0, 32),
    label: label.slice(0, 45),
    style,
    required,
  };
}

function normalizeFormAnswers(raw: unknown): FormAnswer[] {
  if (!Array.isArray(raw)) return [];
  const out: FormAnswer[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = asStringOrNull(rec.label);
    const value = typeof rec.value === 'string' ? rec.value : '';
    const questionId = asStringOrNull(rec.questionId) ?? `q${out.length + 1}`;
    if (label) {
      out.push({ questionId, label, value });
    }
  }
  return out;
}

function normalizeTicketRecord(raw: unknown): TicketRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.number !== 'number' || !Number.isFinite(rec.number) || rec.number < 1) {
    return null;
  }
  const openerId = asStringOrNull(rec.openerId);
  if (!openerId) return null;
  const createdAt =
    typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
      ? rec.createdAt
      : Date.now();
  const lastActivityAt =
    typeof rec.lastActivityAt === 'number' && Number.isFinite(rec.lastActivityAt)
      ? rec.lastActivityAt
      : createdAt;
  return {
    number: Math.trunc(rec.number),
    openerId,
    typeId: asStringOrNull(rec.typeId),
    status: rec.status === 'closed' ? 'closed' : 'open',
    claimedBy: asStringOrNull(rec.claimedBy),
    createdAt,
    closedAt:
      typeof rec.closedAt === 'number' && Number.isFinite(rec.closedAt) ? rec.closedAt : null,
    closedBy: asStringOrNull(rec.closedBy),
    lastActivityAt,
    warnedAt:
      typeof rec.warnedAt === 'number' && Number.isFinite(rec.warnedAt) ? rec.warnedAt : null,
    formAnswers: normalizeFormAnswers(rec.formAnswers),
    welcomeMessageId: asStringOrNull(rec.welcomeMessageId),
    mode: rec.mode === 'thread' ? 'thread' : 'channel',
  };
}

export function normalizeSettings(raw: unknown): GuildSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return defaults;
  const rec = raw as Record<string, unknown>;
  const panelRaw =
    rec.panel && typeof rec.panel === 'object' ? (rec.panel as Record<string, unknown>) : {};

  const idleHours = asIntInRange(rec.autoCloseIdleHours, 1, 720, defaults.autoCloseIdleHours);
  const warnHours = asIntInRange(
    rec.autoCloseWarnHours,
    0,
    idleHours,
    Math.min(defaults.autoCloseWarnHours, idleHours),
  );

  const types: TicketType[] = [];
  if (Array.isArray(rec.types)) {
    const seenIds = new Set<string>();
    for (const item of rec.types) {
      const normalized = normalizeTicketType(item);
      if (normalized && !seenIds.has(normalized.id)) {
        seenIds.add(normalized.id);
        types.push(normalized);
        if (types.length >= MAX_TYPES) break;
      }
    }
  }

  let formQuestions: FormQuestion[];
  if (Array.isArray(rec.formQuestions)) {
    formQuestions = [];
    const seenQ = new Set<string>();
    for (const item of rec.formQuestions) {
      const normalized = normalizeFormQuestion(item);
      if (normalized && !seenQ.has(normalized.id)) {
        seenQ.add(normalized.id);
        formQuestions.push(normalized);
        if (formQuestions.length >= MAX_FORM_QUESTIONS) break;
      }
    }
  } else {
    formQuestions = defaults.formQuestions;
  }

  const normalizedColor = validateHexColor(
    typeof panelRaw.color === 'string' ? panelRaw.color : defaults.panel.color,
  );

  return {
    panelChannelId: asStringOrNull(rec.panelChannelId),
    panelMessageId: asStringOrNull(rec.panelMessageId),
    categoryId: asStringOrNull(rec.categoryId),
    mode: rec.mode === 'thread' ? 'thread' : 'channel',
    style: rec.style === 'select' ? 'select' : 'buttons',
    maxOpenPerUser: asIntInRange(rec.maxOpenPerUser, 1, 10, defaults.maxOpenPerUser),
    supportRoleIds: asStringArray(rec.supportRoleIds, MAX_GLOBAL_SUPPORT_ROLES),
    types,
    formEnabled: typeof rec.formEnabled === 'boolean' ? rec.formEnabled : defaults.formEnabled,
    formQuestions,
    transcriptEnabled:
      typeof rec.transcriptEnabled === 'boolean'
        ? rec.transcriptEnabled
        : defaults.transcriptEnabled,
    transcriptChannelId: asStringOrNull(rec.transcriptChannelId),
    dmTranscript:
      typeof rec.dmTranscript === 'boolean' ? rec.dmTranscript : defaults.dmTranscript,
    logEnabled: typeof rec.logEnabled === 'boolean' ? rec.logEnabled : defaults.logEnabled,
    logChannelId: asStringOrNull(rec.logChannelId),
    claimEnabled:
      typeof rec.claimEnabled === 'boolean' ? rec.claimEnabled : defaults.claimEnabled,
    autoCloseEnabled:
      typeof rec.autoCloseEnabled === 'boolean' ? rec.autoCloseEnabled : defaults.autoCloseEnabled,
    autoCloseIdleHours: idleHours,
    autoCloseWarnHours: warnHours,
    panel: {
      title: asStringOrNull(panelRaw.title)?.slice(0, 256) ?? null,
      description: asStringOrNull(panelRaw.description)?.slice(0, 4096) ?? null,
      color: normalizedColor ?? DEFAULT_PANEL_COLOR,
      buttonLabel: asStringOrNull(panelRaw.buttonLabel)?.slice(0, 80) ?? null,
      buttonEmoji: asStringOrNull(panelRaw.buttonEmoji)?.slice(0, 64) ?? null,
      welcomeMessage: asStringOrNull(panelRaw.welcomeMessage)?.slice(0, 4000) ?? null,
    },
  };
}

export function normalizeGuildData(raw: unknown): GuildData {
  if (!raw || typeof raw !== 'object') {
    return createDefaultGuildData();
  }
  const rec = raw as Record<string, unknown>;
  const settings = normalizeSettings(rec.settings);
  const counter =
    typeof rec.counter === 'number' && Number.isFinite(rec.counter) && rec.counter >= 0
      ? Math.trunc(rec.counter)
      : 0;

  const tickets: Record<string, TicketRecord> = {};
  if (rec.tickets && typeof rec.tickets === 'object') {
    for (const [channelId, val] of Object.entries(rec.tickets as Record<string, unknown>)) {
      if (!channelId) continue;
      const normalized = normalizeTicketRecord(val);
      if (normalized) {
        tickets[channelId] = normalized;
      }
    }
  }

  return {
    version: 1,
    settings,
    counter,
    tickets,
  };
}

/**
 * Validate a hex colour string (`#RGB` not accepted; `#RRGGBB` or `RRGGBB`).
 * Returns normalized `#RRGGBB` uppercase string, or `null` if invalid.
 */
export function validateHexColor(input: string): string | null {
  const trimmed = input.trim();
  const match = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (!match) return null;
  return `#${match[1].toUpperCase()}`;
}

export function parseHexColor(hex: string): number {
  const normalized = validateHexColor(hex) ?? DEFAULT_PANEL_COLOR;
  return Number.parseInt(normalized.slice(1), 16);
}

export function validateMaxOpen(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  if (n < 1 || n > 10) return null;
  return n;
}

export function validateIdleHours(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  if (n < 1 || n > 720) return null;
  return n;
}

export function validateWarnHours(input: string, idleHours: number): number | null {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  if (n < 0 || n > idleHours) return null;
  return n;
}

export function validateCustomId(customId: string): boolean {
  return customId.length > 0 && customId.length <= MAX_CUSTOM_ID_LENGTH;
}

export function generateShortId(prefix: string, existingIds: ReadonlySet<string>): string {
  for (let i = 1; i < 1000; i++) {
    const candidate = `${prefix}${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${prefix}${Date.now().toString(36)}`;
}
