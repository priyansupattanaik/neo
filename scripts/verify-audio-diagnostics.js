const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AudioDiagnostics } = require('../dist/main/audio-diagnostics');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-audio-diag-'));
try {
  const pcm = Buffer.alloc(3200);
  const disabledRoot = path.join(root, 'disabled');
  assert.equal(new AudioDiagnostics(disabledRoot, false, 3).begin(pcm), null);
  assert.equal(fs.existsSync(disabledRoot), false);
  const diagnostics = new AudioDiagnostics(path.join(root, 'enabled'), true, 3);
  const trace = diagnostics.begin(pcm, { traceId: 'trace-audio-fixture', durationMs: 100, sourceSampleRate: 48000, sourceChannelCount: 2, nativeFormatTag: 3, nativeBitsPerSample: 32, packets: 10, silentPackets: 2, droppedFrames: 0, preRollMs: 500, postRollMs: 650 }, Buffer.from('raw-wave-fixture'));
  assert.ok(trace); assert.equal(path.basename(trace.directory), 'trace-audio-fixture'); trace.updateVad({ available: true, hasSpeech: true, speechMs: 50, audioMs: 100, segments: 1 }); trace.finish({ transcript: 'test', provider: 'fixture' });
  for (const file of ['raw-device.wav', 'processed-16k.wav', 'audio-metadata.json', 'transcription-result.json', 'timing.json']) assert.ok(fs.existsSync(path.join(trace.directory, file)), file);
  const metadata = JSON.parse(fs.readFileSync(path.join(trace.directory, 'audio-metadata.json'), 'utf8'));
  assert.equal(metadata.actualSampleDerivedDurationMs, 100); assert.equal(metadata.nativeSampleRate, 48000);
  assert.equal(metadata.rawDeviceSaved, true); assert.equal(metadata.speechPercentage, 50); assert.equal(metadata.vadSegments, 1); assert.equal(metadata.resamplerUsed, "linear-interpolation"); assert.equal(metadata.preRollDurationMs, 500);
  fs.utimesSync(trace.directory, new Date(0), new Date(0)); assert.equal(diagnostics.cleanup(Date.now()), 1);
  assert.equal(diagnostics.status().traceCount, 0);
  diagnostics.begin(pcm); assert.equal(diagnostics.clearAll(), 1); assert.equal(diagnostics.status().traceCount, 0);
  console.log('PASS  audio diagnostics disabled-mode, raw/processed artifacts, VAD metadata, retention, status, and clear-all');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
