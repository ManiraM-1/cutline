const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { _electron: electron } = require('playwright-core');

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type,width,height',
    '-of', 'json', file,
  ], { encoding: 'utf8', windowsHide: true }));
}

test('Cutline removes a pause and exports an MP4 in the Windows editor', { timeout: 120_000 }, async () => {
  const tempRoot = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(tempRoot, 'cutline-editing-'));
  let editor;

  try {
    const input = path.join(scratch, 'Sample recording.mp4');
    const output = path.join(scratch, 'Sample recording - edited.mp4');
    // Two audible sections around a 1.5-second pause make a repeatable fixture.
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=16000:duration=1.2',
      '-filter_complex', '[1:a][2:a][3:a]concat=n=3:v=0:a=1[audio]',
      '-map', '0:v', '-map', '[audio]', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input,
    ], { windowsHide: true, stdio: 'pipe', timeout: 20_000 });

    const environment = { ...process.env, CUTLINE_SMOKE_DIR: scratch, ORT_DISABLE_TELEMETRY: '1' };
    delete environment.VITE_DEV_SERVER_URL;
    const packaged = process.env.CUTLINE_SMOKE_EXE;
    const demo = process.env.CUTLINE_SMOKE_DEMO;
    const profile = path.join(scratch, 'profile');
    if (packaged) await fs.mkdir(profile);
    editor = await electron.launch({
      executablePath: packaged || require('electron'),
      args: packaged ? [`--user-data-dir=${profile}`] : [path.join(__dirname, 'fixtures', 'windows-editor-main.cjs')],
      env: environment,
      recordVideo: demo ? { dir: scratch, size: { width: 1440, height: 900 } } : undefined,
      timeout: 30_000,
    });

    await editor.evaluate(({ app, dialog }, { input, output, packaged, profile }) => {
      if (packaged && (!app.isPackaged || app.getPath('userData') !== profile)) {
        throw new Error(`The packaged editor did not start with its temporary profile: ${app.getPath('userData')}`);
      }
      const dialogs = { imports: 0, setup: [], path: process.env.PATH };
      globalThis.cutlineSmokeDialogs = dialogs;
      dialog.showOpenDialog = async () => {
        dialogs.imports += 1;
        return { canceled: false, filePaths: [input] };
      };
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
      dialog.showMessageBox = async (_window, options) => {
        dialogs.setup.push(options);
        return { response: 1 };
      };
    }, { input, output, packaged: Boolean(packaged), profile });

    const page = await editor.firstWindow();
    const rendererErrors = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    const importButton = page.getByRole('button', { name: 'Import media', exact: true }).first();
    // Check both single-tool failures before allowing the real media import.
    for (const [present, missing] of [['ffmpeg', 'FFprobe'], ['ffprobe', 'FFmpeg']]) {
      const bin = path.join(scratch, `${present}-only`);
      const executable = `${present}.exe`;
      const installed = execFileSync('where.exe', [executable], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
      await fs.mkdir(bin);
      await fs.copyFile(installed, path.join(bin, executable));
      await editor.evaluate((_, directory) => { process.env.PATH = directory; }, bin);
      await importButton.click();
      await page.locator('[aria-label="Import media"][aria-busy="false"]').waitFor();
      const dialogs = await editor.evaluate(() => {
        const { imports, setup } = globalThis.cutlineSmokeDialogs;
        return { imports, lastSetup: setup.at(-1) };
      });
      assert.equal(dialogs.imports, 0);
      assert.equal(dialogs.lastSetup?.message, `Cutline could not start ${missing}.`);
      assert.equal(dialogs.lastSetup.buttons[0], 'Open setup guide');
    }
    await editor.evaluate(() => { process.env.PATH = globalThis.cutlineSmokeDialogs.path; });
    if (demo) await page.waitForTimeout(4000);
    await importButton.click();
    const clips = page.locator('.timeline-clip');
    await clips.first().waitFor({ state: 'visible' });
    assert.equal(await clips.count(), 1);

    if (demo) await page.waitForTimeout(8000);
    await page.getByRole('button', { name: 'Auto-edit and export' }).click();
    await page.getByRole('status').getByText(/MP4 saved/).waitFor({ timeout: 45_000 });
    assert.equal(await clips.count(), 2);

    const result = probe(output);
    const removed = Number(probe(input).format.duration) - Number(result.format.duration);
    assert.ok(removed >= 1 && removed <= 2, `Expected to cut the pause, but removed ${removed.toFixed(2)}s`);
    const video = result.streams.find((stream) => stream.codec_type === 'video');
    const audio = result.streams.find((stream) => stream.codec_type === 'audio');
    assert.deepEqual([video?.codec_name, video?.width, video?.height, audio?.codec_name], ['h264', 1080, 1920, 'aac']);
    assert.deepEqual(rendererErrors, []);
    if (demo) {
      await page.waitForTimeout(12_000);
      const recording = page.video();
      await editor.close();
      editor = undefined;
      await recording.saveAs(demo);
    }
  } finally {
    try {
      await editor?.close();
    } finally {
      assert.equal(path.dirname(await fs.realpath(scratch)), tempRoot);
      await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});
