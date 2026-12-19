// Trade Ethiopia Attendance for Windows.
//
// This is a window onto the hosted attendance system, nothing more. It loads the same web app
// staff use in a browser (Vercel + Neon), so there is one set of screens, one login and one
// database. The app holds no attendance data, no database address and no server secret.
// The fingerprint relay (relay/) is separate and keeps running whether this app is open or not.
//
// Why the hosted page is loaded instead of a copy of the screens bundled inside the app: the
// server's login cookie is SameSite=Strict and changes are accepted only from the app's own origin.
// A bundled copy would run from file:// and every change would be refused. Loading the real origin
// keeps that protection and means every web deployment reaches the desktop app at once.
'use strict';
const { app, BrowserWindow, Menu, session, shell, dialog, Notification, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const APP_NAME = 'Trade Ethiopia Attendance';
const PRODUCTION_URL = 'https://attendance-tracking-dusky.vercel.app';
const PARTITION = 'persist:attendance';
// The offline screen is served from inside the app on a private app:// address instead of file://
// (file:// pages get no special rights in this app; the "grant file protocol privileges" fuse is off).
// Only these files can be served.
const LOCAL = 'app://local';
const LOCAL_FILES = { '/offline.html': 'text/html', '/offline.css': 'text/css', '/offline.js': 'text/javascript', '/assets/icon.png': 'image/png' };
const OFFLINE_PAGE = LOCAL + '/offline.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
const ICON = path.join(__dirname, 'assets', 'icon.png');
// Only these browser permissions are ever granted, and only to the attendance origin.
// Location is used by the phone check-in and the office location setting.
const ALLOWED_PERMISSIONS = new Set(['geolocation', 'clipboard-sanitized-write', 'fullscreen']);

app.setName(APP_NAME);
// The taskbar groups windows and picks their icon by this ID. The development copy (electron.exe, with
// Electron's own icon) gets a different one, or Windows may show its icon for the installed app.
app.setAppUserModelId(app.isPackaged ? 'com.tradeethiopia.attendance' : 'com.tradeethiopia.attendance.dev');
app.enableSandbox();

// ---------- Log (userData/logs/desktop.log, kept small) ----------
const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'desktop.log');
function log(...parts) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.1');
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${parts.join(' ')}\n`);
  } catch { /* logging must never stop the app */ }
}

// ---------- Which address the app opens ----------
// Always the production address. For testing only, --app-url= may point at a server on this
// same computer (http://localhost or 127.0.0.1); any other address is ignored, so the app can
// never be turned into a window onto someone else's site.
function chooseOrigin() {
  const asked = process.argv.find(a => a.startsWith('--app-url='))?.slice('--app-url='.length);
  if (asked) {
    try {
      const u = new URL(asked);
      if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) { log('test address in use:', u.origin); return u.origin; }
    } catch { /* fall through */ }
    log('ignored --app-url (only http://localhost is accepted for testing)');
  }
  return PRODUCTION_URL;
}
const ORIGIN = chooseOrigin();
const TESTING = ORIGIN !== PRODUCTION_URL;

const isTrusted = url => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };
const isOfflinePage = url => typeof url === 'string' && url.split(/[?#]/)[0] === OFFLINE_PAGE;

// Links to other websites (for example "Check this point on a map") open in the normal browser.
function openOutside(url) {
  let u; try { u = new URL(url); } catch { return; }
  if (['https:', 'http:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.href).catch(e => log('open outside failed', e.message));
  else log('blocked link with protocol', u.protocol);
}

// ---------- Small settings file (userData/settings.json) ----------
const settingsFile = path.join(app.getPath('userData'), 'settings.json');
function readJson(file, fallback) { try { return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return { ...fallback }; } }
function writeJson(file, data) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); }
  catch (e) { log('could not save', path.basename(file), e.message); }
}
const settings = readJson(settingsFile, { signOutOnClose: false, window: null });
const saveSettings = () => writeJson(settingsFile, settings);

// ---------- One window only ----------
if (!app.requestSingleInstanceLock()) { app.quit(); }
let win = null;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

// ---------- Security rules for every page the app opens ----------
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', e => e.preventDefault());
  // Every navigation, in the window or in any frame, must stay on the attendance origin.
  // The local offline screen may navigate back to the origin, and nowhere else.
  contents.on('will-frame-navigate', e => {
    if (isTrusted(e.url)) return;
    e.preventDefault();
    if (e.isMainFrame) openOutside(e.url);
  });
  contents.on('will-redirect', e => { if (!isTrusted(e.url)) { e.preventDefault(); log('blocked redirect to another site'); } });
  // New windows are never opened: the app's own pages load in the main window, other sites in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (isTrusted(url)) contents.loadURL(url);
    else openOutside(url);
    return { action: 'deny' };
  });
});

function secureSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, permission, done, details) => {
    const ok = isTrusted(details.requestingUrl) && ALLOWED_PERMISSIONS.has(permission);
    if (!ok) log('refused permission', permission);
    done(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isTrusted(origin) && ALLOWED_PERMISSIONS.has(permission));
  ses.setUserAgent(`${ses.getUserAgent()} TradeEthiopiaAttendanceDesktop/${app.getVersion()}`);
  ses.on('will-download', onDownload);
  ses.protocol.handle('app', async request => {
    const u = new URL(request.url);
    const type = u.host === 'local' && LOCAL_FILES[u.pathname];
    if (!type) return new Response('Not found', { status: 404 });
    const body = await fs.promises.readFile(path.join(__dirname, ...u.pathname.split('/').filter(Boolean)));
    return new Response(body, { headers: { 'content-type': type } });
  });
  // Chromium writes cookies to disk only every so often. Write them as soon as the login cookie
  // changes, so logging in (or out) is remembered even if the computer loses power right after.
  let flush = null;
  ses.cookies.on('changed', () => {
    clearTimeout(flush);
    flush = setTimeout(() => ses.cookies.flushStore().catch(e => log('cookie save failed', e.message)), 500);
  });
  return ses;
}

// ---------- Downloads: PDF and Excel exports, leave documents ----------
// Saved straight into the Windows Downloads folder (as a browser does), without overwriting an
// existing file; a notification says where it went and opens it when clicked.
function freePath(dir, name) {
  const clean = (name || 'download').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 180) || 'download';
  const ext = path.extname(clean), base = clean.slice(0, clean.length - ext.length);
  let target = path.join(dir, clean);
  for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i})${ext}`);
  return target;
}
function onDownload(event, item) {
  const from = item.getURL();
  if (!isTrusted(from) && !from.startsWith('blob:' + ORIGIN + '/')) { event.preventDefault(); log('blocked download from another site'); return; }
  const target = freePath(app.getPath('downloads'), item.getFilename());
  item.setSavePath(target);
  item.on('updated', () => { if (win && item.getTotalBytes()) win.setProgressBar(item.getReceivedBytes() / item.getTotalBytes()); });
  item.once('done', (_e, state) => {
    if (win) win.setProgressBar(-1);
    if (state === 'completed') {
      log('downloaded', path.basename(target));
      if (Notification.isSupported()) {
        const n = new Notification({ title: 'Download complete', body: `${path.basename(target)} was saved in Downloads. Click to open it.`, icon: ICON });
        n.on('click', () => shell.openPath(target));
        n.show();
      }
    } else {
      log('download', state, path.basename(target));
      if (state !== 'cancelled' && win) dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, message: 'The download did not finish.', detail: 'Check the internet connection and try again.' });
    }
  });
}

// ---------- Offline screen ----------
// Shown when the attendance system cannot be reached. It tries again by itself and returns to
// the page the user was on as soon as the system answers.
// The check is made here, not by the offline page: the server marks its answers same-origin only
// (Cross-Origin-Resource-Policy), so a check from the local page would always look like a failure.
const IGNORED_ERRORS = new Set([-3]); // ERR_ABORTED: a download or a page replaced before it finished
const RETRY_SECONDS = [5, 10, 20, 30];
let retryTimer = null, retryCount = 0;
// A page that fails to load is not proof that the system is out of reach: on a slow or unsteady line a load can
// time out or be cut while the server still answers. So before the offline screen, the app asks the server
// directly (and waits up to 20 s for it). If it answers, the page is simply loaded again (twice at most within
// two minutes); only when it does not answer is the offline screen shown.
const CHECK_MS = 20000;
let quickRetries = [];
async function reachable() {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), CHECK_MS);
  try { await session.fromPartition(PARTITION).fetch(ORIGIN + '/', { method: 'HEAD', cache: 'no-store', signal: ctl.signal }); return true; }
  catch { return false; } finally { clearTimeout(timer); }
}
async function loadFailed(failedUrl, description) {
  const back = isTrusted(failedUrl) ? failedUrl : ORIGIN + '/';
  quickRetries = quickRetries.filter(at => Date.now() - at < 120000);
  if (quickRetries.length < 2 && await reachable()) {
    if (!win || win.isDestroyed()) return;
    quickRetries.push(Date.now());
    log('a page did not load (' + description + ') but the system answers: loading it again');
    win.loadURL(back);
    return;
  }
  if (win && !win.isDestroyed()) showOffline(failedUrl, description);
}
function showOffline(failedUrl, description) {
  const back = isTrusted(failedUrl) ? failedUrl : ORIGIN + '/';
  log('cannot reach the system:', description);
  win.loadURL(`${OFFLINE_PAGE}?${new URLSearchParams({ url: back, reason: description || '' })}`);
  scheduleRetry(back);
}
function scheduleRetry(back) {
  clearTimeout(retryTimer);
  const seconds = RETRY_SECONDS[Math.min(retryCount++, RETRY_SECONDS.length - 1)];
  retryTimer = setTimeout(async () => {
    if (!win || win.isDestroyed() || !isOfflinePage(win.webContents.getURL())) return;
    try {
      // Any answer from the server, even an error page, means it can be reached again.
      await session.fromPartition(PARTITION).fetch(ORIGIN + '/', { method: 'HEAD', cache: 'no-store' });
      log('the system answers again');
      win.loadURL(back);
    } catch (e) { log('still not reachable:', e?.cause?.message || e?.message || e); scheduleRetry(back); }
  }, seconds * 1000);
}

// ---------- Window ----------
function createWindow() {
  const ses = secureSession();
  const saved = settings.window || {};
  win = new BrowserWindow({
    title: APP_NAME,
    icon: ICON,
    width: saved.width || 1280, height: saved.height || 820,
    x: saved.x, y: saved.y,
    minWidth: 960, minHeight: 620,
    show: false,
    backgroundColor: '#f4f5f1',
    autoHideMenuBar: true, // the menu appears when Alt is pressed
    webPreferences: {
      session: ses,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      spellcheck: true,
      devTools: !app.isPackaged,
    },
  });
  if (saved.maximized) win.maximize();

  const startHidden = process.argv.includes('--minimized');
  let shown = false;
  const reveal = () => { if (shown) return; shown = true; if (startHidden) win.minimize(); else win.show(); };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 4000); // a slow connection must not leave the user without a window

  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || IGNORED_ERRORS.has(code) || isOfflinePage(url)) return;
    loadFailed(url, description);
  });
  // A real answer from the server resets the retry delay. (An error page is shown under the failed
  // address too, so "finished loading" alone does not prove the system answered.)
  win.webContents.on('did-navigate', (_e, url, httpCode) => { if (isTrusted(url) && httpCode > 0) { retryCount = 0; clearTimeout(retryTimer); } });
  win.webContents.on('render-process-gone', (_e, d) => { log('page stopped:', d.reason); if (d.reason !== 'clean-exit') win.loadURL(ORIGIN + '/'); });
  win.webContents.on('context-menu', (_e, p) => editMenu(p));

  // Remember size and position for next time.
  const remember = () => {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    settings.window = { ...win.getNormalBounds(), maximized: win.isMaximized() };
  };
  win.on('resize', remember); win.on('move', remember);
  win.on('close', () => { remember(); saveSettings(); });
  win.on('closed', () => { win = null; });

  win.loadURL(ORIGIN + '/');
}

// Right-click menu for text: cut, copy, paste and spelling suggestions.
function editMenu(p) {
  const items = [];
  for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
  if (items.length) items.push({ type: 'separator' });
  if (p.isEditable) items.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
  else if (p.selectionText) items.push({ role: 'copy' });
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

// ---------- Start with Windows ----------
const LOGIN_ARGS = ['--minimized'];
const startsWithWindows = () => app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin;
function setStartWithWindows(on) { app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: LOGIN_ARGS }); log('start with Windows:', on); }

// ---------- Updates ----------
// The installer and latest.yml are published under <production address>/desktop/ (see README).
// Until something is published there, checks simply find nothing.
let updater = null;
function setUpUpdates() {
  if (!app.isPackaged || TESTING) return;
  try {
    updater = require('electron-updater').autoUpdater;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.logger = { info: m => log('update:', m), warn: m => log('update warning:', m), error: m => log('update error:', m), debug: () => {} };
    updater.on('update-downloaded', async info => {
      const r = await dialog.showMessageBox(win, { type: 'info', title: APP_NAME, buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
        message: `Version ${info.version} is ready.`, detail: 'Restart the app to use it. Otherwise it is installed the next time the app closes.' });
      if (r.response === 0) updater.quitAndInstall();
    });
    updater.on('error', e => log('update check failed:', e?.message || e));
    const check = () => updater.checkForUpdates().catch(e => log('update check failed:', e?.message || e));
    setTimeout(check, 15000);
    setInterval(check, 6 * 3600 * 1000);
  } catch (e) { log('updates unavailable:', e.message); }
}
async function checkForUpdatesNow() {
  if (!updater) { dialog.showMessageBox(win, { title: APP_NAME, message: 'Updates are checked only in the installed app.' }); return; }
  try {
    const r = await updater.checkForUpdates();
    const newer = r?.isUpdateAvailable ?? (r?.updateInfo && r.updateInfo.version !== app.getVersion());
    dialog.showMessageBox(win, { title: APP_NAME, message: newer ? `Version ${r.updateInfo.version} is being downloaded. You will be asked to restart when it is ready.` : `You have the newest version (${app.getVersion()}).` });
  } catch {
    dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, message: 'Could not check for updates.', detail: 'There may be no internet connection, or no update has been published yet.' });
  }
}

// ---------- Menu (press Alt to show it) ----------
function buildMenu() {
  const go = url => win && win.loadURL(url);
  const template = [
    { label: '&File', submenu: [
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => win?.webContents.print({}) },
      { label: 'Open Downloads folder', click: () => shell.openPath(app.getPath('downloads')) },
      { type: 'separator' },
      { label: 'Start with Windows', type: 'checkbox', checked: startsWithWindows(), click: i => setStartWithWindows(i.checked) },
      { label: 'Sign out when the app closes', type: 'checkbox', checked: settings.signOutOnClose, click: i => { settings.signOutOnClose = i.checked; saveSettings(); } },
      { type: 'separator' },
      { label: 'Exit', role: 'quit' },
    ] },
    { label: '&Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '&View', submenu: [
      { label: 'Back', accelerator: 'Alt+Left', click: () => win?.webContents.navigationHistory.canGoBack() && win.webContents.navigationHistory.goBack() },
      { label: 'Forward', accelerator: 'Alt+Right', click: () => win?.webContents.navigationHistory.canGoForward() && win.webContents.navigationHistory.goForward() },
      { label: 'Home', accelerator: 'Alt+Home', click: () => go(ORIGIN + '/') },
      { label: 'Reload', accelerator: 'F5', click: () => { const u = win?.webContents.getURL() || ''; go(isTrusted(u) ? u : ORIGIN + '/'); } },
      { type: 'separator' },
      { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
    ] },
    { label: '&Help', submenu: [
      { label: 'Check for updates', click: checkForUpdatesNow },
      { label: 'Open the system in a browser', click: () => openOutside(ORIGIN + '/') },
      { type: 'separator' },
      { label: `About ${APP_NAME}`, click: () => dialog.showMessageBox(win, { title: APP_NAME, icon: ICON, message: APP_NAME,
        detail: `Version ${app.getVersion()}\nConnected to ${ORIGIN}\n\nThe attendance records are kept in the cloud system, not on this computer.\nThe fingerprint reader is read by a separate background program on the office computer.` }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Start and stop ----------
app.whenReady().then(() => {
  log(`started ${app.getVersion()} (${app.isPackaged ? 'installed' : 'development'}) -> ${ORIGIN}`);
  buildMenu();
  createWindow();
  setUpUpdates();
});

let signingOut = false;
app.on('before-quit', e => {
  if (!settings.signOutOnClose || signingOut) return;
  // Sign out on this computer: the session cookie is removed before the app closes.
  e.preventDefault(); signingOut = true;
  session.fromPartition(PARTITION).clearStorageData({ storages: ['cookies'] })
    .catch(err => log('sign out on close failed', err.message))
    .finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
