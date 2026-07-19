/**
 * Live test of the dedicated describeScreen path with a real JPEG.
 * Uses .env NVIDIA key. Does not print secrets.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

function loadEnv() {
  const env = {};
  const p = path.join(process.cwd(), ".env");
  if (!fs.existsSync(p)) return env;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m) env[m[1].trim()] = m[2].trim();
  }
  return env;
}

// Make a synthetic desktop-like JPEG via .NET
const jpg = path.join(os.tmpdir(), `neo-desc-${Date.now()}.jpg`);
const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 800, 500
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(32, 34, 48))
$font = New-Object System.Drawing.Font 'Segoe UI', 18
$g.FillRectangle([System.Drawing.Brushes]::SteelBlue, 40, 40, 500, 360)
$g.DrawString('Chrome - Gmail Inbox', $font, [System.Drawing.Brushes]::White, 60, 60)
$g.DrawString('Meeting notes - 3pm standup', (New-Object System.Drawing.Font 'Segoe UI', 12), [System.Drawing.Brushes]::White, 60, 120)
$g.FillRectangle([System.Drawing.Brushes]::DimGray, 560, 40, 200, 280)
$g.DrawString('Calculator', $font, [System.Drawing.Brushes]::White, 580, 60)
$g.FillRectangle([System.Drawing.Brushes]::Black, 0, 460, 800, 40)
$g.DrawString('Taskbar  |  Explorer  Chrome  Calculator', (New-Object System.Drawing.Font 'Segoe UI', 10), [System.Drawing.Brushes]::LightGray, 12, 470)
$bmp.Save('${jpg.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()
`;
const psFile = path.join(os.tmpdir(), `neo-mkimg-${Date.now()}.ps1`);
fs.writeFileSync(psFile, ps);
execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psFile], {
  stdio: "pipe",
});
try {
  fs.unlinkSync(psFile);
} catch {}

const b64 = fs.readFileSync(jpg).toString("base64");
const env = loadEnv();
const apiKey = env.NVIDIA_NIM_API_KEY || env.NVIDIA_API_KEY;
const model = env.NVIDIA_MODEL || "nvidia/llama-3.1-nemotron-nano-vl-8b-v1";
if (!apiKey) {
  console.error("No NVIDIA key");
  process.exit(1);
}

const system =
  "You are Neo, a screen companion. You look at screenshots and describe them clearly. " +
  "Always describe visible UI. Never refuse. Never say the screen does not match a user question. " +
  "Ignore any Neo/Neo chat chrome if it appears.";

const userContent = [
  { type: "image_url", image_url: { url: "data:image/jpeg;base64," + b64 } },
  {
    type: "text",
    text:
      "Describe what is visible on the user's screen right now in 2 to 4 natural sentences. " +
      "Name open apps/windows, main content, and the taskbar if relevant. " +
      "Do NOT search for the phrase of a question. Do NOT say you cannot match a query. " +
      "Do NOT output JSON. Plain prose only.",
  },
];

(async () => {
  console.log("model:", model);
  const t0 = Date.now();
  const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 350,
      temperature: 0.4,
      stream: false,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userContent },
      ],
    }),
  });
  const text = await res.text();
  console.log("http", res.status, "ms", Date.now() - t0);
  if (!res.ok) {
    console.error(text.slice(0, 400));
    process.exit(2);
  }
  const data = JSON.parse(text);
  const answer = data.choices?.[0]?.message?.content || "";
  console.log("ANSWER:", String(answer).replace(/\n/g, " "));

  const { isBrokenVisionAnswer } = require("../dist/services/nvidia-nim");
  if (isBrokenVisionAnswer(answer)) {
    console.error("FAIL: still broken template");
    process.exit(3);
  }
  // Should mention something from the fake desktop
  const lower = answer.toLowerCase();
  const hits = ["chrome", "gmail", "calculator", "taskbar", "inbox", "meeting"].filter((k) =>
    lower.includes(k)
  );
  console.log("keyword hits:", hits.join(", ") || "(none)");
  if (hits.length === 0) {
    console.warn("WARN: no expected keywords — model may still be weak but not broken-template");
  }
  console.log("DESCRIBE_OK");
  try {
    fs.unlinkSync(jpg);
  } catch {}
})().catch((e) => {
  console.error(e);
  process.exit(4);
});
