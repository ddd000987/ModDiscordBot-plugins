import { MPEGDecoder } from 'mpg123-decoder';

export const TARGET_SAMPLE_RATE = 48_000;

function floatToInt16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767);
}

/**
 * Resample planar float32 PCM (`channelData` at `sampleRate`) to interleaved
 * 48 kHz stereo signed 16-bit little-endian PCM suitable for `StreamType.Raw`.
 */
export function resampleTo48kStereoS16le(
  channelData: readonly Float32Array[],
  sampleRate: number,
): Buffer {
  if (channelData.length === 0 || sampleRate <= 0) {
    return Buffer.alloc(0);
  }
  const leftIn = channelData[0];
  if (!leftIn || leftIn.length === 0) {
    return Buffer.alloc(0);
  }
  const rightIn = channelData.length > 1 && channelData[1] ? channelData[1] : leftIn;

  const inLen = leftIn.length;
  const outLen = Math.max(1, Math.round((inLen * TARGET_SAMPLE_RATE) / sampleRate));
  const ratio = sampleRate / TARGET_SAMPLE_RATE;
  const out = Buffer.allocUnsafe(outLen * 4);

  for (let i = 0; i < outLen; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(Math.floor(srcPos), inLen - 1);
    const idx1 = Math.min(idx0 + 1, inLen - 1);
    const frac = srcPos - idx0;

    const lSample = leftIn[idx0]! + (leftIn[idx1]! - leftIn[idx0]!) * frac;
    const rSample = rightIn[idx0]! + (rightIn[idx1]! - rightIn[idx0]!) * frac;

    out.writeInt16LE(floatToInt16(lSample), i * 4);
    out.writeInt16LE(floatToInt16(rSample), i * 4 + 2);
  }

  return out;
}

export async function decodeMp3ToPcm48kStereo(mp3Data: Uint8Array): Promise<Buffer> {
  if (mp3Data.byteLength === 0) {
    return Buffer.alloc(0);
  }
  const decoder = new MPEGDecoder();
  try {
    await decoder.ready;
    const decoded = decoder.decode(mp3Data);
    if (decoded.samplesDecoded <= 0 || decoded.channelData.length === 0) {
      return Buffer.alloc(0);
    }
    return resampleTo48kStereoS16le(decoded.channelData, decoded.sampleRate);
  } finally {
    decoder.free();
  }
}
