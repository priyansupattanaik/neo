const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

app.commandLine.appendSwitch("disable-gpu");

(async () => {
  await app.whenReady();
  const errors = [];
  const win = new BrowserWindow({
    width: 32,
    height: 32,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.on("console-message", details => {
    if (details.level >= 3) errors.push(details.message);
  });
  await win.loadFile(path.resolve("src/renderer/companion-cursor/index.html"));
  await new Promise(resolve => setTimeout(resolve, 250));
  const mark = await win.webContents.executeJavaScript(`(() => {
    const svg = document.getElementById('tri');
    return {
      width: getComputedStyle(svg).width,
      height: getComputedStyle(svg).height,
      paths: svg.querySelectorAll('path').length,
      blue: document.getElementById('neo-blue') !== null,
      accent: document.getElementById('neo-accent') !== null,
      glow: document.getElementById('neoGlow') !== null,
      body: document.body.className,
    };
  })()`);
  assert.deepEqual(errors, []);
  assert.equal(mark.width, "30px");
  assert.equal(mark.height, "30px");
  assert.equal(mark.paths, 3);
  assert.equal(mark.blue, true);
  assert.equal(mark.accent, true);
  assert.equal(mark.glow, true);
  assert.equal(mark.body, "idle");
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/neo-cursor-runtime.png"), (await win.capturePage()).toPNG());
  win.destroy();
  console.log("PASS Neo cursor renderer: 30px, two-layer supplied mark, subtle glow, idle animation, no console errors");
  app.quit();
})().catch(error => {
  console.error(error);
  app.exit(1);
});
