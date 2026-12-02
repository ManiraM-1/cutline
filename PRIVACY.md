# Cutline privacy notice

This notice describes the Cutline 0.4 Windows desktop app.

## Local editing and storage

Cutline processes imported video and audio on your computer for previews, pause detection, and MP4 export. You can use the built-in editor and pause removal offline, without a Cutline account.

- A saved `.cutline` project contains timeline edits, media metadata, and absolute paths to the source files. Those paths can reveal names and folder locations. Check the project file before sharing it.
- Cutline saves exports where you choose. When a connected AI client saves a project for the first time, Cutline can save it in the app’s local data folder.
- Cutline keeps workspace preferences, the AI connection setting, and its access token in local app data. You can delete project files and exports from the folders where they were saved.

## Optional AI connections

**Connect AI** is off on a fresh install. When enabled, Cutline runs a local Model Context Protocol (MCP) server on `127.0.0.1` and requires a bearer token.

A client with the token can request project details, local media paths, sampled video frames, and analysis results. It can also ask Cutline to edit, save, or export. Share the token only with a client you trust. A client that uses an online AI provider may send those results to that provider. The client’s and provider’s privacy terms apply.

Switching **Connect AI** off stops Cutline’s server. Copies already shared are handled by the client or its provider.

## Diagnostics and public reports

The bundled ONNX Runtime includes diagnostics that may send runtime information to Microsoft. See [ONNX Runtime’s telemetry documentation](https://onnxruntime.ai/docs/get-started/with-c.html#telemetry) and the [Microsoft Privacy Statement](https://www.microsoft.com/en-us/privacy/privacystatement).

Issues and pull requests in this repository are public. Use synthetic media in reports and remove private footage, identifying file paths, and access tokens from attachments. GitHub explains how it handles data in its [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Use Cutline’s [security reporting instructions](SECURITY.md) for vulnerabilities.
