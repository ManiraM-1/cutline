# Cutline roadmap

## Windows alpha

- Make the import-to-export path reliable on clean Windows installations.
- Recover unsaved timeline edits after an unexpected exit.
- Improve coverage for quiet speech, B-roll, rotated footage, and different microphone levels.

## Automatic editing

- Improve offline captions with language selection in the editor, caption styling, and SRT interchange.
- Let users edit a rough cut by selecting parts of a transcript.
- Extend reviewable cut plans to preserve the alignment of captions, overlays, and music.

## Editing priorities from OpenShot 4.3

[OpenShot 4.3 release notes](https://github.com/OpenShot/openshot-qt/releases/tag/v4.3.0) · [OpenShot feature reference](https://www.openshot.org/features/)

| Capability | What it helps with | Cutline status and next step |
| --- | --- | --- |
| Multitrack compositing and precise timeline navigation | Finish tutorials, interviews, and screen recordings in one project. | Picture overlays, stills, titles, captions, audio mixing, waveforms, scrubbing, and drag-edge scrolling are available in the source build. Add more tracks and thumbnail strips next. |
| Project recovery, relinking, and portable settings | Keep long projects recoverable when a drive moves or the editor closes unexpectedly. | Project replacement is atomic. Add recovery snapshots, missing-media relinking, and portable preferences. |
| Text styling, animation, and transition patterns | Make titles readable and control how each shot enters or leaves. | Time captions and centered titles, add cross-dissolves and dips to black, and animate position and scale with linear keyframes. Add more styles, opacity, rotation, and easing. |
| Audio effects and visualization | Clean up speech, control music, and monitor levels while editing. | Per-clip volume and timeline waveforms are available. Add audio separation, noise reduction, fades, and loudness meters. |
| Color, masks, and effects | Match footage from multiple cameras or isolate part of a shot. | Exposure, contrast, saturation, and imported 3D LUTs work in preview and export. Clip scopes show RGB histograms and luma waveforms. Add color wheels, curves, chroma key, and interactive masks. |
| Recording, optimized previews, and GPU processing | Capture screen, webcam, and microphone and keep higher-resolution edits responsive. | Screen, webcam, and microphone recording are available. Windows export supports hardware H.264 encoding, Direct3D 11 decoding for compatible H.264, and OpenCL compositing for static overlays, with CPU fallback. Add proxy previews, region capture, and more GPU effects. |
| Automation CLI and optional AI workflows | Automate repetitive assembly and finishing tasks. | MCP supports reviewable transcript cuts, offline transcription, grading and scopes, imported LUTs, recording requests, and export with encoder and processing selection. Add batch jobs and optional advanced models. |
| Interchange and cross-platform support | Move projects between tools and collaborate across operating systems. | Start with subtitle and edit-list interchange. Evaluate macOS and Linux after stabilizing Windows. |

## Good first contributions

- Add a synthetic regression fixture for a media or timeline edge case.
- Improve a keyboard shortcut or a focus indicator in the editor.
- Clarify a failure message and include the steps needed to recover.
