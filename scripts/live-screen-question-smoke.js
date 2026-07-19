const { app, BrowserWindow } = require("electron");
const path = require("path");

async function main() {
  await app.whenReady();
  const { SettingsStore } = require(path.join(__dirname, "../dist/main/settings.js"));
  const { NvidiaNimService } = require(path.join(__dirname, "../dist/services/nvidia-nim.js"));
  const settings = new SettingsStore();
  if (!settings.isConfigured()) throw new Error("No vision provider configured");

  const html = `<!doctype html><html><body style="margin:0"><canvas id="quiz" width="900" height="600"></canvas><script>
    const c = document.getElementById('quiz');
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 900, 600);
    x.fillStyle = '#111827'; x.font = '24px Segoe UI'; x.fillText('Question 13', 55, 70);
    x.font = '22px Segoe UI';
    x.fillText('A man faces North. He turns right, then right again,', 55, 125);
    x.fillText('and finally turns left. Which direction is he facing?', 55, 162);
    x.fillStyle = '#1f2937'; x.font = '21px Segoe UI';
    x.fillText('A. North', 85, 240);
    x.fillText('B. South', 85, 290);
    x.fillText('C. East', 85, 340);
    x.fillText('D. West', 85, 390);
  </script></body></html>`;
  const fixture = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { contextIsolation: true } });
  await fixture.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  const dataUrl = await fixture.webContents.executeJavaScript(
    "document.getElementById('quiz').toDataURL('image/jpeg', 0.92)"
  );
  const jpeg = Buffer.from(String(dataUrl).split(",")[1] || "", "base64");
  if (jpeg.length < 1000) throw new Error("quiz fixture JPEG was invalid");
  const ai = new NvidiaNimService(settings);
  const result = await ai.query({
    transcript: "Answer this particular question, question number 13.",
    screenshots: [{
      data: jpeg.toString("base64"),
      displayIndex: 0,
      bounds: { x: 0, y: 0, width: 900, height: 600 },
      imageDimensions: { width: 900, height: 600 },
    }],
    cursorOnScreens: [],
    conversationHistory: [],
    entityMemory: [],
    intent: "chat",
    uiaCatalog: "VISIBLE OCR TEXT:\nQuestion 13\nA man faces North. He turns right, then right again, and finally turns left. Which direction is he facing?\nA. North\nB. South\nC. East\nD. West",
    uiaCount: 0,
  });
  const answer = String(result.answer || "");
  const screenOk = /\beast\b/i.test(answer);
  console.log(`LIVE_SCREEN_REASONING_${screenOk ? "OK" : "FAIL"} status=${result.status} chars=${answer.length} answer=${JSON.stringify(answer.slice(0, 160))}`);
  const circleAnswer = await ai.describeCrop(
    jpeg.toString("base64"),
    900,
    600,
    "VISIBLE OCR TEXT:\nQuestion 13\nA man faces North. He turns right, then right again, and finally turns left. Which direction is he facing?\nA. North\nB. South\nC. East\nD. West",
    ["Question 13", "North", "South", "East", "West"]
  );
  const circleOk = /\beast\b/i.test(circleAnswer);
  console.log(`LIVE_CIRCLE_REASONING_${circleOk ? "OK" : "FAIL"} chars=${circleAnswer.length} answer=${JSON.stringify(circleAnswer.slice(0, 160))}`);
  fixture.destroy();
  app.exit(screenOk && circleOk ? 0 : 1);
}

main().catch((error) => {
  console.error("LIVE_SCREEN_REASONING_FAIL", error && error.message ? error.message : error);
  app.exit(1);
});
