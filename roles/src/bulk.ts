import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type ButtonInteraction,
  type Guild,
} from 'discord.js';
import { t } from './i18n.ts';
import type { StoreLogger } from './store.ts';

export const BULK_CONFIRM_PREFIX = 'roles:bulk:confirm:';
export const BULK_CANCEL_PREFIX = 'roles:bulk:cancel:';
export const BULK_CONFIRM_TIMEOUT_MS = 60_000;
export const BULK_PROGRESS_INTERVAL_MS = 3_000;

export type BulkAction = 'give' | 'take';

export interface BulkMemberSubject {
  id: string;
  roleIds: ReadonlySet<string> | readonly string[];
}

/**
 * Pure computation of which members are affected by a bulk-give or bulk-take operation.
 * `hasRoleId === guildId` matches @everyone (all members).
 */
export function computeBulkAffectedMemberIds(
  members: Iterable<BulkMemberSubject>,
  hasRoleId: string,
  targetRoleId: string,
  guildId: string,
  action: BulkAction,
): string[] {
  const matchAll = hasRoleId === guildId;
  const affected: string[] = [];
  for (const member of members) {
    const roleSet =
      member.roleIds instanceof Set ? member.roleIds : new Set<string>(member.roleIds);
    if (!matchAll && !roleSet.has(hasRoleId)) continue;
    const hasTarget = roleSet.has(targetRoleId);
    if (action === 'give' && !hasTarget) {
      affected.push(member.id);
    } else if (action === 'take' && hasTarget) {
      affected.push(member.id);
    }
  }
  return affected;
}

export interface PendingBulkJob {
  jobId: string;
  guildId: string;
  channelId: string;
  invokerId: string;
  invokerTag: string;
  action: BulkAction;
  targetRoleId: string;
  memberIds: string[];
  locale: string;
  guildLocale: string | null | undefined;
  timer: ReturnType<typeof setTimeout>;
}

export class BulkManager {
  private readonly pending = new Map<string, PendingBulkJob>();
  private readonly activeGuilds = new Set<string>();
  private readonly logger: StoreLogger;
  private disposed = false;

  constructor(logger: StoreLogger) {
    this.logger = logger;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  isGuildBusy(guildId: string): boolean {
    return this.activeGuilds.has(guildId);
  }

  createPendingJob(params: {
    guildId: string;
    channelId: string;
    invokerId: string;
    invokerTag: string;
    action: BulkAction;
    targetRoleId: string;
    memberIds: string[];
    locale: string;
    guildLocale: string | null | undefined;
  }): { jobId: string; row: ActionRowBuilder<ButtonBuilder> } {
    const jobId = randomBytes(8).toString('hex');
    const timer = setTimeout(() => {
      this.pending.delete(jobId);
    }, BULK_CONFIRM_TIMEOUT_MS);
    timer.unref?.();

    this.pending.set(jobId, {
      ...params,
      jobId,
      timer,
    });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${BULK_CONFIRM_PREFIX}${jobId}`)
        .setLabel(t(params.locale, 'bulk.confirmButton'))
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`${BULK_CANCEL_PREFIX}${jobId}`)
        .setLabel(t(params.locale, 'bulk.cancelButton'))
        .setStyle(ButtonStyle.Secondary),
    );

    return { jobId, row };
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    const customId = interaction.customId;
    const isConfirm = customId.startsWith(BULK_CONFIRM_PREFIX);
    const isCancel = customId.startsWith(BULK_CANCEL_PREFIX);
    if (!isConfirm && !isCancel) return;

    const jobId = isConfirm
      ? customId.slice(BULK_CONFIRM_PREFIX.length)
      : customId.slice(BULK_CANCEL_PREFIX.length);
    const locale = interaction.locale;

    const job = this.pending.get(jobId);
    if (!job) {
      await interaction.reply({
        content: t(locale, 'bulk.expired'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.user.id !== job.invokerId) {
      await interaction.reply({
        content: t(locale, 'bulk.notInvoker'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (isCancel) {
      clearTimeout(job.timer);
      this.pending.delete(jobId);
      await interaction.update({
        content: t(locale, 'bulk.cancelled'),
        components: [],
      });
      return;
    }

    // Confirm
    if (this.activeGuilds.has(job.guildId)) {
      await interaction.reply({
        content: t(locale, 'bulk.jobAlreadyRunning'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply({
        content: t(locale, 'common.guildOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    clearTimeout(job.timer);
    this.pending.delete(jobId);
    this.activeGuilds.add(job.guildId);

    try {
      await interaction.update({
        content: t(locale, 'bulk.starting', { total: job.memberIds.length }),
        components: [],
      });
      await this.executeJob(interaction, guild, job);
    } finally {
      this.activeGuilds.delete(job.guildId);
    }
  }

  private async executeJob(
    interaction: ButtonInteraction,
    guild: Guild,
    job: PendingBulkJob,
  ): Promise<void> {
    const reason = `Bulk role by ${job.invokerTag}`;
    const total = job.memberIds.length;
    let processed = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    let lastEditAt = Date.now();
    let tokenExpired = false;

    for (const memberId of job.memberIds) {
      if (this.disposed) {
        this.logger.warn(
          `Stopping bulk role job in guild ${job.guildId} due to plugin disposal (${processed}/${total}).`,
        );
        return;
      }

      try {
        const member =
          guild.members.cache.get(memberId) ??
          (await guild.members.fetch(memberId).catch(() => null));
        if (!member) {
          skipped++;
        } else if (job.action === 'give') {
          if (member.roles.cache.has(job.targetRoleId)) {
            skipped++;
          } else {
            await member.roles.add(job.targetRoleId, reason);
            succeeded++;
          }
        } else {
          if (!member.roles.cache.has(job.targetRoleId)) {
            skipped++;
          } else {
            await member.roles.remove(job.targetRoleId, reason);
            succeeded++;
          }
        }
      } catch (err) {
        failed++;
        this.logger.warn(
          `Bulk ${job.action} failed for member ${memberId} in guild ${job.guildId}:`,
          err,
        );
      }

      processed++;

      if (!tokenExpired && Date.now() - lastEditAt >= BULK_PROGRESS_INTERVAL_MS) {
        lastEditAt = Date.now();
        try {
          await interaction.editReply({
            content: t(job.locale, 'bulk.progress', {
              processed,
              total,
              succeeded,
              skipped,
              failed,
            }),
            components: [],
          });
        } catch (err) {
          tokenExpired = true;
          this.logger.warn(
            `Bulk progress editReply failed in guild ${job.guildId} (will post summary in channel):`,
            err,
          );
        }
      }
    }

    if (this.disposed) return;

    const summaryKey = job.action === 'give' ? 'bulk.finishedGive' : 'bulk.finishedTake';
    const summaryParams = {
      target: `<@&${job.targetRoleId}>`,
      succeeded,
      skipped,
      failed,
    };

    if (!tokenExpired) {
      try {
        await interaction.editReply({
          content: t(job.locale, summaryKey, summaryParams),
          components: [],
          allowedMentions: { parse: [] },
        });
        return;
      } catch (err) {
        this.logger.warn(
          `Bulk final editReply failed in guild ${job.guildId}, falling back to channel message:`,
          err,
        );
      }
    }

    try {
      const channel = await guild.channels.fetch(job.channelId).catch(() => null);
      if (channel && channel.isTextBased() && 'send' in channel && typeof channel.send === 'function') {
        await channel.send({
          content: t(job.guildLocale, summaryKey, summaryParams),
          allowedMentions: { parse: [] },
        });
      }
    } catch (err) {
      this.logger.warn(`Failed to post bulk fallback summary in channel ${job.channelId}:`, err);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
    }
    this.pending.clear();
  }
}
