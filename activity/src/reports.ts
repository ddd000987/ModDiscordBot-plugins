import { createTranslator } from '@moddiscordbot/sdk';
import { EmbedBuilder, time, type Guild } from 'discord.js';
import en from '../lang/en.json' with { type: 'json' };
import zh from '../lang/zh-TW.json' with { type: 'json' };
import { local, rank, type Config, type Store, type Member } from './store.ts';

const translate = createTranslator({ en, 'zh-TW': zh });
export function language(locale: string) {
  return (key: string, args?: Record<string, number | string>) => translate(locale, key, args);
}
type Text = ReturnType<typeof language>;
export function channels(ids: string[]) {
  return ids.map((id) => '<#' + id + '>').join(' ') || '—';
}

export async function publicPage(
  list: Member[],
  page: number,
  verify: (id: string) => Promise<boolean>,
  visible: (id: string) => boolean,
) {
  const checked: Member[] = [];
  let scanned = 0;
  for (const row of list) {
    if (!row.days || checked.length >= page * 10) break;
    const cutoff = checked[9];
    if (cutoff && (cutoff.days !== row.days || cutoff.score !== row.score)) break;
    if (++scanned > 50) throw Error('verification limit');
    if (await verify(row.id)) checked.push(row);
  }
  return rank(checked.filter((row) => visible(row.id)))
    .filter((m) => m.rank <= 10)
    .slice((page - 1) * 10);
}

export async function report(
  store: Store,
  guild: Guild,
  c: Config,
  t: Text,
  mode: string,
  user: string,
  now: number,
  period: number,
  page: number,
  admin: boolean,
  safe: (id: string) => boolean,
) {
  const g = guild.id;
  const days = store.days(g);
  const embed = new EmbedBuilder()
    .setColor(0x137f78)
    .setTitle(t(mode))
    .setFooter({ text: t('updated') + ' · ' + c.zone })
    .setTimestamp(now);
  if (!days.length) return embed.setDescription(t('off') + ' · ' + t('empty'));
  const range = (n: number) => {
    const slice = days.slice(0, n);
    const first = slice.at(-1)!;
    const marks = store.marks(g, first.start, now + 1);
    const count = store.coverage(g, slice, c);
    const provisional = count < n || marks.length || !c.enabled;
    const title = t('coverage', { n, count }) + (provisional ? ' · ' + t('partial') : '');
    const span =
      local(first.start, first.zone) + ' ' + first.zone + ' → ' + local(now, c.zone) + ' ' + c.zone;
    return { start: first.start, title, span, marks };
  };
  const summary = range(period);
  const warnings = summary.marks.map(
    (m) =>
      t(m.kind) + ' ' + time(new Date(m.start)) + (m.end > m.start ? ' → ' + time(new Date(m.end)) : ''),
  );
  if (!c.enabled)
    warnings.unshift(
      t('off') + ' · ' + t('gap') + ' ' + time(new Date(c.since)) + ' → ' + time(new Date(now)),
    );
  if (c.enabled && c.since >= summary.start)
    warnings.unshift(t('since') + ' ' + time(new Date(c.since)));
  if (admin && c.blocked.length) warnings.unshift(t('blocked') + ' ' + channels(c.blocked));
  embed.setDescription(
    [...(mode === 'me' ? [] : [summary.title, summary.span]), ...warnings].join('\n') || t('rules'),
  );

  if (mode === 'me') {
    for (const n of [1, 7, 30]) {
      const r = range(n);
      const [m] = store.members(g, r.start, now + 1, false, user);
      const value = [
        r.span,
        [
          t('messages') + ' ' + (m?.messages ?? 0),
          t('days') + ' ' + (m?.days ?? 0),
          t('slots') + ' ' + (m?.slots ?? 0),
        ].join(' · '),
      ];
      if (n === 7) value.push(t('regular') + ' · ' + t(m?.days >= 3 ? 'yes' : 'no'));
      embed.addFields({ name: r.title, value: value.join('\n') });
    }
    return embed;
  }
  const rows = store.members(g, summary.start, now + 1, !admin);
  if (mode === 'overview') {
    const week = period === 7 ? rows : store.members(g, range(7).start, now + 1);
    for (const [key, n] of Object.entries({
      speakers: rows.length,
      active: rows.filter((m) => m.days).length,
      messages: rows.reduce((a, m) => a + m.messages, 0),
      regular: week.filter((m) => m.days >= 3).length,
    }))
      embed.addFields({ name: t(key), value: String(n), inline: true });
    const n = period === 30 ? 30 : 7;
    const start = days[2 * n]?.start;
    const end = days[0].start;
    let value = t('skip');
    if (start && !store.marks(g, start, end).length && (c.enabled || c.since >= end)) {
      const mid = days[n].start;
      const before = store.members(g, start, mid);
      const after = store.members(g, mid, end);
      const delta = (label: string, from: number, to: number) => {
        const diff = to - from;
        return (
          '\n' +
          t(label) +
          ' ' +
          from +
          ' → ' +
          to +
          ' (' +
          (diff >= 0 ? '+' : '') +
          diff +
          (from ? ', ' + ((diff * 100) / from).toFixed(1) + '%' : '') +
          ')'
        );
      };
      value =
        local(start, days[2 * n].zone).slice(0, 10) +
        ' → ' +
        local(end - 1, days[1].zone).slice(0, 10) +
        delta('speakers', before.length, after.length) +
        delta('active', before.filter((m) => m.days).length, after.filter((m) => m.days).length) +
        delta(
          'messages',
          before.reduce((n, m) => n + m.messages, 0),
          after.reduce((n, m) => n + m.messages, 0),
        );
    }
    embed.addFields({ name: t('compare', { n }), value });
    const daily = store.breakdown(g, summary.start, now + 1, 'day');
    const lines = days
      .slice(0, period)
      .reverse()
      .map((d) => {
        const data = daily.find((row) => row.id === d.start);
        const missing = (!c.enabled && c.since < d.end) || store.marks(g, d.start, d.end).length;
        return (
          local(d.start, d.zone).slice(0, 10) +
          '  ' +
          (data ? data.speakers + ' / ' + data.messages : missing ? '—' : '0 / 0') +
          (missing ? ' *' : '')
        );
      });
    embed.addFields({ name: t('daily'), value: lines.join('\n') });
    const hot = store
      .breakdown(g, summary.start, now + 1, 'channel')
      .filter((row) => c.channels.includes(String(row.id)) && safe(String(row.id)))
      .slice(0, 10);
    embed.addFields({
      name: t('popular'),
      value:
        hot.map((row) => '<#' + row.id + '>  ' + row.speakers + ' / ' + row.messages).join('\n') ||
        t('empty'),
    });
    return embed;
  }

  const offset = (page - 1) * 10;
  const board = admin
    ? rank(rows.filter((m) => (mode === 'regulars' ? m.days >= 3 : m.days > 0)))
        .filter((m) => mode === 'regulars' || m.rank <= 10)
        .slice(offset, offset + 10)
    : await publicPage(
        rows,
        page,
        async (id) => {
          try {
            const member = await guild.members.fetch({ user: id, force: true, cache: false });
            return !member.user.bot;
          } catch {
            return false;
          }
        },
        (id) => !store.privacy(g, id),
      ).catch(() => null);
  if (!board) return embed.addFields({ name: t('member'), value: t('limit') });
  const lines = board.map(
    (m) =>
      '#' +
      m.rank +
      ' <@' +
      m.id +
      '> · ' +
      m.days +
      ' ' +
      t('days') +
      ' · ' +
      m.score +
      ' ' +
      t('score') +
      (admin ? ' · ' + m.messages + ' ' + t('messages') : ''),
  );
  embed.addFields({
    name: t(admin ? 'admin' : 'member') + ' · ' + t('more', { page }),
    value: lines.join('\n') || t('empty'),
  });
  return embed.addFields({ name: t('activity'), value: t('rules') });
}
