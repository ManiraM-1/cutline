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
    const input = path.join(scratch, 'input.mp4');
    const output = path.join(scratch, 'output.mp4');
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
    editor = await electron.launch({
      executablePath: require('electron'),
      args: [path.join(__dirname, 'fixtures', 'windows-editor-main.cjs')],
      env: environment,
      timeout: 30_000,
    });

    const page = await editor.firstWindow();
    const rendererErrors = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    await page.getByRole('button', { name: 'Import media', exact: true }).first().click();
    const clips = page.locator('.timeline-clip');
    await clips.first().waitFor({ state: 'visible' });
    assert.equal(await clips.count(), 1);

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
  } finally {
    try {
      await editor?.close();
    } finally {
      assert.equal(path.dirname(await fs.realpath(scratch)), tempRoot);
      await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});
