const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createAutomationService } = require('./automation.cjs');
const { analyzeMedia } = require('./media-analysis.cjs');
const { removePauses, validateTimeline } = require('./auto-edit.cjs');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cutline-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
]);

let mainWindow;
let automation;
let automationReady;
let activeExport = null;
let autoEditJob = null;
const readableMedia = new Set();
const pendingAutomationCommands = new Map();
const mediaExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.mp3', '.wav', '.m4a', '.aac']);

function requireLocalPath(filePath, extensions) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.startsWith('\\\\') ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(filePath)) ||
      !extensions.has(path.extname(filePath).toLowerCase())) {
    throw new Error('Use a supported local file on a drive with an absolute path.');
  }
}

function sendAutomationCommand(name, args) {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('The Cutline editor window is not available.');
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingAutomationCommands.delete(id);
      reject(new Error(`Automation tool ${name} timed out.`));
    }, 15_000);
    pendingAutomationCommands.set(id, { resolve, reject, timeout });
    mainWindow.webContents.send('automation:command', { id, name, args });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 540,
    backgroundColor: '#080b1d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function runJson(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `${command} exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(new Error(`Could not read media metadata: ${error.message}`));
      }
    });
  });
}

async function inspectMedia(filePath) {
  requireLocalPath(filePath, mediaExtensions);
  if (!(await fs.stat(filePath)).isFile()) throw new Error('The path does not name a media file.');
  const probe = await runJson('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist', 'file,pipe',
    '-show_entries',
    'format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,r_frame_rate',
    '-of',
    'json',
    filePath,
  ]);
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio');
  const [rateTop = '0', rateBottom = '1'] = (video?.r_frame_rate || '0/1').split('/');
  const duration = Number(probe.format?.duration || 0);
  if ((!video && !audio) || !Number.isFinite(duration) || duration < 0.04) {
    throw new Error('The file has no supported media stream with a usable duration.');
  }
  return {
    id: crypto.randomUUID(),
    path: filePath,
    name: path.basename(filePath),
    duration,
    bytes: Number(probe.format?.size || 0),
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    frameRate: Number(rateTop) / Math.max(1, Number(rateBottom)),
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
  };
}

function canRunMediaTool(command) {
  return new Promise((resolve) => {
    const check = spawn(command, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    check.once('error', () => resolve(false));
    check.once('close', (code) => resolve(code === 0));
  });
}

async function confirmMediaTools() {
  const [ffmpeg, ffprobe] = await Promise.all([canRunMediaTool('ffmpeg'), canRunMediaTool('ffprobe')]);
  const missing = [!ffmpeg && 'FFmpeg', !ffprobe && 'FFprobe'].filter(Boolean);
  if (!missing.length) return true;

  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Set up video tools',
    message: `Cutline could not start ${missing.join(' and ')}.`,
    detail: 'Install FFmpeg for Windows, then reopen Cutline and try importing again.',
    buttons: ['Open setup guide', 'Close'],
    cancelId: 1,
    defaultId: 0,
  });
  if (response === 0) await shell.openExternal('https://github.com/ManiraM-1/cutline#requirements');
  return false;
}

ipcMain.handle('media:open', async () => {
  if (!(await confirmMediaTools())) return [];
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Video and audio', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi', 'mp3', 'wav', 'm4a', 'aac'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled) return [];
  const media = await Promise.all(result.filePaths.map(inspectMedia));
  for (const file of media) readableMedia.add(file.path);
  return media;
});

ipcMain.handle('project:save', async (_event, project) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Cutline project',
    defaultPath: `${project.name || 'Untitled project'}.cutline`,
    filters: [{ name: 'Cutline project', extensions: ['cutline'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fs.writeFile(result.filePath, JSON.stringify({ schemaVersion: 1, project }, null, 2), 'utf8');
  return result.filePath;
});

ipcMain.handle('project:open', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Cutline project',
    properties: ['openFile'],
    filters: [{ name: 'Cutline project', extensions: ['cutline'] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const parsed = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8'));
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.project?.media) || !Array.isArray(parsed.project?.clips)) {
    throw new Error('This file is not a supported Cutline project.');
  }
  for (const file of parsed.project.media) requireLocalPath(file.path, mediaExtensions);
  for (const file of parsed.project.media) readableMedia.add(file.path);
  return { filePath: result.filePaths[0], project: parsed.project };
});

function makeExportArgs(project, outputPath, overwrite) {
  const clips = project.clips
    .filter((clip) => clip.trackId === 'video-main')
    .sort((a, b) => a.start - b.start);
  if (!clips.length) throw new Error('Add at least one video clip before exporting.');

  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const inputs = [];
  const filters = [];
  const concatLabels = [];
  const width = Number(project.canvas?.width || 1080);
  const height = Number(project.canvas?.height || 1920);
  const frameRate = Number(project.canvas?.frameRate || 30);

  let cursor = 0;
  clips.forEach((clip, index) => {
    const media = mediaById.get(clip.mediaId);
    if (!media) throw new Error(`Missing media for clip ${clip.id}.`);
    if (!readableMedia.has(media.path)) throw new Error('Reimport media before exporting.');
    const sourceStart = Number(clip.sourceStart || 0);
    const sourceEnd = Number(clip.sourceEnd || media.duration);
    const duration = Math.max(0.04, sourceEnd - sourceStart);
    inputs.push('-ss', String(sourceStart), '-t', String(duration + 0.25), '-protocol_whitelist', 'file,pipe', '-i', media.path);
    const gap = clip.start - cursor;
    const tolerance = 0.002;
    if (gap < -tolerance) throw new Error('Main-track clips overlap. Move clips apart before exporting.');
    if (gap > tolerance) {
      filters.push(
        `color=c=black:s=${width}x${height}:r=${frameRate}:d=${gap},format=yuv420p[vg${index}]`,
        `anullsrc=r=48000:cl=stereo,atrim=duration=${gap}[ag${index}]`,
      );
      concatLabels.push(`[vg${index}][ag${index}]`);
    }
    cursor = clip.start + duration;
    filters.push(
      `[${index}:v]trim=duration=${duration},setpts=PTS-STARTPTS,` +
        `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate},format=yuv420p[v${index}]`,
    );
    if (media.hasAudio) {
      filters.push(
        `[${index}:a]atrim=duration=${duration},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${index}]`,
      );
    } else {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration},asetpts=PTS-STARTPTS[a${index}]`);
    }
    concatLabels.push(`[v${index}][a${index}]`);
  });

  filters.push(`${concatLabels.join('')}concat=n=${concatLabels.length}:v=1:a=1[vout][aout]`);
  return [
    overwrite ? '-y' : '-n',
    '-nostdin',
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:2',
    '-nostats',
    outputPath,
  ];
}

async function runExport(project, outputPath, overwrite = false, options = {}) {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  if (activeExport) throw new Error('An export is already running.');
  const total = Math.max(...project.clips.filter((clip) => clip.trackId === 'video-main')
    .map((clip) => clip.start + clip.sourceEnd - clip.sourceStart));
  const job = { active: true, progress: 0, state: 'running' };
  activeExport = job;
  let stagingDirectory;
  const sendProgress = (progress) => {
    job.progress = progress;
    if (onProgress) onProgress(progress);
    else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', progress);
  };
  try {
    if (overwrite && !signal) {
      await encode(makeExportArgs(project, outputPath, true));
    } else {
      const existing = await fs.lstat(outputPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (existing && !overwrite) throw new Error('The output file already exists. Choose a new path.');
      stagingDirectory = await fs.mkdtemp(path.join(path.dirname(outputPath), '.cutline-export-'));
      const stagedVideo = path.join(stagingDirectory, 'output.mp4');
      await encode(makeExportArgs(project, stagedVideo, false));
      signal?.throwIfAborted();
      await fs.copyFile(stagedVideo, outputPath, overwrite ? 0 : fs.constants.COPYFILE_EXCL);
    }
    sendProgress(1);
    return outputPath;
  } finally {
    activeExport = null;
    if (stagingDirectory) {
      await fs.unlink(path.join(stagingDirectory, 'output.mp4')).catch(() => {});
      await fs.rmdir(stagingDirectory).catch(() => {});
    }
  }

  function encode(args) {
    return new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', args, { windowsHide: true, signal });
      let errorText = '';
      child.stderr.on('data', (chunk) => {
        errorText = (errorText + chunk.toString()).slice(-4000);
        const match = [...errorText.matchAll(/out_time_us=(\d+)/g)].at(-1);
        if (match) sendProgress(Math.min(0.99, Number(match[1]) / 1_000_000 / total));
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorText.slice(-2000) || `FFmpeg exited with code ${code}`));
      });
    });
  }
}

ipcMain.handle('export:start', async (_event, project) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export video',
    defaultPath: `${project.name || 'Untitled project'}.mp4`,
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  if (result.canceled || !result.filePath) return null;
  return runExport(project, result.filePath, true);
});

ipcMain.handle('auto-edit:start', async (_event, project, exportAfter) => {
  if (autoEditJob || activeExport) throw new Error('Another editing or export job is already running.');
  validateTimeline(project);
  const controller = new AbortController();
  autoEditJob = controller;
  const progress = (update) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('auto-edit:progress', update);
  };
  try {
    let filePath;
    if (exportAfter === true) {
      const name = (project.name || 'Untitled project').replace(/[<>:"/\\|?*]+/g, '-').slice(0, 80);
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save auto-edited video',
        defaultPath: `${name} - auto edit.mp4`,
        filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      filePath = result.filePath;
      requireLocalPath(filePath, new Set(['.mp4']));
      if (project.media.some((media) => path.resolve(media.path).toLowerCase() === path.resolve(filePath).toLowerCase())) {
        throw new Error('Choose an export file that is different from your source video.');
      }
    }
    progress({ phase: 'analyzing', progress: 0 });
    const edited = await removePauses(project, {
      signal: controller.signal,
      onProgress: progress,
      allowMedia: (mediaPath) => readableMedia.has(mediaPath),
    });
    if (filePath) {
      progress({ phase: 'exporting', progress: 0 });
      try {
        await runExport(edited.project, filePath, true, {
          signal: controller.signal,
          onProgress: (value) => progress({ phase: 'exporting', progress: value }),
        });
      } catch (error) {
        if (controller.signal.aborted) return { canceled: true };
        return { ...edited, exportError: error.message };
      }
    }
    return { ...edited, filePath };
  } catch (error) {
    if (controller.signal.aborted) return { canceled: true };
    throw error;
  } finally {
    autoEditJob = null;
  }
});

ipcMain.handle('auto-edit:cancel', () => {
  autoEditJob?.abort();
});

async function handleAutomationTool(name, args) {
  if (autoEditJob && !['appState', 'state', 'title', 'clips', 'elements', 'getElement', 'getCanvas', 'tracks', 'mediaBin', 'getCapabilities', 'exportStatus'].includes(name)) {
    throw new Error('Wait for the automatic edit in the app to finish.');
  }
  if (name === 'wait') {
    const seconds = Math.min(10, Math.max(0, Number(args.seconds ?? 1)));
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    return { ok: true, waitedSeconds: seconds };
  }

  if (name === 'probeMedia') return inspectMedia(args.path);

  if (name === 'addMedia' || name === 'importMedia' || name === 'importToMediaBin') {
    const media = await inspectMedia(args.path);
    readableMedia.add(media.path);
    return sendAutomationCommand(name === 'importToMediaBin' ? '__importToMediaBin' : '__addMedia', { media });
  }

  if (['sampleFrames', 'findPauses', 'detectCuts'].includes(name)) {
    return analyzeMedia(automation.getState()?.project, name, args);
  }

  if (name === 'exportStatus') return activeExport || { active: false, progress: 0, state: 'idle' };

  if (name === 'export') {
    const { project } = await sendAutomationCommand('__projectSnapshot', {});
    requireLocalPath(args.path, new Set(['.mp4']));
    if (project.clips.some((clip) => clip.trackId !== 'video-main')) {
      throw new Error('AI export currently requires a project with only main-track clips.');
    }
    const result = await runExport(project, args.path);
    return { ok: true, path: result };
  }

  if (name === 'saveProject') {
    const snapshot = await sendAutomationCommand('__projectSnapshot', {});
    let filePath = snapshot.projectFile;
    if (!filePath) {
      const safeName = (snapshot.project.name || 'Untitled project').replace(/[<>:"/\\|?*]+/g, '-').trim();
      const projectsDirectory = path.join(app.getPath('userData'), 'projects');
      await fs.mkdir(projectsDirectory, { recursive: true });
      filePath = path.join(projectsDirectory, `${safeName.slice(0, 64) || 'Untitled project'}-${crypto.randomUUID()}.cutline`);
    }
    await fs.writeFile(filePath, JSON.stringify({ schemaVersion: 1, project: snapshot.project }, null, 2), 'utf8');
    await sendAutomationCommand('__projectSaved', { filePath, snapshot: JSON.stringify(snapshot.project) });
    return { ok: true, path: filePath };
  }

  return sendAutomationCommand(name, args);
}

ipcMain.handle('automation:status', async () => {
  await automationReady;
  return automation.getStatus();
});
ipcMain.handle('automation:set-enabled', async (_event, enabled) => {
  await automationReady;
  return automation.setEnabled(enabled === true);
});
ipcMain.on('automation:state', (_event, state) => automation?.setState(state));
ipcMain.on('automation:result', (_event, result) => {
  const pending = pendingAutomationCommands.get(result.id);
  if (!pending) return;
  clearTimeout(pending.timeout);
  pendingAutomationCommands.delete(result.id);
  if (result.ok) pending.resolve(result.value);
  else pending.reject(new Error(result.error || 'Automation command failed.'));
});

app.whenReady().then(() => {
  protocol.handle('cutline-media', (request) => {
    const url = new URL(request.url);
    const filePath = url.searchParams.get('path');
    if (!filePath || !readableMedia.has(filePath)) return new Response('Media is not available.', { status: 404 });
    const range = request.headers.get('range');
    return net.fetch(pathToFileURL(filePath).toString(), range ? { headers: { Range: range } } : {});
  });
  automation = createAutomationService({
    configPath: path.join(app.getPath('userData'), 'automation.json'),
    onToolCall: handleAutomationTool,
  });
  automationReady = automation.loadConfig().catch((error) => console.error('Cutline automation settings:', error.message));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  automation?.stop();
});
