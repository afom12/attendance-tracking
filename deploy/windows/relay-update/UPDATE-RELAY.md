# Updating the attendance relay on the office computer

The relay is the small program on the office computer that reads the fingerprint reader and sends the
punches to the attendance system. This update makes punches show on the Dashboard and Daily attendance
within about 15–20 seconds instead of about 2 minutes. At night and on Sundays it only sends new punches,
so the online database can rest.

**Nothing else changes:** the same folder, the same settings, the same automatic start when the computer
starts. The settings file (`relay\.env`, which holds the reader password) is **not** in this package and is
not touched.

## What you need

- The office computer (the one next to the reader's network), logged in as usual.
- This package: **relay-update.zip** (on a USB stick or from a shared folder).
- The relay folder on that computer: normally **C:\attendance-relay**.

## Steps

1. Copy **relay-update.zip** to the office computer, for example to the Desktop.
2. Right-click it → **Extract All…** → **Extract**. A folder **relay-update** opens.
   (Do not run anything from inside the zip itself.)
3. In that folder, double-click **UPDATE-RELAY.cmd**.
   - If the relay starts with Windows (see **RELAY-AUTOSTART.md**), right-click it → **Run as administrator** instead.
   - If Windows shows a blue box "Windows protected your PC": click **More info** → **Run anyway**.
4. A black window shows four steps: stopping the relay, keeping the old files, copying the new ones,
   starting it again. Then it waits 30 seconds.
5. At the end you should see:
   - **[OK] The relay is running.**
   - in the last lines: **Relay started: … Reader checked every 10 s …**
6. Press any key to close the window. Then punch once at the reader: within about 20 seconds the punch is on
   the Dashboard. The log (`C:\attendance-relay\logs\relay.log`) then shows **Sent 1 new punch**.

If the relay folder is not C:\attendance-relay, open a Command Prompt in the extracted folder and run:
`UPDATE-RELAY.cmd "D:\path\to\the\relay\folder"`

## If something is wrong

- **"The relay was not found"**: the folder is somewhere else; see the line above.
- **"[X] The relay is NOT running"**: read the last lines it shows.
  - *Missing in relay/.env*: the settings file is damaged; do not edit it, ask the person who set up the system.
  - *Fetch failed: No answer in time*: the computer cannot reach the reader (cable or network), same as before.
- **Going back to the old version:** the old files are in `C:\attendance-relay\backup-before-update`.
  Double-click `C:\attendance-relay\deploy\windows\stop-relay.cmd`, copy `relay.mjs` back into
  `C:\attendance-relay\relay\` and `start-relay.cmd` and `start-relay-hidden.vbs` back into
  `C:\attendance-relay\deploy\windows\`, then double-click `start-relay-hidden.vbs`.

## Good to know

- **Stop the relay:** double-click `C:\attendance-relay\deploy\windows\stop-relay.cmd`.
- **Start it again:** double-click `C:\attendance-relay\deploy\windows\start-relay-hidden.vbs`, or restart the computer.
- The log writes one line per new batch of punches, one line per hour ("Last hour: …"), and problems when they
  start. It no longer writes a line every check.
- When the computer is switched off, the reader keeps every punch. The relay sends them when the computer
  is on again, as before.
