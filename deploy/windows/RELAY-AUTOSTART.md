# Starting the attendance relay when the computer starts

The relay is the small program on the office computer that reads the fingerprint reader and sends the punches
to the attendance system. Until now it started only when someone **logged in**. After a restart (a power cut,
Windows Update) no punches reached the system until somebody logged in.

After this one-time step the relay starts with Windows, **whether anyone is logged in or not**. If it stops,
it is started again within 5 minutes. The reader keeps every punch in the meantime, so nothing is lost.

You do this **once**, on the office computer. It takes about 2 minutes.

## What you need

- The office computer, and **an administrator account** on it (a name and password that can approve
  "Do you want to allow this app to make changes?").
- The relay in **C:\attendance-relay**, already updated with `UPDATE-RELAY.cmd` (the version from
  19 December 2026 or later).
- This package: **relay-update.zip**.

## Steps

1. Copy **relay-update.zip** to the office computer, for example to the Desktop.
2. Right-click it → **Extract All…** → **Extract**. A folder **relay-update** opens.
3. In that folder, **right-click install-relay-task.cmd → Run as administrator**.
   - If Windows asks "Do you want to allow this app to make changes?": click **Yes** (or enter the
     administrator password).
   - If a blue box says "Windows protected your PC": click **More info** → **Run anyway**.
4. A black window shows five steps:
   1. stopping the relay that was started at login;
   2. removing the old Startup shortcut;
   3. adding the task "Attendance relay";
   4. setting the computer to never sleep;
   5. starting the relay.

   It then waits 30 seconds.
5. At the end you should see **[OK] The relay is running, and from now on it starts with Windows.**
   Press any key to close the window.
6. Punch once at the reader. Within about 20 seconds the punch is on the Dashboard.

If the relay is not in C:\attendance-relay, open a Command Prompt **as administrator** in the extracted folder
and run: `install-relay-task.cmd "D:\path\to\the\relay\folder"`

## Check the old Startup shortcut is gone

The installer removes it for every user of the computer. To check by hand:

1. Press **Windows key + R**, type `shell:startup`, press **Enter**.
2. In the folder that opens there must be **no "Attendance relay"**. If there is one, delete it.
   Do this for every account that logs in on this computer.

(Otherwise, when someone logs in, a second copy of the relay starts next to the first. It does not duplicate
punches, but it is not needed.)

## The computer must never sleep

A sleeping computer does not send punches. The installer has already set sleep and hibernate to **Never**.
To check:

1. **Start → Settings → System → Power** (on Windows 10: **Power & sleep**).
2. **When plugged in, put my device to sleep after**: **Never**.
   Turning the **screen** off is fine. Only sleep stops the relay.

Also good to ask whoever looks after the computer: set the computer's BIOS to **switch on again by itself
after a power cut** ("Restore on AC power loss: Power On"). Then even a power cut needs nobody.

## Test it once

1. Restart the computer and **do not log in**.
2. Wait 3 minutes, then punch at the reader.
3. On another computer or a phone, open the Dashboard: the punch is there.

## Good to know

- **Where to see it:** Start → type **Task Scheduler** → Task Scheduler Library → **Attendance relay**.
  "Running" means it is working. The log is still `C:\attendance-relay\logs\relay.log`.
- **To stop it for a while** (for example to change a cable): in Task Scheduler, right-click
  **Attendance relay** → **End**, then right-click it → **Disable**. To start again: **Enable**, then **Run**.
  (`stop-relay.cmd` alone is not enough any more: the task starts the relay again within 5 minutes.)
- **Updating the relay later:** right-click `UPDATE-RELAY.cmd` → **Run as administrator**. It stops and
  restarts the relay through the task.
- **Do not double-click `start-relay-hidden.vbs`** any more. It would start a second copy in your session.
  To start the relay by hand, use Task Scheduler → **Run**, or restart the computer.
- **Going back to the old way** (start at login): right-click `uninstall-relay-task.cmd` →
  **Run as administrator**. It removes the task, puts the Startup shortcut back for you and starts the relay.
  The power setting stays as it is.
- The relay now runs under Windows' own system account (SYSTEM), not a person's account, so logging off
  does not stop it.

## If something is wrong

- **"This needs an administrator"**: you double-clicked. Right-click → **Run as administrator** instead.
- **"Node.js is not installed for all users"**: Node.js was installed only for one person. Install it from
  nodejs.org with the normal installer (it installs for everyone), then run `install-relay-task.cmd` again.
- **"[X] The relay is NOT running"**: read the last lines it shows.
  - *Missing in relay/.env*: the settings file is damaged. Do not edit it; ask the person who set up the system.
  - *Fetch failed: No answer in time*: the computer cannot reach the reader (cable or network).
- **For the person who set up the system:** `install-relay-task.ps1` and `uninstall-relay-task.ps1` do the same
  as the `.cmd` files, for a computer where PowerShell works (it does not on this office computer).
  `install-relay-task.cmd /xml-only task.xml` writes the task definition without changing anything.
