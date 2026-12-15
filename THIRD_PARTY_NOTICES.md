# Third-party notices

Cutline’s source code follows the license at the root of this repository. The components below retain their own licenses.

| Component | License and provenance |
| --- | --- |
| Silero VAD 6.2.3 | MIT. The upstream model and license are included in `electron/models/`. [Upstream release](https://github.com/snakers4/silero-vad/tree/v6.2.3) |
| Mona Sans | SIL Open Font License 1.1. The upstream variable WOFF2 and OFL text are included in `public/fonts/`. [Pinned source revision](https://github.com/github/mona-sans/tree/4bc6ba8b354c36b4fb66d32cd67b4c1f2beb0a06) |
| ONNX Runtime 1.31.1 | MIT. The Windows archive includes the CPU runtime and Node binding. Its [MIT license](licenses/onnxruntime-MIT.txt) and [versioned third-party notices](licenses/onnxruntime-1.31.1-ThirdPartyNotices.txt) are in `licenses/`. [Upstream source](https://github.com/microsoft/onnxruntime/tree/v1.31.1) |
| Electron and Chromium | Electron is MIT. Electron and Chromium notices are included in the Windows application folder by the upstream Electron distribution. [Electron license](https://github.com/electron/electron/blob/main/LICENSE) |
| whisper.cpp and Whisper base model | MIT. Optional offline caption setup downloads the upstream Windows x64 runtime and multilingual `ggml-base-q5_1.bin` model. [Runtime and source](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.4) · [Model source and license](https://huggingface.co/ggerganov/whisper.cpp) |
| FFmpeg and FFprobe | Installed separately and invoked as local commands. The terms for the chosen FFmpeg build apply to that build. [FFmpeg licensing](https://ffmpeg.org/legal.html) |

The demo video is a synthetic Cutline fixture. Package dependencies are listed in `package-lock.json`.

Before publishing Windows binaries, verify and include the complete notices for the exact native binaries in the package and link the matching Cutline source tag.
