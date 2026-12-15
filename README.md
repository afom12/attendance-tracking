# Trade Ethiopia Attendance System

Fingerprint-based attendance, leave and reporting. Built from the SRS (version 0.1).

- `server/` Node.js + Express API, PostgreSQL, the attendance rules engine
- `client/` React app (employees, supervisors, HR), English and Amharic, Ethiopian date and time

## Run it on your computer

You need Node.js 20+ and PostgreSQL 14+.

```bash
# 1. Database
createdb attendance

# 2. Server
cd server
npm install
cp .env.example .env          # then edit DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD
npm run dev                   # development: restarts on changes, scheduler OFF (NO_SCHEDULER)
# npm start                   # production-style: scheduler ON (daily processing, reader fetches)

# 3. Screens (second terminal)
cd client
npm install
npm run dev                   # open http://localhost:5173
```

The tables are created on first start. Log in as **ADMIN** with the `ADMIN_PASSWORD` from `.env`;
you are asked to choose a new password.

`npm run dev` never starts the scheduler, so a development server does not fetch from the office reader
or process days in the database it points at; the relay and the hosted system do that. To test the
scheduler on purpose, use `npm run dev:scheduler` against a throwaway database.

## Passwords

- **An employee forgot their password:** Employees > choose the person > Password > Set new password.
  You can type the password yourself or let the system make one. It is shown on screen until you close it.
- **The ADMIN password is lost:** stop the server and run `node --env-file=.env src/reset-admin.js` in the
  `server` folder. ADMIN's password becomes the `ADMIN_PASSWORD` from `.env` again.

## First setup (as ADMIN)

1. **Settings > Departments**: add the departments.
2. **Employees**: add each employee with the **fingerprint ID** they have on the device.
   Give them the temporary password that is shown once.
3. **Employees > Schedule**: for instructors and other part-time staff choose "Own days".
4. **Settings > Departments**: choose a supervisor per department (role Supervisor or higher).
5. **Settings > Holidays**: enter this year's public holidays.
6. **Settings > Leave types**: check the days for each type. Annual is 16 as confirmed.
7. **Settings > Devices**: register the fingerprint device (see below).

## Put it in the cloud

One server runs everything: build the screens, then the API serves them.

```bash
cd client && npm install && npm run build
cd ../server && npm install && node src/index.js      # serves the app on PORT
```

Any host with Node.js and PostgreSQL works (a Linux VPS, Render, Railway). Set `DATABASE_URL`,
`JWT_SECRET`, `ADMIN_PASSWORD` and `PORT` as environment variables and put it behind HTTPS.
Every setting is explained in `server/.env.example`.

### On the real server

1. Set `NODE_ENV=production`. The server then refuses to start with a weak `JWT_SECRET` (it needs
   at least 32 random characters) or without `DATABASE_URL`.
2. **HTTPS:** run a proxy in front that adds HTTPS. `deploy/Caddyfile` is a ready example for Caddy,
   which gets and renews the certificate by itself. Set `TRUST_PROXY=1` and `HOST=127.0.0.1`.
3. **Backups:** set `BACKUP_DIR` to a folder (see below).

## Security

- **Sessions:** after login the browser holds the session in a cookie that scripts cannot read
  (HttpOnly, SameSite=Strict, and Secure over HTTPS). It lasts 12 hours. Other programs send the
  token from `POST /api/auth/login` in the `Authorization: Bearer` header. A token in the address
  (`?token=`) is not accepted.
- **Passwords:** changing a password, or HR setting a new one, ends every session opened with the old one.
- **Lockout (FR-05):** 5 wrong passwords in a row lock the account for 15 minutes; administrators are told.
- **Rate limits (NFR-08):** 20 wrong logins from one address in 15 minutes, 30 requests with an unknown
  reader key in 15 minutes, 1200 requests of any kind in a minute. A registered reader is never limited
  by the reader rule, so punches stored during an outage all arrive.
- **Audit log:** logins, failed logins, lockouts, refused requests, password changes, exports, backups and
  every manual change are recorded. The database itself refuses to change or delete audit rows.

## Backups

With `BACKUP_DIR` set, the server makes one backup a day (the first time its scheduler runs that day),
keeps 30 days of them (`BACKUP_KEEP_DAYS`), and once a week restores the newest one into a spare
database and compares every table, to prove the backup really works. Administrators get a notification
if a backup or a restore test fails. **Settings > Backups** shows the state and has "Back up now".

```bash
cd server
npm run backup            # make a backup now
npm run backup:verify     # restore the newest backup into a temporary database and compare
```

The backup needs `pg_dump` and `pg_restore` (they come with PostgreSQL; set `PG_BIN` if they are not
found), and the restore test needs a database user that may create databases. A backup on the same disk
as the database does not survive that disk: copy the folder to another computer or a cloud drive as well.

**To bring a backup back after a disaster:** create an empty database, then
`pg_restore --no-owner --dbname=<new database> <backup file>`, and point `DATABASE_URL` at it.

## Connecting the fingerprint device

**Hikvision (the device Trade Ethiopia is believed to have):** register the device in Settings > Devices,
then open the device's own web page (type its IP address in a browser on the same Wi-Fi), go to
Configuration > Network > Advanced > HTTP Listening and enter: the server's address, port 443 (HTTPS) or 80,
and the URL `/hik/<key>` shown in the device's row. Each fingerprint then arrives within seconds.
Use the person's "Employee No." on the device as the Fingerprint ID in this system. Not every Hikvision
model has HTTP Listening, and **this has not been tested on the real device yet**. If the model lacks it,
export the attendance log (USB or iVMS-4200) and use the file import.

### Reader health (Settings > Fingerprint readers)

Each reader has a card that shows whether it is connected, when it was last heard from, how many
punches it sent today, and what went wrong if anything. "Show what happened" is the reader's own log;
"Show last message" is exactly what the reader last sent, which is the first thing to look at when a
reader is connected but its punches do not appear.

- **Not connected:** a reader that sends a regular sign of life is reported after 30 minutes of silence
  (Settings > Attendance rules). A reader that speaks only when someone punches is reported when nobody
  has punched by 30 minutes after the start of a working day. HR and administrators get one notification
  when it goes quiet and one when it is back.
- **Wrong clock:** a punch dated more than 5 minutes in the future, or more than 90 days in the past, is
  refused and written to the reader's log with its details, instead of becoming a wrong attendance record.
  A time without a zone is read as East Africa Time.
- **Duplicates:** the same punch sent again is stored once, so a reader that repeats itself does no harm.
- **After an outage:** punches arrive late only if the reader kept them and sends them again. Not every
  model does. Otherwise export the reader's record and use the file import; importing twice is safe.

**None of this has been tested on a real reader.** The automatic checks (`test/devices.js`) use messages
built in the shape Hikvision documents for HTTP Listening. On the first day with the real reader, touch it
once and open "Show last message" to confirm the shape matches.

Other ways punches are accepted:

1. **Push over Wi-Fi (ZKTeco ADMS / "cloud server" protocol)**: register the device serial number in
   Settings > Devices, then on the device set the cloud server address to this system. The device calls
   `/iclock/cdata`. Many terminals sold in Ethiopia use this protocol, but **it has not been tested
   against Trade Ethiopia's actual device yet**; the brand and model are still unknown.
2. **Generic API** for any other integration: `POST /api/devices/push` with header `x-device-key: <key>`
   and body `{ "punches": [{ "fingerprint_id": "101", "time": "2026-11-12 08:44:00" }] }` (local time).
3. **File import**: Settings > Devices > Import punches. Paste lines of `fingerprint ID,date time`
   exported from the device. Importing the same lines twice is safe.

How punches become attendance: the first punch of the day is the check-in, the last is the check-out,
repeat punches within 2 minutes are ignored. Employees never choose in/out on the device, which is what
makes an unreliable device usable. Anything unclear goes to the **Exceptions** screen.

## Rules (all changeable in Settings > Rules and Schedule)

| Rule | Value |
| --- | --- |
| Working hours | Mon-Fri 8:45-17:30 (2:45-11:30 Ethiopian), lunch 12:30-13:30; Sat 8:45-12:30 |
| Grace period | 10 minutes (to confirm with HR) |
| Half day | late by 2 hours or more |
| Overtime | 30 minutes or more after end of day |
| Annual leave | 16 working days, pro-rated for part-time staff |

## HR workflow

- **Month close (Month close in the menu):** when a month is over, HR opens it, settles what is listed
  (open exceptions, requests and overtime still waiting), and closes it. A closed month cannot change:
  no edits, leave, permissions, holidays or recalculation. The payroll file (Excel) is made only from a
  closed month and holds the figures as they were at closing. Only an administrator can reopen a month,
  with a reason that is kept in the change history. Punches that arrive later for a closed month are
  stored and HR is told; they count after the month is reopened and closed again.
- **Half-day leave:** a one-day request can be for the morning or the afternoon only and uses half a day.
  The expected arrival or departure moves to the lunch break.
- **Permission (a few hours off):** asked for on My leave, decided by the same people as leave, at most
  3 hours (Settings > Attendance rules). A permission at the start or end of the day means the person is
  not marked late or leaving early for that time.
- **Leave documents:** leave types marked "needs a document" (sick, maternity) cannot be approved until a
  PDF, JPG or PNG (up to 5 MB) is attached to the request. HR can approve without it after seeing the
  paper, and must say so. Who opened a document is recorded.
- **Overtime approval:** time after the end of the day is recorded by itself but counts for pay only when
  approved, in full or in part (Approvals). Can be switched off in Settings > Attendance rules.
- **Standing in:** an approver who will be away chooses someone to decide in their place for given dates
  (Approvals > Away for a while?). HR can set this for someone already away.
- **Many at once:** Exceptions lets HR choose several days and settle them in one step. Employees > Add many
  brings in employees from the Excel template or a pasted table; the table is checked first and nothing
  is saved unless every line is right.
- **Ethiopian public holidays:** Settings > Holidays adds a year's holidays in one step. Holidays with a
  fixed Ethiopian date are converted, and Good Friday and Easter are calculated. Eid al-Fitr, Eid al-Adha
  and Mawlid are announced each year and are **not** guessed: add those by hand.

The payroll file lists what was recorded (days worked, late and half days, absences, paid and unpaid
leave, approved overtime). It does not apply pay rules: how a half day or late minutes affect pay is the
company's decision.

## Tests

```bash
cd server
npm test                                   # everything
node --env-file=.env test/run.js smoke.js  # one file
```

Each test file gets its own empty database (`attendance_smoketest`, created and removed by the runner on
the PostgreSQL server that `DATABASE_URL` points to) and its own server on port 4100. The real database
is never touched.

| File | What it checks |
| --- | --- |
| `test/smoke.js` | the attendance, leave, approval and employment rules, end to end |
| `test/security.js` | headers, sessions, lockout, rate limits, input checks, roles, the audit log |
| `test/backup.js` | a real backup, a real restore into a temporary database, damaged files, clean-up |
| `test/devices.js` | reader messages (simulated), duplicates, wrong clocks, late punches, offline alerts |
| `test/hr.js` | holidays, half-day leave, permissions, overtime, standing in, documents, bulk changes, import, month close and payroll |

## Not built yet (in the SRS, left for the next round)

- Email and Telegram notifications (in-app notifications work)
- Check-in reminders and the daily summary message to HR
- PDF export (use Print on the Reports screen; Excel export works)
- Shifts that run past midnight
- Management trend charts
- Amharic covers the menu and main labels only, and should be reviewed by a native speaker
