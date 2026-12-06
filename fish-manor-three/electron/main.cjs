'use strict';

const { app, BrowserWindow, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const DEFAULT_PORT = Number(process.env.FISH_PORT || 8774);
const DB_PATH = process.env.FISH_DB || path.join(app.getPath('userData'), 'fish-manor.sqlite3');

let backendProc = null;
let mainWindow = null;

function startBackend() {
  if (process.env.FISH_BACKEND_URL) {
    return Promise.resolve(process.env.FISH_BACKEND_URL);
  }
  return new Promise((resolve) => {
    const args = [
      '-m', 'backend.server',
      '--host', '127.0.0.1',
      '--port', String(DEFAULT_PORT),
      '--db', DB_PATH,
      '--web-root', DIST_DIR,
    ];
    if (process.env.FISH_CONTROLLED === '1') {
      args.push('--controlled');
    }
    const pythonBin = process.env.FISH_PYTHON || 'python3';
    backendProc = spawn(pythonBin, args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let resolved = false;
    const finish = () => {
      if (!resolved) {
        resolved = true;
        resolve(`http://127.0.0.1:${DEFAULT_PORT}`);
      }
    };
    backendProc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Listening on')) finish();
    });
    setTimeout(finish, 1800);
  });
}

async function createWindow() {
  const url = await startBackend();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: '鱼生有事 · Life of a Fish',
    backgroundColor: '#1b2621',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://') || target.startsWith('http://')) {
      shell.openExternal(target);
    }
    return { action: 'deny' };
  });

  if (process.env.FISH_DEV_URL) {
    await mainWindow.loadURL(process.env.FISH_DEV_URL);
  } else {
    await mainWindow.loadURL(url);
  }
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (backendProc && !backendProc.killed) {
    backendProc.kill('SIGTERM');
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (backendProc && !backendProc.killed) {
    backendProc.kill('SIGTERM');
  }
});
