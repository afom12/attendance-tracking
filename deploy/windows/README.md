# Running the attendance system on the office computer

Set up on 7 Dec 2026 on the computer named **TradeEthiopia**.

## Opening it

From any phone or computer on the office Wi-Fi:

- **http://TradeEthiopia:4000** (works even if the computer's address changes)
- or **http://192.168.1.7:4000** (the address on 7 Dec 2026; it can change unless the router keeps it for this computer)

It only works inside the office network. Reaching it from outside needs the cloud setup, which is not done yet.

## What keeps it running

- A shortcut called **Attendance system** in this user's Startup folder runs `start-hidden.vbs` at log-on.
  That starts the database (PostgreSQL 18, port 5433) and then the server, with no window.
- If the server stops, it starts again by itself after 10 seconds.
- The computer must be **on, logged in and awake**. While it sleeps, nobody can open the system, and the reader is not read.
  The reader keeps every punch, so the system catches up when the computer wakes.
- For automatic fetching from the reader, the computer must also be connected by cable to the reader's network (192.168.100.x).

## Daily tasks

| To | Do this |
|---|---|
| Stop the server | Double-click `stop-attendance.cmd` |
| Start it again | Double-click `start-hidden.vbs`, or log off and back on |
| See what happened | Open `logs\server.log` (and `logs\postgres.log`) in the project folder |
| Backups | Made once a day into the folder set as `BACKUP_DIR` in `server\.env`. Copy that folder to another computer or a USB drive regularly. |

## After changing the code

1. Build the screens: in `client`, run `npm run build`.
2. Run `stop-attendance.cmd`, then `start-hidden.vbs`.

Do not use `npm run dev` while this is running: both use port 4000.
