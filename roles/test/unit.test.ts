import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ButtonStyle, ComponentType, PermissionFlagsBits } from 'discord.js';

import {
  checkAssignable,
  getAssignableErrorMessage,
  type RoleCheckSubject,
} from '../src/safety.ts';
import { getReactionEmojiKey, normalizeUnicodeKey, parseEmojiInput } from '../src/emoji.ts';
import { buildMessageLink, parseMessageLink, parseMessageTarget } from '../src/links.ts';
import {
  addPanelButton,
  buildPanelActionRows,
  buildPanelCustomId,
  chunkPanelButtons,
  computePanelRoleDiff,
  extractPanelButtonsFromComponents,
  MAX_PANEL_BUTTONS,
  parsePanelCustomId,
  removePanelButton,
  rewritePanelButtonsMode,
  type PanelButtonData,
} from '../src/panel.ts';
import {
  addReactionEntry,
  findCachedReactionByEmojiKey,
  findReactionEntry,
  listReactionEntries,
  removeMessagesFromData,
  removeReactionEntry,
} from '../src/reaction.ts';
import {
  BULK_CONFIRM_PREFIX,
  BULK_MAX_CONSECUTIVE_FAILURES,
  BulkManager,
  classifyBulkError,
  computeBulkAffectedMemberIds,
  estimateRemainingMs,
  formatEta,
} from '../src/bulk.ts';
import { RolesStore, StoreCorruptError } from '../src/store.ts';
import { en, zhTW } from '../src/i18n.ts';

const GUILD_ID = '100000000000000001';
const CHANNEL_ID = '200000000000000002';
const MESSAGE_ID = '300000000000000003';
const ROLE_A = '400000000000000001';
const ROLE_B = '400000000000000002';
const ROLE_C = '400000000000000003';

function makeRole(overrides: Partial<RoleCheckSubject> = {}): RoleCheckSubject {
  return {
    id: ROLE_A,
    guildId: GUILD_ID,
    managed: false,
    position: 5,
    permissionsBitfield: 0n,
    ...overrides,
  };
}

describe('roles i18n locale parity', () => {
  it('en and zh-TW have identical key sets and non-empty values', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zhTW).sort();
    assert.deepEqual(enKeys, zhKeys);
    for (const key of enKeys) {
      assert.ok((en as Record<string, string>)[key]!.trim().length > 0, `en.${key} is empty`);
      assert.ok((zhTW as Record<string, string>)[key]!.trim().length > 0, `zh-TW.${key} is empty`);
    }
  });
});

describe('safety checks', () => {
  it('allows a normal role below bot and actor', () => {
    const res = checkAssignable(makeRole({ position: 5 }), 10, {
      actor: { highestPosition: 8, isOwner: false },
      checkDangerous: true,
    });
    assert.deepEqual(res, { ok: true });
  });

  it('rejects @everyone', () => {
    const res = checkAssignable(makeRole({ id: GUILD_ID, position: 0 }), 10);
    assert.deepEqual(res, { ok: false, reason: 'everyone' });
    assert.ok(getAssignableErrorMessage('en', 'everyone').includes('@everyone'));
    assert.ok(getAssignableErrorMessage('zh-TW', 'everyone').includes('@everyone'));
  });

  it('rejects managed roles', () => {
    const res = checkAssignable(makeRole({ managed: true }), 10);
    assert.deepEqual(res, { ok: false, reason: 'managed' });
  });

  it('rejects roles equal to or above bot highest position', () => {
    assert.deepEqual(checkAssignable(makeRole({ position: 10 }), 10), {
      ok: false,
      reason: 'above-bot',
    });
    assert.deepEqual(checkAssignable(makeRole({ position: 12 }), 10), {
      ok: false,
      reason: 'above-bot',
    });
  });

  it('rejects roles equal to or above actor highest position unless actor is owner', () => {
    assert.deepEqual(
      checkAssignable(makeRole({ position: 8 }), 20, {
        actor: { highestPosition: 8, isOwner: false },
      }),
      { ok: false, reason: 'above-actor' },
    );
    assert.deepEqual(
      checkAssignable(makeRole({ position: 9 }), 20, {
        actor: { highestPosition: 8, isOwner: false },
      }),
      { ok: false, reason: 'above-actor' },
    );
    assert.deepEqual(
      checkAssignable(makeRole({ position: 15 }), 20, {
        actor: { highestPosition: 1, isOwner: true },
      }),
      { ok: true },
    );
  });

  it('rejects every dangerous permission when checkDangerous is true, and allows when false', () => {
    const dangerousBits = [
      PermissionFlagsBits.Administrator,
      PermissionFlagsBits.ManageGuild,
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.KickMembers,
      PermissionFlagsBits.BanMembers,
      PermissionFlagsBits.ManageWebhooks,
      PermissionFlagsBits.MentionEveryone,
      PermissionFlagsBits.ModerateMembers,
      PermissionFlagsBits.ManageMessages,
    ];
    for (const bit of dangerousBits) {
      assert.deepEqual(
        checkAssignable(makeRole({ permissionsBitfield: bit }), 10, { checkDangerous: true }),
        { ok: false, reason: 'dangerous' },
      );
      assert.deepEqual(
        checkAssignable(makeRole({ permissionsBitfield: bit }), 10, { checkDangerous: false }),
        { ok: true },
      );
    }

    // Safe permission like SendMessages is allowed
    assert.deepEqual(
      checkAssignable(makeRole({ permissionsBitfield: PermissionFlagsBits.SendMessages }), 10, {
        checkDangerous: true,
      }),
      { ok: true },
    );
  });
});

describe('emoji parsing and keys', () => {
  it('parses custom static and animated emojis', () => {
    const stat = parseEmojiInput('<:star:123456789012345678>');
    assert.ok(stat);
    assert.equal(stat.kind, 'custom');
    assert.equal(stat.key, '123456789012345678');
    assert.equal(stat.display, '<:star:123456789012345678>');
    assert.deepEqual(stat.buttonEmoji, {
      id: '123456789012345678',
      name: 'star',
      animated: false,
    });

    const anim = parseEmojiInput('<a:party_time:987654321098765432>');
    assert.ok(anim);
    assert.equal(anim.kind, 'custom');
    assert.equal(anim.key, '987654321098765432');
    assert.equal(anim.display, '<a:party_time:987654321098765432>');
    assert.equal(anim.buttonEmoji.animated, true);
  });

  it('parses Unicode emojis including flags, keycaps, and ZWJ sequences', () => {
    for (const sample of ['👍', '⭐', '🇹🇼', '1️⃣', '👨‍👩‍👧']) {
      const parsed = parseEmojiInput(sample);
      assert.ok(parsed, `expected ${sample} to parse`);
      assert.equal(parsed.kind, 'unicode');
      assert.equal(parsed.key, normalizeUnicodeKey(sample));
      assert.deepEqual(parsed.buttonEmoji, { name: sample });
    }
  });

  it('rejects invalid emoji strings', () => {
    for (const invalid of ['', '   ', 'hello', '123', '<:bad:123>', '👍 👎', ':star:']) {
      assert.equal(parseEmojiInput(invalid), null, `expected "${invalid}" to be rejected`);
    }
  });

  it('computes reaction emoji keys', () => {
    assert.equal(getReactionEmojiKey({ id: '123456789012345678', name: 'star' }), '123456789012345678');
    assert.equal(getReactionEmojiKey({ id: null, name: '🔥' }), '🔥');
    assert.equal(getReactionEmojiKey({ id: null, name: null }), null);
  });

  it('matches Unicode emojis with or without the variation selector', () => {
    const typed = parseEmojiInput('\u2764\uFE0F');
    assert.ok(typed);
    assert.equal(typed.key, getReactionEmojiKey({ id: null, name: '\u2764' }));
    assert.equal(parseEmojiInput('\u2764')?.key, getReactionEmojiKey({ id: null, name: '\u2764\uFE0F' }));

    const cached = [
      { emoji: { id: null, name: '\u2764\uFE0F' } },
      { emoji: { id: '123456789012345678', name: 'star' } },
    ];
    assert.equal(findCachedReactionByEmojiKey(cached, typed.key), cached[0]);
    assert.equal(findCachedReactionByEmojiKey(cached, '123456789012345678'), cached[1]);
    assert.equal(findCachedReactionByEmojiKey(cached, '🔥'), undefined);
  });
});

describe('message link parsing', () => {
  it('parses standard, ptb, canary, and discordapp links', () => {
    const urls = [
      `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}`,
      `https://ptb.discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}/`,
      `https://canary.discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}`,
      `https://discordapp.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}`,
    ];
    for (const url of urls) {
      assert.deepEqual(parseMessageLink(url), {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        messageId: MESSAGE_ID,
      });
    }
    assert.equal(parseMessageLink('https://example.com/channels/1/2/3'), null);
    assert.equal(
      buildMessageLink(GUILD_ID, CHANNEL_ID, MESSAGE_ID),
      `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MESSAGE_ID}`,
    );
  });

  it('resolves message target from link or ID + channel', () => {
    const link = buildMessageLink(GUILD_ID, CHANNEL_ID, MESSAGE_ID);
    assert.deepEqual(parseMessageTarget(link, GUILD_ID, null), {
      ok: true,
      guildId: GUILD_ID,
      channelId: CHANNEL_ID,
      messageId: MESSAGE_ID,
    });
    assert.deepEqual(parseMessageTarget(link, '999999999999999999', null), {
      ok: false,
      reason: 'wrong-guild',
    });
    assert.deepEqual(parseMessageTarget(MESSAGE_ID, GUILD_ID, CHANNEL_ID), {
      ok: true,
      guildId: GUILD_ID,
      channelId: CHANNEL_ID,
      messageId: MESSAGE_ID,
    });
    assert.deepEqual(parseMessageTarget(MESSAGE_ID, GUILD_ID, null), {
      ok: false,
      reason: 'channel-required',
    });
    assert.deepEqual(parseMessageTarget('not-a-link', GUILD_ID, CHANNEL_ID), {
      ok: false,
      reason: 'invalid',
    });
  });
});

describe('panel customId, layout, and role diff', () => {
  it('builds and parses panel customIds', () => {
    for (const mode of ['toggle', 'add', 'unique'] as const) {
      const id = buildPanelCustomId(mode, ROLE_A);
      assert.equal(id, `roles:btn:${mode}:${ROLE_A}`);
      assert.deepEqual(parsePanelCustomId(id), { mode, roleId: ROLE_A });
    }
    assert.equal(parsePanelCustomId('other:btn:toggle:400000000000000001'), null);
    assert.equal(parsePanelCustomId('roles:btn:invalid:400000000000000001'), null);
    assert.equal(parsePanelCustomId('roles:btn:toggle:notanid'), null);
  });

  it('enforces max 25 buttons, rejects duplicates, chunks into rows of 5, removes, and rewrites mode', () => {
    let buttons: PanelButtonData[] = [];
    for (let i = 0; i < MAX_PANEL_BUTTONS; i++) {
      const roleId = `4000000000000000${String(i).padStart(2, '0')}`;
      const res = addPanelButton(buttons, {
        roleId,
        mode: 'toggle',
        label: `Role ${i}`,
        style: ButtonStyle.Secondary,
      });
      assert.equal(res.ok, true);
      if (res.ok) buttons = res.buttons;
    }

    // 26th rejected
    const overflow = addPanelButton(buttons, {
      roleId: '500000000000000099',
      mode: 'toggle',
      label: 'Overflow',
      style: ButtonStyle.Primary,
    });
    assert.deepEqual(overflow, { ok: false, reason: 'max-buttons' });

    // Duplicate rejected
    const dup = addPanelButton(buttons.slice(0, 3), {
      roleId: buttons[1]!.roleId,
      mode: 'toggle',
      label: 'Dup',
      style: ButtonStyle.Primary,
    });
    assert.deepEqual(dup, { ok: false, reason: 'duplicate-role' });

    // Chunk into 5 rows of 5
    const chunks = chunkPanelButtons(buttons);
    assert.equal(chunks.length, 5);
    assert.ok(chunks.every((row) => row.length === 5));

    // Build action rows and extract back
    const actionRows = buildPanelActionRows(buttons.slice(0, 7));
    assert.equal(actionRows.length, 2);
    const fakeComponents = actionRows.map((r) => ({
      components: r.components.map((b) => {
        const json = b.toJSON() as {
          type: number;
          custom_id?: string;
          label?: string;
          style?: number;
        };
        return {
          type: ComponentType.Button,
          customId: json.custom_id ?? null,
          label: json.label ?? null,
          style: json.style,
        };
      }),
    }));
    const extracted = extractPanelButtonsFromComponents(fakeComponents);
    assert.equal(extracted.length, 7);
    assert.equal(extracted[6]!.roleId, buttons[6]!.roleId);

    // Remove
    const removed = removePanelButton(extracted, buttons[2]!.roleId);
    assert.equal(removed.ok, true);
    if (removed.ok) {
      assert.equal(removed.buttons.length, 6);
      assert.equal(
        removed.buttons.some((b) => b.roleId === buttons[2]!.roleId),
        false,
      );
    }
    assert.deepEqual(removePanelButton(extracted, '999999999999999999'), {
      ok: false,
      reason: 'not-found',
    });

    // Mode rewrite
    const rewritten = rewritePanelButtonsMode(extracted, 'unique');
    assert.ok(rewritten.every((b) => b.mode === 'unique'));
  });

  it('computes toggle, add, and unique role diffs accurately', () => {
    const panelRoles = [ROLE_A, ROLE_B, ROLE_C];

    // Toggle
    assert.deepEqual(computePanelRoleDiff('toggle', ROLE_A, [], panelRoles), {
      action: 'add',
      toAdd: [ROLE_A],
      toRemove: [],
    });
    assert.deepEqual(computePanelRoleDiff('toggle', ROLE_A, [ROLE_A], panelRoles), {
      action: 'remove',
      toAdd: [],
      toRemove: [ROLE_A],
    });

    // Add
    assert.deepEqual(computePanelRoleDiff('add', ROLE_A, [], panelRoles), {
      action: 'add',
      toAdd: [ROLE_A],
      toRemove: [],
    });
    assert.deepEqual(computePanelRoleDiff('add', ROLE_A, [ROLE_A], panelRoles), {
      action: 'already-has',
      toAdd: [],
      toRemove: [],
    });

    // Unique: selecting new role removes other panel roles member has, keeps unrelated roles
    assert.deepEqual(
      computePanelRoleDiff('unique', ROLE_A, [ROLE_B, ROLE_C, '999999999999999999'], panelRoles),
      {
        action: 'add',
        toAdd: [ROLE_A],
        toRemove: [ROLE_B, ROLE_C],
      },
    );
    // Unique: clicking role already owned removes it
    assert.deepEqual(computePanelRoleDiff('unique', ROLE_A, [ROLE_A], panelRoles), {
      action: 'remove',
      toAdd: [],
      toRemove: [ROLE_A],
    });
  });
});

describe('bulk affected-member computation', () => {
  const members = [
    { id: '1', roleIds: [GUILD_ID, ROLE_A] },
    { id: '2', roleIds: [GUILD_ID, ROLE_A, ROLE_B] },
    { id: '3', roleIds: [GUILD_ID, ROLE_B] },
    { id: '4', roleIds: [GUILD_ID] },
  ];

  it('computes bulk-give with specific has role', () => {
    assert.deepEqual(computeBulkAffectedMemberIds(members, ROLE_A, ROLE_B, GUILD_ID, 'give'), [
      '1',
    ]);
  });

  it('computes bulk-give with @everyone as has role', () => {
    assert.deepEqual(computeBulkAffectedMemberIds(members, GUILD_ID, ROLE_B, GUILD_ID, 'give'), [
      '1',
      '4',
    ]);
  });

  it('computes bulk-take with specific has role', () => {
    assert.deepEqual(computeBulkAffectedMemberIds(members, ROLE_A, ROLE_B, GUILD_ID, 'take'), [
      '2',
    ]);
  });

  it('computes bulk-take with @everyone as has role', () => {
    assert.deepEqual(computeBulkAffectedMemberIds(members, GUILD_ID, ROLE_B, GUILD_ID, 'take'), [
      '2',
      '3',
    ]);
  });
});

describe('bulk rate-limit safety and progress', () => {
  const apiError = (status: number, code: number) =>
    Object.assign(new Error(`api ${status}/${code}`), { status, code });

  it('classifies API errors', () => {
    assert.equal(classifyBulkError(apiError(403, 50013)), 'fatal');
    assert.equal(classifyBulkError(apiError(403, 50001)), 'fatal');
    assert.equal(classifyBulkError(apiError(404, 10011)), 'fatal');
    assert.equal(classifyBulkError(apiError(401, 0)), 'fatal');
    assert.equal(classifyBulkError(apiError(404, 10007)), 'skip');
    assert.equal(classifyBulkError(apiError(500, 0)), 'member');
    assert.equal(classifyBulkError(new Error('network')), 'member');
    assert.equal(classifyBulkError('boom'), 'member');
  });

  it('estimates remaining time from the average so far', () => {
    assert.equal(estimateRemainingMs(1_000, 2, 100), null);
    assert.equal(estimateRemainingMs(10_000, 10, 100), 90_000);
    assert.equal(estimateRemainingMs(10_000, 100, 100), null);
  });

  it('formats estimates in each language', () => {
    assert.equal(formatEta('en', 30_000), 'less than a minute');
    assert.equal(formatEta('en', 5 * 60_000), 'about 5 min');
    assert.equal(formatEta('en', 150 * 60_000), 'about 2 h 30 min');
    assert.equal(formatEta('zh-TW', 5 * 60_000), '約 5 分鐘');
  });

  function runJob(memberIds: string[], addRole: (id: string) => Promise<void>) {
    const logger = { info() {}, warn() {}, error() {} };
    const manager = new BulkManager(logger as never);
    const calls: string[] = [];
    const replies: string[] = [];
    const members = new Map(
      memberIds.map((id) => [
        id,
        {
          id,
          roles: {
            cache: new Map<string, unknown>(),
            add: async () => {
              calls.push(id);
              await addRole(id);
            },
            remove: async () => {},
          },
        },
      ]),
    );
    const guild = {
      id: GUILD_ID,
      members: { cache: members, fetch: async () => null },
      channels: { fetch: async () => null },
    };
    const { jobId } = manager.createPendingJob({
      guildId: GUILD_ID,
      channelId: 'c1',
      invokerId: 'u1',
      invokerTag: 'user#0001',
      action: 'give',
      targetRoleId: ROLE_B,
      memberIds,
      locale: 'en',
      guildLocale: 'en',
    });
    const interaction = {
      customId: `${BULK_CONFIRM_PREFIX}${jobId}`,
      locale: 'en',
      user: { id: 'u1' },
      guild,
      update: async () => {},
      reply: async () => {},
      editReply: async (opts: { content: string }) => {
        replies.push(opts.content);
      },
    };
    return manager
      .handleButtonInteraction(interaction as never)
      .then(() => ({ calls, finalReply: replies.at(-1) ?? '' }));
  }

  const ids = Array.from({ length: 20 }, (_, i) => `m${i}`);

  it('stops at the first permission error', async () => {
    const { calls, finalReply } = await runJob(ids, async (id) => {
      if (id === 'm3') throw apiError(403, 50013);
    });
    assert.equal(calls.length, 4);
    assert.match(finalReply, /Stopped after 4\/20 members: the bot can no longer change/);
    assert.match(finalReply, /Succeeded: \*\*3\*\*/);
  });

  it(`stops after ${BULK_MAX_CONSECUTIVE_FAILURES} failures in a row`, async () => {
    const { calls, finalReply } = await runJob(ids, async (id) => {
      if (id !== 'm0') throw apiError(500, 0);
    });
    assert.equal(calls.length, 1 + BULK_MAX_CONSECUTIVE_FAILURES);
    assert.match(finalReply, new RegExp(`${BULK_MAX_CONSECUTIVE_FAILURES} changes in a row failed`));
  });

  it('counts members who left as skipped and finishes', async () => {
    const { calls, finalReply } = await runJob(ids, async (id) => {
      if (Number(id.slice(1)) % 2 === 0) throw apiError(404, 10007);
    });
    assert.equal(calls.length, 20);
    assert.match(finalReply, /finished — succeeded: \*\*10\*\*, skipped: \*\*10\*\*, failed: \*\*0\*\*/);
  });

  it('keeps going past isolated failures', async () => {
    const { calls, finalReply } = await runJob(ids, async (id) => {
      if (id === 'm5' || id === 'm9') throw apiError(500, 0);
    });
    assert.equal(calls.length, 20);
    assert.match(finalReply, /failed: \*\*2\*\*/);
  });
});

describe('store round trip and reaction data helpers', () => {
  it('persists panels and reaction mappings across cache clears, and backs up corrupt files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'roles-store-test-'));
    try {
      const store = new RolesStore(dir);
      await store.update(GUILD_ID, (data) => {
        data.panels[MESSAGE_ID] = 'unique';
        const r1 = addReactionEntry(data, MESSAGE_ID, CHANNEL_ID, {
          emojiKey: '⭐',
          emojiDisplay: '⭐',
          roleId: ROLE_A,
        });
        assert.deepEqual(r1, { ok: true });
        const dup = addReactionEntry(data, MESSAGE_ID, CHANNEL_ID, {
          emojiKey: '⭐',
          emojiDisplay: '⭐',
          roleId: ROLE_B,
        });
        assert.deepEqual(dup, { ok: false, reason: 'duplicate' });
      });

      store.clearCache();
      const loaded = await store.get(GUILD_ID);
      assert.equal(loaded.panels[MESSAGE_ID], 'unique');
      assert.deepEqual(findReactionEntry(loaded, MESSAGE_ID, '⭐'), {
        emojiKey: '⭐',
        emojiDisplay: '⭐',
        roleId: ROLE_A,
      });

      const listed = listReactionEntries(loaded, GUILD_ID);
      assert.equal(listed.length, 1);
      assert.equal(listed[0]!.link, buildMessageLink(GUILD_ID, CHANNEL_ID, MESSAGE_ID));

      const removed = removeReactionEntry(loaded, MESSAGE_ID, '⭐');
      assert.equal(removed.ok, true);
      assert.equal(loaded.reactions[MESSAGE_ID], undefined);

      // Delete cleanup
      addReactionEntry(loaded, MESSAGE_ID, CHANNEL_ID, {
        emojiKey: '🔥',
        emojiDisplay: '🔥',
        roleId: ROLE_B,
      });
      assert.equal(removeMessagesFromData(loaded, [MESSAGE_ID]), true);
      assert.equal(loaded.panels[MESSAGE_ID], undefined);
      assert.equal(loaded.reactions[MESSAGE_ID], undefined);

      // Corrupt file triggers backup + StoreCorruptError
      const guild2 = '900000000000000009';
      await store.save(guild2, { version: 1, panels: {}, reactions: {} });
      await writeFile(store.filePath(guild2), '{ invalid json', 'utf8');
      store.clearCache(guild2);

      await assert.rejects(() => store.get(guild2), StoreCorruptError);
      const files = await readdir(join(dir, 'plugin-data', 'roles'));
      assert.ok(files.some((f) => f.startsWith(`${guild2}.json.corrupt-`)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
