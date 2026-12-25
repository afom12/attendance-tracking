# Emergency access

Two situations where the normal screens don't help:

- **A. Nobody can log in to reset passwords.** Both the administrator and the IT admin passwords are
  forgotten, or those accounts are locked or switched off.
- **B. The office computer that runs the relay was formatted or replaced**, so punches stop reaching the
  attendance system.

This guide holds no passwords or keys. It tells you where each one is kept. Keep this file with the
project, and keep the secrets themselves in a safe place (a password manager, or a sealed envelope kept by
the manager).

> **Prevention.** On **IT > User management** keep at least **two** accounts that can reset passwords
> (administrator or IT admin). The page warns you when there is only one.

---

## A. Regain access when the administrator and IT admin passwords are both lost

This sets a new password for the built-in **ADMIN** account (employee ID `ADMIN`) directly in the database.
Nothing else changes: no attendance, no other account.

### What you need

| What | Where to find it |
|---|---|
| A computer with **Node.js** (the LTS version from nodejs.org) and internet access | any computer |
| The **project code** | GitHub repository *attendance-tracking* (Code → Download ZIP), or the copy on the office computer (`C:\attendance-relay`) |
| The **DATABASE_URL** of the live database | Vercel → the attendance project → **Settings → Environment Variables → DATABASE_URL**, or the Neon console (database → **Connection string**). Only the person who owns the Vercel/Neon account can see it. |
| A **new starting password** for ADMIN | you choose it now; ADMIN must change it at the first login |

### Steps

1. Unzip the project code, for example to `C:\attendance-recovery`.
2. Open a Command Prompt in `C:\attendance-recovery\server` and install its packages (once):
   ```
   npm install
   ```
3. In that `server` folder, create a text file named **`recovery.env`** with exactly two lines. Use the real
   values; don't add spaces around `=`:
   ```
   DATABASE_URL=<the DATABASE_URL from Vercel or Neon>
   ADMIN_PASSWORD=<the new starting password you chose>
   ```
4. Run:
   ```
   node --env-file=recovery.env src/reset-admin.js
   ```
   You should see **"Done. Log in as ADMIN with the ADMIN_PASSWORD from .env."**
   ("No ADMIN account found." means the database URL points to a different database: check step 3.)
5. **Delete `recovery.env` right away** (and empty the Recycle Bin). It contains the database password.
6. Open the attendance system and log in with employee ID **ADMIN** and the new starting password. You are
   asked to choose your own password: do it now.
7. Go to **IT > User management** and use **Reset password** for the IT admin account(s). Each new starting
   password is shown once: give it to that person.

### What the script does

On the ADMIN account it:

- sets the password to `ADMIN_PASSWORD` and requires a new password at the next login;
- clears failed logins and any lock;
- switches the login on, and marks the account as still working here;
- signs ADMIN out everywhere (any old login stops working).

It is recorded nowhere else. Write a line in your own IT log: who ran it, and when.

---

## B. Rebuild the office relay after the computer is formatted or replaced

The relay is the small program that reads the fingerprint reader on the office network and sends the
punches to the attendance system. **The reader keeps every punch while the relay is down**, so no punch is
lost, they arrive late.

### What you need

| What | Where to find it |
|---|---|
| **Node.js** (LTS) from nodejs.org, normal installer (installs for all users) | nodejs.org |
| The **project code** | GitHub repository *attendance-tracking* (Code → Download ZIP) |
| The latest **relay-update.zip** | from IT (same package as for normal relay updates) |
| A **safe copy of `relay\.env`** (the relay's settings file) | wherever you stored it after the first install (USB stick in a safe place, password manager). **It is never in the project code or in relay-update.zip.** |

If there is no safe copy of `relay\.env`, see **"No copy of relay\.env"** below.

### Steps

1. Install **Node.js** with the normal installer (keep the default options). Restart the computer.
2. Unzip the project code to **`C:\attendance-relay`**, so that `C:\attendance-relay\relay\relay.mjs` and
   `C:\attendance-relay\server\package.json` exist.
3. Open a Command Prompt in `C:\attendance-relay\server` and run:
   ```
   npm install --omit=dev
   ```
4. Copy the safe copy of the settings file to **`C:\attendance-relay\relay\.env`**. Check the name:
   it must be `.env`, not `.env.txt`. In File Explorer, turn on View → File name extensions to see it.
5. Check that this computer reaches the reader: open `http://192.168.100.44` in a browser (the reader's
   login page should appear). If the reader has another address, it must match `READER_URL` in `.env`.
6. Unzip **relay-update.zip** and run **UPDATE-RELAY.cmd** (see UPDATE-RELAY.md). It puts the newest relay
   files in place and starts the relay. You should see **[OK] The relay is running.**
7. Make it start with Windows: in the same extracted folder, right-click **install-relay-task.cmd →
   Run as administrator** (see RELAY-AUTOSTART.md). You should see **[OK] … from now on it starts with
   Windows.**
8. Punch once at the reader. Within about 20 seconds it should be on the Dashboard.
9. Ask the IT admin to open **IT > Monitor**. The office computer row shows the new computer's name, its
   local IP and the relay version, with status *Working*.

**Punches from the days the relay was down:** the first run reads only the last day from the reader. To
fetch older punches once, add a line `FIRST_RUN_DAYS=7` (or the number of days it was down) to `.env`
**before** step 6, then remove the line after the first run. Punches already received are skipped, not
counted twice.

### No copy of relay\.env

Create `C:\attendance-relay\relay\.env` from `C:\attendance-relay\relay\.env.example` (copy it, then fill in
the empty values):

| Setting | Where to find the value |
|---|---|
| `CLOUD_URL` | the address of the attendance system (what you type in the browser) |
| `DEVICE_KEY` | in the attendance system as ADMIN or IT admin: **Settings → Fingerprint readers**, the reader's **HTTP Listening URL** ends in `/hik/<key>`. The part after `/hik/` is the key. |
| `CRON_SECRET` | Vercel → the attendance project → **Settings → Environment Variables → CRON_SECRET** |
| `READER_URL`, `READER_USER`, `READER_PASS` | the reader's address on the office network and its web login (set when the reader was installed; if lost, the reader's admin password can only be reset at the reader itself or by the supplier) |

Then **store a safe copy** of the finished `.env` (see "What you need") so next time this step isn't needed.

### Never

- Never email `.env`, `recovery.env` or any of the values above, and never put them in a chat, a ticket or
  a zip you send to someone.
- Never commit them to GitHub (the project already ignores `relay/.env`).
