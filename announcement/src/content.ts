import {
  parseEmoji,
  type APIEmbed,
  type APIActionRowComponent,
  type APIButtonComponentWithURL,
} from 'discord.js';
import { local } from './time.ts';

export interface Content {
  card: boolean;
  text?: string;
  title?: string;
  description?: string;
  color?: string;
  url?: string;
  thumbnail?: string;
  image?: string;
  footer?: string;
  timestamp?: string;
  fields?: string;
  links?: string;
}

export const colors = {
  blue: '3498DB',
  purple: '9B59B6',
  green: '2ECC71',
  orange: 'E67E22',
  red: 'E74C3C',
};

export function render(
  c: Content,
  roles: string[],
  server: string,
  count: number,
  channel: string,
  zone: string,
  at: number,
) {
  const vars: Record<string, string> = { server, count: String(count), channel, ...local(zone, at) };
  const value = (key: string, raw = '', max = 2000, required = false) => {
    const s = raw
      .replace(/\{([^{}]*)\}/g, (whole, name) => {
        if (!Object.hasOwn(vars, name)) throw Error('variable|' + whole);
        return vars[name];
      })
      .trim();
    if (s.length > max || (required && !s)) throw Error('length|' + key + ' ≤ ' + max);
    return s;
  };
  const url = (key: string, raw?: string, required = false) => {
    const s = value(key, raw, 512);
    if (!s && !required) return undefined;
    if (!/^https:\/\//i.test(s) || /\s/.test(s) || !URL.canParse(s)) throw Error('url|' + key);
    return s;
  };
  const text = value('text', c.text, 2000, !c.card);
  const content = [...roles.map((id) => '<@&' + id + '>'), text].filter(Boolean).join('\n');
  if (content.length > 2000) throw Error('length|text + @ ≤ 2000');
  const embeds: APIEmbed[] = [];
  if (c.card) {
    const title = value('title', c.title, 256);
    const description = value('description', c.description, 4096);
    if (!title && !description) throw Error('empty');
    const color = (
      Object.hasOwn(colors, c.color || '')
        ? colors[c.color as keyof typeof colors]
        : c.color || colors.blue
    ).replace(/^#/, '');
    if (!/^[a-f0-9]{6}$/i.test(color)) throw Error('color');
    const footer = value('footer', c.footer, 2048);
    const thumbnail = url('thumbnail', c.thumbnail);
    const image = url('image', c.image);
    if (c.timestamp && !/^(yes|no)$/.test(c.timestamp)) throw Error('timestamp');
    const fields = (c.fields?.trim() || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, i) => {
        const [name, body, mode, ...extra] = line.split('|').map((s) => s.trim());
        if (extra.length || (mode && mode !== 'inline') || i >= 6) throw Error('fields');
        return {
          name: value('field ' + (i + 1), name, 256, true),
          value: value('field ' + (i + 1), body, 1024, true),
          inline: mode === 'inline',
        };
      });
    if (
      title.length +
        description.length +
        footer.length +
        fields.reduce((n, f) => n + f.name.length + f.value.length, 0) >
      6000
    )
      throw Error('length|Embed ≤ 6000');
    embeds.push({
      title: title || undefined,
      description: description || undefined,
      color: parseInt(color, 16),
      url: url('title', c.url),
      thumbnail: thumbnail ? { url: thumbnail } : undefined,
      image: image ? { url: image } : undefined,
      footer: footer ? { text: footer } : undefined,
      timestamp: c.timestamp === 'yes' ? new Date(at).toISOString() : undefined,
      fields,
    });
  }
  const components: APIActionRowComponent<APIButtonComponentWithURL>[] = [];
  if (c.links?.trim()) {
    const buttons = c.links
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, i): APIButtonComponentWithURL => {
        const [name, href, icon, ...extra] = line.split('|').map((s) => s.trim());
        const emoji = icon ? parseEmoji(icon) : undefined;
        if (
          i >= 3 ||
          extra.length ||
          (icon &&
            (!emoji ||
              (!emoji.id && !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(icon))))
        )
          throw Error('links');
        return {
          type: 2,
          style: 5,
          label: value('link ' + (i + 1), name, 80, true),
          url: url('link ' + (i + 1), href, true)!,
          emoji: emoji || undefined,
        };
      });
    components.push({ type: 1, components: buttons });
  }
  return {
    content,
    embeds,
    components,
    allowedMentions: { parse: [] as never[], roles, users: [] as string[] },
  };
}
