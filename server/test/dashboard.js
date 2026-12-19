// Team dashboard (GET /dashboard/team): the fields of the HR redesign (waiting, coverage, shift, status board)
// and the rule that a day still waiting for reader data is never counted as absent.
// Run through the test runner: node --env-file=.env test/run.js dashboard.js
import { q, pool } from '../src/db.js';
import { toUTC } from '../src/util.js';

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
const weekdayBefore = s => { let d = addDays(s, -1); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, -1); return d; };
const at = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return toUTC(date, h * 60 + m); };
const hm = ts => ts ? eat(new Date(ts)).toISOString().slice(11, 16) : null;

const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }, '');
token = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;

// Two finished weekdays: D1 is fully covered by the reader, D2 ends after the reader's last contact.
const D2 = weekdayBefore(today), D1 = weekdayBefore(D2);
const sales = (await call('POST', '/api/departments', { name: 'Sales' })).id, ops = (await call('POST', '/api/departments', { name: 'Ops' })).id;
const mk = (no, name, fp, dept, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, ...extra });
const ana = await mk('D001', 'Ana OnTime', '901', sales), ben = await mk('D002', 'Ben Late', '902', sales), cai = await mk('D003', 'Cai Away', '903', sales);
const ops1 = await mk('D004', 'Olu Ops', '904', ops);
const sup = await mk('D005', 'Sami Supervisor', null, ops, 'supervisor', { track_attendance: false });
await call('POST', '/api/departments', { id: ops, name: 'Ops', supervisor_id: sup.id });

// D1: Ana in 08:30, break 12:31-13:25, out 17:35; Ben in 09:40, out 17:40; Cai nothing (absent).
// D2: Ana in 08:35 and out 17:31 (the reader's last contact is 15:00, so this departure arrives later in real life,
// but here it is already in); Ben and Cai nothing: their D2 is after the reader's last contact, so it is waiting.
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'DB1' });
const push = list => fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: list.map(([fingerprint_id, date, t]) => ({ fingerprint_id, time: `${date} ${t}:00` })) }) });
await push([['901', D1, '08:30'], ['901', D1, '12:31'], ['901', D1, '13:25'], ['901', D1, '17:35'], ['902', D1, '09:40'], ['902', D1, '17:40'],
  ['904', D1, '08:40'], ['904', D1, '17:32'], ['901', D2, '08:35'], ['901', D2, '17:31']]);
await q('UPDATE devices SET last_sync_at=$2 WHERE id=$1', [dev.id, at(D2, '15:00')]);
for (const day of [D1, D2]) await call('POST', '/api/attendance/reprocess', { from: day, to: day });   // only these two days

const d = await call('GET', '/api/dashboard/team?days=30');
check('the dashboard answers', d.status === 200 && Array.isArray(d.board), d.status);
check('coverage: the reader\'s last contact', d.coverage && new Date(d.coverage).getTime() === at(D2, '15:00').getTime(), d.coverage);
// The dashboard shows TODAY's hours of the first shift (Saturday is a short day with no break; on a day off it
// shows another day of that shift). On Monday-Friday that is 08:45-17:30 with the lunch break from 12:30.
const todayShift = (await q(`SELECT start_min, end_min, break_start, break_end FROM shift_days
  ORDER BY shift_id, (weekday = $1) DESC, weekday LIMIT 1`, [wd(today)]))[0];
const weekday = wd(today) >= 1 && wd(today) <= 5;
check("shift: start, end and break of today's working day", d.shift && ['start_min', 'end_min', 'break_start', 'break_end'].every(k => d.shift[k] === todayShift[k])
  && (!weekday || (d.shift.start_min === 525 && d.shift.end_min === 1050 && d.shift.break_start === 750 && d.shift.break_end != null)), [wd(today), d.shift, todayShift]);
check('board starts 13 days before today', d.board_from === addDays(today, -13), d.board_from);
check('board rows all fall in the last 14 days', d.board.every(b => b.date >= d.board_from && b.date <= d.to), d.board.map(b => b.date));
const cell = (e, date) => d.board.find(b => b.employee_id === e.id && b.date === date);
const a1 = cell(ana, D1), b1 = cell(ben, D1), c1 = cell(cai, D1), b2 = cell(ben, D2), c2 = cell(cai, D2);
check('board: on time, with check-in, break-out, break-in and check-out', a1?.status === 'present' && hm(a1.check_in) === '08:30' && hm(a1.break_out) === '12:31' && hm(a1.break_in) === '13:25' && hm(a1.check_out) === '17:35', a1);
check('board: late, with the minutes late', ['late', 'half_day'].includes(b1?.status) && b1.late_min === 55 && hm(b1.check_in) === '09:40', b1);
check('board: no punch on a covered day is absent', c1?.status === 'absent', c1);
check('board: no punch after the reader\'s last contact is waiting, never absent', b2?.status === 'no_data' && c2?.status === 'no_data', [b2, c2]);

const t2 = d.trend.find(r => r.date === D2), t1 = d.trend.find(r => r.date === D1);
check('per day: the waiting days are counted as waiting', t2?.waiting === 3, t2);
check('per day: ...and not as absent', t2?.absent === 0 && t1?.absent === 1 && t1?.waiting === 0, [t1, t2]);
const salesRow = d.departments.find(x => x.name === 'Sales');
check('departments: absent days exclude waiting days', salesRow?.absent === 1 && salesRow.waiting === 2, salesRow);
const wk = d.board.filter(b => b.date >= addDays(today, -6));
check('attendance rate: waiting days are not expected days', d.compare.week.expected === wk.filter(b => ['present', 'late', 'half_day', 'absent'].includes(b.status)).length && wk.some(b => b.status === 'no_data'), [d.compare.week, wk.length]);
check('today has a waiting count', typeof d.today.waiting === 'number', d.today);

// The department filter and a supervisor's scope apply to the board as well.
const f = await call('GET', `/api/dashboard/team?department_id=${ops}`);
check('department filter: the board shows only that department', f.board.length > 0 && f.board.every(b => b.employee_id === ops1.id), f.board.map(b => b.employee_id));
const supTk = (await call('POST', '/api/auth/change-password', { current: sup.temp_password, next: sup.temp_password + '-own' },
  (await call('POST', '/api/auth/login', { username: 'D005', password: sup.temp_password }, '')).token)).token;
const s = await call('GET', '/api/dashboard/team', null, supTk);
check('supervisor: the board shows only their department', s.status === 200 && s.board.some(b => b.employee_id === ops1.id) && !s.board.some(b => [ana.id, ben.id, cai.id].includes(b.employee_id)), s.status);
check('supervisor: today\'s rows only their department', s.today_rows.every(r => [ops1.id, sup.id].includes(r.employee_id)), s.today_rows?.map(r => r.full_name));

// ---------- Daily attendance (GET /attendance/day and its Excel export) ----------
let day = await call('GET', `/api/attendance/day?date=${D1}`);
const row = (dd, e) => dd.rows.find(r => r.employee_id === e.id);
const ra = row(day, ana), rb = row(day, ben), rc = row(day, cai);
check('day register: one row per employee, sorted by name', day.date === D1 && day.rows.length === 4 && day.rows.map(r => r.full_name).join() === [...day.rows.map(r => r.full_name)].sort().join(), day.rows?.map(r => r.full_name));
check('day register: the four times, hours and how the punches arrived', hm(ra.check_in) === '08:30' && hm(ra.break_out) === '12:31' && hm(ra.break_in) === '13:25' && hm(ra.check_out) === '17:35'
  && ra.worked_min > 0 && ra.sources?.join() === 'device' && ra.manual === false && ra.employee_no === 'D001' && ra.department === 'Sales', ra);
check('day register: late with the minutes, absent with no times', ['late', 'half_day'].includes(rb.status) && rb.late_min === 55 && rc.status === 'absent' && !rc.check_in && !rc.sources, [rb, rc]);
check('day register: the grace time and that weekday\'s shift for the "late after" sentence', day.grace_min >= 0 && day.shift?.start_min === 525, [day.grace_min, day.shift]);
check('day register: reader coverage', new Date(day.coverage).getTime() === at(D2, '15:00').getTime(), day.coverage);
day = await call('GET', `/api/attendance/day?date=${D2}`);
check('day register: after the reader\'s last contact the day is waiting, not absent', row(day, cai).status === 'no_data' && row(day, ben).status === 'no_data', day.rows.map(r => r.status));
check('day register: department filter', (await call('GET', `/api/attendance/day?date=${D1}&department_id=${ops}`)).rows.map(r => r.employee_id).join() === String(ops1.id), null);
const sd = await call('GET', `/api/attendance/day?date=${D1}`, null, supTk);
check('day register: a supervisor sees only their department', sd.status === 200 && sd.rows.map(r => r.employee_id).join() === String(ops1.id), sd.rows?.map(r => r.full_name));
check('day register: a supervisor cannot widen it with another department', (await call('GET', `/api/attendance/day?date=${D1}&department_id=${sales}`, null, supTk)).rows.length === 0, null);
const empTk = (await call('POST', '/api/auth/change-password', { current: ana.temp_password, next: ana.temp_password + '-own' },
  (await call('POST', '/api/auth/login', { username: 'D001', password: ana.temp_password }, '')).token)).token;
check('day register: an employee is refused', (await call('GET', `/api/attendance/day?date=${D1}`, null, empTk)).status === 403, null);

const xl = await fetch(`${B}/api/attendance/day.xlsx?date=${D1}`, { headers: { authorization: 'Bearer ' + token } });
check('Excel export downloads', xl.status === 200 && /spreadsheetml/.test(xl.headers.get('content-type')) && /daily-attendance_/.test(xl.headers.get('content-disposition')), xl.status);
const ExcelJS = (await import('exceljs')).default, wb = new ExcelJS.Workbook();
await wb.xlsx.load(Buffer.from(await xl.arrayBuffer()));
const ws = wb.worksheets[0], head = ws.getRow(1).values.slice(1);
const xrow = name => { let found = null; ws.eachRow(r => { if (r.getCell(2).value === name) found = r.values.slice(1); }); return found; };
check('Excel: the columns of the page', head.join('|') === 'Employee ID|Name|Department|Check-in|Late (min)|Break-out|Break-in|Break over (min)|Check-out|Hours worked|Status|Note', head);
check('Excel: times and plain status words', xrow('Ana OnTime')?.slice(3, 9).join('|').startsWith('08:30||12:31|13:25||17:35') && xrow('Ana OnTime')[10] === 'On time' && xrow('Cai Away')[10] === 'Absent' && /Fingerprint/.test(xrow('Ana OnTime')[11]), [xrow('Ana OnTime'), xrow('Cai Away')]);
check('Excel: the export is audited', !!(await q("SELECT 1 FROM audit_log WHERE action='export' AND new_value->>'report' = 'daily-attendance' AND new_value->>'date' = $1", [D1]))[0], null);
const sx = await fetch(`${B}/api/attendance/day.xlsx?date=${D1}`, { headers: { authorization: 'Bearer ' + supTk } });
const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(Buffer.from(await sx.arrayBuffer()));
const names2 = []; wb2.worksheets[0].eachRow((r, i) => { if (i > 1 && r.getCell(2).value) names2.push(r.getCell(2).value); });
check('Excel: a supervisor\'s export holds only their department', names2.join() === 'Olu Ops', names2);
check('Excel: an employee is refused', (await fetch(`${B}/api/attendance/day.xlsx?date=${D1}`, { headers: { authorization: 'Bearer ' + empTk } })).status === 403, null);
const wkv = await call('GET', `/api/attendance/week?start=${D1}&department_id=${sales}`);
const wa = wkv.people.find(p => p.id === ana.id)?.cells[D1];
check('week: break times for the tooltip, and the department filter', hm(wa?.break_out) === '12:31' && hm(wa.break_in) === '13:25' && wkv.people.every(p => [ana.id, ben.id, cai.id].includes(p.id)), [wa, wkv.people.map(p => p.full_name)]);

// Someone marked as no longer working here is not on the dashboard, even when today is their last day.
const before = await call('GET', '/api/dashboard/team');
const lea = await mk('D009', 'Lea Leaver', '909', sales);
await push([['909', D1, '08:40'], ['909', D1, '17:30']]);
const withLea = await call('GET', '/api/dashboard/team');
check('a new active employee is counted and listed', withLea.employees === before.employees + 1 && withLea.today_rows.some(r => r.employee_id === lea.id), [before.employees, withLea.employees]);
const left = await call('POST', `/api/employees/${lea.id}/status`, { active: false, reason: 'Resigned', date: today });
const after = await call('GET', '/api/dashboard/team');
check('someone who left today is not counted or listed on the dashboard', left.ok && after.employees === before.employees
  && !after.today_rows.some(r => r.employee_id === lea.id) && !after.board.some(b => b.employee_id === lea.id), [left, after.employees]);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
await pool.end();
process.exit(failed ? 1 : 0);
