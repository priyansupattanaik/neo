const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

app.commandLine.appendSwitch("disable-gpu");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "neo-circle-ocr-")));

(async () => {
  await app.whenReady();
  const win = new BrowserWindow({ width: 1100, height: 650, x: 80, y: 80, backgroundColor: "#ffffff", alwaysOnTop: true });
  const html = `<!doctype html><style>body{font-family:Segoe UI;background:white;color:#111;padding:42px;font-size:28px}h1{font-size:36px}.options{margin-top:50px;word-spacing:28px}</style><h1>Question 13</h1><p>A man is facing North. He turns right, then turns right again.</p><p>Which direction is he facing now?</p><p class="options">A. North B. South C. East D. West</p>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  win.show(); win.focus(); await new Promise(resolve => setTimeout(resolve, 1200));
  fs.writeFileSync(path.resolve("artifacts/circle-ocr-visible.png"), (await win.webContents.capturePage()).toPNG());
  const bounds = win.getBounds();
  const { scanScreenOcr } = require("../dist/main/ocr");
  const { LocalPlannerService } = require("../dist/services/local-planner");
  const ocr = await scanScreenOcr({ maxBoxes: 120 });
  const text = ocr.boxes.filter(box => box.cx >= bounds.x && box.cy >= bounds.y && box.cx <= bounds.x + bounds.width && box.cy <= bounds.y + bounds.height).map(box => box.text).join("\n");
  assert.match(text, /Question 13/i); assert.match(text, /South/i);
  const planner = new LocalPlannerService();
  let answer;
  try { answer = await planner.answerText(text); } finally { await planner.stop(); }
  assert.match(answer || "", /south/i);
  fs.writeFileSync(path.resolve("artifacts/circle-question-ocr.json"), JSON.stringify({ ocrMs: ocr.ms, boxCount: ocr.boxes.length, extractedText: text, answer }, null, 2));
  console.log(`PASS visible circle-question path: OCR boxes=${ocr.boxes.length} ms=${ocr.ms}; ${answer}`);
  win.destroy(); app.quit();
})().catch(error => { console.error(error); app.exit(1); });
