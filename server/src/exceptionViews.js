// What the Exceptions page reads: the list with each problem's full context, the summary (counts,
// reader incidents, repeated patterns), and one day's details with its complete history. Read-only.
import { q, q1 } from './db.js';
import { local, toUTC, today, addDays, isDate, weekdayOf } from './util.js';
import { expectedHours, dayContext } from './engine.js';
import { devicesHealth } from './devices.js';
import { KINDS, CATEGORIES } from './exceptions.js';

// Status names used by the screens and the monthly report (pending = unresolved).
const STATUS_NAME = { open: 'pending', review: 'under_review', held: 'held', resolved: 'resolved' };
export const STATES = { open: ['open'], pending: ['open'], review: ['review'], held: ['held'], resolved: ['resolved'], active: ['open', 'review'] };

// The filters, checked. Dates default to the last 60 days and may cover at most a year.
export function exceptionFilter(query) {
  const state = query.state || 'open';
  if (!STATES[state]) return { error: 'Unknown exception state' };
  const to = isDate(query.to) ? query.to : today();
  let from = isDate(query.from) ? query.from : addDays(to, -60);
  if (from > to) return { error: 'The start date is after the end date' };
  if (Date.parse(to) - Date.parse(from) > 366 * 864e5) from = addDays(to, -366);
  // The dashboard links with ?flag=missing_in, missing_out or other.
  let kinds = null;
  if (query.kind && KINDS[query.kind]) kinds = [query.kind];
  else if (query.category && CATEGORIES[query.category]) kinds = Object.keys(KINDS).filter(k => KINDS[k].category === query.category);
  else if (query.flag === 'other') kinds = Object.keys(KINDS).filter(k => !['missing_in', 'missing_out'].includes(k));
  else if (query.flag && KINDS[query.flag]) kinds = [query.flag];
  return { state, statuses: STATES[state], from, to, kinds, search: String(query.q || query.search || '').trim().slice(0, 80) || null,
    departmentId: +query.department_id || null, employeeId: +query.employee_id || null };
}

const SCOPE = `($1::int[] IS NULL OR e.department_id = ANY($1)) AND ($4::int IS NULL OR e.department_id = $4) AND ($5::int IS NULL OR e.id = $5)
  AND ($6::text IS NULL OR e.full_name ILIKE '%' || $6 || '%' OR e.employee_no ILIKE '%' || $6 || '%')`;
const params = (depts, f) => [depts, f.from, f.to, f.departmentId, f.employeeId, f.search];

// The expected hours of many days at once, with the same rules as dayContext (engine.js): personal working
// days or the shift, then half-day leave and approved permissions. Null for a day that was not a working day.
async function expectedFor(pairs) {
  if (!pairs.length) return () => null;
  const ids = [...new Set(pairs.map(p => p.employee_id))], dates = pairs.map(p => p.date).sort();
  const [emps, custom, shifts, holidays, leave, perms] = await Promise.all([
    q('SELECT id, shift_id FROM employees WHERE id = ANY($1)', [ids]),
    q('SELECT * FROM employee_days WHERE employee_id = ANY($1)', [ids]),
    q('SELECT * FROM shift_days'),
    q('SELECT date FROM holidays WHERE date BETWEEN $1 AND $2', [dates[0], dates.at(-1)]),
    q(`SELECT employee_id, start_date, end_date, half FROM leave_requests WHERE status = 'approved' AND employee_id = ANY($1)
       AND start_date <= $3 AND end_date >= $2`, [ids, dates[0], dates.at(-1)]),
    q(`SELECT employee_id, date, from_min, to_min FROM permissions WHERE status = 'approved' AND employee_id = ANY($1)
       AND date BETWEEN $2 AND $3`, [ids, dates[0], dates.at(-1)]),
  ]);
  const shiftOf = new Map(emps.map(e => [e.id, e.shift_id])), hol = new Set(holidays.map(h => h.date));
  return (empId, date) => {
    const wd = weekdayOf(date), own = custom.filter(c => c.employee_id === empId);
    const base = own.length ? own.find(c => c.weekday === wd) : shifts.find(s => s.shift_id === shiftOf.get(empId) && s.weekday === wd);
    if (!base) return { working: false, reason: 'day_off' };
    if (hol.has(date)) return { working: false, reason: 'holiday' };
    const l = leave.filter(x => x.employee_id === empId && x.start_date <= date && x.end_date >= date);
    if (l.some(x => !x.half)) return { working: false, reason: 'leave' };
    const half = l.find(x => x.half)?.half || null;
    const e = expectedHours(base, { half, perms: perms.filter(p => p.employee_id === empId && p.date === date) });
    return { working: true, start_min: e.start_min, end_min: e.end_min, break_start: e.break_start ?? null, break_end: e.break_end ?? null,
      adjusted: !!half || e.start_min !== base.start_min || e.end_min !== base.end_min, half };
  };
}

// The punches of many days at once, with their source and reader.
async function punchesFor(pairs) {
  if (!pairs.length) return () => [];
  const ids = [...new Set(pairs.map(p => p.employee_id))], dates = pairs.map(p => p.date).sort();
  const rows = await q(`SELECT p.employee_id, p.punched_at, p.source, p.note, dv.name AS device FROM punches p LEFT JOIN devices dv ON dv.id = p.device_id
    WHERE p.employee_id = ANY($1) AND p.punched_at >= $2 AND p.punched_at < $3 ORDER BY p.punched_at`, [ids, toUTC(dates[0], 0), toUTC(dates.at(-1), 1440)]);
  const by = new Map();
  for (const r of rows) { const k = r.employee_id + '|' + local(r.punched_at).date; if (!by.has(k)) by.set(k, []); by.get(k).push({ at: r.punched_at, source: r.source, device: r.device, note: r.note }); }
  return (empId, date) => by.get(empId + '|' + date) || [];
}

// What is missing, in words, for one exception.
function missingOf(x, a) {
  if (x.detail?.missing?.length) return x.detail.missing;
  if (x.kind === 'missing_in') return ['check_in'];
  if (x.kind === 'missing_out') return a?.check_out ? [] : ['check_out'];
  return [];
}

const ROW = `x.*, e.full_name, e.employee_no, e.job_title, e.department_id, d.name AS department,
  a.id AS attendance_id, a.check_in, a.break_out, a.break_in, a.check_out, a.status AS day_status, a.manual, a.worked_min, a.late_min, a.note AS day_note,
  rv.full_name AS review_by_name, rs.full_name AS resolved_by_name`;
const FROM = `FROM attendance_exceptions x JOIN employees e ON e.id = x.employee_id LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN attendance a ON a.employee_id = x.employee_id AND a.date = x.date
  LEFT JOIN employees rv ON rv.id = x.review_by LEFT JOIN employees rs ON rs.id = x.resolved_by`;

async function enrich(rows) {
  const pairs = rows.map(r => ({ employee_id: r.employee_id, date: r.date }));
  const [expected, punches] = await Promise.all([expectedFor(pairs), punchesFor(pairs)]);
  return rows.map(r => {
    const p = punches(r.employee_id, r.date);
    // status stays the day's attendance status, as in every other attendance row; the exception's own is state.
    return { ...r, status: r.day_status, state: r.status, flag: r.kind, label: KINDS[r.kind]?.label || r.kind, category: KINDS[r.kind]?.category || 'unusual',
      exception_status: STATUS_NAME[r.status], expected: expected(r.employee_id, r.date), punches: p,
      missing: missingOf(r, r), sources: [...new Set(p.map(x => x.device ? `${x.source}|${x.device}` : x.source))] };
  });
}

export async function listExceptions(depts, f) {
  const rows = await q(`SELECT ${ROW} ${FROM}
    WHERE ${SCOPE} AND x.date BETWEEN $2 AND $3 AND x.status = ANY($7) AND ($8::text[] IS NULL OR x.kind = ANY($8))
    ORDER BY ${f.state === 'resolved' ? 'x.resolved_at DESC NULLS LAST, x.date DESC,' : 'x.date DESC,'} array_position($9::text[], x.kind), e.full_name
    LIMIT 2000`, [...params(depts, f), f.statuses, f.kinds, Object.keys(KINDS)]);
  return enrich(rows);
}

// Counts for the tabs and the category strip, the reader incidents, and repeated patterns.
export async function exceptionSummary(user, depts, f) {
  const p = params(depts, f);
  const counts = await q(`SELECT x.status, x.kind, count(*)::int AS n ${FROM} WHERE ${SCOPE} AND x.date BETWEEN $2 AND $3 GROUP BY 1, 2`, p);
  const total = st => counts.filter(c => c.status === st).reduce((n, c) => n + c.n, 0);
  const byCategory = {}, byKind = {};
  for (const c of counts) if (['open', 'review'].includes(c.status)) {
    const cat = KINDS[c.kind]?.category || 'unusual';
    byCategory[cat] = (byCategory[cat] || 0) + c.n; byKind[c.kind] = (byKind[c.kind] || 0) + c.n;
  }
  // The same problem, the same person, again and again: one line for HR to deal with the cause.
  // Every day stays its own exception; the pattern only groups them.
  const patterns = await q(`SELECT x.employee_id, x.kind, e.full_name, e.employee_no, d.name AS department, count(*)::int AS days,
      min(x.date) AS first_date, max(x.date) AS last_date,
      (SELECT count(*)::int FROM attendance a2 WHERE a2.employee_id = x.employee_id AND a2.date BETWEEN $2 AND $3
         AND (a2.check_in IS NOT NULL OR a2.check_out IS NOT NULL)) AS days_at_work
    ${FROM} WHERE ${SCOPE} AND x.date BETWEEN $2 AND $3 AND x.status IN ('open', 'review')
    GROUP BY x.employee_id, x.kind, e.full_name, e.employee_no, d.name HAVING count(*) >= 3
    ORDER BY count(*) DESC, e.full_name LIMIT 12`, p);
  // Days waiting for reader data, in this user's departments.
  const waiting = await q1(`SELECT count(*)::int AS days, count(DISTINCT employee_id)::int AS people, min(date) AS first_date, max(date) AS last_date FROM (
      SELECT a.employee_id, a.date FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.status = 'no_data' AND ($1::int[] IS NULL OR e.department_id = ANY($1))
      UNION SELECT x.employee_id, x.date FROM attendance_exceptions x JOIN employees e ON e.id = x.employee_id WHERE x.status = 'held' AND ($1::int[] IS NULL OR e.department_id = ANY($1))) w`, [depts]);
  const held = (await q1(`SELECT count(*)::int AS n FROM attendance_exceptions x JOIN employees e ON e.id = x.employee_id
      WHERE x.status = 'held' AND ($1::int[] IS NULL OR e.department_id = ANY($1))`, [depts])).n;
  return { from: f.from, to: f.to,
    counts: { open: total('open'), review: total('review'), held: total('held'), resolved: total('resolved') },
    by_category: byCategory, by_kind: byKind, categories: CATEGORIES,
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { label: v.label, category: v.category, needs_time: !!v.needsTime }])),
    patterns, incidents: await incidents(waiting, held) };
}

// Reader problems, one entry per reader: never one alert per employee. The days a reader holds back
// (waiting for its data) are listed under the reader whose data is oldest, since that is what holds them.
async function incidents(waiting, held) {
  const devices = await devicesHealth();
  const oldest = devices.filter(d => d.last_sync_at).sort((a, b) => new Date(a.last_sync_at) - new Date(b.last_sync_at))[0];
  const out = [];
  for (const d of devices) {
    const holding = d.id === oldest?.id && (waiting.days > 0 || held > 0);
    const problem = d.state === 'offline' || d.unreachable || !!d.last_pull_error;
    if (!problem && !holding) continue;
    const lastError = d.last_pull_error || (await q1(`SELECT message FROM device_log WHERE device_id=$1 AND level='error' ORDER BY id DESC LIMIT 1`, [d.id]))?.message || null;
    out.push({ device_id: d.id, name: d.name, state: d.state, state_text: d.state_text,
      since: d.offline_since || d.unreachable_since || d.last_sync_at, last_data_at: d.last_sync_at, last_punch_at: d.last_punch_at,
      last_error: lastError, holding,
      waiting_days: holding ? waiting.days : 0, waiting_people: holding ? waiting.people : 0, held_exceptions: holding ? held : 0,
      first_date: holding ? waiting.first_date : null, last_date: holding ? waiting.last_date : null });
  }
  return out;
}

// Everything about one person's day: the record, the expected hours, every punch with its source, every
// exception of the day, correction requests and the complete history (record changes and exception decisions).
export async function dayDetails(empId, date) {
  const a = await q1(`SELECT a.*, e.full_name, e.employee_no, e.job_title, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = $2 WHERE e.id = $1`, [empId, date]);
  const ctx = await dayContext(empId, date);
  const [punches, exceptions, requests] = await Promise.all([
    q(`SELECT p.punched_at, p.source, p.note, dv.name AS device FROM punches p LEFT JOIN devices dv ON dv.id = p.device_id
       WHERE p.employee_id=$1 AND p.punched_at >= $2 AND p.punched_at < $3 ORDER BY p.punched_at`, [empId, toUTC(date, 0), toUTC(date, 1440)]),
    q(`SELECT ${ROW} ${FROM} WHERE x.employee_id=$1 AND x.date=$2 ORDER BY array_position($3::text[], x.kind)`, [empId, date, Object.keys(KINDS)]),
    q(`SELECT c.id, c.requested_in, c.requested_out, c.reason, c.status, c.created_at, c.decided_at, c.decision_note, u.full_name AS decided_by_name
       FROM corrections c LEFT JOIN employees u ON u.id = c.decided_by WHERE c.employee_id=$1 AND c.date=$2 ORDER BY c.created_at DESC`, [empId, date]),
  ]);
  const ids = exceptions.map(x => String(x.id));
  const history = await q(`SELECT l.id, l.action, l.entity, l.created_at, l.old_value, l.new_value, u.full_name AS by_name FROM audit_log l
    LEFT JOIN employees u ON u.id = l.user_id
    WHERE (l.entity = 'attendance' AND l.entity_id = $1) OR (l.entity = 'attendance_exception' AND l.entity_id = ANY($2))
    ORDER BY l.created_at DESC, l.id DESC`, [a?.id != null ? String(a.id) : '-', ids]);
  const st = new Set(exceptions.map(x => x.status));
  const status = st.has('open') ? 'pending' : st.has('review') ? 'under_review' : st.has('held') ? 'held' : st.has('resolved') ? 'resolved' : null;
  const reviewer = exceptions.find(x => x.status === 'review');
  if (a) Object.assign(a, { review_by_name: reviewer?.review_by_name || null });
  const sched = ctx.sched && { start_min: ctx.sched.start_min, end_min: ctx.sched.end_min, break_start: ctx.sched.break_start, break_end: ctx.sched.break_end };
  return { record: a?.id ? { ...a, exception_status: status } : { ...a, id: null, employee_id: empId, date, exception_status: status },
    schedule: sched, holiday: ctx.holiday, leave: ctx.fullLeave ? 'full' : ctx.half, punches, requests,
    exceptions: (await enrich(exceptions)),
    history: history.map(h => ({ id: h.id, action: h.action, entity: h.entity, at: h.created_at, by: h.by_name,
      correction: h.new_value?.correction || null, kind: h.new_value?.kind || h.old_value?.kind || null,
      note: h.entity === 'attendance_exception' ? h.new_value?.resolution_note || null : null,
      before: h.entity === 'attendance' ? pick(h.old_value) : null, after: h.entity === 'attendance' ? pick(h.new_value) : null })) };
}
// The parts of a record worth showing in the change history.
const pick = v => v && { check_in: v.check_in ?? null, break_out: v.break_out ?? null, break_in: v.break_in ?? null, check_out: v.check_out ?? null,
  status: v.status ?? null, flag: v.flag ?? null, note: v.note ?? null };
