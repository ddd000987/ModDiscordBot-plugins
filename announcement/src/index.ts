import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { definePlugin } from '@moddiscordbot/sdk';
import {
  MessageFlags,
  PermissionFlagsBits,
  type Guild,
  type Interaction,
  type InteractionEditReplyOptions,
} from 'discord.js';
import { Store, identifier, type Job } from './store.ts';
import { local, next, skip } from './time.ts';
import { check, deliver, record, transport } from './delivery.ts';
import {
  command,
  translate,
  panel,
  buttons,
  menu,
  key,
  modal,
  submit,
  stamp,
  link,
  forms,
} from './ui.ts';

const silent = { parse: [] as never[] };
const flags = MessageFlags.Ephemeral as const;
const privateJob = (j: Job) => j.state === 'draft';

export default definePlugin({
  name: 'announcement',
  inject: ['discord'],
  apply(ctx) {
    const directory = join(ctx.paths.data, 'plugin-data', 'announcement');
    mkdirSync(directory, { recursive: true });
    const db = new Store(join(directory, 'jobs.sqlite'));
    const api = transport();
    let stopped = false;
    let running = false;
    let cleanup = 0;

    const inFlight = new Set<string>();
    async function dispatch(g: Guild, j: Job) {
      const id = g.id + ':' + j.id;
      if (inFlight.has(id)) return;
      inFlight.add(id);
      try {
        return await deliver(db, g, j, api.post, () => stopped);
      } finally {
        inFlight.delete(id);
      }
    }
    async function tick() {
      if (running || stopped || !ctx.discord.client.isReady()) return;
      running = true;
      try {
        if (Date.now() >= cleanup) {
          db.prune(Date.now());
          cleanup = Date.now() + 3600000;
        }
        for (const row of db.ready(Date.now())) {
          if (stopped) break;
          const g = ctx.discord.client.guilds.cache.get(String(row.guild));
          if (!g?.available) continue;
          try {
            const j = db.get(g.id, String(row.id));
            if (j.state === 'active') await dispatch(g, j);
          } catch (err) {
            if (!stopped && (err as Error).message !== 'stale')
              console.warn('[announcement] Failed to process schedule', row.id);
          }
        }
      } finally {
        running = false;
      }
    }
    const run = () => {
      void tick().catch(() => console.warn('[announcement] Queue unavailable'));
    };
    const timer = setInterval(run, 10000);
    timer.unref();
    ctx.discord.on('clientReady', run);
    ctx.effect(
      () => () => {
        stopped = true;
        clearInterval(timer);
        api.close();
        db.close();
      },
      'announcement:cleanup',
    );
    run();

    async function handle(i: Interaction) {
      if (!(i.isChatInputCommand() || i.isMessageComponent() || i.isModalSubmit())) return;
      if (!i.isChatInputCommand() && !i.customId.startsWith('announcement:')) return;
      const t = (key: string) => translate(i.locale, key);
      try {
        const g = i.guild;
        if (!g || !i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) throw Error('admin');
        const owner = i.user.id;
        const slash = i.isChatInputCommand();
        const args = slash ? [] : i.customId.split(':');
        const selected = i.isAnySelectMenu() ? i.values : [];
        let action = slash ? i.options.getSubcommand() : args[3];
        let id = slash ? i.options.getString('id')?.trim() : args[1];
        let version = slash ? undefined : Number(args[2]);
        if (action === 'open') {
          id = selected[0];
          version = undefined;
          action = 'manage';
        }
        if (action === 'schedule') action = selected[0];
        const get = () => {
          const j = db.get(g.id, id!, version);
          if (privateJob(j) && j.owner !== owner) throw Error('missing');
          return j;
        };
        if (!slash && i.isMessageComponent() && forms.includes(action)) {
          const j = get();
          if (j.sending) throw Error('busy');
          await i.showModal(modal(j, action, t));
          return;
        }
        await i.deferReply({ flags });
        const reply = (data: InteractionEditReplyOptions) =>
          i.editReply({ ...data, allowedMentions: silent });
        const show = (j: Job) => reply(panel(j, t, i.locale));
        const create = (source?: Job): Job => ({
          guild: g.id,
          id: identifier(),
          owner,
          channel: source?.channel || '',
          roles: source?.roles || [],
          body: source?.body || { card: false },
          version: 0,
          state: 'draft',
          due: 0,
          used: 0,
          rule: source?.rule || {
            mode: 'now',
            date: '',
            time: '',
            days: '',
            end: '',
            zone: db.zone(g.id),
          },
        });

        if (slash && action === 'timezone') {
          const zone = i.options.getString('zone', true).trim();
          local(zone, Date.now());
          await reply({ content: db.zone(g.id, zone) });
          return;
        }
        if (slash && action === 'create') {
          const j = create();
          j.channel = i.options.getChannel('channel', true).id;
          const template = i.options.getString('template');
          const style = i.options.getString('style');
          if (template) {
            const source = db.get(g.id, template.trim());
            if (source.state !== 'template') throw Error('missing');
            j.body = source.body;
          } else
            j.body = {
              card: (i.options.getString('format') ?? (style ? 'card' : 'plain')) === 'card',
              color: style || 'blue',
            };
          db.save(j);
          await show(j);
          return;
        }
        const page = Number(args[4] || 0);
        if (action === 'list' || action === 'templates') {
          const filter =
            action === 'templates' ? 'template' : slash ? i.options.getString('status') || '' : args[5];
          const rows = db.list(g.id, owner, filter, page);
          const visible = rows.slice(0, 10);
          const name = (j: Job) =>
            (j.state === 'template' ? j.name : j.body.title || j.body.description || j.body.text)
              ?.replace(/\s+/g, ' ')
              .slice(0, 40) || '…';
          const components = [];
          if (visible.length)
            components.push(
              menu(
                'announcement:-:0:open',
                t('select'),
                visible.map((j) => [j.id, j.id + ' ' + name(j)]),
              ),
            );
          const pages: [string, string][] = [];
          if (page) pages.push(['announcement:-:0:list:' + (page - 1) + ':' + filter, t('prev')]);
          if (rows.length > 10)
            pages.push(['announcement:-:0:list:' + (page + 1) + ':' + filter, t('next')]);
          if (pages.length) components.push(buttons(pages));
          await reply({
            content:
              visible
                .map((j) =>
                  [
                    `\`${j.id}\``,
                    name(j),
                    t(j.state),
                    j.channel ? '<#' + j.channel + '>' : '',
                    j.due ? stamp(j.due) : '',
                  ].join(' '),
                )
                .join('\n') || t('noItems'),
            components,
          });
          return;
        }
        let j = get();
        if (action === 'manage' || action === 'back') {
          await show(j);
          return;
        }
        if (j.sending) throw Error('busy');
        if (action === 'history') {
          const rows = db.log(j, page);
          const visible = rows.slice(0, 10);
          const pages: [string, string][] = [];
          if (page) pages.push([key(j, 'history:' + (page - 1)), t('prev')]);
          if (rows.length > 10) pages.push([key(j, 'history:' + (page + 1)), t('next')]);
          const components = [];
          const sent = visible.filter((e) => e.message && e.status === 'sent');
          if (sent.length)
            components.push(
              menu(
                key(j, 'fix:' + page),
                t('fix'),
                sent.map((e) => [e.message!, new Date(e.actual).toISOString() + ' ' + e.message]),
              ),
            );
          if (pages.length) components.push(buttons(pages));
          await reply({
            content:
              visible
                .map(
                  (e) =>
                    stamp(e.due) +
                    ' → ' +
                    stamp(e.actual) +
                    ' ' +
                    t(e.status) +
                    ' <#' +
                    e.channel +
                    '> ' +
                    (e.message ? '<' + link(g.id, e.channel, e.message) + '>' : ''),
                )
                .join('\n') || t('noItems'),
            components,
          });
          return;
        }
        if (action === 'cancel') {
          await reply({
            content: j.id,
            components: [
              buttons([
                [key(j, 'remove'), t('cancelCheck'), 4],
                [key(j, 'back'), t('back')],
              ]),
            ],
          });
          return;
        }
        if (action === 'remove') {
          if (j.state === 'draft' || j.state === 'template') {
            db.discard(j);
            await reply({ content: t('cancelled') });
            return;
          }
          j.state = 'cancelled';
          j.due = 0;
        } else if (action === 'pause') {
          j.state = 'paused';
          j.retry = j.attempts = 0;
        } else if (['copy', 'edit', 'fix', 'from'].includes(action)) {
          const source = j;
          j = create(source);
          if (action === 'edit') {
            j.replaces = { id: source.id, version: source.version };
            j.used = source.used;
            j.due = source.due;
          }
          if (action === 'from') {
            j.channel = selected[0];
            j.rule.zone = db.zone(g.id);
          }
          if (action === 'fix') {
            const entry = db.findSent(source, selected[0]);
            if (!entry) throw Error('missing');
            j.correction = { message: selected[0], due: entry.due };
            j.replaces = { id: source.id, version: source.version };
            j.channel = entry.channel;
            j.roles = [];
            j.rule.mode = 'now';
          }
        } else if (action.startsWith('submit-') && i.isModalSubmit()) {
          const part = action.slice(7);
          if (part === 'save') {
            const template = create();
            template.state = 'template';
            template.body = j.body;
            template.name = i.fields.getTextInputValue('name').trim();
            if (!template.name) throw Error('length|' + t('name'));
            db.save(template);
            await show(template);
            return;
          }
          submit(i, j, part);
        } else if (action === 'notify') j.roles = selected;
        else if (action === 'change') j.channel = selected[0];
        else if (action === 'now') {
          j.rule = { mode: 'now', date: '', time: '', days: '', end: '', zone: j.rule.zone };
          j.used = j.due = 0;
        } else if (['preview', 'confirm', 'resume', 'take'].includes(action)) {
          const confirm = action === 'confirm';
          const review = j.state === 'draft' || action === 'resume' || action === 'take' || confirm;
          const transfer = action === 'take' || (confirm && args[5] === 'take');
          if (transfer) j.owner = owner;
          // Resume keeps the original count and consumes paused occurrences without replay.
          if (j.state !== 'draft' && review) {
            if (j.rule.mode === 'now') throw Error('future');
            skip(j, Date.now(), true);
            if (!j.due) throw Error('future');
          } else if (j.state === 'draft') {
            if (j.due) skip(j, Date.now(), true);
            if (!j.due && j.rule.mode !== 'now') j.due = next(j.rule, Date.now(), j.used);
            if (!j.due && j.rule.mode !== 'now') throw Error('future');
          }
          const checked = await check(g, j);
          const payload = checked.payload(j.due || Date.now());
          const source = j.replaces ? db.get(g.id, j.replaces.id, j.replaces.version) : undefined;
          if (source?.sending) throw Error('busy');
          get();
          if (!confirm) {
            const view = panel(j, t, i.locale, review, transfer);
            await reply({ ...payload, content: payload.content || undefined });
            await i.followUp({
              ...view,
              content: g.name + '\n' + view.content,
              flags,
              allowedMentions: silent,
            });
            return;
          }
          if (j.due !== page || (j.due && j.due <= Date.now())) throw Error('stale');
          if (j.correction && source) {
            db.save(j); // Reserve this version. A failed edit leaves a recoverable draft.
            await checked.channel.messages.edit(j.correction.message, {
              ...payload,
              content: payload.content || null,
              allowedMentions: silent,
            });
            db.discard(j);
            db.addCorrection(source, record(j, 'corrected', j.correction.due, j.correction.message));
            await reply({ content: t('corrected') + ' ' + link(g.id, j.channel, j.correction.message) });
            return;
          }
          const draft = source ? j : undefined;
          if (source) j = { ...j, id: source.id, version: source.version, replaces: undefined };
          j.state = 'active';
          j.reason = undefined;
          j.retry = j.attempts = 0;
          j.due ||= Date.now();
          db.save(j, [], draft);
          if (j.rule.mode === 'now') {
            const message = await dispatch(g, j);
            const view = panel(j, t, i.locale);
            await reply({
              ...view,
              content: view.content + (message ? '\n' + link(g.id, j.channel, message) : ''),
            });
            return;
          }
          await show(j);
          return;
        } else throw Error('missing');
        db.save(j);
        await show(j);
      } catch (err) {
        const [code, detail] = String((err as Error).message).split('|');
        const content =
          t(code) === code ? t('generic') : t(code) + (detail ? ' • ' + detail.slice(0, 100) : '');
        if (i.deferred || i.replied)
          await i.followUp({ content, flags, allowedMentions: silent }).catch(() => {});
        else await i.reply({ content, flags, allowedMentions: silent }).catch(() => {});
      }
    }
    ctx.discord.command({ data: command, execute: handle });
    ctx.discord.on('interactionCreate', (i: Interaction) => {
      if (!i.isChatInputCommand()) return handle(i);
    });
  },
});
