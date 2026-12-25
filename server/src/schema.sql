CREATE TABLE IF NOT EXISTS branches (
  id serial PRIMARY KEY, name text NOT NULL UNIQUE, address text,
  latitude double precision, longitude double precision, radius_m int DEFAULT 100);
CREATE TABLE IF NOT EXISTS shifts (id serial PRIMARY KEY, name text NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS shift_days (
  shift_id int REFERENCES shifts ON DELETE CASCADE, weekday int NOT NULL,
  start_min int NOT NULL, end_min int NOT NULL, break_start int, break_end int,
  PRIMARY KEY (shift_id, weekday));
CREATE TABLE IF NOT EXISTS departments (
  id serial PRIMARY KEY, branch_id int REFERENCES branches, name text NOT NULL UNIQUE, supervisor_id int);
CREATE TABLE IF NOT EXISTS employees (
  id serial PRIMARY KEY, employee_no text NOT NULL UNIQUE, full_name text NOT NULL,
  email text UNIQUE, phone text,
  role text NOT NULL DEFAULT 'employee' CHECK (role IN ('employee','supervisor','hr','it_admin','admin','management')),
  department_id int REFERENCES departments, shift_id int REFERENCES shifts,
  hire_date date, active boolean NOT NULL DEFAULT true, fingerprint_id text UNIQUE,
  password_hash text NOT NULL, must_change_password boolean NOT NULL DEFAULT true,
  failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz);
CREATE TABLE IF NOT EXISTS employee_days (
  employee_id int REFERENCES employees ON DELETE CASCADE, weekday int NOT NULL,
  start_min int NOT NULL, end_min int NOT NULL, break_start int, break_end int,
  PRIMARY KEY (employee_id, weekday));
CREATE TABLE IF NOT EXISTS holidays (id serial PRIMARY KEY, date date NOT NULL UNIQUE, name text NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id serial PRIMARY KEY, name text NOT NULL, serial_no text NOT NULL UNIQUE,
  branch_id int REFERENCES branches, api_key text NOT NULL, last_sync_at timestamptz);
CREATE TABLE IF NOT EXISTS punches (
  id bigserial PRIMARY KEY, device_id int REFERENCES devices, fingerprint_id text NOT NULL,
  employee_id int REFERENCES employees, punched_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'device', note text, received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fingerprint_id, punched_at));
CREATE INDEX IF NOT EXISTS punches_emp_time ON punches (employee_id, punched_at);
CREATE TABLE IF NOT EXISTS attendance (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees, date date NOT NULL,
  check_in timestamptz, check_out timestamptz, status text NOT NULL,
  late_min int NOT NULL DEFAULT 0, early_min int NOT NULL DEFAULT 0,
  worked_min int NOT NULL DEFAULT 0, overtime_min int NOT NULL DEFAULT 0,
  flag text, manual boolean NOT NULL DEFAULT false, note text,
  UNIQUE (employee_id, date));
CREATE INDEX IF NOT EXISTS attendance_date ON attendance (date);
CREATE TABLE IF NOT EXISTS leave_types (
  id serial PRIMARY KEY, name text NOT NULL UNIQUE, days_per_year numeric NOT NULL DEFAULT 0,
  paid boolean NOT NULL DEFAULT true, requires_attachment boolean NOT NULL DEFAULT false,
  calendar_days boolean NOT NULL DEFAULT false, is_annual boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS leave_balances (
  employee_id int REFERENCES employees ON DELETE CASCADE, leave_type_id int REFERENCES leave_types,
  year int NOT NULL, entitled numeric NOT NULL, used numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (employee_id, leave_type_id, year));
CREATE TABLE IF NOT EXISTS leave_requests (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees,
  leave_type_id int NOT NULL REFERENCES leave_types, start_date date NOT NULL, end_date date NOT NULL,
  days numeric NOT NULL, reason text, status text NOT NULL DEFAULT 'pending',
  decided_by int REFERENCES employees, decided_at timestamptz, decision_note text,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS corrections (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees, date date NOT NULL,
  requested_in text, requested_out text, reason text NOT NULL, status text NOT NULL DEFAULT 'pending',
  decided_by int REFERENCES employees, decided_at timestamptz, decision_note text,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS notifications (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees ON DELETE CASCADE,
  title text NOT NULL, body text, read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY, user_id int, action text NOT NULL, entity text NOT NULL, entity_id text,
  old_value jsonb, new_value jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL);

-- Employment lifecycle: probation, confirmation, leaving and coming back. Records are never deleted.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS employment_status text NOT NULL DEFAULT 'permanent'; -- probation | permanent | not_confirmed
ALTER TABLE employees ADD COLUMN IF NOT EXISTS probation_end date;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS confirmed_on date;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS left_on date;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS left_reason text;
CREATE TABLE IF NOT EXISTS employment_events (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees ON DELETE CASCADE,
  event text NOT NULL, effective_date date NOT NULL, note text, by_id int REFERENCES employees,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS employment_events_emp ON employment_events (employee_id, created_at);
-- A notification with a key is sent once only (automatic reminders); link opens the related screen.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS key text;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link text;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_key ON notifications (employee_id, key) WHERE key IS NOT NULL;
-- A cleared notification is hidden, not deleted: the row (and its key) stays, so the same reminder is not sent again.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS cleared_at timestamptz;

-- Accounts that are not people at work (the built-in administrator, an owner who does not punch):
-- no absences, no leave balance, not counted in headcount or reports.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS track_attendance boolean NOT NULL DEFAULT true;

-- Sessions: the number goes up when a password changes, which ends every older session of that person.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS token_version int NOT NULL DEFAULT 0;
-- The audit log is written once and never changed: no update and no delete, even by the application itself.
CREATE OR REPLACE FUNCTION audit_log_keep() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN RAISE EXCEPTION 'The audit log cannot be changed or deleted'; END $fn$;
CREATE OR REPLACE TRIGGER audit_log_keep BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_keep();

-- Reader health (FR-49). kind: hikvision | zkteco | api, learned from the address the reader calls.
-- status: never | online | offline, as last decided by the monitor (the screens work the live state out again).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_punch_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'never';
ALTER TABLE devices ADD COLUMN IF NOT EXISTS offline_since timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_ip text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_payload text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_error_at timestamptz;
UPDATE devices SET status = 'online' WHERE status = 'never' AND last_sync_at IS NOT NULL;
-- Local network check: the reader's address on the office network, and whether this server can reach it.
-- It is a second, independent sign: a reader can be switched on and reachable yet not sending (wrong
-- HTTP Listening setting), or unreachable (power, cable, or this server moved to another network).
-- reachable: null = not checked yet. unreachable_told: HR has been told about the current outage.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS local_ip text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS reachable boolean;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS reach_checked_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS unreachable_since timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS unreachable_told boolean NOT NULL DEFAULT false;
-- Fetching punches from the reader (Hikvision ISAPI), the alternative to the reader sending them.
-- pull_secret is the reader's password, encrypted (devices.js sealSecret); it is never sent to a browser.
-- pull_from: the next fetch asks for events from this time (it moves forward after each good fetch).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pull_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pull_user text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pull_secret text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pull_from timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_pull_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_pull_ok_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_pull_error text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_pull_saved int;
-- What happened on each reader: connections, refused punches, messages that were not understood. Kept 60 days.
CREATE TABLE IF NOT EXISTS device_log (
  id bigserial PRIMARY KEY, device_id int NOT NULL REFERENCES devices ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(), level text NOT NULL, code text NOT NULL, message text NOT NULL, detail jsonb);
CREATE INDEX IF NOT EXISTS device_log_dev ON device_log (device_id, at DESC);

-- ===== HR workflow =====
-- Month close and the payroll file were removed on 7 Dec 2026 (the company does not want them).
DROP TABLE IF EXISTS months;
-- Half-day leave: one day, morning ('am') or afternoon ('pm'), counted as half a day.
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS half text CHECK (half IN ('am', 'pm'));
-- Why HR approved a leave that needs a document without one in the system (for example: seen on paper).
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS document_waived text;
-- leave_part: the share of the day that was leave (0.5 on a half-day leave). excused_min: minutes covered by a permission.
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS leave_part numeric NOT NULL DEFAULT 0;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS excused_min int NOT NULL DEFAULT 0;
-- Overtime counts only once it is approved (FR-51). overtime_ok_min is the approved part.
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_status text;      -- pending | approved | rejected
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_ok_min int NOT NULL DEFAULT 0;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_by int REFERENCES employees;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_note text;
-- Breaks, worked out from the punches between arrival and departure (engine.js splitPunches).
-- break_out/break_in: the break nearest the scheduled one; break_min: all time away with both punches;
-- long_break_min: how much that break ran over the scheduled one (shown to HR; it does not change the status).
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS break_out timestamptz;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS break_in timestamptz;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS break_min int NOT NULL DEFAULT 0;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS long_break_min int NOT NULL DEFAULT 0;
-- How many times the person went out between arrival and departure (0 = no break punched).
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS break_count int NOT NULL DEFAULT 0;
-- Exceptions: HR can mark one "under review" while looking into it; when a flagged day is fixed or accepted,
-- which problem it had and who settled it when are kept, so a resolved exception never shows as open again.
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS review_by int REFERENCES employees;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS review_at timestamptz;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS resolved_flag text;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS resolved_by int REFERENCES employees;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
-- The person's job, shown on reports (free text, e.g. "Accountant").
ALTER TABLE employees ADD COLUMN IF NOT EXISTS job_title text;
UPDATE attendance SET overtime_status = 'pending' WHERE overtime_min > 0 AND overtime_status IS NULL;
-- Permission for a few hours inside a working day.
CREATE TABLE IF NOT EXISTS permissions (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees, date date NOT NULL,
  from_min int NOT NULL, to_min int NOT NULL, reason text NOT NULL, status text NOT NULL DEFAULT 'pending',
  decided_by int REFERENCES employees, decided_at timestamptz, decision_note text,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS permissions_emp ON permissions (employee_id, date);
-- Documents for leave (medical certificate and the like). Kept in the database so backups include them.
CREATE TABLE IF NOT EXISTS leave_attachments (
  id serial PRIMARY KEY, leave_request_id int NOT NULL REFERENCES leave_requests ON DELETE CASCADE,
  name text NOT NULL, mime text NOT NULL, size int NOT NULL, data bytea NOT NULL,
  uploaded_by int REFERENCES employees, created_at timestamptz NOT NULL DEFAULT now());
-- While an approver is away, someone else decides in their place.
CREATE TABLE IF NOT EXISTS delegations (
  id serial PRIMARY KEY, from_id int NOT NULL REFERENCES employees, to_id int NOT NULL REFERENCES employees,
  start_date date NOT NULL, end_date date NOT NULL, reason text, created_by int REFERENCES employees,
  created_at timestamptz NOT NULL DEFAULT now(), cancelled_at timestamptz);

-- ===== Attendance exceptions (Dec 2026) =====
-- One row per problem with a day that needs HR's attention (exceptions.js). attendance.flag stays as the
-- day's summary (its most important open problem) so the existing reports keep working.
-- status: open | review | held (the reader's data for that day has not all arrived) | resolved.
-- resolution: corrected | correction_approved | accepted | cleared (punches that arrived later complete
-- the day) | legacy_working_day_time (the removed "use the working-day time" bulk action).
-- origin: detected by the rules, or migrated from the attendance rows and audit log of earlier versions.
-- Linked to the day by employee and date, so an exception's history survives a day being recalculated.
CREATE TABLE IF NOT EXISTS attendance_exceptions (
  id serial PRIMARY KEY, employee_id int NOT NULL REFERENCES employees, date date NOT NULL, kind text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'review', 'held', 'resolved')),
  detail jsonb NOT NULL DEFAULT '{}', origin text NOT NULL DEFAULT 'detected',
  detected_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  review_by int REFERENCES employees, review_at timestamptz,
  resolved_by int REFERENCES employees, resolved_at timestamptz, resolution text, resolution_note text,
  UNIQUE (employee_id, date, kind));
CREATE INDEX IF NOT EXISTS attendance_exceptions_status ON attendance_exceptions (status, date);
CREATE INDEX IF NOT EXISTS audit_log_entity ON audit_log (entity, entity_id);

-- ===== Saved only once (Dec 2026) =====
-- On a slow or broken connection a save can reach the server while its answer is lost; the screen then offers
-- "Try again". Each save carries a random key (Idempotency-Key header) and the same key on its retry, so the
-- retry gets the first answer back instead of saving a second time. Kept one day (cleaned in jobs.js tick).
-- status and body are empty while the first request is still running.
CREATE TABLE IF NOT EXISTS request_keys (
  key text PRIMARY KEY, method text NOT NULL, path text NOT NULL, status int, body jsonb,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS request_keys_created ON request_keys (created_at);
-- IT admin can switch a login off without ending the employment (HR's "No longer works here" does that).
-- The person keeps their records, leave and attendance; they just cannot log in until it is switched back on.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS login_disabled boolean NOT NULL DEFAULT false;

-- ===== System health (Dec 2026) =====
-- What the office relay says about itself, sent every few minutes even when the reader does not answer, and kept
-- by the relay while the internet is down (delivered late: at is when it was made, received_at when it arrived).
-- No passwords or keys: the relay removes them from its log lines before sending, and the server removes them again.
-- Kept 30 days (health.js).
CREATE TABLE IF NOT EXISTS relay_reports (
  id bigserial PRIMARY KEY, device_id int REFERENCES devices ON DELETE CASCADE, report_id text NOT NULL UNIQUE,
  at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  version text, host text, started_at timestamptz, stopping boolean NOT NULL DEFAULT false, quiet boolean NOT NULL DEFAULT false,
  reader_url text, reader_ok boolean, reader_ok_at timestamptz, reader_error text,
  reader_ip text, reader_dhcp boolean, reader_clock_diff_sec int,
  cloud_ok_at timestamptz, cloud_error text, run_at timestamptz, fetched int, sent int, queued int,
  last_error text, log jsonb);
CREATE INDEX IF NOT EXISTS relay_reports_at ON relay_reports (at DESC);
CREATE INDEX IF NOT EXISTS relay_reports_received ON relay_reports (received_at DESC);
-- The System health timeline: one line per change worth knowing (relay started, reader lost, alert sent...). Kept 30 days.
CREATE TABLE IF NOT EXISTS health_events (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL, level text NOT NULL DEFAULT 'info',
  message text NOT NULL, detail jsonb);
CREATE INDEX IF NOT EXISTS health_events_at ON health_events (at DESC);
-- Small facts the health check keeps between runs: when it last ran, which alerts are open, which unknown IDs were seen.
CREATE TABLE IF NOT EXISTS health_state (key text PRIMARY KEY, value jsonb, updated_at timestamptz NOT NULL DEFAULT now());

-- ===== Sessions and IT pages (Dec 2026) =====
-- One row per login session (a signed token), so IT can see who is logged in, from where, and sign a session out.
-- The token itself is never stored: only its SHA-256 (token_hash). v is the person's session number when it began
-- (a new password or a switched-off login raises employees.token_version and ends it). last_seen is written at
-- most once a minute. Kept 30 days (jobs.js).
CREATE TABLE IF NOT EXISTS sessions (
  id bigserial PRIMARY KEY, token_hash text NOT NULL UNIQUE, employee_id int NOT NULL REFERENCES employees ON DELETE CASCADE,
  v int NOT NULL DEFAULT 0, started_at timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz, ip text, user_agent text,
  ended_at timestamptz, ended_by int REFERENCES employees, ended_reason text);
CREATE INDEX IF NOT EXISTS sessions_seen ON sessions (last_seen DESC);
CREATE INDEX IF NOT EXISTS sessions_employee ON sessions (employee_id);
CREATE INDEX IF NOT EXISTS audit_log_login ON audit_log (user_id, created_at DESC) WHERE action = 'login';
-- What the office relay knows about itself and the reader, for Monitor: the office computer's own network address,
-- and the reader's model and serial number (from the reader, when it answers).
ALTER TABLE relay_reports ADD COLUMN IF NOT EXISTS relay_ip text;
ALTER TABLE relay_reports ADD COLUMN IF NOT EXISTS reader_model text;
ALTER TABLE relay_reports ADD COLUMN IF NOT EXISTS reader_serial text;
