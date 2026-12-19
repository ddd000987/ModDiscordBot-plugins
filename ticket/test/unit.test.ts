import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits } from 'discord.js';

import { en, zhTW } from '../src/i18n.ts';
import { StoreCorruptError, TicketStore } from '../src/store.ts';
import {
  createDefaultGuildData,
  createDefaultSettings,
  normalizeGuildData,
  validateCustomId,
  validateHexColor,
  validateIdleHours,
  validateMaxOpen,
  validateWarnHours,
} from '../src/settings.ts';
import {
  chooseCategory,
  closedTicketName,
  formatTicketNumber,
  MAX_CHANNELS_PER_CATEGORY,
  openTicketName,
  transcriptFilename,
} from '../src/names.ts';
import { isStaff, resolveSupportRoles } from '../src/staff.ts';
import { checkUserTicketLimit } from '../src/open.ts';
import { escapeHtml, renderTranscriptHtml } from '../src/transcript.ts';
import { evaluateAutoClose, HOUR_MS } from '../src/autoclose.ts';
import { buildPanelPayload, buildWelcomePayload } from '../src/panel.ts';
import { buildSettingsView, handleSettingsInteraction } from '../src/settings-menu.ts';
import { GuildMutex } from '../src/mutex.ts';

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

describe('store defaults, migration, and atomic write', () => {
  it('fills missing/unknown fields with defaults on load and writes atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-store-'));
    try {
      const store = new TicketStore(root);
      const guildId = '123456789';

      // Initial load creates defaults
      const fresh = await store.get(guildId);
      assert.equal(fresh.version, 1);
      assert.equal(fresh.counter, 0);
      assert.equal(fresh.settings.mode, 'channel');
      assert.equal(fresh.settings.maxOpenPerUser, 1);
      assert.equal(fresh.settings.autoCloseIdleHours, 48);
      assert.equal(fresh.settings.autoCloseWarnHours, 12);
      assert.equal(fresh.settings.formQuestions.length, 2);

      // Save and ensure no stray .tmp files remain
      fresh.counter = 7;
      fresh.settings.mode = 'thread';
      await store.save(guildId, fresh);

      const dir = join(root, 'plugin-data', 'ticket');
      const files = await readdir(dir);
      assert.deepEqual(files, [`${guildId}.json`]);

      // Reload from disk in a new store instance
      const store2 = new TicketStore(root);
      const reloaded = await store2.get(guildId);
      assert.equal(reloaded.counter, 7);
      assert.equal(reloaded.settings.mode, 'thread');

      // Partial/legacy JSON migration fills missing fields safely
      const partialGuild = '999';
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, `${partialGuild}.json`),
        JSON.stringify({
          counter: 3,
          settings: {
            mode: 'invalid-mode',
            maxOpenPerUser: 99,
            autoCloseIdleHours: 24,
            autoCloseWarnHours: 40, // exceeds idle -> clamped/defaulted
            panel: { color: 'not-a-hex' },
          },
          tickets: {
            ch1: { number: 3, openerId: 'u1' },
            bad: { number: -1 },
          },
        }),
        'utf8',
      );

      const migrated = await store2.get(partialGuild);
      assert.equal(migrated.version, 1);
      assert.equal(migrated.counter, 3);
      assert.equal(migrated.settings.mode, 'channel');
      assert.equal(migrated.settings.maxOpenPerUser, 1);
      assert.equal(migrated.settings.autoCloseIdleHours, 24);
      assert.equal(migrated.settings.autoCloseWarnHours, 12);
      assert.equal(migrated.settings.panel.color, '#5865F2');
      assert.ok(migrated.tickets.ch1);
      assert.equal(migrated.tickets.ch1.status, 'open');
      assert.equal(migrated.tickets.bad, undefined);

      // Verify normalizeGuildData on null/garbage
      const fromNull = normalizeGuildData(null);
      assert.equal(fromNull.version, 1);
      assert.equal(fromNull.counter, 0);

      // Verify written JSON is valid
      const raw = await readFile(join(dir, `${guildId}.json`), 'utf8');
      assert.equal(JSON.parse(raw).counter, 7);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('backs up corrupt guild JSON, does not cache defaults, and throws StoreCorruptError', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-store-corrupt-'));
    try {
      const warnings: string[] = [];
      const errors: string[] = [];
      const store = new TicketStore(root, {
        warn: (msg) => warnings.push(msg),
        error: (msg) => errors.push(msg),
      });

      const guildId = 'corrupt-guild';
      const dir = join(root, 'plugin-data', 'ticket');
      const filePath = join(dir, `${guildId}.json`);
      const corruptPayload = '{ "counter": 42, "broken": ';
      await mkdir(dir, { recursive: true });
      await writeFile(filePath, corruptPayload, 'utf8');

      let caught: unknown;
      await assert.rejects(
        () => store.get(guildId),
        (err: unknown) => {
          caught = err;
          return err instanceof StoreCorruptError && err.guildId === guildId;
        },
      );

      assert.ok(caught instanceof StoreCorruptError);
      assert.ok(caught.backupPath);
      assert.match(caught.backupPath, /\.json\.corrupt-\d+$/);
      assert.equal(await readFile(caught.backupPath, 'utf8'), corruptPayload);
      assert.equal(await readFile(filePath, 'utf8'), corruptPayload);
      assert.equal(errors.length, 1);

      // Nothing was cached: save() without explicit data must not overwrite the file
      await store.save(guildId);
      assert.equal(await readFile(filePath, 'utf8'), corruptPayload);

      // Backup file is ignored by listGuildIds
      const ids = await store.listGuildIds();
      assert.deepEqual(ids, [guildId]);

      // Missing guild (ENOENT) still returns defaults
      const fresh = await store.get('missing-guild');
      assert.equal(fresh.counter, 0);
      assert.equal(warnings.length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('ticket naming and counter', () => {
  it('formats 4-digit numbers and grows past 9999', () => {
    assert.equal(formatTicketNumber(1), '0001');
    assert.equal(formatTicketNumber(42), '0042');
    assert.equal(formatTicketNumber(9999), '9999');
    assert.equal(formatTicketNumber(10000), '10000');
    assert.equal(openTicketName(1), 'ticket-0001');
    assert.equal(closedTicketName(1), 'closed-0001');
    assert.equal(openTicketName(12345), 'ticket-12345');
    assert.equal(closedTicketName(12345), 'closed-12345');
    assert.equal(transcriptFilename(1), 'transcript-ticket-0001.html');
  });
});

describe('category overflow choice', () => {
  it('uses preferred category when it exists and is not full', () => {
    const choice = chooseCategory(
      [{ id: 'c1', name: 'Support', childCount: 10 }],
      'c1',
    );
    assert.deepEqual(choice, {
      kind: 'existing',
      id: 'c1',
      name: 'Support',
      saveAsDefault: false,
    });
  });

  it('creates or reuses "Tickets" when preferred is missing/deleted', () => {
    const createNew = chooseCategory([], null);
    assert.deepEqual(createNew, {
      kind: 'create',
      name: 'Tickets',
      saveAsDefault: true,
    });

    const reuse = chooseCategory(
      [{ id: 'c1', name: 'Tickets', childCount: 5 }],
      'deleted-id',
    );
    assert.deepEqual(reuse, {
      kind: 'existing',
      id: 'c1',
      name: 'Tickets',
      saveAsDefault: true,
    });
  });

  it('overflows to "<name> 2", "<name> 3" when categories hit 50 channels', () => {
    const choice2 = chooseCategory(
      [{ id: 'c1', name: 'Tickets', childCount: MAX_CHANNELS_PER_CATEGORY }],
      'c1',
    );
    assert.deepEqual(choice2, {
      kind: 'create',
      name: 'Tickets 2',
      saveAsDefault: false,
    });

    const choice3 = chooseCategory(
      [
        { id: 'c1', name: 'Tickets', childCount: MAX_CHANNELS_PER_CATEGORY },
        { id: 'c2', name: 'Tickets 2', childCount: MAX_CHANNELS_PER_CATEGORY },
        { id: 'c3', name: 'Tickets 3', childCount: 12 },
      ],
      'c1',
    );
    assert.deepEqual(choice3, {
      kind: 'existing',
      id: 'c3',
      name: 'Tickets 3',
      saveAsDefault: false,
    });
  });
});

describe('staff check', () => {
  it('recognizes ManageChannels, per-type support roles, and global fallback', () => {
    const settings = createDefaultSettings();
    settings.supportRoleIds = ['r-global'];
    settings.types = [
      {
        id: 't1',
        label: 'Billing',
        emoji: null,
        description: null,
        supportRoleIds: ['r-billing'],
        categoryId: null,
      },
      {
        id: 't2',
        label: 'General',
        emoji: null,
        description: null,
        supportRoleIds: [],
        categoryId: null,
      },
    ];

    assert.deepEqual(resolveSupportRoles(settings, 't1'), ['r-billing']);
    assert.deepEqual(resolveSupportRoles(settings, 't2'), ['r-global']);
    assert.deepEqual(resolveSupportRoles(settings, null), ['r-global']);

    const admin = {
      permissions: { has: (p: bigint) => p === PermissionFlagsBits.ManageChannels },
      roles: [] as string[],
    };
    const globalStaff = { permissions: { has: () => false }, roles: ['r-global'] };
    const billingStaff = { permissions: { has: () => false }, roles: ['r-billing'] };
    const regularUser = { permissions: { has: () => false }, roles: ['r-member'] };

    assert.equal(isStaff(admin, settings, 't1'), true);
    assert.equal(isStaff(billingStaff, settings, 't1'), true);
    assert.equal(isStaff(globalStaff, settings, 't1'), false); // overridden by t1
    assert.equal(isStaff(globalStaff, settings, 't2'), true); // fallback to global
    assert.equal(isStaff(regularUser, settings, 't2'), false);
  });
});

describe('per-user open ticket limit', () => {
  it('counts only open tickets and respects maxOpenPerUser', () => {
    const data = createDefaultGuildData();
    data.settings.maxOpenPerUser = 2;
    data.tickets = {
      ch1: {
        number: 1,
        openerId: 'u1',
        typeId: null,
        status: 'open',
        claimedBy: null,
        createdAt: 1,
        closedAt: null,
        closedBy: null,
        lastActivityAt: 1,
        warnedAt: null,
        formAnswers: [],
        welcomeMessageId: null,
        mode: 'channel',
      },
      ch2: {
        number: 2,
        openerId: 'u1',
        typeId: null,
        status: 'closed',
        claimedBy: null,
        createdAt: 2,
        closedAt: 3,
        closedBy: 'staff1',
        lastActivityAt: 2,
        warnedAt: null,
        formAnswers: [],
        welcomeMessageId: null,
        mode: 'channel',
      },
    };

    assert.deepEqual(checkUserTicketLimit(data, 'u1'), { allowed: true });

    data.tickets.ch3 = { ...data.tickets.ch1, number: 3, status: 'open' };
    const blocked = checkUserTicketLimit(data, 'u1');
    assert.equal(blocked.allowed, false);
    if (!blocked.allowed) {
      assert.equal(blocked.max, 2);
      assert.deepEqual(blocked.existingChannelIds.sort(), ['ch1', 'ch3']);
    }
  });
});

describe('settings validation', () => {
  it('validates hex colour, ranges, and customId length', () => {
    assert.equal(validateHexColor('#5865f2'), '#5865F2');
    assert.equal(validateHexColor('00ffaa'), '#00FFAA');
    assert.equal(validateHexColor('#fff'), null);
    assert.equal(validateHexColor('zzzzzz'), null);

    assert.equal(validateMaxOpen('1'), 1);
    assert.equal(validateMaxOpen('10'), 10);
    assert.equal(validateMaxOpen('0'), null);
    assert.equal(validateMaxOpen('11'), null);
    assert.equal(validateMaxOpen('1.5'), null);

    assert.equal(validateIdleHours('1'), 1);
    assert.equal(validateIdleHours('720'), 720);
    assert.equal(validateIdleHours('0'), null);
    assert.equal(validateIdleHours('721'), null);

    assert.equal(validateWarnHours('0', 48), 0);
    assert.equal(validateWarnHours('48', 48), 48);
    assert.equal(validateWarnHours('49', 48), null);
    assert.equal(validateWarnHours('-1', 48), null);

    assert.equal(validateCustomId('ticket:open'), true);
    assert.equal(validateCustomId('a'.repeat(100)), true);
    assert.equal(validateCustomId('a'.repeat(101)), false);
    assert.equal(validateCustomId(''), false);

    // Panel customIds stay <= 100 chars even with max-length type IDs
    const settings = createDefaultSettings();
    settings.types = [
      {
        id: 't'.repeat(32),
        label: 'Test',
        emoji: null,
        description: null,
        supportRoleIds: [],
        categoryId: null,
      },
    ];
    const panel = buildPanelPayload(settings, 'en');
    const json = panel.components[0].toJSON() as { components: Array<{ custom_id?: string }> };
    assert.ok(json.components[0].custom_id);
    assert.equal(validateCustomId(json.components[0].custom_id), true);
  });
});

describe('transcript HTML escaping', () => {
  it('escapes HTML special characters and blocks javascript: URLs', () => {
    assert.equal(escapeHtml(`<script>"&'</script>`), '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;');

    const html = renderTranscriptHtml(
      {
        guildName: 'Guild <A&B>',
        channelName: 'ticket-0001',
        ticketNumber: 1,
        openerLabel: '<b>opener</b>',
        typeLabel: '"Billing"',
        openedAt: 1_700_000_000_000,
        closedAt: 1_700_003_600_000,
        closedByLabel: 'staff<1>',
        claimedByLabel: 'None',
      },
      [
        {
          id: 'm1',
          authorTag: '<img src=x onerror=alert(1)>',
          authorBot: false,
          createdTimestamp: 1_700_000_100_000,
          content: 'Hello <script>alert(1)</script>',
          attachments: [
            { name: 'evil"name.txt', url: 'javascript:alert(1)' },
            { name: 'ok.png', url: 'https://cdn.example.com/a.png?x=1&y=2' },
          ],
          embeds: [{ title: '<b>Embed</b>', description: 'Line 1\n<script>' }],
        },
      ],
    );

    assert.equal(html.includes('<script>alert(1)</script>'), false);
    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('javascript:alert(1)'), false);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('https://cdn.example.com/a.png?x=1&amp;y=2'));
    assert.ok(html.includes('Guild &lt;A&amp;B&gt;'));
  });
});

describe('auto-close decision', () => {
  it('returns none, warn, or close based on timestamps and settings', () => {
    const base = 1_700_000_000_000;
    const settings = {
      autoCloseEnabled: true,
      autoCloseIdleHours: 48,
      autoCloseWarnHours: 12,
    };

    // Too early -> none
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'open', lastActivityAt: base, warnedAt: null },
        settings,
        base + 30 * HOUR_MS,
      ),
      { action: 'none' },
    );

    // At 36h (12h remaining) -> warn
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'open', lastActivityAt: base, warnedAt: null },
        settings,
        base + 36 * HOUR_MS,
      ),
      { action: 'warn', remainingHours: 12 },
    );

    // Already warned in this idle period -> none
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'open', lastActivityAt: base, warnedAt: base + 36 * HOUR_MS },
        settings,
        base + 40 * HOUR_MS,
      ),
      { action: 'none' },
    );

    // At 48h -> close
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'open', lastActivityAt: base, warnedAt: base + 36 * HOUR_MS },
        settings,
        base + 48 * HOUR_MS,
      ),
      { action: 'close' },
    );

    // Disabled -> none
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'open', lastActivityAt: base, warnedAt: null },
        { ...settings, autoCloseEnabled: false },
        base + 100 * HOUR_MS,
      ),
      { action: 'none' },
    );

    // Already closed -> none
    assert.deepEqual(
      evaluateAutoClose(
        { status: 'closed', lastActivityAt: base, warnedAt: null },
        settings,
        base + 100 * HOUR_MS,
      ),
      { action: 'none' },
    );
  });
});

describe('embed limits, allowedMentions, and settings interaction order', () => {
  it('clamps over-long panel and welcome fields and restricts allowedMentions', () => {
    const normalized = normalizeGuildData({
      settings: {
        panel: {
          title: 'T'.repeat(500),
          description: 'D'.repeat(5000),
          buttonLabel: 'B'.repeat(200),
          buttonEmoji: 'E'.repeat(200),
          welcomeMessage: 'W'.repeat(4500),
        },
      },
    });
    assert.equal(normalized.settings.panel.title?.length, 256);
    assert.equal(normalized.settings.panel.description?.length, 4096);
    assert.equal(normalized.settings.panel.buttonLabel?.length, 80);
    assert.equal(normalized.settings.panel.buttonEmoji?.length, 64);
    assert.equal(normalized.settings.panel.welcomeMessage?.length, 4000);

    const settings = createDefaultSettings();
    settings.supportRoleIds = ['role-1'];
    settings.panel.title = 'X'.repeat(400);
    settings.panel.description = 'Y'.repeat(5000);
    settings.panel.welcomeMessage = `${'Z'.repeat(4090)} {user} {number}`;

    const panel = buildPanelPayload(settings, 'en');
    const panelJson = panel.embeds[0].toJSON();
    assert.equal(panelJson.title?.length, 256);
    assert.equal(panelJson.description?.length, 4096);

    const welcome = buildWelcomePayload(
      {
        number: 1,
        openerId: 'u-1',
        typeId: null,
        status: 'open',
        claimedBy: null,
        createdAt: 1,
        closedAt: null,
        closedBy: null,
        lastActivityAt: 1,
        warnedAt: null,
        formAnswers: [],
        welcomeMessageId: null,
        mode: 'channel',
      },
      settings,
      'en',
    );
    assert.equal(welcome.embeds[0].toJSON().description?.length, 4096);
    assert.deepEqual(welcome.allowedMentions, {
      users: ['u-1'],
      roles: ['role-1'],
    });

    const view = buildSettingsView('panel', settings, 'en');
    for (const field of view.embeds[0].toJSON().fields ?? []) {
      assert.ok(field.value.length <= 1024, `field ${field.name} exceeds 1024 chars`);
    }
  });

  it('acknowledges settings update before refreshing panel and filters @everyone role', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ticket-settings-order-'));
    try {
      const store = new TicketStore(root);
      const mutex = new GuildMutex();
      await store.update('g-1', (d) => {
        d.settings.panelChannelId = 'ch-panel';
        d.settings.panelMessageId = 'msg-panel';
      });

      const order: string[] = [];
      const fakeGuild = {
        id: 'g-1',
        preferredLocale: 'en-US',
        roles: { everyone: { id: 'g-1' } },
        channels: {
          async fetch() {
            order.push('refreshPanel');
            return null;
          },
        },
      };
      const adminMember = {
        permissions: { has: (p: bigint) => p === PermissionFlagsBits.ManageGuild },
      };

      const styleInteraction = {
        customId: 'ticket:cfg:panel:style:select',
        locale: 'en-US',
        guildId: 'g-1',
        guild: fakeGuild,
        member: adminMember,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        async update() {
          order.push('interaction.update');
        },
      };

      await handleSettingsInteraction(styleInteraction as never, { store, mutex });
      assert.deepEqual(order, ['interaction.update', 'refreshPanel']);

      const roleInteraction = {
        customId: 'ticket:cfg:roles:select',
        locale: 'en-US',
        guildId: 'g-1',
        guild: fakeGuild,
        member: adminMember,
        values: ['g-1', 'role-staff'],
        isButton: () => false,
        isStringSelectMenu: () => false,
        isRoleSelectMenu: () => true,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        async update() {},
      };

      await handleSettingsInteraction(roleInteraction as never, { store, mutex });
      assert.deepEqual((await store.get('g-1')).settings.supportRoleIds, ['role-staff']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
