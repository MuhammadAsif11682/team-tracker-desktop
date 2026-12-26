const { app, BrowserWindow, Tray, Menu, ipcMain, desktopCapturer, powerMonitor,
  safeStorage, screen, shell, systemPreferences, Notification, nativeImage, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { api, Queue, randomDelay } = require('./sync');
const { serverUrl } = require('../config.json');

let win, tray, queue, account = null, session = null, shotTimer, message = '', quitting = false;
const accountFile = () => path.join(app.getPath('userData'), 'account.bin');

function loadAccount() {
  try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(accountFile()))); }
  catch { return null; }
}
function saveAccount() {
  if (safeStorage.isEncryptionAvailable())
    fs.writeFileSync(accountFile(), safeStorage.encryptString(JSON.stringify(account)));
}
function state() {
  return {
    user: account?.user || null, tracking: !!session, startedAt: session?.startedAt || null,
    pending: account ? queue.pending(account.user.id).length : 0, message,
  };
}
function update() {
  win?.webContents.send('state', state());
  tray?.setToolTip(session ? 'Team Tracker: TRACKING' : 'Team Tracker: stopped');
  if (process.platform === 'darwin') tray?.setTitle(session ? '● Tracking' : 'Tracker');
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: session ? 'Tracking is ON' : 'Tracking is OFF', enabled: false },
    { label: 'Open', click: () => win.show() },
    { label: 'Stop tracking', enabled: !!session, click: () => stop('Stopped.') },
    { label: 'Quit', click: () => app.quit() },
  ]));
}
function signOut(why) {
  clearTimeout(shotTimer);
  session = null; account = null; message = why || '';
  fs.rmSync(accountFile(), { force: true });
  update();
}
async function sync() {
  if (!account) return;
  try {
    await queue.flush(serverUrl, account.token, account.user.id);
    if (session) message = 'Connected.';
  } catch (e) {
    if (e.status === 401) return signOut('Please sign in again.');
    message = `Saved on this laptop, will retry. ${e.message}`;
  }
  update();
}

async function capture() {
  if (!session) return;
  const current = session;
  try {
    const { width, height } = screen.getPrimaryDisplay().size;
    const scale = Math.min(1, 1600 / width);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
    });
    if (session !== current) return;
    const takenAt = new Date().toISOString();
    let saved = 0;
    sources.forEach((source, screenIndex) => {
      if (source.thumbnail.isEmpty()) return;
      queue.add(account.user.id, 'screenshot',
        { clientShotId: crypto.randomUUID(), clientSessionId: current.id, takenAt, screenIndex },
        source.thumbnail.toJPEG(60));
      saved++;
    });
    if (!saved) throw new Error('empty capture');
    new Notification({ title: 'Team Tracker', body: 'Screenshot taken', silent: true }).show();
  } catch {
    return stop('Could not capture the screen. Check the screen recording permission.');
  }
  schedule();
  sync();
}
function schedule() {
  clearTimeout(shotTimer);
  // 3 to 7 minutes, 5 minutes on average
  shotTimer = setTimeout(capture, randomDelay(180, 420) * 1000);
}
function start() {
  if (!account || session) return;
  if (process.platform === 'darwin' && ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('screen'))) {
    message = 'Allow Team Tracker in System Settings > Privacy & Security > Screen Recording, then reopen the app.';
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    return update();
  }
  session = { id: crypto.randomUUID(), startedAt: new Date().toISOString() };
  queue.add(account.user.id, 'start', { clientSessionId: session.id, startedAt: session.startedAt });
  message = 'Tracking started.';
  schedule();
  // First screenshot after a few seconds, so problems show at once.
  setTimeout(() => { if (session) capture(); }, 5000);
  sync();
  update();
}
function stop(why) {
  if (!session) return;
  clearTimeout(shotTimer);
  queue.add(account.user.id, 'stop', { clientSessionId: session.id, stoppedAt: new Date().toISOString() });
  session = null; message = why;
  update();
  return sync();
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  app.setAppUserModelId('online.qainnovation.teamtracker');
  queue = new Queue(path.join(app.getPath('userData'), 'queue'));
  account = loadAccount();

  win = new BrowserWindow({
    width: 380, height: 520, resizable: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });

  // 16x16 blue square as tray icon
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([235, 99, 37, 255], i);
  tray = new Tray(nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }));
  tray.on('click', () => win.show());

  ipcMain.handle('get', () => state());
  ipcMain.handle('login', async (_e, email, password) => {
    try {
      const data = await api(serverUrl, '/api/desktop/login',
        { json: { email, password, deviceName: os.hostname() } });
      account = { token: data.token, user: data.user };
      saveAccount();
      message = 'Signed in.';
      sync();
    } catch (e) { message = e.status ? e.message : 'Cannot reach the server. Check your internet.'; }
    update();
  });
  ipcMain.handle('start', () => start());
  ipcMain.handle('stop', () => stop('Stopped.'));
  ipcMain.handle('logout', async () => {
    await stop('Stopped.');
    if (account) await api(serverUrl, '/api/desktop/logout', { token: account.token }).catch(() => {});
    signOut('Signed out.');
  });

  // Never keep tracking while the laptop is asleep or locked.
  powerMonitor.on('suspend', () => stop('Stopped because the laptop went to sleep.'));
  powerMonitor.on('lock-screen', () => stop('Stopped because the screen was locked.'));

  setInterval(() => {
    sync();
    if (session) api(serverUrl, '/api/desktop/heartbeat',
      { token: account.token, json: { clientSessionId: session.id, at: new Date().toISOString() } }).catch(() => {});
  }, 60000);
  update();
  sync();
});

app.on('second-instance', () => win?.show());
app.on('activate', () => win?.show());
app.on('window-all-closed', () => {});
app.on('before-quit', e => {
  if (quitting) return;
  quitting = true;
  if (session) {
    e.preventDefault();
    Promise.race([stop('Stopped.'), new Promise(r => setTimeout(r, 3000))]).finally(() => app.quit());
  }
});
