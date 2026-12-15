// Approvals page: GET /approvals (everything waiting, with context, oldest first), POST /approvals/bulk (each item
// checked on the server like a single decision: nobody decides their own, documents for leave, departments),
// and GET /approvals/decided (the last 90 days, read only).
// Run through the test runner: node --env-file=.env test/run.js approvals.js
import { q, q1, pool } from '../src/db.js';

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
const weekdayBefore = (s, n = 1) => { let d = addDays(s, -n); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, -1); return d; };
const nextWeekday = s => { let d = addDays(s, 1); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, 1); return d; };

const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }, '');
token = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const sales = (await call('POST', '/api/departments', { name: 'Sales' })).id, ops = (await call('POST', '/api/departments', { name: 'Ops' })).id;
const mk = (no, name, fp, dept, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, ...extra });
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp }, '')).token)).token;
const ana = await mk('A001', 'Ana Sales', '501', sales), ben = await mk('A002', 'Ben Sales', '502', sales), oli = await mk('A003', 'Oli Ops', '503', ops);
const sup = await mk('A004', 'Sami Sales Lead', null, sales, 'supervisor', { track_attendance: false });
await call('POST', '/api/departments', { id: sales, name: 'Sales', supervisor_id: sup.id });
const marta = await mk('A005', 'Marta HR', '505', null, 'hr');
const anaTk = await own('A001', ana.temp_password), benTk = await own('A002', ben.temp_password), oliTk = await own('A003', oli.temp_password);
const supTk = await own('A004', sup.temp_password), martaTk = await own('A005', marta.temp_password);
const setup = await call('GET', '/api/setup');
const type = name => setup.leave_types.find(t => t.name === name).id;

// The requests, from the people themselves.
const lv = nextWeekday(addDays(today, 14));
const annual = await call('POST', '/api/leave/requests', { leave_type_id: type('Annual'), start_date: lv, end_date: lv, reason: 'Family visit' }, anaTk);
const sick = await call('POST', '/api/leave/requests', { leave_type_id: type('Sick'), start_date: lv, end_date: lv, reason: 'Clinic' }, benTk);
const oliLeave = await call('POST', '/api/leave/requests', { leave_type_id: type('Annual'), start_date: nextWeekday(lv), end_date: nextWeekday(lv), reason: 'Wedding' }, oliTk);
const pday = nextWeekday(today);
const perm = await call('POST', '/api/permissions', { date: pday, from: '10:00', to: '11:30', reason: 'Bank' }, benTk);
const day = weekdayBefore(today, 2);
const corr = await call('POST', '/api/corrections', { date: day, requested_in: '08:40', reason: 'The reader did not read my finger' }, anaTk);
const martaCorr = await call('POST', '/api/corrections', { date: day, requested_in: '08:35', reason: 'Forgot to punch' }, martaTk);
// Overtime: Ben stayed until 19:00 (the day ends 17:30).
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'AP1' });
await fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: [['502', '08:40'], ['502', '19:00'], ['501', '08:50'], ['501', '17:35']].map(([fingerprint_id, t]) => ({ fingerprint_id, time: `${day} ${t}:00` })) }) });
await call('POST', '/api/attendance/reprocess', { from: day, to: day });
const ot = await q1("SELECT id, overtime_min, overtime_status FROM attendance WHERE employee_id=$1 AND date=$2", [ben.id, day]);
check('setup: every kind of request is waiting', annual.id && sick.id && oliLeave.id && perm.id && corr.id && martaCorr.id && ot?.overtime_status === 'pending' && ot.overtime_min === 90,
  [annual, sick, perm, corr, martaCorr, ot]);
// Make the requests of different ages, so "oldest first" and "waiting N days" can be checked.
await q("UPDATE leave_requests SET created_at = now() - interval '9 days' WHERE id=$1", [annual.id]);
await q("UPDATE corrections SET created_at = now() - interval '4 days' WHERE id=$1", [corr.id]);

// ---------- What is waiting, with context ----------
let a = await call('GET', '/api/approvals', null, martaTk);
const item = (kind, id) => a.items.find(x => x.kind === kind && x.id === id);
check('counts per type', a.counts.leave === 3 && a.counts.permissions === 1 && a.counts.corrections === 1 && a.counts.overtime === 1, a.counts);
check('nobody is shown their own request (Marta\'s correction is not in her list)', !item('corrections', martaCorr.id), a.items.map(x => x.full_name));
const order = a.items.map(x => new Date(x.since).getTime());
check('oldest first', order.every((t, i) => !i || order[i - 1] <= t) && a.items[0].kind === 'leave' && a.items[0].id === annual.id, a.items.map(x => [x.kind, x.waiting_days]));
check('waiting days', item('leave', annual.id).waiting_days === 9 && item('corrections', corr.id).waiting_days === 4 && item('permissions', perm.id).waiting_days === 0, a.items.map(x => x.waiting_days));
const L = item('leave', annual.id);
check('leave context: type, dates, days, reason, balance after', L.leave_type === 'Annual' && L.start_date === lv && L.days === 1 && L.reason === 'Family visit' && L.balance.left_after === L.balance.entitled - L.balance.used - 1 && L.employee_no === 'A001' && L.department === 'Sales', L);
check('leave context: a document is required and missing', item('leave', sick.id).requires_attachment === true && item('leave', sick.id).documents === 0, item('leave', sick.id));
const P = item('permissions', perm.id);
check('permission context: date, from-to, reason', P.date === pday && P.from_min === 600 && P.to_min === 690 && P.reason === 'Bank', P);
const C = item('corrections', corr.id);
check('correction context: the record now and what is asked', C.requested_in === '08:40' && C.record?.status && C.record.check_in && C.reason.startsWith('The reader'), C);
const O = item('overtime', ot.id);
check('overtime context: shift end, check-out, hours worked, minutes', O.shift_end_min === 1050 && O.check_out && O.worked_min > 0 && O.overtime_min === 90 && O.date === day, O);
const s0 = await call('GET', '/api/approvals', null, supTk);
check('a supervisor sees only their department', s0.items.length > 0 && s0.items.every(x => x.department === 'Sales'), s0.items.map(x => x.full_name));

// ---------- Bulk: checks ----------
check('bulk: an employee is refused', (await call('POST', '/api/approvals/bulk', { approve: true, items: [{ kind: 'leave', id: annual.id }] }, anaTk)).status === 403, null);
check('bulk: rejecting without a reason is refused', (await call('POST', '/api/approvals/bulk', { approve: false, items: [{ kind: 'leave', id: annual.id }] }, martaTk)).status === 400, null);
check('bulk: nothing chosen is refused', (await call('POST', '/api/approvals/bulk', { approve: true, items: [] }, martaTk)).status === 400, null);
check('bulk: approve must be yes or no', (await call('POST', '/api/approvals/bulk', { approve: 'yes', items: [{ kind: 'leave', id: annual.id }] }, martaTk)).status === 400, null);

// A supervisor: their own department passes, another department's request is refused, the rest goes on.
let b = await call('POST', '/api/approvals/bulk', { approve: true, items: [{ kind: 'leave', id: oliLeave.id }, { kind: 'leave', id: annual.id }] }, supTk);
const res = (r, kind, id) => r.results.find(x => x.kind === kind && x.id === id);
check('bulk (supervisor): another department\'s request is refused', res(b, 'leave', oliLeave.id)?.ok === false && /not yours/.test(res(b, 'leave', oliLeave.id).error), b);
check('bulk (supervisor): their own department\'s request is approved', res(b, 'leave', annual.id)?.ok === true && b.done === 1 && b.refused === 1, b);
check('...the refused one is still waiting', (await q1('SELECT status FROM leave_requests WHERE id=$1', [oliLeave.id])).status === 'pending', null);

// HR officer: her own correction (sent in by hand) is refused, a sick leave without its document is refused,
// an already-decided request is refused, an unknown kind is refused; everything else is approved; a repeat counts once.
b = await call('POST', '/api/approvals/bulk', { approve: true, items: [
  { kind: 'corrections', id: martaCorr.id }, { kind: 'leave', id: sick.id }, { kind: 'leave', id: annual.id }, { kind: 'payroll', id: 1 },
  { kind: 'permissions', id: perm.id }, { kind: 'overtime', id: ot.id }, { kind: 'corrections', id: corr.id }, { kind: 'corrections', id: corr.id }] }, martaTk);
check('bulk: nobody decides their own (Marta\'s correction refused)', res(b, 'corrections', martaCorr.id)?.ok === false && /not yours/.test(res(b, 'corrections', martaCorr.id).error), b.results);
check('bulk: leave that needs a document is refused with the reason', res(b, 'leave', sick.id)?.ok === false && /needs a document/.test(res(b, 'leave', sick.id).error), b.results);
check('bulk: an already-decided request is refused', res(b, 'leave', annual.id)?.ok === false, b.results);
check('bulk: an unknown kind is refused', b.results.some(x => x.kind === 'payroll' && !x.ok), b.results);
check('bulk: the others are approved, a repeat counts once', b.done === 3 && b.refused === 4 && b.results.length === 7, [b.done, b.refused, b.results.length]);
check('bulk: permission approved', (await q1('SELECT status, decided_by FROM permissions WHERE id=$1', [perm.id])).decided_by === marta.id, null);
const otNow = await q1('SELECT overtime_status, overtime_ok_min, overtime_by FROM attendance WHERE id=$1', [ot.id]);
check('bulk: overtime approved in full', otNow.overtime_status === 'approved' && otNow.overtime_ok_min === 90 && otNow.overtime_by === marta.id, otNow);
const corrNow = await q1('SELECT status FROM corrections WHERE id=$1', [corr.id]);
const dayNow = await q1('SELECT manual, check_in FROM attendance WHERE employee_id=$1 AND date=$2', [ana.id, day]);
check('bulk: correction approved and the day corrected', corrNow.status === 'approved' && dayNow.manual === true, [corrNow, dayNow]);
check('bulk: Marta\'s own correction is still waiting', (await q1('SELECT status FROM corrections WHERE id=$1', [martaCorr.id])).status === 'pending', null);
check('bulk: each decision is audited, and the bulk action too', (await q1("SELECT count(*)::int AS n FROM audit_log WHERE user_id=$1 AND action='approve'", [marta.id])).n === 3
  && !!(await q1("SELECT 1 FROM audit_log WHERE user_id=$1 AND action='bulk-approve' AND new_value->>'done' = '3'", [marta.id])), null);
check('bulk: the employees are told', !!(await q1("SELECT 1 FROM notifications WHERE employee_id=$1 AND title LIKE 'Permission approved%'", [ben.id]))
  && !!(await q1("SELECT 1 FROM notifications WHERE employee_id=$1 AND title LIKE 'Overtime approved%'", [ben.id])), null);

// Bulk reject with one reason: the person is told the reason.
b = await call('POST', '/api/approvals/bulk', { approve: false, note: 'Please bring the medical certificate first', items: [{ kind: 'leave', id: sick.id }, { kind: 'leave', id: oliLeave.id }] }, martaTk);
check('bulk reject: both rejected', b.done === 2 && b.refused === 0, b);
const sickNow = await q1('SELECT status, decision_note FROM leave_requests WHERE id=$1', [sick.id]);
check('bulk reject: the reason is kept', sickNow.status === 'rejected' && sickNow.decision_note === 'Please bring the medical certificate first', sickNow);
check('bulk reject: the employee is told the reason', !!(await q1("SELECT 1 FROM notifications WHERE employee_id=$1 AND title LIKE 'Sick leave rejected%' AND body LIKE '%medical certificate first%'", [ben.id])), null);

// The single-decision routes still work as before (they use the same functions).
check('single decision: rejecting needs a reason', (await call('POST', `/api/corrections/${martaCorr.id}/decide`, { approve: false }, token)).status === 400, null);
check('single decision: Marta still cannot decide her own', (await call('POST', `/api/corrections/${martaCorr.id}/decide`, { approve: true }, martaTk)).status === 403, null);
check('single decision: the administrator can', (await call('POST', `/api/corrections/${martaCorr.id}/decide`, { approve: false, note: 'Your punch is there' }, token)).ok === true, null);

a = await call('GET', '/api/approvals', null, martaTk);
check('nothing left waiting for Marta', a.items.length === 0 && Object.values(a.counts).every(n => n === 0), a);

// ---------- Decided: last 90 days, read only ----------
const dd = await call('GET', '/api/approvals/decided', null, martaTk);
check('decided: every decision with who, when, result and reason', dd.list.length === 7 && dd.list.every(x => x.decided_by_name && x.decided_at && ['approved', 'rejected'].includes(x.status)), dd.list?.map(x => [x.kind, x.status, x.decided_by_name]));
const ds = dd.list.map(x => new Date(x.decided_at).getTime());
check('decided: newest first', ds.every((t, i) => !i || ds[i - 1] >= t), ds);
check('decided: the reason for a rejection', dd.list.find(x => x.kind === 'leave' && x.id === sick.id)?.note === 'Please bring the medical certificate first', null);
check('decided: overtime with minutes and when', (() => { const o = dd.list.find(x => x.kind === 'overtime'); return o && o.overtime_ok_min === 90 && o.decided_by_name === 'Marta HR'; })(), null);
const dsup = await call('GET', '/api/approvals/decided', null, supTk);
check('decided: a supervisor sees their department and their own decisions only', dsup.list.length > 0 && dsup.list.every(x => x.department === 'Sales' || x.decided_by_name === 'Sami Sales Lead')
  && !dsup.list.some(x => x.full_name === 'Oli Ops'), dsup.list?.map(x => x.full_name));
check('decided: an employee is refused', (await call('GET', '/api/approvals/decided', null, anaTk)).status === 403, null);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
await pool.end();
process.exit(failed ? 1 : 0);
