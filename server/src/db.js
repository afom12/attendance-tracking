import pg from 'pg';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

pg.types.setTypeParser(1082, v => v);            // date -> 'YYYY-MM-DD' string
pg.types.setTypeParser(1700, v => Number(v));    // numeric -> number

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const q = async (text, params = []) => (await pool.query(text, params)).rows;
export const q1 = async (text, params = []) => (await q(text, params))[0] || null;

// Default rules; HR changes them in Settings.
export const DEFAULT_SETTINGS = {
  grace_min: '10',            // minutes after start before a check-in is late
  break_grace_min: '10',      // a break may run this many minutes over (or return this late) before it shows as long
  leave_window_min: '60',     // a last punch from this many minutes before the end of the day is the departure; earlier it is a break
  half_day_min: '120',        // late by this much or more = half day
  early_tolerance_min: '10',
  overtime_min: '30',         // minimum minutes after end that count as overtime
  dedupe_min: '2',            // repeat punches inside this window are ignored
  correction_window_days: '3',
  annual_extra_day_every_2_years: 'false',
  device_alert_min: '30',     // a reader silent this long is reported as not connected (0 = never)
  device_clock_tolerance_min: '5',   // a punch dated further ahead than this is refused: the reader's clock is wrong
  device_max_age_days: '90',  // a punch older than this is refused when it comes from a reader (0 = no limit); the file import has no limit
  probation_months: '2',      // new employees start on probation for this long
  probation_alert_days: '14', // HR is reminded this many days before a probation ends
  absence_alert_days: '3',    // absent this many working days in a row without leave: HR and supervisor are alerted
  annual_leave_during_probation: 'false', // annual leave opens once the probation is confirmed
  annual_prorate_first_year: 'true',      // someone who starts in October gets 3/12 of the year's annual leave
  carry_over_max_days: '0',               // unused annual leave days moved into the next year (0 = none)
  overtime_needs_approval: 'true',        // overtime counts only after someone approves it
  permission_max_hours: '3',              // the longest permission (a few hours off inside a working day)
  approval_reminder_days: '2',            // a request waiting this long is chased, and HR is told
  // Exceptions (exceptions.js)
  checkout_grace_min: '60',               // a missing check-out is raised only this long after the expected end of the day
  break_punch_required: 'false',          // staff must punch out and in for the lunch break (off: only half-punched breaks are raised)
  long_day_min: '720',                    // arrival to departure longer than this is raised for review (0 = never)
  short_day_min: '120',                   // worked less than this on a full working day is raised for review (0 = never)
  night_from_hour: '22',                  // punches from this hour...
  night_to_hour: '5',                     // ...until this hour, outside the person's working hours, are raised (same hour = never)
};
// Settings that are yes/no rather than numbers.
export const BOOLEAN_SETTINGS = ['annual_extra_day_every_2_years', 'annual_leave_during_probation', 'annual_prorate_first_year', 'overtime_needs_approval', 'break_punch_required'];
// Settings that are an hour of the day.
export const HOUR_SETTINGS = ['night_from_hour', 'night_to_hour'];

export async function getSettings() {
  const rows = await q('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = r.value;
  return s;
}

// Any fixed number, the same in every copy of the app: it names the lock that makes start-ups take turns.
const INIT_LOCK = 482_771_301;
const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
export const SCHEMA_HASH = createHash('sha256').update(SCHEMA).digest('hex').slice(0, 16);

// Checks the tables before the first request. Several copies of the app can start at once (Vercel starts one
// per cold instance), so the whole check runs in one transaction holding a transaction-level advisory lock:
// the copies take turns instead of altering the same tables together (which deadlocked). A transaction lock,
// not a session lock, because the hosted database is reached through a pooler that may hand each statement
// to a different connection; a transaction always stays on one. schema.sql runs only when it has changed
// since it last ran (its hash is kept in settings), so a normal cold start takes no table locks at all.
// Everything is in the transaction: if any step fails, nothing is half done and the next start tries again.
export async function initDb() {
  const client = await pool.connect();
  const cq = async (text, params = []) => (await client.query(text, params)).rows;
  const cq1 = async (text, params) => (await cq(text, params))[0] || null;
  let fresh = false;
  try {
    await client.query('BEGIN');
    // Wait at most this long for a table someone else is using, rather than queueing every request behind it.
    await client.query("SET LOCAL lock_timeout = '15s'");
    await client.query('SELECT pg_advisory_xact_lock($1)', [INIT_LOCK]);
    const done = (await cq1("SELECT to_regclass('public.settings') IS NOT NULL AS ok")).ok
      && (await cq1("SELECT value FROM settings WHERE key = 'schema_hash'"))?.value;
    if (done !== SCHEMA_HASH) {
      await client.query(SCHEMA);
      await cq("INSERT INTO settings (key, value) VALUES ('schema_hash', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [SCHEMA_HASH]);
    }
    // New default settings are added; values HR has changed are kept.
    await cq('INSERT INTO settings (key, value) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT DO NOTHING',
      [Object.keys(DEFAULT_SETTINGS), Object.values(DEFAULT_SETTINGS)]);
    await onceOnUpgrade(cq, cq1);
    fresh = !(await cq1('SELECT 1 FROM employees LIMIT 1'));
    if (fresh) await firstRun(cq1, cq);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  // The code names the Ethiopian time zone itself, but anyone reading the data in SQL should see local
  // times too. Hosted databases start on UTC; this makes Ethiopian time the database's default (new sessions).
  const tz = await q1('SHOW timezone');
  if (!['Africa/Addis_Ababa', 'Africa/Nairobi', 'EAT'].includes(tz?.TimeZone)) {
    const db = (await q1('SELECT current_database() AS name')).name;
    await q(`ALTER DATABASE "${db.replace(/"/g, '""')}" SET timezone TO 'Africa/Addis_Ababa'`)
      .catch(e => console.warn('Could not set the database time zone:', e.message));
  }
  if (fresh) console.log('Database initialised. Log in as ADMIN with the ADMIN_PASSWORD value.');
}

// Data fixes that run once per database; a settings key records that each one is done, so a later
// deliberate change by HR (for example switching tracking back on) is never undone.
async function onceOnUpgrade(cq, cq1) {
  const once = async (key, fix) => {
    if (await cq1('SELECT 1 FROM settings WHERE key = $1', [key])) return;
    await fix();
    await cq("INSERT INTO settings (key, value) VALUES ($1, '1') ON CONFLICT DO NOTHING", [key]);
  };
  // The built-in administrator is a login, not a person at work. Its empty days are removed.
  await once('system_account_done', async () => {
    const sys = await cq("UPDATE employees SET track_attendance = false WHERE employee_no = 'ADMIN' AND full_name = 'System Administrator' AND fingerprint_id IS NULL RETURNING id");
    for (const a of sys) await cq("DELETE FROM attendance WHERE employee_id = $1 AND check_in IS NULL AND NOT manual AND status IN ('absent', 'not_in')", [a.id]);
  });
  // The reader's own administrator (user "Admins", ID 00000001) was added as an employee. It is a system
  // account, not a person: only while it has never punched, has no hire date and is a plain employee
  // account is it marked "attendance not recorded" and its generated absences removed. Original punches
  // and anything HR entered by hand are never touched; HR can switch tracking back on in Employees.
  await once('reader_admin_done', async () => {
    const sys = await cq(`UPDATE employees e SET track_attendance = false
      WHERE e.employee_no = '00000001' AND lower(trim(e.full_name)) = 'admins' AND e.role = 'employee' AND e.hire_date IS NULL
        AND e.track_attendance AND NOT EXISTS (SELECT 1 FROM punches p WHERE p.employee_id = e.id) RETURNING e.id`);
    for (const a of sys) await cq("DELETE FROM attendance WHERE employee_id = $1 AND check_in IS NULL AND NOT manual AND status IN ('absent', 'not_in')", [a.id]);
    if (sys.length) console.log('The reader administrator account "Admins" (00000001) is now a system account: attendance not recorded.');
  });
  // Some names were stored with spaces at the ends or two spaces inside ("Abenezer  Nega"). Pages show them
  // with one space, so a search for the name as shown found nobody. Each name is tidied once, and every
  // change is written to the audit log (old and new name) so it can be checked or undone by hand.
  await once('name_spaces_done', async () => {
    const fixed = await cq(`UPDATE employees e SET full_name = n.clean
      FROM (SELECT id, full_name AS old, btrim(regexp_replace(full_name, '\\s+', ' ', 'g')) AS clean FROM employees) n
      WHERE e.id = n.id AND n.clean <> n.old AND n.clean <> '' RETURNING e.id, n.old, n.clean`);
    for (const f of fixed) await cq(`INSERT INTO audit_log (user_id, action, entity, entity_id, old_value, new_value)
      VALUES (NULL, 'name-spaces', 'employee', $1, $2, $3)`, [String(f.id), { full_name: f.old }, { full_name: f.clean }]);
    if (fixed.length) console.log(`Extra spaces removed from ${fixed.length} employee name(s); see the audit log (name-spaces).`);
  });
  // The IT admin role (it_admin). A table created before it existed still has the old list of roles in its
  // CHECK rule, and CREATE TABLE IF NOT EXISTS does not change an existing table, so the rule is replaced here:
  // every CHECK on employees that names the role column is dropped and the new one added. Nobody's role
  // changes and no row is touched; adding the rule checks every existing row against the new list, which
  // includes all the old roles. A failure rolls the whole start-up step back and the next start tries again.
  await once('it_admin_role_done', async () => {
    const old = await cq(`SELECT conname FROM pg_constraint
      WHERE conrelid = 'employees'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%role%'`);
    for (const c of old) await cq(`ALTER TABLE employees DROP CONSTRAINT "${c.conname.replace(/"/g, '""')}"`);
    await cq(`ALTER TABLE employees ADD CONSTRAINT employees_role_check
      CHECK (role IN ('employee','supervisor','hr','it_admin','admin','management'))`);
  });
  // Exceptions move to their own table (attendance_exceptions). Nothing is deleted or changed in the old
  // places: attendance.flag, its review_*/resolved_* columns and the audit log stay exactly as they are.
  // Every row copied here is marked origin = 'migrated' and says where it came from.
  await once('exceptions_table_done', async () => {
    // 1. Days flagged now: open, or under review by whoever marked them.
    await cq(`INSERT INTO attendance_exceptions (employee_id, date, kind, status, origin, detail, review_by, review_at)
      SELECT a.employee_id, a.date, a.flag, CASE WHEN a.review_at IS NOT NULL THEN 'review' ELSE 'open' END, 'migrated',
             '{"migrated_from":"attendance.flag"}', a.review_by, a.review_at
      FROM attendance a WHERE a.flag IS NOT NULL ON CONFLICT DO NOTHING`);
    // 2. Days settled since the resolved_* columns existed: who and when are copied; how it was settled is
    //    read from the day's last change in the audit log.
    await cq(`INSERT INTO attendance_exceptions (employee_id, date, kind, status, origin, detail, detected_at, resolved_by, resolved_at, resolution, resolution_note)
      SELECT a.employee_id, a.date, a.resolved_flag, 'resolved', 'migrated', '{"migrated_from":"attendance.resolved_flag"}',
             a.resolved_at, a.resolved_by, a.resolved_at,
             CASE (SELECT l.action FROM audit_log l WHERE l.entity = 'attendance' AND l.entity_id = a.id::text AND l.old_value->>'flag' IS NOT NULL
                   ORDER BY l.created_at DESC LIMIT 1)
               WHEN 'accept' THEN 'accepted' WHEN 'bulk-fix' THEN 'legacy_working_day_time'
               WHEN 'correction-approved' THEN 'correction_approved' ELSE 'corrected' END, a.note
      FROM attendance a WHERE a.flag IS NULL AND a.resolved_at IS NOT NULL AND a.resolved_flag IS NOT NULL ON CONFLICT DO NOTHING`);
    // 3. Days settled before those columns existed: rebuilt from the audit log, where the change took a flag away.
    await cq(`INSERT INTO attendance_exceptions (employee_id, date, kind, status, origin, detail, detected_at, resolved_by, resolved_at, resolution, resolution_note)
      SELECT DISTINCT ON ((l.old_value->>'employee_id')::int, (l.old_value->>'date')::date, l.old_value->>'flag')
             (l.old_value->>'employee_id')::int, (l.old_value->>'date')::date, l.old_value->>'flag', 'resolved', 'migrated',
             jsonb_build_object('migrated_from', 'audit_log', 'audit_id', l.id), l.created_at,
             (SELECT id FROM employees WHERE id = l.user_id), l.created_at,
             CASE l.action WHEN 'accept' THEN 'accepted' WHEN 'bulk-fix' THEN 'legacy_working_day_time'
               WHEN 'correction-approved' THEN 'correction_approved' ELSE 'corrected' END, l.new_value->>'note'
      FROM audit_log l
      WHERE l.entity = 'attendance' AND l.action IN ('manual-edit', 'accept', 'bulk-fix', 'correction-approved')
        AND l.old_value->>'flag' IS NOT NULL AND l.new_value->>'flag' IS NULL
        AND l.old_value->>'employee_id' ~ '^[0-9]+$' AND l.old_value->>'date' ~ '^\\d{4}-\\d{2}-\\d{2}'
        AND EXISTS (SELECT 1 FROM employees e WHERE e.id = (l.old_value->>'employee_id')::int)
      ORDER BY (l.old_value->>'employee_id')::int, (l.old_value->>'date')::date, l.old_value->>'flag', l.created_at DESC
      ON CONFLICT DO NOTHING`);
    // 4. A reader that has not sent anything for over an hour: the days since it stopped are worked out
    //    again once by the scheduler (engine.js recheckAfterSync), so they wait for its data instead of
    //    showing as absences or missing punches. Days HR set by hand are never recalculated.
    const behind = await cq1(`SELECT (min(last_sync_at) AT TIME ZONE 'Africa/Addis_Ababa')::date::text AS day FROM devices
      WHERE last_sync_at IS NOT NULL HAVING min(last_sync_at) < now() - interval '1 hour'`);
    if (behind?.day) await cq("INSERT INTO settings (key, value) VALUES ('recalc_from', $1) ON CONFLICT (key) DO NOTHING", [behind.day]);
  });
}

// First run: the confirmed Trade Ethiopia defaults.
async function firstRun(q1, q) {
  const branch = await q1("INSERT INTO branches (name) VALUES ('Head Office') RETURNING id");
  const shift = await q1("INSERT INTO shifts (name) VALUES ('Standard') RETURNING id");
  // 8:45-17:30 (2:45-11:30 Ethiopian time), lunch 12:30-13:30, Monday to Friday
  for (const wd of [1, 2, 3, 4, 5])
    await q('INSERT INTO shift_days VALUES ($1,$2,$3,$4,$5,$6)', [shift.id, wd, 525, 1050, 750, 810]);
  // Saturday half day 8:45-12:30
  await q('INSERT INTO shift_days VALUES ($1,6,525,750,NULL,NULL)', [shift.id]);
  const dept = await q1("INSERT INTO departments (branch_id, name) VALUES ($1, 'Human Resources') RETURNING id", [branch.id]);
  // Leave types: annual is confirmed (16 days). The others are starting values HR must confirm.
  const types = [
    ['Annual', 16, true, false, false, true], ['Sick', 180, true, true, true, false],
    ['Maternity', 120, true, true, true, false], ['Paternity', 3, true, false, false, false],
    ['Marriage', 3, true, false, false, false], ['Bereavement', 3, true, false, false, false],
    ['Unpaid', 10, false, false, false, false],
  ];
  for (const t of types)
    await q('INSERT INTO leave_types (name, days_per_year, paid, requires_attachment, calendar_days, is_annual) VALUES ($1,$2,$3,$4,$5,$6)', t);
  const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'ChangeMe123', 10);
  await q(`INSERT INTO employees (employee_no, full_name, role, department_id, shift_id, hire_date, password_hash, track_attendance)
           VALUES ('ADMIN', 'System Administrator', 'admin', $1, $2, CURRENT_DATE, $3, false)`, [dept.id, shift.id, hash]);
}
