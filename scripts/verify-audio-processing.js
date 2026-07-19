const assert = require('node:assert/strict');
const { downmixAndResample, float32ToPcm16, measurePcm16, segmentPcm16, mergeTranscriptionSegments } = require('../dist/services/transcription/audio-processing');
const { buildWavHeader } = require('../dist/services/transcription/wav');
let checks = 0;
function check(name, fn) { fn(); checks++; console.log(`PASS  ${name}`); }
check('empty input', () => assert.equal(downmixAndResample([], 48000).length, 0));
check('stereo downmix averages channels', () => assert.deepEqual(Array.from(downmixAndResample([new Float32Array([1, -1]), new Float32Array([-1, 1])], 16000)), [0, 0]));
for (const rate of [44100, 48000]) check(`${rate} Hz to 16000 Hz duration`, () => assert.equal(downmixAndResample([new Float32Array(rate)], rate).length, 16000));
check('Float32 conversion clamps', () => {
  const pcm = float32ToPcm16(new Float32Array([-2, -1, 0, 1, 2]));
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => pcm.readInt16LE(i * 2)), [-32768, -32768, 0, 32767, 32767]);
});
check('PCM metrics report duration and clipping', () => {
  const metrics = measurePcm16(float32ToPcm16(new Float32Array(16000).fill(1)));
  assert.equal(metrics.durationMs, 1000); assert.equal(metrics.clippedSamplePercent, 100);
});
check('odd PCM is rejected', () => assert.throws(() => measurePcm16(Buffer.alloc(3)), /even/));
check('long PCM is segmented in order with overlap', () => {
  const pcm = Buffer.alloc(125 * 32000);
  const segments = segmentPcm16(pcm);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].length, 60 * 32000);
  assert.equal(segments[1].length, 60 * 32000);
  assert.ok(segments[2].length > 5 * 32000);
});
check('overlapping transcript words are merged once', () => {
  assert.equal(mergeTranscriptionSegments(['open File Explorer and navigate to', 'navigate to Local Disk D', 'Local Disk D and open My Creations']), 'open File Explorer and navigate to Local Disk D and open My Creations');
});check('WAV header fields', () => {
  const header = buildWavHeader(32000, 16000);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF'); assert.equal(header.readUInt32LE(4), 32036);
  assert.equal(header.readUInt16LE(22), 1); assert.equal(header.readUInt32LE(24), 16000); assert.equal(header.readUInt32LE(40), 32000);
});
console.log(`\n${checks} audio processing checks passed`);
