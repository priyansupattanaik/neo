import { downmixAndResample, float32ToPcm16 } from "./audio-processing";

export interface DecodedWaveMetadata {
  formatTag: number;
  effectiveFormatTag: number;
  sampleRate: number;
  channelCount: number;
  bitsPerSample: number;
  frameCount: number;
  durationMs: number;
}

interface DecodedWave {
  channels: Float32Array[];
  metadata: DecodedWaveMetadata;
}

export function waveToPcm16Native(wav: Buffer): { pcm: Buffer; metadata: DecodedWaveMetadata } {
  const decoded = decodeWave(wav);
  const pcm = Buffer.allocUnsafe(decoded.metadata.frameCount * decoded.metadata.channelCount * 2);
  for (let frame = 0; frame < decoded.metadata.frameCount; frame++) {
    for (let channel = 0; channel < decoded.metadata.channelCount; channel++) {
      const sample = Math.max(-1, Math.min(1, decoded.channels[channel][frame]));
      pcm.writeInt16LE(sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767), (frame * decoded.metadata.channelCount + channel) * 2);
    }
  }
  return { pcm, metadata: decoded.metadata };
}

export function waveToPcm16Mono(wav: Buffer, targetRate = 16000): { pcm: Buffer; metadata: DecodedWaveMetadata } {
  const decoded = decodeWave(wav);
  const mono = downmixAndResample(decoded.channels, decoded.metadata.sampleRate, targetRate);
  return { pcm: float32ToPcm16(mono), metadata: decoded.metadata };
}

function decodeWave(wav: Buffer): DecodedWave {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("Invalid RIFF/WAVE file");
  let fmt: Buffer | null = null;
  let data: Buffer | null = null;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > wav.length) throw new Error(`WAV chunk ${id} exceeds file length`);
    if (id === "fmt ") fmt = wav.subarray(start, end);
    if (id === "data") data = wav.subarray(start, end);
    offset = end + (size & 1);
  }
  if (!fmt || fmt.length < 16 || !data) throw new Error("WAV requires fmt and data chunks");
  const formatTag = fmt.readUInt16LE(0);
  const channelCount = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const blockAlign = fmt.readUInt16LE(12);
  const bitsPerSample = fmt.readUInt16LE(14);
  const effectiveFormatTag = formatTag === 0xfffe && fmt.length >= 40 ? fmt.readUInt32LE(24) : formatTag;
  if (channelCount < 1 || channelCount > 32 || sampleRate < 1000 || blockAlign < 1) throw new Error("Invalid WAV format values");
  if (![1, 3].includes(effectiveFormatTag)) throw new Error(`Unsupported WAV format tag: ${effectiveFormatTag}`);
  const bytesPerSample = Math.ceil(bitsPerSample / 8);
  if (blockAlign < channelCount * bytesPerSample || data.length % blockAlign !== 0) throw new Error("Invalid WAV block alignment");
  const frameCount = data.length / blockAlign;
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frameCount));
  for (let frame = 0; frame < frameCount; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const offset = frame * blockAlign + channel * bytesPerSample;
      channels[channel][frame] = decodeSample(data, offset, effectiveFormatTag, bitsPerSample);
    }
  }
  return {
    channels,
    metadata: { formatTag, effectiveFormatTag, sampleRate, channelCount, bitsPerSample, frameCount, durationMs: frameCount / sampleRate * 1000 },
  };
}

function decodeSample(data: Buffer, offset: number, formatTag: number, bits: number): number {
  if (formatTag === 3 && bits === 32) return Math.max(-1, Math.min(1, data.readFloatLE(offset)));
  if (formatTag !== 1) throw new Error(`Unsupported floating-point width: ${bits}`);
  if (bits === 16) return data.readInt16LE(offset) / 32768;
  if (bits === 24) return data.readIntLE(offset, 3) / 8388608;
  if (bits === 32) return data.readInt32LE(offset) / 2147483648;
  throw new Error(`Unsupported PCM width: ${bits}`);
}
