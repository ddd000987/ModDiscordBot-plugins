import { Readable } from 'node:stream';
import type { AudioPlayer, PlayerSubscription, VoiceConnection } from '@discordjs/voice';
import { decodeMp3ToPcm48kStereo } from './audio.ts';
import { MAX_QUEUE_PER_GUILD, SPEAK_TIMEOUT_MS } from './config.ts';
import { splitChunks, type PreparedSpeech, type SpeechLang } from './text.ts';
import type { DiscordVoiceModule } from './voice-loader.ts';

export type TtsErrorCode = 'queue_full' | 'disconnected' | 'timeout' | 'tts_fetch';

export class TtsError extends Error {
  readonly code: TtsErrorCode;

  constructor(code: TtsErrorCode, message: string) {
    super(message);
    this.name = 'TtsError';
    this.code = code;
  }
}

const GOOGLE_TTS_URL = 'https://translate.google.com/translate_tts';
const CHUNK_MAX_CHARS = 200;

function isConnectionDestroyed(voice: DiscordVoiceModule, connection: VoiceConnection): boolean {
  return connection.state.status === voice.VoiceConnectionStatus.Destroyed;
}

export async function fetchTtsMp3(
  text: string,
  lang: SpeechLang,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const url = `${GOOGLE_TTS_URL}?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
    },
    signal,
  });
  if (!res.ok) {
    throw new TtsError('tts_fetch', `Google TTS HTTP ${res.status} (${lang})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function synthesizePcm(
  text: string,
  lang: SpeechLang,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks = splitChunks(text, CHUNK_MAX_CHARS);
  if (chunks.length === 0) {
    return Buffer.alloc(0);
  }

  const buffers: Buffer[] = [];
  for (const chunk of chunks) {
    if (signal?.aborted) {
      throw new TtsError('disconnected', 'Speech synthesis aborted');
    }
    const mp3 = await fetchTtsMp3(chunk, lang, signal);
    const pcm = await decodeMp3ToPcm48kStereo(mp3);
    if (pcm.byteLength > 0) {
      buffers.push(pcm);
    }
  }

  return buffers.length === 0 ? Buffer.alloc(0) : Buffer.concat(buffers);
}

export class TtsSpeaker {
  private readonly players = new WeakMap<VoiceConnection, AudioPlayer>();
  private readonly subscriptions = new WeakMap<VoiceConnection, PlayerSubscription>();
  private readonly queues = new WeakMap<VoiceConnection, Promise<void>>();
  private readonly queueLengths = new WeakMap<VoiceConnection, number>();

  private getOrCreatePlayer(voice: DiscordVoiceModule, connection: VoiceConnection): AudioPlayer {
    let player = this.players.get(connection);
    if (!player) {
      player = voice.createAudioPlayer();
      const subscription = connection.subscribe(player);
      this.players.set(connection, player);
      if (subscription) {
        this.subscriptions.set(connection, subscription);
      }

      connection.once(voice.VoiceConnectionStatus.Destroyed, () => {
        try {
          player?.stop(true);
        } catch {
          // Ignore stop errors during teardown
        }
        try {
          this.subscriptions.get(connection)?.unsubscribe();
        } catch {
          // Ignore unsubscribe errors during teardown
        }
        this.subscriptions.delete(connection);
        this.players.delete(connection);
        this.queues.delete(connection);
        this.queueLengths.delete(connection);
      });
    }
    return player;
  }

  async speak(
    voice: DiscordVoiceModule,
    connection: VoiceConnection,
    speech: PreparedSpeech,
  ): Promise<void> {
    const len = this.queueLengths.get(connection) ?? 0;
    if (len >= MAX_QUEUE_PER_GUILD) {
      throw new TtsError('queue_full', `TTS queue is full (max ${MAX_QUEUE_PER_GUILD})`);
    }
    this.queueLengths.set(connection, len + 1);

    const previous = this.queues.get(connection) ?? Promise.resolve();
    const next = previous.then(() => this.doSpeak(voice, connection, speech));
    this.queues.set(
      connection,
      next.catch(() => {}),
    );

    try {
      await next;
    } finally {
      this.queueLengths.set(connection, Math.max(0, (this.queueLengths.get(connection) ?? 1) - 1));
    }
  }

  private async doSpeak(
    voice: DiscordVoiceModule,
    connection: VoiceConnection,
    speech: PreparedSpeech,
  ): Promise<void> {
    if (isConnectionDestroyed(voice, connection)) {
      throw new TtsError('disconnected', 'Voice connection is destroyed');
    }

    const abortController = new AbortController();
    let timedOut = false;
    let timeout = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, SPEAK_TIMEOUT_MS);
    timeout.unref?.();

    const onDestroyedDuringFetch = () => {
      abortController.abort();
    };
    connection.once(voice.VoiceConnectionStatus.Destroyed, onDestroyedDuringFetch);

    let pcm: Buffer;
    try {
      pcm = await synthesizePcm(speech.text, speech.lang, abortController.signal);
    } catch (err) {
      clearTimeout(timeout);
      connection.off(voice.VoiceConnectionStatus.Destroyed, onDestroyedDuringFetch);
      if (timedOut) {
        throw new TtsError('timeout', `TTS timed out after ${SPEAK_TIMEOUT_MS}ms`);
      }
      if (isConnectionDestroyed(voice, connection)) {
        throw new TtsError('disconnected', 'Voice connection destroyed while synthesizing');
      }
      throw err;
    }

    connection.off(voice.VoiceConnectionStatus.Destroyed, onDestroyedDuringFetch);

    if (pcm.byteLength === 0) {
      clearTimeout(timeout);
      return;
    }
    if (isConnectionDestroyed(voice, connection)) {
      clearTimeout(timeout);
      throw new TtsError('disconnected', 'Voice connection destroyed before playback');
    }

    // The first timeout only bounds synthesis; give playback its own budget based on the
    // audio length (48 kHz stereo s16le = 192000 bytes per second) so long texts are not cut off.
    clearTimeout(timeout);
    const playbackMs = Math.ceil((pcm.byteLength / 192_000) * 1000);
    timeout = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, playbackMs + SPEAK_TIMEOUT_MS);
    timeout.unref?.();

    const stream = Readable.from([pcm]);
    const resource = voice.createAudioResource(stream, {
      inputType: voice.StreamType.Raw,
    });
    const player = this.getOrCreatePlayer(voice, connection);

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        clearTimeout(timeout);
        stream.off('error', onStreamError);
        player.removeListener(voice.AudioPlayerStatus.Idle, onIdle);
        player.removeListener('error', onPlayerError);
        connection.off(voice.VoiceConnectionStatus.Destroyed, onDestroyed);
        abortController.signal.removeEventListener('abort', onAbort);
      };

      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          stream.destroy();
        } catch {
          // Ignore destroy errors
        }
        if (err) reject(err);
        else resolve();
      };

      const onIdle = () => finish();
      const onPlayerError = (err: unknown) => finish(err);
      const onStreamError = (err: Error) =>
        finish(new TtsError('tts_fetch', `TTS audio stream error: ${err.message}`));
      const onDestroyed = () =>
        finish(new TtsError('disconnected', 'Voice connection destroyed during playback'));
      const onAbort = () => {
        cleanup();
        try {
          player.stop(true);
        } catch {
          // Ignore stop errors
        }
        finish(
          timedOut
            ? new TtsError('timeout', `TTS playback timed out after ${playbackMs + SPEAK_TIMEOUT_MS}ms`)
            : new TtsError('disconnected', 'TTS playback aborted'),
        );
      };

      if (abortController.signal.aborted) {
        onAbort();
        return;
      }

      stream.once('error', onStreamError);
      player.once(voice.AudioPlayerStatus.Idle, onIdle);
      player.once('error', onPlayerError);
      connection.once(voice.VoiceConnectionStatus.Destroyed, onDestroyed);
      abortController.signal.addEventListener('abort', onAbort, { once: true });

      try {
        player.play(resource);
      } catch (err) {
        finish(err);
      }
    });
  }
}
