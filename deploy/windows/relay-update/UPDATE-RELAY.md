# Updating the attendance relay on the office computer

The relay is the small program on the office computer that reads the fingerprint reader and sends the
punches to the attendance system.

**This update (25 Dec 2026, version 2026-12-25.3):** the relay can no longer be stopped by a damaged memory
file. On 23 Dec its file `relay\state.json` was found full of blank spaces (most likely a power cut while it
was being saved), and the relay failed at every start for two days, so no punches arrived. Now the file is
saved in a way a power cut cannot break, and if it is damaged anyway the relay sets it aside
(`state-damaged-<number>.json`), writes this in its log, and carries on, reading the last 7 days from the reader
again (punches the system already has are skipped). It also tells the attendance system this computer's own
network address and the reader's model and serial number (page **Monitor**). How punches are read and sent
does not change.

The update before it (version 2026-12-25): the relay reports on itself to the attendance system
every 5 minutes, even when the reader does not answer: whether it reaches the reader, the last error in plain
words and its last 20 log lines (passwords and keys are removed first). If the internet is down it keeps the
reports and sends them when it is back. The IT admin sees all of this on the page **System health**, so nobody
has to come to this computer to read the log. It also asks the reader once an hour for its network setting
(fixed address or DHCP) and its clock. How punches are read and sent does not change.

Earlier updates: punches show within about 15–20 seconds; at night and on Sundays only new punches are sent,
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
   - in the last lines: **Relay started (version 2026-12-25.3 on <computer name>): … Reader checked every 10 s …**
6. Press any key to close the window. Then punch once at the reader: within about 20 seconds the punch is on
   the Dashboard. The log (`C:\attendance-relay\logs\relay.log`) then shows **Sent 1 new punch**.
7. Ask the IT admin to open **System health** in the attendance system: card 1 (Office computer) shows this
   computer's name and **Relay version 2026-12-25.3**, and card 6 (Settings check) no longer says the relay is old.
   On **Monitor**, the office computer row shows this computer's local IP, and the reader row shows its model
   and serial number (within about 5 minutes).

If the relay folder is not C:\attendance-relay, open a Command Prompt in the extracted folder and run:
`UPDATE-RELAY.cmd "D:\path\to\the\relay\folder"`

## If something is wrong

- **"The relay was not found"**: the folder is somewhere else; see the line above.
- **"[X] The relay is NOT running"**: read the last lines it shows.
  - *Missing in relay/.env*: the settings file is damaged; do not edit it, ask the person who set up the system.
  - *Fetch failed: No answer in time from the reader*: the computer cannot reach the reader (cable or network).
  - *Fetch failed: No answer in time from the attendance system online*: this computer's internet is down or slow.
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
