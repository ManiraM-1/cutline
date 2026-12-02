const { app, dialog } = require('electron');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const scratch = process.env.CUTLINE_SMOKE_DIR;
if (!scratch) throw new Error('The editor smoke test requires a temporary directory.');

const profile = path.join(scratch, 'profile');
mkdirSync(profile);
app.setPath('userData', profile);

// Automate file selection while using Cutline's real import and export handlers.
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(scratch, 'input.mp4')] });
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(scratch, 'output.mp4') });

require('../../electron/main.cjs');
