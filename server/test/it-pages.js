// IT pages: "User management" and "Monitor" (IT admin and administrator only; 403 for everyone else), the
// role / password / login rules (unchanged: IT admin cannot touch an administrator's account, give the
// administrator role or change its own role), sessions (recorded at login and on requests at most once a minute,
// signed out by IT, kept 30 days), and the "only one account can reset passwords" warning.
// Run through the test runner: node --env-file=.env test/run.js it-pages.js
import crypto from 'node:crypto';
import { q, q1 } from '../src/db.js';

const B = process.env.BASE || 'http://localhost:4100';
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) TradeEthiopiaAttendance/1.4.0 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36 TradeEthiopiaAttendanceDesktop/1.4.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const call = async (method, p, body, tk, ua = EDGE) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'user-agent': ua, ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const login = async (username, password, ua = EDGE) => (await call('POST', '/api/auth/login', { username, password }, null, ua)).token;

// ---------- People ----------
const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD });
const admin = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const adminId = (await call('GET', '/api/me', null, admin)).id;

// Only the built-in administrator can reset passwords so far.
let u = await call('GET', '/api/users', null, admin);
check('one account can reset passwords: the warning shows', u.resetters === 1 && u.warning === 'Add a second account that can reset passwords, so nobody gets locked out.', [u.resetters, u.warning]);

const dept = (await call('POST', '/api/departments', { name: 'IT pages' }, admin)).id;
const mk = (no, name, role) => call('POST', '/api/employees', { employee_no: no, full_name: name, role, department_id: dept, hire_date: '2024-01-01', on_probation: false }, admin);
const own = async (no, temp, ua) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, await login(no, temp, ua), ua)).token;
const people = {};
for (const [no, name, role] of [['U-HR', 'Hana HR', 'hr'], ['U-IT', 'Ivan IT', 'it_admin'], ['U-SUP', 'Sara Supervisor', 'supervisor'], ['U-EMP', 'Eli Employee', 'employee'], ['U-MG', 'Mulu Management', 'management'], ['U-X', 'Xavier Spare', 'employee']])
  people[no] = await mk(no, name, role);
const tk = {
  hr: await own('U-HR', people['U-HR'].temp_password), it: await own('U-IT', people['U-IT'].temp_password, DESKTOP), sup: await own('U-SUP', people['U-SUP'].temp_password),
  emp: await own('U-EMP', people['U-EMP'].temp_password, ANDROID), mg: await own('U-MG', people['U-MG'].temp_password),
};
const itId = people['U-IT'].id, empId = people['U-EMP'].id, spareId = people['U-X'].id;

u = await call('GET', '/api/users', null, tk.it, DESKTOP);
check('a second account that can reset passwords: no warning', u.resetters === 2 && u.warning === null, [u.resetters, u.warning]);
check('counts per role', u.by_role.admin === 1 && u.by_role.it_admin === 1 && u.by_role.hr === 1 && u.by_role.employee === 2, u.by_role);
const rowOf = id => u.users.find(x => x.id === id);
check('the table has name, employee ID, department, role, login on/off, last login, must-change-password', (() => {
  const r = rowOf(empId);
  return r.full_name === 'Eli Employee' && r.employee_no === 'U-EMP' && r.department === 'IT pages' && r.role === 'employee' && r.login_disabled === false
    && !!r.last_login && r.must_change_password === false && rowOf(spareId).must_change_password === true && !rowOf(spareId).last_login;
})(), rowOf(empId));
check('never a password, a hash or a key in the table', !/password_hash|temp_password|token_version|api_key|pull_secret/.test(JSON.stringify(u)), null);
check('IT admin: the administrator\'s row offers no role, password or login change', (r => !r.can_role && !r.can_reset && !r.can_login)(rowOf(adminId)), rowOf(adminId));
check('IT admin: its own row offers no role change and no login switch', (r => !r.can_role && !r.can_login && r.can_reset)(rowOf(itId)), rowOf(itId));
check('IT admin: the administrator role is not offered', !u.roles_offered.includes('admin') && u.roles_offered.includes('it_admin'), u.roles_offered);
const ua = await call('GET', '/api/users', null, admin);
check('administrator: everything is offered, all roles', ua.roles_offered.includes('admin') && (r => r.can_role && r.can_reset && r.can_login)(ua.users.find(x => x.id === itId)), null);

// ---------- 403 for everyone else, on every new endpoint ----------
const anySession = (await q1('SELECT id FROM sessions WHERE employee_id=$1 AND ended_at IS NULL ORDER BY id LIMIT 1', [empId])).id;
const endpoints = [['GET', '/api/users'], ['GET', '/api/monitor'], ['GET', '/api/sessions'], ['POST', `/api/sessions/${anySession}/end`], ['POST', `/api/employees/${spareId}/role`, { role: 'supervisor' }],
  ['POST', `/api/employees/${spareId}/reset-password`, {}], ['POST', `/api/employees/${spareId}/login`, { enabled: false }]];
for (const [who, t] of [['HR', tk.hr], ['supervisor', tk.sup], ['employee', tk.emp], ['management', tk.mg]])
  for (const [m, p, b] of endpoints) check(`${who} refused (403): ${m} ${p.replace(/\d+/, ':id')}`, (await call(m, p, b, t)).status === 403, null);
check('nothing was changed by the refused calls', (await q1('SELECT role, login_disabled FROM employees WHERE id=$1', [spareId])).role === 'employee'
  && !(await q1('SELECT ended_at FROM sessions WHERE id=$1', [anySession])).ended_at, null);
check('no login: refused (401)', (await call('GET', '/api/users')).status === 401 && (await call('GET', '/api/monitor')).status === 401, null);

// ---------- The rules, unchanged ----------
const auditCount = async (action, id) => (await q1('SELECT count(*)::int AS n FROM audit_log WHERE action=$1 AND entity_id=$2', [action, String(id)])).n;
let r = await call('POST', `/api/employees/${adminId}/role`, { role: 'hr' }, tk.it);
check('IT admin cannot change the administrator\'s role', r.status === 403 && (await q1('SELECT role FROM employees WHERE id=$1', [adminId])).role === 'admin', r);
r = await call('POST', `/api/employees/${spareId}/role`, { role: 'admin' }, tk.it);
check('IT admin cannot give the administrator role', r.status === 403 && /administrator/.test(r.error), r);
r = await call('POST', `/api/employees/${itId}/role`, { role: 'admin' }, tk.it);
check('IT admin cannot change its own role', r.status === 403, r);
r = await call('POST', `/api/employees/${itId}/role`, { role: 'hr' }, tk.it);
check('...not even to a lower one', r.status === 403 && (await q1('SELECT role FROM employees WHERE id=$1', [itId])).role === 'it_admin', r);
check('IT admin cannot set the administrator\'s password', (await call('POST', `/api/employees/${adminId}/reset-password`, {}, tk.it)).status === 403, null);
check('IT admin cannot switch the administrator\'s login off', (await call('POST', `/api/employees/${adminId}/login`, { enabled: false }, tk.it)).status === 403, null);
check('an unknown role is refused', (await call('POST', `/api/employees/${spareId}/role`, { role: 'boss' }, tk.it)).status === 400, null);
r = await call('POST', `/api/employees/${spareId}/role`, { role: 'supervisor' }, tk.it);
check('IT admin changes an employee to supervisor', r.ok && (await q1('SELECT role FROM employees WHERE id=$1', [spareId])).role === 'supervisor', r);
const rc = await q1(`SELECT old_value, new_value, user_id FROM audit_log WHERE action='role-change' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [String(spareId)]);
check('...written to Change history (who, from, to)', rc && rc.user_id === itId && rc.old_value.role === 'employee' && rc.new_value.role === 'supervisor', rc);
const before = await q1('SELECT full_name, email, department_id, employee_no FROM employees WHERE id=$1', [spareId]);
check('changing only the role keeps the rest of the record', before.full_name === 'Xavier Spare' && before.department_id === dept && before.employee_no === 'U-X', before);
r = await call('POST', `/api/employees/${spareId}/role`, { role: 'admin' }, admin);
check('the administrator can give the administrator role', r.ok && (await q1('SELECT role FROM employees WHERE id=$1', [spareId])).role === 'admin', r);
check('...and change an IT admin\'s role', (await call('POST', `/api/employees/${itId}/role`, { role: 'hr' }, admin)).ok && (await call('POST', `/api/employees/${itId}/role`, { role: 'it_admin' }, admin)).ok, null);
await call('POST', `/api/employees/${spareId}/role`, { role: 'employee' }, admin);
r = await call('POST', `/api/employees/${spareId}/reset-password`, {}, tk.it);
check('reset password: the new starting password is given once', typeof r.temp_password === 'string' && r.temp_password.length >= 6 && await auditCount('reset-password', spareId) === 1, r);
check('...and is never in the table afterwards', !JSON.stringify(await call('GET', '/api/users', null, tk.it)).includes(r.temp_password), null);
r = await call('POST', `/api/employees/${spareId}/login`, { enabled: false }, tk.it);
check('switch login off, written to Change history', r.login_disabled === true && await auditCount('login-off', spareId) === 1, r);
await call('POST', `/api/employees/${spareId}/login`, { enabled: true }, tk.it);
check('switch it on again', !(await q1('SELECT login_disabled FROM employees WHERE id=$1', [spareId])).login_disabled && await auditCount('login-on', spareId) === 1, null);

// The warning comes back when the second account that can reset passwords cannot log in.
await call('POST', `/api/employees/${itId}/login`, { enabled: false }, admin);
u = await call('GET', '/api/users', null, admin);
check('the IT admin\'s login switched off: the warning is back', u.resetters === 1 && !!u.warning, [u.resetters, u.warning]);
await call('POST', `/api/employees/${itId}/login`, { enabled: true }, admin);
tk.it = await login('U-IT', people['U-IT'].temp_password + '-own', DESKTOP);

// ---------- Sessions ----------
const empSessions = await q('SELECT * FROM sessions WHERE employee_id=$1 ORDER BY id', [empId]);
check('a session is recorded at login, with the address and the device, never the token', empSessions.length >= 1 && empSessions.at(-1).ip && /Android/.test(empSessions.at(-1).user_agent)
  && empSessions.every(s => s.token_hash.length === 64 && s.token_hash !== tk.emp), empSessions.at(-1));
let s = (await call('GET', '/api/sessions', null, tk.it, DESKTOP)).list;
const empNow = s.find(x => x.employee_id === empId && x.state !== 'ended');
check('IT sees who is logged in: name, address, device, last activity', empNow && empNow.full_name === 'Eli Employee' && empNow.device === 'Chrome on Android' && empNow.ip && empNow.last_seen && empNow.state === 'active', empNow);
check('the desktop app is recognised', s.some(x => x.employee_id === itId && x.device === 'Desktop app (Windows)' && x.desktop_app), s.filter(x => x.employee_id === itId));
check('the IT admin\'s session from before its login was switched off is shown as ended', s.some(x => x.employee_id === itId && x.state === 'ended'), s.filter(x => x.employee_id === itId).map(x => x.ended));
const seen0 = (await q1('SELECT last_seen FROM sessions WHERE id=$1', [empNow.id])).last_seen;
await call('GET', '/api/me', null, tk.emp, ANDROID); await call('GET', '/api/me', null, tk.emp, ANDROID);
check('requests within a minute do not write the session again', +(await q1('SELECT last_seen FROM sessions WHERE id=$1', [empNow.id])).last_seen === +seen0, null);
await q("UPDATE sessions SET last_seen = now() - interval '2 minutes' WHERE id=$1", [empNow.id]);
await call('GET', '/api/me', null, tk.emp, ANDROID);
check('after a minute the next request updates last activity', Date.now() - new Date((await q1('SELECT last_seen FROM sessions WHERE id=$1', [empNow.id])).last_seen) < 10000, null);

// A second session for the same person, which must survive when the first is signed out.
const emp2 = await login('U-EMP', people['U-EMP'].temp_password + '-own', EDGE);
check('the same person logged in twice = two sessions', (await q1('SELECT count(*)::int AS n FROM sessions WHERE employee_id=$1 AND ended_at IS NULL', [empId])).n >= 2, null);
r = await call('POST', `/api/sessions/${empNow.id}/end`, {}, tk.it, DESKTOP);
check('IT signs a session out', r.ok, r);
r = await call('GET', '/api/me', null, tk.emp, ANDROID);
check('...that session stops working at once', r.status === 401 && /signed out/.test(r.error), r);
check('...the person\'s other session keeps working', (await call('GET', '/api/me', null, emp2)).status === 200, null);
check('...and it is written to Change history', await auditCount('session-end', empId) === 1, null);
s = (await call('GET', '/api/sessions', null, tk.it, DESKTOP)).list;
check('...and shown as signed out by IT, with who did it', (x => x?.state === 'ended' && x.ended === 'signed out by IT' && x.ended_by === 'Ivan IT')(s.find(x => x.id === empNow.id)), s.find(x => x.id === empNow.id));
const adminSession = (await q1('SELECT id FROM sessions WHERE employee_id=$1 AND ended_at IS NULL ORDER BY id DESC LIMIT 1', [adminId])).id;
r = await call('POST', `/api/sessions/${adminSession}/end`, {}, tk.it, DESKTOP);
check('IT admin cannot sign out an administrator', r.status === 403 && (await call('GET', '/api/me', null, admin)).status === 200, r);
check('the administrator\'s session row offers no sign-out to IT', s.filter(x => x.employee_id === adminId && x.state !== 'ended').every(x => !x.can_end), null);
check('an unknown session: 404', (await call('POST', '/api/sessions/999999/end', {}, tk.it, DESKTOP)).status === 404, null);
await call('POST', '/api/auth/logout', {}, emp2);
check('logging out ends the session on the server too', (await call('GET', '/api/me', null, emp2)).status === 401
  && (await q1('SELECT ended_reason FROM sessions WHERE ended_at IS NOT NULL AND employee_id=$1 ORDER BY ended_at DESC LIMIT 1', [empId])).ended_reason === 'logged out', null);
// A token from before sessions were recorded (no row yet) gets one on its first request.
await q('DELETE FROM sessions WHERE employee_id=$1', [people['U-HR'].id]);
await call('GET', '/api/me', null, tk.hr);
check('a token from before this version gets its session row on its next request', (await q1('SELECT count(*)::int AS n FROM sessions WHERE employee_id=$1', [people['U-HR'].id])).n === 1, null);
// Kept 30 days.
await q(`INSERT INTO sessions (token_hash, employee_id, started_at, last_seen) VALUES ($1, $2, now() - interval '40 days', now() - interval '31 days')`, [crypto.randomBytes(32).toString('hex'), empId]);
const { forgetOldSessions, describeAgent } = await import('../src/sessions.js');
await forgetOldSessions();
check('sessions older than 30 days are removed', !(await q1(`SELECT 1 FROM sessions WHERE last_seen < now() - interval '30 days'`)), null);
check('device names', describeAgent(EDGE) === 'Edge on Windows' && describeAgent(ANDROID) === 'Chrome on Android' && describeAgent(DESKTOP) === 'Desktop app (Windows)'
  && describeAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1') === 'Safari on iPhone/iPad'
  && describeAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0') === 'Firefox on Windows' && describeAgent('') === 'Unknown', null);

// ---------- Monitor ----------
const dev = await call('POST', '/api/devices', { name: 'Main door', serial_no: 'DS-MON-1' }, admin);
await fetch(`${B}/api/devices/report`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key }, body: JSON.stringify({ reports: [{
  id: crypto.randomUUID(), at: new Date().toISOString(), version: '2026-12-25.2', host: 'OFFICE-PC', relay_ip: '192.168.100.20', started_at: new Date().toISOString(),
  reader_url: 'http://192.168.100.44', reader_ok: true, reader_ok_at: new Date().toISOString(), reader_ip: '192.168.100.44', reader_dhcp: true, reader_model: 'DS-K1T341AM', reader_serial: 'SER123' }] }) });
const m = await call('GET', '/api/monitor', null, tk.it, DESKTOP);
const md = m.devices?.find(d => d.id === dev.id);
check('Monitor: the reader with address, model, serial, status, last contact, punches today', md && md.ip === '192.168.100.44' && md.model === 'DS-K1T341AM' && md.reader_serial === 'SER123'
  && md.serial_no === 'DS-MON-1' && typeof md.punches_today === 'number' && md.state_text && 'last_contact' in md, md);
check('Monitor: DHCP warning on the reader', md.dhcp === true && /DHCP/.test(md.address_note || ''), md);
check('Monitor: the office computer with its name, address, relay version, status, last report', (x => x && x.host === 'OFFICE-PC' && x.ip === '192.168.100.20' && x.version === '2026-12-25.2'
  && !x.version_old && x.status === 'green' && x.last_report)(m.relay?.[0]), m.relay);
check('Monitor: sessions included', Array.isArray(m.sessions) && m.sessions.length > 0, null);
check('Monitor: never a device key or a reader password', !JSON.stringify(m).includes(dev.api_key) && !/api_key|pull_secret|token_hash|user_agent/.test(JSON.stringify(m)), null);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll IT page checks passed');
process.exit(failed ? 1 : 0);
