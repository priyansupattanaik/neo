const assert = require('node:assert/strict');
const { waveToPcm16Mono, waveToPcm16Native } = require('../dist/services/transcription/wav-processing');

function wave(format, data) {
  const out = Buffer.alloc(12 + 8 + format.length + 8 + data.length);
  out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(format.length, 16); format.copy(out, 20);
  const dataOffset = 20 + format.length; out.write('data', dataOffset); out.writeUInt32LE(data.length, dataOffset + 4); data.copy(out, dataOffset + 8);
  return out;
}

const extensible = Buffer.alloc(40);
extensible.writeUInt16LE(0xfffe, 0); extensible.writeUInt16LE(1, 2); extensible.writeUInt32LE(16000, 4);
extensible.writeUInt32LE(64000, 8); extensible.writeUInt16LE(4, 12); extensible.writeUInt16LE(32, 14); extensible.writeUInt16LE(22, 16);
extensible.writeUInt16LE(32, 18); extensible.writeUInt32LE(4, 20); extensible.writeUInt32LE(3, 24);
const floats = Buffer.alloc(16000 * 4); for (let i = 0; i < 16000; i++) floats.writeFloatLE(i % 2 ? 0.5 : -0.5, i * 4);
const floatResult = waveToPcm16Mono(wave(extensible, floats));
assert.equal(floatResult.metadata.effectiveFormatTag, 3);
const nativeFloat = waveToPcm16Native(wave(extensible, floats));
assert.equal(nativeFloat.metadata.sampleRate, 16000);
assert.equal(nativeFloat.metadata.channelCount, 1);
assert.equal(nativeFloat.pcm.length, 32000);
assert.equal(nativeFloat.pcm.readInt16LE(0), -16384);
assert.equal(nativeFloat.pcm.readInt16LE(2), 16384);
assert.equal(floatResult.metadata.durationMs, 1000); assert.equal(floatResult.pcm.length, 32000);

const pcm = Buffer.alloc(16); pcm.writeUInt16LE(1, 0); pcm.writeUInt16LE(2, 2); pcm.writeUInt32LE(48000, 4); pcm.writeUInt32LE(192000, 8); pcm.writeUInt16LE(4, 12); pcm.writeUInt16LE(16, 14);
const stereo = Buffer.alloc(48000 * 4); for (let i = 0; i < 48000; i++) { stereo.writeInt16LE(16384, i * 4); stereo.writeInt16LE(-16384, i * 4 + 2); }
const pcmResult = waveToPcm16Mono(wave(pcm, stereo));
assert.equal(pcmResult.metadata.channelCount, 2); assert.equal(pcmResult.metadata.sampleRate, 48000); assert.equal(pcmResult.pcm.length, 32000);
assert.ok(pcmResult.pcm.every(byte => byte === 0));
assert.throws(() => waveToPcm16Mono(Buffer.from('bad')), /Invalid RIFF/);
console.log('PASS  extensible Float32 decode, PCM stereo downmix, resampling, and malformed WAV rejection');
