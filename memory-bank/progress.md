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
  - Month close FR-64: table `months` (payroll snapshot in `payroll` jsonb), server/src/locks.js (`isClosed`, `assertOpen`, in-process cache), server/src/months.js (`monthChecks`, `closeMonth`, `reopenMonth` admin-only, `payrollRows`, `payrollWorkbook`). `processDay` and every write path refuse closed months. UI: client/src/pages/Months.jsx (`/months`).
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
