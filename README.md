<p align="center">
  <img src="docs/assets/cutline-logo.png" width="72" height="72" alt="Cutline logo">
</p>

<h1 align="center">Cutline</h1>

<p align="center">An open-source video editor for Windows. Edit on a resizable timeline and automate parts of your workflow with AI.</p>

<p align="center"><a href="#download-the-windows-alpha">Download</a> · <a href="https://github.com/ManiraM-1/cutline/contribute">Good first issues</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="LICENSE">License</a> · <a href="PRIVACY.md">Privacy</a></p>

![Cutline cover with a split video timeline and audio waveform](docs/assets/cutline-cover.jpg)

Cutline is in alpha. Use it for short clips and longer recordings such as interviews, tutorials, and screen captures. It’s an independent option alongside editors such as [Instagram Edits](https://edits.instagram.com/desktop/) and [CapCut](https://www.capcut.com/tools/desktop-video-editor).

## What works

- Native Windows desktop shell built with Electron.
- Import common video files such as MP4, MOV, MKV, and WebM, plus audio files such as MP3 and WAV. Preview support depends on the file’s codecs.
- Inspect media with `ffprobe` and preview local video without uploading it.
- Four-track timeline model for overlay, main video, captions, and audio.
- Select, split, trim, move, and remove clips.
- Remove quiet pauses and close timeline gaps with speech detection that runs locally.
- Connect an optional MCP client to inspect footage and propose cuts for review.
- Undo and redo, keyboard playback, split, and delete shortcuts.
- Save and open `.cutline` project files.
- Choose a landscape (16:9), portrait (9:16 or 4:5), or square (1:1) canvas.
- Export the main video track to H.264/AAC MP4 at the project canvas size.
- Loading, empty, error, editing, and export-progress states.

Offline captions, transcript-based editing, and export with mixed audio and overlays are on the [roadmap](ROADMAP.md).

## Download the Windows alpha

[Download Cutline v0.4.0-alpha.1 and watch the demo](https://github.com/ManiraM-1/cutline/releases/tag/v0.4.0-alpha.1).

1. Download the Windows x64 ZIP and extract the entire archive.
2. Install the media tools listed below, then launch `Cutline.exe` from the extracted folder.
3. Import a clip, select **Auto-edit & export**, and choose where to save the MP4.

For alpha feedback, [open an issue](https://github.com/ManiraM-1/cutline/issues/new/choose) with your Windows version, clip format, and the step you were trying. Use synthetic footage or a clip you can share.

## Requirements

- Windows 10 or 11, x64.
- FFmpeg and FFprobe available on `PATH`. The quickest setup is:

```powershell
winget install --id Gyan.FFmpeg -e
```

Restart Cutline after installing FFmpeg so the updated `PATH` is visible.

## Run from source

```powershell
npm ci
npm test
npm run dev
```

Use Node.js 22.12 or later for development. To explore the renderer with synthetic footage, run `npm run demo` and open `http://127.0.0.1:5173/?demo=1`.

Build the Windows x64 application folder:

```powershell
npm run package:win:dir
```

The executable and its supporting files appear in `release/win-unpacked/`.

## Adjust your workspace

- Drag the handle just above the timeline down for a larger preview or up for more track space.
- Drag the vertical handles between the viewer and the side panels to resize Media and Inspector. The preview fits the full image inside the space available.
- Open **Workspace layout** in the top toolbar to show or hide panels, adjust sizes with sliders, or reset the layout. Cutline remembers panel sizes on this computer. In narrower windows, use this menu to open either side panel over the viewer.
- Focus a divider and use the arrow keys to resize it. Press Enter or double-click to reset that divider.

## Automatically remove pauses and gaps

1. Open Cutline and import your raw videos. Place them in order on the main video track.
2. Click **Remove pauses** to scan and edit the timeline. Use **Auto-edit & export** to choose an MP4 destination and let Cutline complete both steps.
3. Use **Undo** to restore the complete previous timeline. **Cancel** stops an in-progress job without applying its edits.

The bundled [Silero speech model](https://github.com/snakers4/silero-vad/tree/v6.2.3) runs locally using ONNX Runtime. Cutline looks for pauses of at least about half a second with low audio levels, leaves padding around nearby speech, and closes empty timeline gaps. Clips with no audible content are preserved as possible B-roll. The original media files stay untouched. An MCP client, an API key, and an internet connection are optional for the built-in workflow.

Automatic editing currently works on non-overlapping clips on the main video track. A timeline with separate audio, overlays, or captions needs manual editing. Background music and other audible sounds can keep a speech pause from being cut.

## Edit with an AI client

1. Open Cutline and import one video with audio. For this release, use a project with only main-track clips.
2. Open **Connect AI** and enable the server. Give a local Streamable HTTP MCP client the displayed endpoint and the bearer token. **Copy JSON** supplies a configuration example. Use the configuration format supported by your client.
3. Ask your client to run this workflow:

   > Inspect the clips in Cutline. Find the first clip's pauses, then propose a tighter cut with the timeline ranges to keep. Leave a little space around the speech. Send it to Cutline for me to review before applying it.

4. Review the keep ranges and duration in Cutline. Select **Apply cuts** or **Dismiss plan**. The complete edit is one undo step. The client can check the decision through `getCutPlan`, inspect the updated timeline, and export to a new MP4 at a path you give it.

`sampleFrames` returns actual PNG frames to clients that support MCP image content. `findPauses` measures low audio levels and `detectCuts` flags visual shot changes. These two signals are FFmpeg heuristics. The connected AI supplies the reasoning. Cutline does not upload media itself. A connected AI client can send returned frames and metadata to its provider.

The server is off by default and listens only on `127.0.0.1` when enabled. The bearer token grants editing and local media access to a trusted client.

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play or pause |
| S | Split the selected clip at the playhead |
| Delete or Backspace | Remove the selected clip |
| Ctrl+Z | Undo |
| Ctrl+Y or Ctrl+Shift+Z | Redo |

## Current export boundary

Version 0.4 exports the main video track to H.264/AAC and represents unclosed gaps as black and silence. It rejects overlapping main-track clips. MCP export also rejects projects with non-main tracks and only creates new output files. Full compositing, separate audio mixing, overlays, captions, and transform keyframes remain unimplemented.

## Architecture

- `src/`: React editor UI and immutable project state.
- `electron/main.cjs`: Windows dialogs, local-media protocol, project persistence, FFprobe inspection, and FFmpeg export.
- `electron/preload.cjs`: narrow IPC bridge; renderer code has no Node access.
- `electron/automation.cjs`: token-authenticated MCP endpoint and tool validation.
- `electron/media-analysis.cjs`: pause detection, shot changes, and source frame sampling.
- `electron/speech-pauses.cjs` and `electron/auto-edit.cjs`: local voice activity detection and automatic timeline edits.
- `src/cut-plan.js`: reviewable range edits and ripple behavior for main-track clips.
- `public/sample.mp4`: generated demonstration material used only by browser demo mode.

Security defaults include context isolation, disabled renderer Node integration, a sandboxed renderer, and a custom secure protocol for explicitly imported local media.

## License

Cutline source code is subject to the terms of the Mozilla Public License, version 2.0. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md) for the separately licensed assets and runtime components.

## Clean-room boundary

Cutline is an independent project. The implementation uses original code and assets or clearly licensed dependencies. Its optional automation interface follows public interoperability documentation.
