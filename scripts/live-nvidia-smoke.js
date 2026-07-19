/**
 * Live smoke test: NVIDIA NIM vision + grounded JSON parse.
 * Does not print API keys.
 *
 * Usage:
 *   node scripts/live-nvidia-smoke.js
 *   node scripts/live-nvidia-smoke.js meta/llama-3.2-11b-vision-instruct
 */
const fs = require("fs");
const path = require("path");

function loadEnv(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m) env[m[1].trim()] = m[2].trim();
  }
  return env;
}

const env = loadEnv(path.join(process.cwd(), ".env"));
const apiKey = env.NVIDIA_NIM_API_KEY || env.NVIDIA_API_KEY || "";
const modelArg = process.argv[2];
const model =
  modelArg ||
  env.NVIDIA_MODEL ||
  "meta/llama-3.2-11b-vision-instruct";

if (!apiKey) {
  console.log("LIVE_FAIL: no API key in .env");
  process.exit(1);
}

console.log("model:", model);
console.log("key_present: true");

// Stable, valid repository image; avoids malformed tiny-JPEG behavior in vision APIs.
const smokeImagePath = path.join(__dirname, "..", "assets", "icon.png");
if (!fs.existsSync(smokeImagePath)) throw new Error("Neo smoke image is missing");
const imageB64 = fs.readFileSync(smokeImagePath).toString("base64");

const system = [
  "You are a screen companion test.",
  "Reply with ONLY a JSON object (no markdown fences) with keys:",
  "reasoning (string), status (one of: chat, found, not_found, ambiguous),",
  "answer (string), candidates_considered (array of strings), targets (array).",
  "targets items: screen, x, y, label, match_reason, confidence.",
  "For this test use status chat and empty targets.",
].join(" ");

async function callNim(messages, maxTokens = 300) {
  const t0 = Date.now();
  const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: 0.2,
      stream: false,
      messages,
    }),
  });
  const ms = Date.now() - t0;
  const text = await res.text();
  return { res, text, ms };
}

async function main() {
  // 1) Text-only health
  {
    const { res, text, ms } = await callNim(
      [{ role: "user", content: "Reply with the single word: pong" }],
      32
    );
    console.log("text_only http:", res.status, "latency_ms:", ms);
    if (!res.ok) {
      console.log("LIVE_FAIL text_only:", text.slice(0, 500));
      process.exit(2);
    }
  }

  // 2) Vision + structured JSON
  const { res, text, ms } = await callNim(
    [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64," + imageB64 },
          },
          {
            type: "text",
            text:
              'User says: "What do you see briefly?" Screen0 image is 2x2 px. Reply with JSON only.',
          },
        ],
      },
    ],
    400
  );

  console.log("vision_json http:", res.status, "latency_ms:", ms);
  if (!res.ok) {
    console.log("LIVE_FAIL vision_json:", text.slice(0, 600));
    process.exit(3);
  }

  const data = JSON.parse(text);
  const content = data.choices?.[0]?.message?.content;
  const raw = typeof content === "string" ? content : JSON.stringify(content);
  console.log("content_preview:", (raw || "").slice(0, 400).replace(/\n/g, " "));

  const nim = require("../dist/services/nvidia-nim.js");
  if (typeof nim.parseGroundedResponse !== "function") {
    console.log("LIVE_FAIL: parseGroundedResponse missing from dist");
    process.exit(4);
  }

  const grounded = nim.parseGroundedResponse(raw || "", 1);
  console.log(
    "parsed:",
    JSON.stringify({
      status: grounded.status,
      answer: grounded.answer,
      targets: grounded.targets.length,
      reasoning: (grounded.reasoning || "").slice(0, 100),
    })
  );

  // 3) Refine-style crop call (JSON found false is ok)
  {
    const refineSystem =
      'Return ONLY JSON: {"x":int,"y":int,"found":true} or {"found":false}. No other text.';
    const { res: r2, text: t2, ms: ms2 } = await callNim(
      [
        { role: "system", content: refineSystem },
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64," + imageB64 },
            },
            {
              type: "text",
              text:
                'Crop size: 2x2. User query: "Save button". Label: "Save". Return JSON only.',
            },
          ],
        },
      ],
      64
    );
    console.log("refine_style http:", r2.status, "latency_ms:", ms2);
    if (!r2.ok) {
      console.log("LIVE_FAIL refine_style:", t2.slice(0, 400));
      process.exit(5);
    }
    const d2 = JSON.parse(t2);
    const c2 = d2.choices?.[0]?.message?.content;
    console.log(
      "refine_preview:",
      String(c2 || "")
        .slice(0, 200)
        .replace(/\n/g, " ")
    );
  }

  console.log("LIVE_OK");
}

main().catch((e) => {
  console.log("LIVE_FAIL", e.message);
  process.exit(6);
});
