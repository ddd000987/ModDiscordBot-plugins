import { PermissionFlagsBits } from 'discord.js';
import type { GuildSettings } from './settings.ts';

export interface StaffMemberLike {
  permissions?: {
    has(permission: bigint): boolean;
  } | null;
  roles?:
    | {
        cache: {
          has(roleId: string): boolean;
        };
      }
    | readonly string[]
    | null;
}

/**
 * Resolve the effective support role IDs for a ticket type:
 * if the type defines its own support roles, use those; otherwise fall back to global support roles.
 */
export function resolveSupportRoles(settings: GuildSettings, typeId: string | null): string[] {
  if (typeId) {
    const type = settings.types.find((item) => item.id === typeId);
    if (type && type.supportRoleIds.length > 0) {
      return type.supportRoleIds;
    }
  }
  return settings.supportRoleIds;
}

export function memberHasPermission(member: StaffMemberLike | null | undefined, perm: bigint): boolean {
  if (!member?.permissions || typeof member.permissions.has !== 'function') {
    return false;
  }
  return member.permissions.has(perm);
}

export function memberHasAnyRole(
  member: StaffMemberLike | null | undefined,
  roleIds: readonly string[],
): boolean {
  if (!member?.roles || roleIds.length === 0) return false;
  if (Array.isArray(member.roles)) {
    return roleIds.some((id) => (member.roles as readonly string[]).includes(id));
  }
  const cache = (member.roles as { cache?: { has(id: string): boolean } }).cache;
  if (!cache || typeof cache.has !== 'function') return false;
  return roleIds.some((id) => cache.has(id));
}

export function hasManageGuild(member: StaffMemberLike | null | undefined): boolean {
  return memberHasPermission(member, PermissionFlagsBits.ManageGuild);
}

export function hasManageChannels(member: StaffMemberLike | null | undefined): boolean {
  return memberHasPermission(member, PermissionFlagsBits.ManageChannels);
}

/**
 * Staff = member with ManageChannels, or one of the support roles for the ticket's type
 * (falling back to global support roles).
 */
export function isStaff(
  member: StaffMemberLike | null | undefined,
  settings: GuildSettings,
  typeId: string | null,
): boolean {
  if (hasManageChannels(member)) return true;
  const supportRoles = resolveSupportRoles(settings, typeId);
  return memberHasAnyRole(member, supportRoles);
}
