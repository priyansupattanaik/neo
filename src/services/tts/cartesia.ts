import { TTSProvider } from "./interface";
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DEFAULT_CARTESIA_FEMALE_VOICE_ID } from "../../main/settings";

const SAMPLE_RATE = 44100;

/**
 * Optional Cartesia Sonic TTS; never used as Neo identity.
 *
 * Note: Cartesia often returns a "streaming" WAV where the RIFF size is
 * 0xFFFFFFFF. Windows System.Media.SoundPlayer rejects that as invalid.
 * We rewrite the header (or wrap raw PCM) before playback.
 */
export class CartesiaTTS implements TTSProvider {
  private apiKey: string;
  private voiceId: string;
  private modelId: string;
  private abortController: AbortController | null = null;
  private currentProcess: ReturnType<typeof execFile> | null = null;
  private stopped = false;

  constructor(apiKey: string, voiceId: string, modelId: string) {
    this.apiKey = (apiKey || "").trim();
    this.voiceId = (voiceId || "").trim() || DEFAULT_CARTESIA_FEMALE_VOICE_ID;
    this.modelId = (modelId || "").trim() || "sonic-3.5";
  }

  async speak(text: string): Promise<void> {
    this.stop();
    this.stopped = false;

    const clean = (text || "")
      .replace(/\s+/g, " ")
      .replace(/[✓✗]/g, "")
      .trim();
    if (!clean) return;

    if (!this.apiKey) {
      throw new Error(
        "Cartesia API key missing. Set CARTESIA_API_KEY in .env (https://play.cartesia.ai)"
      );
    }

    this.abortController = new AbortController();

    try {
      console.log(
        `[TTS/Cartesia] model=${this.modelId} voice=${this.voiceId.slice(0, 8)}… chars=${clean.length}`
      );

      // Prefer raw PCM so we own a correct WAV header (avoids 0xFFFFFFFF RIFF size)
      const response = await fetch("https://api.cartesia.ai/tts/bytes", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Cartesia-Version": "2026-03-01",
        },
        body: JSON.stringify({
          model_id: this.modelId,
          transcript: clean.slice(0, 2000),
          voice: {
            mode: "id",
            id: this.voiceId,
          },
          language: "en",
          generation_config: {
            volume: 1.0,
            speed: 0.95,
            emotion: "calm",
          },
          output_format: {
            container: "raw",
            encoding: "pcm_s16le",
            sample_rate: SAMPLE_RATE,
          },
        }),
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        // Fallback: try wav container if raw rejected
        const errText = await response.text();
        if (response.status === 400 || response.status === 422) {
          console.warn(
            `[TTS/Cartesia] raw format rejected (${response.status}), retrying wav…`
          );
          return await this.speakWithWavContainer(clean);
        }
        throw new Error(
          `Cartesia TTS error (${response.status}): ${errText.slice(0, 400)}`
        );
      }

      const pcm = Buffer.from(await response.arrayBuffer());
      if (pcm.length < 64) {
        throw new Error("Cartesia returned empty audio");
      }

      // If API still returned a RIFF header, normalize it
      const wav = looksLikeRiff(pcm)
        ? normalizeWavBuffer(pcm, SAMPLE_RATE)
        : pcmToWav(pcm, SAMPLE_RATE);

      await this.playWavBuffer(wav);
      console.log("[TTS/Cartesia] playback finished");
    } catch (err) {
      if (this.stopped) return;
      if (err instanceof Error && err.name === "AbortError") return;
      console.error(
        "[TTS/Cartesia] failed:",
        err instanceof Error ? err.message : err
      );
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  /** Retry path when raw is unsupported — fix streaming WAV header. */
  private async speakWithWavContainer(clean: string): Promise<void> {
    const response = await fetch("https://api.cartesia.ai/tts/bytes", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Cartesia-Version": "2026-03-01",
      },
      body: JSON.stringify({
        model_id: this.modelId,
        transcript: clean.slice(0, 2000),
        voice: { mode: "id", id: this.voiceId },
        language: "en",
        generation_config: {
          volume: 1.0,
          speed: 0.95,
          emotion: "calm",
        },
        output_format: {
          container: "wav",
          encoding: "pcm_s16le",
          sample_rate: SAMPLE_RATE,
        },
      }),
      signal: this.abortController?.signal,
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(
        `Cartesia TTS error (${response.status}): ${error.slice(0, 400)}`
      );
    }

    const audioBuffer = Buffer.from(await response.arrayBuffer());
    if (audioBuffer.length < 100) {
      throw new Error("Cartesia returned empty audio");
    }

    const wav = normalizeWavBuffer(audioBuffer, SAMPLE_RATE);
    await this.playWavBuffer(wav);
    console.log("[TTS/Cartesia] playback finished (wav container)");
  }

  private playWavBuffer(wav: Buffer): Promise<void> {
    const tmpFile = path.join(
      os.tmpdir(),
      `neo-cartesia-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`
    );
    fs.writeFileSync(tmpFile, wav);

    // Duration from PCM data (16-bit mono)
    const dataSize = Math.max(0, wav.length - 44);
    const seconds = Math.max(0.5, dataSize / (SAMPLE_RATE * 2) + 0.35);

    return new Promise((resolve, reject) => {
      // MediaPlayer handles standard WAV reliably; wait by computed duration
      const script = [
        "Add-Type -AssemblyName PresentationCore",
        `$path = '${tmpFile.replace(/'/g, "''")}'`,
        "$p = New-Object System.Windows.Media.MediaPlayer",
        "$p.Open([Uri]$path)",
        // Wait until media opens (up to 2s)
        "$deadline = [Environment]::TickCount + 2000",
        "while (-not $p.NaturalDuration.HasTimeSpan -and [Environment]::TickCount -lt $deadline) { Start-Sleep -Milliseconds 30 }",
        "$p.Play()",
        // Prefer actual duration when available
        `if ($p.NaturalDuration.HasTimeSpan) { Start-Sleep -Milliseconds ([int]($p.NaturalDuration.TimeSpan.TotalMilliseconds + 200)) } else { Start-Sleep -Milliseconds ${Math.ceil(seconds * 1000)} }`,
        "$p.Stop()",
        "$p.Close()",
      ].join("; ");

      this.currentProcess = execFile(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        {
          timeout: Math.ceil(seconds * 1000) + 15000,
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
            // Last resort: SoundPlayer on the fixed WAV
            this.playWithSoundPlayer(tmpFile, wav)
              .then(resolve)
              .catch(reject);
            return;
          }
          resolve();
        }
      );
    });
  }

  private playWithSoundPlayer(tmpFile: string, wav: Buffer): Promise<void> {
    // File may have been deleted; rewrite
    try {
      fs.writeFileSync(tmpFile, wav);
    } catch {
      /* ignore */
    }
    return new Promise((resolve, reject) => {
      const script = [
        "Add-Type -AssemblyName System.Windows.Forms",
        `$p = New-Object System.Media.SoundPlayer '${tmpFile.replace(/'/g, "''")}'`,
        "$p.PlaySync()",
      ].join("; ");
      execFile(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        { timeout: 180000, windowsHide: true },
        (error) => {
          try {
            fs.unlinkSync(tmpFile);
          } catch {
            /* ignore */
          }
          if (error && !error.killed) reject(error);
          else resolve();
        }
      );
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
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

function looksLikeRiff(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE"
  );
}

/**
 * Cartesia streaming WAVs often set RIFF/data sizes to 0xFFFFFFFF.
 * Rebuild a canonical 16-bit mono WAV that Windows will play.
 */
function normalizeWavBuffer(buf: Buffer, sampleRate: number): Buffer {
  if (!looksLikeRiff(buf)) {
    return pcmToWav(buf, sampleRate);
  }

  // Find "data" chunk
  let offset = 12;
  let pcm: Buffer | null = null;
  let rate = sampleRate;
  let channels = 1;
  let bits = 16;

  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    let size = buf.readUInt32LE(offset + 4);
    // Streaming: size may be 0xFFFFFFFF — take rest of file
    if (size === 0xffffffff) {
      size = buf.length - offset - 8;
    }
    const dataStart = offset + 8;
    const dataEnd = Math.min(buf.length, dataStart + size);

    if (id === "fmt " && dataEnd - dataStart >= 16) {
      channels = buf.readUInt16LE(dataStart + 2);
      rate = buf.readUInt32LE(dataStart + 4);
      bits = buf.readUInt16LE(dataStart + 14);
    } else if (id === "data") {
      pcm = buf.subarray(dataStart, dataEnd);
      break;
    }

    // Chunks are word-aligned
    offset = dataStart + size + (size % 2);
    if (size === 0) break;
  }

  if (!pcm || pcm.length < 2) {
    // Strip RIFF header heuristically: skip first 44 bytes if present
    if (buf.length > 44) {
      return pcmToWav(buf.subarray(44), sampleRate);
    }
    return pcmToWav(buf, sampleRate);
  }

  // Only handle mono 16-bit (our request); if stereo, take as-is into header
  if (bits !== 16) {
    // Still wrap bytes — better than invalid header
    return pcmToWav(pcm, rate || sampleRate, channels || 1);
  }
  return pcmToWav(pcm, rate || sampleRate, channels || 1);
}

/** Build a correct PCM16 WAV (Windows SoundPlayer / MediaPlayer safe). */
function pcmToWav(
  pcm: Buffer,
  sampleRate: number,
  channels = 1
): Buffer {
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcm.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcm]);
}
