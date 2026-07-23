const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
app.commandLine.appendSwitch("disable-gpu");

(async () => {
  await app.whenReady();
  ipcMain.handle("settings:getAll", () => ({ nvidiaNimApiKey: "", groqApiKey: "", ttsEnabled: true, ttsProvider: "cartesia" }));
  ipcMain.handle("conversation:list", () => [{ id: "fixture", title: "<img src=x onerror=alert(1)> Question 13 review", updatedAt: Date.now(), messageCount: 4 }]);
  const win = new BrowserWindow({ width: 760, height: 720, show: false, webPreferences: { preload: path.resolve("dist/preload/index.js"), contextIsolation: true, nodeIntegration: false } });
  await win.loadFile(path.resolve("src/renderer/chat/index.html"));
  await win.webContents.executeJavaScript("document.getElementById('history-btn').click()");
  await new Promise(resolve => setTimeout(resolve, 150));
  const state = await win.webContents.executeJavaScript(`(() => {
    const panel = document.getElementById('history-panel');
    const row = document.querySelector('.history-row');
    addMessage('<img src=x onerror=alert(2)> assistant text', 'assistant');
    const assistant = document.querySelector('.msg.assistant:last-child');
    return { visible: panel.classList.contains('visible'), title: row?.querySelector('.history-title')?.textContent, radius: getComputedStyle(panel).borderRadius, actionCount: row?.querySelectorAll('.history-action').length, assistantImages: assistant?.querySelectorAll('img').length, assistantText: assistant?.textContent };
  })()`);
  assert.equal(state.visible, true);
  assert.equal(state.title, "<img src=x onerror=alert(1)> Question 13 review");
  assert.equal(await win.webContents.executeJavaScript("document.querySelectorAll('.history-title img').length"), 0);
  assert.equal(state.actionCount, 3);
  assert.equal(state.assistantImages, 0);
  assert.equal(state.assistantText, "<img src=x onerror=alert(2)> assistant text");
  assert.notEqual(state.radius, "0px");
  const image = await win.capturePage();
  const artifactDir = path.resolve("artifacts");
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, "history-ui.png"), image.toPNG());
  console.log("PASS history UI: panel opens, safe title renders, actions available, soft radius, screenshot saved");
  win.destroy();
  app.quit();
})().catch(error => { console.error(error); app.exit(1); });
