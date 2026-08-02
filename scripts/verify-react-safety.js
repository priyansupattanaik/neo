const assert = require('node:assert/strict');
const { observationStateHash, actionKey, loopStopReason, reactOverallOk, verifyToolPostcondition } = require('../dist/agents/react');
const { observationSignature } = require('../dist/agents/tools');

const first = { elementCount: 3, windowTitles: ['B', 'A', 'A'], topNames: [' Save ', 'Cancel'], ms: 10 };
const reordered = { elementCount: 3, windowTitles: ['a', 'b'], topNames: ['cancel', 'save'], ms: 999 };
assert.equal(observationStateHash(first), observationStateHash(reordered));
assert.equal(observationStateHash(first), observationStateHash({ ...reordered, elementCount: 400 }), 'element count is not state proof');
assert.notEqual(observationStateHash(first), observationStateHash({ ...reordered, foreground: { hwnd: '0x2', processName: 'notepad', title: 'Note', visible: true } }));
assert.equal(actionKey({ tool: 'click_uia', label: 'one', args: { query: 'Save', click: true } }), actionKey({ tool: 'click_uia', label: 'different label', args: { click: true, query: 'Save' } }));
assert.equal(loopStopReason(2, 0), 'same-action-limit');
assert.equal(loopStopReason(0, 2), 'unchanged-state-limit');
assert.equal(loopStopReason(1, 1), null);
const baseLog = { index: 1, call: { tool: 'open_app', label: 'open' }, result: { ok: true, detail: 'spawned' }, verified: true };
assert.equal(reactOverallOk([baseLog]), true);
// Soft postcondition miss (tool ok, verified false) must not kill multi-step overall
assert.equal(reactOverallOk([{ ...baseLog, verified: false, note: 'verify soft-fail' }]), true);
assert.equal(reactOverallOk([baseLog, { ...baseLog, index: 2, result: { ok: false, detail: 'failed' }, verified: false }]), false);
const notepad = { elementCount: 99, windowTitles: ['Notepad'], topNames: ['Document'], foreground: { hwnd: '0x10', processName: 'notepad', title: 'Untitled - Notepad', visible: true }, cursor: { x: 50, y: 60 }, ms: 1 };
assert.equal(verifyToolPostcondition({ tool: 'open_path', label: 'path', args: { path: 'D:\\Missing' } }, { ok: true, detail: 'spawned' }, { ...notepad, foreground: undefined }, ''), false, 'element count cannot verify open_path');
assert.equal(verifyToolPostcondition({ tool: 'open_app', label: 'app', args: {} }, { ok: true, detail: 'spawned', data: { processName: 'notepad' } }, notepad, ''), true);
assert.equal(verifyToolPostcondition({ tool: 'open_app', label: 'app', args: {} }, { ok: true, detail: 'spawned', data: { processName: 'calculator' } }, notepad, ''), false);
const beforeHash = observationSignature(notepad);
assert.equal(verifyToolPostcondition({ tool: 'click_uia', label: 'click' }, { ok: true, detail: 'clicked', data: { method: 'mouse', beforeHash } }, notepad, ''), false, 'unchanged click cannot pass');
assert.equal(verifyToolPostcondition({ tool: 'click_uia', label: 'click' }, { ok: true, detail: 'clicked', data: { method: 'mouse', beforeHash } }, { ...notepad, topNames: ['Changed'] }, ''), true);
assert.equal(verifyToolPostcondition({ tool: 'click_uia', label: 'point' }, { ok: true, detail: 'pointed', data: { method: 'point', physCx: 54, physCy: 64 } }, notepad, ''), true);
assert.equal(verifyToolPostcondition({ tool: 'open_app', label: 'dry' }, { ok: true, detail: 'dry-run', data: { dryRun: true } }, { elementCount: 0, windowTitles: [], topNames: [], ms: 0 }, ''), true, 'dry-run is verified as intentionally non-mutating');
console.log('PASS  typed postconditions, stable state/action hashes, and two-attempt loop limits');
