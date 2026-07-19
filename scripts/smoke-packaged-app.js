const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const exe = path.resolve("out/Neo-win32-x64/Neo.exe");
assert.ok(fs.existsSync(exe), "packaged Neo.exe is missing");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "neo-package-smoke-"));
const child = spawn(exe, ["--settings"], {
  windowsHide: true,
  stdio: "ignore",
  env: { ...process.env, APPDATA: profile, NEO_AGENT_DRY_RUN: "true", NEO_AGENT_STEP_THROUGH: "true" },
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function processes() {
  const raw = execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true });
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}
function descendants(all, rootPid) {
  const ids = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of all) if (ids.has(item.ParentProcessId) && !ids.has(item.ProcessId)) { ids.add(item.ProcessId); changed = true; }
  }
  return all.filter(item => ids.has(item.ProcessId));
}

(async () => {
  try {
    await sleep(8000);
    assert.equal(child.exitCode, null, `packaged app exited early with ${child.exitCode}`);
    const tree = descendants(processes(), child.pid);
    assert.ok(tree.some(item => item.ProcessId === child.pid && /^Neo\.exe$/i.test(item.Name)), "packaged root process missing");
    assert.ok(tree.some(item => /^Neo\.WinCore\.exe$/i.test(item.Name)), "bundled native helper did not start");
    assert.ok(!tree.some(item => /^powershell(?:\.exe)?$/i.test(item.Name)), "packaged runtime spawned PowerShell");
    const report = { rootPid: child.pid, processNames: [...new Set(tree.map(item => item.Name))].sort(), nativeHelper: true, powershellChild: false, isolatedProfile: true };
    fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
    fs.writeFileSync(path.resolve("artifacts/package-smoke.json"), JSON.stringify(report, null, 2));
    console.log(`PASS packaged startup: alive 8s, bundled native helper present, no PowerShell child, isolated profile`);
  } finally {
    try { execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* already exited */ }
    await sleep(500);
    assert.ok(!processes().some(item => item.ProcessId === child.pid), "owned packaged process remained after cleanup");
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
