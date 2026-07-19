# Audio diagnosis

Current profile note (2026-07-13): the local Faster-Whisper and Silero runtimes described below were removed at the user's request. Neo is now configured for Groq transcription and Cartesia speech; the measurements remain historical diagnostic evidence.

## Root cause and repair

The former renderer-dependent WebM path could lose boundary audio, assume the wrong channel/rate, and reject quiet speech by RMS. Neo now captures the selected endpoint with the bundled WASAPI helper, validates PCM/Float32/WAVE_FORMAT_EXTENSIBLE input, downmixes and resamples to 16 kHz mono, uses Silero for speech detection, and keeps RMS only as a meter.

Settings now provides an interactive microphone diagnostic:

- enumerate and select the Windows microphone;
- record up to 15 seconds through the native helper;
- show native/output format, duration, peak, clipping, RMS, VAD, transcript, model, and latency;
- play “raw” timing/rate/channels after only sample-format conversion to PCM16;
- play the processed 16 kHz mono buffer;
- stop playback and delete opt-in retained captures.

The sample-format conversion is required because Windows `SoundPlayer` rejects extensible/float WAV files. Playback now uses the existing bounded native PCM command instead.

## Verified evidence

- Real endpoint enumeration found two devices.
- Real 3.5-second WASAPI capture on the selected device produced 16 kHz mono and was correctly classified as silence on the latest run.
- Raw and processed playback both started through the native helper and stopped cleanly.
- Float32/extensible decode, PCM stereo downmix, 44.1/48 kHz resampling, clipping metrics, malformed WAV rejection, cleanup, and cancellation pass.
- Silero is locally ready: five synthetic speech detections passed and five silence samples produced zero false activations; median 54.25 ms, cold worst 1,870 ms.
- Faster-Whisper is locally ready: five synthetic runs produced median WER 0.05 with all first/last words retained; median 11,677 ms, worst 19,101 ms.

## Remaining manual boundary

The latest physical capture was near-silent, so a user-spoken microphone corpus has not proved first-word/last-word loss, proper-noun accuracy, silence hallucination rate, or subjective raw-versus-processed quality. Synthetic speech and actual device capture/playback are proven separately; they must not be presented as a completed human-voice acceptance test.
