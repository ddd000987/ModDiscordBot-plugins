import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EmbedBuilder } from 'discord.js';

import { en, zhTW } from '../src/i18n.ts';
import {
  createDefaultSettings,
  MAX_MESSAGE_LENGTH,
  normalizeSettings,
} from '../src/settings.ts';
import { MemberLogStore, StoreCorruptError } from '../src/store.ts';
import {
  buildJoinPayload,
  buildLeavePayload,
  buildStatusEmbed,
  formatRoleMentions,
  isNewAccount,
  JOIN_EMBED_COLOR,
  LEAVE_EMBED_COLOR,
  MAX_EMBED_DESCRIPTION_LENGTH,
  MAX_ROLES_FIELD_LENGTH,
  MAX_TEXT_CONTENT_LENGTH,
  NEW_ACCOUNT_THRESHOLD_MS,
  renderTemplate,
  type JoinMemberData,
  type LeaveMemberData,
} from '../src/render.ts';

describe('i18n locale parity', () => {
  it('en and zh-TW have identical key sets and non-empty values', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zhTW).sort();
    assert.deepEqual(enKeys, zhKeys);
    for (const key of enKeys) {
      assert.ok((en as Record<string, string>)[key].trim().length > 0, `Empty en key: ${key}`);
      assert.ok((zhTW as Record<string, string>)[key].trim().length > 0, `Empty zh-TW key: ${key}`);
    }
  });
});

describe('renderTemplate', () => {
  it('replaces all known placeholders and leaves unknown ones as is', () => {
    const result = renderTemplate(
      'Hi {mention} ({user} / {tag}) in {server} #{count}! Unknown: {foo} {bar_1}',
      {
        userId: '123456',
        displayName: 'Alice',
        username: 'alice_dev',
        serverName: 'Test Guild',
        memberCount: 42,
      },
    );
    assert.equal(
      result,
      'Hi <@123456> (Alice / alice_dev) in Test Guild #42! Unknown: {foo} {bar_1}',
    );
  });

  it('falls back to username when displayName is empty and does not double-substitute', () => {
    const result = renderTemplate('{user} joined {server}', {
      userId: '1',
      displayName: '',
      username: '{server}',
      serverName: 'MyServer',
      memberCount: 10,
    });
    assert.equal(result, '{server} joined MyServer');
  });
});

describe('isNewAccount', () => {
  const now = 1_700_000_000_000;

  it('returns true when account age is strictly less than 7 days', () => {
    assert.equal(isNewAccount(now - NEW_ACCOUNT_THRESHOLD_MS + 1, now), true);
    assert.equal(isNewAccount(now - 60_000, now), true);
  });

  it('returns false at exactly 7 days or older', () => {
    assert.equal(isNewAccount(now - NEW_ACCOUNT_THRESHOLD_MS, now), false);
    assert.equal(isNewAccount(now - NEW_ACCOUNT_THRESHOLD_MS - 1, now), false);
  });
});

describe('normalizeSettings', () => {
  it('returns defaults for non-object or corrupt inputs', () => {
    assert.deepEqual(normalizeSettings(null), createDefaultSettings());
    assert.deepEqual(normalizeSettings(undefined), createDefaultSettings());
    assert.deepEqual(normalizeSettings('bad'), createDefaultSettings());
    assert.deepEqual(normalizeSettings([]), createDefaultSettings());
  });

  it('normalizes invalid fields, clamps long messages, and disables events missing channelId', () => {
    const longMsg = 'a'.repeat(MAX_MESSAGE_LENGTH + 250);
    const normalized = normalizeSettings({
      style: 'invalid-style',
      join: {
        enabled: true,
        channelId: '  111222  ',
        message: longMsg,
      },
      leave: {
        enabled: true,
        channelId: '   ',
        message: '   ',
      },
    });

    assert.equal(normalized.style, 'embed');
    assert.equal(normalized.join.enabled, true);
    assert.equal(normalized.join.channelId, '111222');
    assert.equal(normalized.join.message?.length, MAX_MESSAGE_LENGTH);

    assert.equal(normalized.leave.enabled, false);
    assert.equal(normalized.leave.channelId, null);
    assert.equal(normalized.leave.message, null);
  });

  it('preserves valid text style and settings', () => {
    const normalized = normalizeSettings({
      style: 'text',
      join: { enabled: false, channelId: '100', message: 'Welcome {user}' },
      leave: { enabled: true, channelId: '200', message: null },
    });

    assert.equal(normalized.style, 'text');
    assert.equal(normalized.join.enabled, false);
    assert.equal(normalized.join.channelId, '100');
    assert.equal(normalized.join.message, 'Welcome {user}');
    assert.equal(normalized.leave.enabled, true);
    assert.equal(normalized.leave.channelId, '200');
    assert.equal(normalized.leave.message, null);
  });
});

describe('buildJoinPayload', () => {
  const now = 1_700_000_000_000;
  const baseMember: JoinMemberData = {
    userId: '555000',
    username: 'bob',
    displayName: 'Bob Display',
    avatarUrl: 'https://cdn.example.com/bob.png',
    createdTimestamp: now - 30 * 24 * 60 * 60 * 1000,
    guildName: 'Cool Server',
    memberCount: 128,
  };

  it('builds embed payload with default en template, fields, and restricted allowedMentions', () => {
    const payload = buildJoinPayload(baseMember, 'embed', null, 'en-US', now);
    assert.deepEqual(payload.allowedMentions, { parse: [], users: ['555000'] });
    assert.equal(payload.content, undefined);
    assert.equal(payload.embeds?.length, 1);

    const embed = (payload.embeds![0] as EmbedBuilder).toJSON();
    assert.equal(embed.color, JOIN_EMBED_COLOR);
    assert.equal(embed.author?.name, 'bob');
    assert.equal(embed.author?.icon_url, 'https://cdn.example.com/bob.png');
    assert.equal(embed.thumbnail?.url, 'https://cdn.example.com/bob.png');
    assert.equal(
      embed.description,
      'Welcome <@555000> to **Cool Server**! You are member #128.',
    );
    assert.equal(embed.footer?.text, 'Members: 128');
    assert.ok(embed.timestamp);

    const createdUnix = Math.floor(baseMember.createdTimestamp / 1000);
    assert.equal(embed.fields?.length, 2);
    assert.equal(embed.fields?.[0].value, '555000');
    assert.equal(embed.fields?.[1].value, `<t:${createdUnix}:F> (<t:${createdUnix}:R>)`);
  });

  it('adds new account field in embed style and warning line in text style when < 7 days', () => {
    const youngMember: JoinMemberData = {
      ...baseMember,
      createdTimestamp: now - 2 * 24 * 60 * 60 * 1000,
    };

    const embedPayload = buildJoinPayload(youngMember, 'embed', null, 'zh-TW', now);
    const embed = (embedPayload.embeds![0] as EmbedBuilder).toJSON();
    assert.equal(
      embed.description,
      '歡迎 <@555000> 加入 **Cool Server**！你是第 128 位成員。',
    );
    assert.equal(embed.fields?.length, 3);
    assert.equal(embed.fields?.[2].name, '⚠️ 新帳號');
    assert.deepEqual(embedPayload.allowedMentions, { parse: [], users: ['555000'] });

    const textPayload = buildJoinPayload(youngMember, 'text', 'Hello {mention}!', 'en', now);
    assert.equal(textPayload.embeds, undefined);
    assert.equal(
      textPayload.content,
      'Hello <@555000>!\n⚠️ New account (created less than 7 days ago)',
    );
    assert.deepEqual(textPayload.allowedMentions, { parse: [], users: ['555000'] });
  });

  it('omits new account warning in text style for older accounts', () => {
    const textPayload = buildJoinPayload(baseMember, 'text', 'Hello {user}', 'en', now);
    assert.equal(textPayload.content, 'Hello Bob Display');
    assert.deepEqual(textPayload.allowedMentions, { parse: [], users: ['555000'] });
  });

  it('clamps expanded text content to 2000 chars and embed description to 4096 chars', () => {
    const longServer = 'S'.repeat(100);
    const repeatedTemplate = '{server} '.repeat(60); // 540 chars -> expands to > 6000 chars
    const youngLongMember: JoinMemberData = {
      ...baseMember,
      guildName: longServer,
      createdTimestamp: now - 60_000,
    };

    const joinText = buildJoinPayload(youngLongMember, 'text', repeatedTemplate, 'en', now);
    assert.ok(joinText.content);
    assert.ok(joinText.content.length <= MAX_TEXT_CONTENT_LENGTH);
    assert.ok(joinText.content.endsWith('⚠️ New account (created less than 7 days ago)'));

    const joinEmbed = buildJoinPayload(youngLongMember, 'embed', repeatedTemplate, 'en', now);
    const joinDesc = (joinEmbed.embeds![0] as EmbedBuilder).toJSON().description!;
    assert.ok(joinDesc.length <= MAX_EMBED_DESCRIPTION_LENGTH);

    const leaveText = buildLeavePayload(
      {
        userId: '777111',
        username: 'carol',
        displayName: 'Carol',
        avatarUrl: null,
        joinedTimestamp: null,
        roleIds: null,
        guildName: longServer,
        memberCount: 10,
      },
      'text',
      repeatedTemplate,
      'en',
      now,
    );
    assert.ok(leaveText.content);
    assert.ok(leaveText.content.length <= MAX_TEXT_CONTENT_LENGTH);

    const leaveEmbed = buildLeavePayload(
      {
        userId: '777111',
        username: 'carol',
        displayName: 'Carol',
        avatarUrl: null,
        joinedTimestamp: null,
        roleIds: null,
        guildName: longServer,
        memberCount: 10,
      },
      'embed',
      repeatedTemplate,
      'en',
      now,
    );
    const leaveDesc = (leaveEmbed.embeds![0] as EmbedBuilder).toJSON().description!;
    assert.ok(leaveDesc.length <= MAX_EMBED_DESCRIPTION_LENGTH);
  });
});

describe('buildLeavePayload and formatRoleMentions', () => {
  const now = 1_700_000_000_000;
  const baseLeave: LeaveMemberData = {
    userId: '777111',
    username: 'carol',
    displayName: 'Carol',
    avatarUrl: 'https://cdn.example.com/carol.png',
    joinedTimestamp: now - 10 * 24 * 60 * 60 * 1000,
    roleIds: ['10', '20'],
    guildName: 'Cool Server',
    memberCount: 127,
  };

  it('builds embed payload with joined timestamp, roles, and empty allowedMentions', () => {
    const payload = buildLeavePayload(baseLeave, 'embed', null, 'en', now);
    assert.deepEqual(payload.allowedMentions, { parse: [] });
    assert.equal(payload.content, undefined);

    const embed = (payload.embeds![0] as EmbedBuilder).toJSON();
    assert.equal(embed.color, LEAVE_EMBED_COLOR);
    assert.equal(embed.description, '**Carol** has left the server.');
    assert.equal(embed.fields?.length, 3);
    assert.equal(embed.fields?.[0].value, '777111');
    const joinedUnix = Math.floor(baseLeave.joinedTimestamp! / 1000);
    assert.equal(embed.fields?.[1].value, `<t:${joinedUnix}:R>`);
    assert.equal(embed.fields?.[2].value, '<@&10> <@&20>');
  });

  it('omits joinedAt and roles fields when unknown (partial member)', () => {
    const partialLeave: LeaveMemberData = {
      ...baseLeave,
      joinedTimestamp: null,
      roleIds: null,
    };
    const payload = buildLeavePayload(partialLeave, 'embed', null, 'zh-TW', now);
    const embed = (payload.embeds![0] as EmbedBuilder).toJSON();
    assert.equal(embed.description, '**Carol** 離開了伺服器。');
    assert.equal(embed.fields?.length, 1);
    assert.equal(embed.fields?.[0].value, '777111');
  });

  it('truncates long role lists cleanly within 1024 chars', () => {
    const manyRoles = Array.from({ length: 120 }, (_, i) => `1000000000000000${String(i).padStart(3, '0')}`);
    const formatted = formatRoleMentions(manyRoles);
    assert.ok(formatted !== null);
    assert.ok(formatted.length <= MAX_ROLES_FIELD_LENGTH);
    assert.match(formatted, /… \(\+\d+\)$/);

    const payload = buildLeavePayload({ ...baseLeave, roleIds: manyRoles }, 'embed', null, 'en', now);
    const embed = (payload.embeds![0] as EmbedBuilder).toJSON();
    const rolesField = embed.fields?.find((f) => f.name === 'Roles');
    assert.ok(rolesField);
    assert.ok(rolesField.value.length <= MAX_ROLES_FIELD_LENGTH);
  });

  it('builds text leave payload with no mentions parsed', () => {
    const payload = buildLeavePayload(baseLeave, 'text', 'Bye {mention} @everyone', 'en', now);
    assert.equal(payload.content, 'Bye <@777111> @everyone');
    assert.equal(payload.embeds, undefined);
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  });

  it('builds status embed cleanly', () => {
    const embed = buildStatusEmbed(createDefaultSettings(), 'en').toJSON();
    assert.equal(embed.title, 'Member Log Settings');
    assert.equal(embed.fields?.length, 3);
  });
});

describe('MemberLogStore', () => {
  it('round-trips settings atomically and normalizes partial JSON on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'member-log-store-'));
    try {
      const store = new MemberLogStore(root);
      const guildId = '987654321';

      const fresh = await store.get(guildId);
      assert.deepEqual(fresh, createDefaultSettings());

      await store.update(guildId, (s) => {
        s.style = 'text';
        s.join.enabled = true;
        s.join.channelId = '111';
        s.join.message = 'Hi {mention}';
      });

      const dir = join(root, 'plugin-data', 'member-log');
      const files = await readdir(dir);
      assert.deepEqual(files, [`${guildId}.json`]);

      const store2 = new MemberLogStore(root);
      const reloaded = await store2.get(guildId);
      assert.equal(reloaded.style, 'text');
      assert.equal(reloaded.join.enabled, true);
      assert.equal(reloaded.join.channelId, '111');
      assert.equal(reloaded.join.message, 'Hi {mention}');
      assert.equal(reloaded.leave.enabled, false);

      const raw = await readFile(join(dir, `${guildId}.json`), 'utf8');
      assert.equal(JSON.parse(raw).style, 'text');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('backs up corrupt JSON once and throws StoreCorruptError', async () => {
    const root = await mkdtemp(join(tmpdir(), 'member-log-corrupt-'));
    try {
      const errors: string[] = [];
      const store = new MemberLogStore(root, {
        warn() {},
        error(msg) {
          errors.push(msg);
        },
      });

      const guildId = 'corrupt-1';
      const dir = join(root, 'plugin-data', 'member-log');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${guildId}.json`), '{ broken json', 'utf8');

      await assert.rejects(
        () => store.get(guildId),
        (err: unknown) => err instanceof StoreCorruptError && err.guildId === guildId,
      );

      // Second read throws again without creating a second backup
      await assert.rejects(
        () => store.get(guildId),
        (err: unknown) => err instanceof StoreCorruptError && err.guildId === guildId,
      );

      const files = await readdir(dir);
      const backups = files.filter((f) => f.includes('.corrupt-'));
      assert.equal(backups.length, 1);
      assert.equal(errors.length, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
