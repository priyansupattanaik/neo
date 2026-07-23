import { TTSProvider } from "./interface";
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export interface LocalTTSOptions {
  /** SAPI rate -10..10. Higher = faster. Default 3 (snappy). */
  rate?: number;
}

/**
 * Used as last-resort PowerShell SAPI fallback in createTTSProvider chain.
 * Local TTS using Windows SAPI via PowerShell.
 * Free, offline, low latency. Prefer natural installed voices when available.
 */
export class LocalTTS implements TTSProvider {
  private currentProcess: ReturnType<typeof execFile> | null = null;
  private rate: number;

  constructor(opts?: LocalTTSOptions) {
    this.rate = opts?.rate ?? 3;
  }

  async speak(text: string, _opts?: unknown): Promise<void> {
    this.stop();
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;

    // Speak a shorter clip for speed; UI still shows full answer.
    const spoken =
      clean.length > 360
        ? clean.slice(0, 360).replace(/\s+\S*$/, "") + "…"
        : clean;

    const escaped = spoken.replace(/'/g, "''");
    const rate = Math.max(-10, Math.min(10, this.rate));

    const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = ${rate}
$synth.Volume = 100
# Prefer more natural installed voices when present
$preferred = @('Microsoft Zira Desktop','Microsoft Aria Online','Microsoft Jenny Online','Microsoft Guy Online','Microsoft David Desktop')
foreach ($name in $preferred) {
  $v = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -eq $name -and $_.Enabled }
  if ($v) { $synth.SelectVoice($name); break }
}
if (-not $synth.Voice) {
  try { $synth.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female) } catch {}
}
$synth.Speak('${escaped}')
`;

    const tmpPs = path.join(os.tmpdir(), `neo-sapi-${Date.now()}.ps1`);
    fs.writeFileSync(tmpPs, ps, "utf8");

    return new Promise((resolve, reject) => {
      this.currentProcess = execFile(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpPs],
        { timeout: 120000, windowsHide: true },
        (error) => {
          this.currentProcess = null;
          try {
            fs.unlinkSync(tmpPs);
          } catch {
            /* ignore */
          }
          if (error && !(error as { killed?: boolean }).killed) {
            reject(error);
          } else {
            resolve();
          }
        }
      );
    });
  }

  stop(): void {
    if (this.currentProcess) {
      try {
        this.currentProcess.kill();
      } catch {
        /* ignore */
      }
      this.currentProcess = null;
    }
  }
}
