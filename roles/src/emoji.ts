export interface ButtonEmojiData {
  id?: string;
  name?: string;
  animated?: boolean;
}

export interface ParsedEmoji {
  kind: 'custom' | 'unicode';
  /** Lookup key: custom emoji ID or Unicode string. */
  key: string;
  /** Display string for messages, e.g. `<:star:123>` or `⭐`. */
  display: string;
  /** Value suitable for `message.react(...)`. */
  reactIdentifier: string;
  /** Value suitable for Discord button component emoji. */
  buttonEmoji: ButtonEmojiData;
}

/**
 * Unicode lookup keys ignore the variation selector U+FE0F, which users and
 * Discord do not always include consistently (e.g. ❤ vs ❤️).
 */
export function normalizeUnicodeKey(value: string): string {
  return value.replace(/\uFE0F/g, '');
}

const CUSTOM_EMOJI_RE = /^<(a?):([a-zA-Z0-9_]{1,32}):(\d{17,20})>$/;
const UNICODE_EMOJI_RE =
  /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D\p{Extended_Pictographic})*|\p{Emoji_Presentation})$/u;

/**
 * Parses a custom emoji (`<:name:id>` / `<a:name:id>`) or a Unicode emoji.
 */
export function parseEmojiInput(input: string): ParsedEmoji | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 64) return null;

  const customMatch = CUSTOM_EMOJI_RE.exec(trimmed);
  if (customMatch) {
    const animated = customMatch[1] === 'a';
    const name = customMatch[2]!;
    const id = customMatch[3]!;
    const display = animated ? `<a:${name}:${id}>` : `<:${name}:${id}>`;
    return {
      kind: 'custom',
      key: id,
      display,
      reactIdentifier: display,
      buttonEmoji: { id, name, animated },
    };
  }

  if (/\s/.test(trimmed)) return null;
  if (!UNICODE_EMOJI_RE.test(trimmed)) return null;

  return {
    kind: 'unicode',
    key: normalizeUnicodeKey(trimmed),
    display: trimmed,
    reactIdentifier: trimmed,
    buttonEmoji: { name: trimmed },
  };
}

/**
 * Extracts the canonical lookup key from a Discord reaction emoji object.
 * Custom emojis key by their ID; Unicode emojis key by their name.
 */
export function getReactionEmojiKey(emoji: {
  id?: string | null;
  name?: string | null;
}): string | null {
  if (typeof emoji.id === 'string' && emoji.id.length > 0) {
    return emoji.id;
  }
  if (typeof emoji.name === 'string' && emoji.name.length > 0) {
    return normalizeUnicodeKey(emoji.name);
  }
  return null;
}
