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

test('Cutline exports layered edits, transcripts, LUTs, and GPU or CPU compositing on Windows', { timeout: 300_000 }, async () => {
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
    const logo = page.getByRole('img', { name: 'Cutline', exact: true });
    await logo.waitFor({ state: 'visible' });
    await logo.evaluate((image) => image.decode());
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
      return;
    }

    const picture = path.join(scratch, 'Red picture.png');
    const music = path.join(scratch, 'Score.wav');
    const layeredOutput = path.join(scratch, 'Layered export.mp4');
    const projectFile = path.join(scratch, 'Layered project.cutline');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=red:s=160x90', '-frames:v', '1', '-update', '1', picture],
    { windowsHide: true, timeout: 15_000 });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', music],
    { windowsHide: true, timeout: 15_000 });
    await editor.evaluate(({ dialog }, { picture, music, layeredOutput }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picture, music] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: layeredOutput });
    }, { picture, music, layeredOutput });
    await importButton.click();
    const audioClip = page.getByRole('group', { name: 'Audio track' }).getByRole('button', { name: /Score/ });
    await audioClip.click();
    await audioClip.locator('canvas.clip-waveform').waitFor({ state: 'visible' });
    await page.getByRole('spinbutton', { name: 'Clip volume (%)' }).fill('60');
    await page.getByRole('spinbutton', { name: 'Clip volume (%)' }).press('Enter');
    await page.getByLabel('Add track', { exact: true }).selectOption('audio');
    await page.getByRole('group', { name: 'Audio 2 track' }).waitFor({ state: 'attached', timeout: 5000 });
    await page.getByRole('combobox', { name: 'Clip track', exact: true }).selectOption({ label: 'Audio 2' });
    await page.getByRole('group', { name: 'Audio 2 track' }).getByRole('button', { name: /Score/ }).waitFor();

    await page.getByRole('group', { name: 'Video track' }).getByRole('button', { name: /Red picture/ }).click();
    await page.getByRole('button', { name: 'Move to picture overlay' }).click();
    await page.getByLabel('Position on canvas').selectOption('top-left');
    const earlier = page.getByRole('button', { name: 'Move clip earlier' });
    for (let step = 0; step < 10; step += 1) await earlier.click();
    await page.getByRole('button', { name: 'Seek to 1 seconds' }).press('Enter');
    await page.locator('.canvas-overlay[data-position="top-left"] img').waitFor({ state: 'attached' });
    await page.locator('audio.canvas-audio').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'Add text' }).click();
    const text = page.getByRole('textbox', { name: 'Text on video' });
    await text.fill('100% ready');
    await text.press('Tab');
    assert.equal(await page.locator('.canvas-text').innerText(), '100% ready');

    const subtitles = path.join(scratch, 'Captions.srt');
    await editor.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, subtitles);
    await page.getByRole('button', { name: 'Export SRT subtitles' }).click();
    const subtitleStatus = page.getByText('SRT subtitles saved.', { exact: true });
    const subtitleError = page.getByRole('alert');
    await subtitleStatus.or(subtitleError).first().waitFor({ state: 'attached' });
    assert.deepEqual(await subtitleError.allTextContents(), []);
    assert.equal(await fs.readFile(subtitles, 'utf8'), '1\n00:00:01,000 --> 00:00:04,000\n100% ready\n');
    await editor.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, layeredOutput);

    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: 'Seek to 1 seconds' }).press('Enter');

    const exportButton = page.getByRole('button', { name: 'Export video', exact: true });
    await exportButton.click();
    await exportButton.waitFor({ state: 'visible', timeout: 60_000 });
    assert.deepEqual(await page.getByRole('alert').allTextContents(), []);
    const layered = probe(layeredOutput);
    assert.equal(layered.streams.find((stream) => stream.codec_type === 'audio')?.codec_name, 'aac');
    assert.ok(Number(layered.format.duration) > Number(result.format.duration));

    const pixels = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', '1.2', '-i', layeredOutput,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 15_000 });
    const pixelAt = (x, y) => pixels.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3);
    const [red, green, blue] = pixelAt(100, 130);
    assert.ok(red > 180 && green < 45 && blue < 45, 'The red overlay should be visible in the top-left corner.');
    let captionPixels = 0;
    for (let y = 1630; y < 1750; y += 2) {
      for (let x = 350; x < 730; x += 2) {
        if (pixelAt(x, y).every((channel) => channel > 220)) captionPixels += 1;
      }
    }
    assert.ok(captionPixels > 100, 'The caption should contain visible white text near the bottom of the video.');

    const audioSample = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', '0.7', '-i', layeredOutput,
      '-t', '0.12', '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
    { windowsHide: true, timeout: 15_000 });
    const toneAt = (frequency) => {
      let sine = 0;
      let cosine = 0;
      for (let i = 0; i < audioSample.length / 2; i += 1) {
        const value = audioSample.readInt16LE(i * 2);
        const phase = 2 * Math.PI * frequency * i / 8000;
        sine += value * Math.sin(phase);
        cosine += value * Math.cos(phase);
      }
      return Math.hypot(sine, cosine) / (audioSample.length / 2);
    };
    assert.ok(toneAt(440) > 900, 'The original video audio should remain in the export.');
    assert.ok(toneAt(880) > 500, 'The separate audio clip should be mixed into the export.');

    const server = await page.evaluate(() => window.cutline.setAutomationEnabled(true));
    assert.equal(server.enabled, true);
    try {
      async function callTool(name, args, timeout = 12_000) {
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
      const { clip: title } = await callTool('addText', { text: 'Automated title', start: 0, duration: 2, layout: 'title' });
      assert.equal(title.trackId, 'overlay-1');
      const bin = await callTool('mediaBin', {});
      const image = bin.items.find((item) => item.name === 'Red picture.png');
      const { clip: overlay } = await callTool('addOverlay', { mediaId: image.id, start: 1, duration: 1, position: 'center' });
      assert.equal(overlay.overlayPosition, 'center');
      const tracks = await callTool('tracks', {});
      const scoreTrack = tracks.items.find((track) => track.name === 'Audio 2');
      const elements = await callTool('elements', { trackId: scoreTrack.id });
      await callTool('setClipVolume', { id: elements.items[0].id, percent: 25 });
      await editor.evaluate(({ dialog }, projectFile) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: projectFile });
      }, projectFile);
      await page.getByRole('button', { name: 'Save project', exact: true }).click();
      await page.getByText('Saved locally', { exact: true }).waitFor({ state: 'attached' });
      const snapshot = JSON.parse(await fs.readFile(projectFile, 'utf8'));
      assert.equal(snapshot.project.clips.find((clip) => clip.id === title.id).text, 'Automated title');
      assert.equal(snapshot.project.clips.find((clip) => clip.id === elements.items[0].id).volume, 0.25);
      await callTool('setClipVolume', { id: elements.items[0].id, percent: 40 });
      await callTool('saveProject', {});
      const overwritten = JSON.parse(await fs.readFile(projectFile, 'utf8'));
      assert.equal(overwritten.project.clips.find((clip) => clip.id === elements.items[0].id).volume, 0.4);

      const speechSample = process.env.CUTLINE_SPEECH_SAMPLE;
      if (speechSample) {
        const speech = path.join(scratch, 'Interview.mp4');
        const animated = path.join(scratch, 'Effects export.mp4');
        const effectsProject = path.join(scratch, 'Effects.cutline');
        execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30', '-i', speechSample,
          '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', speech],
        { windowsHide: true, timeout: 20_000 });
        const speechDuration = Number(probe(speech).format.duration);
        const project = { name: 'Effects', canvas: { width: 320, height: 180, aspect: '16:9', frameRate: 30 },
          media: [
            { id: 'red', path: picture, name: 'Red picture.png', duration: 4, hasVideo: true, hasAudio: false, isImage: true },
            { id: 'speech', path: speech, name: 'Interview.mp4', duration: speechDuration, hasVideo: true, hasAudio: true,
              videoCodec: 'h264', pixelFormat: 'yuv420p' },
          ],
          clips: [
            { id: 'before', mediaId: 'red', trackId: 'video-main', start: 0, sourceStart: 0, sourceEnd: 2, name: 'Opening still' },
            { id: 'speech-clip', mediaId: 'speech', trackId: 'video-main', start: 2, sourceStart: 0,
              sourceEnd: speechDuration, name: 'Interview' },
          ],
        };
        await fs.writeFile(effectsProject, JSON.stringify({ schemaVersion: 1, project }), 'utf8');
        await editor.evaluate(({ dialog }, { effectsProject, animated }) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [effectsProject] });
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: animated });
        }, { effectsProject, animated });
        await page.getByRole('button', { name: 'Open project' }).click();
        await page.getByRole('group', { name: 'Video track' }).getByRole('button', { name: /Interview/ }).click();

        await page.getByRole('combobox', { name: 'Style' }).selectOption('dip-to-black');
        assert.equal(await page.getByRole('combobox', { name: 'Style' }).inputValue(), 'dip-to-black');
        await callTool('setTransition', { id: 'speech-clip', type: 'dissolve', duration: 0.8 });
        assert.equal(await page.getByRole('combobox', { name: 'Style' }).inputValue(), 'dissolve');
        await page.getByRole('button', { name: 'Add keyframe', exact: true }).click();
        await callTool('setTransformKeyframe', { id: 'speech-clip', time: 3, x: 0, y: 0, scale: 100 });
        await callTool('setTransformKeyframe', { id: 'speech-clip', time: 5, x: 35, y: 0, scale: 40 });

        await page.getByRole('button', { name: 'Set up offline captions' }).click();
        await page.getByRole('button', { name: 'Generate offline captions' }).waitFor({ state: 'visible', timeout: 130_000 });
        assert.equal((await callTool('captionStatus', {})).ready, true);
        await editor.evaluate(({ net }) => {
          const fetchFile = net.fetch.bind(net);
          net.fetch = (url, options) => {
            if (String(url).startsWith('https:')) throw new Error('Remote requests disabled after caption setup.');
            return fetchFile(url, options);
          };
        });
        await callTool('generateCaptions', { language: 'en' });
        await page.getByRole('status').getByText(/captions added/).waitFor({ timeout: 85_000 });
        const captions = await callTool('elements', { trackId: 'captions' });
        assert.ok(captions.items.every((clip) => clip.start >= 2 && clip.generatedCaption));
        assert.match(captions.items.map((clip) => clip.text).join(' '), /fellow Americans/i);
        assert.match(captions.items.map((clip) => clip.text).join(' '), /country/i);
        assert.equal((await callTool('captionStatus', {})).count, captions.items.length);

        const result = await callTool('export', { path: animated }, 60_000);
        assert.equal(result.path, animated);
        const length = Number(probe(animated).format.duration);
        assert.ok(Math.abs(length - (2 + speechDuration)) < 0.09, 'Effects should preserve project duration.');
        const readFrame = (time) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
          '-ss', String(time), '-i', animated, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
        { windowsHide: true, timeout: 12_000 });
        const pixel = (frame, x, y) => frame.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3);
        const blend = pixel(readFrame(2.4), 160, 55);
        assert.ok(blend[0] > 80 && blend[2] > 80, 'The rendered dissolve should contain both source colors.');
        assert.ok(pixel(readFrame(3), 160, 55)[2] > 180);
        const after = readFrame(5.1);
        assert.ok(pixel(after, 160, 55)[2] < 50 && pixel(after, 265, 80)[2] > 180,
          'The rendered transform should shrink the blue clip and move it to the right.');
        let white = 0;
        for (let y = 125; y < 168; y += 1) {
          for (let x = 15; x < 305; x += 1) {
            if (pixel(after, x, y).every((channel) => channel > 200)) white += 1;
          }
        }
        assert.ok(white > 80, 'The offline-generated caption should be visible in the exported frame.');

        await callTool('setTransition', { id: 'speech-clip', type: 'dip-to-black', duration: 0.8 });
        const dipFile = path.join(scratch, 'Dip export.mp4');
        await callTool('export', { path: dipFile }, 60_000);
        const dipFrame = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', '2.4',
          '-i', dipFile, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
        { windowsHide: true, timeout: 12_000 });
        assert.ok(pixel(dipFrame, 160, 55).every((channel) => channel < 20),
          'The exported dip should reach black at its midpoint.');

        const transcript = await callTool('getTranscript', {});
        assert.equal(transcript.status, 'ready');
        assert.ok(transcript.cues.length >= 2);
        const removedCue = transcript.cues[0];
        const proposed = await callTool('proposeTranscriptCuts', { ids: [removedCue.id], reason: 'Tighten the opening.' });
        assert.ok(proposed.removed > 0.5);
        assert.equal((await callTool('getTranscript', {})).cues.length, transcript.cues.length);
        const applyCut = page.getByRole('button', { name: 'Remove selected passages' });
        await applyCut.click();
        await applyCut.or(page.getByText('Select passages to make a cut.')).first().waitFor();
        assert.ok(!(await callTool('getTranscript', {})).cues.some(({ id }) => id === removedCue.id));
        await page.getByRole('dialog', { name: 'Transcript' }).getByRole('button', { name: 'Close', exact: true }).click();
        const transcriptExport = path.join(scratch, 'Transcript edit.mp4');
        await callTool('export', { path: transcriptExport, processing: 'cpu' }, 65_000);
        const afterTranscript = probe(transcriptExport);
        assert.ok(Math.abs(length - Number(afterTranscript.format.duration) - proposed.removed) < 0.1);
        assert.ok(afterTranscript.streams.some((stream) => stream.codec_type === 'audio'));
        await callTool('undo', {});
        assert.ok((await callTool('getTranscript', {})).cues.some(({ id }) => id === removedCue.id));

        const cube = path.join(scratch, 'Green.cube');
        await fs.writeFile(cube, 'TITLE "Test green"\nLUT_3D_SIZE 2\nDOMAIN_MAX 1.25 1 1\n' + '0 0 0\n0 1 0\n'.repeat(4));
        const alphaPicture = path.join(scratch, 'Half blue.png');
        execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
          '-i', 'color=blue@0.5:s=160x90,format=rgba', '-frames:v', '1', '-update', '1', alphaPicture],
        { windowsHide: true, timeout: 15_000 });
        await page.getByRole('group', { name: 'Video track' }).getByRole('button', { name: /Opening still/ }).click();
        await callTool('seek', { seconds: 0 });
        await editor.evaluate(({ dialog }, file) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        }, cube);
        await page.getByRole('button', { name: 'Import .cube' }).click();
        const lutSelect = page.getByRole('combobox', { name: '3D LUT' });
        await lutSelect.getByRole('option', { name: 'Test green' }).waitFor({ state: 'attached' });
        const luts = await callTool('listLuts', {});
        assert.equal(luts.items[0].name, 'Test green');
        await callTool('setClipLut', { id: 'before' });
        await callTool('setClipLut', { id: 'before', lutId: luts.items[0].id });
        const webgl = page.locator('canvas[data-lut-preview="ready"]').first();
        if (process.env.CUTLINE_EXPECT_PROCESSING === '1') {
          await webgl.waitFor({ state: 'visible' });
          const previewPixel = await webgl.evaluate((canvas) => {
            const sample = document.createElement('canvas');
            sample.width = sample.height = 1;
            const context = sample.getContext('2d');
            context.drawImage(canvas, 0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
          });
          assert.ok(previewPixel[1] > 185 && previewPixel[1] < 225 && previewPixel[0] < 20 && previewPixel[2] < 20, previewPixel.join(','));
        }
        const scopes = await callTool('getColorScopes', { id: 'before', time: 0 });
        assert.ok(scopes.histogram[1].slice(46, 57).reduce((sum, count) => sum + count, 0) > 8000 && scopes.histogram[0][0] > 8000);
        await page.getByRole('combobox', { name: 'Clip scopes' }).selectOption('histogram');
        await page.getByRole('img', { name: 'RGB histogram of graded clip' }).waitFor();
        await page.getByRole('combobox', { name: 'Clip scopes' }).selectOption('waveform');
        await page.getByRole('img', { name: 'Luma waveform of graded clip' }).waitFor();

        await callTool('importToMediaBin', { path: alphaPicture });
        const withAlpha = await callTool('mediaBin', {});
        const halfBlue = withAlpha.items.find((item) => item.name === 'Half blue.png');
        const pictureTrack = await callTool('addTrack', { type: 'overlay', name: 'Graphics' });
        const { clip: graphics } = await callTool('addOverlay', { mediaId: halfBlue.id, start: 0.5, duration: 1, position: 'center' });
        await callTool('moveElementToTrack', { id: graphics.id, trackId: pictureTrack.id });
        for (const processing of ['auto', 'cpu']) {
          const output = path.join(scratch, 'LUT ' + processing + '.mp4');
          const result = await callTool('export', { path: output, encoder: 'cpu', processing }, 90_000);
          assert.equal(result.encoder.id, 'libx264');
          if (processing === 'cpu') assert.deepEqual(result.processing, { decoder: 'cpu', compositor: 'cpu' });
          else if (process.env.CUTLINE_EXPECT_PROCESSING === '1') {
            assert.deepEqual(result.processing, { decoder: 'd3d11va', compositor: 'opencl' });
            assert.equal(result.processingFallback, false);
          }
          process.stdout.write('Verified ' + processing + ' processing with ' + JSON.stringify(result.processing) + '.\n');
          const sampleAt = (time) => pixel(execFileSync('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', output,
            '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true, timeout: 12_000 }), 160, 90);
          for (const time of [0.3, 1.7]) {
            const [r, g, b] = sampleAt(time);
            assert.ok(g > 185 && g < 225 && r < 35 && b < 35, 'Expected graded green outside the overlay at ' + time + 's: ' + [r, g, b]);
          }
          const [r, g, b] = sampleAt(0.8);
          assert.ok(g > 80 && g < 175 && b > 80 && b < 175 && r < 35, 'The overlay must preserve its partial alpha: ' + [r, g, b]);
        }
        await callTool('setTransformKeyframe', { id: graphics.id, time: 0.5, x: 0, y: 0, scale: 100, easing: 'hold' });
        await callTool('setTransformKeyframe', { id: graphics.id, time: 1, x: 45, y: 0, scale: 100 });
        const easedOutput = path.join(scratch, 'Held overlay.mp4');
        await callTool('export', { path: easedOutput, encoder: 'cpu', processing: 'cpu' }, 90_000);
        const heldPixel = (time) => pixel(execFileSync('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', easedOutput,
          '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true, timeout: 12_000 }), 160, 90);
        assert.ok(heldPixel(0.9)[2] > 80, 'Hold keeps the overlay centered before its next keyframe.');
        assert.ok(heldPixel(1.2)[2] < 35, 'The overlay moves away from center at its next keyframe.');
        await callTool('setTransformKeyframe', { id: graphics.id, time: 1.5, x: 45, y: 0, scale: 100 });
        await callTool('selectById', { id: graphics.id });
        await page.getByRole('combobox', { name: 'Saved keyframe' }).selectOption({ label: '1 s' });
        await page.getByRole('button', { name: 'Update keyframe', exact: true }).waitFor();
        const portableProject = path.join(scratch, 'Portable LUT.cutline');
        await editor.evaluate(({ dialog }, file) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        }, portableProject);
        await page.getByRole('button', { name: 'Save project', exact: true }).click();
        await page.getByText('Saved locally', { exact: true }).waitFor({ state: 'attached' });
        await fs.unlink(cube);
        await page.getByRole('button', { name: 'Open project' }).click();
        await page.getByRole('group', { name: 'Graphics track' }).getByRole('button', { name: /Half blue/ }).waitFor();
        assert.equal((await callTool('listLuts', {})).items[0].id, luts.items[0].id);
        const reopenedScopes = await callTool('getColorScopes', { id: 'before', time: 0 });
        assert.deepEqual(reopenedScopes.histogram, scopes.histogram);
        await editor.evaluate(({ dialog }, file) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        }, effectsProject);
        await page.getByRole('button', { name: 'Open project' }).click();
        await page.getByRole('button', { name: 'Remove pauses', exact: true }).click();
        await page.getByRole('status').getByText(/No pauses or timeline gaps found|s removed/).waitFor({ timeout: 30_000 });
      }
    } finally {
      await page.evaluate(() => window.cutline.setAutomationEnabled(false));
    }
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
