// Roles: HR work and technical work are kept apart, and the IT admin role (it_admin) is added.
//   HR        people, attendance, leave, approvals, HR rules; no readers, offices, backups, change history,
//             passwords, roles or login switches.
//   IT admin  reads what HR reads; accounts (create, role, password, login on/off); readers, offices, backups,
//             change history, reader rules. Never decides a request, never fixes attendance, never HR rules.
//   admin     everything.  Supervisor and employee: none of the above.
// Also: the one-time migration of the role CHECK rule, the approver chain, and the audit entries.
// Run through the test runner: node --env-file=.env test/run.js roles.js
import { q, q1, pool, initDb } from '../src/db.js';

const B = process.env.BASE || 'http://localhost:4100';
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, path, body, tk) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const eat = (d = new Date()) => new Date(d.getTime() + 3 * 36e5);
const today = eat().toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const wd = s => new Date(s + 'T00:00:00Z').getUTCDay();
const weekdayBefore = (s, n = 1) => { let d = addDays(s, -n); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, -1); return d; };
const nextWeekday = s => { let d = addDays(s, 1); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, 1); return d; };

const IT_ONLY = 'Only IT can change this. Ask the IT admin.', HR_ONLY = 'Only HR can do this. Ask an HR officer.';

// ---------- The one-time migration: an older database whose CHECK rule does not know it_admin ----------
{
  const roles = async () => (await q('SELECT role, count(*)::int AS n FROM employees GROUP BY role ORDER BY role')).map(r => `${r.role}:${r.n}`).join(',');
  const rule = async () => (await q(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'employees'::regclass AND contype = 'c'`));
  // Put the database back the way it was before this change (old rule under its default name, fix not done).
  for (const c of await rule()) if (/role/.test(c.def)) await q(`ALTER TABLE employees DROP CONSTRAINT "${c.conname}"`);
  await q(`ALTER TABLE employees ADD CONSTRAINT employees_role_check CHECK (role IN ('employee','supervisor','hr','admin','management'))`);
  await q("DELETE FROM settings WHERE key = 'it_admin_role_done'");
  const before = await roles();
  const refused = await q("UPDATE employees SET role = 'it_admin' WHERE false").then(() => null, e => e.message);   // nothing to update yet
  const sample = await q(`INSERT INTO employees (employee_no, full_name, role, password_hash) VALUES ('MIG1', 'Old Rule', 'it_admin', 'x')`).then(() => 'saved', e => e.code);
  check('migration: the old rule refuses it_admin', sample === '23514' && refused === null, sample);
  await initDb();
  const after = await roles(), defs = (await rule()).filter(c => /role/.test(c.def));
  check('migration: one role rule, now including it_admin', defs.length === 1 && /it_admin/.test(defs[0].def), defs);
  check('migration: nobody\'s role changed', before === after, { before, after });
  check('migration: recorded as done', !!(await q1("SELECT 1 FROM settings WHERE key = 'it_admin_role_done'")), null);
  await initDb();
  check('migration: running again changes nothing', (await rule()).filter(c => /role/.test(c.def)).length === 1 && (await roles()) === after, await rule());
}

// ---------- People ----------
const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD });
const admin = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const adminId = (await call('GET', '/api/me', null, admin)).id;
const sales = (await call('POST', '/api/departments', { name: 'Sales' }, admin)).id;
const mk = (tk, no, name, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, role, department_id: sales, hire_date: '2024-01-01', on_probation: false, ...extra }, tk);
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp })).token)).token;
const hrE = await mk(admin, 'R-HR', 'Hana HR', 'hr', { fingerprint_id: '901' });
const itE = await mk(admin, 'R-IT', 'Ivan IT', 'it_admin', { fingerprint_id: '902' });
const supE = await mk(admin, 'R-SUP', 'Sara Supervisor', 'supervisor', { fingerprint_id: '903' });
const empE = await mk(admin, 'R-EMP', 'Eli Employee', 'employee', { fingerprint_id: '904' });
const tgt = await mk(admin, 'R-TGT', 'Tess Target');   // the account whose password and login the matrix changes
check('admin can create an IT admin', itE.status === 200 && itE.id, itE);
await call('POST', '/api/departments', { id: sales, name: 'Sales', supervisor_id: supE.id }, admin);
const hr = await own('R-HR', hrE.temp_password), it = await own('R-IT', itE.temp_password);
const sup = await own('R-SUP', supE.temp_password), emp = await own('R-EMP', empE.temp_password);
check('IT admin logs in and is it_admin', (await call('GET', '/api/me', null, it)).role === 'it_admin', null);
const T = { admin, hr, it, sup, emp };

// Something real to point the endpoints at.
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'R1' }, admin);
const day = weekdayBefore(today, 2);
await fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: [['904', '08:40'], ['904', '19:30']].map(([fingerprint_id, t]) => ({ fingerprint_id, time: `${day} ${t}:00` })) }) });
await call('POST', '/api/attendance/reprocess', { from: day, to: day }, admin);
const att = await q1('SELECT id, overtime_status FROM attendance WHERE employee_id=$1 AND date=$2', [empE.id, day]);
const setup = await call('GET', '/api/setup', null, admin);
const annual = setup.leave_types.find(t => t.name === 'Annual').id;
const lv = nextWeekday(addDays(today, 10));
const leave = await call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: lv, end_date: lv, reason: 'Family' }, emp);
const perm = await call('POST', '/api/permissions', { date: nextWeekday(today), from: '10:00', to: '11:00', reason: 'Bank' }, emp);
const corr = await call('POST', '/api/corrections', { date: day, requested_in: '08:30', reason: 'Reader' }, emp);
const exc = await q1("SELECT id FROM attendance_exceptions WHERE employee_id=$1 LIMIT 1", [empE.id]);
check('setup: requests, overtime and a reader are there', leave.id && perm.id && corr.id && att?.overtime_status === 'pending' && dev.id, { leave, perm, corr, att });

// ---------- The matrix: who may call what ----------
// expect: the roles that are let through. Everyone else must get 403. "Through" means anything but 403
// (a 400 or 404 from the handler still shows the role check let the call in).
const settings = await call('GET', '/api/settings', null, admin);
let bump = 0;   // a value that really changes each time, so the settings check sees a change
const ROLES = ['admin', 'hr', 'it', 'sup', 'emp'];
const rows = [
  // Technical: IT admin and admin only
  ['tech', 'GET', '/api/devices', null, ['admin', 'it']],
  ['tech', 'GET', `/api/devices/${dev.id}/log`, null, ['admin', 'it']],
  ['tech', 'POST', '/api/devices', () => ({ name: 'X', serial_no: 'S' + Math.random() }), ['admin', 'it']],
  ['tech', 'PUT', `/api/devices/${dev.id}/local-ip`, { local_ip: '' }, ['admin', 'it']],
  ['tech', 'POST', `/api/devices/${dev.id}/check`, {}, ['admin', 'it']],
  ['tech', 'PUT', `/api/devices/${dev.id}/pull`, { enabled: false }, ['admin', 'it']],
  ['tech', 'POST', `/api/devices/${dev.id}/pull`, {}, ['admin', 'it']],
  ['tech', 'GET', `/api/devices/${dev.id}/people`, null, ['admin', 'it']],
  ['tech', 'DELETE', '/api/devices/999999', null, ['admin', 'it']],
  ['tech', 'POST', '/api/punches/import', { csv: 'nothing' }, ['admin', 'it']],
  ['tech', 'GET', '/api/punches/unknown', null, ['admin', 'it']],
  ['tech', 'POST', '/api/branches', () => ({ name: 'Office ' + Math.random() }), ['admin', 'it']],
  ['tech', 'GET', '/api/audit', null, ['admin', 'it']],
  ['tech', 'GET', '/api/system/backup', null, ['admin', 'it']],
  ['tech', 'POST', '/api/system/backup', {}, ['admin', 'it']],
  ['tech', 'POST', '/api/system/backup/verify', {}, ['admin', 'it']],
  ['tech', 'PUT', '/api/settings', () => ({ device_alert_min: String(30 + ++bump) }), ['admin', 'it']],
  ['tech', 'PUT', '/api/settings', () => ({ device_max_age_days: String(90 + ++bump) }), ['admin', 'it']],
  ['tech', 'POST', `/api/employees/${tgt.id}/reset-password`, {}, ['admin', 'it']],
  ['tech', 'POST', `/api/employees/${tgt.id}/login`, { enabled: true }, ['admin', 'it']],
  // HR work: HR and admin only
  ['hr', 'POST', '/api/attendance', { employee_id: empE.id, date: day, status: 'present', check_in: '08:30', check_out: '17:30' }, ['admin', 'hr']],
  ['hr', 'POST', '/api/attendance/reprocess', { from: day, to: day }, ['admin', 'hr']],
  ['hr', 'PUT', '/api/settings', () => ({ grace_min: String(10 + ++bump) }), ['admin', 'hr']],
  ['hr', 'PUT', '/api/settings', () => ({ overtime_min: String(30 + ++bump) }), ['admin', 'hr']],
  ['hr', 'PUT', '/api/settings', () => ({ half_day_min: String(120 + ++bump) }), ['admin', 'hr']],
  ['hr', 'PUT', `/api/shifts/${setup.shifts[0].id}/days`, { days: setup.shift_days.map(d => ({ weekday: d.weekday, start: '08:45', end: d.weekday === 6 ? '12:30' : '17:30' })) }, ['admin', 'hr']],
  ['hr', 'POST', '/api/holidays', () => ({ date: `2031-0${1 + (++bump % 9)}-15`, name: 'Test day' }), ['admin', 'hr']],
  ['hr', 'POST', '/api/leave-types', () => ({ name: 'Study ' + Math.random(), days_per_year: 2 }), ['admin', 'hr']],
  ['hr', 'POST', '/api/departments', () => ({ name: 'Dept ' + Math.random() }), ['admin', 'hr']],
  ['hr', 'PUT', `/api/employees/${empE.id}/schedule`, { days: [] }, ['admin', 'hr']],
  ['hr', 'POST', `/api/employees/${empE.id}/probation`, { decision: 'nothing' }, ['admin', 'hr']],
  ['hr', 'POST', `/api/employees/${empE.id}/status`, {}, ['admin', 'hr']],
  ['hr', 'PUT', '/api/leave/balances', { employee_id: empE.id, leave_type_id: annual, year: +today.slice(0, 4), entitled: 16 }, ['admin', 'hr']],
  // Settling exceptions: HR, admin and supervisors; never IT admin
  ['settle', 'POST', `/api/attendance/exceptions/${exc?.id || 999999}/review`, { on: false }, ['admin', 'hr', 'sup']],
  ['settle', 'POST', '/api/attendance/exceptions/bulk', { ids: [], action: 'review' }, ['admin', 'hr', 'sup']],
  // Reading what HR reads: IT admin too
  ['read', 'GET', '/api/dashboard/team', null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', `/api/attendance/day?date=${day}`, null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', '/api/attendance/week', null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', '/api/attendance/today', null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', '/api/leave/calendar', null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', `/api/reports/month?month=${today.slice(0, 7)}`, null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', '/api/attendance/exceptions', null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', `/api/employees/${empE.id}/profile`, null, ['admin', 'hr', 'it', 'sup']],
  ['read', 'GET', `/api/employees/${empE.id}/history`, null, ['admin', 'hr', 'it']],
  ['read', 'GET', '/api/settings', null, ['admin', 'hr', 'it']],
];
const summary = {};
for (const [kind, method, path, body, through] of rows) {
  for (const role of ROLES) {
    const r = await call(method, path, typeof body === 'function' ? body() : body, T[role]);
    const ok = through.includes(role) ? r.status !== 403 : r.status === 403;
    (summary[kind] ||= { pass: 0, fail: 0 })[ok ? 'pass' : 'fail']++;
    if (!ok) check(`${kind}: ${role} ${method} ${path} -> ${through.includes(role) ? 'let through' : '403'}`, false, r);
  }
}
for (const [kind, s] of Object.entries(summary)) check(`matrix ${kind}: ${s.pass} of ${s.pass + s.fail} role/endpoint pairs as expected`, s.fail === 0, s);
// The refusals say who can do it, in plain words.
check('HR on a reader endpoint is told to ask IT', (await call('GET', '/api/devices', null, hr)).error === IT_ONLY, null);
check('IT admin fixing a record is told to ask HR', (await call('POST', '/api/attendance', { employee_id: empE.id, date: day }, it)).error === HR_ONLY, null);
check('IT admin changing the grace period is told to ask HR', (await call('PUT', '/api/settings', { grace_min: '99' }, it)).error === HR_ONLY, null);
check('HR changing a reader rule is told to ask IT', (await call('PUT', '/api/settings', { device_alert_min: '99' }, hr)).error === IT_ONLY, null);
check('a refused settings change saves nothing', (await call('GET', '/api/settings', null, admin)).device_alert_min !== '99' && (await call('GET', '/api/settings', null, admin)).grace_min !== '99', null);
// HR's screen sends the reader values back unchanged with its own: that is not a change, so it is saved.
const all = await call('GET', '/api/settings', null, hr);
const hrSave = await call('PUT', '/api/settings', { ...all, list: undefined, status: undefined, grace_min: '12' }, hr);
check('HR saving the whole list with reader values unchanged works', hrSave.status === 200 && hrSave.grace_min === '12', hrSave);
check('a refusal is written to the change history', !!(await q1("SELECT 1 FROM audit_log WHERE action = 'denied' AND user_id = $1", [hrE.id])), null);

// ---------- Decisions: IT admin is never an approver ----------
const decide = [
  ['leave', `/api/leave/requests/${leave.id}/decide`, { approve: true }],
  ['permission', `/api/permissions/${perm.id}/decide`, { approve: true }],
  ['overtime', `/api/overtime/${att.id}/decide`, { approve: true, minutes: 60 }],
  ['correction', `/api/corrections/${corr.id}/decide`, { approve: true }],
];
for (const [what, path, body] of decide) {
  const r = await call('POST', path, body, it);
  check(`IT admin cannot decide ${what} (403)`, r.status === 403 && /IT admin does not decide/.test(r.error), r);
}
const bulk = await call('POST', '/api/approvals/bulk', { approve: true, items: [{ kind: 'leave', id: leave.id }] }, it);
check('IT admin cannot bulk-approve (403)', bulk.status === 403, bulk);
check('IT admin has nothing waiting on Approvals', ((await call('GET', '/api/approvals', null, it)).items || []).length === 0, null);
check('IT admin cannot see decided requests (403)', (await call('GET', '/api/approvals/decided', null, it)).status === 403, null);
check('IT admin cannot be made a department supervisor', (await call('POST', '/api/departments', { id: sales, name: 'Sales', supervisor_id: itE.id }, admin)).status === 400, null);
// Even if an IT admin already supervises a department (set before the role changed), requests go to HR.
const ops = (await call('POST', '/api/departments', { name: 'Ops', supervisor_id: supE.id }, admin)).id;
await q('UPDATE departments SET supervisor_id=$1 WHERE id=$2', [itE.id, ops]);
const opsE = await mk(admin, 'R-OPS', 'Omar Ops', 'employee', { department_id: ops });
const ap = await call('GET', `/api/approvers?employee_id=${opsE.id}`, null, admin);
const names = JSON.stringify(ap.names || []);
check('a department "supervised" by an IT admin goes to HR', ap.via === 'hr' && !names.includes('Ivan IT') && names.includes('Hana HR'), ap);
const supDecides = await call('POST', `/api/leave/requests/${leave.id}/decide`, { approve: true }, sup);
check('the request the employee made is still decided by their supervisor', supDecides.status === 200, supDecides);
check('delegation to an IT admin is refused', (await call('POST', '/api/delegations', { to_id: itE.id, start_date: today, end_date: today }, sup)).status === 400, null);

// ---------- Accounts ----------
// HR adds people as employees and gets their first password; it cannot choose or change a role.
const hrNew = await mk(hr, 'R-NEW1', 'Nati New');
check('HR adds an employee and gets the starting password', hrNew.status === 200 && !!hrNew.temp_password, hrNew);
check('HR cannot add someone with another role', (await mk(hr, 'R-NEW2', 'Nadia New', 'supervisor')).status === 403, null);
const hrRole = await call('PUT', `/api/employees/${hrNew.id}`, { employee_no: 'R-NEW1', full_name: 'Nati New', role: 'hr' }, hr);
check('HR cannot change a role', hrRole.status === 403 && /Only IT/.test(hrRole.error), hrRole);
check('HR can still edit the person (same role)', (await call('PUT', `/api/employees/${hrNew.id}`, { employee_no: 'R-NEW1', full_name: 'Nati Newman', role: 'employee', department_id: sales }, hr)).status === 200, null);
check('HR cannot reset a password', (await call('POST', `/api/employees/${hrNew.id}/reset-password`, {}, hr)).status === 403, null);
check('HR cannot switch a login off', (await call('POST', `/api/employees/${hrNew.id}/login`, { enabled: false }, hr)).status === 403, null);
// IT admin: creates accounts with roles (not admin), changes roles (not its own, not an admin's).
const itNew = await mk(it, 'R-NEW3', 'Tigist New', 'hr');
check('IT admin creates an HR account', itNew.status === 200 && (await q1('SELECT role FROM employees WHERE id=$1', [itNew.id])).role === 'hr', itNew);
check('IT admin creates another IT admin', (await mk(it, 'R-NEW4', 'Yonas New', 'it_admin')).status === 200, null);
const itAdmin = await mk(it, 'R-NEW5', 'Abel New', 'admin');
check('IT admin cannot create an administrator', itAdmin.status === 403, itAdmin);
check('admin can create an administrator', (await mk(admin, 'R-NEW6', 'Second Admin', 'admin')).status === 200, null);
const toSup = await call('PUT', `/api/employees/${hrNew.id}`, { employee_no: 'R-NEW1', full_name: 'Changed By IT', role: 'supervisor', phone: '0911' }, it);
const after = await q1('SELECT full_name, role, phone FROM employees WHERE id=$1', [hrNew.id]);
check('IT admin changes a role', toSup.status === 200 && after.role === 'supervisor', { toSup, after });
check('IT admin cannot change HR details at the same time (name, phone kept)', after.full_name === 'Nati Newman' && after.phone === null, after);
check('IT admin cannot make someone an administrator', (await call('PUT', `/api/employees/${hrNew.id}`, { employee_no: 'R-NEW1', full_name: 'x', role: 'admin' }, it)).status === 403, null);
const ownRole = await call('PUT', `/api/employees/${itE.id}`, { employee_no: 'R-IT', full_name: 'Ivan IT', role: 'hr' }, it);
check('IT admin cannot change its own role', ownRole.status === 403 && /own role/.test(ownRole.error), ownRole);
check('...and is still an IT admin', (await q1('SELECT role FROM employees WHERE id=$1', [itE.id])).role === 'it_admin', null);
check('IT admin cannot change an administrator', (await call('PUT', `/api/employees/${adminId}`, { employee_no: 'ADMIN', full_name: 'System Administrator', role: 'employee' }, it)).status === 403, null);
check('IT admin cannot reset an administrator\'s password', (await call('POST', `/api/employees/${adminId}/reset-password`, {}, it)).status === 403, null);
check('IT admin cannot end an employment (HR)', (await call('POST', `/api/employees/${hrNew.id}/status`, { active: false, reason: 'Resigned' }, it)).status === 403, null);
const reset = await call('POST', `/api/employees/${hrNew.id}/reset-password`, {}, it);
check('IT admin resets a password', reset.status === 200 && !!reset.temp_password, reset);
// Import: HR may add employees only; IT may give roles.
const csv = role => `employee_id,full_name,role\nR-IMP-${role},Imported ${role},${role}`;
const hrImp = await call('POST', '/api/employees/import', { csv: csv('supervisor'), dry_run: true }, hr);
check('HR importing a supervisor is refused on that line', hrImp.invalid === 1 && /Only IT/.test(JSON.stringify(hrImp.rows)), hrImp);
check('HR importing employees is fine', (await call('POST', '/api/employees/import', { csv: csv('employee'), dry_run: true }, hr)).invalid === 0, null);
check('IT admin importing a supervisor is fine', (await call('POST', '/api/employees/import', { csv: csv('supervisor'), dry_run: true }, it)).invalid === 0, null);

// ---------- Login switch ----------
const offTk = await own('R-NEW1', reset.temp_password);
const off = await call('POST', `/api/employees/${hrNew.id}/login`, { enabled: false }, it);
check('IT admin switches a login off', off.status === 200 && off.login_disabled === true, off);
check('their open session ends', (await call('GET', '/api/me', null, offTk)).status === 401, null);
const refusedLogin = await call('POST', '/api/auth/login', { username: 'R-NEW1', password: reset.temp_password + '-own' });
check('they cannot log in, and are told why', refusedLogin.status === 403 && /switched off/.test(refusedLogin.error), refusedLogin);
check('a wrong password still says only "wrong"', (await call('POST', '/api/auth/login', { username: 'R-NEW1', password: 'not-it-at-all' })).status === 401, null);
const still = await q1('SELECT active, left_on, employment_status FROM employees WHERE id=$1', [hrNew.id]);
check('their employment is untouched', still.active === true && still.left_on === null, still);
check('the employee list shows the login is off', (await call('GET', '/api/employees', null, hr)).list.find(e => e.id === hrNew.id)?.login_disabled === true, null);
check('IT admin switches it back on', (await call('POST', `/api/employees/${hrNew.id}/login`, { enabled: true }, it)).login_disabled === false, null);
check('they can log in again', (await call('POST', '/api/auth/login', { username: 'R-NEW1', password: reset.temp_password + '-own' })).status === 200, null);
check('IT admin cannot switch off its own login', (await call('POST', `/api/employees/${itE.id}/login`, { enabled: false }, it)).status === 403, null);
check('IT admin cannot switch off an administrator', (await call('POST', `/api/employees/${adminId}/login`, { enabled: false }, it)).status === 403, null);

// ---------- Change history: who created which account, changed which role, reset which password ----------
const log = async action => q('SELECT user_id, entity_id, old_value, new_value FROM audit_log WHERE action=$1 ORDER BY id', [action]);
check('account creation recorded with who did it', (await log('account-created')).some(a => a.user_id === itE.id && a.entity_id === String(itNew.id) && a.new_value.role === 'hr'), await log('account-created'));
check('account created by HR recorded too', (await log('account-created')).some(a => a.user_id === hrE.id && a.entity_id === String(hrNew.id)), null);
check('role change recorded: before, after and who', (await log('role-change')).some(a => a.user_id === itE.id && a.entity_id === String(hrNew.id) && a.old_value.role === 'employee' && a.new_value.role === 'supervisor'), await log('role-change'));
check('no role-change entry when the role stays the same', !(await log('role-change')).some(a => a.user_id === hrE.id), null);
check('password reset recorded with who did it', (await log('reset-password')).some(a => a.user_id === itE.id && a.entity_id === String(hrNew.id)), null);
check('login off and on recorded', (await log('login-off')).some(a => a.user_id === itE.id) && (await log('login-on')).some(a => a.user_id === itE.id), null);

// ---------- Reader notices go to IT, not HR ----------
await q('DELETE FROM notifications');
const { tellHr } = await import('../src/devices.js');
await tellHr('A fingerprint reader is not connected', 'Door: test', 'roles-test-reader');
const told = (await q('SELECT employee_id FROM notifications')).map(n => n.employee_id);
check('a reader problem is sent to IT admin and admin, not HR', told.includes(itE.id) && told.includes(adminId) && !told.includes(hrE.id), told);

await pool.end();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll role checks passed');
process.exit(failed ? 1 : 0);
