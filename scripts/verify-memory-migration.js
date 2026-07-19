const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(os.tmpdir());
const dbPath = path.join(root, `neo-memory-v0-${process.pid}.db`);
assert.equal(path.dirname(dbPath), root);
fs.writeFileSync(dbPath, Buffer.alloc(0));
process.env.NEO_MEMORY_DB_PATH = dbPath;
const { NativeCoreClient } = require("../dist/main/native-core");

(async () => {
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  let backupPath;
  try {
    await client.start();
    const initialized = await client.request("memory_init", {});
    assert.equal(initialized.success, true);
    assert.equal(initialized.result.schemaVersion, 1);
    assert.equal(initialized.result.recovered, false);
    backupPath = initialized.result.backupPath;
    assert.ok(backupPath && fs.existsSync(backupPath));
    assert.match(path.basename(backupPath), /backup-v0-/);
    console.log("PASS memory migration: pre-v1 database backed up before schema migration");
  } finally {
    await client.stop();
    for (const file of [dbPath, dbPath + "-wal", dbPath + "-shm", backupPath].filter(Boolean)) fs.rmSync(file, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
