import type { VoiceConnection } from '@discordjs/voice';
import {
  ChannelType,
  PermissionsBitField,
  type Client,
  type GuildMember,
  type VoiceBasedChannel,
  type VoiceState,
} from 'discord.js';
import { JOIN_TIMEOUT_MS, type TtsConfig } from './config.ts';
import { loadVoiceModule, type DiscordVoiceModule } from './voice-loader.ts';

export const REQUIRED_VOICE_PERMISSIONS = ['ViewChannel', 'Connect', 'Speak'] as const;
export type RequiredVoicePermission = (typeof REQUIRED_VOICE_PERMISSIONS)[number];

export type VoiceJoinErrorCode =
  | 'not_in_vc'
  | 'already_in'
  | 'stage_channel'
  | 'no_permission'
  | 'timeout';

export class VoiceJoinError extends Error {
  readonly code: VoiceJoinErrorCode;
  readonly missingPermissions: RequiredVoicePermission[];

  constructor(code: VoiceJoinErrorCode, missingPermissions: RequiredVoicePermission[] = []) {
    super(
      missingPermissions.length > 0 ? `${code}:${missingPermissions.join(',')}` : code,
    );
    this.name = 'VoiceJoinError';
    this.code = code;
    this.missingPermissions = missingPermissions;
  }
}

interface AutoLeaveState {
  channelId: string;
  triggerUserId?: string;
}

export interface VoiceLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
}

export class VoiceManager {
  private readonly connections = new Map<string, VoiceConnection>();
  private readonly channelIds = new Map<string, string>();
  private readonly pendingJoins = new Map<string, Promise<VoiceConnection>>();
  private readonly leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly autoLeaveStates = new Map<string, AutoLeaveState>();

  private readonly config: TtsConfig;
  private readonly dataDir: string;
  private readonly logger: VoiceLogger;
  private readonly getClient: () => Client;

  constructor(options: {
    config: TtsConfig;
    dataDir: string;
    logger: VoiceLogger;
    getClient: () => Client;
  }) {
    this.config = options.config;
    this.dataDir = options.dataDir;
    this.logger = options.logger;
    this.getClient = options.getClient;
  }

  getVoiceModule(): DiscordVoiceModule {
    return loadVoiceModule({
      dataDir: this.dataDir,
      logger: this.logger,
    });
  }

  async joinUserVc(member: GuildMember): Promise<{ connection: VoiceConnection; channel: VoiceBasedChannel }> {
    const voiceChannel = member.voice?.channel;
    if (!voiceChannel) {
      throw new VoiceJoinError('not_in_vc');
    }

    if (voiceChannel.type === ChannelType.GuildStageVoice) {
      throw new VoiceJoinError('stage_channel');
    }

    const guildId = voiceChannel.guildId;
    while (this.pendingJoins.has(guildId)) {
      try {
        await this.pendingJoins.get(guildId);
      } catch {
        // Ignore previous failed join
      }
    }

    const existing = this.connections.get(guildId);
    if (existing) {
      const myVcId = member.guild.members.me?.voice?.channelId ?? this.channelIds.get(guildId);
      if (myVcId === voiceChannel.id) {
        throw new VoiceJoinError('already_in');
      }
      this.leaveGuild(guildId);
    }

    const promise = this.doJoin(member, voiceChannel);
    this.pendingJoins.set(guildId, promise);
    try {
      const connection = await promise;
      return { connection, channel: voiceChannel };
    } finally {
      if (this.pendingJoins.get(guildId) === promise) {
        this.pendingJoins.delete(guildId);
      }
    }
  }

  private async doJoin(
    member: GuildMember,
    voiceChannel: VoiceBasedChannel,
  ): Promise<VoiceConnection> {
    const me = member.guild.members.me;
    if (me) {
      const perms = me.permissionsIn(voiceChannel);
      const missing = REQUIRED_VOICE_PERMISSIONS.filter(
        (key) => !perms.has(PermissionsBitField.Flags[key]),
      );
      if (missing.length > 0) {
        throw new VoiceJoinError('no_permission', missing);
      }
    }

    const voice = this.getVoiceModule();
    const connection = voice.joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guildId,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });

    try {
      await voice.entersState(connection, voice.VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS);
    } catch {
      try {
        connection.destroy();
      } catch {
        // Ignore destroy errors
      }
      throw new VoiceJoinError('timeout');
    }

    const guildId = voiceChannel.guildId;
    connection.on(voice.VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          voice.entersState(connection, voice.VoiceConnectionStatus.Signalling, 5_000),
          voice.entersState(connection, voice.VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (connection.state.status !== voice.VoiceConnectionStatus.Destroyed) {
          try {
            connection.destroy();
          } catch {
            // Ignore destroy errors
          }
        }
      }
    });
    connection.once(voice.VoiceConnectionStatus.Destroyed, () => {
      this.onDestroyed(guildId, connection, voiceChannel.name);
    });

    this.connections.set(guildId, connection);
    this.channelIds.set(guildId, voiceChannel.id);
    this.autoLeaveStates.set(guildId, {
      channelId: voiceChannel.id,
      triggerUserId: member.id,
    });
    return connection;
  }

  leaveGuild(guildId: string): boolean {
    const connection = this.connections.get(guildId);
    if (!connection) return false;
    this.connections.delete(guildId);
    this.channelIds.delete(guildId);
    this.autoLeaveStates.delete(guildId);
    this.cancelAutoLeaveTimer(guildId);
    try {
      connection.destroy();
    } catch {
      // Ignore destroy errors
    }
    return true;
  }

  getConnection(guildId: string): VoiceConnection | null {
    return this.connections.get(guildId) ?? null;
  }

  isConnected(guildId: string): boolean {
    const conn = this.connections.get(guildId);
    if (!conn) return false;
    const status = conn.state.status;
    return status === 'ready' || status === 'signalling';
  }

  getConnectedChannelId(guildId: string): string | null {
    if (!this.isConnected(guildId)) return null;
    return this.channelIds.get(guildId) ?? null;
  }

  notifyActivity(guildId: string): void {
    this.cancelAutoLeaveTimer(guildId);
  }

  handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): void {
    const client = this.getClient();
    if (!client) return;

    for (const [guildId, state] of this.autoLeaveStates) {
      if (oldState.guild?.id !== guildId && newState.guild?.id !== guildId) continue;

      const myVc = client.guilds.cache.get(guildId)?.members?.me?.voice?.channel;
      if (!myVc) {
        this.cancelAutoLeaveTimer(guildId);
        continue;
      }

      state.channelId = myVc.id;
      this.channelIds.set(guildId, myVc.id);

      if (state.triggerUserId) {
        let triggerInVc = false;
        if (newState.member?.id === state.triggerUserId) {
          triggerInVc = newState.channelId === myVc.id;
        } else {
          triggerInVc = myVc.members.has(state.triggerUserId);
        }
        if (triggerInVc) {
          this.cancelAutoLeaveTimer(guildId);
          continue;
        }
      }

      const humans = myVc.members.filter((m) => !m.user.bot);
      if (humans.size === 0) {
        this.scheduleAutoLeave(guildId, myVc.id, myVc.name);
      } else {
        this.cancelAutoLeaveTimer(guildId);
      }
    }
  }

  destroyAll(): void {
    for (const timer of this.leaveTimers.values()) {
      clearTimeout(timer);
    }
    this.leaveTimers.clear();
    this.autoLeaveStates.clear();
    this.channelIds.clear();

    const activeConnections = [...this.connections.values()];
    this.connections.clear();
    for (const connection of activeConnections) {
      try {
        connection.destroy();
      } catch {
        // Ignore destroy errors
      }
    }
  }

  private onDestroyed(guildId: string, connection: VoiceConnection, channelName: string): void {
    if (this.connections.get(guildId) === connection) {
      this.connections.delete(guildId);
      this.channelIds.delete(guildId);
    }
    this.autoLeaveStates.delete(guildId);
    this.cancelAutoLeaveTimer(guildId);
    this.logger.info(`Voice connection destroyed (${channelName})`);
  }

  private scheduleAutoLeave(guildId: string, channelId: string, channelName: string): void {
    this.cancelAutoLeaveTimer(guildId);
    const seconds = this.config.autoLeaveSeconds;
    if (seconds <= 0) return;

    const timer = setTimeout(() => {
      this.leaveTimers.delete(guildId);
      const client = this.getClient();
      const myVc = client?.guilds.cache.get(guildId)?.members?.me?.voice?.channel;
      if (!myVc || myVc.id !== channelId) return;
      const humans = myVc.members.filter((m) => !m.user.bot);
      if (humans.size === 0) {
        this.logger.info(`Auto-leaving ${channelName} (no humans remaining)`);
        this.leaveGuild(guildId);
      }
    }, seconds * 1000);
    timer.unref?.();
    this.leaveTimers.set(guildId, timer);
  }

  private cancelAutoLeaveTimer(guildId: string): void {
    const timer = this.leaveTimers.get(guildId);
    if (timer) {
      clearTimeout(timer);
      this.leaveTimers.delete(guildId);
    }
  }
}
