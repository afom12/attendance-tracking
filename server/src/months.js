// Month close (FR-64): HR checks a finished month and closes it. A closed month is frozen: attendance,
// leave, permissions, overtime and holidays inside it cannot change until an administrator reopens it.
// The payroll figures are stored at the moment of closing and the payroll file is made from that copy.
import ExcelJS from 'exceljs';
import { q, q1, getSettings } from './db.js';
import { processRange } from './engine.js';
import { forgetClosedMonths, monthName } from './locks.js';
import { today, fail, audit, notify, local } from './util.js';

export const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
export const monthRange = m => [m + '-01', new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10)];

// What must be settled before a month can close. Each item says how many and who, so HR knows where to go.
export async function monthChecks(month) {
  const [from, to] = monthRange(month), s = await getSettings();
  const names = async (sql, params = [from, to]) => { const rows = await q(sql, params); return { count: rows.length, people: [...new Set(rows.map(r => r.full_name))].slice(0, 5) }; };
  const blocking = [];
  const add = (key, text, link, r) => { if (r.count) blocking.push({ key, text: text(r.count), link, ...r }); };
  if (to >= today()) blocking.push({ key: 'not_over', text: `${monthName(month)} is not over yet. A month can be closed from the day after it ends.`, count: 1, people: [] });
  add('exceptions', n => `${n} day${n === 1 ? '' : 's'} still need a decision in Exceptions`, '/exceptions',
    await names(`SELECT e.full_name FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.flag IS NOT NULL AND a.date BETWEEN $1 AND $2`));
  add('corrections', n => `${n} attendance correction${n === 1 ? ' is' : 's are'} waiting for a decision`, '/approvals',
    await names(`SELECT e.full_name FROM corrections c JOIN employees e ON e.id = c.employee_id WHERE c.status = 'pending' AND c.date BETWEEN $1 AND $2`));
  add('leave', n => `${n} leave request${n === 1 ? ' is' : 's are'} waiting for a decision`, '/approvals',
    await names(`SELECT e.full_name FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'pending' AND r.start_date <= $2 AND r.end_date >= $1`));
  add('permissions', n => `${n} permission request${n === 1 ? ' is' : 's are'} waiting for a decision`, '/approvals',
    await names(`SELECT e.full_name FROM permissions p JOIN employees e ON e.id = p.employee_id WHERE p.status = 'pending' AND p.date BETWEEN $1 AND $2`));
  if (s.overtime_needs_approval === 'true') add('overtime', n => `${n} day${n === 1 ? '' : 's'} of overtime ${n === 1 ? 'is' : 'are'} not yet approved or rejected`, '/approvals',
    await names(`SELECT e.full_name FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.overtime_status = 'pending' AND a.date BETWEEN $1 AND $2`));
  const unknown = (await q1(`SELECT count(DISTINCT fingerprint_id)::int AS n FROM punches WHERE employee_id IS NULL
    AND punched_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Addis_Ababa') AND punched_at < (($2::date + 1)::timestamp AT TIME ZONE 'Africa/Addis_Ababa')`, [from, to])).n;
  const warnings = unknown ? [{ key: 'unknown', text: `${unknown} fingerprint ID${unknown === 1 ? '' : 's'} used this month belong to nobody. Their punches are not in anyone's attendance.`, link: '/exceptions' }] : [];
  return { blocking, warnings, can_close: blocking.length === 0 };
}

// One row per person who has any record in the month, including people who left during it.
export async function payrollRows(month) {
  const [from, to] = monthRange(month), s = await getSettings();
  const lv = "(CASE WHEN a.status = 'leave' THEN 1 ELSE a.leave_part END)";
  return q(`SELECT e.id, e.employee_no, e.full_name, d.name AS department, e.left_on,
      count(*) FILTER (WHERE a.status IN ('present','late','half_day','extra'))::int AS days_worked,
      count(*) FILTER (WHERE a.status = 'late')::int AS late_days,
      count(*) FILTER (WHERE a.status = 'half_day')::int AS half_days,
      COALESCE(sum(CASE WHEN a.status = 'absent' THEN 1 - a.leave_part ELSE 0 END), 0) AS absent_days,
      COALESCE(sum(CASE WHEN COALESCE(lt.paid, true) THEN ${lv} ELSE 0 END), 0) AS paid_leave_days,
      COALESCE(sum(CASE WHEN COALESCE(lt.paid, true) THEN 0 ELSE ${lv} END), 0) AS unpaid_leave_days,
      count(*) FILTER (WHERE a.status = 'holiday')::int AS holidays,
      COALESCE(sum(a.late_min), 0)::int AS late_min, COALESCE(sum(a.early_min), 0)::int AS early_min,
      COALESCE(sum(a.excused_min), 0)::int AS permission_min, COALESCE(sum(a.worked_min), 0)::int AS worked_min,
      COALESCE(sum(a.overtime_min), 0)::int AS overtime_min,
      COALESCE(sum(${s.overtime_needs_approval === 'true' ? 'a.overtime_ok_min' : 'a.overtime_min'}), 0)::int AS overtime_approved_min
    FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN LATERAL (SELECT t.paid FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
      WHERE r.employee_id = a.employee_id AND r.status = 'approved' AND r.start_date <= a.date AND r.end_date >= a.date
      ORDER BY r.id LIMIT 1) lt ON a.status = 'leave' OR a.leave_part > 0
    WHERE e.track_attendance AND a.date BETWEEN $1 AND $2
    GROUP BY e.id, d.name ORDER BY d.name NULLS LAST, e.full_name`, [from, to])
    .then(rows => rows.map(r => ({ ...r, unpaid_days: r.absent_days + r.unpaid_leave_days })));
}

export async function listMonths(count = 12) {
  const saved = Object.fromEntries((await q(`SELECT m.month, m.status, m.closed_at, m.reopened_at, m.reopen_reason, m.note, c.full_name AS closed_by_name, r.full_name AS reopened_by_name
    FROM months m LEFT JOIN employees c ON c.id = m.closed_by LEFT JOIN employees r ON r.id = m.reopened_by`)).map(m => [m.month, m]));
  const first = (await q1('SELECT min(date) AS d FROM attendance'))?.d?.slice(0, 7);
  const out = [];
  let [y, mo] = today().slice(0, 7).split('-').map(Number);
  for (let i = 0; i < count; i++) {
    const month = `${y}-${String(mo).padStart(2, '0')}`;
    if (first && month < first && !saved[month]) break;
    const closed = saved[month]?.status === 'closed';
    const checks = closed ? null : await monthChecks(month);
    out.push({ month, name: monthName(month), status: closed ? 'closed' : monthRange(month)[1] >= today() ? 'running' : 'open', ...saved[month], closed,
      to_settle: checks ? checks.blocking.filter(b => b.key !== 'not_over').reduce((n, b) => n + b.count, 0) : 0, can_close: checks?.can_close || false });
    if (--mo === 0) { mo = 12; y--; }
    if (!first) break;
  }
  return out;
}
export async function monthDetail(month) {
  const m = await q1(`SELECT m.*, c.full_name AS closed_by_name, r.full_name AS reopened_by_name FROM months m
    LEFT JOIN employees c ON c.id = m.closed_by LEFT JOIN employees r ON r.id = m.reopened_by WHERE m.month = $1`, [month]);
  const closed = m?.status === 'closed';
  const { payroll, ...rest } = m || {};
  return { month, name: monthName(month), ...rest, status: closed ? 'closed' : 'open', closed,
    checks: closed ? { blocking: [], warnings: [], can_close: false } : await monthChecks(month),
    rows: closed ? payroll : await payrollRows(month) };
}

export async function closeMonth(user, month, note) {
  if ((await q1("SELECT 1 FROM months WHERE month=$1 AND status='closed'", [month]))) fail(400, `${monthName(month)} is already closed`);
  const checks = await monthChecks(month);
  if (!checks.can_close) fail(409, `${monthName(month)} cannot be closed yet: ${checks.blocking.map(b => b.text).join('; ')}.`);
  // Bring every day up to date one last time (absences, missing days), then freeze the figures.
  const [from, to] = monthRange(month);
  await processRange(from, to);
  const again = await monthChecks(month);
  if (!again.can_close) fail(409, `${monthName(month)} cannot be closed yet: ${again.blocking.map(b => b.text).join('; ')}.`);
  const rows = await payrollRows(month);
  await q(`INSERT INTO months (month, status, closed_by, closed_at, note, payroll) VALUES ($1, 'closed', $2, now(), $3, $4)
    ON CONFLICT (month) DO UPDATE SET status = 'closed', closed_by = $2, closed_at = now(), note = $3, payroll = $4`,
    [month, user.id, note || null, JSON.stringify(rows)]);
  forgetClosedMonths();
  await audit(user, 'close-month', 'month', month, null, { people: rows.length, note: note || null });
  return rows.length;
}
export async function reopenMonth(user, month, reason) {
  const m = await q1("SELECT * FROM months WHERE month=$1 AND status='closed'", [month]);
  if (!m) fail(400, `${monthName(month)} is not closed`);
  if (!reason) fail(400, 'Write why the month is reopened. It is kept in the change history.');
  await q("UPDATE months SET status = 'open', reopened_by = $2, reopened_at = now(), reopen_reason = $3 WHERE month = $1", [month, user.id, reason]);
  forgetClosedMonths();
  await audit(user, 'reopen-month', 'month', month, { closed_by: m.closed_by, closed_at: m.closed_at }, { reason });
  for (const h of await q("SELECT id FROM employees WHERE role IN ('hr', 'admin') AND active AND id <> $1", [user.id]))
    await notify(h.id, `${monthName(month)} was reopened`, `${user.full_name} reopened the month: ${reason}. A payroll file taken before is no longer the final one. Close the month again when the changes are done.`, { link: '/months' });
}

const hours = m => Math.round(m / 6) / 10;
export async function payrollWorkbook(month) {
  const m = await q1(`SELECT m.*, c.full_name AS closed_by_name FROM months m LEFT JOIN employees c ON c.id = m.closed_by WHERE m.month=$1 AND m.status='closed'`, [month]);
  if (!m) fail(409, `Close ${monthName(month)} first. The payroll file is made only from a closed month, so it cannot change afterwards.`);
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Payroll ' + month);
  ws.columns = [
    ['Employee ID', 'employee_no', 14], ['Name', 'full_name', 28], ['Department', 'department', 22],
    ['Days worked', 'days_worked', 12], ['Late days', 'late_days', 10], ['Half days (late 2h+)', 'half_days', 18],
    ['Absent days', 'absent_days', 12], ['Paid leave days', 'paid_leave_days', 15], ['Unpaid leave days', 'unpaid_leave_days', 16],
    ['Days without pay (absent + unpaid leave)', 'unpaid_days', 36], ['Public holidays', 'holidays', 14],
    ['Late minutes', 'late_min', 13], ['Early-leave minutes', 'early_min', 18], ['Permission hours', 'permission_h', 15],
    ['Hours worked', 'worked_h', 13], ['Overtime hours recorded', 'overtime_h', 22], ['Overtime hours approved', 'overtime_ok_h', 22], ['Left on', 'left_on', 12],
  ].map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true };
  for (const r of m.payroll) ws.addRow({ ...r, permission_h: hours(r.permission_min), worked_h: hours(r.worked_min), overtime_h: hours(r.overtime_min), overtime_ok_h: hours(r.overtime_approved_min) });
  const at = local(m.closed_at);
  ws.addRow([]);
  ws.addRow([`${monthName(month)}. Closed by ${m.closed_by_name || 'unknown'} on ${at.date}. These figures were fixed at closing and do not change.`]);
  ws.addRow(['Only approved overtime counts for pay. Half days and late minutes are listed as recorded; apply the company pay rules to them.']);
  return wb;
}
