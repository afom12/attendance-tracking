# Active context

**Dashboard v2 (15 Dec 2026, HR feedback, NOT committed)**: HR wants analytics first and statuses in colour. Dashboard.jsx reordered: header (+period switch) → reader-behind banner (coverage > 2 h old) → 8 KPI tiles with 14-day sparklines (In, On time, Late, On break, Not in, Absent, Leave, To fix) → Today at a glance donut + stacked days (new hatched "Waiting for reader" series) → arrivals + most late → rate + weekday pattern (WeekdayBars) → Status board (person × last 14 days, coloured squares with marks, flag dot, late/absent totals) → Today's punches (separate Check-in / Break-out / Break-in / Check-out columns, row colour stripe, DayLine time line) → Needs attention + latest check-ins → departments (bar coloured by rate). Server GET /dashboard/team adds COUNTS.waiting (no_data), coverage, shift {start,end,break}, board_from, board. New token --s-break (light green tint). 
**Dashboard v2 review (15 Dec 2026, still NOT committed)**: fixes: board squares renamed .cell -> .sq (the v2 .cell rule also restyled Team > This week td.cell); legend squares kept full size (.legend i overrode them); dashboard shift = today's weekday of the first shift (was weekday 0); KPI sparklines always the last 14 days from the board (were the 7/30/90 trend, 7 points on the 7-day view); day time line centred in its cell. New test server/test/dashboard.js (17 checks: coverage, shift, board, waiting vs absent in trend/departments/rate, department + supervisor scope), added to run.js ALL.
Results (run 15 Dec): server 661 pass / 3 fail of 664 (10 files): the 3 are smoke.js leave-balance checks that fail every year from ~15 to 31 Dec (the test leave week moves into next year; balances and the employee list show the current year only); no leave code changed. Client build OK. Browser (Edge via playwright-core, throwaway copy of the local DB on :4300, NO_SCHEDULER): ADMIN/HR/supervisor x 2400/1600/1100/640 x light/dark, no page overflow, overlaps, empty panels or console errors except the expected pre-login 401; screenshots looked at for HR 1600 light and supervisor 640 dark. Real data: after the 7 Dec 14:10 reader contact all days are Waiting (41/day), 0 absent; 3 employees x 12 days board = attendance row = raw punches, 0 mismatches (today had no punches to compare: reader down).
**Reader outage still on (15 Dec 09:23 EAT)**: only Wi-Fi 192.168.1.7 present (USB Ethernet adapter absent), 192.168.100.44:80 unreachable, relay/state.json last_ok 2026-12-07T14:10Z, relay.log fails every 2 min.


**Exceptions redesign (10 Dec 2026, committed on reader-fetch-and-dashboard, NOT merged/deployed)**: new table attendance_exceptions (one row per employee/date/kind; open/review/held/resolved; resolution + note; origin detected|migrated); attendance.flag kept as summary. server/src/exceptions.js (KINDS, detectIssues, syncExceptions, review/accept/settleCorrected, raiseConflict), exceptionViews.js (list/summary/patterns/incidents/dayDetails). Rules: missing_out only after expected end + checkout_grace_min (60); break punches optional (break_punch_required), incomplete pairs flagged; long_day >720 min (+approved OT), short_day <120, night_punch 22-05; conflicting_punches when reader punches land on an HR-set day. Reader coverage = min(last_sync_at) over devices: days past it become no_data / exceptions held; recheckAfterSync() in tick (relay calls tick every 5 min) recalculates after sync, with a 30 s time budget per run (continues next run; recalc_from advances day by day). A retired reader must be deleted or it holds days back. Bulk scheduled_out (working-day time) removed; bulk accept refuses needs-time kinds. Migration once(exceptions_table_done) copies open/review/resolved flags + audit history, sets recalc_from if the reader is behind. Reports: "Waiting for reader data" card + Excel column + PDF figure. Client pages/Exceptions.jsx. Desktop: shell unchanged (loads hosted origin); test/desktop-test.mjs gained --profile (run beside the open app), --write, Exceptions/print/min-window checks; installer not rebuilt.
**Local dev DB (5433)**: restored 10 Dec from attendance_20261210-082852.dump (pre-migration); the migrated state is kept in trade-ethiopia-attendance-backups/before-restore-2026-12-10-current.dump. The next start of the new code on it migrates again (expected). The 87 fewer attendance rows after migration are the reader "Admins" (00000001) absences removed by once(reader_admin_done).

**Current focus** (8 Dec 2026): Reports reworked to the HR brief and Exceptions workflow improved; all tests pass. NOT live yet: commit 37becd6 (first report) is on branch reader-fetch-and-dashboard but not merged into main, which is why the live site showed no new report. User must push and merge.

**Windows desktop app (10 Dec 2026, commit 9186754, folder desktop/)**: Electron 45 shell that loads the hosted origin (https://attendance-tracking-dusky.vercel.app); no preload, sandbox + contextIsolation, navigation/permissions/downloads limited to that origin, offline screen on app://local with retry from the main process (5/10/20/30 s), cookies flushed on change, fuses (no runAsNode/inspect, asar integrity, cookie encryption). `--app-url=` accepts only http://localhost for tests. NSIS installer `release/TradeEthiopiaAttendance-Setup-1.0.0.exe` (unsigned, 116 MB). Updates: electron-updater generic feed at <origin>/desktop/ — not published yet (host to be decided). Test: desktop/test/desktop-test.mjs (25 dev / 15 installed checks pass on attendance_browsertest via server on :4300 NO_SCHEDULER=1). Relay untouched and separate.

**Reader outage (found 10 Dec 2026)**: relay laptop reached the reader 192.168.100.44 only through a USB Ethernet adapter (Realtek USB FE, DHCP 192.168.100.232 from 192.168.100.1) which was unplugged 7 Dec 17:12 EAT; Wi-Fi "ITteam" is 192.168.1.x and has no route to the reader network. Cloud has no reader punches since 7 Dec 17:10 EAT until the adapter is reconnected; relay will catch up from state.json. Local server process (src/index.js, local DB) would also pull the reader when connected — user asked whether to stop it (no answer yet).

**Fixes after browser test (10 Dec 2026, committed with the exceptions work on reader-fetch-and-dashboard; not merged)**:
- PDF (monthExport.js): stats() reads its top once; footer written with the bottom margin lifted (no blank pages); the heading band is as tall as its wrapped labels; rows are reset to the regular font after a page break.
- setManual (routes.js): HR's form refuses a past day with a check-in and no check-out (400, clear message), and refuses Present with no times on a missing_in day. Other paths (an approved correction) keep the flag missing_out (unresolved). keepTime() keeps recorded timestamps (seconds) for unchanged minutes; saving an unchanged settled day gives 400 "Nothing to save".
- initDb (db.js): one transaction + pg_advisory_xact_lock (works through the Neon pooler); schema.sql runs only when its sha256 differs from settings.schema_hash; lock_timeout 15s; once-only fix `reader_admin_done` marks employee 00000001 "Admins" track_attendance=false if it has never punched, has no hire date and the role is employee.
- CSS: the sidebar rules are scoped to `nav.side-nav`; .report-tabs is one row that scrolls sideways. Exceptions list paged client-side, 50 per page. Export selection wording: "all employees", "individual report for X (ID n)", and supervisors' own department names.
- Verified: server 580/580 checks (TEST_PORT=4200: the runner's default port 4100 clashes with a manual server), client build, Playwright ADMIN/HR/supervisor run on attendance_browsertest (TEST department + BT-* test users), Excel 2007 opened all xlsx, PDFs: page count, numbering, no blank pages. 8 simultaneous starts: 0 failures (upgrade x3, busy table, empty DB).
- attendance_browsertest kept (throwaway local test database; its test-account passwords are not recorded in the repository).

**Exceptions (8 Dec 2026)**: one correction path kept (POST /attendance -> setManual). Reason optional (note null). Optional break_out/break_in (sent only when changed; validated in<bo<bi<out). New columns attendance.review_by/review_at/resolved_flag/resolved_by/resolved_at. GET /attendance/exceptions?state=open|pending|review|resolved (exception_status), GET /attendance/:id/details (employee, schedule, punches+source/device, history from audit_log, correction requests), POST /attendance/:id/review. Audit new_value has `correction` text ("Added check-out"). Client Team.jsx: tabs Pending/Under review/Resolved, ExceptionDetails drawer, FixRecord without reason with break fields and "Recorded:" originals. Test test/exceptions.js.

**Reports rework (8 Dec 2026)**: Reports opens on MonthActivity with tabs Monthly attendance summary / Late / Absent / Missing punches / Individual employee report; employee picker; payroll preparation summary; total row; per-day shift + exception status; day filters; dates per person (monthReport DATE_KINDS, datesOf); status filter "incomplete". Exports: company name, generated time (EAT), shift + exception columns, Excel total row, "<Kind> dates" sheet for filtered exports, PDF selection summary.

**Monthly activity report (7 Dec 2026)**: server/src/monthReport.js (days, totals, attention, filters; unrecorded past working days worked out with engine computeDay, not saved), server/src/monthExport.js (Excel 3 sheets, PDF person/summary via pdfkit), routes GET /reports/month, /reports/month/:id, /reports/month.xlsx, /reports/month.pdf (REPORT + canSee, exports audited). Client pages/MonthActivity.jsx, Reports.jsx switcher. New columns employees.job_title, attendance.break_count. Days recorded before break tracking show "not analysed"; HR button recalculates the month. Test test/monthreport.js (53 checks). Info only, no pay maths.

**Done 7 Dec 2026 (after commit 31556ae)**:

- Month close and the payroll file removed entirely (lead: not wanted). Deleted locks.js, months.js, pages/Months.jsx; schema drops table `months`. Overtime approval kept; "counts for pay" wording removed everywhere.
- Lone-afternoon-punch rule (missing_in) now applies to reader punches only; a phone check-in is an arrival.
- Reader fetch: a punch on the exact second between two day-searches was returned twice; now de-duplicated in pullReader (test added).
- Dashboard Latest check-ins: one row per person (latest punch, last 2 days), search, newest/oldest toggle, Show more.
- Person page /people/:id (team roles, canSee): GET /employees/:id/profile + existing attendance, balances, leave endpoints. Names on the dashboard link to it.
- Notifications: clear one (×) or "Clear read"; soft clear via `notifications.cleared_at` so keyed reminders are not re-sent.
- Break out / break in (engine.js splitPunches, breakFigures, breaksBetween): middle punches pair as out/in; a last punch up to 60 min after the break end = back from break (no departure yet); during the day a 2nd punch near the break = on break. Columns attendance.break_out/break_in/break_min/long_break_min. Worked time takes off max(scheduled break, time away). Long break = over scheduled + grace, info only. Shown on dashboard (Break column, On break filter), Team today, My attendance, person page, Excel (Long breaks, Minutes over break). HR manual fixes keep breaks punched between the times HR sets.
- Dry run on a copy of live data (from 1 Sep): 44 of 3528 days change, 237 days have a break, 24 long breaks, 12 days lose a 13:30 "departure" and become missing_out. Live history NOT recalculated yet (waiting for the user).
- Tests: 471 server checks pass (new test/breaks.js). Not yet looked at in a browser.

**In progress**:

- [x] FR-02 enforced on the server (util.js `auth`)
- [x] FR-39 Offices screen (Settings > Offices)
- [x] Probation, active/inactive lifecycle, reminders, leave balance notifications (user request, outside SRS order)
- [x] Phase 1: rate limiting (NFR-08), headers, cookie sessions, validation, backups + restore test (NFR-05), HTTPS config
- [x] Phase 2: reader health, offline alert (FR-49), clock checks, reader log. Simulated tests only; never claim a real-device test.
- [x] Phase 3: half-day leave, permissions, documents, overtime approval, delegation, bulk import, bulk exceptions, Ethiopian holidays.
- [ ] Phase 4 (after approval): Telegram and email notifications, daily HR summary, check-in reminders, full Amharic, PWA, PDF reports, trend charts, attendance insights (no opaque scoring).

**Decisions (recent)**:

- Tests run against a throwaway DB `attendance_smoketest` on the same Postgres (port 5433), created and dropped per run.
- ZKTeco endpoints (IF-4) stay until HR confirms the reader is Hikvision only.

- Run every test with `npm test` in server/ (runner: server/test/run.js). Record real results only.
- Browser sessions use the HttpOnly cookie; API clients and tests use the Bearer token. Never put a token in a URL.
- A registered reader must never be rate-limited; only unknown keys are.

- No pull from the reader (ISAPI) was built: the server cannot reach a reader inside the office network, and it could not be tested. Late punches rely on the reader re-sending, or the file import.
- SRS.md was in the Downloads folder on 14 Nov morning and is no longer there; ask the user where it lives now.

- New screens go in their own file (pages/Hr.jsx, pages/Person.jsx) and reuse `.list`, `.tag`, `.card`, `Field`, `useAction`.

**Open questions**:
- Is a medical certificate required for every sick leave, or only from the second day?
- Where will it be hosted (office PC or cloud)? Decides the HTTPS setup and where backups are copied.

- SRS 3.4 list (reader model, grace period, approvers, etc.)
- HR to confirm: is 2 months calendar months (as built) or 60 working days? Can probation be extended? (not built)
- On upgrade, existing employees count as permanent; HR marks recent hires with "Still on probation".
- HR to confirm policy defaults: annual leave closed during probation; first-year annual leave pro-rated by month; no carry-over; who is "management" (needs at least one manager or second HR officer so HR/admin requests have an approver).

**Deployed 7 Dec 2026 (office computer, user choice)**: runs on this laptop (hostname TradeEthiopia), production mode, http://TradeEthiopia:4000 or http://192.168.1.7:4000 on the office Wi-Fi. Startup-folder shortcut -> deploy/windows/start-hidden.vbs -> start-attendance.cmd (starts PG18 if needed, restarts the server on exit, logs/ folder). Daily backups on (BACKUP_DIR, PG_BIN in server/.env). Not admin, so no Windows service. Laptop sleeps after 3 h (user to change). Cloud deployment still open.

**Vercel (lead decision, 7 Dec 2026)**: code ready, not deployed. server/src/app.js (app, no listen/timers; initDb lazily per instance), jobs.js tick(), /api/cron/tick (CRON_SECRET, 404 otherwise), index.js = office runner. api/index.mjs + vercel.json (fra1, rewrites, daily cron 21:00 UTC) + .vercelignore. relay/relay.mjs: reader ISAPI -> cloud /api/devices/push every 2 min, tick every 5 min; deploy/windows/start-relay*.  Leave documents now max 3 MB (Vercel 4.5 MB body). DB time zone set to Africa/Addis_Ababa in initDb. Secrets in server/.env.cloud (gitignored). Migration: server/scripts/copy-to-cloud.js. Guide: deploy/VERCEL.md. Waiting on: Vercel account + Neon DB (user/lead), plan choice (Hobby is non-commercial).

**LIVE ON VERCEL (7 Dec 2026, 16:43)**: https://attendance-tracking-dusky.vercel.app (Hobby plan, project attendance-tracking, team afomiyas-projects). Neon Postgres 18, Frankfurt, pooled URL (DATABASE_URL). Data copied 13:38 UTC with scripts/copy-to-cloud.js: all counts equal (43 employees, 2974 punches, 3528 days). Checked: /api/me 401, cron tick 404 without / 200 with secret, login path 401. Office laptop: old server stopped, Startup shortcut now "Attendance relay" -> start-relay-hidden.vbs; relay/state.json seeded from 11:00 EAT (last local fetch 11:10). Relay not yet verified against the real reader (USB Ethernet unplugged). Local DB on 5433 kept as a fallback copy, no longer updated.
