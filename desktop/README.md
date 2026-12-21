# Trade Ethiopia Attendance — Windows app

A Windows window onto the hosted attendance system (`https://attendance-tracking-dusky.vercel.app`).
It is **not** a second copy of the system:

- The screens, the login and all data come from the hosted system (Vercel + Neon). Every change
  deployed to the website appears in the app at once.
- The app keeps **no attendance database, no database address and no server secret**. What it keeps
  on the computer: the login cookie (encrypted by Windows), window size and two options.
- The **fingerprint relay is separate** (`relay/`). It runs on the office computer whether this app is
  open, closed or not installed.

```
 Windows app (this folder) ──HTTPS──▶ Vercel (web app + API) ◀──▶ Neon PostgreSQL
 Browser / phone ─────────────HTTPS──▶        same            ◀── relay on the office PC ◀── fingerprint reader
```

## Why it loads the website instead of bundling the screens

The server's login cookie is `SameSite=Strict`, and changes are accepted only from the system's own
address. Screens bundled inside the app would run from `file://`, and every save would be refused.
Loading the real address keeps that protection, keeps one login, and means nothing has to be
re-installed when the screens change.

## Security settings

| Setting | Value |
|---|---|
| Context isolation | on |
| Node integration | off (also in frames) |
| Renderer sandbox | on, for every page (`app.enableSandbox()`) |
| Preload script | none: the page gets no extra powers at all |
| Navigation | only the system's address; other sites open in the normal browser; `file://` is refused |
| New windows | never; the system's links load in the main window |
| Permissions | only location, clipboard writing and full screen, and only for the system's address |
| Downloads | only from the system's address, saved to Downloads without overwriting |
| Developer tools | off in the installed app |
| Electron fuses | `runAsNode` off, `NODE_OPTIONS` and `--inspect` ignored, app loaded only from its signed-in-place archive (integrity checked), cookies encrypted |
| Address override | `--app-url=` accepts only `http://localhost` / `127.0.0.1` (for testing); anything else is ignored |

## Use

- **Menu**: press **Alt** to show it.
  - *File*: Print (Ctrl+P), Open Downloads folder, **Start with Windows**, **Sign out when the app closes** (for shared PCs), Exit.
  - *View*: Back (Alt+←), Forward, Home, Reload (F5), zoom, full screen.
  - *Help*: Check for updates, open in a browser, About.
- **Exports** (PDF, Excel, leave documents) are saved in **Downloads**; a notification opens the file.
- **No connection**: a "Cannot reach the attendance system" screen appears and tries again by itself
  (5 s, 10 s, 20 s, then every 30 s); it returns to the same page when the system answers.
- **Session**: stays logged in across restarts for the system's session length (12 hours by default).
  **Log out** from the account menu, or tick *Sign out when the app closes* on shared computers.

## Install on an office computer

1. Copy `TradeEthiopiaAttendance-Setup-<version>.exe` to the computer (USB stick or shared folder).
2. Double-click it.
   - The installer is not yet code-signed, so Windows may show **"Windows protected your PC"**:
     click **More info → Run anyway**. (Buy a code-signing certificate to remove this; see below.)
3. Choose **Only for me** (no administrator needed) or **Anyone who uses this computer** (asks for an administrator).
4. Keep or change the folder, then **Install**. A desktop and Start-menu shortcut "Trade Ethiopia Attendance" are created.
5. Open the app and log in with your usual Employee ID or email and password.
6. Optional: press **Alt → File → Start with Windows**.

Uninstall: **Settings → Apps → Installed apps → Trade Ethiopia Attendance → Uninstall**.
This removes the program. Attendance data is not affected (it is in the cloud). The login cookie and window
settings in `%APPDATA%\Trade Ethiopia Attendance` are kept; delete that folder to remove them too.

Silent install for IT: `TradeEthiopiaAttendance-Setup-<version>.exe /S` (current user) or `/S /allusers` (needs administrator).

## Build

From `desktop/` on Windows (Node 22):

```
npm ci
npm run icon     # only when the logo changes: makes every icon from client/public/te-logo.jpg
                 # (build/icon.ico, build/icon.png, src/assets/icon.png and the web app's favicon/app icons)
npm run dist     # writes release/TradeEthiopiaAttendance-Setup-<version>.exe and release/latest.yml
npm start        # run the development copy (developer tools available)
```

On a slow connection, the Electron and builder downloads can come from the npmmirror copies:
`set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` and
`set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`.

## Test

The test drives the real app against a **test server on this computer** (never production data):

```
# server/ on a throwaway database, scheduler off:
PORT=4300 NO_SCHEDULER=1 DATABASE_URL=postgres://.../<test database> node src/index.js
# desktop/:
set DESKTOP_TEST_USER=<test account>
set DESKTOP_TEST_PASS=<its password>
node test/desktop-test.mjs --url http://localhost:4300                       # development copy
node test/desktop-test.mjs --url http://localhost:4300 --exe "<installed exe>" # installed app
```

Options:

- `--profile <folder>`: the test copy keeps its logins and settings in that folder. Use it when the
  real app is open: only one copy runs per profile, and the real app's login is not touched.
- `--write`: also saves one verified correction through the Exceptions page (test database only).

With an HR or admin account the test also checks the Exceptions page: search, scrolling, the side
panel, and the smallest window size (960 x 620). With the development copy, it also checks that the
Exceptions and Reports pages print and that File > Print… starts printing. The Windows print dialog
itself needs a person to check it.

## Updates

The installed app checks for a newer version 15 seconds after it starts and every 6 hours
(`electron-updater`, "generic" provider). It downloads it in the background and asks to restart.

**Not switched on yet — needs a decision:** the address in `package.json` → `build.publish.url`
(now `<production address>/desktop/`) must serve `latest.yml`, the Setup `.exe` and its `.blockmap`
from `release/`. Until files are published there, checks find nothing and the app works normally.
Options: a public "releases" location (GitHub Releases of a public repository, an S3/R2 bucket), or the
Vercel site itself. Do not put the ~100 MB installer into the main git repository.

To release a version: raise `version` in `package.json`, `npm run dist`, upload the three files.

## Code signing (recommended before wide rollout)

Without a certificate Windows SmartScreen warns on install, and updates cannot be checked against a
publisher name. With an OV/EV code-signing certificate, set `CSC_LINK` / `CSC_KEY_PASSWORD` (or the
certificate store) before `npm run dist`, and add `"publisherName"` under `build.win`.
