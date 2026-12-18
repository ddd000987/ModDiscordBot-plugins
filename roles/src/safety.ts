import { PermissionFlagsBits } from 'discord.js';
import { t } from './i18n.ts';

export const DANGEROUS_PERMISSIONS_MASK: bigint =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.MentionEveryone |
  PermissionFlagsBits.ModerateMembers |
  PermissionFlagsBits.ManageMessages;

export type AssignableFailureReason =
  | 'everyone'
  | 'managed'
  | 'above-bot'
  | 'above-actor'
  | 'dangerous';

export type AssignableResult =
  | { ok: true }
  | { ok: false; reason: AssignableFailureReason };

export interface RoleCheckSubject {
  id: string;
  guildId: string;
  managed: boolean;
  position: number;
  permissionsBitfield: bigint;
}

export interface CheckAssignableOptions {
  /** If provided, ensures the actor's highest role position is strictly greater than role.position unless actor is guild owner. */
  actor?: {
    highestPosition: number;
    isOwner: boolean;
  };
  /** When true (self-assign buttons/reactions), rejects roles with dangerous moderation/admin permissions. */
  checkDangerous?: boolean;
}

export function hasDangerousPermissions(permissionsBitfield: bigint): boolean {
  return (permissionsBitfield & DANGEROUS_PERMISSIONS_MASK) !== 0n;
}

/**
 * Pure safety check for whether a role can be assigned/managed.
 */
export function checkAssignable(
  role: RoleCheckSubject,
  botHighestPosition: number,
  opts: CheckAssignableOptions = {},
): AssignableResult {
  if (role.id === role.guildId) {
    return { ok: false, reason: 'everyone' };
  }
  if (role.managed) {
    return { ok: false, reason: 'managed' };
  }
  if (role.position >= botHighestPosition) {
    return { ok: false, reason: 'above-bot' };
  }
  if (opts.actor && !opts.actor.isOwner && role.position >= opts.actor.highestPosition) {
    return { ok: false, reason: 'above-actor' };
  }
  if (opts.checkDangerous && hasDangerousPermissions(role.permissionsBitfield)) {
    return { ok: false, reason: 'dangerous' };
  }
  return { ok: true };
}

export interface DiscordRoleLike {
  id: string;
  guild: { id: string };
  managed: boolean;
  position: number;
  permissions: { bitfield: bigint };
}

export function toRoleCheckSubject(role: DiscordRoleLike): RoleCheckSubject {
  return {
    id: role.id,
    guildId: role.guild.id,
    managed: role.managed,
    position: role.position,
    permissionsBitfield: role.permissions.bitfield,
  };
}

const REASON_KEYS: Record<AssignableFailureReason, string> = {
  everyone: 'safety.everyone',
  managed: 'safety.managed',
  'above-bot': 'safety.aboveBot',
  'above-actor': 'safety.aboveActor',
  dangerous: 'safety.dangerous',
};

export function getAssignableErrorMessage(
  locale: string | null | undefined,
  reason: AssignableFailureReason,
): string {
  return t(locale, REASON_KEYS[reason]);
}
