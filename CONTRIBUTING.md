# Contributing to Cutline

Cutline is a local-first Windows editor for turning talking footage into a rough cut. We welcome small changes that improve setup, accessible editing, media compatibility, or export reliability.

## Run locally

Use Windows x64 and Node.js 22 LTS (22.22.2 or newer). Install FFmpeg and FFprobe on `PATH` to test the native media workflow.

```powershell
npm ci
npm test
npm run dev
```

Run `npm run demo` and open `http://127.0.0.1:5173/?demo=1` to inspect the renderer with synthetic footage. Use the desktop app to test file dialogs, footage import, and export.

## Submit a change

1. Start from a specific issue or a short description of the behavior you want to improve. Fork Cutline and create a branch from `main` in your fork.
2. Push the branch to your fork and open a pull request into Cutline’s `main` branch. Describe the expected behavior and the checks you ran. A maintainer may need to approve the Windows workflow the first time you contribute.
3. For editor changes, verify the keyboard path and the behavior in a narrow window. For media changes, include a synthetic sample or instructions for generating one.
4. Run `npm test` and `npm run build`. For changes to import, pause removal, or export, also run `npm run test:windows` with FFmpeg and FFprobe on `PATH`. This launches Electron and edits a generated clip in a temporary workspace. For packaging changes, run `npm run package:win:dir` and verify the resulting app.

Start with the [good first issues](https://github.com/ManiraM-1/cutline/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or pick an improvement from the [roadmap](ROADMAP.md). Follow the [code of conduct](CODE_OF_CONDUCT.md) when participating in the project.

Contributions to Cutline source are made under [MPL-2.0](LICENSE). Preserve the license and provenance of any third-party materials you add.
