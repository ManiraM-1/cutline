const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cutline', {
  openMedia: () => ipcRenderer.invoke('media:open'),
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
