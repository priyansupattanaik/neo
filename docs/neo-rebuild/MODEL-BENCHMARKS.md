# Model and automation benchmarks

Measured on this Windows CPU host on 2026-07-13. These local-model results are historical: the user subsequently requested removal, and all Neo-owned model weights and inference runtimes were deleted after the benchmark. None are bundled or active.

## Local inference

| Path | Model / fixture | Runs | Load | Median | Worst | Result |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| STT | Distil-Whisper distil-large-v3.5 CTranslate2, 8.348 s synthetic SAPI speech | 5 | 3,900 ms | 11,677 ms | 19,101 ms | median WER 0.05; first/last word 5/5 |
| VAD | Silero ONNX, same speech plus equal-duration silence | 5 pairs | included in cold worst | 54.25 ms | 1,870 ms | speech 5/5; silence false activation 0/5 |
| Planner | Qwen3-4B Q4_K_M, five tool-selection cases | 5 | 3,486 ms | 4,547 ms | 6,065 ms | schema 5/5; exact tool 5/5 |
| Question reasoner | Qwen3-4B Q4_K_M, question 13 text | 3 | included in cold worst | 3,557 ms | 8,419 ms | South 3/3 |
| Visible question | Windows OCR plus Qwen text reasoner | 1 | planner cold start included | OCR 1,092 ms | end-to-end about 13.4 s | 37 OCR boxes; “B. South” with correct reasoning |
| Vision fallback | Gemma 3 4B Q4_K_M + F16 projector, Settings screenshot | 3 | 7,142 ms | 11,908 ms | 53,771 ms | valid 3/3; coordinates neutral 3/3 |

STT evidence is synthetic speech, not a user microphone corpus. “Thirteen” normalized to `13`, producing the 0.05 word error rate. CPU real-time factor was roughly 1.40 median and 2.29 worst for the 8.348-second fixture.

The official Qwen3-VL-4B GGUF was downloaded and checksum/revision pinned, but stock llama.cpp b9978 rejects its architecture. Gemma is therefore a slow, on-demand description fallback. Direct visual aptitude/quiz requests explicitly abstain because the fallback previously produced a confident wrong answer; those requests require UIA/OCR text plus the Qwen text reasoner.

Peak RAM/CPU were not instrumented, so no memory ceiling is claimed.

## Windows automation

Fixture: owned Electron accessibility window with ten uniquely named buttons. Fifteen full UIA scan → exact match → semantic invoke → observed title-transition runs.

| Measurement | Median | Worst | Samples |
| --- | ---: | ---: | ---: |
| UIA scan | 84.93 ms | 143.36 ms | 15 |
| Local target match | 0.12 ms | 0.82 ms | 15 |
| Semantic invoke | 28.99 ms | 60.05 ms | 15 |
| Post-action verification | 0.01 ms | 0.02 ms | 15 |
| Total simple action | 117.01 ms | 189.70 ms | 15 |
| Wrong-target rate | 0% | 0 wrong targets | 15 |
| False-success rate | 0% | 0 false successes | 15 |

Generated evidence is intentionally gitignored. Running the benchmark scripts recreates the JSON files under artifacts/.
