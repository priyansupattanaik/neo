const assert = require('node:assert/strict');
const { LocalSttWorker } = require('../dist/services/transcription/stt-worker');

(async () => {
  const worker = new LocalSttWorker();
  try {
    const health1 = await worker.start();
    assert.equal(health1.success, true); assert.equal(health1.result.service, 'Neo.LocalSTT'); assert.equal(health1.result.protocolVersion, 1);
    assert.match(health1.result.versions.python, /^3\.11\./);
    const health2 = await worker.request('health', {});
    assert.equal(health2.success, true); assert.equal(health2.result.modelLoaded, false);
    const unsupported = await worker.request('run_command', {});
    assert.equal(unsupported.success, false); assert.equal(unsupported.structuredError.code, 'unsupported_command');
    const warmup = await worker.request('warmup', {}, 30000);
    if (health1.result.offlineReady) {
      assert.equal(warmup.success, true); assert.equal(warmup.result.modelLoaded, true);
    } else {
      assert.equal(warmup.success, false);
      assert.ok(['model_not_installed', 'runtime_not_installed'].includes(warmup.structuredError.code));
    }
    console.log(`PASS  persistent STT worker health/reuse/rejection; offlineReady=${health1.result.offlineReady}; warmup=${warmup.success ? 'ready' : warmup.structuredError.code}`);
  } finally { await worker.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
