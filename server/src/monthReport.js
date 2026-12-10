// Monthly attendance activity, for HR before payroll (Reports > Monthly activity).
//
// Every figure comes from the attendance records the rules already produce (engine.js), never from raw
// punches: schedules, days off, public holidays, approved leave, grace time, repeat punches, missing
// punches and HR corrections are all handled there. The report only lays the month out day by day:
// - every day of the month is listed, with what it was for that person (working day, day off, holiday,
//   leave, not yet employed...);
// - a past working day with no stored record (the scheduler had not reached it) is worked out with
//   the same rules (computeDay) and marked "worked out now"; nothing is saved by reading a report;
// - every monthly total is added up from those days, so the totals and the table always agree.
// It reports; it does not calculate pay or deductions. That needs a payroll policy the company has not set.
import { q, getSettings } from './db.js';
import { computeDay } from './engine.js';
import { local, today, weekdayOf, addDays } from './util.js';

// When a month "needs payroll attention". Shown to HR on the screen and in the exports.
export const ATTENTION = { late_days: 3, absent_days: 2 };

export const DAY_LABEL = {
  present: 'Present', late: 'Late', half_day: 'Late (half day)', absent: 'Absent', leave: 'On leave', holiday: 'Holiday',
  extra: 'Extra day', not_in: 'Not in yet', off: 'Day off', upcoming: 'Upcoming', not_employed: 'Not employed',
  no_data: 'Waiting for reader data',
};
export const FLAG_LABEL = {
  missing_in: 'No check-in recorded', missing_out: 'No check-out recorded',
  missing_break_out: 'No break-out recorded', missing_break_in: 'No break-in recorded', missing_break: 'No break punches',
  conflicting_punches: 'Reader punches differ from the corrected times',
  unscheduled: 'Worked on a non-working day', field: 'Checked in outside the office',
  long_day: 'Unusually long day', short_day: 'Unusually short day', night_punch: 'Punch at night',
};
// Problems that leave the day incomplete (a punch missing), as opposed to days that only need a look.
const INCOMPLETE = ['missing_in', 'missing_out', 'missing_break_out', 'missing_break_in', 'missing_break'];
export const BREAK_LABEL = {
  ok: 'Break', long: 'Longer than allowed', missing_in: 'Went out, no return punched', on_break: 'On break now',
  none: 'No break punched', not_analysed: 'Not analysed yet (recalculate the month)',
};
const WORKED = ['present', 'late', 'half_day', 'extra'];
const ARRIVED = ['present', 'late', 'half_day'];

export const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
const monthEnd = m => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);

// Who the report covers: people whose attendance is recorded and who worked here during the month,
// inside the departments this user may see. Filters: department, one person, or a name / ID search.
async function people(depts, { from, to, departmentId, employeeId, search }) {
  return q(`SELECT e.id, e.employee_no, e.full_name, e.job_title, e.role, e.shift_id, e.hire_date, e.active, e.left_on,
      e.department_id, d.name AS department
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    WHERE e.track_attendance AND (e.hire_date IS NULL OR e.hire_date <= $3)
      AND (e.active OR e.left_on >= $2)
      AND ($1::int[] IS NULL OR e.department_id = ANY($1))
      AND ($4::int IS NULL OR e.department_id = $4)
      AND ($5::int IS NULL OR e.id = $5)
      AND ($6::text IS NULL OR e.full_name ILIKE '%' || $6 || '%' OR e.employee_no ILIKE '%' || $6 || '%')
    ORDER BY d.name NULLS LAST, e.full_name`,
    [depts, from, to, departmentId || null, employeeId || null, search?.trim() || null]);
}

// Everything the month needs, read in a few queries for all the people at once.
async function load(emps, from, to) {
  const ids = emps.map(e => e.id), shifts = [...new Set(emps.map(e => e.shift_id).filter(Boolean))];
  const [rows, custom, shiftDays, holidays, leave, waiting, stale, exceptions] = await Promise.all([
    q('SELECT * FROM attendance WHERE employee_id = ANY($1) AND date BETWEEN $2 AND $3', [ids, from, to]),
    q('SELECT * FROM employee_days WHERE employee_id = ANY($1)', [ids]),
    q('SELECT * FROM shift_days WHERE shift_id = ANY($1)', [shifts]),
    q('SELECT date, name FROM holidays WHERE date BETWEEN $1 AND $2', [from, to]),
    q(`SELECT r.employee_id, r.start_date, r.end_date, r.half, t.name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
       WHERE r.employee_id = ANY($1) AND r.status = 'approved' AND r.start_date <= $3 AND r.end_date >= $2`, [ids, from, to]),
    q(`SELECT employee_id, date FROM corrections WHERE employee_id = ANY($1) AND status = 'pending' AND date BETWEEN $2 AND $3`, [ids, from, to]),
    // Days recorded before break tracking existed: punches between arrival and departure, but no break stored.
    q(`SELECT a.id FROM attendance a WHERE a.employee_id = ANY($1) AND a.date BETWEEN $2 AND $3
         AND a.check_in IS NOT NULL AND NOT a.manual AND a.break_count = 0 AND a.break_out IS NULL
         AND EXISTS (SELECT 1 FROM punches p WHERE p.employee_id = a.employee_id
                     AND p.punched_at > a.check_in + interval '3 minutes'
                     AND p.punched_at < COALESCE(a.check_out, a.check_in + interval '1 day') - interval '3 minutes')`, [ids, from, to]),
    q('SELECT employee_id, date, status FROM attendance_exceptions WHERE employee_id = ANY($1) AND date BETWEEN $2 AND $3', [ids, from, to]),
  ]);
  const by = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  return {
    rows: new Map(rows.map(r => [r.employee_id + '|' + r.date, r])),
    custom: by(custom, x => x.employee_id), shiftDays: by(shiftDays, x => x.shift_id),
    holidays: new Map(holidays.map(h => [h.date, h.name])),
    leave: by(leave, x => x.employee_id), waiting: by(waiting, x => x.employee_id),
    stale: new Set(stale.map(x => x.id)),
    exceptions: by(exceptions, x => x.employee_id + '|' + x.date),
  };
}

// The same choice as scheduleFor (engine.js): personal working days if the person has any, else their shift.
function scheduleOf(e, wd, data) {
  const custom = data.custom.get(e.id);
  if (custom?.length) return custom.find(d => d.weekday === wd) || null;
  return (data.shiftDays.get(e.shift_id) || []).find(d => d.weekday === wd) || null;
}

// What happened with breaks on one recorded day.
function breakState(a, sched, stale, isToday) {
  if (!a?.check_in) return null;
  if (stale) return 'not_analysed';
  if (a.break_out && a.break_in) return a.long_break_min > 0 ? 'long' : 'ok';
  if (a.break_out) return !a.check_out && isToday ? 'on_break' : 'missing_in';
  // Worked across the whole scheduled break without punching out: worth knowing, not an error.
  if (!a.manual && a.check_out && sched?.break_start != null &&
      local(a.check_in).min < sched.break_start && local(a.check_out).min > sched.break_end) return 'none';
  return null;
}

// The Exceptions page's view of a day: pending (unresolved), under_review, held (waiting for reader data),
// resolved, or null. A day worked out now (not stored) has no exception rows yet: its flag says pending.
function exceptionStatus(rows, a) {
  const st = new Set((rows || []).map(x => x.status));
  if (st.has('open')) return 'pending';
  if (st.has('review')) return 'under_review';
  if (st.has('held')) return 'held';
  if (st.has('resolved')) return 'resolved';
  return a?.flag ? 'pending' : null;
}

async function daysOf(e, from, to, data, s) {
  const now = today(), out = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const wd = weekdayOf(date), sched = scheduleOf(e, wd, data), holiday = data.holidays.get(date) || null;
    const employed = (!e.hire_date || date >= e.hire_date) && (e.active || (e.left_on && date <= e.left_on));
    const working = !!sched && !holiday && employed;
    let a = data.rows.get(e.id + '|' + date) || null, worked_out = false;
    // A past or current working day the scheduler has not recorded: same rules, not saved.
    if (!a && working && date <= now) {
      const c = await computeDay(e.id, date, s);
      if (c?.r) { a = { ...c.r, leave_part: c.part, manual: false, note: null, excused_min: c.ctx?.excused || 0 }; worked_out = true; }
    }
    const leave = (data.leave.get(e.id) || []).find(l => date >= l.start_date && date <= l.end_date);
    let status;
    // Leave covers whole date ranges; a Sunday or holiday inside it is still a day off, not a leave day.
    if (a && a.status === 'leave' && !working) status = holiday ? 'holiday' : 'off';
    else if (a) status = a.status;
    else if (!employed) status = 'not_employed';
    else if (date > now) status = working ? 'upcoming' : holiday ? 'holiday' : 'off';
    else status = holiday ? 'holiday' : 'off';
    const brk = breakState(a, sched, a?.id && data.stale.has(a.id), date === now);
    out.push({
      date, weekday: wd, working, holiday, status,
      check_in: a?.check_in ?? null, break_out: a?.break_out ?? null, break_in: a?.break_in ?? null, check_out: a?.check_out ?? null,
      break_min: a?.break_min ?? 0, break_count: a?.break_count ?? 0, long_break_min: a?.long_break_min ?? 0, break_state: brk,
      worked_min: a?.worked_min ?? 0, late_min: a?.late_min ?? 0, early_min: a?.early_min ?? 0,
      overtime_min: a?.overtime_min ?? 0, overtime_status: a?.overtime_status ?? null, overtime_ok_min: a?.overtime_ok_min ?? 0,
      leave_part: +(a?.leave_part ?? 0), leave_type: leave?.name ?? null, excused_min: a?.excused_min ?? 0,
      flag: a?.flag ?? null, manual: !!a?.manual, note: a?.note ?? null, worked_out,
      correction_waiting: (data.waiting.get(e.id) || []).some(c => c.date === date),
      // The hours the person was expected to work that day (their own schedule or their shift).
      shift: working && sched ? { start_min: sched.start_min, end_min: sched.end_min, break_start: sched.break_start ?? null, break_end: sched.break_end ?? null } : null,
      // The Exceptions page's view of the day: pending, under_review, resolved, or null for no exception.
      exception_status: exceptionStatus(data.exceptions.get(e.id + '|' + date), a),
    });
  }
  return out;
}

// Monthly figures, added up from the days so they always match the table.
export function totals(days) {
  const t = {
    scheduled_days: 0, present_days: 0, late_days: 0, half_days: 0, absent_days: 0, leave_days: 0, extra_days: 0, holidays: 0,
    missing_in: 0, missing_out: 0, needs_review: 0, corrected_days: 0, worked_out_days: 0, corrections_waiting: 0, overtime_waiting: 0,
    worked_min: 0, late_min: 0, early_min: 0, overtime_ok_min: 0,
    break_days: 0, breaks_total: 0, complete_breaks: 0, break_min: 0, avg_break_min: 0, long_breaks: 0, long_break_min: 0,
    missing_break_in: 0, no_break_days: 0, multiple_break_days: 0, breaks_not_analysed: 0,
    incomplete_days: 0, open_exceptions: 0, resolved_exceptions: 0, waiting_days: 0,
  };
  for (const d of days) {
    if (d.working && d.status !== 'upcoming') t.scheduled_days++;
    if (d.holiday && d.status !== 'not_employed') t.holidays++;
    if (ARRIVED.includes(d.status)) t.present_days++;
    if (d.status === 'late' || d.status === 'half_day') t.late_days++;
    if (d.status === 'half_day') t.half_days++;
    if (d.status === 'extra') t.extra_days++;
    // Half a day of leave makes the day half leave and, without punches, half absent (as in the summary report).
    if (d.status === 'absent') t.absent_days += 1 - d.leave_part;
    if (d.working) t.leave_days += d.status === 'leave' ? 1 : d.leave_part;
    if (d.flag === 'missing_in') t.missing_in++;
    if (d.flag === 'missing_out') t.missing_out++;
    if (d.flag) t.needs_review++;
    if (d.manual) t.corrected_days++;
    if (d.worked_out) t.worked_out_days++;
    if (d.correction_waiting) t.corrections_waiting++;
    if (d.overtime_status === 'pending') t.overtime_waiting++;
    if (WORKED.includes(d.status)) { t.worked_min += d.worked_min; t.late_min += d.late_min; t.early_min += d.early_min; }
    t.overtime_ok_min += d.overtime_ok_min;
    if (d.break_state === 'not_analysed') t.breaks_not_analysed++;
    if (d.break_count > 0) { t.break_days++; t.breaks_total += d.break_count; }
    if (d.break_count > 1) t.multiple_break_days++;
    if (d.break_out && d.break_in) t.complete_breaks++;
    t.break_min += d.break_min;
    if (d.long_break_min > 0) { t.long_breaks++; t.long_break_min += d.long_break_min; }
    if (d.break_state === 'missing_in') t.missing_break_in++;
    if (d.break_state === 'none') t.no_break_days++;
    // Incomplete: a punch missing (check-in, check-out or the return from a break), or anything else still flagged.
    if (INCOMPLETE.includes(d.flag) || d.break_state === 'missing_in') t.incomplete_days++;
    if (d.status === 'no_data' || d.exception_status === 'held') t.waiting_days++;
    if (d.exception_status === 'pending' || d.exception_status === 'under_review') t.open_exceptions++;
    if (d.exception_status === 'resolved') t.resolved_exceptions++;
  }
  t.avg_break_min = t.complete_breaks ? Math.round(t.break_min / t.complete_breaks) : 0;
  return t;
}

// The exact dates behind the figures, so HR can see which days someone was late or absent without opening every day.
export const DATE_KINDS = {
  late: d => d.status === 'late' || d.status === 'half_day',
  absent: d => d.status === 'absent',
  leave: d => d.working && (d.status === 'leave' || d.leave_part > 0),
  missing: d => d.flag === 'missing_in' || d.flag === 'missing_out',
  incomplete: d => INCOMPLETE.includes(d.flag) || d.break_state === 'missing_in',
  waiting: d => d.status === 'no_data' || d.exception_status === 'held',
  corrected: d => d.manual,
  breaks: d => d.break_state === 'long' || d.break_state === 'missing_in',
};
export function datesOf(days) {
  return Object.fromEntries(Object.entries(DATE_KINDS).map(([k, f]) => [k, days.filter(f).map(d => d.date)]));
}

// Why HR may want to look at this person's month before payroll. Information only.
export function attention(t) {
  const out = [];
  if (t.late_days >= ATTENTION.late_days) out.push({ key: 'late', text: `Late ${t.late_days} times` });
  if (t.absent_days >= ATTENTION.absent_days) out.push({ key: 'absent', text: `Absent ${t.absent_days} days` });
  if (t.missing_in + t.missing_out > 0) out.push({ key: 'missing', text: `${t.missing_in + t.missing_out} incomplete day${t.missing_in + t.missing_out === 1 ? '' : 's'}` });
  const other = t.needs_review - t.missing_in - t.missing_out;
  if (other > 0) out.push({ key: 'review', text: `${other} day${other === 1 ? '' : 's'} to review` });
  if (t.waiting_days) out.push({ key: 'waiting', text: `${t.waiting_days} day${t.waiting_days === 1 ? '' : 's'} waiting for reader data` });
  if (t.corrections_waiting) out.push({ key: 'correction', text: `${t.corrections_waiting} correction${t.corrections_waiting === 1 ? '' : 's'} waiting` });
  if (t.overtime_waiting) out.push({ key: 'overtime', text: `Overtime to approve on ${t.overtime_waiting} day${t.overtime_waiting === 1 ? '' : 's'}` });
  if (t.long_breaks) out.push({ key: 'breaks', text: `${t.long_breaks} long break${t.long_breaks === 1 ? '' : 's'}` });
  return out;
}

const STATUS_FILTER = {
  all: () => true,
  late: t => t.late_days > 0,
  absent: t => t.absent_days > 0,
  leave: t => t.leave_days > 0,
  missing: t => t.missing_in + t.missing_out > 0,
  incomplete: t => t.incomplete_days > 0,
  corrected: t => t.corrected_days > 0,
  breaks: t => t.long_breaks + t.missing_break_in > 0,
  attention: (t, a) => a.length > 0,
};
export const STATUS_FILTERS = Object.keys(STATUS_FILTER);

// The whole report: one entry per person with the month's figures, and (withDays) every day.
export async function monthReport(depts, query, { withDays = false } = {}) {
  const month = isMonth(query.month) ? query.month : today().slice(0, 7);
  const from = month + '-01', to = monthEnd(month);
  const status = STATUS_FILTER[query.status] ? query.status : 'all';
  const emps = await people(depts, { from, to, departmentId: +query.department_id || null, employeeId: +query.employee_id || null, search: query.search });
  const s = await getSettings();
  const data = emps.length ? await load(emps, from, to) : null;
  const list = [];
  for (const e of emps) {
    const days = await daysOf(e, from, to, data, s);
    const t = totals(days), a = attention(t);
    if (!STATUS_FILTER[status](t, a)) continue;
    list.push({ employee: e, totals: t, attention: a, dates: datesOf(days), ...(withDays ? { days } : {}) });
  }
  return { month, from, to, until: to < today() ? to : today(), status, thresholds: ATTENTION, people: list };
}
