const assert = require('node:assert/strict');
const path = require('node:path');
const { NativeCoreClient } = require('../dist/main/native-core');

(async () => {
  const executable = path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe');
  const client = new NativeCoreClient(executable);
  client.on('error', error => { throw error; });
  const health = await client.start();
  assert.equal(health.success, true);
  assert.equal(health.result.service, 'Neo.WinCore');
  const rejected = await client.request('run_command', {});
  assert.equal(rejected.success, false);
  assert.equal(rejected.structuredError.code, 'unsupported_command');
  await client.stop();
  console.log('PASS  Electron native client start, request correlation, rejection, and stop');
})().catch(error => { console.error(error); process.exitCode = 1; });
