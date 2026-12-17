import { createTranslator } from '@moddiscordbot/sdk';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };

export const t = createTranslator({ en, 'zh-TW': zhTW });
export { en, zhTW };
