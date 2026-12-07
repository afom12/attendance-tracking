// Attendance rules: turns raw fingerprint punches into one attendance record per employee per day.
import { q, q1, getSettings } from './db.js';
import { local, toUTC, weekdayOf, addDays, today, notify } from './util.js';

// The schedule row for an employee on a date, or null when it is not a working day for them.
// An employee with any personal days (part-time staff) uses only those days.
export async function scheduleFor(empId, date) {
  const wd = weekdayOf(date);
  const custom = await q('SELECT * FROM employee_days WHERE employee_id=$1', [empId]);
  if (custom.length) return custom.find(r => r.weekday === wd) || null;
  return q1(`SELECT sd.* FROM shift_days sd JOIN employees e ON e.shift_id = sd.shift_id
             WHERE e.id=$1 AND sd.weekday=$2`, [empId, wd]);
}

// Breaks. The reader only records times, so the order of a day's punches says what each one is:
// the first is the arrival, the last is the departure, and those in between go out and come back in pairs.
// Two cases need the schedule's break:
// - a last punch soon after the break ends (up to BREAK_RETURN_MIN later) is someone back from the break,
//   not someone going home at 13:30; they have not left yet, or forgot to punch out;
// - before the working day is over, a second punch around the break is someone at the break, not gone home.
export const BREAK_RETURN_MIN = 60, BREAK_NEAR_MIN = 30;
export function splitPunches(times, sched, { dayOver = true } = {}) {
  const none = { inAt: times[0] ?? null, outAt: times.length > 1 ? times.at(-1) : null, breaks: [] };
  if (times.length < 2) return none;
  const hasBreak = sched && sched.break_start != null && sched.end_min > sched.break_end;
  const lastMin = local(times.at(-1)).min;
  let middle, outAt;
  if (hasBreak && times.length >= 3 && lastMin <= sched.break_end + BREAK_RETURN_MIN) { middle = times.slice(1); outAt = null; }
  else if (hasBreak && times.length === 2 && !dayOver && lastMin >= sched.break_start - BREAK_NEAR_MIN && lastMin <= sched.break_end) { middle = times.slice(1); outAt = null; }
  else { middle = times.slice(1, -1); outAt = times.at(-1); }
  const breaks = [];
  for (let i = 0; i < middle.length; i += 2) breaks.push({ out: middle[i], in: middle[i + 1] ?? null });
  return { inAt: times[0], outAt, breaks };
}
// The break shown on the day: the one that overlaps the scheduled break most (else the first one).
// Minutes away count only breaks with both punches.
export function breakFigures(breaks, sched, s) {
  const span = b => b.in ? Math.round((b.in - b.out) / 60000) : 0;
  const away = breaks.reduce((n, b) => n + span(b), 0);
  let main = breaks[0] || null;
  if (sched && sched.break_start != null && breaks.length > 1) {
    // Minutes inside the scheduled break; negative is how far outside it.
    const overlap = b => { const o = local(b.out).min, i = b.in ? local(b.in).min : o + 1; return Math.min(i, sched.break_end) - Math.max(o, sched.break_start); };
    main = breaks.reduce((best, b) => overlap(b) > overlap(best) ? b : best);
  }
  const allowed = sched && sched.break_start != null ? sched.break_end - sched.break_start : 0;
  const long = main?.in ? span(main) - allowed : 0;
  return { break_out: main?.out ?? null, break_in: main?.in ?? null, break_min: away,
           long_break_min: long > +(s?.grace_min ?? 0) ? long : 0, break_count: breaks.length };
}

// The breaks punched between an arrival and a departure HR typed in: the real punches strictly between
// them (a minute's margin so the punches HR's times came from are not counted twice), in pairs.
export async function breaksBetween(empId, date, inAt, outAt, s) {
  const rows = await q('SELECT punched_at FROM punches WHERE employee_id=$1 AND punched_at > $2 AND punched_at < $3 ORDER BY punched_at',
    [empId, new Date(inAt.getTime() + 60000), outAt ? new Date(outAt.getTime() - 60000) : toUTC(date, 1440)]);
  const times = [];
  for (const { punched_at } of rows) if (!times.length || punched_at - times.at(-1) >= +s.dedupe_min * 60000) times.push(punched_at);
  const breaks = [];
  for (let i = 0; i < times.length; i += 2) breaks.push({ out: times[i], in: times[i + 1] ?? null });
  return breaks;
}

// Pure calculation, shared by automatic processing and HR manual edits.
export function computeRecord({ inAt, outAt, sched, holiday, leave, dayOver, s, breaks = [] }) {
  const r = { check_in: inAt, check_out: outAt, status: 'present', late_min: 0, early_min: 0, worked_min: 0, overtime_min: 0, flag: null,
              ...breakFigures(breaks, sched, s) };
  const inMin = local(inAt).min;
  if (!sched || holiday || leave) { r.status = 'extra'; r.flag = 'unscheduled'; }
  else {
    const late = inMin - sched.start_min;
    if (late > +s.grace_min) { r.late_min = late; r.status = late >= +s.half_day_min ? 'half_day' : 'late'; }
  }
  if (outAt) {
    const outMin = local(outAt).date === local(inAt).date ? local(outAt).min : 1440;
    let worked = outMin - inMin;
    // Take off the scheduled break, or the time actually away when that is longer.
    const scheduled = sched && sched.break_start != null ? Math.max(0, Math.min(outMin, sched.break_end) - Math.max(inMin, sched.break_start)) : 0;
    worked -= Math.max(scheduled, r.break_min);
    r.worked_min = Math.max(0, worked);
    if (sched && r.status !== 'extra') {
      const early = sched.end_min - outMin;
      if (early > +s.early_tolerance_min) r.early_min = early;
      const ot = outMin - sched.end_min;
      if (ot >= +s.overtime_min) r.overtime_min = ot;
    }
  } else if (dayOver) r.flag = r.flag || 'missing_out';
  return r;
}

// The hours expected on one day, after a half-day leave and any approved permission:
// leave in the morning moves the start to the end of the break, leave in the afternoon moves the end
// to the start of the break (the middle of the day when there is no break). A permission that touches
// the start or the end of the day moves it; one in the middle of the day changes nothing here.
export function expectedHours(sched, { half = null, perms = [] } = {}) {
  if (!sched) return null;
  let start = sched.start_min, end = sched.end_min;
  const middle = Math.round((start + end) / 2);
  if (half === 'am') start = sched.break_end ?? middle;
  if (half === 'pm') end = sched.break_start ?? middle;
  for (const p of [...perms].sort((x, y) => x.from_min - y.from_min)) if (p.from_min <= start && p.to_min > start) start = Math.min(p.to_min, end);
  for (const p of [...perms].sort((x, y) => y.to_min - x.to_min)) if (p.to_min >= end && p.from_min < end) end = Math.max(p.from_min, start);
  return { ...sched, start_min: start, end_min: end };
}
// Everything about one person's day that the rules need, in one place.
export async function dayContext(empId, date) {
  const base = await scheduleFor(empId, date);
  const leave = await q1(`SELECT half FROM leave_requests WHERE employee_id=$1 AND status='approved'
                          AND start_date <= $2 AND end_date >= $2 ORDER BY half NULLS FIRST LIMIT 1`, [empId, date]);
  const perms = await q("SELECT from_min, to_min FROM permissions WHERE employee_id=$1 AND date=$2 AND status='approved'", [empId, date]);
  const half = leave?.half || null;
  return { base, sched: expectedHours(base, { half, perms }), fullLeave: !!leave && !half, half,
    leavePart: half && base ? 0.5 : 0, excused: perms.reduce((n, p) => n + (p.to_min - p.from_min), 0),
    holiday: !!(await q1('SELECT 1 FROM holidays WHERE date=$1', [date])) };
}
// Overtime counts only when approved. A decision stays while the minutes stay the same;
// if the day is recalculated to a different amount, it is asked again.
export function overtimeFields(old, minutes, s) {
  if (!(minutes > 0)) return { overtime_status: null, overtime_ok_min: 0, overtime_by: null, overtime_note: null };
  if (s.overtime_needs_approval !== 'true') return { overtime_status: 'approved', overtime_ok_min: minutes, overtime_by: null, overtime_note: null };
  if (old && old.overtime_min === minutes && ['approved', 'rejected'].includes(old.overtime_status))
    return { overtime_status: old.overtime_status, overtime_ok_min: old.overtime_ok_min, overtime_by: old.overtime_by, overtime_note: old.overtime_note };
  return { overtime_status: 'pending', overtime_ok_min: 0, overtime_by: null, overtime_note: null };
}

// What one person's day is by the rules, without saving anything. Used by processDay (which saves it)
// and by the monthly report for a working day the scheduler has not recorded yet.
// Returns null for no such person; { existing, manual: true } for a day HR set by hand;
// otherwise { existing, r, part, ctx } where r is null when there is nothing to record (day off, not employed).
export async function computeDay(empId, date, s) {
  s = s || await getSettings();
  const emp = await q1('SELECT id, hire_date, active, left_on, track_attendance FROM employees WHERE id=$1', [empId]);
  if (!emp) return null;
  const existing = await q1('SELECT * FROM attendance WHERE employee_id=$1 AND date=$2', [empId, date]);
  if (existing?.manual) return { existing, manual: true };   // HR edits are never overwritten
  const nowL = local(new Date());
  const ctx = await dayContext(empId, date), sched = ctx.sched;
  const rows = await q('SELECT punched_at, source FROM punches WHERE employee_id=$1 AND punched_at >= $2 AND punched_at < $3 ORDER BY punched_at',
    [empId, toUTC(date, 0), toUTC(date, 1440)]);
  // Ignore repeat punches: keep a punch only if it is far enough from the last kept one.
  const times = [];
  for (const { punched_at } of rows)
    if (!times.length || punched_at - times.at(-1) >= +s.dedupe_min * 60000) times.push(punched_at);
  const { holiday, fullLeave: leave } = ctx;
  const dayOver = date < nowL.date || (date === nowL.date && nowL.min >= (sched ? sched.end_min : 1440));

  let r;
  // One punch in the second half of the working day is someone leaving who did not record arriving.
  // Reading it as an arrival would make them hours late (a half day) with a missing departure, which is wrong twice.
  // A phone check-in is pressed on purpose to arrive, so this guess applies to reader punches only.
  const fromPhone = rows.some(p => String(p.source || '').startsWith('phone'));
  const loneLeaving = times.length === 1 && sched && !holiday && !leave && !fromPhone && local(times[0]).min >= Math.round((sched.start_min + sched.end_min) / 2);
  if (loneLeaving) {
    r = { check_in: null, check_out: times[0], status: 'present', late_min: 0, early_min: 0, worked_min: 0, overtime_min: 0, flag: 'missing_in' };
  } else if (times.length) {
    const { inAt, outAt, breaks } = splitPunches(times, sched, { dayOver });
    r = computeRecord({ inAt, outAt, sched, holiday, leave, dayOver, s, breaks });
    // A phone check-in made outside the office is shown to HR for review.
    if (!r.flag && rows.some(p => p.source === 'phone-field')) r.flag = 'field';
  } else {
    let status;
    if (leave) status = 'leave';
    else if (holiday) status = 'holiday';
    // Someone who has left keeps their record up to their last day; nothing is added after it.
    else if (!sched || date > nowL.date || (emp.hire_date && date < emp.hire_date) ||
             (!emp.active && (!emp.left_on || date > emp.left_on)) || !emp.track_attendance) status = null;
    else status = dayOver ? 'absent' : 'not_in';
    if (!status) return { existing, r: null, ctx };
    r = { check_in: null, check_out: null, status, late_min: 0, early_min: 0, worked_min: 0, overtime_min: 0, flag: null };
  }
  const part = r.status === 'leave' || r.status === 'holiday' ? 0 : ctx.leavePart;
  return { existing, r, part, ctx };
}

export async function processDay(empId, date, s) {
  s = s || await getSettings();
  const c = await computeDay(empId, date, s);
  if (!c) return null;
  if (c.manual) return c.existing;
  const { existing, r, part, ctx } = c;
  if (!r) { if (existing) await q('DELETE FROM attendance WHERE id=$1', [existing.id]); return null; }
  const ot = overtimeFields(existing, r.overtime_min, s);
  return q1(`INSERT INTO attendance (employee_id, date, check_in, check_out, status, late_min, early_min, worked_min, overtime_min, flag,
                 leave_part, excused_min, overtime_status, overtime_ok_min, overtime_by, overtime_note, break_out, break_in, break_min, long_break_min, break_count)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
             ON CONFLICT (employee_id, date) DO UPDATE SET check_in=$3, check_out=$4, status=$5, late_min=$6,
               early_min=$7, worked_min=$8, overtime_min=$9, flag=$10, leave_part=$11, excused_min=$12,
               overtime_status=$13, overtime_ok_min=$14, overtime_by=$15, overtime_note=$16,
               break_out=$17, break_in=$18, break_min=$19, long_break_min=$20, break_count=$21 RETURNING *`,
    [empId, date, r.check_in, r.check_out, r.status, r.late_min, r.early_min, r.worked_min, r.overtime_min, r.flag,
     part, ctx.excused, ot.overtime_status, ot.overtime_ok_min, ot.overtime_by, ot.overtime_note,
     r.break_out ?? null, r.break_in ?? null, r.break_min ?? 0, r.long_break_min ?? 0, r.break_count ?? 0]);
}

export async function processRange(from, to, empIds) {
  const s = await getSettings();
  const ids = empIds || (await q('SELECT id FROM employees WHERE active AND track_attendance')).map(r => r.id);
  const last = to > today() ? today() : to;
  for (let d = from; d <= last; d = addDays(d, 1))
    for (const id of ids) await processDay(id, d, s);
}

// Store punches (skipping exact duplicates), link them to employees, and recalculate the affected days.
export async function ingestPunches(list, { deviceId = null, source = 'device', note = null } = {}) {
  let saved = 0, unknown = 0;
  const touched = new Set();
  for (const p of list) {
    if (!p.fingerprint_id || !(p.at instanceof Date) || isNaN(p.at)) continue;
    const emp = await q1('SELECT id FROM employees WHERE fingerprint_id=$1', [String(p.fingerprint_id)]);
    const row = await q1(`INSERT INTO punches (device_id, fingerprint_id, employee_id, punched_at, source, note)
                          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (fingerprint_id, punched_at) DO NOTHING RETURNING id`,
      [deviceId, String(p.fingerprint_id), emp?.id ?? null, p.at, source, note]);
    if (!row) continue;
    saved++;
    if (emp) touched.add(emp.id + '|' + local(p.at).date); else unknown++;
  }
  const s = await getSettings();
  for (const key of touched) { const [id, date] = key.split('|'); await processDay(+id, date, s); }
  if (deviceId) await q('UPDATE devices SET last_sync_at = now() WHERE id=$1', [deviceId]);
  return { received: list.length, saved, unknown };
}

// Working days in a range for one employee (their scheduled days, minus holidays).
export async function countLeaveDays(empId, start, end, calendarDays, half = null) {
  // A half day is half of one working day, whatever the kind of leave.
  if (half) return (await scheduleFor(empId, start)) && !(await q1('SELECT 1 FROM holidays WHERE date=$1', [start])) ? 0.5 : 0;
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (calendarDays) { n++; continue; }
    if (await q1('SELECT 1 FROM holidays WHERE date=$1', [d])) continue;
    if (await scheduleFor(empId, d)) n++;
  }
  return n;
}

// Leave balance for a year, created on first use. Annual leave is pro-rated for part-time staff.
export async function getBalance(empId, type, year) {
  const found = await q1('SELECT * FROM leave_balances WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3', [empId, type.id, year]);
  if (found) return found;
  let entitled = type.days_per_year;
  if (type.is_annual) {
    const s = await getSettings();
    const emp = await q1('SELECT hire_date, shift_id FROM employees WHERE id=$1', [empId]);
    if (s.annual_extra_day_every_2_years === 'true' && emp.hire_date) {
      const years = year - +emp.hire_date.slice(0, 4);
      if (years > 1) entitled += Math.floor((years - 1) / 2);
    }
    const own = (await q1('SELECT count(*)::int AS n FROM employee_days WHERE employee_id=$1', [empId])).n;
    const full = (await q1('SELECT count(*)::int AS n FROM shift_days WHERE shift_id=$1', [emp.shift_id])).n;
    if (own && full && own < full) entitled = Math.round(entitled * own / full * 2) / 2;
    // Starting part-way through a year earns that share of the year (the month of starting counts).
    if (s.annual_prorate_first_year === 'true' && emp.hire_date && +emp.hire_date.slice(0, 4) === year)
      entitled = Math.round(entitled * (13 - +emp.hire_date.slice(5, 7)) / 12 * 2) / 2;
    // Unused days from last year move over, up to the limit HR has set.
    const carry = +s.carry_over_max_days;
    if (carry > 0) {
      const last = await q1('SELECT entitled, used FROM leave_balances WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3', [empId, type.id, year - 1]);
      if (last) entitled += Math.min(carry, Math.max(0, last.entitled - last.used));
    }
  }
  // Two requests can ask for the same new balance at once; the second one reads what the first wrote.
  return (await q1(`INSERT INTO leave_balances (employee_id, leave_type_id, year, entitled) VALUES ($1,$2,$3,$4)
                    ON CONFLICT DO NOTHING RETURNING *`, [empId, type.id, year, entitled]))
    || q1('SELECT * FROM leave_balances WHERE employee_id=$1 AND leave_type_id=$2 AND year=$3', [empId, type.id, year]);
}
