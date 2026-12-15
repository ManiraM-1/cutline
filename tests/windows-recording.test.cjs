const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { _electron: electron } = require('playwright-core');

function ffmpeg(args) {
  return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true, timeout: 25_000 });
}

function streams(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file],
    { windowsHide: true, encoding: 'utf8', timeout: 15_000 })).streams;
}

function frame(file) {
  return ffmpeg(['-ss', '0.2', '-i', file, '-frames:v', '1', '-vf', 'scale=64:36', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
}

test('Windows recording, grading, and hardware or CPU encoding work through MCP', { timeout: 180_000 }, async () => {
  const tempRoot = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(tempRoot, 'cutline-recording-check-'));
  const useScreen = process.env.CUTLINE_CAPTURE_SCREEN === '1';
  const mode = useScreen ? 'screen-webcam' : 'webcam';
  const fixtureTitle = 'Cutline synthetic capture fixture';
  let editor;
  try {
    const camera = path.join(scratch, 'camera.y4m');
    const microphone = path.join(scratch, 'microphone.wav');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30', '-t', '1', '-pix_fmt', 'yuv420p', '-f', 'yuv4mpegpipe', camera]);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=735:duration=2', '-ar', '48000', '-ac', '1', microphone]);
    const args = [
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + camera,
      '--use-file-for-fake-audio-capture=' + microphone,
    ];
    const packaged = process.env.CUTLINE_SMOKE_EXE;
    const profile = path.join(scratch, 'profile');
    if (packaged) await fs.mkdir(profile);
    args.push(packaged ? '--user-data-dir=' + profile : path.join(__dirname, 'fixtures', 'windows-editor-main.cjs'));
    const env = { ...process.env, CUTLINE_SMOKE_DIR: scratch };
    delete env.VITE_DEV_SERVER_URL;
    editor = await electron.launch({ executablePath: packaged || require('electron'), args, env, timeout: 30_000 });
    const page = await editor.firstWindow();
    await editor.evaluate(async ({ app, BrowserWindow }, { scratch, fixtureTitle, useScreen }) => {
      app.setPath('videos', scratch);
      if (!useScreen) return;
      const window = new BrowserWindow({ width: 640, height: 420, title: fixtureTitle, backgroundColor: '#c01820' });
      globalThis.cutlineCaptureFixture = window;
      await window.loadURL('data:text/html,' + encodeURIComponent(
        '<title>' + fixtureTitle + '</title><body style="margin:0;background:#c01820">Synthetic capture fixture</body>'));
    }, { scratch, fixtureTitle, useScreen });

    const requestWithoutApproval = await page.evaluate(async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ video: true });
        media.getTracks().forEach((track) => track.stop());
        return 'granted';
      } catch (error) {
        return error.name;
      }
    });
    assert.equal(requestWithoutApproval, 'NotAllowedError', 'Camera access should require the capture action.');
    const server = await page.evaluate(() => window.cutline.setAutomationEnabled(true));
    assert.equal(server.enabled, true);

    async function callTool(name, args = {}, timeout = 15_000) {
      const response = await fetch(server.endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        signal: AbortSignal.timeout(timeout),
      });
      const { result } = await response.json();
      assert.equal(result?.isError, false, result?.content?.[0]?.text);
      return result.structuredContent;
    }

    assert.equal((await callTool('requestRecording', { mode, microphone: true })).awaitingApproval, true);
    assert.equal((await callTool('recordingStatus')).phase, 'idle');
    await assert.rejects(fs.access(path.join(scratch, 'Cutline')), { code: 'ENOENT' });
    assert.equal(await page.getByLabel('Capture mode').inputValue(), mode);
    if (useScreen) {
      const picker = page.getByLabel('Screen or window to record');
      const option = picker.getByRole('option', { name: 'Window · ' + fixtureTitle, exact: true });
      await option.waitFor({ state: 'attached' });
      await picker.selectOption(await option.getAttribute('value'));
    }
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.getByRole('button', { name: 'Stop recording' }).waitFor({ state: 'visible' });
    assert.equal((await callTool('recordingStatus')).phase, 'recording');

    // Wait for moving video and microphone data rather than finishing an empty container.
    await page.waitForTimeout(1800);
    assert.equal((await callTool('stopRecording')).state, 'saving');
    await page.getByText(useScreen ? 'Screen and webcam added' : 'Recording added', { exact: true }).waitFor();
    assert.equal((await callTool('recordingStatus')).count, useScreen ? 2 : 1);

    const bin = await callTool('mediaBin');
    const primary = bin.items.find(({ name }) => name === (useScreen ? 'Screen.webm' : 'Webcam.webm'));
    assert.ok(primary?.hasVideo && primary?.hasAudio);
    const recordedStreams = streams(primary.path);
    assert.equal(recordedStreams.find(({ codec_type }) => codec_type === 'audio').codec_name, 'opus');
    if (useScreen) {
      const overlay = await callTool('elements', { trackId: 'overlay-1' });
      assert.equal(overlay.items.length, 1);
      assert.equal(overlay.items[0].start, 0);
      const raw = frame(primary.path);
      assert.ok(raw.some((red, index) => index % 3 === 0 && red - raw[index + 1] > 60 && red - raw[index + 2] > 60),
        'The captured window should contain the red synthetic fixture.');
    }

    const { items: [clip] } = await callTool('elements', { trackId: 'video-main' });
    const grade = await callTool('setColorGrade', { id: clip.id, exposure: 0.1, contrast: 110, saturation: 0 });
    assert.equal(grade.grade.saturation, 0);
    for (const mode of ['auto', 'cpu']) {
      const output = path.join(scratch, mode + '.mp4');
      const result = await callTool('export', { path: output, encoder: mode }, 60_000);
      assert.equal(result.path, output);
      if (mode === 'cpu') assert.equal(result.encoder.id, 'libx264');
      else {
        assert.equal(result.fallback, !result.encoder.hardware);
        if (process.env.CUTLINE_EXPECT_HARDWARE === '1') assert.equal(result.encoder.hardware, true);
      }
      assert.equal((await callTool('exportStatus')).encoder.id, result.encoder.id);
      const encoded = streams(output);
      assert.deepEqual(encoded.map(({ codec_name }) => codec_name), ['h264', 'aac']);
      const rgb = frame(output);
      assert.equal(rgb.length, 64 * 36 * 3);
      let gradedPixels = 0;
      for (let y = 4; y < 24; y += 1) {
        for (let x = 13; x < 41; x += 1) {
          const [red, green, blue] = rgb.subarray((y * 64 + x) * 3, (y * 64 + x) * 3 + 3);
          if (red > 35 && Math.max(red, green, blue) - Math.min(red, green, blue) < 8) gradedPixels += 1;
        }
      }
      assert.ok(gradedPixels > 75, 'The export should show a visible monochrome grade on the primary recording.');
      console.log('Verified ' + mode + ' MP4 encoding with ' + result.encoder.label + '.');
    }
  } finally {
    if (editor) {
      await editor.evaluate(() => globalThis.cutlineCaptureFixture?.destroy()).catch(() => {});
      await editor.close();
    }
    assert.equal(path.dirname(await fs.realpath(scratch)), tempRoot);
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
