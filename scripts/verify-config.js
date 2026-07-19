const assert = require('node:assert/strict');
const fs = require('node:fs');
const { neoConfig } = require('../dist/config/neo-config');
const { parseEnvBoolean } = require('../dist/main/env');

const keys = ['NEO_UIA_ONLY_ACTIONS', 'NEO_EXTERNAL_HISTORY', 'NEO_AGENT_DRY_RUN','NEO_AGENT_STEP_THROUGH', 'NEO_REACT_MAX_STEPS', 'NEO_MAX_IMAGE_DIM', 'NEO_JPEG_QUALITY', 'NEO_VAD_THRESHOLD', 'NEO_STT_MAX_UTTERANCE_MS', 'NEO_PLANNER_PORT'];
const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
try {
  for (const key of keys) delete process.env[key];
  const defaults = neoConfig();
  assert.throws(() => parseEnvBoolean("maybe", true, "TTS_ENABLED"), /TTS_ENABLED/);
  assert.equal(defaults.vision.uiaOnlyActions, true);
  assert.equal(defaults.react.maxSteps, 10);
  assert.equal(defaults.react.dryRun, false);
  assert.equal(defaults.react.stepThrough, false);
  assert.equal(defaults.privacy.externalHistory, false);
  assert.equal(defaults.vision.maxImageDimension, 1280);
  assert.equal(defaults.vision.jpegQuality, 82);
  assert.equal(defaults.localAudio.sttMaxUtteranceMs, 300000);
  assert.equal(defaults.localAudio.sttPostRollMs, 700);

  process.env.NEO_EXTERNAL_HISTORY = 'true';
  assert.equal(neoConfig().privacy.externalHistory, true);
  process.env.NEO_EXTERNAL_HISTORY = 'false';
  process.env.NEO_AGENT_DRY_RUN = 'true';
  assert.equal(neoConfig().react.dryRun, true);
  process.env.NEO_AGENT_DRY_RUN = 'false';
  process.env.NEO_AGENT_STEP_THROUGH = 'true';
  assert.equal(neoConfig().react.stepThrough, true);
  process.env.NEO_AGENT_STEP_THROUGH = 'false';
  process.env.NEO_UIA_ONLY_ACTIONS = 'false';
  assert.equal(neoConfig().vision.uiaOnlyActions, false);
  process.env.NEO_UIA_ONLY_ACTIONS = 'maybe';
  assert.throws(() => neoConfig(), /NEO_UIA_ONLY_ACTIONS/);
  process.env.NEO_UIA_ONLY_ACTIONS = 'true';
  process.env.NEO_REACT_MAX_STEPS = 'many';
  assert.throws(() => neoConfig(), /NEO_REACT_MAX_STEPS/);
  process.env.NEO_REACT_MAX_STEPS = '11';
  assert.throws(() => neoConfig(), /NEO_REACT_MAX_STEPS/);
  process.env.NEO_REACT_MAX_STEPS = '10';
  process.env.NEO_JPEG_QUALITY = '101';
  assert.throws(() => neoConfig(), /NEO_JPEG_QUALITY/);
  process.env.NEO_JPEG_QUALITY = '82';
  process.env.NEO_VAD_THRESHOLD = '1.5';
  assert.throws(() => neoConfig(), /NEO_VAD_THRESHOLD/);
  process.env.NEO_VAD_THRESHOLD = '0.5';
  process.env.NEO_PLANNER_PORT = '80';
  assert.throws(() => neoConfig(), /NEO_PLANNER_PORT/);
  process.env.NEO_PLANNER_PORT = '18081';
  const example = fs.readFileSync('.env.example', 'utf8');
  for (const key of ['NEO_STT_MODE','NEO_STT_PROFILE','NEO_STT_ENGINE','NEO_STT_MODEL','NEO_VAD_ENABLED','NEO_VAD_THRESHOLD','NEO_PLANNER_MODE','NEO_PLANNER_QUANT','NEO_VISION_MODE','NEO_VISION_QUANT','NEO_TTS_MODE','NEO_TTS_PROVIDER','NEO_MEMORY_ENABLED','NEO_UIA_ONLY_ACTIONS','NEO_AGENT_DRY_RUN','NEO_AGENT_STEP_THROUGH','NEO_EXTERNAL_HISTORY']) assert.match(example, new RegExp('^' + key + '=', 'm'), key);
  console.log('PASS  safe configuration defaults, explicit overrides, and exact-key validation');
} finally {
  for (const key of keys) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key];
}
