const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(os.tmpdir());
const dbPath = path.join(root, `neo-memory-corrupt-${process.pid}.db`);
assert.equal(path.dirname(dbPath), root);
fs.writeFileSync(dbPath, Buffer.from("not a sqlite database\0corrupt fixture"));
process.env.NEO_MEMORY_DB_PATH = dbPath;
const { NativeCoreClient } = require("../dist/main/native-core");

(async () => {
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  client.on("error", error => console.error("[memory-recovery]", error.message));
  let backupPath;
  try {
    await client.start();
    const initialized = await client.request("memory_init", {});
    assert.equal(initialized.success, true);
    assert.equal(initialized.result.recovered, true);
    assert.equal(initialized.result.integrity, "ok");
    backupPath = initialized.result.backupPath;
    assert.equal(fs.existsSync(backupPath), true);
    assert.match(fs.readFileSync(backupPath).toString("utf8"), /not a sqlite database/);
    const integrity = await client.request("memory_integrity", {});
    assert.equal(integrity.result.ok, true);
    console.log("PASS memory recovery: corrupt DB preserved and a clean integrity-checked DB created");
  } finally {
    await client.stop();
    for (const file of [dbPath, dbPath + "-wal", dbPath + "-shm", backupPath, backupPath && backupPath + "-wal", backupPath && backupPath + "-shm"].filter(Boolean)) fs.rmSync(file, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
