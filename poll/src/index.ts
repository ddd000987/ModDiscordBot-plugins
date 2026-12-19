import { join } from 'node:path';
import { definePlugin } from '@moddiscordbot/sdk';
import {
  ButtonStyle,
  ChannelType,
  ComponentType,
  Events,
  MessageFlags,
  PermissionFlagsBits as Perm,
  type Guild,
  type Interaction,
  type InteractionEditReplyOptions,
} from 'discord.js';
import {
  Store,
  create,
  deadline,
  eligibility,
  refresh,
  settle,
  uid,
  validate,
  vote,
  type Poll,
} from './model.ts';
import {
  ballot,
  btn,
  buttons,
  card,
  command,
  editor,
  mentions,
  preview,
  silent,
  t,
  voidForm,
  type Draft,
} from './ui.ts';

function channel(g: Guild, id: string) {
  const c = g.channels.cache.get(id);
  return c?.type === ChannelType.GuildText || c?.type === ChannelType.GuildAnnouncement ? c : undefined;
}

function canPost(g: Guild, id: string, user: string) {
  const c = channel(g, id);
  const rights = [Perm.ViewChannel, Perm.SendMessages, Perm.EmbedLinks];
  return (
    c &&
    c.permissionsFor(user)?.has(rights) &&
    g.members.me &&
    c.permissionsFor(g.members.me).has([...rights, Perm.ReadMessageHistory])
  );
}

function missing(g: Guild, p: Pick<Poll, 'include' | 'exclude'>) {
  return [...p.include, ...p.exclude].some((id) => !g.roles.cache.has(id));
}

const link = (g: Guild, p: Pick<Poll, 'channel' | 'message'>) =>
  'https://discord.com/channels/' + g.id + '/' + p.channel + '/' + p.message;

export default definePlugin({
  name: 'poll',
  inject: ['discord'],
  apply(ctx) {
    const db = new Store(join(ctx.paths.data, 'plugin-data', 'poll'));
    const drafts = new Map<string, Draft>();
    const pending = new Set<string>();
    let disposed = false;

    // Only public presentation goes over the network. Re-read after awaits so
    // a concurrent vote, closure or cleanup can never be overwritten.
    async function sync(g: Guild, id: string, restore = false) {
      const key = g.id + ':' + id;
      if (pending.has(key)) return false;
      pending.add(key);
      try {
        const p = db.read(g.id, id);
        const c = channel(g, p.channel);
        if (!c) return false;
        let message = p.message;
        if (message) {
          try {
            await c.messages.edit(message, card(p));
          } catch (error) {
            if (!restore || (error as { code?: number }).code !== 10008) throw error;
            message = undefined;
          }
        }
        if (!message) {
          if (!restore || disposed) return false;
          message = (await c.send(card(p))).id;
        }
        if (disposed) return false;
        const latest = db.read(g.id, id);
        latest.message = message;
        latest.dirty =
          latest.ended !== p.ended || latest.paused !== p.paused || !!latest.named !== !!p.named;
        db.save(g.id, latest);
        if (latest.dirty) {
          pending.delete(key);
          return await sync(g, id);
        }
        return true;
      } catch {
        return false;
      } finally {
        pending.delete(key);
      }
    }

    function current(g: Guild, id: string) {
      const p = db.read(g.id, id);
      if (refresh(p, Date.now(), g.available && missing(g, p))) {
        db.save(g.id, p);
        void sync(g, id);
      }
      return p;
    }

    function sweep(full = false) {
      const now = Date.now();
      for (const [key, d] of drafts) if (now >= d.expires) drafts.delete(key);
      const online = ctx.discord.state.status === 'online';
      for (const [key, due] of db.due) {
        if (!full && due > now) continue;
        const [guild, id] = key.split(':');
        try {
          const g = online ? ctx.discord.client.guilds.cache.get(guild) : undefined;
          if (g?.available) current(g, id);
          else {
            const p = db.read(guild, id);
            if (refresh(p, now)) db.save(guild, p);
          }
        } catch {
          /* Retry on next sweep. Never log ballot data. */
        }
      }
      // A deadline can pass during a gateway outage. Refresh existing
      // cards after resuming, without reposting or rescanning all history.
      if (full && online) {
        for (const key of db.dirty) {
          const [guild, id] = key.split(':');
          const g = ctx.discord.client.guilds.cache.get(guild);
          if (g?.available) void sync(g, id);
        }
      }
    }

    async function handle(i: Interaction) {
      if (
        disposed ||
        !i.inCachedGuild() ||
        !(
          i.isChatInputCommand() ||
          i.isButton() ||
          i.isModalSubmit() ||
          i.isRoleSelectMenu() ||
          i.isStringSelectMenu()
        )
      )
        return;
      const g = i.guild,
        l = i.locale,
        user = i.user.id;
      const slash = i.isChatInputCommand();
      const [action, id = '', arg = '0', page = '0'] = slash
        ? [i.options.getSubcommand(), i.options.getString('id')?.trim()]
        : i.customId.split(':').slice(1);
      const admin = i.member.permissions.has(Perm.ManageGuild);
      const owner = g.id + ':' + user;
      const notify = async (text: string) => {
        const body = { content: text, allowedMentions: silent };
        if (i.deferred && !i.replied) await i.editReply({ ...body, embeds: [], components: [] });
        else if (i.replied) await i.followUp({ ...body, flags: MessageFlags.Ephemeral });
        else await i.reply({ ...body, flags: MessageFlags.Ephemeral });
      };
      try {
        if (
          i.user.bot ||
          (!['vote', 'rules', 'select', 'submit', 'withdraw', 'names', 'list'].includes(action) &&
            !admin)
        )
          return await notify(t(l, 'denied'));
        if (
          ['select', 'submit', 'withdraw'].includes(action) &&
          (!i.isMessageComponent() ||
            !i.message.flags.has(MessageFlags.Ephemeral) ||
            i.message.interactionMetadata?.user.id !== user)
        )
          return await notify(t(l, 'denied'));
        if (slash && action === 'create') {
          const target = i.options.getChannel('channel', true).id;
          if (!canPost(g, target, user)) return await notify(t(l, 'denied'));
          const token = uid();
          const draft: Draft = {
            owner,
            expires: Date.now() + 900000,
            channel: target,
            locale: g.preferredLocale,
            zone: db.zone(g.id),
            anonymous: i.options.getString('mode', true) === 'anonymous',
            title: '',
            description: '',
            options: [],
            max: 1,
            all: false,
            include: [],
            exclude: [],
            duration: '24h',
          };
          drafts.set(token, draft);
          return await i.showModal(editor(l, token, draft));
        }
        if (action === 'settings' && slash) {
          const zone = i.options.getString('zone', true).trim();
          try {
            new Intl.DateTimeFormat('en', { timeZone: zone });
          } catch {
            return await notify(t(l, 'badZone'));
          }
          return await notify(t(l, 'changed') + ' · ' + db.zone(g.id, zone));
        }

        const update =
          i.isMessageComponent() &&
          !['vote', 'rules'].includes(action) &&
          i.message.flags.has(MessageFlags.Ephemeral);
        const respond = async (body: InteractionEditReplyOptions) => {
          await i.editReply({
            content: '',
            embeds: [],
            components: [],
            allowedMentions: silent,
            ...body,
          });
        };
        const reply = (content: string) => respond({ content });
        if (['edit', 'include', 'exclude', 'form', 'toggle', 'publish'].includes(action)) {
          const d = drafts.get(id);
          if (!d || d.owner !== owner || d.expires <= Date.now()) return await notify(t(l, 'stale'));
          if (action === 'edit' && i.isButton()) return await i.showModal(editor(l, id, d));
          if (i.isModalSubmit()) {
            const get = (field: string) => i.fields.getTextInputValue(field).trim();
            const options = i.fields
              .getTextInputValue('options')
              .split('\n')
              .map((s) => s.trim());
            if (!validate(get('title'), options, Number(get('max'))))
              return await notify(t(l, 'invalid'));
            if (!deadline(get('duration'), Date.now())) return await notify(t(l, 'badTime'));
            Object.assign(d, {
              title: get('title'),
              description: get('description'),
              options,
              max: Number(get('max')),
              duration: get('duration'),
            });
          }
          if (i.isRoleSelectMenu() && (action === 'include' || action === 'exclude'))
            d[action] = i.values;
          if (action === 'toggle') d.all = !d.all;
          const end = deadline(d.duration, Date.now());
          if (!end) return await notify(t(l, 'badTime'));
          const { owner: _, expires: __, duration: ___, ...rules } = d;
          const p = create(rules, end);
          if (action === 'publish' && (missing(g, p) || !canPost(g, p.channel, user)))
            return await notify(t(l, missing(g, p) ? 'paused' : 'denied'));
          drafts.delete(id);
          if (update) await i.deferUpdate();
          else await i.deferReply({ flags: MessageFlags.Ephemeral });
          if (disposed) return;
          if (action !== 'publish') {
            const token = uid();
            drafts.set(token, d);
            return await respond(preview(l, token, d, p));
          }
          if (
            !i.member.permissions.has(Perm.ManageGuild) ||
            !canPost(g, p.channel, user) ||
            missing(g, p)
          )
            return await reply(t(l, 'denied'));
          p.dirty = true;
          db.save(g.id, p);
          const sent = await sync(g, p.id, true);
          return await reply(
            p.id +
              ' · ' +
              (sent ? t(l, 'published') + ' ' + link(g, db.read(g.id, p.id)) : t(l, 'repair')),
          );
        }

        if (action === 'void' && i.isButton()) return await i.showModal(voidForm(l, id));
        if (update) await i.deferUpdate();
        else await i.deferReply({ flags: MessageFlags.Ephemeral });
        if (disposed) return;
        if (admin && !i.member.permissions.has(Perm.ManageGuild)) return await reply(t(l, 'denied'));
        if (action === 'list') {
          const entries = db
            .ids(g.id)
            .flatMap((key) => {
              try {
                const {
                  id,
                  channel: target,
                  title,
                  reason,
                  ended,
                  paused,
                  deadline,
                  message,
                  dirty,
                } = current(g, key);
                if (!channel(g, target)?.permissionsFor(i.member).has(Perm.ViewChannel)) return [];
                return [{ id, channel: target, title, reason, ended, paused, deadline, message, dirty }];
              } catch {
                return [];
              }
            })
            .sort((a, b) => b.deadline - a.deadline);
          const pageNum = Math.max(0, Math.floor(Number(id) || 0));
          const start = pageNum * 5;
          const items = entries
            .slice(start, start + 5)
            .map(
              (p) =>
                '**' +
                p.title +
                '** · `' +
                p.id +
                '`\n' +
                t(l, p.reason ? 'void' : p.ended ? 'closed' : p.paused ? 'paused' : 'open') +
                ' · <#' +
                p.channel +
                '>' +
                (p.message ? ' · [↗](' + link(g, p) + ')' : '') +
                (p.dirty ? ' ⚠' : ''),
            );
          const nav = [];
          if (start > 0) nav.push(btn(l, 'previous', 'list:' + (pageNum - 1)));
          if (start + 5 < entries.length) nav.push(btn(l, 'next', 'list:' + (pageNum + 1)));
          return await respond({
            content: items.join('\n') || t(l, 'empty'),
            components: nav.length ? [buttons(...nav)] : [],
          });
        }
        const p = current(g, id);
        const c = channel(g, p.channel);
        if (!c?.permissionsFor(i.member).has(Perm.ViewChannel)) return await reply(t(l, 'denied'));
        const roles = new Set(i.member.roles.cache.keys());
        if (action === 'manage') {
          const controls = [btn(l, 'copy', 'copy:' + id), btn(l, 'restore', 'restore:' + id)];
          if (!p.ended)
            controls.push(
              btn(l, 'close', 'close:' + id, ButtonStyle.Danger),
              btn(l, 'void', 'void:' + id, ButtonStyle.Danger),
            );
          return await respond({
            ...card(p),
            content: '<#' + p.channel + '> ' + (p.dirty ? t(l, 'repair') : ''),
            components: [buttons(...controls)],
          });
        }
        if (action === 'copy') {
          const { channel, title, description, options, anonymous, max, all, include, exclude } = p;
          const token = uid();
          const d = {
            owner,
            expires: Date.now() + 900000,
            channel,
            title,
            description,
            options,
            anonymous,
            max,
            all,
            include: include.filter((r) => g.roles.cache.has(r)),
            exclude: exclude.filter((r) => g.roles.cache.has(r)),
            zone: db.zone(g.id),
            locale: g.preferredLocale,
            duration: '24h',
          };
          drafts.set(token, d);
          const body = preview(l, token, d, create(d, Date.now() + 86400000));
          if (missing(g, p)) body.content += '\n⚠ ' + t(l, 'reset');
          return await respond(body);
        }
        if (action === 'restore') {
          if (!canPost(g, p.channel, user)) return await reply(t(l, 'denied'));
          return await reply(
            (await sync(g, id, true))
              ? t(l, 'changed') + ' ' + link(g, db.read(g.id, id))
              : t(l, 'repair'),
          );
        }
        if (action === 'names') {
          if (!p.ended || !p.named || p.reason) return await reply(t(l, 'stale'));
          const option = Number(arg);
          if (!Number.isInteger(option) || option < 0 || option >= p.options.length)
            return await reply(t(l, 'stale'));
          const pageNum = Math.max(0, Math.floor(Number(page) || 0));
          const start = pageNum * 40;
          const ids = Object.keys(p.named).filter((u) => p.named![u].includes(option));
          const nav = [];
          if (start > 0)
            nav.push(btn(l, 'previous', 'names:' + id + ':' + option + ':' + (pageNum - 1)));
          if (start + 40 < ids.length)
            nav.push(btn(l, 'next', 'names:' + id + ':' + option + ':' + (pageNum + 1)));
          const choices = p.options.map((_, n) =>
            btn(l, '#' + (n + 1), 'names:' + id + ':' + n).setDisabled(n === option),
          );
          const rows = [buttons(...choices.splice(0, 5))];
          if (choices.length) rows.push(buttons(...choices));
          if (nav.length) rows.push(buttons(...nav));
          return await respond({
            content:
              p.options[option] +
              ' · ' +
              ids.length +
              '\n' +
              (ids
                .slice(start, start + 40)
                .map((u) => '<@' + u + '>')
                .join(' ') || t(l, 'zero')),
            components: rows,
          });
        }
        if (p.ended) return await reply(t(l, 'closed'));
        if (action === 'close')
          return await respond({
            content: t(l, 'close') + ' · ' + p.title + ' · <@' + user + '>',
            components: [buttons(btn(l, 'sure', 'end:' + id, ButtonStyle.Danger))],
          });
        if (action === 'end' || (action === 'cancel' && i.isModalSubmit())) {
          if (!canPost(g, p.channel, user)) return await reply(t(l, 'denied'));
          const reason = i.isModalSubmit() ? i.fields.getTextInputValue('reason').trim() : undefined;
          if (action === 'cancel' && !reason) return await reply(t(l, 'reason'));
          settle(p, Date.now(), user, reason);
          db.save(g.id, p);
          return await reply((await sync(g, id)) ? t(l, 'changed') : t(l, 'repair'));
        }
        if (i.channelId !== p.channel || !i.memberPermissions.has(Perm.ViewChannel))
          return await reply(t(l, 'denied'));
        const denied = eligibility(p, roles);
        if (action === 'rules') {
          const status = p.paused
            ? t(l, 'paused')
            : denied
              ? t(l, denied.key) + ' ' + mentions(denied.roles)
              : t(l, 'eligible');
          return await respond({
            content: status,
            embeds: card({ ...p, locale: l }).embeds,
            components: p.named?.[user]
              ? [buttons(btn(l, 'withdraw', 'withdraw:' + id, ButtonStyle.Danger))]
              : [],
          });
        }
        if (action === 'withdraw') {
          const result = vote(p, user, roles, null, Date.now());
          if (result === 'withdrawn') db.save(g.id, p);
          return await reply(t(l, result));
        }
        if (p.paused) return await reply(t(l, 'paused'));
        if (denied) return await reply(t(l, denied.key) + ' ' + mentions(denied.roles));
        if (p.used?.includes(user)) return await reply(t(l, 'already'));
        if (action === 'vote') return await respond(ballot(l, p));
        if (action === 'select' && i.isStringSelectMenu()) return await respond(ballot(l, p, i.values));
        if (action === 'submit' && i.isButton()) {
          // The private Discord menu carries the selection. No server-side ballot session.
          const row = i.message.components[0];
          const menu = row?.type === ComponentType.ActionRow ? row.components[0] : undefined;
          if (menu?.type !== ComponentType.StringSelect || menu.customId !== 'poll:select:' + id)
            return await reply(t(l, 'invalid'));
          const picks = menu.options.filter((o) => o.default).map((o) => Number(o.value));
          const result = vote(p, user, roles, picks, Date.now());
          if (result === 'saved') db.save(g.id, p);
          return await reply(t(l, result));
        }
        await reply(t(l, 'stale'));
      } catch {
        // Never pass interaction objects, REST error bodies or vote deltas to the host logger.
        await notify(t(l, 'error')).catch(() => {});
      }
    }

    ctx.discord.command({ data: command(), execute: handle });
    ctx.discord.on(Events.InteractionCreate, (i) => {
      if ('customId' in i && i.customId.startsWith('poll:')) return handle(i);
    });
    ctx.discord.on(Events.GuildRoleDelete, () => sweep(true));
    ctx.discord.on(Events.ClientReady, () => sweep(true));
    ctx.discord.on(Events.ShardResume, () => sweep(true));
    ctx.discord.on(Events.ShardReady, () => sweep(true));
    ctx.effect(() => {
      sweep(true);
      const timer = setInterval(() => sweep(), 5000);
      timer.unref();
      return () => {
        disposed = true;
        clearInterval(timer);
        drafts.clear();
      };
    }, 'poll:deadlines');
  },
});
