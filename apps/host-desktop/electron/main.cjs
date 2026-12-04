const { app, BrowserWindow, dialog, ipcMain, powerMonitor } = require('electron');
const { spawn } = require('node:child_process');
const { copyFile } = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');

const { hosting } = require('./hosting.cjs');

let host;
let window;
let agent;
let onlineAfterCheck = false;
let quitting = false;
let shutdownFinished = false;
let snapshot = { state: 'starting', detail: '' };

function update(state, detail = '') {
  snapshot = { state, detail };
  if (state === 'completed') {
    host?.verify(true);
    if (onlineAfterCheck) host?.toggle(true);
  }
  if (['completed', 'failed', 'offline', 'stopped'].includes(state)) onlineAfterCheck = false;
  if (state === 'ready' && onlineAfterCheck) {
    update('preparing');
    send('run');
    return;
  }
  if (['offline', 'failed'].includes(state)) host?.verify(false);
  if (window && !window.isDestroyed()) window.webContents.send('runner:state', snapshot);
}

function folder() {
  return path.join(app.getPath('userData'), 'runner');
}

function executable() {
  const root = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'dist');
  const exe = process.platform === 'win32' ? 'grove-agent.exe' : 'grove-agent';
  return path.join(root, 'agent', 'grove-agent', exe);
}

function startAgent() {
  update('starting');
  const child = spawn(executable(), [folder()], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  agent = child;
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (agent !== child || quitting) return;
    try {
      const { state, detail } = JSON.parse(line);
      if (snapshot.state === 'stopping' && ['running', 'preparing'].includes(state)) return;
      update(state, detail);
    } catch {
      update('failed', 'The local agent returned an invalid response.');
    }
  });
  child.on('error', () => update('offline', 'Build the bundled agent, then retry.'));
  child.on('close', () => {
    agent = undefined;
    if (quitting && shutdownFinished) app.quit();
    else if (snapshot.state !== 'offline')
      update('offline', 'The local agent exited. Retry to reconnect.');
  });
}

function send(command) {
  if (agent?.stdin.writable) agent.stdin.write(JSON.stringify({ command }) + '\n');
}

function createWindow() {
  window = new BrowserWindow({
    width: 790,
    height: 690,
    minWidth: 490,
    minHeight: 600,
    title: 'Grove Host',
    backgroundColor: '#f6f7f0',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.loadFile(path.join(__dirname, '../renderer/index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    ipcMain.handle('runner:state', () => snapshot);
    ipcMain.handle('runner:run', () => {
      if (host.work.busy()) return;
      if (snapshot.state === 'offline' && !agent) return startAgent();
      if (!['ready', 'failed', 'stopped', 'completed'].includes(snapshot.state)) return;
      update('preparing', 'Checking Docker…');
      send('run');
    });
    ipcMain.handle('runner:stop', () => {
      if (!['preparing', 'running'].includes(snapshot.state)) return;
      update('stopping', 'Cleaning up the job…');
      send('stop');
    });
    ipcMain.handle('runner:save', async () => {
      if (snapshot.state !== 'completed') return;
      const { filePath } = await dialog.showSaveDialog(window, {
        defaultPath: 'grove-result.json',
      });
      if (filePath) await copyFile(path.join(folder(), 'result.json'), filePath);
    });
    host = hosting(
      app.getPath('userData'),
      executable(),
      (state) => {
        if (window && !window.isDestroyed()) window.webContents.send('host:update', state);
      },
      () => ['ready', 'completed', 'stopped', 'failed'].includes(snapshot.state),
    );
    ipcMain.handle('host:accept', (_, id) => host.work.accept(id));
    ipcMain.handle('host:decline', (_, id) => host.work.decline(id));
    ipcMain.handle('host:stopJob', () => {
      host.work.stop();
    });
    ipcMain.handle('host:state', () => host.view());
    ipcMain.handle('host:pair', () => host.pair());
    ipcMain.handle('host:limits', (_, limits) => host.limits(limits));
    ipcMain.handle('host:logout', () => {
      onlineAfterCheck = false;
      return host.logout();
    });
    ipcMain.handle('host:online', (_, enabled) => {
      const current = host.view();
      if (!enabled || current.verified) return host.toggle(enabled);
      if (!current.device || !current.connected || host.work.busy()) return;
      onlineAfterCheck = true;
      if (snapshot.state === 'offline' && !agent) return startAgent();
      if (['ready', 'failed', 'stopped', 'completed'].includes(snapshot.state)) {
        update('preparing');
        send('run');
      }
    });
    createWindow();
    powerMonitor.on('resume', () => {
      onlineAfterCheck = false;
      host.wake();
    });
    host.start();
    startAgent();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (shutdownFinished && !agent) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    Promise.resolve(host?.close()).finally(() => {
      shutdownFinished = true;
      if (!agent) {
        app.quit();
        return;
      }
      send('quit');
      agent.stdin.end();
    });
  });
}
