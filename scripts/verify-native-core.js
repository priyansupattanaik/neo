const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const executable = process.env.NEO_NATIVE_EXE || path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe');
const pipeName = process.env.NEO_NATIVE_PIPE || `neo-wincore-v1-test-${process.pid}`;
const pipePath = `\\\\.\\pipe\\${pipeName}`;
const child = spawn(executable, ['--pipe', pipeName], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
child.stderr.on('data', chunk => { stderr += chunk; });

function connect(attempts = 30) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath);
    socket.once('connect', () => resolve(socket));
    socket.once('error', error => {
      socket.destroy();
      if (attempts <= 1) reject(error);
      else setTimeout(() => connect(attempts - 1).then(resolve, reject), 100);
    });
  });
}

function request(socket, payload) {
  return new Promise((resolve, reject) => {
    let buffered = '';
    const timeout = setTimeout(() => reject(new Error('native response timeout')), 3000);
    const onData = chunk => {
      buffered += chunk.toString('utf8');
      const newline = buffered.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timeout); socket.off('data', onData);
      resolve(JSON.parse(buffered.slice(0, newline)));
    };
    socket.on('data', onData);
    socket.write(JSON.stringify(payload) + '\n');
  });
}

(async () => {
  const socket = await connect();
  const health = await request(socket, { protocolVersion: 1, requestId: 'health-1', command: 'health', payload: {} });
  assert.equal(health.success, true); assert.equal(health.requestId, 'health-1'); assert.equal(health.result.service, 'Neo.WinCore');
  const rejected = await request(socket, { protocolVersion: 1, requestId: 'bad-1', command: 'run_command', payload: {} });
  assert.equal(rejected.success, false); assert.equal(rejected.structuredError.code, 'unsupported_command');
  const subscribed = await request(socket, { protocolVersion: 1, requestId: 'events-1', command: 'subscribe_win_events', payload: {} });
  assert.equal(subscribed.success, true); assert.equal(subscribed.result.subscribed, true);
  const unsubscribed = await request(socket, { protocolVersion: 1, requestId: 'events-2', command: 'unsubscribe_win_events', payload: {} });
  assert.equal(unsubscribed.success, true); assert.equal(unsubscribed.result.subscribed, false);
  const invalidPcm = await request(socket, { protocolVersion: 1, requestId: 'pcm-bad', command: 'play_pcm', payload: { pcmBase64: '!', sampleRate: 16000, channels: 1 } });
  assert.equal(invalidPcm.success, false); assert.equal(invalidPcm.structuredError.code, 'invalid_payload');
  const played = await request(socket, { protocolVersion: 1, requestId: 'pcm-1', command: 'play_pcm', payload: { pcmBase64: Buffer.alloc(1600).toString('base64'), sampleRate: 16000, channels: 1 } });
  assert.equal(played.success, true); assert.equal(played.result.pcmBytes, 1600);
  const stopped = await request(socket, { protocolVersion: 1, requestId: 'pcm-stop', command: 'stop_playback', payload: {} });
  assert.equal(stopped.success, true); assert.equal(stopped.result.playing, false);
  const shutdown = await request(socket, { protocolVersion: 1, requestId: 'stop-1', command: 'shutdown', payload: {} });
  assert.equal(shutdown.success, true); socket.end();
  await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(new Error(`exit ${code}: ${stderr}`))));
  console.log('PASS  native pipe (unique name) health, rejection, WinEvent lifecycle, bounded PCM playback, and shutdown');
})().catch(error => { child.kill(); console.error(error); process.exitCode = 1; });
