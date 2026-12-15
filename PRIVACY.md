# Cutline privacy notice

This notice describes the Cutline 0.5 Windows alpha.

## Local editing and storage

Cutline processes imported video and audio on your computer for previews, pause detection, and MP4 export. You can use the built-in editor and pause removal offline, without a Cutline account.

- A saved `.cutline` project contains timeline edits, media metadata, and absolute paths to source files. It also stores any captions, timed transcript text, and imported color LUTs used in the project. Review these details before sharing a project file.
- Cutline saves exports where you choose. When a connected AI client saves a project for the first time, Cutline can save it in the app’s local data folder.
- Cutline keeps workspace preferences, the AI connection setting, and its access token in local app data. You can delete project files and exports from the folders where they were saved.

## Offline captions

When you select **Set up captions**, Cutline downloads the speech runtime from GitHub and the model from Hugging Face into local app data. After setup, caption generation and transcript editing run on your computer. Temporary audio used for transcription is removed when the job ends. Saving the project retains the captions and timed transcript so you can reopen and edit them.

## Screen, webcam, and microphone recordings

Recording begins after you approve a source in Cutline and select **Start recording**. The editor saves the result under **Videos / Cutline** on your computer. In combined mode, the screen and webcam are saved as separate WebM files. Microphone capture is optional. Screen capture records the selected monitor or window without system audio. A connected client can request setup and stop an active recording. It receives recording status, and can access saved clips through the existing timeline and media tools once they are added.

## Optional AI connections

**Connect AI** is off on a fresh install. When enabled, Cutline runs a local Model Context Protocol (MCP) server on `127.0.0.1` and requires a bearer token.

A client with the token can request project details, local media paths, sampled video frames, timed transcript text, and analysis results. It can also ask Cutline to edit, save, or export. Share the token only with a client you trust. A client that uses an online AI provider may send those results to that provider. The client’s and provider’s privacy terms apply.

Switching **Connect AI** off stops Cutline’s server. Copies already shared are handled by the client or its provider.

## Diagnostics and public reports

The bundled ONNX Runtime includes diagnostics that may send runtime information to Microsoft. See [ONNX Runtime’s telemetry documentation](https://onnxruntime.ai/docs/get-started/with-c.html#telemetry) and the [Microsoft Privacy Statement](https://www.microsoft.com/en-us/privacy/privacystatement).

Issues and pull requests in this repository are public. Use synthetic media in reports and remove private footage, identifying file paths, and access tokens from attachments. GitHub explains how it handles data in its [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Use Cutline’s [security reporting instructions](SECURITY.md) for vulnerabilities.
