const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dbPath = path.join(path.resolve(os.tmpdir()), `neo-memory-controls-${process.pid}.db`);
assert.equal(path.dirname(dbPath), path.resolve(os.tmpdir()));
process.env.NEO_MEMORY_DB_PATH = dbPath;
const { NativeCoreClient } = require("../dist/main/native-core");

(async () => {
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  client.on("error", error => console.error("[memory-controls]", error.message));
  try {
    await client.start();
    const one = await client.request("memory_create_session", { title: "one" });
    const two = await client.request("memory_create_session", { title: "two" });
    assert.equal(one.success && two.success, true);
    const before = await client.request("memory_list_sessions", {});
    assert.equal(before.result.count, 2);
    const cleared = await client.request("memory_clear_all", {});
    assert.equal(cleared.success, true);
    const after = await client.request("memory_list_sessions", {});
    assert.equal(after.result.count, 0);
    console.log("PASS memory controls: isolated clear-all removes sessions without touching user data");
  } finally {
    await client.stop();
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
