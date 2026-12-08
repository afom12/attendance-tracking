// Exceptions workflow: details, under review, fixing without a reason (breaks included), resolved status,
// audit history, original punches kept, and the effect on the dashboard counts and the monthly report.
// Run through the test runner: node --env-file=.env test/run.js exceptions.js
const B = process.env.BASE || 'http://localhost:4100';
let token = '', failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, path, body, tk = token) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const eat = (d = new Date()) => new Date(d.getTime() + 3 * 36e5);
const today = eat().toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const wd = s => new Date(s + 'T00:00:00Z').getUTCDay();
const hm = ts => ts ? eat(new Date(ts)).toISOString().slice(11, 16) : null;

const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }, '');
token = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const me = await call('GET', '/api/me');
check('logged in as the administrator', !!token && me.id, null);

// A recent weekday (Monday to Friday) at least two days ago, so the day is over.
let day = addDays(today, -2); while (wd(day) === 0 || wd(day) === 6) day = addDays(day, -1);
const sales = (await call('POST', '/api/departments', { name: 'Sales' })).id, ops = (await call('POST', '/api/departments', { name: 'Operations' })).id;
const mk = (no, name, fp, dept, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, ...extra });
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp }, '')).token)).token;
const liya = await mk('X001', 'Liya Exception', '701', sales, 'employee', { job_title: 'Sales officer' });
const dawit = await mk('X002', 'Dawit Exception', '702', sales);
const meron = await mk('X003', 'Meron Ops Lead', null, ops, 'supervisor', { track_attendance: false });
await call('POST', '/api/departments', { id: ops, name: 'Operations', supervisor_id: meron.id });
const liyaTk = await own('X001', liya.temp_password), meronTk = await own('X003', meron.temp_password);

const dev = await call('POST', '/api/devices', { name: 'Main door', serial_no: 'EX1' });
await fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: [['701', '08:50'], ['702', '14:05']].map(([fingerprint_id, t]) => ({ fingerprint_id, time: `${day} ${t}:00` })) }) });
await call('POST', '/api/attendance/reprocess', { from: day, to: day });

// ---------- The list and the details ----------
let open = (await call('GET', '/api/attendance/exceptions')).list;
const ex = open.find(r => r.employee_id === liya.id && r.date === day), ex2 = open.find(r => r.employee_id === dawit.id && r.date === day);
check('both problems are pending exceptions', ex?.flag === 'missing_out' && ex.exception_status === 'pending' && ex2?.flag === 'missing_in' && ex2.exception_status === 'pending', [ex, ex2]);
const counts0 = await call('GET', '/api/counts');
let d = await call('GET', `/api/attendance/${ex.id}/details`);
check('details: employee name, ID, department and position', d.record.full_name === 'Liya Exception' && d.record.employee_no === 'X001' && d.record.department === 'Sales' && d.record.job_title === 'Sales officer', d.record);
check('details: the scheduled hours of that day', d.schedule?.start_min === 525 && d.schedule.end_min === 1050 && d.schedule.break_start === 750, d.schedule);
check('details: check-in, no check-out, the status and the exception', hm(d.record.check_in) === '08:50' && !d.record.check_out && d.record.status === 'present' && d.record.flag === 'missing_out', d.record);
check('details: every punch with its source and reader', d.punches.length === 1 && d.punches[0].source === 'device' && d.punches[0].device === 'Main door', d.punches);
check('details: not corrected yet, no history', !d.record.manual && d.history.length === 0, d.history);

// ---------- Under review ----------
let r = await call('POST', `/api/attendance/${ex.id}/review`, { on: true });
check('HR marks it under review', r.exception_status === 'under_review', r);
check('...it moves from Pending to Under review', (await call('GET', '/api/attendance/exceptions?state=review')).list.some(x => x.id === ex.id) && !(await call('GET', '/api/attendance/exceptions?state=pending')).list.some(x => x.id === ex.id), null);
d = await call('GET', `/api/attendance/${ex.id}/details`);
check('...and shows who is looking at it', d.record.exception_status === 'under_review' && d.record.review_by_name === me.full_name, d.record);

// ---------- Fix without a reason ----------
r = await call('POST', '/api/attendance', { employee_id: liya.id, date: day, check_in: '08:50', check_out: '17:30' });
check('HR saves the fix with no reason', r.id && r.check_out && !r.flag && r.manual && r.note === null, r);
check('...the day is recalculated (lunch taken off: 08:50-17:30 = 460 min)', r.worked_min === 460 && r.status === 'present', [r.worked_min, r.status]);
check('...and the exception is resolved, by whom, with its original problem', r.resolved_flag === 'missing_out' && r.resolved_by === me.id && r.resolved_at && !r.review_at, r);
open = (await call('GET', '/api/attendance/exceptions')).list;
check('it disappears from the open exceptions', !open.some(x => x.id === ex.id), null);
const resolved = (await call('GET', '/api/attendance/exceptions?state=resolved')).list;
check('...and appears under Resolved', resolved.some(x => x.id === ex.id && x.exception_status === 'resolved' && x.resolved_by_name === me.full_name), resolved);
d = await call('GET', `/api/attendance/${ex.id}/details`);
const fix = d.history.find(h => h.action === 'manual-edit');
check('the history keeps old and new values, who and when, and the kind of correction', fix && fix.by === me.full_name && fix.at && fix.correction === 'Added check-out' && fix.before.check_out === null && hm(fix.after.check_out) === '17:30', fix);
check('the review step is in the history too', d.history.some(h => h.action === 'review'), d.history.map(h => h.action));
check('the original punch is kept unchanged', d.punches.length === 1 && hm(d.punches[0].punched_at) === '08:50', d.punches);
const audit = (await call('GET', '/api/audit')).list.find(a => a.action === 'manual-edit' && +a.entity_id === ex.id);
check('the audit log names the HR user, the employee record and the old and new rows', audit && audit.user_id === me.id && audit.old_value.flag === 'missing_out' && audit.new_value.employee_id === liya.id, audit);

// ---------- Fix with breaks ----------
check('a break-in before the break-out is refused', (await call('POST', '/api/attendance', { employee_id: dawit.id, date: day, check_in: '08:45', break_out: '12:30', break_in: '12:00', check_out: '14:05' })).status === 400, null);
check('a break-in without a break-out is refused', (await call('POST', '/api/attendance', { employee_id: dawit.id, date: day, check_in: '08:45', break_out: '', break_in: '13:30', check_out: '14:05' })).status === 400, null);
check('a break after check-out is refused', (await call('POST', '/api/attendance', { employee_id: dawit.id, date: day, check_in: '08:45', break_out: '14:30', break_in: '14:40', check_out: '14:05' })).status === 400, null);
r = await call('POST', '/api/attendance', { employee_id: dawit.id, date: day, check_in: '08:45', break_out: '12:30', break_in: '13:50', check_out: '14:05' });
check('HR adds the missing check-in and the break', r.id && hm(r.check_in) === '08:45' && hm(r.break_out) === '12:30' && hm(r.break_in) === '13:50' && r.break_min === 80 && r.break_count === 1, r);
check('...worked time takes the 80-minute break off (08:45-14:05 = 320 - 80)', r.worked_min === 240 && r.long_break_min === 20, [r.worked_min, r.long_break_min]);
d = await call('GET', `/api/attendance/${ex2.id}/details`);
check('...recorded as "Added check-in, added break-out, added break-in"', d.history[0]?.correction === 'Added check-in, added break-out, added break-in', d.history[0]);
check('...and the lone 14:05 punch is still there', d.punches.length === 1 && hm(d.punches[0].punched_at) === '14:05', d.punches);

// ---------- Everything else follows ----------
const counts1 = await call('GET', '/api/counts');
check('the exceptions count on the menu drops by two', counts1.exceptions === counts0.exceptions - 2, [counts0.exceptions, counts1.exceptions]);
const team = await call('GET', `/api/dashboard/team?from=${day}&to=${day}`);
check('the dashboard no longer counts them', team.status === 200 && JSON.stringify(team).includes('"missing_out":0') && JSON.stringify(team).includes('"missing_in":0'), team.watch || team);
const m = await call('GET', `/api/reports/month/${liya.id}?month=${day.slice(0, 7)}`), md = m.days.find(x => x.date === day);
check('the monthly report shows the corrected day', md.manual && hm(md.check_out) === '17:30' && md.exception_status === 'resolved' && !md.flag, md);
check('...and its totals: no missing check-out, one corrected day', m.totals.missing_out === 0 && m.totals.corrected_days === 1 && m.totals.resolved_exceptions === 1 && m.totals.open_exceptions === 0, m.totals);
check('a fixed day can be fixed again (the exception stays resolved)', (await call('POST', '/api/attendance', { employee_id: liya.id, date: day, check_in: '08:45', check_out: '17:30' })).resolved_flag === 'missing_out', null);

// ---------- Permissions ----------
check('an employee cannot see exception details', [403, 404].includes((await call('GET', `/api/attendance/${ex.id}/details`, null, liyaTk)).status), null);
check('...nor mark one under review', [403, 404].includes((await call('POST', `/api/attendance/${ex2.id}/review`, { on: true }, liyaTk)).status), null);
check('...nor fix attendance', (await call('POST', '/api/attendance', { employee_id: dawit.id, date: day, check_in: '08:00', check_out: '17:00' }, liyaTk)).status === 403, null);
check('a supervisor of another department cannot open it', (await call('GET', `/api/attendance/${ex.id}/details`, null, meronTk)).status === 404, null);
check('an unknown state is refused', (await call('GET', '/api/attendance/exceptions?state=closed')).status === 400, null);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
