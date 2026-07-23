/**
 * UNUSED by createTTSProvider (Fish → Kokoro → SAPI chain). Kept for optional re-enable.
 * Free TTS providers (no paid API keys).
 * - WinRtTTS: Windows.Media.SpeechSynthesis (Win10/11, usually less robotic)
 * - Falls back to classic SAPI LocalTTS
 */
import { TTSProvider } from "./interface";
import { LocalTTS } from "./local";
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

function truncateForSpeech(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const sentence = slice.match(/^[\s\S]+?[.!?]\s/)?.[0];
  return (sentence || slice).trim() + "…";
}

/**
 * Free local neural-capable path via Windows Runtime SpeechSynthesis.
 * Faster and more natural than classic robotic SAPI on most Win10/11 machines.
 */
export class WinRtTTS implements TTSProvider {
  private fallback = new LocalTTS({ rate: 3 });
  private currentProcess: ReturnType<typeof execFile> | null = null;
  private aborted = false;

  async speak(text: string): Promise<void> {
    this.stop();
    this.aborted = false;
    const clean = truncateForSpeech(
      (text || "").replace(/\s+/g, " ").trim(),
      360
    );
    if (!clean) return;

    try {
      await this.speakWinRt(clean);
    } catch (err) {
      console.warn(
        "[Neo] WinRT TTS failed, classic SAPI:",
        err instanceof Error ? err.message : err
      );
      if (!this.aborted) await this.fallback.speak(clean);
    }
  }

  stop(): void {
    this.aborted = true;
    if (this.currentProcess) {
      try {
        this.currentProcess.kill();
      } catch {
        /* ignore */
      }
      this.currentProcess = null;
    }
    this.fallback.stop();
  }

  private speakWinRt(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const wav = path.join(os.tmpdir(), `neo-winrt-${Date.now()}.wav`);
      const escaped = text.replace(/'/g, "''");
      const wavEsc = wav.replace(/'/g, "''");
      const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$synth.Options.SpeakingRate = 1.2
$stream = Await ($synth.SynthesizeTextToStreamAsync('${escaped}')) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$reader = [Windows.Storage.Streams.DataReader]::new($stream)
$reader.InputStreamOptions = [Windows.Storage.Streams.InputStreamOptions]::Partial
$load = Await ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
$bytes = New-Object byte[] $stream.Size
$reader.ReadBytes($bytes)
[System.IO.File]::WriteAllBytes('${wavEsc}', $bytes)
$player = New-Object System.Media.SoundPlayer '${wavEsc}'
$player.PlaySync()
Remove-Item -Force '${wavEsc}' -ErrorAction SilentlyContinue
`;
      const tmpPs = path.join(os.tmpdir(), `neo-winrt-tts-${Date.now()}.ps1`);
      fs.writeFileSync(tmpPs, ps, "utf8");
      this.currentProcess = execFile(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmpPs],
        { timeout: 90000, windowsHide: true },
        (err) => {
          this.currentProcess = null;
          try {
            fs.unlinkSync(tmpPs);
          } catch {
            /* ignore */
          }
          if (err && !(err as { killed?: boolean }).killed) reject(err);
          else resolve();
        }
      );
    });
  }
}

/** Alias used in settings as free "edge/natural" voice. */
export class EdgeTTS extends WinRtTTS {}
