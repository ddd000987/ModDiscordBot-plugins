export type NotificationStyle = 'embed' | 'text';

export interface EventSettings {
  enabled: boolean;
  channelId: string | null;
  message: string | null;
}

export interface MemberLogSettings {
  join: EventSettings;
  leave: EventSettings;
  style: NotificationStyle;
}

export const MAX_MESSAGE_LENGTH = 1000;

export function createDefaultEventSettings(): EventSettings {
  return {
    enabled: false,
    channelId: null,
    message: null,
  };
}

export function createDefaultSettings(): MemberLogSettings {
  return {
    join: createDefaultEventSettings(),
    leave: createDefaultEventSettings(),
    style: 'embed',
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeEventSettings(raw: unknown): EventSettings {
  if (!isRecord(raw)) {
    return createDefaultEventSettings();
  }

  const channelId =
    typeof raw.channelId === 'string' && raw.channelId.trim().length > 0
      ? raw.channelId.trim()
      : null;

  const enabled = typeof raw.enabled === 'boolean' && channelId !== null ? raw.enabled : false;

  let message: string | null = null;
  if (typeof raw.message === 'string' && raw.message.trim().length > 0) {
    message = raw.message.slice(0, MAX_MESSAGE_LENGTH);
  }

  return {
    enabled,
    channelId,
    message,
  };
}

export function normalizeSettings(raw: unknown): MemberLogSettings {
  if (!isRecord(raw)) {
    return createDefaultSettings();
  }

  const style: NotificationStyle =
    raw.style === 'embed' || raw.style === 'text' ? raw.style : 'embed';

  return {
    join: normalizeEventSettings(raw.join),
    leave: normalizeEventSettings(raw.leave),
    style,
  };
}
