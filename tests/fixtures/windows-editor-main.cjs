const { app } = require('electron');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const scratch = process.env.CUTLINE_SMOKE_DIR;
if (!scratch) throw new Error('The editor smoke test requires a temporary directory.');

const profile = path.join(scratch, 'profile');
mkdirSync(profile);
app.setPath('userData', profile);

require('../../electron/main.cjs');
