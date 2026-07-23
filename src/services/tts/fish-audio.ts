/**
 * Fish Audio TTS — https://fish.audio
 * API: POST https://api.fish.audio/v1/tts
 * Auth: Authorization: Bearer $FISH_API_KEY
 * Docs: https://docs.fish.audio/developer-guide/getting-started/quickstart
 */
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { TTSProvider } from "./interface";

const DEFAULT_MODEL = "s2-pro";

export class FishAudioTTS implements TTSProvider {
  private apiKey: string;
  private model: string;
  private referenceId: string;
  private currentProcess: ReturnType<typeof execFile> | null = null;
  private stopped = false;
  private abortController: AbortController | null = null;

  constructor(apiKey: string, model?: string, referenceId?: string) {
    this.apiKey = (apiKey || "").trim();
    this.model = (model || "").trim() || DEFAULT_MODEL;
    this.referenceId = (referenceId || "").trim();
  }

  async speak(text: string): Promise<void> {
    this.stop();
    this.stopped = false;
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    if (!this.apiKey) throw new Error("Fish Audio API key missing (FISH_API_KEY)");

    this.abortController = new AbortController();
    const body: Record<string, unknown> = {
      text: clean.slice(0, 2000),
      format: "mp3",
    };
    if (this.referenceId) body.reference_id = this.referenceId;

    const response = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        model: this.model,
      },
      body: JSON.stringify(body),
      signal: this.abortController.signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(
        `Fish Audio TTS error (${response.status}): ${errText.slice(0, 400)}`
      );
    }

    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length < 64) throw new Error("Fish Audio returned empty audio");

    await this.playMp3(audio);
  }

  stop(): void {
    this.stopped = true;
    try {
      this.abortController?.abort();
    } catch {
      /* ignore */
    }
    this.abortController = null;
    if (this.currentProcess && !this.currentProcess.killed) {
      try {
        this.currentProcess.kill();
      } catch {
        /* ignore */
      }
    }
    this.currentProcess = null;
  }

  private playMp3(mp3: Buffer): Promise<void> {
    const tmpFile = path.join(
      os.tmpdir(),
      `neo-fish-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp3`
    );
    fs.writeFileSync(tmpFile, mp3);
    // Rough duration estimate: ~12 kbps speech average → conservative wait
    const seconds = Math.max(0.8, Math.min(120, mp3.length / 4000 + 0.4));

    return new Promise((resolve, reject) => {
      const script = [
        "Add-Type -AssemblyName PresentationCore",
        `$path = '${tmpFile.replace(/'/g, "''")}'`,
        "$p = New-Object System.Windows.Media.MediaPlayer",
        "$p.Open([Uri]$path)",
        "$deadline = [Environment]::TickCount + 3000",
        "while (-not $p.NaturalDuration.HasTimeSpan -and [Environment]::TickCount -lt $deadline) { Start-Sleep -Milliseconds 30 }",
        "$p.Play()",
        `if ($p.NaturalDuration.HasTimeSpan) { Start-Sleep -Milliseconds ([int]($p.NaturalDuration.TimeSpan.TotalMilliseconds + 250)) } else { Start-Sleep -Milliseconds ${Math.ceil(seconds * 1000)} }`,
        "$p.Stop()",
        "$p.Close()",
      ].join("; ");

      this.currentProcess = execFile(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        {
          timeout: Math.ceil(seconds * 1000) + 20000,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        },
        (error) => {
          this.currentProcess = null;
          try {
            fs.unlinkSync(tmpFile);
          } catch {
            /* ignore */
          }
          if (this.stopped) {
            resolve();
            return;
          }
          if (error && !error.killed) {
            reject(error);
            return;
          }
          resolve();
        }
      );
    });
  }
}
