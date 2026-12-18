import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import {
  auditGuildRoles,
  collectConfiguredRoleIds,
  formatAuditFinding,
  type AuditFinding,
  type AuditGuildRoleInput,
} from '../src/audit.ts';
import { removeMessagesFromData } from '../src/reaction.ts';
import { normalizeGuildData } from '../src/store.ts';

const GUILD_ID = '100000000000000001';
const GUILD_NAME = 'Test Server';
const ROLE_OK = '400000000000000001';
const ROLE_ABOVE = '400000000000000002';
const ROLE_MANAGED = '400000000000000003';
const ROLE_DANGEROUS = '400000000000000004';
const ROLE_MISSING = '400000000000000099';

function makeAuditRole(overrides: Partial<AuditGuildRoleInput> = {}): AuditGuildRoleInput {
  return {
    id: ROLE_OK,
    guildId: GUILD_ID,
    name: 'Member',
    managed: false,
    position: 5,
    permissionsBitfield: 0n,
    ...overrides,
  };
}

describe('collectConfiguredRoleIds', () => {
  it('collects and deduplicates role IDs from reactions and panel buttons in order', () => {
    const ids = collectConfiguredRoleIds(
      {
        reactions: {
          '300000000000000001': {
            channelId: '200000000000000001',
            entries: [
              { emojiKey: '⭐', emojiDisplay: '⭐', roleId: ROLE_OK },
              { emojiKey: '🔥', emojiDisplay: '🔥', roleId: ROLE_ABOVE },
            ],
          },
        },
      },
      [
        [{ roleId: ROLE_ABOVE }, { roleId: ROLE_MANAGED }],
        [{ roleId: ROLE_OK }, { roleId: ROLE_DANGEROUS }],
      ],
    );

    assert.deepEqual(ids, [ROLE_OK, ROLE_ABOVE, ROLE_MANAGED, ROLE_DANGEROUS]);
  });

  it('returns an empty array when nothing is configured', () => {
    assert.deepEqual(collectConfiguredRoleIds({ reactions: {} }, []), []);
  });
});

describe('auditGuildRoles', () => {
  it('returns no findings when bot has ManageRoles and all roles are assignable', () => {
    const rolesById = new Map<string, AuditGuildRoleInput>([
      [ROLE_OK, makeAuditRole({ id: ROLE_OK, position: 5 })],
    ]);

    const findings = auditGuildRoles({
      guildId: GUILD_ID,
      guildName: GUILD_NAME,
      botHighestPosition: 10,
      botHasManageRoles: true,
      configuredRoleIds: [ROLE_OK],
      rolesById,
    });

    assert.deepEqual(findings, []);
  });

  it('warns once when bot lacks ManageRoles even with no configured roles', () => {
    const findings = auditGuildRoles({
      guildId: GUILD_ID,
      guildName: GUILD_NAME,
      botHighestPosition: 10,
      botHasManageRoles: false,
      configuredRoleIds: [],
      rolesById: {},
    });

    assert.deepEqual(findings, [
      {
        kind: 'missing-manage-roles',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
      },
    ]);
  });

  it('reports missing roles and every self-assign safety failure reason, deduplicating role IDs', () => {
    const rolesById: Record<string, AuditGuildRoleInput> = {
      [ROLE_OK]: makeAuditRole({ id: ROLE_OK, name: 'Member', position: 5 }),
      [GUILD_ID]: makeAuditRole({ id: GUILD_ID, name: '@everyone', position: 0 }),
      [ROLE_MANAGED]: makeAuditRole({
        id: ROLE_MANAGED,
        name: 'Booster',
        managed: true,
        position: 4,
      }),
      [ROLE_ABOVE]: makeAuditRole({
        id: ROLE_ABOVE,
        name: 'VIP',
        position: 10,
      }),
      [ROLE_DANGEROUS]: makeAuditRole({
        id: ROLE_DANGEROUS,
        name: 'Mod',
        position: 6,
        permissionsBitfield: PermissionFlagsBits.ManageMessages,
      }),
    };

    const findings = auditGuildRoles({
      guildId: GUILD_ID,
      guildName: GUILD_NAME,
      botHighestPosition: 10,
      botHasManageRoles: false,
      configuredRoleIds: [
        ROLE_OK,
        ROLE_MISSING,
        ROLE_MISSING,
        GUILD_ID,
        ROLE_MANAGED,
        ROLE_ABOVE,
        ROLE_ABOVE,
        ROLE_DANGEROUS,
      ],
      rolesById,
    });

    assert.deepEqual(findings, [
      {
        kind: 'missing-manage-roles',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
      },
      {
        kind: 'missing-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_MISSING,
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: GUILD_ID,
        roleName: '@everyone',
        reason: 'everyone',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_MANAGED,
        roleName: 'Booster',
        reason: 'managed',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_ABOVE,
        roleName: 'VIP',
        reason: 'above-bot',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_DANGEROUS,
        roleName: 'Mod',
        reason: 'dangerous',
      },
    ]);
  });
});

describe('formatAuditFinding', () => {
  it('formats each finding kind and reason as a single English line with distinct hints', () => {
    const cases: AuditFinding[] = [
      {
        kind: 'missing-manage-roles',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
      },
      {
        kind: 'missing-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_MISSING,
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_ABOVE,
        roleName: 'VIP',
        reason: 'above-bot',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: GUILD_ID,
        roleName: '@everyone',
        reason: 'everyone',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_MANAGED,
        roleName: 'Booster',
        reason: 'managed',
      },
      {
        kind: 'unassignable-role',
        guildId: GUILD_ID,
        guildName: GUILD_NAME,
        roleId: ROLE_DANGEROUS,
        roleName: 'Mod',
        reason: 'dangerous',
      },
    ];

    const lines = cases.map((c) => formatAuditFinding(c));

    // All single-line with [roles] prefix and guild info
    for (const line of lines) {
      assert.ok(!line.includes('\n'), `expected single line: ${line}`);
      assert.ok(line.startsWith(`[roles] Guild "${GUILD_NAME}" (${GUILD_ID}): `));
    }

    // Distinct messages for every case
    assert.equal(new Set(lines).size, lines.length);

    // Specific expected contents
    assert.ok(lines[0]!.includes('Manage Roles'));
    assert.ok(lines[1]!.includes(`role ${ROLE_MISSING} used by roles plugin no longer exists`));
    assert.equal(
      lines[2],
      `[roles] Guild "${GUILD_NAME}" (${GUILD_ID}): cannot give @VIP (${ROLE_ABOVE}) — the bot's highest role is below it. Move the bot's role above it in Server Settings → Roles.`,
    );
    assert.ok(lines[3]!.includes('@everyone') && !lines[3]!.includes('@@everyone'));
    assert.ok(lines[4]!.includes('@Booster') && lines[4]!.includes('integration'));
    assert.ok(lines[5]!.includes('@Mod') && lines[5]!.includes('dangerous'));
  });
});

describe('panelChannels normalization and cleanup', () => {
  it('preserves valid panelChannels entries and removes them when panel message is deleted', () => {
    const normalized = normalizeGuildData({
      version: 1,
      panels: { '300000000000000001': 'toggle' },
      panelChannels: {
        '300000000000000001': '200000000000000001',
        '300000000000000099': '200000000000000001', // orphan without matching panel
      },
      reactions: {},
    });

    assert.deepEqual(normalized.panelChannels, {
      '300000000000000001': '200000000000000001',
    });

    assert.equal(removeMessagesFromData(normalized, ['300000000000000001']), true);
    assert.equal(normalized.panels['300000000000000001'], undefined);
    assert.equal(normalized.panelChannels?.['300000000000000001'], undefined);
  });
});
