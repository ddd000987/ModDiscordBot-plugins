import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { resampleTo48kStereoS16le, TARGET_SAMPLE_RATE } from '../src/audio.ts';
import { DEFAULT_TTS_CONFIG, resolveTtsConfig } from '../src/config.ts';
import { en, zhTW } from '../src/i18n.ts';
import {
  cleanText,
  detectLang,
  prepareSpeech,
  resolveLang,
  splitChunks,
  truncateText,
} from '../src/text.ts';
import { VoiceJoinError, VoiceManager } from '../src/voice.ts';

describe('tts i18n locale parity', () => {
  it('en and zh-TW have identical key sets and non-empty values', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zhTW).sort();
    assert.deepEqual(enKeys, zhKeys);
    for (const key of enKeys) {
      assert.ok(en[key as keyof typeof en].trim().length > 0, `en.${key} must not be empty`);
      assert.ok(zhTW[key as keyof typeof zhTW].trim().length > 0, `zh-TW.${key} must not be empty`);
    }
  });
});

describe('tts config defaults', () => {
  it('returns default values when config is missing or empty', () => {
    assert.deepEqual(resolveTtsConfig(), DEFAULT_TTS_CONFIG);
    assert.deepEqual(resolveTtsConfig({}), DEFAULT_TTS_CONFIG);
    assert.deepEqual(resolveTtsConfig(null), DEFAULT_TTS_CONFIG);
  });

  it('clamps numeric values and rejects invalid types', () => {
    const resolved = resolveTtsConfig({
      autoLeaveSeconds: 9999,
      maxChars: 0,
      language: 'fr',
      includeSpeakerName: 'yes',
      ignoreBots: false,
      ignoreAttachments: false,
      stripUrls: false,
      maxRepeatedChars: -5,
    });

    assert.equal(resolved.autoLeaveSeconds, 3600);
    assert.equal(resolved.maxChars, 1);
    assert.equal(resolved.language, 'auto');
    assert.equal(resolved.includeSpeakerName, true);
    assert.equal(resolved.ignoreBots, false);
    assert.equal(resolved.ignoreAttachments, false);
    assert.equal(resolved.stripUrls, false);
    assert.equal(resolved.maxRepeatedChars, 0);
  });
});

describe('tts language detection', () => {
  it('detects Traditional Chinese vs English', () => {
    assert.equal(detectLang('你好世界'), 'zh-TW');
    assert.equal(detectLang('hello 中文 mixed'), 'zh-TW');
    assert.equal(detectLang('Hello world 123!'), 'en');
  });

  it('respects explicit language override', () => {
    assert.equal(resolveLang('Hello', 'zh-TW'), 'zh-TW');
    assert.equal(resolveLang('你好', 'en'), 'en');
    assert.equal(resolveLang('你好', 'auto'), 'zh-TW');
    assert.equal(resolveLang('Hello', 'auto'), 'en');
  });
});

describe('tts text cleaning and speech preparation', () => {
  it('strips URLs, replaces Discord tokens with localized placeholders, and collapses repeats', () => {
    const enCleaned = cleanText(
      'Check https://example.com <@123> <#456> <:wave:789> ||secret|| ```js\nx\n``` `y` hiiiiiii',
      { stripUrls: true, maxRepeatedChars: 3 },
      'en',
    );
    assert.equal(enCleaned, 'Check someone channel emoji spoiler code code hiii');

    const zhCleaned = cleanText(
      '看 https://example.com <@!123> <#456> <a:dance:789> ||劇透|| `code` 哈哈哈哈哈哈',
      { stripUrls: true, maxRepeatedChars: 2 },
      'zh-TW',
    );
    assert.equal(zhCleaned, '看 某人 頻道 表情符號 隱藏內容 程式碼 哈哈');
  });

  it('returns empty when message only contains URLs and stripUrls is enabled', () => {
    const cleaned = cleanText(
      'https://example.com/foo https://example.org/bar',
      { stripUrls: true, maxRepeatedChars: 3 },
      'en',
    );
    assert.equal(cleaned, '');
  });

  it('keeps URLs and repeated chars when disabled', () => {
    const cleaned = cleanText(
      'Visit https://example.com aaaaaa',
      { stripUrls: false, maxRepeatedChars: 0 },
      'en',
    );
    assert.equal(cleaned, 'Visit https://example.com aaaaaa');
  });

  it('truncates Unicode characters cleanly and applies localized speaker prefix', () => {
    assert.equal(truncateText('😀😁😂😃😄', 3), '😀😁😂');

    const enSpeech = prepareSpeech('Hello world!', 'Alice', {
      ...DEFAULT_TTS_CONFIG,
      maxChars: 5,
    });
    assert.deepEqual(enSpeech, { text: 'Alice said: Hello', lang: 'en' });

    const zhSpeech = prepareSpeech('大家好嗎', '小明', {
      ...DEFAULT_TTS_CONFIG,
      maxChars: 3,
    });
    assert.deepEqual(zhSpeech, { text: '小明說：大家好', lang: 'zh-TW' });

    const noPrefix = prepareSpeech('Hello', 'Alice', {
      ...DEFAULT_TTS_CONFIG,
      includeSpeakerName: false,
    });
    assert.deepEqual(noPrefix, { text: 'Hello', lang: 'en' });
  });
});

describe('tts chunk splitting', () => {
  it('returns empty array for blank text and single chunk when under limit', () => {
    assert.deepEqual(splitChunks('   ', 200), []);
    assert.deepEqual(splitChunks('Hello world', 200), ['Hello world']);
  });

  it('splits at punctuation before spaces and falls back to hard split', () => {
    const sentenceText = 'First sentence here. Second sentence here! Third sentence here?';
    const chunks = splitChunks(sentenceText, 25);
    assert.ok(chunks.length >= 3);
    for (const chunk of chunks) {
      assert.ok(Array.from(chunk).length <= 25, `chunk too long: ${chunk}`);
    }
    assert.equal(chunks[0], 'First sentence here.');

    const spaceText = 'alpha beta gamma delta epsilon zeta';
    const spaceChunks = splitChunks(spaceText, 12);
    assert.deepEqual(spaceChunks, ['alpha beta', 'gamma delta', 'epsilon zeta']);

    const hardText = 'a'.repeat(45);
    const hardChunks = splitChunks(hardText, 20);
    assert.deepEqual(hardChunks, ['a'.repeat(20), 'a'.repeat(20), 'a'.repeat(5)]);
  });
});

describe('tts audio resampling', () => {
  it('returns empty buffer for empty input or invalid sample rate', () => {
    assert.equal(resampleTo48kStereoS16le([], 24_000).byteLength, 0);
    assert.equal(resampleTo48kStereoS16le([new Float32Array(0)], 24_000).byteLength, 0);
    assert.equal(resampleTo48kStereoS16le([new Float32Array(10)], 0).byteLength, 0);
  });

  it('upsamples 24 kHz mono to 48 kHz stereo s16le with linear interpolation', () => {
    const input = new Float32Array([0, 0.5, 1.0, -1.0]);
    const pcm = resampleTo48kStereoS16le([input], 24_000);
    // 4 samples at 24 kHz -> 8 stereo frames at 48 kHz -> 8 * 4 = 32 bytes
    assert.equal(pcm.byteLength, Math.round((input.length * TARGET_SAMPLE_RATE) / 24_000) * 4);

    // Frame 0: 0.0 on both channels
    assert.equal(pcm.readInt16LE(0), 0);
    assert.equal(pcm.readInt16LE(2), 0);

    // Frame 1: halfway between 0 and 0.5 -> 0.25
    const expectedMid = Math.round(0.25 * 32_767);
    assert.equal(pcm.readInt16LE(4), expectedMid);
    assert.equal(pcm.readInt16LE(6), expectedMid);

    // Frame 4: 1.0 -> 32767
    assert.equal(pcm.readInt16LE(16), 32_767);
    assert.equal(pcm.readInt16LE(18), 32_767);

    // Frame 6: -1.0 -> -32768
    assert.equal(pcm.readInt16LE(24), -32_768);
    assert.equal(pcm.readInt16LE(26), -32_768);
  });

  it('preserves distinct left and right channels for stereo input at 48 kHz', () => {
    const left = new Float32Array([0.5, -0.5]);
    const right = new Float32Array([-0.25, 0.25]);
    const pcm = resampleTo48kStereoS16le([left, right], 48_000);
    assert.equal(pcm.byteLength, 8);
    assert.equal(pcm.readInt16LE(0), Math.round(0.5 * 32_767));
    assert.equal(pcm.readInt16LE(2), Math.round(-0.25 * 32_768));
    assert.equal(pcm.readInt16LE(4), Math.round(-0.5 * 32_768));
    assert.equal(pcm.readInt16LE(6), Math.round(0.25 * 32_767));
  });

  it('clamps non-finite float samples to 0 instead of throwing', () => {
    const input = new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]);
    const pcm = resampleTo48kStereoS16le([input], 48_000);
    assert.equal(pcm.byteLength, 12);
    for (let i = 0; i < 6; i++) {
      assert.equal(pcm.readInt16LE(i * 2), 0);
    }
  });
});

describe('tts VoiceManager concurrency and disconnect recovery', () => {
  it('serializes concurrent joins to the same VC and cleans up unrecovered disconnects', async () => {
    type FakeConn = EventEmitter & { state: { status: string }; destroy: () => void };
    let joinCount = 0;
    let resolveReady!: () => void;
    const createdConns: FakeConn[] = [];

    const fakeVoiceModule = {
      VoiceConnectionStatus: {
        Ready: 'ready',
        Signalling: 'signalling',
        Connecting: 'connecting',
        Disconnected: 'disconnected',
        Destroyed: 'destroyed',
      },
      joinVoiceChannel() {
        joinCount++;
        const conn = Object.assign(new EventEmitter(), {
          state: { status: 'signalling' },
          destroy() {
            if (conn.state.status === 'destroyed') return;
            conn.state.status = 'destroyed';
            conn.emit('destroyed');
          },
        });
        createdConns.push(conn);
        return conn;
      },
      async entersState(conn: { state: { status: string } }, status: string) {
        if (status === 'ready') {
          await new Promise<void>((r) => {
            resolveReady = r;
          });
          conn.state.status = 'ready';
          return conn;
        }
        throw new Error('disconnect recovery timed out');
      },
    };

    const manager = new VoiceManager({
      config: DEFAULT_TTS_CONFIG,
      dataDir: '.',
      logger: { info() {}, warn() {} },
      getClient: () => ({ guilds: { cache: new Map() } }) as never,
    });
    manager.getVoiceModule = () => fakeVoiceModule as never;

    const fakeChannel = {
      id: 'vc-1',
      name: 'General',
      guildId: 'g-1',
      type: ChannelType.GuildVoice,
      guild: { voiceAdapterCreator: () => ({}) },
    };
    const fakeMember = {
      id: 'u-1',
      voice: { channel: fakeChannel },
      guild: {
        members: {
          me: {
            voice: { channelId: 'vc-1', channel: fakeChannel },
            permissionsIn: () =>
              new PermissionsBitField([
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.Connect,
                PermissionsBitField.Flags.Speak,
              ]),
          },
        },
      },
    };

    const p1 = manager.joinUserVc(fakeMember as never);
    const p2 = manager.joinUserVc(fakeMember as never);
    resolveReady();

    await p1;
    await assert.rejects(
      () => p2,
      (err: unknown) => err instanceof VoiceJoinError && err.code === 'already_in',
    );
    assert.equal(joinCount, 1);
    assert.equal(manager.isConnected('g-1'), true);

    // Simulate moderator kicking the bot: Disconnected -> entersState rejects -> destroy() -> cleaned up
    const activeConn = createdConns[0];
    assert.ok(activeConn);
    activeConn.state.status = 'disconnected';
    activeConn.emit('disconnected');
    await new Promise((r) => setImmediate(r));
    assert.equal(activeConn.state.status, 'destroyed');
    assert.equal(manager.getConnection('g-1'), null);
    assert.equal(manager.isConnected('g-1'), false);
  });
});
