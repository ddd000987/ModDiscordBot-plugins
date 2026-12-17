import type { TtsConfig, TtsLanguage } from './config.ts';
import { t } from './i18n.ts';

export type SpeechLang = 'zh-TW' | 'en';

const CJK_RE = /[\u4e00-\u9fff]/;
const URL_RE = /https?:\/\/\S+/g;
const PUNCT_RE = /[。！？.!?，,、；;：:\n]/;
const SPACE_RE = /\s/;

export function detectLang(text: string): SpeechLang {
  return CJK_RE.test(text) ? 'zh-TW' : 'en';
}

export function resolveLang(text: string, setting: TtsLanguage): SpeechLang {
  if (setting === 'zh-TW' || setting === 'en') {
    return setting;
  }
  return detectLang(text);
}

export function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return text;
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, maxChars).join('');
}

export function cleanText(
  text: string,
  config: Pick<TtsConfig, 'stripUrls' | 'maxRepeatedChars'>,
  lang: SpeechLang,
): string {
  let s = text;
  if (config.stripUrls) {
    s = s.replace(URL_RE, '');
  }
  s = s.trim();
  if (!s) return '';

  const mention = t(lang, 'spoken.mention');
  const channel = t(lang, 'spoken.channel');
  const emoji = t(lang, 'spoken.emoji');
  const spoiler = t(lang, 'spoken.spoiler');
  const code = t(lang, 'spoken.code');

  const cleaned = s
    .replace(/<@[!&]?\d+>/g, ` ${mention} `)
    .replace(/<#\d+>/g, ` ${channel} `)
    .replace(/<a?:\w+:\d+>/g, ` ${emoji} `)
    .replace(/\|\|[\s\S]*?\|\|/g, ` ${spoiler} `)
    .replace(/```[\s\S]*?```/g, ` ${code} `)
    .replace(/`[^`\n]+`/g, ` ${code} `)
    .replace(/\s+/g, ' ')
    .trim();

  if (config.maxRepeatedChars > 0) {
    const pattern = new RegExp(`(.)\\1{${config.maxRepeatedChars},}`, 'gu');
    return cleaned.replace(pattern, '$1'.repeat(config.maxRepeatedChars));
  }

  return cleaned;
}

export interface PreparedSpeech {
  text: string;
  lang: SpeechLang;
}

export function prepareSpeech(
  rawText: string,
  speakerName: string | undefined,
  config: Pick<
    TtsConfig,
    'stripUrls' | 'maxRepeatedChars' | 'maxChars' | 'language' | 'includeSpeakerName'
  >,
): PreparedSpeech | null {
  const preStripped = (config.stripUrls ? rawText.replace(URL_RE, '') : rawText).trim();
  if (!preStripped) return null;

  const lang = resolveLang(preStripped, config.language);
  const cleaned = cleanText(rawText, config, lang);
  if (!cleaned) return null;

  const truncated = truncateText(cleaned, config.maxChars);
  const trimmedName = speakerName?.trim();
  const line =
    config.includeSpeakerName && trimmedName
      ? t(lang, 'spoken.speakerPrefix', { name: trimmedName, text: truncated })
      : truncated;

  return { text: line, lang };
}

export function splitChunks(text: string, maxLen = 200): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (maxLen <= 0) return [trimmed];

  const chunks: string[] = [];
  let remaining = Array.from(trimmed);

  while (remaining.length > maxLen) {
    let splitAt = -1;

    // Prefer splitting after sentence or clause punctuation in the second half of the window.
    const minPunctIdx = Math.floor(maxLen / 2);
    for (let i = maxLen - 1; i >= minPunctIdx; i--) {
      if (PUNCT_RE.test(remaining[i]!)) {
        splitAt = i + 1;
        break;
      }
    }

    // Fall back to splitting on whitespace.
    if (splitAt === -1) {
      for (let i = maxLen; i >= 1; i--) {
        if (i < remaining.length && SPACE_RE.test(remaining[i]!)) {
          splitAt = i;
          break;
        }
      }
    }

    // Last resort: hard split at maxLen.
    if (splitAt <= 0) {
      splitAt = maxLen;
    }

    const piece = remaining.slice(0, splitAt).join('').trim();
    if (piece) {
      chunks.push(piece);
    }
    remaining = Array.from(remaining.slice(splitAt).join('').trim());
  }

  const tail = remaining.join('').trim();
  if (tail) {
    chunks.push(tail);
  }

  return chunks;
}
