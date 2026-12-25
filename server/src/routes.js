import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { q, q1, getSettings, DEFAULT_SETTINGS, BOOLEAN_SETTINGS, HOUR_SETTINGS } from './db.js';
import { auth, allow, only, wrap, fail, sign, isHr, isTech, ROLES, HR_ONLY, IT_ONLY, LOGIN_OFF, COMPANY_TZ, canSee, visibleDepartments, audit, notify,
         local, toUTC, today, addDays, addMonths, daysBetween, hhmmToMin, isDate, parseLocal, weekdayOf } from './util.js';
import { processDay, processRange, ingestPunches, computeRecord, breaksBetween, scheduleFor, countLeaveDays, getBalance, dayContext, overtimeFields } from './engine.js';
import { ethiopianHolidays, ANNOUNCED } from './holidays.js';
import { ABSENT_STREAK } from './alerts.js';
import { approversOf, canDecide, NO_APPROVER } from './approvals.js';
import { receive, receiveHik, contact, devicesHealth, localIp, probe, recordReach, sealSecret, pullReader, readerPeople } from './devices.js';
import { backupStatus, backupNow, verifyNow } from './backup.js';
import { storeReports, healthPage, healthEvents, maybeCheckHealth, lastHealth } from './health.js';
import { listUsers, listSessions, endSession, monitor } from './accounts.js';
import { monthReport, STATUS_FILTERS, isMonth } from './monthReport.js';
import { KINDS, settleCorrected, reviewException, acceptException, readerCoverage } from './exceptions.js';
import { exceptionFilter, listExceptions, exceptionSummary, dayDetails } from './exceptionViews.js';
import { monthWorkbook, personPdf, summaryPdf, monthTitle } from './monthExport.js';
import { loginLimiter, passwordLimiter, refuseDevice, setSessionCookie, clearSessionCookie, cleanBody, idParam, readCookie, COOKIE } from './security.js';
import jwt from 'jsonwebtoken';
import { startSession, endSessionByToken } from './sessions.js';

export const api = express.Router();
export const iclock = express.Router();
api.use(cleanBody);
api.param('id', idParam);
api.param('fileId', idParam);
const minToText = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
// HR work, technical work, and reading what HR reads (util.js explains the split).
const HR = only(HR_ONLY, 'hr', 'admin');
const TECH = only(IT_ONLY, 'it_admin', 'admin');
const STAFF = allow('hr', 'it_admin', 'admin');
// Requests are decided by supervisors, HR, management and the administrator; never by an IT admin.
const NOT_IT = only('An IT admin does not decide requests. That is for HR and the supervisors.', 'employee', 'supervisor', 'hr', 'admin', 'management');
const ROLE_ONLY_IT = 'Only IT can choose or change a role. Ask the IT admin.';
const tempPassword = () => crypto.randomBytes(5).toString('base64url');
const pickPassword = typed => {
  if (!typed) return tempPassword();
  if (String(typed).length < 6) fail(400, 'The password needs at least 6 characters');
  if (String(typed).length > 200) fail(400, 'The password is too long');
  return String(typed);
};
const EMP_COLS = `e.id, e.employee_no, e.full_name, e.email, e.phone, e.role, e.department_id, e.shift_id,
  e.hire_date, e.active, e.fingerprint_id, d.name AS department, e.job_title,
  e.employment_status, e.probation_end, e.confirmed_on, e.left_on, e.left_reason, e.track_attendance, e.login_disabled`;
// Why someone stopped working here. Kept as a list so reports can count them.
const LEAVING_REASONS = ['Resigned', 'Contract ended', 'Dismissed', 'Retired', 'Probation not confirmed', 'Stopped coming to work', 'Died', 'Other'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- Fingerprint devices (no user login; the device proves itself with its key or serial) ----------
api.post('/devices/push', wrap(async (req, res) => {
  const dev = await q1('SELECT * FROM devices WHERE api_key=$1', [String(req.headers['x-device-key'] || '')]);
  if (!dev) return refuseDevice(req, res);
  if (req.body.punches != null && !Array.isArray(req.body.punches)) fail(400, '"punches" must be a list');
  const list = (req.body.punches || []).filter(p => p && typeof p === 'object').map(p => ({ fingerprint_id: p.fingerprint_id, at: parseLocal(p.time) }));
  res.json(await receive(dev, req, 'api', list));
}));
// The office relay's report on itself (System health). Sent every few minutes even when the reader does not answer,
// and the ones kept during an internet outage come together. Changes nothing about punches.
api.post('/devices/report', wrap(async (req, res) => {
  const dev = await q1('SELECT id, api_key FROM devices WHERE api_key=$1', [String(req.headers['x-device-key'] || '')]);
  if (!dev) return refuseDevice(req, res);
  if (!req.body || typeof req.body !== 'object') fail(400, 'Send a report');
  res.json({ ok: true, ...(await storeReports(dev, req.body)) });
}));

// ZKTeco-style "push" (ADMS) protocol, used by many fingerprint terminals. Point the device's
// cloud server address at this server; register its serial number under Settings > Devices first.
const zkDevice = wrap(async (req, res, next) => {
  req.device = await q1('SELECT * FROM devices WHERE serial_no=$1', [String(req.query.SN || '')]);
  if (!req.device) return refuseDevice(req, res);
  await contact(req.device, req, { kind: 'zkteco' });
  next();
});
iclock.get('/cdata', zkDevice, (req, res) => res.type('text').send(
  `GET OPTION FROM: ${req.query.SN}\nStamp=9999\nOpStamp=9999\nErrorDelay=60\nDelay=30\nTransTimes=00:00;14:05\nTransInterval=1\nTransFlag=1111000000\nRealtime=1\nEncrypt=0\nTimeZone=3\n`));
iclock.post('/cdata', zkDevice, wrap(async (req, res) => {
  if (req.query.table !== 'ATTLOG') return res.type('text').send('OK');
  const list = String(req.body || '').split(/\r?\n/).map(l => l.split('\t')).filter(c => c.length >= 2)
    .map(c => ({ fingerprint_id: c[0].trim(), at: parseLocal(c[1]) }));
  const r = await receive(req.device, req, 'zkteco', list);
  res.type('text').send('OK: ' + r.received);
}));
iclock.get('/getrequest', zkDevice, (req, res) => res.type('text').send('OK'));
iclock.post('/devicecmd', zkDevice, (req, res) => res.type('text').send('OK'));

// Hikvision terminals: "HTTP Listening" sends one request per event. The device cannot send a custom
// header, so its key is part of the address: /hik/<device key>. The body may be multipart, JSON or XML.
export const hik = express.Router();
hik.post('/:key', wrap(async (req, res) => {
  const dev = await q1('SELECT * FROM devices WHERE api_key=$1', [req.params.key]);
  if (!dev) return refuseDevice(req, res);
  // "OK" is sent only after the punch is stored, so a reader that sends again after a failure loses nothing,
  // and a punch that arrives twice is stored once. Heartbeats and door events only prove the reader is alive.
  await receiveHik(dev, req);
  res.type('text').send('OK');
}));

// A wrong password is answered the same way, and takes the same time, whether or not the employee ID exists.
const NO_USER_HASH = bcrypt.hashSync(crypto.randomBytes(12).toString('hex'), 10);
const LOCK_AFTER = 5, LOCK_MINUTES = 15;   // FR-05
api.post('/auth/login', loginLimiter, wrap(async (req, res) => {
  const { username, password } = req.body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) fail(400, 'Enter your employee ID and your password');
  if (username.length > 200 || password.length > 200) fail(401, 'Wrong employee ID or password');
  const name = username.trim();
  const u = await q1('SELECT * FROM employees WHERE lower(employee_no)=lower($1) OR lower(email)=lower($1)', [name]);
  if (!u || !u.active) {
    await bcrypt.compare(password, NO_USER_HASH);
    await audit(null, 'login-failed', 'employee', u?.id, null, { username: name.slice(0, 60), ip: req.ip, why: u ? 'inactive' : 'unknown' });
    fail(401, 'Wrong employee ID or password');
  }
  if (u.locked_until && u.locked_until > new Date()) fail(423, `Too many failed attempts. Try again in ${LOCK_MINUTES} minutes, or ask IT to set a new password.`);
  if (!(await bcrypt.compare(password, u.password_hash))) {
    const n = u.failed_logins + 1, lock = n >= LOCK_AFTER;
    await q('UPDATE employees SET failed_logins=$2, locked_until=$3 WHERE id=$1',
      [u.id, lock ? 0 : n, lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : null]);
    await audit(u, 'login-failed', 'employee', u.id, null, { ip: req.ip, attempt: n });
    if (lock) {
      await audit(u, 'account-locked', 'employee', u.id, null, { ip: req.ip, minutes: LOCK_MINUTES });
      // Administrators hear about it once a day per person: it is either a forgotten password or someone guessing.
      for (const adm of await q("SELECT id FROM employees WHERE role IN ('admin', 'it_admin') AND active AND id <> $1", [u.id]))
        await notify(adm.id, 'An account was locked', `${u.full_name} (${u.employee_no}): ${LOCK_AFTER} wrong passwords in a row. The account opens again after ${LOCK_MINUTES} minutes. If they forgot the password, set a new one for them.`,
          { key: `locked-${u.id}-${today()}`, link: `/employees?open=${u.id}` });
    }
    fail(401, 'Wrong employee ID or password');
  }
  if (u.login_disabled) {
    await audit(u, 'login-failed', 'employee', u.id, null, { ip: req.ip, why: 'login switched off' });
    fail(403, LOGIN_OFF);
  }
  await q('UPDATE employees SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
  await audit(u, 'login', 'employee', u.id, null, { ip: req.ip });
  const token = sign(u);
  await startSession(token, u, jwt.decode(token), req);
  setSessionCookie(req, res, token);
  res.json({ token, user: { id: u.id, full_name: u.full_name, role: u.role, employee_no: u.employee_no, must_change_password: u.must_change_password } });
}));
// Logging out works even when the session has already ended.
api.post('/auth/logout', wrap(async (req, res) => {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
  const token = bearer && bearer !== 'null' && bearer !== 'undefined' ? bearer : readCookie(req, COOKIE);
  if (token) await endSessionByToken(token).catch(() => {});
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

api.use(auth);

api.get('/me', (req, res) => res.json(req.user));

// ---------- Live: has anything changed? ----------
// Open pages (Dashboard, Daily attendance) ask this every 15 seconds and reload their data only when the answer
// changes, instead of reloading everything every minute. "version" moves when a punch arrives (from the reader
// or a phone) and when anything is recorded in the audit log (an HR fix, a decision, an import), so a change
// made on another computer also shows. The answer is kept for a few seconds per running copy of the server:
// many open pages cost one small query, not one each. It says nothing about who punched.
export const LIVE_CACHE_MS = 5000;
let live = { at: 0, body: null };
api.get('/live/version', wrap(async (req, res) => {
  if (!live.body || Date.now() - live.at >= LIVE_CACHE_MS) {
    // Someone has the system open: a good moment for the health check (at most once a minute; see health.js).
    await maybeCheckHealth();
    const r = await q1(`SELECT (SELECT id FROM punches ORDER BY id DESC LIMIT 1) AS punch_id,
        (SELECT received_at FROM punches ORDER BY id DESC LIMIT 1) AS punch_at, (SELECT max(id) FROM audit_log) AS audit_id`);
    live = { at: Date.now(), body: { version: `${r.punch_id || 0}.${r.audit_id || 0}`, last_punch_at: r.punch_at } };
  }
  res.json(live.body);
}));
api.post('/auth/change-password', passwordLimiter, wrap(async (req, res) => {
  const { current, next } = req.body;
  if (typeof current !== 'string' || typeof next !== 'string') fail(400, 'Enter the current password and the new one');
  if (next.length < 8) fail(400, 'The new password needs at least 8 characters');
  if (next.length > 200) fail(400, 'The new password is too long');
  if (next === current) fail(400, 'The new password must be different from the current one');
  const u = await q1('SELECT password_hash FROM employees WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(current, u.password_hash))) fail(400, 'The current password is wrong');
  // Every session opened with the old password ends; this one continues with a new token.
  const me = await q1('UPDATE employees SET password_hash=$2, must_change_password=false, token_version = token_version + 1 WHERE id=$1 RETURNING id, token_version',
    [req.user.id, await bcrypt.hash(next, 10)]);
  await audit(req.user, 'change-password', 'employee', req.user.id, null, { ip: req.ip });
  const token = sign(me);
  if (req.sessionId) await q("UPDATE sessions SET ended_at = now(), ended_reason = 'password changed' WHERE id=$1 AND ended_at IS NULL", [req.sessionId]);
  await startSession(token, { id: req.user.id }, jwt.decode(token), req);
  setSessionCookie(req, res, token);
  res.json({ ok: true, token });
}));

// ---------- Employees ----------
api.get('/employees', wrap(async (req, res) => {
  const depts = await visibleDepartments(req.user);
  if (depts !== null && !depts.length) return res.json([]);
  const year = +today().slice(0, 4);
  const rows = await q(`SELECT ${EMP_COLS}, (SELECT count(*)::int FROM employee_days x WHERE x.employee_id = e.id) AS custom_days,
      CASE WHEN e.active AND e.track_attendance THEN ${ABSENT_STREAK('e')} ELSE 0 END AS absent_streak,
      (SELECT COALESCE(sum(r.days), 0) FROM leave_requests r WHERE r.employee_id = e.id AND r.status = 'approved'
         AND EXTRACT(year FROM r.start_date) = $2) AS leave_taken
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    WHERE ($1::int[] IS NULL OR e.department_id = ANY($1)) ORDER BY e.full_name`, [depts, year]);
  // Annual leave left this year, so HR sees it on every row.
  const annual = await q1('SELECT * FROM leave_types WHERE is_annual AND active ORDER BY id LIMIT 1');
  const t = today();
  for (const r of rows) {
    if (annual && r.active && r.track_attendance) { const b = await getBalance(r.id, annual, year); r.annual = { entitled: b.entitled, used: b.used, remaining: b.entitled - b.used }; }
    if (r.employment_status === 'probation' && r.probation_end) r.probation_days_left = daysBetween(t, r.probation_end);
  }
  res.json(rows);
}));
api.get('/employees/leaving-reasons', (req, res) => res.json(LEAVING_REASONS));

function employeeFields(b, user, old = null) {
  if (!b.employee_no?.trim() || !b.full_name?.trim()) fail(400, 'Employee ID and full name are required');
  const role = b.role || old?.role || 'employee';
  if (!ROLES.includes(role)) fail(400, 'Unknown role');
  if (role !== (old ? old.role : 'employee')) {
    if (!isTech(user)) fail(403, ROLE_ONLY_IT);
    if (role === 'admin' && user.role !== 'admin') fail(403, 'Only an administrator can create administrators');
    if (old && old.id === user.id && user.role === 'it_admin') fail(403, 'You cannot change your own role. Ask the administrator.');
  }
  if (b.hire_date && !isDate(b.hire_date)) fail(400, 'Hire date is not valid');
  return [b.employee_no.trim(), b.full_name.trim().replace(/\s+/g, ' '), b.email?.trim() || null, b.phone?.trim() || null, role,
    b.department_id || null, b.shift_id || null, b.hire_date || null, b.fingerprint_id?.toString().trim() || null];
}
// When a fingerprint ID is linked, earlier punches from that ID become this employee's attendance.
async function linkPunches(empId, fingerprintId) {
  if (!fingerprintId) return;
  const rows = await q('UPDATE punches SET employee_id=$1 WHERE fingerprint_id=$2 AND employee_id IS NULL RETURNING punched_at', [empId, fingerprintId]);
  for (const d of new Set(rows.map(r => local(r.punched_at).date))) await processDay(empId, d);
}
async function createEmployee(body, user) {
  const req = { body, user };
  const f = employeeFields(req.body, req.user);
  const temp = pickPassword(req.body.password);
  const shift = f[6] || (await q1('SELECT id FROM shifts ORDER BY id LIMIT 1'))?.id;
  f[6] = shift;
  // New staff start on probation (company rule: 2 months) unless HR says they are already permanent,
  // for example someone moved from another company in the group.
  const probation = req.body.on_probation !== false;
  const probationEnd = probation ? addMonths(f[7] || today(), +(await getSettings()).probation_months) : null;
  const e = await q1(`INSERT INTO employees (employee_no, full_name, email, phone, role, department_id, shift_id, hire_date, fingerprint_id, password_hash,
      employment_status, probation_end)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [...f, await bcrypt.hash(temp, 10), probation ? 'probation' : 'permanent', probationEnd]);
  if (req.body.track_attendance === false) await q('UPDATE employees SET track_attendance=false WHERE id=$1', [e.id]);
  if (typeof req.body.job_title === 'string') await q('UPDATE employees SET job_title=$2 WHERE id=$1', [e.id, req.body.job_title.trim().slice(0, 100) || null]);
  await employmentEvent(e.id, 'hired', f[7] || today(), probation ? `On probation until ${probationEnd}` : 'Permanent from the start', req.user);
  await linkPunches(e.id, f[8]);
  await audit(req.user, 'create', 'employee', e.id, null, { employee_no: f[0], full_name: f[1], role: f[4], employment_status: probation ? 'probation' : 'permanent' });
  // The login account made with the person, written on its own so "who created which account" is easy to find.
  await audit(req.user, 'account-created', 'employee', e.id, null, { employee_no: f[0], role: f[4], by_role: req.user.role });
  return { id: e.id, temp_password: temp, probation_end: probationEnd };
}
api.post('/employees', STAFF, wrap(async (req, res) => res.json(await createEmployee(req.body, req.user))));
api.put('/employees/:id', STAFF, wrap(async (req, res) => {
  const old = await q1('SELECT * FROM employees WHERE id=$1', [req.params.id]);
  if (!old) fail(404, 'Employee not found');
  if (old.role === 'admin' && req.user.role !== 'admin') fail(403, 'Only an administrator can change an administrator');
  // An IT admin changes the account only: role, Employee ID (the login ID) and fingerprint ID. Everything else
  // is HR's record of the person and is kept as it is, whatever the request says.
  if (req.user.role === 'it_admin') {
    const b = req.body;
    req.body = { employee_no: b.employee_no ?? old.employee_no, fingerprint_id: b.fingerprint_id === undefined ? old.fingerprint_id : b.fingerprint_id,
      role: b.role ?? old.role, full_name: old.full_name, email: old.email, phone: old.phone, department_id: old.department_id,
      shift_id: old.shift_id, hire_date: old.hire_date };
  }
  const f = employeeFields(req.body, req.user, old);
  // Active or not is changed only through /status, which records the date and the reason.
  // A corrected start date moves the probation end with it.
  const moveProbation = old.employment_status === 'probation' && f[7] && f[7] !== old.hire_date;
  await q(`UPDATE employees SET employee_no=$2, full_name=$3, email=$4, phone=$5, role=$6, department_id=$7,
    shift_id=COALESCE($8, shift_id), hire_date=$9, fingerprint_id=$10, probation_end=COALESCE($11, probation_end) WHERE id=$1`,
    [old.id, ...f, moveProbation ? addMonths(f[7], +(await getSettings()).probation_months) : null]);
  if (typeof req.body.track_attendance === 'boolean' && req.body.track_attendance !== old.track_attendance) {
    await q('UPDATE employees SET track_attendance=$2 WHERE id=$1', [old.id, req.body.track_attendance]);
    await processDay(old.id, today());   // today's "not in yet" appears or disappears at once
  }
  if (typeof req.body.job_title === 'string') await q('UPDATE employees SET job_title=$2 WHERE id=$1', [old.id, req.body.job_title.trim().slice(0, 100) || null]);
  await linkPunches(old.id, f[8]);
  delete old.password_hash;
  await audit(req.user, 'update', 'employee', old.id, old, req.body);
  if (f[4] !== old.role) await audit(req.user, 'role-change', 'employee', old.id, { role: old.role }, { role: f[4], by_role: req.user.role });
  res.json({ ok: true });
}));

// ---------- Employment: probation, leaving, coming back. Nothing is deleted; every step is in the history. ----------
const employmentEvent = (empId, event, date, note, user) =>
  q('INSERT INTO employment_events (employee_id, event, effective_date, note, by_id) VALUES ($1,$2,$3,$4,$5)', [empId, event, date, note || null, user?.id ?? null]);
async function loadForChange(id, user) {
  const e = await q1('SELECT * FROM employees WHERE id=$1', [id]);
  if (!e) fail(404, 'Employee not found');
  if (e.role === 'admin' && user.role !== 'admin') fail(403, 'Only an administrator can change an administrator');
  if (e.id === user.id) fail(403, 'Someone else must make this change for you');
  delete e.password_hash;
  return e;
}
const decisionDate = (b, e) => {
  const date = isDate(b.date) ? b.date : today();
  if (date > today()) fail(400, 'The date cannot be in the future');
  if (e.hire_date && date < e.hire_date) fail(400, 'The date cannot be before the person started work');
  return date;
};
// Stop someone working here: they can no longer log in, no new absences are recorded after their
// last day, and leave they had not taken yet is cancelled and given back to the balance.
async function endEmployment(user, e, { date, reason, note, status }) {
  await q(`UPDATE employees SET active=false, left_on=$2, left_reason=$3, employment_status=COALESCE($4, employment_status) WHERE id=$1`,
    [e.id, date, reason, status || null]);
  const open = await q(`SELECT * FROM leave_requests WHERE employee_id=$1 AND (status='pending' OR (status='approved' AND start_date > $2))`, [e.id, date]);
  for (const r of open) {
    await q("UPDATE leave_requests SET status='cancelled', decision_note='Employment ended' WHERE id=$1", [r.id]);
    if (r.status === 'approved') await q('UPDATE leave_balances SET used = used - $4 WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3',
      [e.id, r.leave_type_id, +r.start_date.slice(0, 4), r.days]);
  }
  await q("UPDATE corrections SET status='cancelled', decision_note='Employment ended' WHERE employee_id=$1 AND status='pending'", [e.id]);
  if (date < today()) await processRange(addDays(date, 1), today(), [e.id]);
  await employmentEvent(e.id, 'left', date, note ? `${reason}: ${note}` : reason, user);
  await audit(user, 'deactivate', 'employee', e.id, e, { left_on: date, left_reason: reason, note });
  const supervises = await q('SELECT name FROM departments WHERE supervisor_id=$1', [e.id]);
  return { ok: true, cancelled_leave: open.length, supervises: supervises.map(d => d.name) };
}

api.post('/employees/:id/probation', HR, wrap(async (req, res) => {
  const e = await loadForChange(req.params.id, req.user);
  // People who were in the system before probation tracking count as permanent; HR can put a recent hire on probation.
  if (req.body.decision === 'start') {
    if (!e.active || e.employment_status !== 'permanent' || e.confirmed_on) fail(400, 'Only someone never confirmed can be put on probation');
    if (!e.hire_date) fail(400, 'Fill in the date they started work first');
    const end = addMonths(e.hire_date, +(await getSettings()).probation_months);
    await q("UPDATE employees SET employment_status='probation', probation_end=$2 WHERE id=$1", [e.id, end]);
    await employmentEvent(e.id, 'probation', today(), `On probation until ${end}`, req.user);
    await audit(req.user, 'start-probation', 'employee', e.id, { employment_status: e.employment_status }, { probation_end: end });
    return res.json({ ok: true, probation_end: end });
  }
  if (!e.active || e.employment_status !== 'probation') fail(400, 'This person is not on probation');
  const date = decisionDate(req.body, e), note = req.body.note?.trim() || null;
  if (req.body.decision === 'confirm') {
    await q("UPDATE employees SET employment_status='permanent', confirmed_on=$2 WHERE id=$1", [e.id, date]);
    await employmentEvent(e.id, 'confirmed', date, note, req.user);
    await audit(req.user, 'confirm', 'employee', e.id, { employment_status: e.employment_status }, { employment_status: 'permanent', confirmed_on: date, note });
    await notify(e.id, 'You are now a permanent employee', `Your probation is complete. You were confirmed as permanent staff on ${date}. Congratulations!`, { link: '/' });
    return res.json({ ok: true });
  }
  if (req.body.decision === 'reject') {
    if (!note) fail(400, 'Write why the employment is not confirmed. It stays in their record.');
    return res.json(await endEmployment(req.user, e, { date, reason: 'Probation not confirmed', note, status: 'not_confirmed' }));
  }
  fail(400, 'Choose to confirm or not to confirm');
}));
// Body: { active: false, date, reason, note }  or  { active: true, date, note, probation }
api.post('/employees/:id/status', HR, wrap(async (req, res) => {
  const e = await loadForChange(req.params.id, req.user);
  const b = req.body, note = b.note?.trim() || null;
  if (b.active === false) {
    if (!e.active) fail(400, 'This person is already marked as no longer working here');
    if (!LEAVING_REASONS.includes(b.reason)) fail(400, 'Choose why they no longer work here');
    if (b.reason === 'Other' && !note) fail(400, 'Write a short note about why they left');
    if (e.role === 'admin' && !(await q1("SELECT 1 FROM employees WHERE role='admin' AND active AND id<>$1", [e.id])))
      fail(400, 'This is the last administrator. Make someone else an administrator first.');
    return res.json(await endEmployment(req.user, e, { date: decisionDate(b, e), reason: b.reason, note }));
  }
  if (b.active === true) {
    if (e.active) fail(400, 'This person already works here');
    const date = isDate(b.date) ? b.date : today();
    if (e.left_on && date <= e.left_on) fail(400, 'The return date must be after their last day');
    if (date > addDays(today(), 31)) fail(400, 'The return date is too far ahead');
    // Coming back after a failed probation, or when HR asks for it, starts a new probation.
    const restart = e.employment_status === 'not_confirmed' || b.probation === true;
    const end = restart ? addMonths(date, +(await getSettings()).probation_months) : null;
    await q(`UPDATE employees SET active=true, left_on=NULL, left_reason=NULL, failed_logins=0, locked_until=NULL,
      employment_status = CASE WHEN $2 THEN 'probation' ELSE employment_status END,
      probation_end = CASE WHEN $2 THEN $3::date ELSE probation_end END,
      confirmed_on = CASE WHEN $2 THEN NULL ELSE confirmed_on END WHERE id=$1`, [e.id, restart, end]);
    await employmentEvent(e.id, 'rejoined', date, [restart && `On probation until ${end}`, note].filter(Boolean).join('. '), req.user);
    await audit(req.user, 'reactivate', 'employee', e.id, e, { date, probation_end: end, note });
    return res.json({ ok: true, probation_end: end });
  }
  fail(400, 'Say whether the person works here or not');
}));
api.get('/employees/:id/profile', allow('supervisor', 'hr', 'it_admin', 'admin', 'management'), wrap(async (req, res) => {
  if (!(await canSee(req.user, req.params.id))) fail(403, 'Not allowed');
  const e = await q1(`SELECT ${EMP_COLS}, s.name AS shift FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN shifts s ON s.id = e.shift_id WHERE e.id=$1`, [req.params.id]);
  if (!e) fail(404, 'Employee not found');
  const to = today(), from = addDays(to, -29);
  const punches = await q(`SELECT pu.id, pu.punched_at, pu.source, pu.note, dv.name AS device FROM punches pu LEFT JOIN devices dv ON dv.id = pu.device_id
    WHERE pu.employee_id=$1 ORDER BY pu.punched_at DESC LIMIT 20`, [e.id]);
  const summary = await q1(`SELECT count(*) FILTER (WHERE status IN ('present', 'late', 'half_day', 'extra'))::int AS present,
      count(*) FILTER (WHERE status IN ('late', 'half_day'))::int AS late, count(*) FILTER (WHERE status = 'absent')::int AS absent,
      count(*) FILTER (WHERE status = 'leave')::int AS leave, count(*) FILTER (WHERE flag IS NOT NULL)::int AS incomplete,
      COALESCE(sum(late_min), 0)::int AS late_min, COALESCE(sum(worked_min), 0)::int AS worked_min, COALESCE(sum(overtime_ok_min), 0)::int AS overtime_min
    FROM attendance WHERE employee_id=$1 AND date BETWEEN $2 AND $3`, [e.id, from, to]);
  res.json({ ...e, punches, summary: { from, to, ...summary } });
}));
api.get('/employees/:id/history', STAFF, wrap(async (req, res) => {
  const e = await q1('SELECT id, hire_date FROM employees WHERE id=$1', [req.params.id]);
  if (!e) fail(404, 'Employee not found');
  const rows = await q(`SELECT x.*, b.full_name AS by_name FROM employment_events x LEFT JOIN employees b ON b.id = x.by_id
    WHERE x.employee_id=$1 ORDER BY x.effective_date, x.id`, [e.id]);
  // People added before this history existed still show when they started.
  if (!rows.some(r => r.event === 'hired') && e.hire_date) rows.unshift({ id: 0, event: 'hired', effective_date: e.hire_date, note: null });
  res.json(rows);
}));
api.post('/employees/:id/reset-password', TECH, wrap(async (req, res) => {
  const temp = pickPassword(req.body.password);
  const target = await q1('SELECT id, role FROM employees WHERE id=$1', [req.params.id]);
  if (!target) fail(404, 'Employee not found');
  if (target.role === 'admin' && req.user.role !== 'admin') fail(403, 'Only an administrator can set an administrator\'s password');
  // The person's open sessions end at once: a new password is often set because the old one leaked.
  const e = await q1('UPDATE employees SET password_hash=$2, must_change_password=true, failed_logins=0, locked_until=NULL, token_version = token_version + 1 WHERE id=$1 RETURNING id',
    [req.params.id, await bcrypt.hash(temp, 10)]);
  await audit(req.user, 'reset-password', 'employee', e.id, null, { by_role: req.user.role });
  res.json({ temp_password: temp });
}));
// Change only the role (User management). The same rules as the full edit above (employeeFields): only IT chooses
// roles, only an administrator gives the administrator role or changes an administrator, an IT admin cannot change
// their own role. Written to Change history as "role-change", like the full edit.
api.post('/employees/:id/role', TECH, wrap(async (req, res) => {
  const old = await q1('SELECT * FROM employees WHERE id=$1', [req.params.id]);
  if (!old) fail(404, 'Employee not found');
  if (old.role === 'admin' && req.user.role !== 'admin') fail(403, 'Only an administrator can change an administrator');
  const role = String(req.body.role || '');
  if (!ROLES.includes(role)) fail(400, 'Unknown role');
  employeeFields({ employee_no: old.employee_no, full_name: old.full_name, role }, req.user, old);
  if (role === old.role) return res.json({ ok: true, role });
  await q('UPDATE employees SET role=$2 WHERE id=$1', [old.id, role]);
  await audit(req.user, 'role-change', 'employee', old.id, { role: old.role }, { role, by_role: req.user.role });
  res.json({ ok: true, role });
}));
// Switch a login off or on. The person stays employed and keeps every record; only logging in stops (and
// their open sessions end). Ending the employment is HR's "No longer works here", which is separate.
api.post('/employees/:id/login', TECH, wrap(async (req, res) => {
  if (typeof req.body.enabled !== 'boolean') fail(400, 'Say whether the login is on or off');
  const e = await q1('SELECT id, role, active, login_disabled FROM employees WHERE id=$1', [req.params.id]);
  if (!e) fail(404, 'Employee not found');
  if (e.id === req.user.id) fail(403, 'You cannot switch off your own login');
  if (e.role === 'admin' && req.user.role !== 'admin') fail(403, 'Only an administrator can change an administrator');
  const off = !req.body.enabled;
  if (off === e.login_disabled) return res.json({ ok: true, login_disabled: off });
  await q('UPDATE employees SET login_disabled=$2, token_version = token_version + CASE WHEN $2 THEN 1 ELSE 0 END, failed_logins=0, locked_until=NULL WHERE id=$1', [e.id, off]);
  await audit(req.user, off ? 'login-off' : 'login-on', 'employee', e.id, { login_disabled: e.login_disabled }, { login_disabled: off, by_role: req.user.role });
  res.json({ ok: true, login_disabled: off });
}));

// Working days. Body: { days: [{ weekday, start:'08:45', end:'17:30', break_start, break_end }] }
function parseDays(days) {
  return (days || []).map(d => {
    const row = [+d.weekday, hhmmToMin(d.start), hhmmToMin(d.end), hhmmToMin(d.break_start), hhmmToMin(d.break_end)];
    if (!(row[0] >= 0 && row[0] <= 6) || row[1] == null || row[2] == null || row[2] <= row[1]) fail(400, 'Each working day needs a valid start and end time');
    if ((row[3] == null) !== (row[4] == null)) fail(400, 'A break needs both a start and an end');
    return row;
  });
}
api.get('/employees/:id/schedule', wrap(async (req, res) => {
  if (!(await canSee(req.user, req.params.id))) fail(403, 'Not allowed');
  res.json({
    custom: await q('SELECT * FROM employee_days WHERE employee_id=$1 ORDER BY weekday', [req.params.id]),
    standard: await q('SELECT sd.* FROM shift_days sd JOIN employees e ON e.shift_id = sd.shift_id WHERE e.id=$1 ORDER BY weekday', [req.params.id]),
  });
}));
api.put('/employees/:id/schedule', HR, wrap(async (req, res) => {
  const rows = parseDays(req.body.days);
  const old = await q('SELECT * FROM employee_days WHERE employee_id=$1', [req.params.id]);
  await q('DELETE FROM employee_days WHERE employee_id=$1', [req.params.id]);
  for (const r of rows) await q('INSERT INTO employee_days VALUES ($1,$2,$3,$4,$5,$6)', [req.params.id, ...r]);
  await audit(req.user, 'update', 'employee-schedule', req.params.id, old, req.body.days);
  await processDay(+req.params.id, today());
  res.json({ ok: true });
}));

// ---------- Company setup ----------
api.get('/setup', wrap(async (req, res) => res.json({
  timezone: COMPANY_TZ,   // the company's time zone: screens show the time there, whatever the computer is set to
  branches: await q(`SELECT b.*, (SELECT count(*)::int FROM departments d WHERE d.branch_id = b.id) AS departments
    FROM branches b ORDER BY b.name`),
  departments: await q('SELECT d.*, e.full_name AS supervisor FROM departments d LEFT JOIN employees e ON e.id = d.supervisor_id ORDER BY d.name'),
  shifts: await q('SELECT * FROM shifts ORDER BY id'),
  shift_days: await q('SELECT * FROM shift_days ORDER BY shift_id, weekday'),
  holidays: await q('SELECT * FROM holidays ORDER BY date'),
  leave_types: await q('SELECT * FROM leave_types ORDER BY id'),
})));
api.post('/branches', TECH, wrap(async (req, res) => {
  const b = req.body; if (!b.name?.trim()) fail(400, 'Name is required');
  // The office location is optional, but when given it needs both numbers (decimal degrees).
  const num = v => v === '' || v == null ? null : Number(v);
  const lat = num(b.latitude), lng = num(b.longitude), radius = num(b.radius_m) ?? 100;
  if ((lat == null) !== (lng == null)) fail(400, 'Give both latitude and longitude, or neither');
  if (lat != null && !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) fail(400, 'The location is not valid');
  if (!(radius >= 20 && radius <= 5000)) fail(400, 'The office area must be between 20 and 5000 metres');
  const args = [b.name.trim(), b.address?.trim() || null, lat, lng, Math.round(radius)];
  const old = b.id ? await q1('SELECT * FROM branches WHERE id=$1', [b.id]) : null;
  if (b.id && !old) fail(404, 'Office not found');
  const r = b.id
    ? await q1('UPDATE branches SET name=$2, address=$3, latitude=$4, longitude=$5, radius_m=$6 WHERE id=$1 RETURNING *', [b.id, ...args])
    : await q1('INSERT INTO branches (name, address, latitude, longitude, radius_m) VALUES ($1,$2,$3,$4,$5) RETURNING *', args);
  await audit(req.user, b.id ? 'update' : 'create', 'branch', r.id, old, r);
  res.json(r);
}));
api.post('/departments', HR, wrap(async (req, res) => {
  const b = req.body; if (!b.name?.trim()) fail(400, 'Name is required');
  const args = [b.name.trim(), b.branch_id || null, b.supervisor_id || null];
  if (b.supervisor_id && (await q1('SELECT role FROM employees WHERE id=$1', [b.supervisor_id]))?.role === 'it_admin')
    fail(400, 'An IT admin cannot supervise a department: supervisors decide requests. Choose someone else.');
  const old = b.id ? await q1('SELECT * FROM departments WHERE id=$1', [b.id]) : null;
  if (b.id && !old) fail(404, 'Department not found');
  const r = b.id
    ? await q1('UPDATE departments SET name=$2, branch_id=$3, supervisor_id=$4 WHERE id=$1 RETURNING id', [b.id, ...args])
    : await q1('INSERT INTO departments (name, branch_id, supervisor_id) VALUES ($1,$2,$3) RETURNING id', args);
  await audit(req.user, b.id ? 'update' : 'create', 'department', r.id, old, b);
  res.json(r);
}));
api.put('/shifts/:id/days', HR, wrap(async (req, res) => {
  const rows = parseDays(req.body.days);
  if (!rows.length) fail(400, 'The standard schedule needs at least one working day');
  const old = await q('SELECT * FROM shift_days WHERE shift_id=$1 ORDER BY weekday', [req.params.id]);
  await q('DELETE FROM shift_days WHERE shift_id=$1', [req.params.id]);
  for (const r of rows) await q('INSERT INTO shift_days VALUES ($1,$2,$3,$4,$5,$6)', [req.params.id, ...r]);
  await audit(req.user, 'update', 'shift', req.params.id, old, req.body.days);
  res.json({ ok: true });
}));
api.post('/holidays', HR, wrap(async (req, res) => {
  if (!isDate(req.body.date) || !req.body.name?.trim()) fail(400, 'Date and name are required');
  const r = await q1('INSERT INTO holidays (date, name) VALUES ($1,$2) ON CONFLICT (date) DO UPDATE SET name=$2 RETURNING id', [req.body.date, req.body.name.trim()]);
  await audit(req.user, 'create', 'holiday', r.id, null, req.body);
  if (req.body.date <= today()) await processRange(req.body.date, req.body.date);
  res.json(r);
}));
api.delete('/holidays/:id', HR, wrap(async (req, res) => {
  const found = await q1('SELECT date FROM holidays WHERE id=$1', [req.params.id]);
  const h = await q1('DELETE FROM holidays WHERE id=$1 RETURNING *', [req.params.id]);
  if (h) { await audit(req.user, 'delete', 'holiday', h.id, h); if (h.date <= today()) await processRange(h.date, h.date); }
  res.json({ ok: true });
}));
// Ethiopian public holidays for one year. Fixed holidays are converted from the Ethiopian calendar and
// Easter is calculated; the Muslim holidays are announced each year, so HR adds those by hand.
const holidayYear = y => { const n = +y || +today().slice(0, 4); if (!(n >= 2020 && n <= 2100)) fail(400, 'Choose a year between 2020 and 2100'); return n; };
api.get('/holidays/ethiopian', HR, wrap(async (req, res) => {
  const year = holidayYear(req.query.year), have = new Set((await q('SELECT date FROM holidays')).map(h => h.date));
  res.json({ year, holidays: ethiopianHolidays(year).map(h => ({ ...h, exists: have.has(h.date) })), announced: ANNOUNCED });
}));
api.post('/holidays/preload', HR, wrap(async (req, res) => {
  const year = holidayYear(req.body.year), added = [];
  let already = 0;
  for (const h of ethiopianHolidays(year)) {
    const row = await q1('INSERT INTO holidays (date, name) VALUES ($1,$2) ON CONFLICT (date) DO NOTHING RETURNING id', [h.date, h.name]);
    if (!row) { already++; continue; }
    added.push(h);
    if (h.date <= today()) await processRange(h.date, h.date);
  }
  await audit(req.user, 'preload', 'holiday', year, null, { added: added.length });
  res.json({ year, added, already, announced: ANNOUNCED });
}));
api.post('/leave-types', HR, wrap(async (req, res) => {
  const b = req.body; if (!b.name?.trim() || !(+b.days_per_year >= 0)) fail(400, 'Name and days per year are required');
  const args = [b.name.trim(), +b.days_per_year, b.paid !== false, !!b.requires_attachment, !!b.calendar_days, b.active !== false];
  const old = b.id ? await q1('SELECT * FROM leave_types WHERE id=$1', [b.id]) : null;
  if (b.id && !old) fail(404, 'Leave type not found');
  const r = b.id
    ? await q1('UPDATE leave_types SET name=$2, days_per_year=$3, paid=$4, requires_attachment=$5, calendar_days=$6, active=$7 WHERE id=$1 RETURNING id', [b.id, ...args])
    : await q1('INSERT INTO leave_types (name, days_per_year, paid, requires_attachment, calendar_days, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', args);
  await audit(req.user, b.id ? 'update' : 'create', 'leave-type', r.id, old, b);
  res.json(r);
}));
const TECH_SETTINGS = ['device_alert_min', 'device_clock_tolerance_min', 'device_max_age_days'];
api.get('/settings', STAFF, wrap(async (req, res) => res.json(await getSettings())));
api.put('/settings', STAFF, wrap(async (req, res) => {
  const old = await getSettings();
  for (const [k, v] of Object.entries(req.body)) {
    if (!(k in DEFAULT_SETTINGS) || String(v) === old[k]) continue;
    if (TECH_SETTINGS.includes(k) ? !isTech(req.user) : !isHr(req.user)) {
      await audit(req.user, 'denied', 'api', null, null, { method: req.method, path: req.baseUrl + req.path, setting: k, ip: req.ip });
      fail(403, TECH_SETTINGS.includes(k) ? IT_ONLY : HR_ONLY);
    }
  }
  for (const [k, v] of Object.entries(req.body)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    if (BOOLEAN_SETTINGS.includes(k) ? !['true', 'false'].includes(String(v)) : !(+v >= 0)) fail(400, `${k} is not valid`);
    if (HOUR_SETTINGS.includes(k) && !(Number.isInteger(+v) && +v <= 23)) fail(400, `${k} must be an hour from 0 to 23`);
    await q('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, String(v)]);
  }
  await audit(req.user, 'update', 'settings', null, old, req.body);
  res.json(await getSettings());
}));
api.get('/devices', TECH, wrap(async (req, res) => res.json(await devicesHealth())));
// ---------- User management and Monitor (IT admin and administrator only) ----------
api.get('/users', TECH, wrap(async (req, res) => res.json(await listUsers(req.user))));
api.get('/monitor', TECH, wrap(async (req, res) => res.json(await monitor(req.user))));
api.get('/sessions', TECH, wrap(async (req, res) => res.json(await listSessions(req.user))));
api.post('/sessions/:id/end', TECH, wrap(async (req, res) => res.json(await endSession(req.user, req.params.id, req.sessionId))));
// ---------- System health (IT admin and administrator only) ----------
api.get('/health', TECH, wrap(async (req, res) => res.json(await healthPage())));
api.get('/health/events', TECH, wrap(async (req, res) =>
  res.json(await healthEvents({ kind: String(req.query.kind || ''), search: String(req.query.q || '').slice(0, 100), limit: req.query.limit }))));
api.get('/devices/:id/log', TECH, wrap(async (req, res) => res.json(await q('SELECT id, at, level, code, message, detail FROM device_log WHERE device_id=$1 ORDER BY id DESC LIMIT 100', [req.params.id]))));
api.post('/devices', TECH, wrap(async (req, res) => {
  const b = req.body; if (!b.name?.trim() || !b.serial_no?.trim()) fail(400, 'Name and serial number are required');
  const r = await q1('INSERT INTO devices (name, serial_no, branch_id, api_key) VALUES ($1,$2,$3,$4) RETURNING *',
    [b.name.trim(), b.serial_no.trim(), b.branch_id || null, crypto.randomBytes(18).toString('base64url')]);
  await audit(req.user, 'create', 'device', r.id, null, { name: r.name, serial_no: r.serial_no });
  res.json(r);
}));
// The reader's address on the office network, for the every-minute local check. Empty switches the check off.
api.put('/devices/:id/local-ip', TECH, wrap(async (req, res) => {
  const raw = String(req.body.local_ip ?? '').trim(), ip = raw ? localIp(raw) : null;
  if (raw && !ip) fail(400, "Enter the reader's address on the office network, for example 192.168.100.44. Find it on the reader under Menu > Communication > Wired Network.");
  const old = await q1('SELECT id, local_ip FROM devices WHERE id=$1', [req.params.id]);
  if (!old) fail(404, 'Reader not found');
  const d = await q1('UPDATE devices SET local_ip=$2, reachable=NULL, reach_checked_at=NULL, unreachable_since=NULL, unreachable_told=false WHERE id=$1 RETURNING *', [req.params.id, ip]);
  await audit(req.user, 'update', 'device', d.id, { local_ip: old.local_ip }, { local_ip: ip });
  // Check at once, so HR sees straight away whether the address is right.
  res.json(ip ? await recordReach(d, await probe(ip)) : { reachable: null });
}));
api.post('/devices/:id/check', TECH, wrap(async (req, res) => {
  const d = await q1('SELECT * FROM devices WHERE id=$1', [req.params.id]);
  if (!d) fail(404, 'Reader not found');
  if (!d.local_ip) fail(400, "Enter the reader's address on the office network first.");
  res.json(await recordReach(d, await probe(d.local_ip)));
}));
// Fetching punches from the reader: its web login, and whether to fetch automatically.
// The password is write-only: it is stored encrypted and never sent back, nor written to the audit log.
api.put('/devices/:id/pull', TECH, wrap(async (req, res) => {
  const old = await q1('SELECT * FROM devices WHERE id=$1', [req.params.id]);
  if (!old) fail(404, 'Reader not found');
  const user = String(req.body.user ?? old.pull_user ?? 'admin').trim(), password = req.body.password == null ? '' : String(req.body.password);
  const enabled = req.body.enabled !== false;
  if (!user || user.length > 64) fail(400, "Enter the reader's web login username (usually admin).");
  if (password.length > 128) fail(400, 'That password is too long.');
  if (enabled && !old.local_ip) fail(400, "Enter the reader's address on the office network first.");
  if (enabled && !password && !old.pull_secret) fail(400, "Enter the reader's web login password.");
  const d = await q1(`UPDATE devices SET pull_user=$2, pull_secret=COALESCE($3, pull_secret), pull_enabled=$4,
      last_pull_error = CASE WHEN $3 IS NULL THEN last_pull_error END WHERE id=$1 RETURNING *`,
    [old.id, user, password ? sealSecret(password) : null, enabled]);
  await audit(req.user, 'update', 'device', d.id, { pull_user: old.pull_user, pull_enabled: old.pull_enabled },
    { pull_user: user, pull_enabled: enabled, password_changed: !!password });
  // Fetch at once, so HR sees straight away whether the login works.
  res.json(enabled ? await pullReader(d) : { ok: true, stopped: true });
}));
// "Fetch now", optionally from a date (to collect older punches the reader still holds).
api.post('/devices/:id/pull', TECH, wrap(async (req, res) => {
  const d = await q1('SELECT * FROM devices WHERE id=$1', [req.params.id]);
  if (!d) fail(404, 'Reader not found');
  if (!d.local_ip || !d.pull_secret) fail(400, "Enter the reader's address and web login first.");
  const from = req.body?.from ? String(req.body.from) : null;
  if (from && (!isDate(from) || from > today())) fail(400, 'Choose a date that is not in the future.');
  const r = await pullReader(d, { from: from ? toUTC(from, 0) : undefined });
  if (from) await audit(req.user, 'fetch', 'device', d.id, null, { from, saved: r.saved ?? 0 });
  res.json(r);
}));
api.delete('/devices/:id', TECH, wrap(async (req, res) => {
  await q('UPDATE punches SET device_id=NULL WHERE device_id=$1', [req.params.id]);
  const old = await q1('DELETE FROM devices WHERE id=$1 RETURNING id, name, serial_no, branch_id', [req.params.id]);
  if (old) await audit(req.user, 'delete', 'device', req.params.id, old);
  res.json({ ok: true });
}));

// ---------- Punches ----------
// Import a file exported from the device: one punch per line, "fingerprint_id,YYYY-MM-DD HH:MM:SS" (comma or tab).
api.post('/punches/import', TECH, wrap(async (req, res) => {
  const list = String(req.body.csv || '').split(/\r?\n/).map(l => l.split(/[,\t;]/)).filter(c => c.length >= 2)
    .map(c => ({ fingerprint_id: c[0].trim(), at: parseLocal(c[1]) })).filter(p => p.at);
  if (!list.length) fail(400, 'No valid lines found. Each line needs: fingerprint ID, date and time');
  const r = await ingestPunches(list, { source: 'import' });
  await audit(req.user, 'import', 'punches', null, null, r);
  res.json(r);
}));
api.get('/punches/unknown', TECH, wrap(async (req, res) => res.json(await q(
  `SELECT fingerprint_id, count(*)::int AS punches, max(punched_at) AS last_seen FROM punches
   WHERE employee_id IS NULL GROUP BY fingerprint_id ORDER BY last_seen DESC`))));

// Phone check-in: the fallback when a terminal is down, and for staff outside the office.
api.post('/checkin', wrap(async (req, res) => {
  const { latitude, longitude, note } = req.body;
  const br = await q1(`SELECT b.* FROM branches b JOIN departments d ON d.branch_id = b.id WHERE d.id=$1`, [req.user.department_id]);
  let inside = false;
  if (br?.latitude != null && latitude != null) {
    const rad = x => x * Math.PI / 180, R = 6371000;
    const a = Math.sin(rad(latitude - br.latitude) / 2) ** 2 +
      Math.cos(rad(br.latitude)) * Math.cos(rad(latitude)) * Math.sin(rad(longitude - br.longitude) / 2) ** 2;
    inside = 2 * R * Math.asin(Math.sqrt(a)) <= (br.radius_m || 100);
  }
  if (!inside && !note?.trim()) fail(400, 'You are outside the office area. Add a note saying where you are working.');
  const me = await q1('SELECT fingerprint_id FROM employees WHERE id=$1', [req.user.id]);
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  await q(`INSERT INTO punches (fingerprint_id, employee_id, punched_at, source, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [me.fingerprint_id || 'E' + req.user.id, req.user.id, now, inside ? 'phone' : 'phone-field', note?.trim() || null]);
  res.json(await processDay(req.user.id, local(now).date));
}));

// ---------- Attendance ----------
const ATT = `a.*, e.full_name, e.employee_no, e.job_title, d.name AS department`;
api.get('/attendance', wrap(async (req, res) => {
  const id = +req.query.employee_id || req.user.id;
  if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
  const to = isDate(req.query.to) ? req.query.to : today();
  const from = isDate(req.query.from) ? req.query.from : addDays(to, -30);
  res.json(await q('SELECT * FROM attendance WHERE employee_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date DESC', [id, from, to]));
}));
api.get('/attendance/today', allow('supervisor', 'hr', 'it_admin', 'admin', 'management'), wrap(async (req, res) => {
  const depts = await visibleDepartments(req.user);
  const date = isDate(req.query.date) ? req.query.date : today();
  res.json(await q(`SELECT e.id AS employee_id, e.full_name, e.employee_no, d.name AS department,
      a.id, a.check_in, a.check_out, a.break_out, a.break_in, a.long_break_min, COALESCE(a.status, 'off') AS status, a.late_min, a.flag
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = $2
    WHERE e.active AND e.track_attendance AND ($1::int[] IS NULL OR e.department_id = ANY($1)) ORDER BY e.full_name`, [depts, date]));
}));
// ---------- Exceptions (exceptions.js, exceptionViews.js) ----------
// One row per problem. state: open (default; also "pending"), review, held (waiting for reader data),
// resolved, active (open and under review). Filters: kind or category, q (name or employee ID),
// department_id, employee_id, from/to (default: the last 60 days). Rows carry exception_status:
// pending | under_review | held | resolved, the expected hours, every punch with its source and what is missing.
// Exceptions: IT admin reads them like HR; settling one is for HR and supervisors.
const EXC_READ = allow('supervisor', 'hr', 'it_admin', 'admin');
const EXC_ROLES = only('Only HR and supervisors can settle exceptions.', 'supervisor', 'hr', 'admin');
api.get('/attendance/exceptions', EXC_READ, wrap(async (req, res) => {
  const f = exceptionFilter(req.query);
  if (f.error) fail(400, f.error);
  res.json(await listExceptions(await visibleDepartments(req.user), f));
}));
// Counts for the tabs and categories, reader incidents (one per reader), and repeated patterns.
api.get('/attendance/exceptions/summary', EXC_READ, wrap(async (req, res) => {
  const f = exceptionFilter({ ...req.query, state: 'active' });
  if (f.error) fail(400, f.error);
  res.json(await exceptionSummary(req.user, await visibleDepartments(req.user), f));
}));
// One exception that this user may act on. Nobody decides on their own attendance.
async function exceptionFor(user, id, { acting = false } = {}) {
  const x = await q1('SELECT * FROM attendance_exceptions WHERE id=$1', [id]);
  if (!x || !(await canSee(user, x.employee_id))) fail(404, 'Exception not found');
  if (acting && x.employee_id === user.id) fail(403, 'You cannot decide on your own attendance. Ask another HR officer.');
  return x;
}
const exceptionError = e => { if (e.status === 400) fail(400, e.message); throw e; };
api.get('/attendance/exceptions/:id/details', EXC_READ, wrap(async (req, res) => {
  const x = await exceptionFor(req.user, req.params.id);
  res.json({ exception_id: x.id, ...(await dayDetails(x.employee_id, x.date)) });
}));
api.post('/attendance/exceptions/:id/review', EXC_ROLES, wrap(async (req, res) => {
  const x = await exceptionFor(req.user, req.params.id);
  res.json(await reviewException(req.user, x, req.body.on !== false).catch(exceptionError));
}));
api.post('/attendance/exceptions/:id/accept', EXC_ROLES, wrap(async (req, res) => {
  const x = await exceptionFor(req.user, req.params.id, { acting: true });
  res.json(await acceptException(req.user, x, typeof req.body.note === 'string' ? req.body.note : '').catch(exceptionError));
}));
// Everything HR needs to judge one day before correcting it: the person, the expected hours, every punch
// with its source, the record as it stands, the day's exceptions, correction requests and the full history.
api.get('/attendance/:id/details', EXC_READ, wrap(async (req, res) => {
  const a = await q1('SELECT employee_id, date FROM attendance WHERE id=$1', [req.params.id]);
  if (!a || !(await canSee(req.user, a.employee_id))) fail(404, 'Record not found');
  res.json(await dayDetails(a.employee_id, a.date));
}));
// Earlier screens acted on a whole day: mark every open exception of the day under review, or back.
api.post('/attendance/:id/review', EXC_ROLES, wrap(async (req, res) => {
  const a = await q1('SELECT * FROM attendance WHERE id=$1', [req.params.id]);
  if (!a || !(await canSee(req.user, a.employee_id))) fail(404, 'Record not found');
  const on = req.body.on !== false;
  const rows = await q(`SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2 AND status = $3`, [a.employee_id, a.date, on ? 'open' : 'review']);
  if (!rows.length) fail(400, 'This day has no open exception');
  for (const x of rows) await reviewException(req.user, x, on);
  res.json({ ok: true, exception_status: on ? 'under_review' : 'pending' });
}));

// One place for every manual change: HR edits, accepted exceptions and approved corrections.
// break_out / break_in (HH:MM) are optional: given, they replace the breaks read from the punches;
// left out, the breaks punched between the two times are used. Original punches are never changed.
async function setManual(user, empId, date, { check_in, check_out, status, note, break_out, break_in }, action) {
  const old = await q1('SELECT * FROM attendance WHERE employee_id=$1 AND date=$2', [empId, date]);
  const inMin = hhmmToMin(check_in), outMin = hhmmToMin(check_out), s = await getSettings();
  const explicitBreak = break_out !== undefined || break_in !== undefined;
  const boMin = hhmmToMin(break_out), biMin = hhmmToMin(break_in);
  // A past day with an arrival but no departure is incomplete: it must never be shown as settled.
  const incomplete = inMin != null && outMin == null && date < today();
  if (action === 'manual-edit') {
    // HR's form: say exactly what is missing instead of quietly resolving the exception.
    if (incomplete) fail(400, old?.flag === 'missing_out'
      ? 'Enter the check-out time. Without it this day is still a missing check-out, so the exception stays open.'
      : 'Enter the check-out time too. A past day with a check-in but no check-out is incomplete.');
    if (old?.flag === 'missing_in' && inMin == null && status === 'present')
      fail(400, 'Enter the check-in time. This day has a punch but no check-in, so it cannot be marked Present without one.');
  }
  const ctx = await dayContext(empId, date);
  let r, part = 0;
  if (inMin != null) {
    if (outMin != null && outMin <= inMin) fail(400, 'Check-out must be after check-in');
    // The form works in minutes. A time HR left as it was keeps the recorded timestamp, seconds included,
    // so an untouched punch is never rewritten and never appears as a change in the history.
    const inAt = keepTime(date, inMin, old?.check_in), outAt = keepTime(date, outMin, old?.check_out);
    let breaks;
    if (explicitBreak) {
      if (biMin != null && boMin == null) fail(400, 'Give the break-out time too');
      if (boMin != null && boMin <= inMin) fail(400, 'Break-out must be after check-in');
      if (biMin != null && biMin <= boMin) fail(400, 'Break-in must be after break-out');
      if (outMin != null && (boMin != null && boMin >= outMin || biMin != null && biMin >= outMin)) fail(400, 'The break must end before check-out');
      breaks = boMin != null ? [{ out: keepTime(date, boMin, old?.break_out), in: keepTime(date, biMin, old?.break_in) }] : [];
    } else breaks = await breaksBetween(empId, date, inAt, outAt, s);
    r = computeRecord({ inAt, outAt, sched: ctx.sched, holiday: false, leave: false, dayOver: false, s, breaks });
    if (r.status === 'extra') r.status = 'present';
    part = ctx.leavePart;
  } else {
    if (!['absent', 'leave', 'holiday', 'present'].includes(status)) fail(400, 'Give a check-in time or a status');
    r = { check_in: null, check_out: null, status, late_min: 0, early_min: 0, worked_min: 0, overtime_min: 0 };
  }
  // Saving the form without changing anything on a settled day writes nothing and adds no history.
  if (action === 'manual-edit' && old && !old.flag && sameTimes(old, r) && old.status === r.status && (note ?? null) === (old.note ?? null))
    fail(400, 'Nothing to save: no time or status was changed.');
  const ot = overtimeFields(old, r.overtime_min, s);
  const br = [r.break_out ?? null, r.break_in ?? null, r.break_min ?? 0, r.long_break_min ?? 0, r.break_count ?? 0];
  // Only reached outside HR's form (e.g. an approved correction that gave a check-in only): the day keeps
  // its missing check-out flag, so it stays open and visible in the missing-punch reports.
  const flag = incomplete ? 'missing_out' : null;
  const row = await q1(`INSERT INTO attendance (employee_id, date, check_in, check_out, status, late_min, early_min, worked_min, overtime_min, flag, manual, note,
      leave_part, excused_min, overtime_status, overtime_ok_min, overtime_by, overtime_note, break_out, break_in, break_min, long_break_min, break_count)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$22,true,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
    ON CONFLICT (employee_id, date) DO UPDATE SET check_in=$3, check_out=$4, status=$5, late_min=$6, early_min=$7,
      worked_min=$8, overtime_min=$9, flag=$22, manual=true, note=$10, leave_part=$11, excused_min=$12,
      overtime_status=$13, overtime_ok_min=$14, overtime_by=$15, overtime_note=$16,
      break_out=$17, break_in=$18, break_min=$19, long_break_min=$20, break_count=$21 RETURNING *`,
    [empId, date, r.check_in, r.check_out, r.status, r.late_min, r.early_min, r.worked_min, r.overtime_min, note,
     part, inMin != null ? ctx.excused : 0, ot.overtime_status, ot.overtime_ok_min, ot.overtime_by, ot.overtime_note, ...br, flag]);
  const done = old?.flag && !flag ? await resolve(row.id, old.flag, user) : row;
  await audit(user, action, 'attendance', row.id, old, { ...done, correction: correctionType(old, done) });
  // The day's exceptions are settled by these verified times (a check-out still missing stays open).
  await settleCorrected(user, empId, date, { stillMissingOut: incomplete, how: action === 'correction-approved' ? 'correction_approved' : 'corrected' });
  return done;
}
// The recorded timestamp when it is the same minute HR typed, otherwise the typed time.
const keepTime = (date, min, was) => min == null ? null
  : was && local(was).date === date && local(was).min === min ? new Date(was) : toUTC(date, min);
const ms = v => v ? new Date(v).getTime() : null;
const sameTimes = (a, b) => ['check_in', 'check_out', 'break_out', 'break_in'].every(k => ms(a[k]) === ms(b[k] ?? null));
// A flagged day that was fixed or accepted: remember which problem it had and who settled it.
const resolve = (id, flag, user) => q1(`UPDATE attendance SET resolved_flag=$2, resolved_by=$3, resolved_at=now(), review_by=NULL, review_at=NULL
  WHERE id=$1 RETURNING *`, [id, flag, user.id]);
// What a manual change did, in words, for the change history (e.g. "Added check-out, changed break-in").
function correctionType(old, now) {
  const t = v => v ? new Date(v).getTime() : null, out = [];
  for (const [k, name] of [['check_in', 'check-in'], ['break_out', 'break-out'], ['break_in', 'break-in'], ['check_out', 'check-out']]) {
    const a = t(old?.[k]), b = t(now[k]);
    if (a === b) continue;
    out.push(a == null ? `added ${name}` : b == null ? `removed ${name}` : `changed ${name}`);
  }
  if (!out.length && old?.status !== now.status) out.push(`marked ${now.status.replace('_', ' ')}`);
  if (!old) out.unshift('day added by hand');
  const s = out.join(', ') || 'no change to the times';
  return s[0].toUpperCase() + s.slice(1);
}
api.post('/attendance', HR, wrap(async (req, res) => {
  const b = req.body;
  if (!b.employee_id || !isDate(b.date) || b.date > today()) fail(400, 'Choose an employee and a date that is not in the future');
  if (+b.employee_id === req.user.id) fail(403, 'You cannot change your own attendance. Ask for a correction, or ask another HR officer.');
  // A note is optional: who changed what and when is kept in the audit log either way.
  res.json(await setManual(req.user, +b.employee_id, b.date, { ...b, note: typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null }, 'manual-edit'));
}));
// Earlier screens accepted a whole day: accept each of its open exceptions that can be accepted as recorded.
// A missing check-in or check-out needs a verified time instead; nothing is accepted then.
async function acceptDay(user, id, note) {
  const a = await q1('SELECT * FROM attendance WHERE id=$1', [id]);
  if (!a || !(await canSee(user, a.employee_id)) || a.employee_id === user.id) fail(403, 'Not allowed');
  const rows = await q("SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2 AND status IN ('open', 'review')", [a.employee_id, a.date]);
  if (!rows.length) fail(400, 'This day no longer needs a decision');
  const needs = rows.find(x => KINDS[x.kind]?.needsTime);
  if (needs) fail(400, `A ${KINDS[needs.kind].label.toLowerCase()} needs a verified time. Use Correct the record instead.`);
  for (const x of rows) await acceptException(user, x, note);
  return q1('SELECT * FROM attendance WHERE id=$1', [a.id]);
}
api.post('/attendance/:id/accept', EXC_ROLES, wrap(async (req, res) => res.json(await acceptDay(req.user, req.params.id, req.body.note).catch(exceptionError))));
// Many exceptions in one step: accept as recorded, or mark under review / back to unresolved.
// Each one succeeds or fails by itself, and the answer says which. Times are never filled in for anyone:
// a missing check-in or check-out is settled only by entering the verified time.
api.post('/attendance/exceptions/bulk', EXC_ROLES, wrap(async (req, res) => {
  const { ids, action } = req.body, note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(i => Number.isInteger(i) && i > 0)) fail(400, 'Choose between 1 and 200 exceptions');
  if (!['accept', 'review', 'unreview'].includes(action)) fail(400, 'Choose what to do with the chosen exceptions');
  const results = [];
  for (const id of [...new Set(ids)]) {
    try {
      const x = await exceptionFor(req.user, id, { acting: action === 'accept' });
      if (action === 'accept') await acceptException(req.user, x, note); else await reviewException(req.user, x, action === 'review');
      results.push({ id, ok: true });
    } catch (e) { if (!e.status) throw e; results.push({ id, ok: false, error: e.message }); }
  }
  res.json({ done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
}));
api.post('/attendance/reprocess', HR, wrap(async (req, res) => {
  if (!isDate(req.body.from) || !isDate(req.body.to) || req.body.to < req.body.from) fail(400, 'Choose a valid date range');
  if (Date.parse(req.body.to) - Date.parse(req.body.from) > 62 * 864e5) fail(400, 'Recalculate at most two months at a time');
  await processRange(req.body.from, req.body.to);
  await audit(req.user, 'reprocess', 'attendance', null, null, req.body);
  res.json({ ok: true });
}));

// ---------- Corrections ----------
// Requests still waiting that this user is allowed to decide (see approvals.js for the rule).
const DOCS = '(SELECT count(*)::int FROM leave_attachments x WHERE x.leave_request_id = r.id) AS documents';
const WAITING = {
  leave: () => [`SELECT r.*, e.full_name, e.employee_no, e.department_id, d.name AS department, t.name AS leave_type, t.requires_attachment, ${DOCS} FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN departments d ON d.id = e.department_id
      WHERE r.status = 'pending' AND r.employee_id <> $1 ORDER BY r.created_at`, []],
  corrections: () => [`SELECT c.*, e.full_name, e.employee_no, e.department_id, d.name AS department FROM corrections c JOIN employees e ON e.id = c.employee_id
      LEFT JOIN departments d ON d.id = e.department_id WHERE c.status = 'pending' AND c.employee_id <> $1 ORDER BY c.created_at`, []],
  permissions: () => [`SELECT p.*, e.full_name, e.employee_no, e.department_id, d.name AS department FROM permissions p JOIN employees e ON e.id = p.employee_id
      LEFT JOIN departments d ON d.id = e.department_id WHERE p.status = 'pending' AND p.employee_id <> $1 ORDER BY p.created_at`, []],
  // Overtime from the last two months that nobody has decided yet.
  overtime: () => [`SELECT a.id, a.employee_id, a.date, a.check_in, a.check_out, a.overtime_min, a.worked_min, e.full_name, e.employee_no, e.department_id, d.name AS department
      FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
      WHERE a.overtime_status = 'pending' AND a.employee_id <> $1 AND a.date >= $2 ORDER BY a.date`, [addDays(today(), -62)]],
};
async function waitingFor(user, kind) {
  const [sql, extra] = WAITING[kind]();
  const rows = await q(sql, [user.id, ...extra]);
  const may = new Map(), out = [];
  for (const r of rows) {
    if (!may.has(r.employee_id)) may.set(r.employee_id, await canDecide(user, r.employee_id));
    if (may.get(r.employee_id)) out.push(r);
  }
  return out;
}
const waitingCount = async user => { let n = 0; for (const kind of Object.keys(WAITING)) n += (await waitingFor(user, kind)).length; return n; };
// The people who will decide, by name, so the employee is never left guessing.
const approverName = x => x.standing_in_for ? `${x.full_name} (standing in for ${x.standing_in_for})` : x.full_name;
api.get('/approvers', wrap(async (req, res) => {
  const id = +req.query.employee_id || req.user.id;
  if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
  const a = await approversOf(id);
  res.json({ via: a.via, names: a.list.map(approverName) });
}));
api.post('/corrections', wrap(async (req, res) => {
  const b = req.body, s = await getSettings();
  if (!req.user.track_attendance) fail(400, 'Attendance is not recorded for this account');
  if (!isDate(b.date) || b.date > today()) fail(400, 'Choose a date that is not in the future');
  if (b.date < addDays(today(), -(+s.correction_window_days + 2))) fail(400, `Corrections are accepted only within ${s.correction_window_days} working days`);
  if (hhmmToMin(b.requested_in) == null && hhmmToMin(b.requested_out) == null) fail(400, 'Give the correct check-in or check-out time');
  if (!b.reason?.trim()) fail(400, 'A reason is required');
  if (await q1("SELECT 1 FROM corrections WHERE employee_id=$1 AND date=$2 AND status='pending'", [req.user.id, b.date]))
    fail(400, 'A correction for this day is already waiting for a decision');
  const approvers = (await approversOf(req.user.id)).list;
  if (!approvers.length) fail(400, NO_APPROVER);
  const r = await q1('INSERT INTO corrections (employee_id, date, requested_in, requested_out, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [req.user.id, b.date, b.requested_in || null, b.requested_out || null, b.reason.trim()]);
  for (const a of approvers) await notify(a.id, 'Attendance correction to review', `${req.user.full_name}, ${b.date}: ${b.reason.trim()}`, { link: '/approvals' });
  res.json({ ...r, waiting_for: approvers.map(a => a.full_name) });
}));
api.get('/corrections', wrap(async (req, res) => {
  if (req.query.scope === 'pending') return res.json(await waitingFor(req.user, 'corrections'));
  res.json(await q(`SELECT c.*, e.full_name, d.name AS department, x.full_name AS decided_by_name FROM corrections c
    JOIN employees e ON e.id = c.employee_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees x ON x.id = c.decided_by
    WHERE c.employee_id = $1 ORDER BY c.created_at DESC LIMIT 200`, [req.user.id]));
}));
// Each kind of request is decided by one function, used by its own route and by the bulk route
// (POST /approvals/bulk), so every item of a bulk action passes exactly the same checks.
async function decideCorrection(user, id, body) {
  const c = await q1("SELECT * FROM corrections WHERE id=$1 AND status='pending'", [id]);
  if (!c || !(await canDecide(user, c.employee_id))) fail(403, 'This request is not yours to decide');
  if (!body.approve && !body.note?.trim()) fail(400, 'Give the employee a reason for rejecting');
  if (body.approve) {
    const a = await q1('SELECT * FROM attendance WHERE employee_id=$1 AND date=$2', [c.employee_id, c.date]);
    const fmt = t => { if (!t) return null; const m = local(t).min; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    await setManual(user, c.employee_id, c.date, {
      check_in: c.requested_in || fmt(a?.check_in), check_out: c.requested_out || fmt(a?.check_out),
      note: 'Correction: ' + c.reason }, 'correction-approved');
  }
  await q('UPDATE corrections SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1',
    [c.id, body.approve ? 'approved' : 'rejected', user.id, body.note || null]);
  await audit(user, body.approve ? 'approve' : 'reject', 'correction', c.id, c, body);
  await notify(c.employee_id, `Correction ${body.approve ? 'approved' : 'rejected'} by ${user.full_name}`,
    `${c.date}${body.note ? ': ' + body.note : ''}`, { link: '/attendance' });
  return { ok: true };
}
api.post('/corrections/:id/decide', NOT_IT, wrap(async (req, res) => res.json(await decideCorrection(req.user, req.params.id, req.body))));

// ---------- Leave ----------
api.get('/leave/balances', wrap(async (req, res) => {
  const id = +req.query.employee_id || req.user.id;
  if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
  const year = +req.query.year || +today().slice(0, 4);
  const out = [];
  for (const t of await q('SELECT * FROM leave_types WHERE active ORDER BY id')) {
    const b = await getBalance(id, t, year);
    const p = await q1(`SELECT COALESCE(sum(days),0) AS n FROM leave_requests WHERE employee_id=$1 AND leave_type_id=$2
                        AND status='pending' AND EXTRACT(year FROM start_date) = $3`, [id, t.id, year]);
    out.push({ leave_type_id: t.id, name: t.name, paid: t.paid, entitled: b.entitled, used: b.used, pending: p.n, remaining: b.entitled - b.used - p.n });
  }
  res.json(out);
}));
api.put('/leave/balances', HR, wrap(async (req, res) => {
  const b = req.body;
  if (!(+b.entitled >= 0)) fail(400, 'Entitled days must be a number');
  const t = await q1('SELECT * FROM leave_types WHERE id=$1', [b.leave_type_id]);
  if (!t) fail(404, 'Leave type not found');
  const old = await getBalance(b.employee_id, t, +b.year);
  await q('UPDATE leave_balances SET entitled=$4 WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3', [b.employee_id, t.id, +b.year, +b.entitled]);
  await audit(req.user, 'update', 'leave-balance', b.employee_id, old, b);
  res.json({ ok: true });
}));
// Approving or rejecting, in one place: used when an approver decides and when HR records leave for someone.
async function settleLeave(user, r, approve, note) {
  await q('UPDATE leave_requests SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1',
    [r.id, approve ? 'approved' : 'rejected', user.id, note || null]);
  if (approve) {
    await q('UPDATE leave_balances SET used = used + $4 WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3',
      [r.employee_id, r.leave_type_id, +r.start_date.slice(0, 4), r.days]);
    await processRange(r.start_date, r.end_date, [r.employee_id]);
  }
  await audit(user, approve ? 'approve' : 'reject', 'leave-request', r.id, r, { approve, note });
  // Tell the employee where their balance now stands, so they never have to ask HR.
  const t = await q1('SELECT * FROM leave_types WHERE id=$1', [r.leave_type_id]);
  const bal = await getBalance(r.employee_id, t, +r.start_date.slice(0, 4));
  await notify(r.employee_id, `${t.name} leave ${approve ? 'approved' : 'rejected'} by ${user.full_name}`,
    `${r.half ? `${r.start_date}, ${r.half === 'am' ? 'morning' : 'afternoon'} only` : `${r.start_date} to ${r.end_date}`} (${plural(r.days, 'day')})${note ? '. ' + note : ''}. ` +
    `You have taken ${plural(bal.used, 'day')} of ${t.name.toLowerCase()} leave this year and have ${plural(bal.entitled - bal.used, 'day')} left.`, { link: '/leave' });
}
api.post('/leave/requests', wrap(async (req, res) => {
  const b = req.body, s = await getSettings();
  const empId = isHr(req.user) && b.employee_id ? +b.employee_id : req.user.id;
  // HR writing down leave for someone else records a decision already made, so it is approved at once.
  const recorded = empId !== req.user.id;
  const emp = await q1('SELECT id, full_name, active, track_attendance, employment_status, probation_end FROM employees WHERE id=$1', [empId]);
  if (!emp?.active) fail(400, 'This person no longer works here');
  if (!emp.track_attendance) fail(400, 'Attendance and leave are not recorded for this account');
  if (!isDate(b.start_date) || !isDate(b.end_date) || b.end_date < b.start_date) fail(400, 'Choose a valid start and end date');
  if (b.start_date.slice(0, 4) !== b.end_date.slice(0, 4)) fail(400, 'Leave that runs into the next year needs two requests, one for each year, because each year has its own balance');
  const half = b.half || null;
  if (half && !['am', 'pm'].includes(half)) fail(400, 'Choose the morning or the afternoon');
  if (half && b.start_date !== b.end_date) fail(400, 'Half a day of leave is for one day only');
  const t = await q1('SELECT * FROM leave_types WHERE id=$1 AND active', [b.leave_type_id]);
  if (!t) fail(400, 'Choose a leave type');
  if (t.is_annual && emp.employment_status === 'probation' && s.annual_leave_during_probation !== 'true' && !recorded)
    fail(400, `Annual leave opens when your probation is confirmed${emp.probation_end ? ` (it ends on ${emp.probation_end})` : ''}. Other kinds of leave, such as sick leave, are available now.`);
  const approvers = recorded ? [] : (await approversOf(empId)).list;
  if (!recorded && !approvers.length) fail(400, NO_APPROVER);
  if (await q1(`SELECT 1 FROM leave_requests WHERE employee_id=$1 AND status IN ('pending','approved')
                AND start_date <= $3 AND end_date >= $2`, [empId, b.start_date, b.end_date]))
    fail(400, 'These dates overlap another leave request');
  const days = await countLeaveDays(empId, b.start_date, b.end_date, t.calendar_days, half);
  if (!days) fail(400, 'There are no working days in this range');
  const year = +b.start_date.slice(0, 4);
  const bal = await getBalance(empId, t, year);
  const pending = (await q1(`SELECT COALESCE(sum(days),0) AS n FROM leave_requests WHERE employee_id=$1 AND leave_type_id=$2
                             AND status='pending' AND EXTRACT(year FROM start_date) = $3`, [empId, t.id, year])).n;
  const remaining = bal.entitled - bal.used - pending;
  if (days > remaining) fail(400, `Not enough ${t.name} leave: ${days} days requested, ${remaining} remaining`);
  const r = await q1('INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, reason, half) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [empId, t.id, b.start_date, b.end_date, days, b.reason?.trim() || null, half]);
  if (recorded) {
    await settleLeave(req.user, r, true, 'Recorded by HR');
    return res.json({ id: r.id, days, status: 'approved', waiting_for: [], needs_document: false });
  }
  for (const a of approvers) await notify(a.id, 'Leave request to review',
    `${emp.full_name}: ${t.name}, ${half ? `${b.start_date}, ${half === 'am' ? 'morning' : 'afternoon'} only` : `${b.start_date} to ${b.end_date}`} (${plural(days, 'day')}). ` +
    `Already taken this year: ${plural(bal.used, 'day')}. Left if approved: ${plural(remaining - days, 'day')} of ${bal.entitled}.`, { link: '/approvals' });
  // Sick and maternity leave need a document (a medical certificate) before they can be approved.
  res.json({ id: r.id, days, status: 'pending', waiting_for: approvers.map(a => a.full_name), needs_document: t.requires_attachment });
}));
api.get('/leave/requests', wrap(async (req, res) => {
  // One person's whole leave history (for HR and their supervisor).
  if (req.query.employee_id) {
    const id = +req.query.employee_id;
    if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
    return res.json(await q(`SELECT r.*, t.name AS leave_type, t.requires_attachment, ${DOCS}, x.full_name AS decided_by_name FROM leave_requests r
      JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN employees x ON x.id = r.decided_by
      WHERE r.employee_id=$1 ORDER BY r.start_date DESC LIMIT 300`, [id]));
  }
  const scope = req.query.scope || 'mine';
  // What this user must decide, each with what the approver needs to know: the balance, and who else is away then.
  if (scope === 'pending') {
    const rows = await waitingFor(req.user, 'leave');
    for (const r of rows) {
      const t = await q1('SELECT * FROM leave_types WHERE id=$1', [r.leave_type_id]);
      const bal = await getBalance(r.employee_id, t, +r.start_date.slice(0, 4));
      r.balance = { entitled: bal.entitled, used: bal.used, left_after: bal.entitled - bal.used - r.days };
      r.also_away = (await q(`SELECT e.full_name FROM leave_requests x JOIN employees e ON e.id = x.employee_id
        WHERE x.status = 'approved' AND x.employee_id <> $1 AND e.department_id IS NOT DISTINCT FROM $2
          AND x.start_date <= $4 AND x.end_date >= $3 ORDER BY e.full_name`, [r.employee_id, r.department_id, r.start_date, r.end_date])).map(x => x.full_name);
      r.waiting_days = Math.max(0, daysBetween(local(r.created_at).date, today()));
    }
    return res.json(rows);
  }
  const depts = scope === 'mine' ? null : await visibleDepartments(req.user);
  if (scope !== 'mine' && req.user.role === 'employee') fail(403, 'Not allowed');
  const where = scope === 'mine' ? 'r.employee_id = $2 AND $1::int[] IS NULL'
    : `($1::int[] IS NULL OR e.department_id = ANY($1)) ${scope === 'pending' ? "AND r.status = 'pending' AND r.employee_id <> $2" : 'AND $2 = $2'}`;
  res.json(await q(`SELECT r.*, e.full_name, d.name AS department, t.name AS leave_type, t.requires_attachment, ${DOCS}, x.full_name AS decided_by_name
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id
    LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees x ON x.id = r.decided_by
    WHERE ${where} ORDER BY r.created_at DESC LIMIT 300`, [depts, req.user.id]));
}));
async function decideLeave(user, id, body) {
  const r = await q1("SELECT * FROM leave_requests WHERE id=$1 AND status='pending'", [id]);
  if (!r || !(await canDecide(user, r.employee_id))) fail(403, 'This request is not yours to decide');
  const approve = !!body.approve, note = body.note?.trim() || null;
  if (!approve && !note) fail(400, 'Give the employee a reason for rejecting');
  if (approve) {
    const t = await q1('SELECT name, requires_attachment FROM leave_types WHERE id=$1', [r.leave_type_id]);
    const docs = (await q1('SELECT count(*)::int AS n FROM leave_attachments WHERE leave_request_id=$1', [r.id])).n;
    if (t.requires_attachment && !docs) {
      // HR may approve without the file when the paper was shown to them, and must say so.
      const waived = isHr(user) && typeof body.document_waived === 'string' ? body.document_waived.trim() : '';
      if (!waived) fail(400, `${t.name} leave needs a document (for example a medical certificate) and none is attached yet. Ask the employee to add it to the request.${isHr(user) ? ' If you have seen the paper yourself, approve with a note saying so.' : ''}`);
      await q('UPDATE leave_requests SET document_waived=$2 WHERE id=$1', [r.id, waived]);
    }
  }
  await settleLeave(user, r, approve, note);
  return { ok: true };
}
api.post('/leave/requests/:id/decide', NOT_IT, wrap(async (req, res) => res.json(await decideLeave(req.user, req.params.id, req.body))));
api.post('/leave/requests/:id/cancel', wrap(async (req, res) => {
  const r = await q1('SELECT * FROM leave_requests WHERE id=$1', [req.params.id]);
  if (!r) fail(404, 'Not found');
  const own = r.employee_id === req.user.id && r.status === 'pending';
  if (!own && !(isHr(req.user) && ['pending', 'approved'].includes(r.status))) fail(403, 'Only a pending request can be cancelled');
  await q("UPDATE leave_requests SET status='cancelled' WHERE id=$1", [r.id]);
  if (r.status === 'approved') {
    await q('UPDATE leave_balances SET used = used - $4 WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3',
      [r.employee_id, r.leave_type_id, +r.start_date.slice(0, 4), r.days]);
    await processRange(r.start_date, r.end_date, [r.employee_id]);
  }
  await audit(req.user, 'cancel', 'leave-request', r.id, r);
  res.json({ ok: true });
}));
api.get('/leave/calendar', allow('supervisor', 'hr', 'it_admin', 'admin', 'management'), wrap(async (req, res) => {
  const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : today().slice(0, 7);
  const depts = await visibleDepartments(req.user);
  res.json(await q(`SELECT r.id, r.start_date, r.end_date, r.status, e.full_name, d.name AS department, t.name AS leave_type
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id
    LEFT JOIN departments d ON d.id = e.department_id
    WHERE r.status IN ('approved','pending') AND r.start_date <= ($2::text || '-01')::date + interval '1 month' - interval '1 day'
      AND r.end_date >= ($2::text || '-01')::date AND ($1::int[] IS NULL OR e.department_id = ANY($1))
    ORDER BY r.start_date`, [depts, m]));
}));

// ---------- Dashboards and reports ----------
api.get('/dashboard/me', wrap(async (req, res) => {
  const t = today();
  res.json({
    date: t,
    today: await processDay(req.user.id, t),
    schedule: await scheduleFor(req.user.id, t),
    month: await q1(`SELECT count(*) FILTER (WHERE status IN ('present','late','half_day','extra'))::int AS worked,
        count(*) FILTER (WHERE status IN ('late','half_day'))::int AS late, count(*) FILTER (WHERE status='absent')::int AS absent,
        count(*) FILTER (WHERE status='leave')::int AS leave, COALESCE(sum(worked_min),0)::int AS worked_min
      FROM attendance WHERE employee_id=$1 AND date >= $2 AND date <= $3`, [req.user.id, t.slice(0, 8) + '01', t]),
    unread: (await q1('SELECT count(*)::int AS n FROM notifications WHERE employee_id=$1 AND read_at IS NULL', [req.user.id])).n,
    approvers: await approversOf(req.user.id).then(a => ({ via: a.via, names: a.list.map(approverName) })),
    place: await q1(`SELECT d.name AS department, b.name AS office, s.full_name AS supervisor FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN branches b ON b.id = d.branch_id LEFT JOIN employees s ON s.id = d.supervisor_id AND s.id <> e.id WHERE e.id=$1`, [req.user.id]),
    employment: await q1(`SELECT employment_status, hire_date, probation_end, confirmed_on,
        CASE WHEN employment_status = 'probation' AND probation_end IS NOT NULL THEN probation_end - $2::date END AS probation_days_left
      FROM employees WHERE id=$1`, [req.user.id, t]),
  });
}));
async function monthlyRows(user, query) {
  const depts = await visibleDepartments(user);
  const to = isDate(query.to) ? query.to : today();
  const from = isDate(query.from) ? query.from : to.slice(0, 8) + '01';
  const rows = await q(`SELECT e.employee_no, e.full_name, d.name AS department,
      count(a.id) FILTER (WHERE a.status IN ('present','late','half_day','extra'))::int AS days_worked,
      count(a.id) FILTER (WHERE a.status = 'late')::int AS late_days,
      count(a.id) FILTER (WHERE a.status = 'half_day')::int AS half_days,
      COALESCE(sum(CASE WHEN a.status = 'absent' THEN 1 - a.leave_part ELSE 0 END), 0) AS absent_days,
      COALESCE(sum(CASE WHEN a.status = 'leave' THEN 1 ELSE a.leave_part END), 0) AS leave_days,
      COALESCE(sum(a.late_min),0)::int AS late_min, COALESCE(sum(a.early_min),0)::int AS early_min,
      count(*) FILTER (WHERE a.long_break_min > 0)::int AS long_breaks, COALESCE(sum(a.long_break_min),0)::int AS long_break_min,
      COALESCE(sum(a.worked_min),0)::int AS worked_min, COALESCE(sum(a.overtime_min),0)::int AS overtime_min,
      count(a.id) FILTER (WHERE a.flag IS NOT NULL)::int AS open_exceptions
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN attendance a ON a.employee_id = e.id AND a.date BETWEEN $2 AND $3
    WHERE e.active AND e.track_attendance AND ($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($4::int IS NULL OR e.department_id = $4)
    GROUP BY e.id, d.name ORDER BY d.name NULLS LAST, e.full_name`, [depts, from, to, +query.department_id || null]);
  const unpaid = await q(`SELECT e.employee_no, COALESCE(sum(r.days),0) AS n FROM leave_requests r JOIN employees e ON e.id = r.employee_id
    JOIN leave_types t ON t.id = r.leave_type_id WHERE r.status='approved' AND NOT t.paid AND r.start_date BETWEEN $1 AND $2
    GROUP BY e.employee_no`, [from, to]);
  const u = Object.fromEntries(unpaid.map(r => [r.employee_no, r.n]));
  return { from, to, rows: rows.map(r => ({ ...r, unpaid_leave_days: u[r.employee_no] || 0 })) };
}
const REPORT = allow('supervisor', 'hr', 'it_admin', 'admin', 'management');
api.get('/reports/monthly', REPORT, wrap(async (req, res) => res.json(await monthlyRows(req.user, req.query))));
// ---------- Monthly activity: each person's month, day by day (Reports > Monthly activity) ----------
// Same permission as the other reports; supervisors see only their own departments.
const STATUS_TEXT = { all: 'all employees', late: 'employees late at least once', absent: 'employees absent at least once', leave: 'employees on leave at least once',
  missing: 'employees with a missing check-in or check-out', incomplete: 'employees with incomplete attendance', corrected: 'employees with days corrected by HR',
  breaks: 'employees with long or unfinished breaks', attention: 'employees needing review' };
async function monthQuery(req) {
  const qy = { ...req.query };
  if (qy.month != null && !isMonth(qy.month)) fail(400, 'Choose a month, for example 2026-12');
  if (qy.status && !STATUS_FILTERS.includes(qy.status)) fail(400, 'Unknown status filter');
  const depts = await visibleDepartments(req.user);
  return { qy, depts };
}
async function filtersText(r, qy, depts) {
  // One person's report names the person; a list names the department and which employees it holds.
  const one = +qy.employee_id && r.people[0]?.employee;
  if (one) return `${monthTitle(r.month)}, individual report for ${one.full_name.replace(/\s+/g, ' ')} (ID ${one.employee_no})`;
  const dept = +qy.department_id ? (await q1('SELECT name FROM departments WHERE id=$1', [+qy.department_id]))?.name : null;
  // A supervisor's "all" is only the departments they look after: say which.
  const mine = !dept && depts ? (await q('SELECT name FROM departments WHERE id = ANY($1) ORDER BY name', [depts])).map(d => d.name) : null;
  return [monthTitle(r.month), dept ? `department ${dept}` : mine ? `${mine.length === 1 ? 'department' : 'departments'} ${mine.join(', ') || 'none'}` : 'all departments', STATUS_TEXT[r.status],
    qy.search?.trim() ? `name or ID containing "${qy.search.trim()}"` : null].filter(Boolean).join(', ');
}
const runMonth = (depts, qy, opts) => monthReport(depts, qy, opts);   // no departments to see = nobody listed
api.get('/reports/month', REPORT, wrap(async (req, res) => {
  const { qy, depts } = await monthQuery(req);
  res.json(await runMonth(depts, qy));
}));
api.get('/reports/month/:id', REPORT, wrap(async (req, res) => {
  if (!(await canSee(req.user, req.params.id))) fail(403, 'Not allowed');
  const { qy, depts } = await monthQuery(req);
  const r = await runMonth(depts, { month: qy.month, employee_id: req.params.id }, { withDays: true });
  if (!r.people.length) fail(404, 'No attendance is recorded for this person in this month');
  const { people, ...head } = r;
  res.json({ ...head, ...people[0] });
}));
// Excel: the filtered summary plus every day of every person in it (one person with employee_id).
api.get('/reports/month.xlsx', REPORT, wrap(async (req, res) => {
  const { qy, depts } = await monthQuery(req);
  if (+qy.employee_id && !(await canSee(req.user, +qy.employee_id))) fail(403, 'Not allowed');
  const r = await runMonth(depts, qy, { withDays: true }), filters = await filtersText(r, qy, depts);
  const wb = await monthWorkbook(r, filters);
  await audit(req.user, 'export', 'report', null, null, { report: 'monthly-activity', format: 'xlsx', month: r.month, filters, people: r.people.length });
  const who = +qy.employee_id && r.people[0] ? '_' + r.people[0].employee.employee_no.replace(/[^\w-]/g, '') : '';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="attendance_activity_${r.month}${who}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));
// PDF: one person's month (employee_id) or the summary of everyone in the selection.
api.get('/reports/month.pdf', REPORT, wrap(async (req, res) => {
  const { qy, depts } = await monthQuery(req);
  const one = +qy.employee_id;
  if (one && !(await canSee(req.user, one))) fail(403, 'Not allowed');
  const r = await runMonth(depts, qy, { withDays: !!one }), filters = await filtersText(r, qy, depts);
  if (one && !r.people.length) fail(404, 'No attendance is recorded for this person in this month');
  const doc = one ? personPdf(r.people[0], r) : summaryPdf(r, filters);
  await audit(req.user, 'export', 'report', null, null, { report: 'monthly-activity', format: 'pdf', month: r.month, filters, people: r.people.length });
  const who = one ? '_' + r.people[0].employee.employee_no.replace(/[^\w-]/g, '') : '';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="attendance_activity_${r.month}${who}.pdf"`);
  doc.pipe(res); doc.end();
}));

api.get('/reports/monthly.xlsx', REPORT, wrap(async (req, res) => {
  const { from, to, rows } = await monthlyRows(req.user, req.query);
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Attendance');
  const hours = m => Math.round(m / 6) / 10;
  ws.columns = [
    ['Employee ID', 'employee_no', 14], ['Name', 'full_name', 28], ['Department', 'department', 22],
    ['Days worked', 'days_worked', 12], ['Late days', 'late_days', 10], ['Half days', 'half_days', 10],
    ['Absent days', 'absent_days', 12], ['Leave days', 'leave_days', 11], ['Unpaid leave days', 'unpaid_leave_days', 16],
    ['Late minutes', 'late_min', 13], ['Early-leave minutes', 'early_min', 18], ['Long breaks', 'long_breaks', 12], ['Minutes over break', 'long_break_min', 17], ['Hours worked', 'worked_h', 13], ['Overtime hours', 'overtime_h', 14],
  ].map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow({ ...r, worked_h: hours(r.worked_min), overtime_h: hours(r.overtime_min) });
  ws.addRow([]); ws.addRow([`Period: ${from} to ${to}`]);
  await audit(req.user, 'export', 'report', null, null, { from, to });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="attendance_${from}_${to}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));

// Leave taken and left, per person and leave type, for one year.
async function leaveRows(user, query) {
  const depts = await visibleDepartments(user);
  const year = +query.year >= 2000 && +query.year <= 2100 ? +query.year : +today().slice(0, 4);
  const types = await q('SELECT * FROM leave_types WHERE active ORDER BY id');
  const people = await q(`SELECT e.id, e.employee_no, e.full_name, e.employment_status, d.name AS department FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    WHERE e.active AND e.track_attendance AND ($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($2::int IS NULL OR e.department_id = $2)
    ORDER BY d.name NULLS LAST, e.full_name`, [depts, +query.department_id || null]);
  for (const p of people) {
    p.leave = {};
    for (const t of types) { const b = await getBalance(p.id, t, year); p.leave[t.id] = { entitled: b.entitled, used: b.used, remaining: b.entitled - b.used }; }
  }
  return { year, types: types.map(t => ({ id: t.id, name: t.name, is_annual: t.is_annual })), rows: people };
}
api.get('/reports/leave', REPORT, wrap(async (req, res) => res.json(await leaveRows(req.user, req.query))));
api.get('/reports/leave.xlsx', REPORT, wrap(async (req, res) => {
  const { year, types, rows } = await leaveRows(req.user, req.query);
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(`Leave ${year}`);
  ws.addRow(['Employee ID', 'Name', 'Department', ...types.flatMap(t => [`${t.name} entitled`, `${t.name} taken`, `${t.name} left`])]).font = { bold: true };
  for (const r of rows) ws.addRow([r.employee_no, r.full_name, r.department, ...types.flatMap(t => [r.leave[t.id].entitled, r.leave[t.id].used, r.leave[t.id].remaining])]);
  ws.columns.forEach((c, i) => { c.width = i === 1 ? 28 : i === 2 ? 22 : 14; });
  await audit(req.user, 'export', 'leave-report', null, null, { year });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="leave_${year}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));

// ---------- Team dashboard: everything a manager needs at a glance, for one period ----------
// Statuses are grouped the same way everywhere: arrived = present, late, half day or an extra day.
const ARRIVED = "('present','late','half_day','extra')", LATE = "('late','half_day')";
const COUNTS = `count(*) FILTER (WHERE a.status IN ('present','extra'))::int AS present,
  count(*) FILTER (WHERE a.status IN ${LATE})::int AS late, count(*) FILTER (WHERE a.status = 'leave')::int AS leave,
  count(*) FILTER (WHERE a.status = 'absent')::int AS absent, count(*) FILTER (WHERE a.status = 'not_in')::int AS not_in,
  count(*) FILTER (WHERE a.status = 'no_data')::int AS waiting`;
api.get('/dashboard/team', REPORT, wrap(async (req, res) => {
  const depts = await visibleDepartments(req.user);
  const days = [7, 30, 90].includes(+req.query.days) ? +req.query.days : 30;
  const to = today(), from = addDays(to, -(days - 1)), s = await getSettings();
  const dept = +req.query.department_id || null;
  // Only people who still work here (active) are shown or counted anywhere on the dashboard, past days
  // included, so its figures always match its lists. Former staff stay in reports and on their own page.
  const scope = `e.track_attendance AND e.active AND ($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($2::int IS NULL OR e.department_id = $2)`;
  const p = [depts, dept];

  const trend = await q(`SELECT a.date, ${COUNTS} FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE ${scope} AND a.date BETWEEN $3 AND $4 AND a.status <> 'holiday' GROUP BY a.date ORDER BY a.date`, [...p, from, to]);
  const day = async date => (await q1(`SELECT ${COUNTS} FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE ${scope} AND a.date = $3`, [...p, date]));
  // Compare with the last earlier day that had anyone scheduled.
  const prevDate = (await q1(`SELECT max(a.date) AS d FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE ${scope} AND a.date < $3 AND a.status <> 'holiday'`, [...p, to]))?.d;
  // Staff: people who still work here. Someone marked as left is not shown, even on their last day.
  // The headline count and the department table use the same rule.
  const STAFF = alias => `${alias}.track_attendance AND ${alias}.active`;
  const employees = (await q1(`SELECT count(*)::int AS n FROM employees e WHERE ${scope}`, p)).n;

  // Arrival times over the period, in 5-minute steps (East Africa Time).
  const arrivals = await q(`SELECT (EXTRACT(hour FROM a.check_in AT TIME ZONE 'Africa/Addis_Ababa') * 60
      + floor(EXTRACT(minute FROM a.check_in AT TIME ZONE 'Africa/Addis_Ababa') / 5) * 5)::int AS min, count(*)::int AS n
    FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE ${scope} AND a.date BETWEEN $3 AND $4 AND a.check_in IS NOT NULL AND a.status IN ${ARRIVED}
    GROUP BY 1 ORDER BY 1`, [...p, from, to]);
  // Today's hours of the first shift (header and the day time line); another day of it when today is off.
  const shift = await q1(`SELECT start_min, end_min, break_start, break_end FROM shift_days
    ORDER BY shift_id, (weekday = $1) DESC, weekday LIMIT 1`, [weekdayOf(to)]);
  const start = shift?.start_min ?? 525;

  const departments = await q(`SELECT d.id, COALESCE(d.name, 'No department') AS name,
      (SELECT count(*)::int FROM employees x WHERE ${STAFF('x')} AND x.department_id IS NOT DISTINCT FROM d.id) AS people, ${COUNTS}
    FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
    WHERE ${scope} AND a.date BETWEEN $3 AND $4 GROUP BY d.id, d.name ORDER BY d.name NULLS LAST`, [...p, from, to]);
  const lateLeaders = await q(`SELECT e.id, e.full_name, d.name AS department, count(*)::int AS times, COALESCE(sum(a.late_min), 0)::int AS minutes
    FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
    WHERE ${scope} AND e.active AND a.date BETWEEN $3 AND $4 AND a.status IN ${LATE}
    GROUP BY e.id, d.name ORDER BY times DESC, minutes DESC LIMIT 5`, [...p, from, to]);
  // Latest check-ins: each person once, at their most recent punch in the last two days (the dashboard searches and sorts them).
  const recent = await q(`SELECT * FROM (SELECT DISTINCT ON (e.id) pu.id, pu.punched_at, e.id AS employee_id, e.full_name, e.employee_no, d.name AS department, a.status
    FROM punches pu JOIN employees e ON e.id = pu.employee_id LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = $3
    WHERE ${scope} AND pu.punched_at >= now() - interval '2 days' ORDER BY e.id, pu.punched_at DESC) x ORDER BY punched_at DESC LIMIT 300`, [...p, to]);

  // Everyone's day today, for the table at the top of the dashboard. Only what the page shows is sent (no punch
  // source, no "set by HR" mark): on a slow mobile line every field counts.
  const todayRows = await q(`SELECT e.id AS employee_id, e.employee_no, e.full_name, d.name AS department,
      a.id, a.check_in, a.check_out, a.break_out, a.break_in, a.long_break_min, a.worked_min, a.late_min, COALESCE(a.status, 'off') AS status, a.flag
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = $3
    WHERE ${scope} AND ${STAFF('e')} ORDER BY e.full_name`, [...p, to]);

  // Attendance rate (arrived / expected) for two periods side by side. Extra days are not expected, so they are left out.
  const rateOf = async (a, b) => ({ from: a, to: b, ...(await q1(`SELECT count(*) FILTER (WHERE a.status IN ('present','late','half_day'))::int AS arrived,
      count(*) FILTER (WHERE a.status IN ('present','late','half_day','absent'))::int AS expected
    FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE ${scope} AND a.date BETWEEN $3 AND $4`, [...p, a, b])) });
  const monthStart = to.slice(0, 8) + '01', lastMonthStart = addMonths(monthStart, -1);
  const compare = {
    week: await rateOf(addDays(to, -6), to), prev_week: await rateOf(addDays(to, -13), addDays(to, -7)),
    month: await rateOf(monthStart, to), prev_month: await rateOf(lastMonthStart, addDays(lastMonthStart, daysBetween(monthStart, to))),
  };

  const n = async (sql, extra = []) => (await q1(sql, [...p, ...extra])).n;
  // The same 60-day window as the Exceptions page, so the numbers match what HR finds there.
  // Exceptions that are unresolved or under review (attendance_exceptions); held ones wait for reader data.
  const flagged = kind => n(`SELECT count(*)::int AS n FROM attendance_exceptions a JOIN employees e ON e.id = a.employee_id
      WHERE ${scope} AND a.date >= $3 AND a.status IN ('open', 'review') ${kind ? 'AND a.kind = $4' : ''}`, kind ? [addDays(to, -60), kind] : [addDays(to, -60)]);
  const waiting = {}; for (const kind of Object.keys(WAITING)) waiting[kind] = (await waitingFor(req.user, kind)).length;
  const watch = {
    exceptions: await flagged(null), missing_in: await flagged('missing_in'), missing_out: await flagged('missing_out'),
    corrections: waiting.corrections, requests: waiting.leave + waiting.permissions + waiting.overtime,
    probation_due: await n(`SELECT count(*)::int AS n FROM employees e WHERE ${scope} AND e.active
      AND e.employment_status = 'probation' AND e.probation_end <= $3`, [addDays(to, +s.probation_alert_days)]),
    absent_streak: await n(`SELECT count(*)::int AS n FROM employees e WHERE ${scope} AND e.active AND ${ABSENT_STREAK('e')} >= $3`, [+s.absence_alert_days || 9999]),
    approvals: waiting.leave + waiting.permissions + waiting.overtime + waiting.corrections,
  };
  // A reader is a problem when it is not connected, or when fetching its punches is failing.
  const devices = isHr(req.user) || isTech(req.user) || req.user.role === 'management'
    ? (await devicesHealth()).map(d => ({ id: d.id, name: d.name, last_sync_at: d.last_sync_at, last_punch_at: d.last_punch_at, online: d.online, state: d.state, state_text: d.state_text, punches_today: d.punches_today,
        problem: d.state === 'offline' ? d.state_text : d.last_pull_error ? 'Fetching punches is failing' : null }))
    : [];
  watch.devices = devices.filter(x => x.problem).length;
  // Status board: each person's status on the last 14 days, so HR sees patterns at a glance (colour per status).
  const boardFrom = addDays(to, -13);
  // It is the biggest part of the answer (people x 14 days), so each square carries only what its tooltip shows,
  // and empty values (no time, 0 minutes late, no flag) are left out.
  const board = (await q(`SELECT a.employee_id, a.date, a.status, a.flag, a.late_min, a.check_in, a.check_out, a.break_out, a.break_in
    FROM attendance a JOIN employees e ON e.id = a.employee_id
    WHERE ${scope} AND ${STAFF('e')} AND a.date BETWEEN $4 AND $3`, [...p, to, boardFrom]))
    .map(b => Object.fromEntries(Object.entries(b).filter(([, v]) => v != null && v !== 0)));
  const coverage = await readerCoverage();
  res.json({ from, to, days, employees, today: await day(to), coverage, board_from: boardFrom, board,
    shift: { start_min: start, end_min: shift?.end_min ?? 1050, break_start: shift?.break_start ?? null, break_end: shift?.break_end ?? null }, previous: prevDate ? { date: prevDate, ...(await day(prevDate)) } : null,
    trend, arrivals, shift_start: start, grace_min: +s.grace_min, departments, late_leaders: lateLeaders, recent, watch, devices, today_rows: todayRows, compare });
}));

// One week, one row per person: the grid supervisors scan for patterns.
api.get('/attendance/week', allow('supervisor', 'hr', 'it_admin', 'admin', 'management'), wrap(async (req, res) => {
  const depts = await visibleDepartments(req.user);
  let start = isDate(req.query.start) ? req.query.start : today();
  while (new Date(start + 'T00:00:00Z').getUTCDay() !== 1) start = addDays(start, -1);   // back to Monday
  const end = addDays(start, 6);
  const people = await q(`SELECT e.id, e.full_name, e.employee_no, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    WHERE e.active AND e.track_attendance AND ($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($2::int IS NULL OR e.department_id = $2)
    ORDER BY d.name NULLS LAST, e.full_name`, [depts, +req.query.department_id || null]);
  const rows = await q(`SELECT employee_id, date, status, worked_min, late_min, long_break_min, flag, manual, check_in, break_out, break_in, check_out FROM attendance
    WHERE date BETWEEN $1 AND $2 AND employee_id = ANY($3)`, [start, end, people.map(x => x.id)]);
  const byPerson = {};
  for (const r of rows) (byPerson[r.employee_id] ||= {})[r.date] = r;
  res.json({ start, end, days: Array.from({ length: 7 }, (_, i) => addDays(start, i)),
    people: people.map(x => ({ ...x, cells: byPerson[x.id] || {} })) });
}));

// ---------- Daily attendance: HR's register of one day (page "Daily attendance", Team.jsx) ----------
// Everyone who worked here on that day (active, or leaving on/after it), with the day's four times, hours,
// status, the open exception and how the punches arrived. Supervisors see their own departments only.
async function dayRegister(user, query) {
  const date = isDate(query.date) ? query.date : today();
  const dept = +query.department_id || null;
  const rows = await q(`SELECT e.id AS employee_id, e.employee_no, e.full_name, e.department_id, d.name AS department,
      a.id, a.check_in, a.break_out, a.break_in, a.check_out, a.worked_min, a.late_min, a.long_break_min,
      COALESCE(a.status, 'off') AS status, a.flag, COALESCE(a.manual, false) AS manual,
      (SELECT array_agg(DISTINCT pu.source) FROM punches pu WHERE pu.employee_id = e.id AND pu.punched_at >= $4 AND pu.punched_at < $5) AS sources
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = $3::date
    WHERE e.track_attendance AND (e.active OR e.left_on >= $3::date) AND (e.hire_date IS NULL OR e.hire_date <= $3::date)
      AND ($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($2::int IS NULL OR e.department_id = $2)
    ORDER BY e.full_name`, [await visibleDepartments(user), dept, date, toUTC(date, 0), toUTC(date, 1440)]);
  // The working hours of that weekday (first shift), for the "late after" sentence.
  const shift = await q1(`SELECT start_min, end_min, break_start, break_end FROM shift_days
    ORDER BY shift_id, (weekday = $1) DESC, weekday LIMIT 1`, [weekdayOf(date)]);
  const s = await getSettings();
  return { date, rows, coverage: await readerCoverage(), grace_min: +s.grace_min, shift };
}
api.get('/attendance/day', REPORT, wrap(async (req, res) => res.json(await dayRegister(req.user, req.query))));

// The same day as an Excel file, with the columns of the page. Audited like the other exports.
const DAY_STATUS = { present: 'On time', extra: 'Extra day', late: 'Late', half_day: 'Half day', not_in: 'Not in yet', absent: 'Absent',
  leave: 'On leave', holiday: 'Holiday', off: 'Day off', no_data: 'Waiting for reader' };
const SOURCE_TEXT = { device: 'Fingerprint', phone: 'Phone, in the office', 'phone-field': 'Phone, outside', import: 'Imported' };
api.get('/attendance/day.xlsx', REPORT, wrap(async (req, res) => {
  const { date, rows } = await dayRegister(req.user, req.query);
  const time = ts => ts ? local(new Date(ts)).min : null;
  const hhmm = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(`Attendance ${date}`);
  ws.columns = [['Employee ID', 'no', 13], ['Name', 'name', 28], ['Department', 'dept', 20], ['Check-in', 'in', 10], ['Late (min)', 'late', 10],
    ['Break-out', 'bo', 10], ['Break-in', 'bi', 10], ['Break over (min)', 'over', 15], ['Check-out', 'out', 10], ['Hours worked', 'hours', 13],
    ['Status', 'status', 18], ['Note', 'note', 44]].map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    const onBreak = r.break_out && !r.break_in && !r.check_out;
    const note = [r.flag && (KINDS[r.flag]?.label || r.flag), r.manual && 'Set by HR', ...(r.sources || []).map(x => SOURCE_TEXT[x] || x)].filter(Boolean).join(' · ');
    ws.addRow({ no: r.employee_no, name: r.full_name, dept: r.department || '', in: hhmm(time(r.check_in)), late: r.late_min || '', bo: hhmm(time(r.break_out)),
      bi: hhmm(time(r.break_in)), over: r.long_break_min || '', out: hhmm(time(r.check_out)), hours: r.worked_min ? Math.round(r.worked_min / 6) / 10 : '',
      status: onBreak && date === today() ? 'On break' : DAY_STATUS[r.status] || r.status, note });
  }
  ws.addRow([]); ws.addRow([`Day: ${date}. Times are East Africa Time. Generated ${local(new Date()).date} ${hhmm(local(new Date()).min)}.`]);
  await audit(req.user, 'export', 'report', null, null, { report: 'daily-attendance', format: 'xlsx', date, department_id: +req.query.department_id || null, people: rows.length });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="daily-attendance_${date}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));

// Small numbers shown beside the menu items, so people see at a glance where work is waiting.
api.get('/counts', wrap(async (req, res) => {
  const notifications = (await q1('SELECT count(*)::int AS n FROM notifications WHERE employee_id=$1 AND read_at IS NULL', [req.user.id])).n;
  const approvals = await waitingCount(req.user);
  if (req.user.role === 'employee' || req.user.role === 'management') return res.json({ exceptions: 0, approvals, notifications });
  const depts = await visibleDepartments(req.user);
  const one = async (sql, extra = []) => (await q1(sql, [depts, ...extra])).n;
  const s = await getSettings();
  // The red dot on "System health": how many of its cards are red (IT admin and administrator only).
  let health;
  if (isTech(req.user)) { await maybeCheckHealth(); health = (await lastHealth())?.red || 0; }
  res.json({
    notifications, approvals, ...(health !== undefined ? { health } : {}),
    // People who need HR: probations ending soon or overdue, and long runs of absence.
    people: isHr(req.user) ? await one(`SELECT count(*)::int AS n FROM employees e WHERE e.active AND $1::int[] IS NULL AND (
      (e.employment_status = 'probation' AND e.probation_end <= $2) OR (e.track_attendance AND ${ABSENT_STREAK('e')} >= $3))`,
      [addDays(today(), +s.probation_alert_days), +s.absence_alert_days || 9999]) : 0,
    exceptions: await one(`SELECT count(*)::int AS n FROM attendance_exceptions x JOIN employees e ON e.id = x.employee_id
      WHERE x.status IN ('open', 'review') AND x.date >= $2 AND ($1::int[] IS NULL OR e.department_id = ANY($1))`, [addDays(today(), -60)]),
  });
}));

// ---------- Notifications and audit ----------
api.get('/notifications', wrap(async (req, res) => res.json(await q('SELECT * FROM notifications WHERE employee_id=$1 AND cleared_at IS NULL ORDER BY created_at DESC LIMIT 50', [req.user.id]))));
// Clear: with an id, that one (read or not); without, every one already read. Clearing also counts as reading.
api.post('/notifications/clear', wrap(async (req, res) => {
  const id = +req.body?.id || null;
  const r = await q(`UPDATE notifications SET cleared_at = now(), read_at = COALESCE(read_at, now())
    WHERE employee_id=$1 AND cleared_at IS NULL AND ($2::int IS NULL AND read_at IS NOT NULL OR id = $2) RETURNING id`, [req.user.id, id]);
  if (id && !r.length) fail(404, 'Notification not found');
  res.json({ ok: true, cleared: r.length });
}));
api.post('/notifications/read', wrap(async (req, res) => {
  // With an id, only that one; without, all of them.
  await q('UPDATE notifications SET read_at = now() WHERE employee_id=$1 AND read_at IS NULL AND ($2::int IS NULL OR id = $2)', [req.user.id, +req.body?.id || null]);
  res.json({ ok: true });
}));
api.get('/audit', TECH, wrap(async (req, res) => res.json(await q(`SELECT a.*, e.full_name AS user_name FROM audit_log a
  LEFT JOIN employees e ON e.id = a.user_id ORDER BY a.id DESC LIMIT 300`))));

// ---------- Backups: IT sees whether they work and can make or test one now ----------
api.get('/system/backup', TECH, wrap(async (req, res) => res.json(await backupStatus())));
api.post('/system/backup', TECH, wrap(async (req, res) => {
  const r = await backupNow().catch(e => fail(409, e.message));
  await audit(req.user, 'backup', 'database', null, null, { file: r.file, size: r.size });
  res.json(await backupStatus());
}));
api.post('/system/backup/verify', TECH, wrap(async (req, res) => {
  const r = await verifyNow().catch(e => fail(409, e.message));
  await audit(req.user, 'backup-verify', 'database', null, null, r);
  res.json({ ...(await backupStatus()), checked: r });
}));

// ---------- Permission: a few hours off inside a working day ----------
// Approved by the same people as leave. An approved permission that starts the day or ends it moves the
// expected arrival or departure, so the person is not marked late or leaving early for that time.
api.post('/permissions', wrap(async (req, res) => {
  const b = req.body, s = await getSettings();
  const empId = isHr(req.user) && b.employee_id ? +b.employee_id : req.user.id;
  const recorded = empId !== req.user.id;
  const emp = await q1('SELECT id, full_name, active, track_attendance FROM employees WHERE id=$1', [empId]);
  if (!emp?.active) fail(400, 'This person no longer works here');
  if (!emp.track_attendance) fail(400, 'Attendance is not recorded for this account');
  if (!isDate(b.date) || b.date < addDays(today(), -7) || b.date > addDays(today(), 60)) fail(400, 'Choose a day between a week ago and two months ahead');
  const from = hhmmToMin(b.from), to = hhmmToMin(b.to);
  if (from == null || to == null || to <= from) fail(400, 'Give the time you leave and the time you are back');
  if (typeof b.reason !== 'string' || !b.reason.trim()) fail(400, 'A reason is required');
  const max = +s.permission_max_hours * 60;
  if (max > 0 && to - from > max) fail(400, `A permission is for at most ${s.permission_max_hours} hours. For longer, ask for half a day of leave.`);
  const ctx = await dayContext(empId, b.date);
  if (!ctx.base || ctx.holiday) fail(400, 'That is not a working day');
  if (ctx.fullLeave) fail(400, 'That day is already a day of leave');
  if (from < ctx.base.start_min || to > ctx.base.end_min) fail(400, `The permission must be inside working hours (${minToText(ctx.base.start_min)} to ${minToText(ctx.base.end_min)})`);
  if (await q1("SELECT 1 FROM permissions WHERE employee_id=$1 AND date=$2 AND status IN ('pending','approved') AND from_min < $4 AND to_min > $3", [empId, b.date, from, to]))
    fail(400, 'This overlaps another permission on the same day');
  const approvers = recorded ? [] : (await approversOf(empId)).list;
  if (!recorded && !approvers.length) fail(400, NO_APPROVER);
  const p = await q1(`INSERT INTO permissions (employee_id, date, from_min, to_min, reason, status, decided_by, decided_at, decision_note)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [empId, b.date, from, to, b.reason.trim(), recorded ? 'approved' : 'pending', recorded ? req.user.id : null, recorded ? new Date() : null, recorded ? 'Recorded by HR' : null]);
  if (recorded) {
    await audit(req.user, 'approve', 'permission', p.id, null, p);
    if (b.date <= today()) await processDay(empId, b.date);
    await notify(empId, 'A permission was recorded for you', `${b.date}, ${minToText(from)} to ${minToText(to)}, by ${req.user.full_name}.`, { link: '/leave' });
    return res.json({ id: p.id, status: 'approved', waiting_for: [] });
  }
  for (const a of approvers) await notify(a.id, 'Permission request to review', `${emp.full_name}: ${b.date}, ${minToText(from)} to ${minToText(to)}. ${b.reason.trim()}`, { link: '/approvals' });
  res.json({ id: p.id, status: 'pending', waiting_for: approvers.map(a => a.full_name) });
}));
api.get('/permissions', wrap(async (req, res) => {
  if (req.query.scope === 'pending') return res.json(await waitingFor(req.user, 'permissions'));
  const id = +req.query.employee_id || req.user.id;
  if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
  res.json(await q(`SELECT p.*, x.full_name AS decided_by_name FROM permissions p LEFT JOIN employees x ON x.id = p.decided_by
    WHERE p.employee_id=$1 ORDER BY p.date DESC, p.from_min LIMIT 200`, [id]));
}));
async function decidePermission(user, id, body) {
  const p = await q1("SELECT * FROM permissions WHERE id=$1 AND status='pending'", [id]);
  if (!p || !(await canDecide(user, p.employee_id))) fail(403, 'This request is not yours to decide');
  const approve = !!body.approve, note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!approve && !note) fail(400, 'Give the employee a reason for rejecting');
  await q('UPDATE permissions SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1', [p.id, approve ? 'approved' : 'rejected', user.id, note || null]);
  if (approve && p.date <= today()) await processDay(p.employee_id, p.date);
  await audit(user, approve ? 'approve' : 'reject', 'permission', p.id, p, { approve, note });
  await notify(p.employee_id, `Permission ${approve ? 'approved' : 'rejected'} by ${user.full_name}`,
    `${p.date}, ${minToText(p.from_min)} to ${minToText(p.to_min)}${note ? '. ' + note : ''}`, { link: '/leave' });
  return { ok: true };
}
api.post('/permissions/:id/decide', NOT_IT, wrap(async (req, res) => res.json(await decidePermission(req.user, req.params.id, req.body))));
api.post('/permissions/:id/cancel', wrap(async (req, res) => {
  const p = await q1('SELECT * FROM permissions WHERE id=$1', [req.params.id]);
  if (!p) fail(404, 'Not found');
  const own = p.employee_id === req.user.id && p.status === 'pending';
  if (!own && !(isHr(req.user) && ['pending', 'approved'].includes(p.status))) fail(403, 'Only a request that is still waiting can be withdrawn');
  await q("UPDATE permissions SET status='cancelled' WHERE id=$1", [p.id]);
  if (p.status === 'approved' && p.date <= today()) await processDay(p.employee_id, p.date);
  await audit(req.user, 'cancel', 'permission', p.id, p);
  res.json({ ok: true });
}));

// ---------- Overtime approval (FR-51) ----------
// Time worked after the end of the day is recorded by itself, but it counts only when approved.
api.get('/overtime', wrap(async (req, res) => {
  if (req.query.scope === 'pending') return res.json(await waitingFor(req.user, 'overtime'));
  const id = +req.query.employee_id || req.user.id;
  if (!(await canSee(req.user, id))) fail(403, 'Not allowed');
  res.json(await q(`SELECT a.id, a.date, a.check_out, a.overtime_min, a.overtime_status, a.overtime_ok_min, a.overtime_note, x.full_name AS decided_by_name
    FROM attendance a LEFT JOIN employees x ON x.id = a.overtime_by WHERE a.employee_id=$1 AND a.overtime_min > 0 AND a.date >= $2 ORDER BY a.date DESC`, [id, addDays(today(), -92)]));
}));
async function decideOvertime(user, id, body) {
  const a = await q1("SELECT * FROM attendance WHERE id=$1 AND overtime_status='pending'", [id]);
  if (!a || !(await canDecide(user, a.employee_id))) fail(403, 'This overtime is not yours to decide');
  const approve = !!body.approve, note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!approve && !note) fail(400, 'Give the employee a reason for rejecting');
  // The approver may accept only part of the time.
  let minutes = a.overtime_min;
  if (approve && body.minutes != null && body.minutes !== '') {
    minutes = Math.round(Number(body.minutes));
    if (!(minutes > 0 && minutes <= a.overtime_min)) fail(400, `Approve between 1 and ${a.overtime_min} minutes`);
  }
  const row = await q1('UPDATE attendance SET overtime_status=$2, overtime_ok_min=$3, overtime_by=$4, overtime_note=$5 WHERE id=$1 RETURNING *',
    [a.id, approve ? 'approved' : 'rejected', approve ? minutes : 0, user.id, note || null]);
  await audit(user, approve ? 'approve' : 'reject', 'overtime', a.id, { overtime_min: a.overtime_min, overtime_status: a.overtime_status }, { overtime_ok_min: row.overtime_ok_min, note });
  // Approved overtime raises that day's limit for an unusually long day, so the day is checked again.
  if (approve && !row.manual) await processDay(a.employee_id, a.date);
  await notify(a.employee_id, `Overtime ${approve ? 'approved' : 'not approved'} by ${user.full_name}`,
    `${a.date}: ${approve ? `${minutes} of ${a.overtime_min} minutes count as overtime` : `${a.overtime_min} minutes after the end of the day do not count as overtime`}${note ? '. ' + note : ''}`, { link: '/attendance' });
  return { ok: true, overtime_ok_min: row.overtime_ok_min };
}
api.post('/overtime/:id/decide', NOT_IT, wrap(async (req, res) => res.json(await decideOvertime(req.user, req.params.id, req.body))));

// ---------- Approvals page: everything waiting, with context; bulk decisions; decisions already made ----------
const DECIDE = { leave: decideLeave, permissions: decidePermission, overtime: decideOvertime, corrections: decideCorrection };
const daysSince = ts => Math.max(0, daysBetween(local(new Date(ts)).date, today()));
// What is waiting for this user, oldest first, each with what is needed to decide it on the page.
// The rule for who may decide stays in waitingFor (canDecide); nothing is shown that the user could not decide.
api.get('/approvals', wrap(async (req, res) => {
  const items = [];
  for (const kind of Object.keys(WAITING)) {
    for (const r of await waitingFor(req.user, kind)) {
      const base = { kind, id: r.id, employee_id: r.employee_id, full_name: r.full_name, employee_no: r.employee_no, department_id: r.department_id, department: r.department };
      if (kind === 'leave') {
        const t = await q1('SELECT * FROM leave_types WHERE id=$1', [r.leave_type_id]);
        const bal = await getBalance(r.employee_id, t, +r.start_date.slice(0, 4));
        const alsoAway = (await q(`SELECT e.full_name FROM leave_requests x JOIN employees e ON e.id = x.employee_id
          WHERE x.status = 'approved' AND x.employee_id <> $1 AND e.department_id IS NOT DISTINCT FROM $2
            AND x.start_date <= $4 AND x.end_date >= $3 ORDER BY e.full_name`, [r.employee_id, r.department_id, r.start_date, r.end_date])).map(x => x.full_name);
        items.push({ ...base, date: r.start_date, since: r.created_at, leave_type: r.leave_type, start_date: r.start_date, end_date: r.end_date, half: r.half,
          days: +r.days, reason: r.reason, requires_attachment: r.requires_attachment, documents: r.documents, also_away: alsoAway,
          balance: { entitled: bal.entitled, used: bal.used, left_after: bal.entitled - bal.used - r.days } });
      } else if (kind === 'permissions') {
        items.push({ ...base, date: r.date, since: r.created_at, from_min: r.from_min, to_min: r.to_min, reason: r.reason });
      } else if (kind === 'corrections') {
        const now = await q1('SELECT check_in, check_out, break_out, break_in, status, flag FROM attendance WHERE employee_id=$1 AND date=$2', [r.employee_id, r.date]);
        items.push({ ...base, date: r.date, since: r.created_at, requested_in: r.requested_in, requested_out: r.requested_out, reason: r.reason, record: now || null });
      } else {
        // Overtime has no request of its own: it waits from the day it was worked.
        const sched = await scheduleFor(r.employee_id, r.date);
        items.push({ ...base, date: r.date, since: toUTC(r.date, 0), check_in: r.check_in, check_out: r.check_out, worked_min: r.worked_min,
          overtime_min: r.overtime_min, shift_end_min: sched?.end_min ?? null });
      }
    }
  }
  for (const x of items) x.waiting_days = daysSince(x.since);
  items.sort((a, b) => new Date(a.since) - new Date(b.since) || a.full_name.localeCompare(b.full_name));
  const counts = { leave: 0, permissions: 0, overtime: 0, corrections: 0 };
  for (const x of items) counts[x.kind]++;
  res.json({ items, counts });
}));

// Decide many at once. Each item goes through the same function as a single decision (canDecide, "nobody decides
// their own", documents for leave, ...), one after the other; an item that is refused does not stop the others.
// Overtime approved here is approved in full. Rejecting needs one reason, sent to every employee concerned.
api.post('/approvals/bulk', NOT_IT, allow('supervisor', 'hr', 'admin', 'management'), wrap(async (req, res) => {
  const b = req.body || {}, approve = b.approve === true, note = typeof b.note === 'string' ? b.note.trim() : '';
  if (typeof b.approve !== 'boolean') fail(400, 'Say whether to approve or reject');
  if (!approve && !note) fail(400, 'Give the employees a reason for rejecting');
  if (!Array.isArray(b.items) || !b.items.length) fail(400, 'Choose at least one request');
  if (b.items.length > 200) fail(400, 'Decide at most 200 requests at a time');
  const seen = new Set(), results = [];
  for (const it of b.items) {
    const kind = it?.kind, id = Number(it?.id);
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!DECIDE[kind] || !Number.isInteger(id) || id <= 0) { results.push({ kind, id: it?.id, ok: false, error: 'Unknown request' }); continue; }
    try {
      await DECIDE[kind](req.user, id, { approve, note });
      results.push({ kind, id, ok: true });
    } catch (e) {
      if (!e.status) console.error('bulk decision', kind, id, e);
      results.push({ kind, id, ok: false, error: e.status ? e.message : 'Something went wrong with this request' });
    }
  }
  const done = results.filter(r => r.ok).length;
  await audit(req.user, approve ? 'bulk-approve' : 'bulk-reject', 'approvals', null, null, { done, refused: results.length - done, note: note || null });
  res.json({ done, refused: results.length - done, results });
}));

// Decisions of the last 90 days that this user may see: their departments (everything for HR and management),
// and every decision they made themselves. Read only.
api.get('/approvals/decided', allow('supervisor', 'hr', 'admin', 'management'), wrap(async (req, res) => {
  const days = Math.min(365, Math.max(1, +req.query.days || 90));
  const p = [await visibleDepartments(req.user), req.user.id, days];
  const seeable = `(($1::int[] IS NULL OR e.department_id = ANY($1)) OR x.id = $2)`;
  const common = `e.id AS employee_id, e.full_name, e.employee_no, d.name AS department, x.full_name AS decided_by_name`;
  const join = `JOIN employees e ON e.id = r.employee_id LEFT JOIN departments d ON d.id = e.department_id`;
  const rows = [
    ...(await q(`SELECT 'leave' AS kind, r.id, r.status, r.decided_at, r.decision_note AS note, r.start_date AS date, r.end_date, r.days, r.half, t.name AS leave_type, ${common}
      FROM leave_requests r ${join} JOIN leave_types t ON t.id = r.leave_type_id JOIN employees x ON x.id = r.decided_by
      WHERE r.decided_at >= now() - make_interval(days => $3) AND r.status IN ('approved', 'rejected', 'cancelled') AND ${seeable}`, p)),
    ...(await q(`SELECT 'permissions' AS kind, r.id, r.status, r.decided_at, r.decision_note AS note, r.date, r.from_min, r.to_min, ${common}
      FROM permissions r ${join} JOIN employees x ON x.id = r.decided_by
      WHERE r.decided_at >= now() - make_interval(days => $3) AND r.status IN ('approved', 'rejected') AND ${seeable}`, p)),
    ...(await q(`SELECT 'corrections' AS kind, r.id, r.status, r.decided_at, r.decision_note AS note, r.date, r.requested_in, r.requested_out, ${common}
      FROM corrections r ${join} JOIN employees x ON x.id = r.decided_by
      WHERE r.decided_at >= now() - make_interval(days => $3) AND r.status IN ('approved', 'rejected') AND ${seeable}`, p)),
    // Overtime keeps who decided on the day itself; when comes from the audit log.
    ...(await q(`SELECT * FROM (SELECT 'overtime' AS kind, r.id, r.overtime_status AS status, r.overtime_note AS note, r.date, r.overtime_min, r.overtime_ok_min, ${common},
        (SELECT max(l.created_at) FROM audit_log l WHERE l.entity = 'overtime' AND l.entity_id = r.id::text AND l.action IN ('approve', 'reject')) AS decided_at
      FROM attendance r ${join} JOIN employees x ON x.id = r.overtime_by
      WHERE r.overtime_status IN ('approved', 'rejected') AND r.date >= current_date - ($3 + 62) AND ${seeable}) o
      WHERE o.decided_at >= now() - make_interval(days => $3)`, p)),
  ];
  rows.sort((a, b) => new Date(b.decided_at) - new Date(a.decided_at));
  res.json(rows.slice(0, 1000));
}));

// ---------- Delegation: someone decides in an approver's place while they are away ----------
const DECIDERS = ['supervisor', 'hr', 'admin', 'management'];
api.get('/delegations', wrap(async (req, res) => res.json(await q(`SELECT g.*, f.full_name AS from_name, t.full_name AS to_name FROM delegations g
  JOIN employees f ON f.id = g.from_id JOIN employees t ON t.id = g.to_id
  WHERE g.cancelled_at IS NULL AND g.end_date >= $1 AND ($2 OR g.from_id = $3 OR g.to_id = $3) ORDER BY g.start_date`, [today(), isHr(req.user), req.user.id]))));
// The people who may stand in: anyone who already decides requests.
api.get('/delegations/people', allow(...DECIDERS), wrap(async (req, res) => res.json(await q(
  'SELECT id, full_name, role FROM employees WHERE active AND role = ANY($1) ORDER BY full_name', [DECIDERS]))));
api.post('/delegations', allow(...DECIDERS), wrap(async (req, res) => {
  const b = req.body;
  const fromId = isHr(req.user) && b.from_id ? +b.from_id : req.user.id, toId = +b.to_id;
  const from = await q1('SELECT id, full_name, role, active FROM employees WHERE id=$1', [fromId]);
  const to = await q1('SELECT id, full_name, role, active FROM employees WHERE id=$1', [toId || 0]);
  if (!from?.active || !DECIDERS.includes(from.role)) fail(400, 'Only someone who decides requests can hand them over');
  if (!to?.active || !DECIDERS.includes(to.role)) fail(400, 'Choose a supervisor, a manager or an HR officer to stand in');
  if (to.id === from.id) fail(400, 'Choose someone else to stand in');
  if (!isDate(b.start_date) || !isDate(b.end_date) || b.end_date < b.start_date) fail(400, 'Choose the first and the last day');
  if (b.end_date < today()) fail(400, 'The last day is already past');
  if (daysBetween(b.start_date, b.end_date) > 92) fail(400, 'Hand over for at most three months at a time');
  if (await q1('SELECT 1 FROM delegations WHERE from_id=$1 AND cancelled_at IS NULL AND start_date <= $3 AND end_date >= $2', [from.id, b.start_date, b.end_date]))
    fail(400, 'There is already a stand-in for some of these days. End that one first.');
  const g = await q1('INSERT INTO delegations (from_id, to_id, start_date, end_date, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [from.id, to.id, b.start_date, b.end_date, typeof b.reason === 'string' ? b.reason.trim() || null : null, req.user.id]);
  await audit(req.user, 'create', 'delegation', g.id, null, g);
  await notify(to.id, `You decide requests for ${from.full_name}`, `From ${b.start_date} to ${b.end_date}, leave, permission, correction and overtime requests that ${from.full_name} would decide also come to you.`, { link: '/approvals' });
  if (from.id !== req.user.id) await notify(from.id, `${to.full_name} stands in for you`, `From ${b.start_date} to ${b.end_date}, set by ${req.user.full_name}.`, { link: '/approvals' });
  res.json(g);
}));
api.post('/delegations/:id/cancel', wrap(async (req, res) => {
  const g = await q1('SELECT * FROM delegations WHERE id=$1 AND cancelled_at IS NULL', [req.params.id]);
  if (!g) fail(404, 'Not found');
  if (g.from_id !== req.user.id && !isHr(req.user)) fail(403, 'Only the person who handed over, or HR, can end this');
  await q('UPDATE delegations SET cancelled_at = now() WHERE id=$1', [g.id]);
  await audit(req.user, 'cancel', 'delegation', g.id, g);
  await notify(g.to_id, 'You no longer stand in', `The hand-over from ${g.start_date} to ${g.end_date} was ended by ${req.user.full_name}.`, { link: '/approvals' });
  res.json({ ok: true });
}));

// ---------- Documents for leave (FR-56) ----------
// PDF, JPG or PNG, at most 3 MB each and 5 per request (Vercel accepts at most 4.5 MB per request). The file type is checked from its first bytes, not its name.
const FILE_TYPES = [
  ['application/pdf', b => b.subarray(0, 5).toString('latin1') === '%PDF-'],
  ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
];
async function leaveForDocs(req, write) {
  const r = await q1('SELECT * FROM leave_requests WHERE id=$1', [req.params.id]);
  if (!r) fail(404, 'Leave request not found');
  const own = r.employee_id === req.user.id;
  if (write ? !(own || isHr(req.user)) : !(own || await canSee(req.user, r.employee_id) || await canDecide(req.user, r.employee_id))) fail(403, 'Not allowed');
  return r;
}
api.post('/leave/requests/:id/attachments', wrap(async (req, res) => {
  const r = await leaveForDocs(req, true);
  if (!['pending', 'approved'].includes(r.status)) fail(400, 'This request is closed, so nothing can be added to it');
  const name = String(req.body.name || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
  if (!name) fail(400, 'The file needs a name');
  if (typeof req.body.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(req.body.data)) fail(400, 'The file could not be read');
  const buf = Buffer.from(req.body.data, 'base64');
  if (!buf.length) fail(400, 'The file is empty');
  if (buf.length > 3 * 1024 * 1024) fail(400, 'The file is larger than 3 MB. Take a smaller photo or scan.');
  const type = FILE_TYPES.find(([, is]) => is(buf));
  if (!type) fail(400, 'Only PDF, JPG and PNG files are accepted');
  if ((await q1('SELECT count(*)::int AS n FROM leave_attachments WHERE leave_request_id=$1', [r.id])).n >= 5) fail(400, 'A request can hold at most 5 documents');
  const f = await q1('INSERT INTO leave_attachments (leave_request_id, name, mime, size, data, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name, mime, size, created_at',
    [r.id, name, type[0], buf.length, buf, req.user.id]);
  await audit(req.user, 'attach', 'leave-request', r.id, null, { file: f.id, name, size: buf.length });
  res.json(f);
}));
api.get('/leave/requests/:id/attachments', wrap(async (req, res) => {
  const r = await leaveForDocs(req, false);
  res.json(await q('SELECT id, name, mime, size, created_at FROM leave_attachments WHERE leave_request_id=$1 ORDER BY id', [r.id]));
}));
api.get('/leave/requests/:id/attachments/:fileId', wrap(async (req, res) => {
  const r = await leaveForDocs(req, false);
  const f = await q1('SELECT * FROM leave_attachments WHERE id=$1 AND leave_request_id=$2', [req.params.fileId, r.id]);
  if (!f) fail(404, 'Document not found');
  // A medical paper is private: who opened it is recorded, except when it is the owner.
  if (r.employee_id !== req.user.id) await audit(req.user, 'view-document', 'leave-request', r.id, null, { file: f.id, name: f.name });
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^\w. -]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.end(f.data);
}));
api.delete('/leave/requests/:id/attachments/:fileId', wrap(async (req, res) => {
  const r = await leaveForDocs(req, true);
  if (!isHr(req.user) && r.status !== 'pending') fail(403, 'After a decision, only HR can remove a document');
  const f = await q1('DELETE FROM leave_attachments WHERE id=$1 AND leave_request_id=$2 RETURNING id, name, size', [req.params.fileId, r.id]);
  if (!f) fail(404, 'Document not found');
  await audit(req.user, 'remove-document', 'leave-request', r.id, f);
  res.json({ ok: true });
}));

// ---------- Bulk import of employees (FR-47) ----------
// From a pasted table (CSV) or an Excel file. Always checked first; nothing is saved unless every line is right.
const IMPORT_COLUMNS = ['employee_no', 'full_name', 'email', 'phone', 'role', 'department', 'hire_date', 'fingerprint_id', 'on_probation'];
const HEADER_NAMES = { employee_id: 'employee_no', employee_no: 'employee_no', id: 'employee_no', name: 'full_name', full_name: 'full_name', email: 'email',
  phone: 'phone', role: 'role', department: 'department', hire_date: 'hire_date', start_date: 'hire_date', date_started: 'hire_date',
  fingerprint_id: 'fingerprint_id', fingerprint: 'fingerprint_id', on_probation: 'on_probation', probation: 'on_probation' };
function parseTable(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = [',', '\t', ';'].map(c => [c, lines[0].split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  return lines.map(line => {
    const cells = []; let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c; }
      else if (c === '"' && !cur) quoted = true; else if (c === sep) { cells.push(cur); cur = ''; } else cur += c;
    }
    cells.push(cur);
    return cells.map(c => c.trim());
  });
}
async function readImport(body) {
  if (typeof body.xlsx === 'string' && body.xlsx) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(body.xlsx, 'base64')).catch(() => fail(400, 'The Excel file could not be read. Save it as .xlsx and try again.'));
    const ws = wb.worksheets[0];
    if (!ws) fail(400, 'The Excel file has no sheet');
    const table = [];
    ws.eachRow({ includeEmpty: false }, row => {
      const cells = [];
      for (let c = 1; c <= ws.columnCount; c++) { const v = row.getCell(c).value; cells.push(v instanceof Date ? v.toISOString().slice(0, 10) : String(row.getCell(c).text ?? '').trim()); }
      if (cells.some(Boolean)) table.push(cells);
    });
    return table;
  }
  if (typeof body.csv === 'string' && body.csv.trim()) return parseTable(body.csv);
  fail(400, 'Paste the table, or choose an Excel file');
}
async function checkImport(table, user) {
  if (table.length < 2) fail(400, 'The table needs a first line with the column names, and at least one employee below it');
  const head = table[0].map(h => HEADER_NAMES[h.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '')] || null);
  for (const need of ['employee_no', 'full_name']) if (!head.includes(need)) fail(400, `The first line must name the columns. "${need === 'employee_no' ? 'Employee ID' : 'Name'}" is missing. Download the template to see the form.`);
  if (table.length - 1 > 500) fail(400, 'Import at most 500 employees at a time');
  const depts = await q('SELECT id, name FROM departments'), have = await q('SELECT lower(employee_no) AS no, lower(email) AS email, fingerprint_id AS fp FROM employees');
  const used = { no: new Set(have.map(h => h.no)), email: new Set(have.map(h => h.email).filter(Boolean)), fp: new Set(have.map(h => h.fp).filter(Boolean)) };
  const seen = { no: new Set(), email: new Set(), fp: new Set() }, newDepts = new Map();   // lower-case name -> the first spelling used
  const rows = table.slice(1).map((cells, i) => {
    const r = { line: i + 2, errors: [] };
    head.forEach((key, c) => { if (key) r[key] = cells[c] || ''; });
    const err = t => r.errors.push(t);
    if (!r.employee_no) err('Employee ID is missing'); if (!r.full_name) err('Name is missing');
    r.role = (r.role || 'employee').toLowerCase();
    if (!ROLES.includes(r.role)) err(`Role "${r.role}" is not one of: ${ROLES.join(', ')}`);
    else if (r.role !== 'employee' && !isTech(user)) err('Only IT can give a role other than employee. Leave the role empty, and ask the IT admin to change it after the import.');
    else if (r.role === 'admin' && user.role !== 'admin') err('Only an administrator can add administrators');
    if (r.hire_date) {
      const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(r.hire_date);   // 05/01/2026 = 5 January 2026
      if (m) r.hire_date = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (!isDate(r.hire_date)) err(`Start date "${r.hire_date}" is not a date. Write it as 2026-01-05`);
      else if (r.hire_date > addDays(today(), 366)) err('The start date is more than a year ahead');
    }
    if (r.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) err(`Email "${r.email}" is not valid`);
    const p = (r.on_probation || '').toLowerCase();
    if (p && !['yes', 'no', 'true', 'false', 'y', 'n', '1', '0'].includes(p)) err('On probation must be yes or no');
    r.on_probation = !['no', 'false', 'n', '0'].includes(p);
    for (const [kind, value, label] of [['no', r.employee_no?.toLowerCase(), 'Employee ID'], ['email', r.email?.toLowerCase(), 'Email'], ['fp', r.fingerprint_id, 'Fingerprint ID']]) {
      if (!value) continue;
      if (used[kind].has(value)) err(`${label} ${kind === 'fp' ? r.fingerprint_id : kind === 'no' ? r.employee_no : r.email} is already used by an employee in the system`);
      else if (seen[kind].has(value)) err(`${label} appears twice in this table`);
      seen[kind].add(value);
    }
    if (r.department) {
      const d = depts.find(x => x.name.toLowerCase() === r.department.toLowerCase());
      if (d) { r.department_id = d.id; r.department = d.name; }
      else { const key = r.department.toLowerCase(); if (!newDepts.has(key)) newDepts.set(key, r.department); r.department = newDepts.get(key); }
    }
    return r;
  });
  return { rows, valid: rows.filter(r => !r.errors.length).length, invalid: rows.filter(r => r.errors.length).length, new_departments: [...newDepts.values()] };
}
api.get('/employees/import-template.xlsx', STAFF, wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Employees');
  ws.addRow(['Employee ID', 'Name', 'Email', 'Phone', 'Role', 'Department', 'Start date', 'Fingerprint ID', 'On probation']).font = { bold: true };
  ws.addRow(['E101', 'Abebe Kebede', 'abebe@example.com', '0911000000', 'employee', 'Training', '2026-01-05', '101', 'yes']);
  ws.addRow([]); ws.addRow(['Replace the example line with your employees. Only Employee ID and Name are required. Role is one of: employee, supervisor, hr, management. Dates are written year-month-day.']);
  ws.columns.forEach((c, i) => { c.width = i === 1 || i === 2 ? 28 : 16; });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="employees_template.xlsx"');
  await wb.xlsx.write(res); res.end();
}));
// Body: { csv | xlsx (base64), dry_run }. With dry_run the table is only checked.
api.post('/employees/import', STAFF, wrap(async (req, res) => {
  // The explanation line of the template is not an employee.
  const table = (await readImport(req.body)).filter(cells => !/^Replace the example line/.test(cells[0] || ''));
  const report = await checkImport(table, req.user);
  if (req.body.dry_run) return res.json({ ...report, saved: false });
  if (report.invalid) return res.status(400).json({ error: `${report.invalid} line${report.invalid === 1 ? ' has' : 's have'} a problem. Nothing was saved. Correct the table and try again.`, ...report, saved: false });
  const ids = {};
  for (const name of report.new_departments) ids[name.toLowerCase()] = (await q1('INSERT INTO departments (name) VALUES ($1) RETURNING id', [name])).id;
  const created = [];
  for (const r of report.rows) {
    const made = await createEmployee({ ...r, department_id: r.department_id || ids[r.department?.toLowerCase()] || null, hire_date: r.hire_date || null }, req.user);
    created.push({ employee_no: r.employee_no, full_name: r.full_name, temp_password: made.temp_password });
  }
  await audit(req.user, 'import', 'employees', null, null, { count: created.length, new_departments: report.new_departments });
  res.json({ ...report, saved: true, created });
}));

// ---------- People on a reader ----------
// The reader already holds every person's number and name. HR adds them here in one step instead of typing:
//   linked  an employee already has this fingerprint ID
//   match   an employee with the same name has no fingerprint ID yet (suggested link)
//   new     nobody here yet
const sameName = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
async function peopleWithStatus(d) {
  const people = await readerPeople(d);
  const emps = await q('SELECT id, employee_no, full_name, fingerprint_id FROM employees');
  const byFp = new Map(emps.filter(e => e.fingerprint_id).map(e => [e.fingerprint_id, e]));
  return people.map(p => {
    const linked = byFp.get(p.fingerprint_id);
    if (linked) return { ...p, status: 'linked', employee_id: linked.id, employee_name: linked.full_name };
    const match = p.name && emps.find(e => !e.fingerprint_id && sameName(e.full_name) === sameName(p.name));
    if (match) return { ...p, status: 'match', employee_id: match.id, employee_name: match.full_name };
    return { ...p, status: 'new' };
  });
}
api.get('/devices/:id/people', TECH, wrap(async (req, res) => {
  const d = await q1('SELECT * FROM devices WHERE id=$1', [req.params.id]);
  if (!d) fail(404, 'Reader not found');
  res.json(await peopleWithStatus(d));
}));
// Body: { link: [fingerprint_id], create: [fingerprint_id], department_id?, on_probation? }.
// Names and numbers are read from the reader again here, never taken from the request.
api.post('/devices/:id/people', TECH, wrap(async (req, res) => {
  const d = await q1('SELECT * FROM devices WHERE id=$1', [req.params.id]);
  if (!d) fail(404, 'Reader not found');
  const want = k => new Set((Array.isArray(req.body[k]) ? req.body[k] : []).map(String));
  const toLink = want('link'), toCreate = want('create');
  if (!toLink.size && !toCreate.size) fail(400, 'Choose at least one person.');
  const dept = req.body.department_id ? await q1('SELECT id, name FROM departments WHERE id=$1', [req.body.department_id]) : null;
  if (req.body.department_id && !dept) fail(400, 'That department does not exist.');
  const people = await peopleWithStatus(d);

  const linked = [];
  for (const p of people.filter(x => x.status === 'match' && toLink.has(x.fingerprint_id))) {
    const e = await q1('UPDATE employees SET fingerprint_id=$2 WHERE id=$1 AND fingerprint_id IS NULL RETURNING id', [p.employee_id, p.fingerprint_id]);
    if (!e) continue;
    await linkPunches(e.id, p.fingerprint_id);
    await audit(req.user, 'update', 'employee', e.id, { fingerprint_id: null }, { fingerprint_id: p.fingerprint_id, from_reader: d.id });
    linked.push({ fingerprint_id: p.fingerprint_id, full_name: p.employee_name });
  }

  // New people go through the same checks as "Add many". Their login ID is their reader number.
  const fresh = people.filter(x => x.status === 'new' && toCreate.has(x.fingerprint_id));
  let created = [], report = null;
  if (fresh.length) {
    const table = [['Employee ID', 'Name', 'Fingerprint ID', 'Department', 'On probation'],
      ...fresh.map(p => [p.fingerprint_id, p.name || `Reader person ${p.fingerprint_id}`, p.fingerprint_id, dept?.name || '', req.body.on_probation ? 'yes' : 'no'])];
    report = await checkImport(table, req.user);
    if (report.invalid) return res.status(400).json({ error: `${report.invalid} of these people cannot be added. Nothing new was added.`, ...report, linked });
    for (const r of report.rows) {
      const made = await createEmployee({ ...r, department_id: dept?.id || null, hire_date: null }, req.user);
      created.push({ employee_no: r.employee_no, full_name: r.full_name, temp_password: made.temp_password });
    }
    await audit(req.user, 'import', 'employees', null, null, { count: created.length, from_reader: d.id });
  }
  res.json({ linked, created });
}));

// Unknown API addresses answer in JSON, never with the web page.
api.use((req, res) => res.status(404).json({ error: `The server does not have ${req.method} /api${req.path}. If the system was just updated, restart the server.` }));
