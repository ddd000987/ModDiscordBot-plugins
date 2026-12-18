import type { PanelButtonData } from './panel.ts';
import {
  checkAssignable,
  type AssignableFailureReason,
  type RoleCheckSubject,
} from './safety.ts';
import type { GuildRolesData } from './store.ts';

export interface AuditGuildRoleInput extends RoleCheckSubject {
  name: string;
}

export interface GuildAuditInput {
  guildId: string;
  guildName: string;
  botHighestPosition: number;
  botHasManageRoles: boolean;
  /** Role IDs configured for self-assign (reaction roles and button panels). */
  configuredRoleIds: readonly string[];
  /** Existing guild roles keyed by role ID. */
  rolesById:
    | ReadonlyMap<string, AuditGuildRoleInput>
    | Readonly<Record<string, AuditGuildRoleInput>>;
}

export type AuditFinding =
  | {
      kind: 'missing-manage-roles';
      guildId: string;
      guildName: string;
    }
  | {
      kind: 'missing-role';
      guildId: string;
      guildName: string;
      roleId: string;
    }
  | {
      kind: 'unassignable-role';
      guildId: string;
      guildName: string;
      roleId: string;
      roleName: string;
      reason: AssignableFailureReason;
    };

/**
 * Pure helper that collects deduplicated role IDs configured for self-assignment
 * across reaction role mappings and button panel components.
 */
export function collectConfiguredRoleIds(
  data: Pick<GuildRolesData, 'reactions'>,
  panelButtonSets: Iterable<readonly Pick<PanelButtonData, 'roleId'>[]> = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const add = (roleId: string) => {
    if (!roleId || seen.has(roleId)) return;
    seen.add(roleId);
    result.push(roleId);
  };

  for (const record of Object.values(data.reactions)) {
    for (const entry of record.entries) {
      add(entry.roleId);
    }
  }

  for (const buttons of panelButtonSets) {
    for (const button of buttons) {
      add(button.roleId);
    }
  }

  return result;
}

function lookupRole(
  rolesById: GuildAuditInput['rolesById'],
  roleId: string,
): AuditGuildRoleInput | undefined {
  if (rolesById instanceof Map) {
    return rolesById.get(roleId);
  }
  return (rolesById as Readonly<Record<string, AuditGuildRoleInput>>)[roleId];
}

/**
 * Pure computation of guild permission and configured-role issues that prevent
 * the bot from assigning roles.
 */
export function auditGuildRoles(input: GuildAuditInput): AuditFinding[] {
  const findings: AuditFinding[] = [];

  if (!input.botHasManageRoles) {
    findings.push({
      kind: 'missing-manage-roles',
      guildId: input.guildId,
      guildName: input.guildName,
    });
  }

  const seenRoleIds = new Set<string>();
  for (const roleId of input.configuredRoleIds) {
    if (!roleId || seenRoleIds.has(roleId)) continue;
    seenRoleIds.add(roleId);

    const role = lookupRole(input.rolesById, roleId);
    if (!role) {
      findings.push({
        kind: 'missing-role',
        guildId: input.guildId,
        guildName: input.guildName,
        roleId,
      });
      continue;
    }

    const check = checkAssignable(role, input.botHighestPosition, {
      checkDangerous: true,
    });
    if (!check.ok) {
      findings.push({
        kind: 'unassignable-role',
        guildId: input.guildId,
        guildName: input.guildName,
        roleId: role.id,
        roleName: role.name,
        reason: check.reason,
      });
    }
  }

  return findings;
}

/**
 * Pure formatter that converts a single audit finding into one English warning line.
 */
export function formatAuditFinding(finding: AuditFinding): string {
  const prefix = `[roles] Guild "${finding.guildName}" (${finding.guildId}):`;

  if (finding.kind === 'missing-manage-roles') {
    return `${prefix} bot lacks the Manage Roles permission — grant Manage Roles to the bot in Server Settings → Roles.`;
  }

  if (finding.kind === 'missing-role') {
    return `${prefix} role ${finding.roleId} used by roles plugin no longer exists — remove it from your panel or reaction role configuration.`;
  }

  const roleLabel = finding.roleName.startsWith('@') ? finding.roleName : `@${finding.roleName}`;

  switch (finding.reason) {
    case 'above-bot':
      return `${prefix} cannot give ${roleLabel} (${finding.roleId}) — the bot's highest role is below it. Move the bot's role above it in Server Settings → Roles.`;
    case 'everyone':
      return `${prefix} cannot give ${roleLabel} (${finding.roleId}) — @everyone cannot be assigned or removed. Remove it from your panel or reaction role configuration.`;
    case 'managed':
      return `${prefix} cannot give ${roleLabel} (${finding.roleId}) — it is managed by an integration or bot and cannot be assigned manually. Replace it with a regular role.`;
    case 'dangerous':
      return `${prefix} cannot give ${roleLabel} (${finding.roleId}) — it has dangerous moderation or administrator permissions and is blocked from self-assignment. Remove those permissions or use a non-privileged role.`;
    case 'above-actor':
      return `${prefix} cannot give ${roleLabel} (${finding.roleId}) — it is above the acting member's highest role.`;
  }
}
