'use strict';

const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const PREFERRED_PORT = Number(process.env.FISH_PORT || 18774);
const APP_DATA_DIR = app.getPath('userData');
const DB_PATH = process.env.FISH_DB || path.join(APP_DATA_DIR, 'data', 'fish-manor.sqlite3');

let backendProc = null;
let mainWindow = null;

function resolveRuntimePaths() {
  if (app.isPackaged) {
    const backendRoot = path.join(process.resourcesPath, 'app-backend');
    const distDir = path.join(backendRoot, 'fish-manor-three', 'dist');
    const pythonBin =
      process.env.FISH_PYTHON ||
      (process.platform === 'win32'
        ? path.join(process.resourcesPath, 'python-win', 'python.exe')
        : 'python3');
    const iconPath = path.join(process.resourcesPath, 'icon.png');
    return { backendRoot, distDir, pythonBin, iconPath };
  }
  const backendRoot = path.resolve(__dirname, '..', '..');
  const distDir = path.resolve(__dirname, '..', 'dist');
  const pythonBin = process.env.FISH_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const iconPath = path.resolve(__dirname, '..', 'public', 'ui', 'portrait.png');
  return { backendRoot, distDir, pythonBin, iconPath };
}

function loadOptionalDotenv(filePath) {
  const extra = {};
  if (!fs.existsSync(filePath)) return extra;
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
      const eq = cleaned.indexOf('=');
      if (eq <= 0) continue;
      const key = cleaned.slice(0, eq).trim();
      let val = cleaned.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        extra[key] = val;
      }
    }
  } catch {
    // Ignore unreadable optional .env
  }
  return extra;
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function pickPort() {
  if (await isPortAvailable(PREFERRED_PORT)) {
    return PREFERRED_PORT;
  }
  return 0;
}

function stopBackend() {
  if (!backendProc || backendProc.killed) return;
  const pid = backendProc.pid;
  try {
    if (process.platform === 'win32' && pid) {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      backendProc.kill('SIGTERM');
    }
  } catch {
    try {
      backendProc.kill();
    } catch {
      // Ignore already exited process
    }
  }
  backendProc = null;
}

async function startBackend() {
  if (process.env.FISH_BACKEND_URL) {
    return process.env.FISH_BACKEND_URL;
  }

  const { backendRoot, distDir, pythonBin } = resolveRuntimePaths();
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  const port = await pickPort();
  const args = [
    '-m',
    'backend.server',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--db',
    DB_PATH,
    '--web-root',
    distDir,
  ];
  if (process.env.FISH_CONTROLLED === '1') {
    args.push('--controlled');
  }

  const userDotenv = loadOptionalDotenv(path.join(APP_DATA_DIR, '.env'));
  const spawnEnv = {
    ...userDotenv,
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: backendRoot,
  };

  return new Promise((resolve, reject) => {
    let resolved = false;
    let stderrBuf = '';

    backendProc = spawn(pythonBin, args, {
      cwd: backendRoot,
      env: spawnEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const finish = (url) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve(url);
      }
    };

    const fail = (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(err);
      }
    };

    backendProc.stdout.on('data', (chunk) => {
      const text = String(chunk);
      const match = text.match(/Listening on (http:\/\/[^\s]+)/);
      if (match) {
        finish(match[1]);
      }
    });

    backendProc.stderr.on('data', (chunk) => {
      stderrBuf = (stderrBuf + String(chunk)).slice(-3000);
    });

    backendProc.once('error', (err) => {
      fail(new Error(`无法启动本地后端服务（${pythonBin}）：${err.message}`));
    });

    backendProc.once('exit', (code, signal) => {
      if (!resolved) {
        fail(
          new Error(
            `本地后端服务提前退出（code=${code}, signal=${signal}）。\n\n${stderrBuf || '无额外错误输出'}`
          )
        );
      }
    });

    const timer = setTimeout(() => {
      if (port > 0) {
        finish(`http://127.0.0.1:${port}`);
      } else {
        fail(new Error(`本地后端服务启动超时。\n\n${stderrBuf}`));
      }
    }, 15000);
  });
}

async function createWindow() {
  const { iconPath } = resolveRuntimePaths();
  let url;
  try {
    url = await startBackend();
  } catch (err) {
    dialog.showErrorBox('《鱼生有事》启动失败', String(err && err.message ? err.message : err));
    app.quit();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: '鱼生有事 · Life of a Fish',
    backgroundColor: '#1b2621',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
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

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(createWindow);
}

app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  stopBackend();
});
