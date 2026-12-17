import type { GuildSettings, TicketRecord } from './settings.ts';
import type { TicketStore } from './store.ts';
import type { GuildMutex } from './mutex.ts';
import {
  closeTicket,
  isUnknownChannelError,
  type LifecycleGuildLike,
  type LifecycleLogger,
  type TicketChannelLike,
} from './lifecycle.ts';
import { t } from './i18n.ts';

export const HOUR_MS = 60 * 60 * 1000;
export const AUTOCLOSE_INTERVAL_MS = 10 * 60 * 1000;

export type AutoCloseDecision =
  | { action: 'none' }
  | { action: 'warn'; remainingHours: number }
  | { action: 'close' };

/**
 * Pure decision function for auto-close given a ticket, guild settings, and current timestamp.
 */
export function evaluateAutoClose(
  ticket: Pick<TicketRecord, 'status' | 'lastActivityAt' | 'warnedAt'>,
  settings: Pick<
    GuildSettings,
    'autoCloseEnabled' | 'autoCloseIdleHours' | 'autoCloseWarnHours'
  >,
  nowMs: number,
): AutoCloseDecision {
  if (!settings.autoCloseEnabled) return { action: 'none' };
  if (ticket.status !== 'open') return { action: 'none' };

  const idleMs = settings.autoCloseIdleHours * HOUR_MS;
  const elapsedMs = nowMs - ticket.lastActivityAt;

  if (elapsedMs >= idleMs) {
    return { action: 'close' };
  }

  if (settings.autoCloseWarnHours > 0 && settings.autoCloseWarnHours < settings.autoCloseIdleHours) {
    const warnThresholdMs = (settings.autoCloseIdleHours - settings.autoCloseWarnHours) * HOUR_MS;
    const alreadyWarnedThisPeriod =
      ticket.warnedAt !== null && ticket.warnedAt >= ticket.lastActivityAt;
    if (elapsedMs >= warnThresholdMs && !alreadyWarnedThisPeriod) {
      const remainingMs = Math.max(0, idleMs - elapsedMs);
      const remainingHours = Math.max(1, Math.ceil(remainingMs / HOUR_MS));
      return { action: 'warn', remainingHours };
    }
  }

  return { action: 'none' };
}

export interface AutoCloseClientLike {
  guilds: {
    cache: {
      get(id: string): LifecycleGuildLike | undefined;
    };
  };
}

export interface AutoCloseDeps {
  getClient: () => AutoCloseClientLike | null | undefined;
  store: TicketStore;
  mutex: GuildMutex;
  logger?: LifecycleLogger;
  now?: () => number;
}

export async function runAutoCloseSweep(deps: AutoCloseDeps): Promise<void> {
  const client = deps.getClient();
  if (!client) return;

  const nowMs = deps.now ? deps.now() : Date.now();
  const guildIds = await deps.store.listGuildIds();

  for (const guildId of guildIds) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;

    let data;
    try {
      data = await deps.store.get(guildId, guild.preferredLocale);
    } catch (err) {
      deps.logger?.warn(`Auto-close failed to load store for guild ${guildId}:`, err);
      continue;
    }

    if (!data.settings.autoCloseEnabled) continue;

    const channelIds = Object.keys(data.tickets);
    for (const channelId of channelIds) {
      const ticket = data.tickets[channelId];
      if (!ticket || ticket.status !== 'open') continue;

      const decision = evaluateAutoClose(ticket, data.settings, nowMs);
      if (decision.action === 'none') continue;

      let channel: TicketChannelLike | null = null;
      try {
        channel = (await guild.channels.fetch(channelId)) as TicketChannelLike | null;
      } catch (err) {
        if (!isUnknownChannelError(err)) {
          deps.logger?.warn(`Auto-close failed to fetch channel ${channelId}:`, err);
          continue;
        }
        channel = null;
      }

      if (!channel) {
        // Channel was deleted while bot was offline — drop stale record
        await deps.mutex.run(guildId, async () => {
          const fresh = await deps.store.get(guildId, guild.preferredLocale);
          if (fresh.tickets[channelId]) {
            delete fresh.tickets[channelId];
            await deps.store.save(guildId, fresh);
          }
        });
        continue;
      }

      if (decision.action === 'warn') {
        await deps.mutex.run(guildId, async () => {
          const fresh = await deps.store.get(guildId, guild.preferredLocale);
          const freshTicket = fresh.tickets[channelId];
          if (!freshTicket) return;
          const recheck = evaluateAutoClose(freshTicket, fresh.settings, nowMs);
          if (recheck.action !== 'warn') return;

          if (typeof channel.send === 'function') {
            try {
              await channel.send({
                content: t(guild.preferredLocale, 'autoclose.warning', {
                  hours: recheck.remainingHours,
                }),
              });
            } catch (err) {
              deps.logger?.warn(`Failed to send auto-close warning in ${channelId}:`, err);
            }
          }
          freshTicket.warnedAt = nowMs;
          await deps.store.save(guildId, fresh);
        });
      } else if (decision.action === 'close') {
        await closeTicket(
          guild,
          channel,
          null,
          null,
          {
            store: deps.store,
            mutex: deps.mutex,
            logger: deps.logger,
            now: deps.now,
          },
          { asBot: true, autoClose: { nowMs } },
        );
      }
    }
  }
}
