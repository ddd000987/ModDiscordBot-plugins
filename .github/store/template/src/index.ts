import { createTranslator, definePlugin } from '@moddiscordbot/sdk';
import { SlashCommandBuilder } from 'discord.js';
import en from '../lang/en.json' with { type: 'json' };
import zhTW from '../lang/zh-TW.json' with { type: 'json' };

const t = createTranslator({ en, 'zh-TW': zhTW });

export default definePlugin({
  name: 'hello',
  inject: ['discord'],
  apply(ctx) {
    ctx.discord.command({
      data: new SlashCommandBuilder()
        .setName('hello')
        .setDescription('Say hello')
        .setDescriptionLocalizations({ 'zh-TW': '打招呼' })
        .toJSON(),
      execute: (i) => i.reply(t(i.locale, 'greeting', { user: i.user.displayName })),
    });
  },
});
