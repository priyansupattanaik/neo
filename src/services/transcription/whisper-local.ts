import { app } from "electron";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawn } from "child_process";
import { TranscriptionProvider } from "./interface";
import { buildWavHeader } from "./wav";

/**
 * Local Whisper transcription — no audio leaves the device.
 * Required for HIPAA mode.
 *
 * Runs whisper.cpp's whisper-cli as a child process. Expects raw 16-bit
 * signed PCM mono 16 kHz audio. Binary + model paths are configurable:
 *
 *   WHISPER_CLI_PATH   — full path to whisper-cli.exe
 *   WHISPER_MODEL_PATH — full path to ggml model file
 *   WHISPER_MODEL      — model filename under models/ (default ggml-base.bin)
 *
 * Default layout (see docs/voice-and-tts.md):
 *   bin/Release/whisper-cli.exe
 *   models/<WHISPER_MODEL>
 */
const WHISPER_TIMEOUT_MS = Number(process.env.WHISPER_TIMEOUT_MS) || 45_000;

export class WhisperLocalProvider implements TranscriptionProvider {
  private audioChunks: Buffer[] = [];
  private partialCallback: ((text: string) => void) | null = null;
  private finalCallback: ((text: string) => void) | null = null;

  async start(): Promise<void> {
    this.audioChunks = [];
  }

  sendAudio(chunk: Buffer): void {
    this.audioChunks.push(chunk);
  }

  async stop(): Promise<string> {
    if (this.audioChunks.length === 0) return "";

    const pcm = Buffer.concat(this.audioChunks);
    this.audioChunks = [];

    const transcript = await this.transcribePcm(pcm);
    this.finalCallback?.(transcript);
    return transcript;
  }

  onPartialTranscript(callback: (text: string) => void): void {
    this.partialCallback = callback;
  }

  onFinalTranscript(callback: (text: string) => void): void {
    this.finalCallback = callback;
  }

  /**
   * Wrap PCM in WAV, spawn whisper-cli, read back the .txt output.
   */
  private async transcribePcm(pcm: Buffer): Promise<string> {
    const appRoot = app.isPackaged
      ? process.resourcesPath
      : path.resolve(__dirname, "..", "..", "..");

    const modelFile =
      process.env.WHISPER_MODEL?.trim() || "ggml-base.bin";
    const whisperExe =
      process.env.WHISPER_CLI_PATH?.trim() ||
      path.join(appRoot, "bin", "Release", "whisper-cli.exe");
    const modelPath =
      process.env.WHISPER_MODEL_PATH?.trim() ||
      path.join(appRoot, "models", modelFile);

    if (!fs.existsSync(whisperExe)) {
      throw new Error(
        `whisper-cli not found at ${whisperExe}. Set WHISPER_CLI_PATH or see docs/voice-and-tts.md.`
      );
    }
    if (!fs.existsSync(modelPath)) {
      throw new Error(
        `Whisper model not found at ${modelPath}. Set WHISPER_MODEL_PATH / WHISPER_MODEL or see docs/voice-and-tts.md.`
      );
    }

    const stamp = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    const wavPath = path.join(os.tmpdir(), `neo-${stamp}.wav`);
    const outBase = wavPath.replace(/\.wav$/, "");
    const txtPath = outBase + ".txt";

    const header = buildWavHeader(pcm.length);
    fs.writeFileSync(wavPath, Buffer.concat([header, pcm]));

    return new Promise<string>((resolve, reject) => {
      const args = [
        "-m", modelPath,
        "-l", "auto",
        "-f", wavPath,
        "-otxt",
        "-of", outBase,
        "-np", // suppress progress output
      ];

      const proc = spawn(whisperExe, args, {
        cwd: path.dirname(whisperExe),
      });

      const cleanup = () => {
        try { fs.unlinkSync(wavPath); } catch { /* ignore */ }
        try { fs.unlinkSync(txtPath); } catch { /* ignore */ }
      };

      const timer = setTimeout(() => {
        proc.kill();
        cleanup();
        reject(new Error(`whisper-cli timed out after ${WHISPER_TIMEOUT_MS / 1000}s`));
      }, WHISPER_TIMEOUT_MS);

      let stderr = "";
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString();
      });
      proc.on("error", (err: Error) => {
        clearTimeout(timer);
        cleanup();
        reject(new Error(`whisper-cli spawn error: ${err.message}`));
      });
      proc.on("close", (code: number | null) => {
        clearTimeout(timer);
        if (code !== 0) {
          cleanup();
          reject(new Error(`whisper-cli exited with code ${code}: ${stderr}`));
          return;
        }
        try {
          const transcript = fs.readFileSync(txtPath, "utf-8").trim();
          cleanup();
          resolve(transcript);
        } catch (err: unknown) {
          cleanup();
          const msg = err instanceof Error ? err.message : String(err);
          reject(new Error(`Could not read whisper output: ${msg}`));
        }
      });
    });
  }
}
