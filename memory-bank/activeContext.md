# Active context

**Current focus**: Production-readiness plan in 5 phases (user's master prompt, 14 Nov 2026): 1 security (done), 2 Hikvision reliability (done), 3 HR workflow (done, waiting for approval), 3 HR workflow, 4 advanced features, 5 engineering quality. One phase at a time; the user approves before the next starts.

**In progress**:

- [x] FR-02 enforced on the server (util.js `auth`)
- [x] FR-39 Offices screen (Settings > Offices)
- [x] Probation, active/inactive lifecycle, reminders, leave balance notifications (user request, outside SRS order)
- [x] Phase 1: rate limiting (NFR-08), headers, cookie sessions, validation, backups + restore test (NFR-05), HTTPS config
- [x] Phase 2: reader health, offline alert (FR-49), clock checks, reader log. Simulated tests only; never claim a real-device test.
- [x] Phase 3: month close and payroll, half-day leave, permissions, documents, overtime approval, delegation, bulk import, bulk exceptions, Ethiopian holidays.
- [ ] Phase 4 (after approval): Telegram and email notifications, daily HR summary, check-in reminders, full Amharic, PWA, PDF reports, trend charts, attendance insights (no opaque scoring).

**Decisions (recent)**:

- Tests run against a throwaway DB `attendance_smoketest` on the same Postgres (port 5433), created and dropped per run.
- ZKTeco endpoints (IF-4) stay until HR confirms the reader is Hikvision only.

- Run every test with `npm test` in server/ (runner: server/test/run.js). Record real results only.
- Browser sessions use the HttpOnly cookie; API clients and tests use the Bearer token. Never put a token in a URL.
- A registered reader must never be rate-limited; only unknown keys are.

- No pull from the reader (ISAPI) was built: the server cannot reach a reader inside the office network, and it could not be tested. Late punches rely on the reader re-sending, or the file import.
- SRS.md was in the Downloads folder on 14 Nov morning and is no longer there; ask the user where it lives now.

- Any code that changes attendance, leave, permissions, overtime or holidays for a date must call `assertOpen` (server/src/locks.js) first.
- New screens go in their own file (pages/Hr.jsx, pages/Months.jsx) and reuse `.list`, `.tag`, `.card`, `Field`, `useAction`.

**Open questions**:
- Pay rules: how do half days (late 2h+), late minutes and permission hours affect pay? Until decided the payroll file only lists them.
- Is a medical certificate required for every sick leave, or only from the second day?
- Where will it be hosted (office PC or cloud)? Decides the HTTPS setup and where backups are copied.

- SRS 3.4 list (reader model, grace period, approvers, etc.)
- HR to confirm: is 2 months calendar months (as built) or 60 working days? Can probation be extended? (not built)
- On upgrade, existing employees count as permanent; HR marks recent hires with "Still on probation".
- HR to confirm policy defaults: annual leave closed during probation; first-year annual leave pro-rated by month; no carry-over; who is "management" (needs at least one manager or second HR officer so HR/admin requests have an approver).
