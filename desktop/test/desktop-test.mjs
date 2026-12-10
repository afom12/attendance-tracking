// End-to-end check of the desktop app against a TEST server on this computer (never production data).
//
//   1. Start a test server on a throwaway database, for example from server/:
//        PORT=4300 NO_SCHEDULER=1 DATABASE_URL=postgres://.../attendance_test node src/index.js
//   2. From desktop/:
//        set DESKTOP_TEST_USER=...   set DESKTOP_TEST_PASS=...   (an account on the TEST database)
//        node test/desktop-test.mjs --url http://localhost:4300 [--exe "C:\...\Trade Ethiopia Attendance.exe"]
//      Without --exe it runs the development copy (electron .) and also checks the window's settings
//      from the main process. With --exe it checks the installed app.
//
// Files the test downloads are removed from the Downloads folder afterwards.
import { spawn, execFileSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, _electron } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.join(here, '..');
const arg = name => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const URL0 = arg('url') || 'http://localhost:4300';
const EXE = arg('exe');
const USER = process.env.DESKTOP_TEST_USER, PASS = process.env.DESKTOP_TEST_PASS;
if (!USER || !PASS) { console.error('Set DESKTOP_TEST_USER and DESKTOP_TEST_PASS (a TEST account).'); process.exit(2); }
const DEV_EXE = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const DOWNLOADS = path.join(homedir(), 'Downloads');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let port = 9400;

// Starts the app (installed or development) with a debugging port and connects to its window.
async function launch(appUrl, extra = []) {
  const p = ++port;
  const args = [...(EXE ? [] : ['.']), `--app-url=${appUrl}`, `--remote-debugging-port=${p}`, ...extra];
  const child = spawn(EXE || DEV_EXE, args, { cwd: desktopDir, stdio: 'ignore' });
  let browser;
  for (let i = 0; i < 60 && !browser; i++) { await sleep(500); browser = await chromium.connectOverCDP(`http://127.0.0.1:${p}`).catch(() => null); }
  if (!browser) throw new Error('the app did not start');
  let page;
  for (let i = 0; i < 40 && !page; i++) { page = browser.contexts().flatMap(c => c.pages())[0]; if (!page) await sleep(250); }
  // Closing the window ends the app the way a user does; it is forced only if it does not exit.
  const exited = new Promise(r => child.once('exit', r));
  const close = async () => {
    await page.close().catch(() => {});
    if (!(await Promise.race([exited.then(() => true), sleep(8000).then(() => false)]))) child.kill();
    for (const b of [browser, ...links]) await b.close().catch(() => {});
    await sleep(500);
  };
  const links = [];
  return { child, browser, page, close, port: p, extra: links };
}
// Clicks an item of the app's own menu (File, View, Help) from the main process.
const clickMenu = (app, label) => app.evaluate(({ Menu }, label) => {
  const item = Menu.getApplicationMenu().items.flatMap(m => m.submenu ? m.submenu.items : []).find(i => i.label === label);
  item.click();
  return item.checked;
}, label);
const loggedIn = page => page.locator('nav.side-nav').first().waitFor({ timeout: 20000 }).then(() => true, () => false);
const loginForm = page => page.getByLabel('Employee ID or email').waitFor({ timeout: 20000 }).then(() => true, () => false);

async function login(page) {
  await page.getByLabel('Employee ID or email').fill(USER);
  await page.locator('input[autocomplete="current-password"]').fill(PASS);
  await page.getByRole('button', { name: 'Log in' }).click();
  return loggedIn(page);
}
const newFiles = (before, pattern) => readdirSync(DOWNLOADS).filter(f => pattern.test(f) && !before.has(f));
async function waitFile(before, pattern) {
  for (let i = 0; i < 60; i++) {
    const f = newFiles(before, pattern).find(n => !n.endsWith('.crdownload'));
    if (f && statSync(path.join(DOWNLOADS, f)).size > 0) return f;
    await sleep(500);
  }
  return null;
}

// A small forwarder: lets the "offline" test bring the system back on the address the app is waiting for.
function forwarder(listenPort, targetPort) {
  const s = createServer(c => { const u = connect(targetPort, '127.0.0.1'); c.pipe(u).pipe(c); u.on('error', () => c.destroy()); c.on('error', () => u.destroy()); });
  return new Promise(r => s.listen(listenPort, '127.0.0.1', () => r(s)));
}

const made = [];
try {
  console.log(`Testing ${EXE ? 'the installed app: ' + EXE : 'the development copy'} against ${URL0}\n`);

  // ---- Window settings, read from the main process (development copy only) ----
  if (!EXE) {
    const app = await _electron.launch({ executablePath: DEV_EXE, args: ['.', `--app-url=${URL0}`], cwd: desktopDir });
    const w = await app.firstWindow();
    await w.waitForLoadState();
    const prefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
    check('context isolation on', prefs.contextIsolation === true);
    check('Node integration off', prefs.nodeIntegration === false);
    check('renderer sandbox on', prefs.sandbox === true);
    check('no preload script', !prefs.preload);
    check('webview tag off', !prefs.webviewTag);
    // External links: stub the browser opener so the test does not open real websites.
    await app.evaluate(({ shell }) => { global.__opened = []; shell.openExternal = async u => { global.__opened.push(u); }; });
    await w.evaluate(() => { const a = document.createElement('a'); a.href = 'https://www.openstreetmap.org/'; a.target = '_blank'; a.rel = 'noreferrer'; document.body.append(a); a.click(); });
    await sleep(800);
    const opened = await app.evaluate(() => global.__opened);
    check('link to another site opens in the normal browser, not in the app', opened.length === 1 && opened[0].startsWith('https://www.openstreetmap.org') && app.windows().length === 1);
    await w.evaluate(() => { location.href = 'https://example.com/'; });
    await sleep(1200);
    check('the window cannot be navigated to another site', w.url().startsWith(URL0));
    // Menu option "Start with Windows": adds and removes the Windows sign-in entry.
    const runKey = () => { try { return execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']).toString(); } catch { return ''; } };
    const before = runKey().includes('--minimized');
    await clickMenu(app, 'Start with Windows');
    const on = runKey();
    check('"Start with Windows" adds a start-up entry that opens the app minimised', on.includes('electron.exe') && on.includes('--minimized'));
    await clickMenu(app, 'Start with Windows');
    check('"Start with Windows" can be switched off again', runKey().includes('--minimized') === before);
    await app.close();
  }

  // ---- Start, security as seen by the page, login ----
  let s = await launch(URL0);
  check('app opens the attendance system', (await loginForm(s.page)) && s.page.url().startsWith(URL0), s.page.url());
  const exposed = await s.page.evaluate(() => [typeof require, typeof process, typeof module, typeof Buffer, typeof window.electron].join(','));
  check('page has no access to Node or Electron', exposed === 'undefined,undefined,undefined,undefined,undefined', exposed);
  const title = await s.page.title();
  check('window title', /Attendance/.test(title), title);
  await s.page.evaluate(() => { location.href = 'file:///C:/Windows/win.ini'; });
  await sleep(1000);
  check('page cannot open local files', s.page.url().startsWith(URL0));
  // (A protocol the app refuses, so the test does not open a real website in the normal browser.)
  const popup = await s.page.evaluate(() => window.open('ftp://example.invalid/') === null);
  check('page cannot open new windows', popup && s.browser.contexts().flatMap(c => c.pages()).length === 1);
  check('log in with an existing account', await login(s.page));

  // Second copy of the app: it must hand over to the open window and exit.
  const second = spawn(EXE || DEV_EXE, [...(EXE ? [] : ['.']), `--app-url=${URL0}`], { cwd: desktopDir, stdio: 'ignore' });
  const exited = await new Promise(r => { const t = setTimeout(() => r(false), 8000); second.on('exit', () => { clearTimeout(t); r(true); }); });
  check('only one copy runs (a second start focuses the first)', exited);

  // ---- PDF and Excel exports ----
  await s.page.goto(URL0 + '/reports');
  await s.page.locator('.report-tabs').waitFor({ timeout: 20000 });
  for (const [label, re, magic] of [['PDF', /^attendance_activity_.*\.pdf$/, '%PDF'], ['Excel', /^attendance_activity_.*\.xlsx$/, 'PK']]) {
    const before = new Set(readdirSync(DOWNLOADS));
    await s.page.locator('a.button', { hasText: new RegExp('^' + label + '$') }).first().click();
    const f = await waitFile(before, re);
    if (f) made.push(path.join(DOWNLOADS, f));
    const head = f ? readFileSync(path.join(DOWNLOADS, f)).subarray(0, 4).toString('latin1') : '';
    check(`${label} export saved in Downloads`, !!f && head.startsWith(magic), f || 'no file');
  }
  check('the app stays on the report after a download', s.page.url().startsWith(URL0 + '/reports'));
  await s.close();

  // ---- Session survives closing and reopening ----
  s = await launch(URL0);
  check('still logged in after the app is closed and reopened', await loggedIn(s.page));

  // ---- Log out ----
  await s.page.locator('button[aria-expanded]').last().click();
  await s.page.getByRole('button', { name: 'Log out' }).click();
  check('log out returns to the login screen', await loginForm(s.page));
  await s.close();
  s = await launch(URL0);
  check('after logging out, reopening asks for the password again', await loginForm(s.page));
  await s.close();

  // ---- No connection: offline screen, then automatic return ----
  const deadPort = 4399;
  s = await launch(`http://localhost:${deadPort}`);
  // Switching between the local offline screen and the website changes the page's process, so the
  // test looks the window up again instead of keeping one handle.
  const current = async (want, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
      const list = await fetch(`http://127.0.0.1:${s.port}/json/list`).then(r => r.json()).catch(() => []);
      if (!list.some(t => t.type === 'page' && want(t.url))) continue;
      const b = await chromium.connectOverCDP(`http://127.0.0.1:${s.port}`);
      s.extra.push(b);
      const p = b.contexts().flatMap(c => c.pages()).find(x => want(x.url()));
      if (p) return p;
    }
    return null;
  };
  const off = await current(u => u.startsWith('app://local/offline.html'));
  const offlineShown = !!off && (await off.locator('h1').innerText().catch(() => '')).includes('Cannot reach');
  check('offline screen when the system cannot be reached', offlineShown);
  const fwd = await forwarder(deadPort, +new URL(URL0).port);
  const on = await current(u => u.startsWith(`http://localhost:${deadPort}`), 30000);
  check('returns by itself when the system answers again', !!on && (await loginForm(on)));
  fwd.close();
  await s.close();

  // ---- "Sign out when the app closes" (development copy: the option is set through the menu) ----
  if (!EXE) {
    let app = await _electron.launch({ executablePath: DEV_EXE, args: ['.', `--app-url=${URL0}`], cwd: desktopDir });
    let w = await app.firstWindow();
    await w.waitForLoadState();
    await login(w);
    await clickMenu(app, 'Sign out when the app closes');
    await app.close();
    s = await launch(URL0);
    check('"Sign out when the app closes" asks for the password at the next start', await loginForm(s.page));
    await s.close();
    app = await _electron.launch({ executablePath: DEV_EXE, args: ['.', `--app-url=${URL0}`], cwd: desktopDir });
    await app.firstWindow();
    await clickMenu(app, 'Sign out when the app closes'); // back to the default (stay signed in)
    await app.close();
  }
} catch (e) {
  check('test run finished without an unexpected error', false, e.message);
} finally {
  for (const f of made) rmSync(f, { force: true });
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
