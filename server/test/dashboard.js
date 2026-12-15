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
check('shift: start, end and break of the working day', d.shift?.start_min === 525 && d.shift.end_min === 1050 && d.shift.break_start === 750 && d.shift.break_end != null, d.shift);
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

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
await pool.end();
process.exit(failed ? 1 : 0);
