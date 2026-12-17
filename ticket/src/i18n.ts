import { createTranslator, pickLanguage } from '@moddiscordbot/sdk';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };

export { en, zhTW };

export const SUPPORTED_LANGUAGES = ['en', 'zh-TW'] as const;

export const t = createTranslator({
  en,
  'zh-TW': zhTW,
});

export function resolveLocale(locale: string | null | undefined): string {
  return pickLanguage(locale, [...SUPPORTED_LANGUAGES]);
}
