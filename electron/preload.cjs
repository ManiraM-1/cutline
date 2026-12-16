const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cutline', {
  openMedia: () => ipcRenderer.invoke('media:open'),
  readPeaks: (path, duration) => ipcRenderer.invoke('media:waveform', path, duration),
  openProject: () => ipcRenderer.invoke('project:open'),
  saveProject: (project) => ipcRenderer.invoke('project:save', project),
  exportVideo: (project) => ipcRenderer.invoke('export:start', project),
  runAutoEdit: (project, exportAfter) => ipcRenderer.invoke('auto-edit:start', project, exportAfter),
  cancelAutoEdit: () => ipcRenderer.invoke('auto-edit:cancel'),
  onAutoEditProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('auto-edit:progress', listener);
    return () => ipcRenderer.removeListener('auto-edit:progress', listener);
  },
  recordingSources: () => ipcRenderer.invoke('recording:sources'),
  beginRecording: (options) => ipcRenderer.invoke('recording:begin', options),
  recordingStarted: (id) => ipcRenderer.invoke('recording:started', id),
  appendRecording: (id, stream, bytes) => ipcRenderer.invoke('recording:append', id, stream, bytes),
  finishRecording: (id) => ipcRenderer.invoke('recording:finish', id),
  cancelRecording: (id) => ipcRenderer.invoke('recording:cancel', id),
  importLut: () => ipcRenderer.invoke('lut:import'),
  getColorScopes: (project, id, time) => ipcRenderer.invoke('color:scopes', project, id, time),
  getCaptionStatus: () => ipcRenderer.invoke('captions:status'),
  setupCaptions: () => ipcRenderer.invoke('captions:setup'),
  generateCaptions: () => ipcRenderer.invoke('captions:generate'),
  cancelCaptions: () => ipcRenderer.invoke('captions:cancel'),
  exportSubtitles: (project) => ipcRenderer.invoke('captions:export-srt', project),
  onCaptionStatus: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('captions:state', listener);
    return () => ipcRenderer.removeListener('captions:state', listener);
  },
  getAutomationStatus: () => ipcRenderer.invoke('automation:status'),
  setAutomationEnabled: (enabled) => ipcRenderer.invoke('automation:set-enabled', enabled),
  syncAutomationState: (state) => ipcRenderer.send('automation:state', state),
  respondAutomationCommand: (result) => ipcRenderer.send('automation:result', result),
  mediaUrl: (path) => `cutline-media://local?path=${encodeURIComponent(path)}`,
  onExportProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('export:progress', listener);
    return () => ipcRenderer.removeListener('export:progress', listener);
  },
  onAutomationCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('automation:command', listener);
    return () => ipcRenderer.removeListener('automation:command', listener);
  },
});
