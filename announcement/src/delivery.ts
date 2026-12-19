import { ChannelType, PermissionFlagsBits as P, REST, Routes, type Guild } from 'discord.js';
import { render } from './content.ts';
import { advance, skip } from './time.ts';
import type { Entry, Job, Store } from './store.ts';

export async function check(g: Guild, j: Job) {
  let channel;
  let owner;
  let bot;
  let roles;
  try {
    channel = await g.channels.fetch(j.channel, { force: true });
    if (
      !channel ||
      channel.guildId !== j.guild ||
      (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)
    )
      throw Error('channel');
    [owner, bot, roles] = await Promise.all([
      g.members.fetch({ user: j.owner, force: true }),
      g.members.fetchMe({ force: true }),
      g.roles.fetch(),
    ]);
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 10007) throw Error('admin');
    if (code === 10003) throw Error('channel');
    if (code === 50001 || code === 50013) throw Error('bot');
    throw err;
  }
  if (!owner.permissions.has(P.ManageGuild)) throw Error('admin');
  const required = [P.ViewChannel, P.SendMessages];
  for (const member of [owner, bot]) {
    const perms = channel.permissionsFor(member);
    if (
      !perms.has(required) ||
      (j.body.card && !perms.has(P.EmbedLinks)) ||
      member.isCommunicationDisabled()
    )
      throw Error(member === bot ? 'bot' : 'owner');
    for (const id of j.roles) {
      const role = roles.get(id);
      if (!role || role.id === g.id || (!role.mentionable && !perms.has(P.MentionEveryone)))
        throw Error('roles');
    }
  }
  return {
    channel,
    payload: (at: number) =>
      render(j.body, j.roles, g.name, g.memberCount, '<#' + j.channel + '>', j.rule.zone, at),
  };
}

export function record(j: Job, status: string, due = j.due, message?: string): Entry {
  return { channel: j.channel, due, actual: Date.now(), status, message };
}

// Independent REST retry policy. The default transport can retry ambiguous POST failures.
export function transport() {
  const rest = new REST({ retries: 0, rejectOnRateLimit: () => true });
  return {
    close() {
      rest.clearHandlerSweeper();
      rest.clearHashSweeper();
    },
    async post(g: Guild, j: Job, data: ReturnType<typeof render>) {
      const { allowedMentions, ...body } = data;
      const result = (await rest.setToken(g.client.token).post(Routes.channelMessages(j.channel), {
        body: {
          ...body,
          allowed_mentions: allowedMentions,
          nonce: j.id + '-' + j.due.toString(36),
          enforce_nonce: true,
        },
      })) as { id: string };
      if (!result?.id) throw Error('unknown');
      return result.id;
    },
  };
}

const reasons = [
  'admin',
  'channel',
  'owner',
  'bot',
  'roles',
  'length',
  'empty',
  'color',
  'url',
  'timestamp',
  'fields',
  'links',
  'variable',
];

export async function deliver(
  db: Store,
  g: Guild,
  j: Job,
  post: ReturnType<typeof transport>['post'],
  stopped: () => boolean,
  verify = check,
) {
  const finish = (status: string, message?: string) => {
    const entry = record(j, status, j.due, message);
    j.sending = false;
    j.attempts = j.retry = 0;
    j.reason = status === 'sent' ? undefined : status;
    advance(j);
    j.state = j.due ? 'active' : j.reason ? 'error' : 'done';
    db.save(j, [entry]);
    return message;
  };
  if (j.sending) return finish('unknown');
  const catchUp = () => {
    const missed = skip(j, Date.now(), false);
    if (!missed.length) return;
    if (!j.due) j.state = 'done';
    j.retry = j.attempts = 0;
    j.reason = 'missed';
    db.save(
      j,
      missed.map((t) => record(j, 'missed', t)),
    );
  };
  catchUp();
  if (!j.due || j.due > Date.now() || (j.retry ?? 0) > Date.now()) return;
  let payload;
  try {
    const checked = await verify(g, j);
    payload = checked.payload(Date.now());
  } catch (err) {
    if (stopped()) return;
    const code = (err as { code?: number }).code;
    const reason = (err as Error).message?.split('|')[0];
    if (code === 10007) j.reason = 'admin';
    else if (code === 10003) j.reason = 'channel';
    else if (reasons.includes(reason)) j.reason = reason;
    else if (code === 50001 || code === 50013) j.reason = 'bot';
    else return retry();
    return pause();
  }
  function pause() {
    j.sending = false;
    j.state = 'error';
    db.save(j, [record(j, j.reason!)]);
  }
  function retry(delay = 5000) {
    j.sending = false;
    j.retry = Date.now() + Math.max(1000, Math.ceil(delay));
    if ((j.attempts ?? 0) >= 2 || j.retry > j.due + 900000) return finish('failed');
    j.attempts = (j.attempts ?? 0) + 1;
    db.save(j, [record(j, 'retry')]);
  }
  if (stopped()) return;
  catchUp();
  if (!j.due || j.due > Date.now()) return;
  j.sending = true;
  db.save(j); // Version guard after async validation and durable marker before POST.
  let message;
  try {
    message = await post(g, j, payload);
  } catch (err) {
    if (stopped()) return;
    const e = err as { status?: number; retryAfter?: number; name?: string; timeToReset?: number };
    if (e.name?.startsWith('RateLimitError') || e.status === 429)
      return retry(e.retryAfter ?? e.timeToReset);
    if (e.status && e.status >= 400 && e.status < 500) {
      j.reason = e.status === 403 ? 'bot' : e.status === 404 ? 'channel' : 'rejected';
      return pause();
    }
    return finish('unknown');
  }
  if (!stopped()) return finish('sent', message);
}
