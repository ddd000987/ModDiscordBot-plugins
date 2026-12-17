export type TtsLanguage = 'auto' | 'zh-TW' | 'en';

export interface TtsConfig {
  autoLeaveSeconds: number;
  maxChars: number;
  language: TtsLanguage;
  includeSpeakerName: boolean;
  ignoreBots: boolean;
  ignoreAttachments: boolean;
  stripUrls: boolean;
  maxRepeatedChars: number;
}

export const JOIN_TIMEOUT_MS = 15_000;
export const SPEAK_TIMEOUT_MS = 30_000;
export const MAX_QUEUE_PER_GUILD = 5;

export const DEFAULT_TTS_CONFIG: TtsConfig = {
  autoLeaveSeconds: 30,
  maxChars: 200,
  language: 'auto',
  includeSpeakerName: true,
  ignoreBots: true,
  ignoreAttachments: true,
  stripUrls: true,
  maxRepeatedChars: 3,
};

function readInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readLanguage(value: unknown): TtsLanguage {
  if (value === 'auto' || value === 'zh-TW' || value === 'en') {
    return value;
  }
  return DEFAULT_TTS_CONFIG.language;
}

export function resolveTtsConfig(raw?: Record<string, unknown> | null): TtsConfig {
  const input = raw ?? {};
  return {
    autoLeaveSeconds: readInt(input.autoLeaveSeconds, DEFAULT_TTS_CONFIG.autoLeaveSeconds, 0, 3600),
    maxChars: readInt(input.maxChars, DEFAULT_TTS_CONFIG.maxChars, 1, 1000),
    language: readLanguage(input.language),
    includeSpeakerName: readBool(input.includeSpeakerName, DEFAULT_TTS_CONFIG.includeSpeakerName),
    ignoreBots: readBool(input.ignoreBots, DEFAULT_TTS_CONFIG.ignoreBots),
    ignoreAttachments: readBool(input.ignoreAttachments, DEFAULT_TTS_CONFIG.ignoreAttachments),
    stripUrls: readBool(input.stripUrls, DEFAULT_TTS_CONFIG.stripUrls),
    maxRepeatedChars: readInt(input.maxRepeatedChars, DEFAULT_TTS_CONFIG.maxRepeatedChars, 0, 20),
  };
}
