// Attendance exceptions: problems with a day that need HR's attention, one row per problem
// (attendance_exceptions). The rules in engine.js decide what a day is; this file decides which of its
// problems are genuine, keeps each one's status, and never changes the attendance record itself.
//
// Life of an exception:
//   open      raised once the day is over (expected end + checkout_grace_min) and the reader's data for it is in
//   review    HR is looking into it
//   held      the reader's data for that day has not all arrived yet; it waits under the reader incident
//   resolved  corrected (HR entered verified times), accepted (HR accepted the record as it is), or
//             cleared (punches that arrived later complete the day; the record was recalculated from them)
// Every change is written to the audit log (entity 'attendance_exception').
import { q, q1 } from './db.js';
import { local, audit } from './util.js';

// The kinds, most important first: attendance.flag keeps the first open one as the day's summary,
// so the existing reports, exports and counts keep working.
export const KINDS = {
  missing_in: { category: 'missing', label: 'Missing check-in', needsTime: true },
  missing_out: { category: 'missing', label: 'Missing check-out', needsTime: true },
  missing_break_out: { category: 'break', label: 'Missing break-out' },
  missing_break_in: { category: 'break', label: 'Missing break-in' },
  missing_break: { category: 'break', label: 'No break punches' },
  conflicting_punches: { category: 'conflict', label: 'Conflicting punches' },
  unscheduled: { category: 'unusual', label: 'Worked on a non-working day' },
  field: { category: 'unusual', label: 'Checked in outside the office' },
  long_day: { category: 'unusual', label: 'Unusually long day' },
  short_day: { category: 'unusual', label: 'Unusually short day' },
  night_punch: { category: 'unusual', label: 'Punch at night' },
};
export const PRIORITY = Object.keys(KINDS);
export const CATEGORIES = { missing: 'Missing check-in or check-out', break: 'Missing break punches', conflict: 'Duplicate or conflicting punches', unusual: 'Unusual records' };
const ACTIVE = ['open', 'review'];

// The day's summary flag: the most important problem that is open or under review (held ones wait for data).
export const flagOf = rows => PRIORITY.find(k => rows.some(r => r.kind === k && ACTIVE.includes(r.status))) || null;

// Until when the readers' punches are known to be in: the oldest last contact among the readers that
// have ever sent anything. Null when there is no reader (phone check-ins only): nothing is held back then.
// A reader that is retired for good must be deleted (Settings > Fingerprint readers), or it holds days back.
export async function readerCoverage() {
  const r = await q1('SELECT min(last_sync_at) AS at FROM devices WHERE last_sync_at IS NOT NULL');
  return r?.at ? new Date(r.at) : null;
}

// The genuine problems of one finished day, from its punches and the record the rules produced.
// Pure: no database. An absence (no punches at all) is not an exception: it is reported as Absent.
//   r            the computed record (check_in, check_out, worked_min, ...)
//   times        the punches kept (repeats removed), as Dates
//   sources      the punch sources of the day ('device', 'phone', 'phone-field', 'import')
//   sched        the expected hours after half-day leave and permissions (null: not a working day)
//   ctx          dayContext: holiday, fullLeave, excused (minutes covered by a mid-day permission)
//   loneLeaving  the single punch was read as a departure (missing check-in)
//   approvedOt   overtime minutes already approved on this day
export function detectIssues({ r, times, sources = [], sched, ctx, s, loneLeaving = false, breaks = [], approvedOt = 0 }) {
  const out = [];
  const add = (kind, detail = {}) => {
    const had = out.find(i => i.kind === kind);
    if (had) had.detail.punches = [...(had.detail.punches || []), ...(detail.punches || [])];
    else out.push({ kind, detail });
  };
  if (!times.length) return out;
  const working = !!sched && !ctx.holiday && !ctx.fullLeave;
  const min = d => local(d).min;
  if (!working) add('unscheduled', { reason: !sched ? 'day_off' : ctx.holiday ? 'holiday' : 'leave' });
  if (sources.includes('phone-field')) add('field');
  if (loneLeaving) add('missing_in', { missing: ['check_in'] });
  else if (r.check_in && !r.check_out) add('missing_out', { missing: ['check_out'] });

  // A break with only one side punched. When it is the day's last punch (no departure after it) it is a going
  // out with no return: no break-in, or the person left early; with missing_out above, HR enters what happened.
  // Between an arrival and a departure the reader cannot say which side it was, so the time decides:
  // nearer the end of the scheduled break it is a return with no going out, otherwise a going out with no return.
  for (const b of breaks) {
    if (b.in) continue;
    const m = min(b.out), last = !r.check_out && b === breaks.at(-1);
    const back = !last && sched?.break_start != null && Math.abs(m - sched.break_end) < Math.abs(m - sched.break_start);
    add(back ? 'missing_break_out' : 'missing_break_in', { missing: [back ? 'break_out' : 'break_in'], punches: [b.out] });
  }
  // No break punches at all, only when the company requires them and the day ran across the scheduled break.
  if (s.break_punch_required === 'true' && working && sched.break_start != null && r.check_in && r.check_out && !breaks.length
      && min(r.check_in) < sched.break_start && min(r.check_out) > sched.break_end)
    add('missing_break', { missing: ['break_out', 'break_in'] });

  if (r.check_in && r.check_out) {
    // Long day: the time between arrival and departure. A schedule longer than the limit, and overtime
    // already approved, raise the limit for that day.
    const span = Math.round((new Date(r.check_out) - new Date(r.check_in)) / 60000);
    const planned = working ? sched.end_min - sched.start_min : 0;
    const limit = Math.max(+s.long_day_min, planned) + (approvedOt || 0);
    if (+s.long_day_min > 0 && span > limit) add('long_day', { span_min: span, limit_min: limit });
    // Short day: little time worked on a day that was expected to be longer (half-day leave and
    // permissions shorten what was expected).
    const expected = working ? planned - (ctx.excused || 0) : 0;
    if (working && +s.short_day_min > 0 && r.worked_min < +s.short_day_min && expected > +s.short_day_min)
      add('short_day', { worked_min: r.worked_min, expected_min: expected });
  }
  // Punches at night, outside the person's own working hours.
  const from = +s.night_from_hour * 60, to = +s.night_to_hour * 60;
  if (from !== to) {
    const night = times.filter(t => {
      const m = min(t), dark = from > to ? m >= from || m < to : m >= from && m < to;
      return dark && !(working && m >= sched.start_min && m <= sched.end_min);
    });
    if (night.length) add('night_punch', { punches: night });
  }
  return out;
}

const SYSTEM = null;
const note = (row, extra = {}) => ({ kind: row.kind, date: row.date, employee_id: row.employee_id, status: row.status, ...extra });
async function setStatus(row, status, action, extra = {}, user = SYSTEM) {
  const fields = { status, updated_at: new Date(), ...extra };
  const keys = Object.keys(fields);
  const next = await q1(`UPDATE attendance_exceptions SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1 RETURNING *`,
    [row.id, ...keys.map(k => fields[k])]);
  await audit(user, action, 'attendance_exception', row.id, note(row), note(next, { resolution: next.resolution, resolution_note: next.resolution_note }));
  return next;
}
const CLEAR = { resolution: 'cleared', resolved_by: null, review_by: null, review_at: null };

// Bring a day's exceptions in line with what the rules found. Returns the day's summary flag.
//   closed   the day is over (expected end + grace); before that nothing is raised or cleared
//   waiting  the day is over but the readers' data for it is not all in: open problems are held, none raised
//   issues   detectIssues() for the day (only meaningful when closed and not waiting)
// Problems HR settled (corrected or accepted) stay settled. A problem the punches now answer is cleared;
// one that comes back after being cleared is opened again. Conflicting punches are raised by ingestion
// and settled only by HR, so they are left alone here.
export async function syncExceptions(empId, date, { closed, waiting, issues = [] }) {
  let rows = await q('SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2', [empId, date]);
  if (!closed) return flagOf(rows);
  const out = [];
  if (waiting) {
    for (const row of rows)
      out.push(row.status === 'open' && row.kind !== 'conflicting_punches'
        ? await setStatus(row, 'held', 'exception-held', { detail: { ...row.detail, held_at: new Date() } }) : row);
    return flagOf(out);
  }
  const want = new Map(issues.map(i => [i.kind, i.detail]));
  for (const [kind, detail] of want) {
    const row = rows.find(r => r.kind === kind);
    if (!row) {
      const made = await q1(`INSERT INTO attendance_exceptions (employee_id, date, kind, detail) VALUES ($1,$2,$3,$4)
        ON CONFLICT (employee_id, date, kind) DO NOTHING RETURNING *`, [empId, date, kind, detail]);
      if (made) { await audit(SYSTEM, 'exception-raised', 'attendance_exception', made.id, null, note(made, { detail })); out.push(made); }
    } else if (row.status === 'held') out.push(await setStatus(row, 'open', 'exception-released', { detail }));
    else if (row.status === 'resolved' && row.resolution === 'cleared')
      out.push(await setStatus(row, 'open', 'exception-reopened', { detail, resolution: null, resolved_at: null, resolution_note: null }));
    else if (ACTIVE.includes(row.status) && JSON.stringify(row.detail) !== JSON.stringify(detail))
      out.push(await q1('UPDATE attendance_exceptions SET detail=$2, updated_at=now() WHERE id=$1 RETURNING *', [row.id, detail]));
    else out.push(row);
  }
  for (const row of rows) {
    if (want.has(row.kind)) continue;
    if (row.kind !== 'conflicting_punches' && [...ACTIVE, 'held'].includes(row.status))
      out.push(await setStatus(row, 'resolved', 'exception-cleared', { ...CLEAR, resolved_at: new Date(),
        resolution_note: 'No longer applies: the punches now on record complete the day.' }));
    else out.push(row);
  }
  return flagOf(out);
}

// Recalculate attendance.flag from the day's exceptions after HR acted on one of them.
// When the last open problem is settled, the older resolved_* columns are filled in as before.
export async function refreshFlag(empId, date, user = null) {
  const flag = flagOf(await q('SELECT kind, status FROM attendance_exceptions WHERE employee_id=$1 AND date=$2', [empId, date]));
  const a = await q1('SELECT id, flag FROM attendance WHERE employee_id=$1 AND date=$2', [empId, date]);
  if (!a || a.flag === flag) return flag;
  if (a.flag && !flag) await q(`UPDATE attendance SET flag=NULL, resolved_flag=$2, resolved_by=$3, resolved_at=now(), review_by=NULL, review_at=NULL WHERE id=$1`,
    [a.id, a.flag, user?.id ?? null]);
  else await q('UPDATE attendance SET flag=$2 WHERE id=$1', [a.id, flag]);
  return flag;
}

// HR saved verified times for a day: its open problems are settled as corrected, except a missing
// check-out that is still missing (a check-in was given without a check-out), which stays open.
export async function settleCorrected(user, empId, date, { stillMissingOut = false, how = 'corrected' } = {}) {
  const rows = await q('SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2', [empId, date]);
  for (const row of rows) {
    if (row.status === 'resolved') continue;
    if (stillMissingOut && row.kind === 'missing_out') continue;
    await setStatus(row, 'resolved', 'exception-corrected', { resolution: how, resolved_by: user.id, resolved_at: new Date(),
      review_by: null, review_at: null, resolution_note: how === 'correction_approved' ? 'Correction request approved' : 'Verified times entered by HR' }, user);
  }
  if (stillMissingOut && !rows.some(r => r.kind === 'missing_out' && r.status !== 'resolved')) {
    const made = await q1(`INSERT INTO attendance_exceptions (employee_id, date, kind, detail) VALUES ($1,$2,'missing_out','{"missing":["check_out"]}')
      ON CONFLICT (employee_id, date, kind) DO UPDATE SET status='open', resolution=NULL, resolved_by=NULL, resolved_at=NULL, updated_at=now() RETURNING *`, [empId, date]);
    await audit(user, 'exception-raised', 'attendance_exception', made.id, null, note(made, { reason: 'check-in entered without a check-out' }));
  }
}

// Reader punches that arrived for a day HR had already set by hand, at times HR did not enter.
// HR's record is kept as it is; the difference is raised so HR can decide which is right.
export async function raiseConflict(row, newTimes, dedupeMin) {
  const hr = ['check_in', 'break_out', 'break_in', 'check_out'].map(k => row[k]).filter(Boolean).map(t => new Date(t).getTime());
  const differ = newTimes.filter(t => !hr.some(h => Math.abs(h - t.getTime()) < Math.max(1, dedupeMin) * 60000));
  if (!differ.length) return;
  const date = typeof row.date === 'string' ? row.date : local(row.date).date;
  const old = await q1("SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2 AND kind='conflicting_punches'", [row.employee_id, date]);
  const known = new Set((old?.detail?.punches || []).map(t => new Date(t).getTime()));
  const fresh = differ.filter(t => !known.has(t.getTime()));
  if (old && !fresh.length) return;
  const detail = { punches: [...(old?.detail?.punches || []), ...fresh].map(t => new Date(t).toISOString()).sort(),
    recorded: { check_in: row.check_in, break_out: row.break_out, break_in: row.break_in, check_out: row.check_out } };
  if (!old) {
    const made = await q1(`INSERT INTO attendance_exceptions (employee_id, date, kind, detail) VALUES ($1,$2,'conflicting_punches',$3) RETURNING *`, [row.employee_id, date, detail]);
    await audit(SYSTEM, 'exception-raised', 'attendance_exception', made.id, null, note(made, { detail }));
  } else if (old.status === 'resolved') await setStatus(old, 'open', 'exception-reopened', { detail, resolution: null, resolved_at: null, resolved_by: null, resolution_note: null });
  else await q('UPDATE attendance_exceptions SET detail=$2, updated_at=now() WHERE id=$1', [old.id, detail]);
  await refreshFlag(row.employee_id, date);
}

// HR's own decisions on one exception. The attendance record is not changed by either.
export async function reviewException(user, row, on) {
  if (!['open', 'review'].includes(row.status)) throw Object.assign(new Error(row.status === 'held'
    ? 'This exception is waiting for the reader data; it opens again by itself when the data arrives.' : 'This exception is already resolved.'), { status: 400 });
  const next = await setStatus(row, on ? 'review' : 'open', on ? 'exception-review' : 'exception-review-cleared',
    { review_by: on ? user.id : null, review_at: on ? new Date() : null }, user);
  await q('UPDATE attendance SET review_by=$3, review_at=$4 WHERE employee_id=$1 AND date=$2', [row.employee_id, row.date, on ? user.id : null, on ? new Date() : null]);
  return next;
}
export async function acceptException(user, row, text) {
  const fail = m => { throw Object.assign(new Error(m), { status: 400 }); };
  if (row.status === 'resolved') fail('This exception is already resolved.');
  if (row.status === 'held') fail('This exception is waiting for the reader data. Decide once the data has arrived.');
  if (KINDS[row.kind]?.needsTime) fail(`A ${KINDS[row.kind].label.toLowerCase()} needs a verified time. Use Correct the record instead.`);
  const next = await setStatus(row, 'resolved', 'exception-accepted', { resolution: 'accepted', resolved_by: user.id, resolved_at: new Date(),
    review_by: null, review_at: null, resolution_note: (text || '').trim().slice(0, 500) || 'Accepted as recorded' }, user);
  await refreshFlag(row.employee_id, row.date, user);
  return next;
}
