const assert = require('node:assert/strict');
const { ConversationMemory } = require('../dist/main/conversation-memory');

(async () => {
  const privateMemory = new ConversationMemory(true, true);
  assert.deepEqual(await privateMemory.load(), []);
  await privateMemory.record('private user', 'private assistant');
  assert.equal(privateMemory.getSessionId(), null);
  const disabledMemory = new ConversationMemory(false, false);
  assert.deepEqual(await disabledMemory.load(), []);
  await disabledMemory.record('disabled user', 'disabled assistant');
  assert.equal(disabledMemory.getSessionId(), null);
  console.log('PASS  private and disabled sessions perform no persistence');
})().catch(error => { console.error(error); process.exitCode = 1; });
