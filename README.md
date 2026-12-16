<p align="center">
  <img src="docs/assets/cutline-logo.png" width="72" height="72" alt="Cutline logo">
</p>

<h1 align="center">Cutline</h1>

<p align="center">An open-source video editor for Windows. Edit on a resizable timeline and automate parts of your workflow with AI.</p>

<p align="center"><a href="#download-the-windows-alpha">Download</a> · <a href="https://github.com/ManiraM-1/cutline/contribute">Good first issues</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="LICENSE">License</a> · <a href="PRIVACY.md">Privacy</a></p>

![Cutline cover with a split video timeline and audio waveform](docs/assets/cutline-cover.jpg)

Cutline is in alpha. Use it for short clips and longer recordings such as interviews, tutorials, and screen captures. It’s an independent option alongside editors such as [Instagram Edits](https://edits.instagram.com/desktop/) and [CapCut](https://www.capcut.com/tools/desktop-video-editor).

## What works in the current source build

- Native Windows desktop shell built with Electron.
- Import common video and audio formats, plus PNG and JPEG stills. Video preview support depends on the codec.
- Inspect media with `ffprobe` and preview local video without uploading it.
- Edit video, picture overlays, titles, captions, and separate audio. Add overlay and audio tracks as the project grows.
- Scrub the ruler, read audio waveforms, and split, trim, move, or remove clips. The timeline scrolls as you drag a clip near its edges.
- Remove quiet pauses and close timeline gaps with speech detection that runs locally.
- Connect an optional MCP client to inspect footage and propose cuts for review.
- Undo and redo, keyboard playback, split, and delete shortcuts.
- Save and open `.cutline` project files. Cutline writes a complete replacement file before updating the previous save.
- Choose a landscape (16:9), portrait (9:16 or 4:5), or square (1:1) canvas.
- Generate editable captions from speech locally, add visual transitions, and animate clip position or scale.
- Grade video, stills, and overlays with exposure, contrast, and saturation controls.
- Record a monitor, an app window, or a webcam. Capture the screen and webcam together for picture-in-picture, with an optional microphone.
- Export the layered composition and mixed audio to H.264/AAC MP4 with automatic hardware encoder detection and CPU fallback.
- Loading, empty, error, editing, and export-progress states.

The [roadmap](ROADMAP.md) tracks upcoming editing, automation, and performance work.

## Download the Windows alpha

[Download Cutline v0.5.0-alpha.1](https://github.com/ManiraM-1/cutline/releases/tag/v0.5.0-alpha.1).

1. Download the portable Windows x64 executable. If you choose the ZIP, extract the entire archive and use `Cutline.exe` inside it.
2. Install the media tools listed below, then launch Cutline.
3. Import a clip and choose **Export video**. To remove quiet pauses before saving the MP4, choose **Auto-edit & export** on a Video-only timeline.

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

Use Node.js 22 LTS (22.22.2 or newer) for development. To explore the renderer with synthetic footage, run `npm run demo` and open `http://127.0.0.1:5173/?demo=1`.

Build the Windows x64 application folder:

```powershell
npm run package:win:dir
```

The executable and its supporting files appear in `release/win-unpacked/`.

For a signed portable release, configure a trusted Windows publisher certificate through Electron Builder, then run `npm run package:win:signed`. This command fails if the build cannot be signed. [Windows signing configuration](https://www.electron.build/docs/features/code-signing/code-signing-win/)

## Adjust your workspace

- Drag the handle just above the timeline down for a larger preview or up for more track space.
- Drag the vertical handles between the viewer and the side panels to resize Media and Inspector. The preview fits the full image inside the space available.
- Open **Workspace layout** in the top toolbar to show or hide panels, adjust sizes with sliders, or reset the layout. Cutline remembers panel sizes on this computer. In narrower windows, use this menu to open either side panel over the viewer.
- Focus a divider and use the arrow keys to resize it. Press Enter or double-click to reset that divider.

## Finish a layered edit

1. Import your main footage. Import a PNG or JPEG for a still frame, or move it to the **Overlay** track and choose its position in the Inspector.
2. Seek with the ruler and select **Add text**. Enter your text in the Inspector and choose **Caption** or **Centered title**. Set the duration in seconds.
3. Import a WAV or MP3 to the **Audio** track. Select an audio or video clip to set its volume. At 0%, that clip is muted.
4. Select **Export video** to render the on-screen layers and audio together.

## Automatically remove pauses and gaps

1. Open Cutline and import your raw videos. Place them in order on the main video track.
2. Click **Remove pauses** to scan and edit the timeline. Use **Auto-edit & export** to choose an MP4 destination and let Cutline complete both steps.
3. Use **Undo** to restore the complete previous timeline. **Cancel** stops an in-progress job without applying its edits.

The bundled [Silero speech model](https://github.com/snakers4/silero-vad/tree/v6.2.3) runs locally using ONNX Runtime. Cutline looks for pauses of at least about half a second with low audio levels, leaves padding around nearby speech, and closes empty timeline gaps. Clips with no audible content are preserved as possible B-roll. The original media files stay untouched. An MCP client, an API key, and an internet connection are optional for the built-in workflow.

Run automatic pause removal while the project has non-overlapping clips on the Video track. Add overlays, captions, and separate audio after the rough cut so those elements stay aligned. Background music and other audible sounds can keep a speech pause from being cut.

## Generate captions and animate clips

1. Select **Set up captions** in the timeline to download the Windows x64 speech runtime and multilingual model once (about 64 MB). Select **Auto captions** to transcribe speech from the Video track on your CPU. Separate Audio-track music is excluded. Review the resulting clips in the Captions track, where you can change the text or timing.
2. Select an incoming Video clip and choose **Cross-dissolve** or **Dip to black** in the Inspector. Both preserve clip timing and the audio edit. A dissolve uses the previous clip’s post-cut source frames when available, then holds its last frame. A cut after a gap starts the transition from black.
3. Select a Video or picture overlay clip and find **Transform keyframes** in the Inspector. Choose the time in the clip, enter X, Y, and scale percentages, and add the keyframe. **Motion to next keyframe** controls whether the picture moves at a constant speed, eases in or out, or holds until the next keyframe. Select a saved keyframe to jump to it in the preview.
4. Select **Export video** to render the captions, transitions, and transforms into the MP4.

The speech download is verified before installation. Transcription runs locally with [whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.4) and the [Whisper base model](https://huggingface.co/ggerganov/whisper.cpp). Internet access is needed for initial setup.

Select **Export SRT** to save the current captions as a separate UTF-8 subtitle file. The export uses the captions’ edited timeline positions and text.

Open **Transcript** after generating captions. Select timed speech passages and choose **Remove selected passages** to remove them across the timeline, close the gaps, and keep the other tracks aligned. Undo restores the entire edit. Generate captions again if a new trim or move changes the Video track.

## Grade, record, and export on Windows

- Select a video, still, or picture overlay and open **Color grade** in the Inspector. Adjust exposure in stops, contrast, or saturation. The preview updates as you adjust a control. Select **Apply grade** to save the change.
- In **LUT & scopes**, import a 3D `.cube` LUT (grid size 2–33) and apply it to a clip. Imported LUTs are saved with the project. On a paused frame, **Clip scopes** shows the clip's graded RGB histogram or luma waveform.
- Select **Record screen or webcam**. Choose a monitor, a window, or the default webcam. The combined mode adds the webcam as a separate picture overlay. The optional microphone goes into the primary clip. Cutline saves WebM recordings under **Videos / Cutline** and adds them to the current timeline after you stop.
- In **Export settings**, choose encoding and video processing independently. Automatic processing uses Direct3D 11 to decode compatible H.264 footage and OpenCL to composite static picture overlays on supported GPUs. CPU processing handles other footage, animated overlays, transitions, text, and color filters. Cutline retries failed GPU paths on the CPU. The export status reports the processing and encoder used.

## Edit with an AI client

1. Open Cutline and import a video with audio. Start on the Video track to use the reviewable cut-plan workflow.
2. Open **Connect AI** and enable the server. Give a local Streamable HTTP MCP client the displayed endpoint and the bearer token. **Copy JSON** supplies a configuration example. Use the configuration format supported by your client.
3. Ask your client to run this workflow:

   > Inspect the clips in Cutline. Find the first clip's pauses, then propose a tighter cut with the timeline ranges to keep. Leave a little space around the speech. Send it to Cutline for me to review before applying it.

4. Review the keep ranges and duration in Cutline. Select **Apply cuts** or **Dismiss plan**. The complete edit is one undo step. The client can check the decision through `getCutPlan`, add text with `addText`, place picture overlays with `addOverlay`, adjust audio with `setClipVolume`, and export the finished composition.

`sampleFrames` returns actual PNG frames to clients that support MCP image content. `findPauses` measures low audio levels and `detectCuts` flags visual shot changes. These two signals are FFmpeg heuristics. The connected AI supplies the reasoning. Cutline does not upload media itself. A connected AI client can send returned frames and metadata to its provider.

After one-time caption setup in the editor, the client can call `generateCaptions`, poll `captionStatus`, set an incoming transition with `setTransition`, and use `setTransformKeyframe` and `removeTransformKeyframe`. Keyframe times passed to MCP are timeline seconds. Start with the rough cut, then finish and export the layered result.

Use `addTrack` to create a picture overlay or audio track and `moveElementToTrack` to organize existing clips. `addOverlay` accepts a destination `trackId`. Pass an `easing` value to `setTransformKeyframe` to control motion to the following keyframe.

Use `getTranscript` to read timed passages and `proposeTranscriptCuts` to queue them for review. Use `listLuts` and `setClipLut` to apply project LUTs, `setColorGrade` to adjust a visual clip, and `getColorScopes` to inspect a graded frame. Call `requestRecording` to open setup with a suggested mode and microphone preference. Capture begins after the user chooses the source and starts the recording in Cutline. Use `recordingStatus` and `stopRecording` for the approved session. Pass `encoder` and `processing` to `export` to choose `auto` or `cpu` for each. The result and `exportStatus` report the active decoder, compositor, and encoder.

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

The Video track accepts sequential videos and stills. In the current source build, use **Add track** in the timeline and choose **Overlay** or **Audio**, then select a clip and change its **Track** in the Inspector. Pictures on higher overlay tracks render above lower ones. Overlay clips are muted, captions and titles render into the picture, and all audio tracks mix with the Video track. MCP export always creates a new file.

## Architecture

- `src/`: React editor UI and immutable project state.
- `electron/main.cjs`: Windows dialogs, local-media protocol, project persistence, and FFprobe inspection.
- `electron/export.cjs`: FFmpeg timeline composition and MP4 export.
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
