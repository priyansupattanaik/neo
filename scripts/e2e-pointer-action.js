const { app, BrowserWindow, screen } = require("electron");
const path = require("path");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  await app.whenReady();
  const original = screen.getCursorScreenPoint();
  const win = new BrowserWindow({
    width: 420,
    height: 260,
    show: false,
    resizable: false,
    alwaysOnTop: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  const html = `<!doctype html><html><head><title>NEO_POINTER_READY</title><style>
    html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#eff6ff}
    button{width:190px;height:76px;border:0;border-radius:18px;background:#2563eb;color:white;font:600 18px Segoe UI;box-shadow:0 8px 28px #2563eb55}
  </style></head><body><button onclick="document.title='NEO_POINTER_CLICK_OK'">Neo action target</button></body></html>`;
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  win.show();
  win.focus();
  await sleep(700);

  const { clickAt, pointAt } = require(path.join(__dirname, "../dist/main/pointer.js"));
  const bounds = win.getContentBounds();
  await clickAt(bounds.x + Math.round(bounds.width / 2), bounds.y + Math.round(bounds.height / 2), "Neo action target");

  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && win.webContents.getTitle() !== "NEO_POINTER_CLICK_OK") {
    await sleep(100);
  }
  const clicked = win.webContents.getTitle() === "NEO_POINTER_CLICK_OK";
  await pointAt(original.x, original.y, "restore cursor");
  console.log(`POINTER_ACTION_${clicked ? "OK" : "FAIL"} target=${bounds.x},${bounds.y},${bounds.width}x${bounds.height}`);
  win.destroy();
  app.exit(clicked ? 0 : 1);
}

main().catch((error) => {
  console.error("POINTER_ACTION_FAIL", error && error.message ? error.message : error);
  app.exit(1);
});
