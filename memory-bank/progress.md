# Progress

**What works**

- Everything marked Built in SRS v1.0; smoke tests pass (server/test/smoke.js).
- 2026-11-13: FR-02 now enforced by the API (temporary password blocks every call except /me and /auth/change-password); new password must differ from the old one.

- 2026-11-13: FR-39 Settings > Offices (name, address, location via "Use my current location", area radius); server validates location and audits old values; department office choice shown when >1 office.

- 2026-11-13: Employment lifecycle + notifications (95 smoke checks pass):
  - Probation (setting `probation_months`, default 2): new staff start on probation; HR confirms (permanent) or does not confirm (inactive, reason kept). "Still on probation" for pre-existing staff. Employee sees a countdown on Home.
  - Active/inactive: `POST /employees/:id/status` with date + reason (LEAVING_REASONS); cancels untaken leave, stops absences after `left_on`, keeps all records; "Coming back to work" re-activates. History in `employment_events`. PUT /employees no longer changes `active`.
  - Reminders (server/src/alerts.js, run by the 10-min scheduler, one-off via `notifications.key`): probation ending/overdue, N working days absent in a row (`absence_alert_days`).
  - Leave notifications include taken/left; per-employee leave history; Reports > Leave balances (+ Excel).
  - Notifications page with unread count, clickable links; Employees list groups (Working here / On probation / Needs attention / No longer here).

- 2026-11-13: UI redesign: tokenised styles.css (light + dark via `data-theme`, toggle in the user menu), dark-green icon sidebar, card lists/tables, `Icon`/`Stat`/`Brand` in lib.jsx, Home dashboard (greeting, Today card, stat tiles, panels), Team today stat-tile filters, My leave ring, mobile top bar. Checked with headless-Edge screenshots (scratchpad/shots/shoot.mjs).

- 2026-11-13: Team Dashboard (`/` for supervisor/hr/admin/management; personal page moved to `/me`): KPIs with change vs last working day, per-day stacked chart (+table view), today donut, 5-min arrival histogram, needs-attention list, departments, latest check-ins, most-often-late, reader status; auto-refresh 60s. API `GET /dashboard/team`, `GET /attendance/week` (Team today > This week grid). SVG charts in client/src/charts.jsx; chart colours validated with the dataviz checker (dashboard.css `--s-*`). 101 smoke checks pass. Demo seeder: scratchpad/shots/seed.mjs.

- 2026-11-13: Logic pass (126 smoke checks pass):
  - `employees.track_attendance` (false = system account: built-in ADMIN, an owner who does not punch). Not in team list, reports, dashboard, headcount; no absences, no leave; no "Me" pages. One-time upgrade step in db.js (`system_account_done`).
  - Approval chain in server/src/approvals.js (`approversOf`, `canDecide`): supervisor > HR when supervisor is self/missing/away > management + other HR for HR/admin > management. No approver = refused on submit with the reason. Management can decide (only what is theirs). `GET /approvers`; names shown on leave form, My leave, Home "Your place".
  - Leave rules: no annual leave on probation (setting), first-year pro-rata (setting), carry-over cap (setting), no requests across two years, HR-recorded leave is approved at once, rejecting needs a reason, one pending correction per day, HR cannot edit own attendance.
  - Approver sees balance after the request, who else is away, days waiting; requests waiting > `approval_reminder_days` are chased once and HR is told.

- 2026-11-14: Phase 1, production security (219 checks pass: smoke 126, security 75, backup 18; run with `npm test` in server/):
  - Test runner server/test/run.js: each test file gets a fresh `attendance_smoketest` database and server.
  - server/src/config.js: environment checked at start; `NODE_ENV=production` refuses a weak `JWT_SECRET` / missing `DATABASE_URL`; no secret in source.
  - server/src/security.js: helmet headers + CSP, rate limits (NFR-08: login, unknown reader keys, API ceiling), HttpOnly SameSite=Strict session cookie, origin check, body/ID validation, database errors mapped to 400.
  - Sessions: `employees.token_version`; password change or HR reset ends old sessions; `?token=` in the address removed (Excel links use the cookie); `POST /auth/logout`.
  - Login: same answer and timing for unknown IDs, failed logins + lockouts audited with IP, admins notified of a lock. HR can no longer reset an administrator's password.
  - Audit: `denied`, `login-failed`, `account-locked`, `rate-limited`, `backup`; old values for department, shift, leave type, device; `audit_log` is append-only (trigger).
  - Backups (NFR-05) server/src/backup.js: daily pg_dump to `BACKUP_DIR`, 30 days kept, weekly restore test into a temporary database, Settings > Backups, `npm run backup` / `backup:verify`.
  - HTTPS: deploy/Caddyfile, `TRUST_PROXY`, `HOST`; all settings in server/.env.example.

- 2026-11-14: Phase 2, reader reliability (282 checks pass: smoke 126, security 75, backup 18, devices 63). All reader tests are SIMULATED.
  - server/src/devices.js: `parseHik` (multipart/JSON/XML, picture parts skipped), `parseDeviceTime` (no zone = EAT), `checkTime` (future > `device_clock_tolerance_min`, older than `device_max_age_days` refused and logged with the punch), `receive`, `contact`, `stateOf` (online / idle / offline / never), `devicesHealth`, `deviceAlerts` (FR-49, in `runAlerts`).
  - Schema: `devices` health columns (kind, last_punch_at, last_heartbeat_at, status, offline_since, last_ip, last_payload, last_error), table `device_log` (60 days).
  - API: `GET /devices` returns health; `GET /devices/:id/log`; push answers now include `duplicates`, `refused`, `invalid`.
  - UI: Settings > Fingerprint readers is a health screen (cards, log, last message, 30 s refresh); dashboard reader panel uses the same states.

- 2026-11-14: Phase 3, HR workflow (437 checks pass: smoke 126, security 75, backup 18, devices 63, hr 155):
  - Month close FR-64: table `months` (payroll snapshot in `payroll` jsonb), server/src/locks.js (`isClosed`, `assertOpen`, in-process cache), server/src/months.js (`monthChecks`, `closeMonth`, `reopenMonth` admin-only, `payrollRows`, `payrollWorkbook`). `processDay` and every write path refuse closed months. UI: client/src/pages/Months.jsx (`/months`). **Removed 7 Dec 2026** (not wanted by the company).
  - Engine: `expectedHours`, `dayContext`, `overtimeFields` in engine.js; `attendance.leave_part`, `excused_min`, `overtime_status`, `overtime_ok_min`.
  - Half-day leave (`leave_requests.half` am/pm, 0.5 day); permissions (table `permissions`, `/permissions`, `permission_max_hours`); overtime approval FR-51 (`/overtime`, `overtime_needs_approval`); delegation (table `delegations`, approvals.js adds stand-ins to `approversOf`); leave documents FR-56 (table `leave_attachments`, bytea, type from magic bytes, HR waiver in `document_waived`); bulk exceptions FR-59 (`POST /attendance/exceptions/bulk`); bulk import FR-47 (`POST /employees/import`, dry run, template); Ethiopian holidays (server/src/holidays.js, `POST /holidays/preload`).
  - UI for all of it in client/src/pages/Hr.jsx, used by Mine.jsx, Team.jsx, Employees.jsx, Settings.jsx.
  - Fixed: `isDate` accepted days that do not exist (30 February).

**Not started / backlog**

- Left from SRS section 11: FR-60 HR start page, FR-63, FR-24, FR-57, FR-38 (email/Telegram), NFR-13 (full Amharic). FR-38 and NFR-13 are in Phase 4.
- Shifts that run past midnight are not supported (a working day must end after it starts, and punches are grouped by calendar day).

**Known issues**

- Hikvision endpoint not tested on real hardware. Reader model unknown. The heartbeat shape and whether the model re-sends stored punches after an outage are assumptions until seen on the device ("Show last message" shows the real shape).
- Payroll file lists recorded figures only; pay rules for half days, late minutes and permissions are not applied (HR to confirm policy).
- Month closing is not forced to be in order (an earlier month can stay open while a later one is closed).
- Muslim holidays (Eid al-Fitr, Eid al-Adha, Mawlid) are never calculated; HR adds them when announced.
- `npm audit`: 2 moderate (uuid inside exceljs); the fix is a breaking exceljs downgrade, left alone.
- Rate-limit counters are in memory: they reset on restart and are per server process (fine for one server).
- HTTPS and backups are built and tested locally but not yet switched on anywhere: needs the real host, a domain name, and `BACKUP_DIR`.

- 2026-12-07: Local network check for readers (devices 81 checks pass; all server tests 452 pass, except 2 date-dependent failures that also fail without this change: smoke "recorded leave is taken from the balance", hr "work in the running month is not touched by the closed one"; to investigate):
  - `devices.local_ip`, `reachable`, `reach_checked_at`, `unreachable_since`, `unreachable_told`. devices.js `localIp` (private IPv4 only), `probe` (TCP :80; answer or refused = reachable, 3 s), `recordReach`, `checkReaders` (every minute from index.js). HR told after `UNREACHABLE_GRACE_MIN` (3) minutes and again when back; card/dashboard show "Cannot be reached".
  - API `PUT /devices/:id/local-ip` (audited, checks at once), `POST /devices/:id/check`. UI `LocalCheck` on the reader card (Settings.jsx).
  - Real setup: reader Hikvision at 192.168.100.44 (DHCP, network 192.168.100.x, gateway .1); server laptop on that network by USB Ethernet at 192.168.100.232 (DHCP, may change); app reachable there on :4000 (firewall rule "Attendance server"). HTTP Listening on the reader not yet entered (reader login pending).
- 2026-12-07: Fetch punches from the reader (Hikvision ISAPI `POST /ISAPI/AccessControl/AcsEvent?format=json`, Digest login, pages of 30). devices.js `pullReader`, `pullReaders` (every 2 min, index.js), `sealSecret`/`openSecret` (AES-256-GCM, key from JWT_SECRET). Columns `pull_*`, `last_pull_*`. A 401 pauses automatic fetching (avoids locking the reader). API `PUT /devices/:id/pull`, `POST /devices/:id/pull` (`from` date). UI `ReaderFetch`. Devices tests 98 pass (simulated reader). 2026-12-07: WORKS ON THE REAL READER (DS-K1T341AMF, serial F42584529, firmware V3.1.7, no HTTP Listening in its web UI, only ISUP): first fetch saved 17 punches; 16 fingerprint IDs not yet mapped to employees.
- 2026-12-07: People on the reader: devices.js `readerPeople` (ISAPI `UserInfo/Search`), API `GET/POST /devices/:id/people` (linked / match by same name / new; new ones created through `checkImport` + `createEmployee`, login ID = reader number, permanent unless chosen; earlier punches linked). UI `ReaderPeople` ("Show people on this reader"). Reader address may carry a port (`ip:port`). Devices tests 109 pass. Only test employees exist in the real database so far; the 42 real staff are on the reader.
- 2026-12-07: Real reader backfill from 2026-09-01 saved 1897 punches (34 IDs, all linked) but had a gap 19 Nov-6 Dec: one long AcsEvent search stops early on this reader. Fix: `pullReader` searches one day at a time; a fetch with an HR-chosen start date ignores `device_max_age_days` (291 Sep 1-7 punches had been refused). Confirmed on the real reader: re-fetch from 2026-11-01 filled the gap (770 new; every working day 19 Nov-5 Dec present; 2684 punches total, all linked). 1-7 Sep still to re-fetch.
- 2026-12-07: Dashboard redesign (client/src/pages/Dashboard.jsx): header, 6 KPIs, today's table (search, status filter, pages, Fix via `FixRecord`), needs attention (links to /exceptions?flag=...), latest check-ins (with reader), trends (per day, rate week/month vs previous, arrivals, most late), departments. API `/dashboard/team` adds `today_rows`, `compare`, watch split (missing_in, missing_out, corrections, requests, devices); one "staff today" rule (`active OR left_on >= today`) for header + departments (was: header active-only, cards included people leaving today -> 42 vs 46).
  - Engine: one punch in the 2nd half of the working day = `missing_in` (was a half-day arrival + missing_out). Bulk "Use the working-day time" fills the start for missing_in. Live data recalculated 2026-09-01..today (61 days changed, audited as reprocess).
  - Tests: 483+ checks pass; fixed 2 date-dependent test bugs (leave balance in December, HTTP status overwritten by row status).
  - Data findings for HR (not changed): 43 of 47 staff have no department; ~10 reader people never/rarely punch (former staff?) -> absent streak 19; 65 overtime approvals pending from backfilled history; 449 exceptions are history (685 single-punch days: staff often punch in only).
  - UI not checked visually in a browser yet. Cloud deployment (Phase 4 of the brief) not started: needs hosting choice + accounts; design = cloud server + managed Postgres + office "reader relay" (ISAPI fetch -> /api/devices/push).
- 2026-12-07: Test data removed at the user's request (backup first: C:\Users\TE\Downloads\trade-ethiopia-attendance-backups\before-test-cleanup-2026-12-07.dump). Deleted accounts Ak1234, ab123, ab23, 67ygn, am12 with 39 attendance days, 5 imported test punches, leave, balances, notifications, history; ADMIN's test leave (id 2) and correction (id 1); 22 audit rows (trigger disabled and re-enabled in the same transaction). Departments kept (user: they are the real ones). Now: 42 staff, all from the reader, none with a department.

## 7 Dec 2026 (later)

- Removed Month close and payroll (FR-64) entirely; overtime approval kept without pay wording.
- Dashboard: Latest check-ins one per person with search/sort/paging; person page /people/:id; notifications can be cleared (soft, `cleared_at`).
- Fixes: phone check-ins excluded from the missing_in guess; duplicate punch at day-search boundary in reader fetch.
- Break out / break in added (punch order + schedule break); long breaks reported; Excel columns. Schema applied on the live DB by the watching dev server.
- 471 server checks pass; client builds. Browser check still to do. Past days not yet recalculated for breaks (44 would change).

- Deployed on the office laptop (deploy/windows/*, README there). Verified: page loads at localhost, 192.168.1.7 and TradeEthiopia; login path reaches auth (401 for a wrong user); no config warnings. Not verified: a real login from another device, reboot autostart.

- Vercel preparation done and checked locally: all tests pass, also with TZ=UTC; scratch e2e (api/index.mjs app, cron secret, relay with fake reader -> 2 punches arrive). Office server restarted on the new code (stop script fixed: stop-attendance.ps1).

- Deployed to Vercel + Neon; office laptop switched to relay. Pending: plug reader cable and confirm relay log shows punches; decide Hobby vs Pro.
- 7 Dec 16:52: relay verified with the real reader (USB adapter back, 192.168.100.232): fetched 20 since 10:50, 10 new; cloud has 37 punches today, newest 15:51; reader last contact updated.

## 7 Dec 2026 — Monthly activity report
- Done: Reports > Monthly activity (month/year, department, status, name/ID search; summary with attention flags; person view with info, month stats, break stats, day-by-day table incl. break-out/break-in; Excel, PDF, print). Job position field on employees.
- Tests: 7 files, 524 server checks pass; client build passes. Not yet checked in a browser; not yet deployed (push + merge, Vercel redeploys).
- Known limit: a single mid-day punch cannot be told apart from leaving early, so "missing break-out" is not detectable; shown as "went out, no return punched" / "no break punched".

## 8 Dec 2026 — Exceptions workflow + Reports rework
- Done: exception details panel, Under review / Resolved statuses, Fix without reason (breaks editable, originals shown), audit kept with correction type; Reports restructured per HR brief (late/absent/missing views, individual report with shift and exception status, exports with company name, totals and date sheets).
- Tests: 8 files, 568 server checks pass (new exceptions.js); client build passes. Not checked in a browser.
- Deploy blocker: 37becd6 and today's work are not in main; Vercel deploys main.

## 10 Dec 2026 — Exceptions redesign
- attendance_exceptions table + migration, grace/break/unusual/conflict rules, reader-outage hold and recheck (time-budgeted), new Exceptions page; bulk working-day-time removed; waiting-for-reader-data figures in reports and exports.
- Verified: server 648 checks / 9 files (throwaway DB), client build, migration + recheck on a throwaway copy of real local data (714 flags -> 714 exceptions, idempotent, punches/audit/HR days untouched), browser 32 checks (Edge, throwaway server), desktop 38 (dev copy) + 22 (installed app, separate profile) checks against the throwaway server.
- Committed and pushed on reader-fetch-and-dashboard; not merged, not deployed; Neon untouched.
- Before production: merge, deploy, confirm production devices table has only live readers, watch the first relay ticks (migration + recalc_from), check the Exceptions page with HR.

## 15 Dec 2026 — Dashboard v2 (HR feedback), committed caf4775, not pushed/merged
- Analytics first, 8 KPI tiles with 14-day sparklines, reader-behind banner, status board (person x 14 days), Today's punches with separate break columns and time line, weekday pattern. API /dashboard/team: waiting, coverage, shift, board_from, board.
- Fixed in review: .cell class clash with Team week grid, legend square size, shift weekday, sparkline window, time line alignment.
- Verified: server 661/664 (3 known date-dependent smoke leave checks fail 15-31 Dec, unrelated), new dashboard.js 17/17, client build, browser 3 roles x 4 widths x 2 themes, real-data accuracy 3 people x 12 days 0 mismatches.
- smoke.js leave week kept inside the current year (separate commit); after it all 664 server checks pass.
- Known: reader still unreachable (USB adapter unplugged).

## 15 Dec 2026 — Daily attendance register (was Team today), committed
- HR register of one day: summary cards that filter, four times + hours + status + note + Fix per person, legend and explanation, reader banner, week view in coloured squares, Excel export (new GET /attendance/day.xlsx, audited) and GET /attendance/day.
- Verified: server 681/681, client build, browser 107/107 (3 roles x 4 widths x 2 themes + interactions), Dashboard layouts re-checked.

## 15 Dec 2026 — Approvals page for HR, committed
- Counts per type, oldest first with waiting age, filters, context to decide on the page, bulk approve/reject checked per item on the server, Decided tab (90 days, read only). New GET /approvals, POST /approvals/bulk, GET /approvals/decided.
- Verified: server 723/723 (new approvals.js 42), client build, browser 36 layout + 29 interaction checks.

## 15 Dec 2026 — Desktop check for the new pages, HR install guide, committed
- desktop-test.mjs covers Dashboard, Daily attendance (Excel, week) and Approvals (Waiting/Decided), smallest window and print. HR 52/52, supervisor 46/46 against a throwaway copy.
- Fixed: name searches ignored names stored with double spaces (lib.jsx fold(), 5 pages).
- desktop/HR-INSTALL.md written. No app rebuild needed (the app loads the hosted site).

## 15 Dec 2026 — Name spaces fix, dev server without scheduler, committed
- One-time fix with audit entries; 8 local names fixed. hr.js: a name saved with extra spaces is tidied (check passes).
- npm run dev starts without the scheduler; README says so.

## 19 Dec 2026 — Relay off the laptop, logo, live updates, slow connections (branch relay-logo-live-slow, not pushed)
- Relay removed from the dev laptop; live data: 0 duplicate punches; two relays cannot duplicate.
- TE logo: web favicon/manifest/sidebar/login, desktop icons; desktop 1.1.0 installer; desktop test 52/52 (dev copy), installed 30/30, upgrade from 1.0.0 keeps the login.
- Live: punch -> Dashboard median 15.1 s / max 18.9 s (test copy); live.js 30 checks.
- Slow 3G cold load (before -> after): Login 23.1 -> 9.3 s (765 -> 168 KB), Dashboard 21.5 -> 13.0 s (648 -> 195 KB), Daily attendance 19.9 -> 12.8 s, Approvals 20.4 -> 12.9 s; warm visits 8-10 s -> 4.6-6.8 s. Fast 3G cold: 5.8-6.7 s -> 2.7-4.2 s. Main JS 425 -> 214 KB; dashboard data 78.8 -> 9 KB sent.
- Verified 19 Dec: server suite all 13 files pass (777 checks, new once.js 16); client build; browser 155/155 layout checks (HR + admin, light/dark, 2400/1600/1100/640, Dashboard/Daily/Approvals, offline bar) and 9/9 connection checks (bar, kept data, offline page, "Not saved", retry with the same key = 1 saved approval); desktop test 52/52.

## 21 Dec 2026 — IT admin role, HR and technical work separated (not committed: waiting for the user)
- New role it_admin: reads what HR reads; manages accounts (create, role except admin and own, password, login on/off); readers, offices, backups, change history, reader rules. Never decides requests, fixes records or changes HR rules. HR loses readers, offices, backups, change history, passwords, roles; keeps adding employees (as Employee only). Admin unchanged.
- Enforced in the API (403 with a plain message, audited as denied); one-time CHECK migration it_admin_role_done; login_disabled column; audit account-created / role-change / reset-password / login-off|on.
- Verified: server 845/845 checks (14 files, new roles.js 69), client build, browser 21 checks + the expected 403 console line.

## 21 Dec 2026 — Sidebar clock (branch sidebar-clock, not committed)
- Live company-time clock card in the sidebar (Ethiopian clock/date when chosen, other-zone note, paused when hidden, hidden on small screens). /setup returns timezone.
- Verified: server 846/846, client build, browser 21/21.

## 21 Dec 2026 — Break punches at any time (branch break-punches-any-time, not committed)
- Punches after the first pair out/in at any time (late lunch, 15:00 break); last punch is the departure only within 60 min of the expected end, else On break today / "no break-in or left early?" for HR once the day is over. Late return after the scheduled break end counts in the +N figure. Saturday/no-break days unchanged.
- Settings: Break grace (default 10, breaks only) and leaving window (default 60 min). Verified: server 892/892, client build. Dry run on a copy of live: 23 of 354 days since 1 Dec would change (11 departure -> HR asked, 12 break figure); merged (PR #11), deployed, live recalculated 1-21 Dec after a verified backup: 104 days changed, 55 missing check-out + 14 missing break-in questions opened, no status changed (past days kept the 10-min arrival grace).

## 25 Dec 2026 — Office relay outage fixed
- 23-25 Dec no punches: the relay's state.json was damaged (spaces) and the relay crashed at every start. Fixed on site, 71 punches recovered, relay 2026-12-25.3 installed with the startup task, reporting to System health/Monitor. The relay now survives a damaged state.json (safe save, set aside, re-read 7 days). npm test 1057 PASS.

## 25 Dec 2026 — IT section: User management + Monitor (branch user-management, not committed: waiting for the user)
- Menu group IT (it_admin + admin): User management, Monitor, System health. Login sessions recorded (IP, device/browser, last activity at most once a minute, 30 days); IT can sign out a session (not an admin's). Login help line now points to IT. Relay version 2026-12-25.2 reports its own IP and the reader model/serial (zip not rebuilt yet). Details in activeContext.md.
- Tests 25 Dec: `TEST_PORT=4200 npm test` = 1052 PASS, 0 FAIL. New test/it-pages.js: 80 checks (403 for HR/supervisor/employee/management on every new endpoint, IT admin can't touch admin accounts or its own role, reset/login/role audited, sessions recorded + touched once a minute + sign-out + logout + legacy tokens + 30-day cleanup, one-resetter warning, no secrets in any response). health.js +1 check (reader model/serial, relay IP). Client build OK.
- Browser (Edge headless, throwaway DB on :4300, dropped): 57/57 — IT admin and admin at 1600/640 light/dark, counts, sort, search, filters, disabled actions on admin/own rows, role list without Administrator for IT, role change, reset shown once + Copy, Monitor rows, sign-out sends that person back to login, admin warning with one resetter, HR/supervisor/employee/management: no IT group, pages redirect, API 403; login help line English + Amharic; no sideways scrolling.
- Committed c00ce1d. relay-update.zip rebuilt for 2026-12-25.2 (old: relay-update-2026-12-25.zip). docs/EMERGENCY-ACCESS.md added; reset-admin.js also switches the ADMIN login on and ends old logins (throwaway-DB check 7/7: locked + login off + wrong hash -> reset -> ADMIN logs in, must change password, old token 401).

## 25 Dec 2026 — System health page (branch system-health, not committed: waiting for the user)
- Relay reports on itself every run (also when the reader fails), kept while offline; server stores 30 days; page "System health" (IT admin + admin, 403 others) with 6 cards, summary line, timeline, log lines, Copy report; alerts to IT once on red (working hours) and once when fixed (in-app; no email sender exists); menu red dot. Details in activeContext.md.
- Tests 25 Dec: `TEST_PORT=4200 npm test` = 969 PASS, 2 FAIL, both in hr.js half-day leave ("balance shows half a day waiting", "stand-in approves the half day"). Same 2 fail on untouched main today: the test booked leave on the Monday a week ahead (4 Jan 2027) but read the 2026 balance, so it failed in the last week of a year. Fixed in a separate commit (hr.js picks a leave Monday inside the current year; permissions keep the Monday a week ahead): `npm test` 25 Dec = 971 PASS, 0 FAIL. New test/health.js: 78 checks pass (role access, report storage + redaction, dedupe, timeline, outage, 30-day cleanup, each card's rule, unknown IDs, alert once + fixed once, real relay with a stand-in reader: report when the reader fails, queue while the cloud is down, delivered later). Client build OK.
- Browser (Edge headless, throwaway DB on :4300, dropped): 27/27 — IT admin all green at 1600/640 light/dark, filter + search, Copy report (no secrets), HR has no menu item and /health redirects, API 403 for HR/employee, red example (office computer silent 38 min: red line, card 1 red, alert to IT only, red dot in sidebar and phone menu), no console errors, no sideways scrolling.
- Live read-only check: 0 unprocessed punches; unknown fingerprint ID 42 (32 punches in 30 days); office relay silent since 23 Dec 17:55.
- relay-update.zip rebuilt (12 files, no .env/state.json); old one kept as relay-update-2026-12-22.zip.

## 22 Dec 2026 — Relay starts at boot (branch relay-autostart, PR #13)
- Scheduled task "Attendance relay" (SYSTEM, at startup, no time limit, started again within 5 min if it stops): install/uninstall .cmd (office, no PowerShell) and .ps1; RELAY-AUTOSTART.md; UPDATE-RELAY.cmd task-aware; relay-update.zip rebuilt. Tested on the laptop as far as possible without admin; boot/SYSTEM start still to be confirmed on the office computer.
