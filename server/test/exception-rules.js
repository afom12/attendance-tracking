// Exception rules (exceptions.js): the check-out grace time, holding days back while a reader is not
// sending and working them out again after it catches up, break pairs, unusual days, punches that
// contradict an HR correction, repeated patterns, and the migration of exceptions from earlier versions.
// Run through the test runner (throwaway database): node --env-file=.env test/run.js exception-rules.js
import { q, q1, initDb, pool } from '../src/db.js';
import { computeDay, processDay, recheckAfterSync } from '../src/engine.js';
import { toUTC } from '../src/util.js';
import ExcelJS from 'exceljs';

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
const weekdayBefore = (s, n) => { let d = addDays(s, -n); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, -1); return d; };
const at = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return toUTC(date, h * 60 + m); };

const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }, '');
token = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Floor' })).id;
let n = 0;
const mk = async name => { const i = ++n; return { ...(await call('POST', '/api/employees', { employee_no: `R${i}`, full_name: name, fingerprint_id: String(800 + i), role: 'employee', department_id: dept, hire_date: '2024-01-01', on_probation: false })), fp: String(800 + i) }; };
const fp = e => e.fp;
const dev = await call('POST', '/api/devices', { name: 'Main door', serial_no: 'RULES1' });
const push = list => fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: list.map(([e, date, t]) => ({ fingerprint_id: fp(e), time: `${date} ${t}:00` })) }) }).then(r => r.json());
const exceptionsOf = (e, date) => q('SELECT * FROM attendance_exceptions WHERE employee_id=$1 AND date=$2 ORDER BY id', [e.id, date]);
const dayOf = (e, date) => q1('SELECT * FROM attendance WHERE employee_id=$1 AND date=$2', [e.id, date]);
const kinds = async (e, date, status = null) => (await exceptionsOf(e, date)).filter(x => !status || x.status === status).map(x => x.kind).sort().join(',');

// ---------- Check-out grace time ----------
const D1 = weekdayBefore(today, 3);
const g = await mk('Grace Person');
// Stored directly, so the day is worked out only at the moments chosen below.
await q("INSERT INTO punches (device_id, fingerprint_id, employee_id, punched_at, source) VALUES ($1,$2,$3,$4,'device')", [dev.id, fp(g), g.id, at(D1, '08:50')]);
await push([]);   // the reader is up to date
let c = await computeDay(g.id, D1, null, { now: at(D1, '18:00') });
check('30 minutes after the end of the day (17:30): no missing check-out yet', c.closed === false && c.issues.length === 0 && c.r.flag === null, c.issues);
c = await computeDay(g.id, D1, null, { now: at(D1, '18:31') });
check('after the 60-minute grace time: a missing check-out', c.closed && c.issues.map(i => i.kind).join() === 'missing_out', c.issues);
c = await computeDay(g.id, D1, null, { now: at(D1, '18:00') });
await processDay(g.id, D1, null, { now: at(D1, '18:00') });
check('...and processing the day during the grace time raises nothing', (await exceptionsOf(g, D1)).length === 0 && (await dayOf(g, D1)).flag === null, await exceptionsOf(g, D1));
await call('PUT', '/api/settings', { checkout_grace_min: '120' });
c = await computeDay(g.id, D1, null, { now: at(D1, '19:00') });
check('the grace time is a setting (120 minutes: still nothing at 19:00)', !c.closed && c.issues.length === 0, c);
await call('PUT', '/api/settings', { checkout_grace_min: '60' });
check('a night hour must be 0 to 23', (await call('PUT', '/api/settings', { night_from_hour: '25' })).status === 400, null);

// ---------- Repeat punches are not an exception ----------
const rp = await mk('Double Tap');
await push([[rp, D1, '08:50'], [rp, D1, '08:51'], [rp, D1, '17:35']]);
check('a repeat punch within the repeat window is ignored, not raised', (await exceptionsOf(rp, D1)).length === 0 && (await dayOf(rp, D1)).flag === null, await exceptionsOf(rp, D1));

// ---------- Break pairs ----------
const b1 = await mk('Out No Return'), b2 = await mk('Return No Out'), b3 = await mk('Full Break'), b4 = await mk('No Break');
await push([[b1, D1, '08:40'], [b1, D1, '12:35'], [b1, D1, '17:35'],
  [b2, D1, '08:40'], [b2, D1, '13:32'], [b2, D1, '17:35'],
  [b3, D1, '08:40'], [b3, D1, '12:31'], [b3, D1, '13:29'], [b3, D1, '17:35'],
  [b4, D1, '08:40'], [b4, D1, '17:35']]);
check('went out for the break and no return punched: missing break-in', await kinds(b1, D1) === 'missing_break_in', await exceptionsOf(b1, D1));
check('a return near the end of the break with no going out: missing break-out', await kinds(b2, D1) === 'missing_break_out', await exceptionsOf(b2, D1));
check('a complete break: nothing raised', await kinds(b3, D1) === '', await exceptionsOf(b3, D1));
check('no break punches while they are not required: nothing raised', await kinds(b4, D1) === '', await exceptionsOf(b4, D1));
await call('PUT', '/api/settings', { break_punch_required: 'true' });
await processDay(b4.id, D1);
check('when break punches are required: no break punches is raised', await kinds(b4, D1) === 'missing_break', await exceptionsOf(b4, D1));
await call('PUT', '/api/settings', { break_punch_required: 'false' });
await processDay(b4.id, D1);
const cleared = (await exceptionsOf(b4, D1))[0];
check('...switched off again: the exception is cleared by the rules, with a reason', cleared.status === 'resolved' && cleared.resolution === 'cleared' && /No longer applies/.test(cleared.resolution_note), cleared);

// ---------- Breaks at any time of day (saved days) ----------
const hmOf = d => d && new Date(new Date(d).getTime() + 3 * 36e5).toISOString().slice(11, 16);
const lb = await mk('Late Break'), ob = await mk('Out At 13:10'), pb = await mk('Afternoon Break');
await push([[lb, D1, '08:40'], [lb, D1, '13:10'], [lb, D1, '14:12'], [lb, D1, '17:35'],
  [ob, D1, '08:40'], [ob, D1, '13:10'],
  [pb, D1, '08:40'], [pb, D1, '15:00'], [pb, D1, '15:40'], [pb, D1, '17:35']]);
let a = await dayOf(lb, D1);
check('a late break (13:10-14:12) is saved as break-out and break-in, back 42 min late', hmOf(a.break_out) === '13:10' && hmOf(a.break_in) === '14:12' && hmOf(a.check_out) === '17:35' && a.long_break_min === 42 && await kinds(lb, D1) === '', a);
a = await dayOf(ob, D1);
check('check-in and a 13:10 punch only, day over: no departure, break-out kept, HR asked', !a.check_out && hmOf(a.break_out) === '13:10' && a.flag === 'missing_out' && await kinds(ob, D1) === 'missing_break_in,missing_out', a);
a = await dayOf(pb, D1);
check('a 15:00-15:40 afternoon break is a break, not a departure', hmOf(a.break_out) === '15:00' && hmOf(a.break_in) === '15:40' && hmOf(a.check_out) === '17:35' && a.long_break_min === 0, a);
c = await computeDay(ob.id, D1, null, { now: at(D1, '14:00') });
check('the same day seen at 14:00: On break, nothing raised', !c.r.check_out && c.r.break_out && !c.r.break_in && !c.closed && c.issues.length === 0, c.r);
// Double presses (under a minute apart) count once.
const dp = await mk('Double Presser');
for (const t of ['08:40:00', '08:40:40', '13:05:00', '13:05:30', '14:00:00', '14:00:50', '17:35:00', '17:35:10'])
  await q("INSERT INTO punches (device_id, fingerprint_id, employee_id, punched_at, source) VALUES ($1,$2,$3,$4,'device')", [dev.id, fp(dp), dp.id, new Date(at(D1, t.slice(0, 5)).getTime() + +t.slice(6) * 1000)]);
await processDay(dp.id, D1);
a = await dayOf(dp, D1);
check('double presses: one arrival, one break 13:05-14:00, one departure', hmOf(a.check_in) === '08:40' && hmOf(a.break_out) === '13:05' && hmOf(a.break_in) === '14:00' && hmOf(a.check_out) === '17:35' && a.break_count === 1 && await kinds(dp, D1) === '', a);
// Saturday: 08:45-12:30 with no break.
let SAT = addDays(today, -7); while (wd(SAT) !== 6) SAT = addDays(SAT, -1);
const sp6 = await mk('Saturday Person');
await push([[sp6, SAT, '08:40'], [sp6, SAT, '12:35']]);
a = await dayOf(sp6, SAT);
check('Saturday (no break): 08:40 and 12:35 are arrival and departure', hmOf(a.check_out) === '12:35' && !a.break_out && await kinds(sp6, SAT) === '', a);
// Part-time, and someone whose own break is at 15:00-15:30 (Employees > working days).
const ptm = await mk('Part Time'), own = await mk('Own Break');
await call('PUT', `/api/employees/${ptm.id}/schedule`, { days: [{ weekday: wd(D1), start: '13:00', end: '17:00' }] });
await call('PUT', `/api/employees/${own.id}/schedule`, { days: [1, 2, 3, 4, 5].map(w => ({ weekday: w, start: '08:45', end: '17:30', break_start: '15:00', break_end: '15:30' })) });
await push([[ptm, D1, '13:00'], [ptm, D1, '15:00'], [ptm, D1, '15:20'], [ptm, D1, '17:05'],
  [own, D1, '08:40'], [own, D1, '15:00'], [own, D1, '16:10'], [own, D1, '17:35']]);
a = await dayOf(ptm, D1);
check('part-time 13:00-17:00: a 15:00-15:20 break and the departure at 17:05', hmOf(a.break_out) === '15:00' && hmOf(a.break_in) === '15:20' && hmOf(a.check_out) === '17:05' && a.status === 'present', a);
a = await dayOf(own, D1);
check('own break 15:00-15:30: 15:00-16:10 is a break 40 min over theirs', hmOf(a.break_out) === '15:00' && hmOf(a.check_out) === '17:35' && a.long_break_min === 40, a);

// The two break settings, through Settings, on a saved day.
const ws = await mk('Window Setting');
await call('PUT', '/api/settings', { leave_window_min: '30', break_grace_min: '0' });
const st = await call('GET', '/api/settings');
await push([[ws, D1, '08:40'], [ws, D1, '12:30'], [ws, D1, '13:35'], [ws, D1, '16:50']]);
a = await dayOf(ws, D1);
check('settings saved (leaving window 30, break grace 0): 16:50 is a break, the 5 min over shows +5', st.leave_window_min === '30' && st.break_grace_min === '0' && !a.check_out && a.long_break_min === 5 && hmOf(a.break_in) === '13:35', a);
await call('PUT', '/api/settings', { leave_window_min: '60', break_grace_min: '10' });
await processDay(ws.id, D1);
a = await dayOf(ws, D1);
check('back to 60 and 10: 16:50 is the departure, the 5 min is within the break grace', hmOf(a.check_out) === '16:50' && a.long_break_min === 0, a);
check('the break grace must be a number of minutes', (await call('PUT', '/api/settings', { break_grace_min: 'x' })).status === 400, null);

// ---------- Unusual days ----------
const u1 = await mk('Long Day'), u2 = await mk('Short Day'), u3 = await mk('Night Punch');
await push([[u1, D1, '06:00'], [u1, D1, '19:30'], [u2, D1, '16:10'], [u2, D1, '17:25'], [u3, D1, '04:30'], [u3, D1, '08:45'], [u3, D1, '12:00']]);
check('13.5 hours from arrival to departure: unusually long day', await kinds(u1, D1) === 'long_day', await exceptionsOf(u1, D1));
check('75 minutes worked on a full working day: unusually short day', await kinds(u2, D1) === 'short_day', await exceptionsOf(u2, D1));
check('a punch at 04:30 outside working hours: punch at night', (await kinds(u3, D1)).split(',').includes('night_punch'), await exceptionsOf(u3, D1));
const lu = await dayOf(u1, D1);
check('the long day has 120 minutes of overtime waiting', lu.overtime_min === 120 && lu.overtime_status === 'pending', lu);
await call('POST', `/api/overtime/${lu.id}/decide`, { approve: true });
const lx = (await exceptionsOf(u1, D1))[0];
check('approved overtime raises the limit (720 + 120 > 810 minutes): the long day is cleared', lx.status === 'resolved' && lx.resolution === 'cleared', lx);

// ---------- A reader stops sending: nothing is called absent or missing until its data is in ----------
const D2 = weekdayBefore(today, 5);
const s1 = await mk('Left Before Outage'), s2 = await mk('Arrived Only'), s3 = await mk('No Punches'), s4 = await mk('Never Came Back');
await push([[s1, D2, '08:45'], [s2, D2, '08:45'], [s4, D2, '08:45']]);
await call('POST', '/api/attendance/reprocess', { from: D2, to: D2 });
check('with the reader up to date: arrival only = missing check-out, no punches = absent',
  await kinds(s2, D2) === 'missing_out' && (await dayOf(s3, D2)).status === 'absent', [await exceptionsOf(s2, D2), await dayOf(s3, D2)]);
// The reader's last contact goes back to 15:00 on that day, as if it stopped then.
await q('UPDATE devices SET last_sync_at=$2, status=$3 WHERE id=$1', [dev.id, at(D2, '15:00'), 'offline']);
await call('POST', '/api/attendance/reprocess', { from: D2, to: D2 });
let x2 = (await exceptionsOf(s2, D2))[0];
check('the missing check-out is held while the reader data is missing, not shown as the employee\'s problem', x2.status === 'held' && (await dayOf(s2, D2)).flag === null, x2);
check('no punches is "waiting for reader data", not absent', (await dayOf(s3, D2)).status === 'no_data', await dayOf(s3, D2));
let list = (await call('GET', `/api/attendance/exceptions?from=${D2}&to=${D2}`)).list;
check('held exceptions are not in the unresolved list', !list.some(x => x.employee_id === s2.id), list.map(x => x.full_name));
let sum = await call('GET', `/api/attendance/exceptions/summary?from=${D2}&to=${D2}`);
const inc = sum.incidents?.find(i => i.device_id === dev.id);
check('one reader incident groups them: the days waiting, the people, the held exceptions', inc && inc.holding && inc.waiting_people >= 3 && inc.held_exceptions >= 1 && inc.name === 'Main door' && !('api_key' in inc), sum.incidents);
check('the summary counts held exceptions apart from unresolved ones', sum.counts.held >= 1, sum.counts);
let m = await call('GET', `/api/reports/month/${s3.id}?month=${D2.slice(0, 7)}`);
let md = m.days.find(x => x.date === D2);
check('the monthly report: waiting for reader data, not absent', md.status === 'no_data' && m.totals.waiting_days >= 1 && m.attention.some(a => a.key === 'waiting'), [md.status, m.totals.waiting_days]);
{ // The exports say it too: a column in the Excel summary, and a figure in the PDF.
  const raw = path => fetch(B + path, { headers: { authorization: 'Bearer ' + token } });
  const x = await raw(`/api/reports/month.xlsx?month=${D2.slice(0, 7)}&employee_id=${s3.id}`);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
  const sh = wb.getWorksheet('Summary'), head = sh.getRow(1).values, row = sh.getRow(2).values;
  check('Excel summary: a "Waiting for reader data" column with the days', row[head.indexOf('Waiting for reader data')] === m.totals.waiting_days, [head.includes('Waiting for reader data'), row[head.indexOf('Waiting for reader data')]]);
  const p = await raw(`/api/reports/month.pdf?month=${D2.slice(0, 7)}&employee_id=${s3.id}`);
  check('the PDF of that person downloads', p.status === 200 && Buffer.from(await p.arrayBuffer()).subarray(0, 4).toString() === '%PDF', p.status);
}

// The reader catches up: the departure it kept arrives, and the scheduler works the held days out again.
const sendBack = await push([[s1, D2, '17:40'], [s2, D2, '17:38']]);
check('the backlog arrives', sendBack.saved === 2, sendBack);
// With no time to spare (a cloud request near its limit) one day is done per run and the rest wait for the next.
const waitingBefore = +(await q1("SELECT count(*) FROM attendance WHERE status='no_data'")).count
  + +(await q1("SELECT count(*) FROM attendance_exceptions WHERE status='held'")).count;
check('a run out of time does one day and stops', await recheckAfterSync({ budgetMs: 0 }) === 1 && waitingBefore > 1, waitingBefore);
check('...and is not taken as finished: the next run carries on', !(await q1("SELECT 1 FROM settings WHERE key='reader_coverage_seen' AND value::timestamptz >= (SELECT min(last_sync_at) FROM devices)")), null);
await recheckAfterSync();
x2 = (await exceptionsOf(s2, D2))[0];
check('the punch that arrived completes the day: the held exception is cleared, with a reason, the record recalculated', x2.status === 'resolved' && x2.resolution === 'cleared' && !x2.resolved_by && (await dayOf(s2, D2)).check_out, x2);
check('no punches at all after the reader caught up: now absent', (await dayOf(s3, D2)).status === 'absent', await dayOf(s3, D2));
const x4 = (await exceptionsOf(s4, D2))[0];
check('still no departure after the reader caught up: the exception is open again', x4.status === 'open' && (await dayOf(s4, D2)).flag === 'missing_out', x4);
const hist = (await call('GET', `/api/attendance/exceptions/${x4.id}/details`)).history.map(h => h.action);
check('its history: raised, held, released', ['exception-raised', 'exception-held', 'exception-released'].every(a => hist.includes(a)), hist);
check('nothing was corrected by hand: no day was set manual', !(await q1('SELECT 1 FROM attendance WHERE manual AND date=$1', [D2])), null);
check('nothing runs again when the reader has nothing new', await recheckAfterSync() === 0, null);

// ---------- Reader punches that contradict an HR correction ----------
const D3 = weekdayBefore(today, 7);
const k = await mk('Corrected Day');
await push([[k, D3, '08:50']]);
await call('POST', '/api/attendance', { employee_id: k.id, date: D3, check_in: '08:50', check_out: '17:30' });
await push([[k, D3, '16:10']]);
const kd = await dayOf(k, D3), kx = (await exceptionsOf(k, D3)).find(x => x.kind === 'conflicting_punches');
check('a reader punch arriving after HR set the day: HR\'s record is kept as it is', kd.manual && eat(new Date(kd.check_out)).toISOString().slice(11, 16) === '17:30', kd);
check('...and the difference is raised as conflicting punches', kx?.status === 'open' && kx.detail.punches.length === 1 && kd.flag === 'conflicting_punches', kx);
let r = await call('POST', `/api/attendance/exceptions/${kx.id}/accept`, { note: 'HR times confirmed by the supervisor' });
check('HR accepts the corrected record: resolved, with the note', r.status === 'resolved' && r.resolution === 'accepted' && (await dayOf(k, D3)).flag === null, r);
await push([[k, D3, '16:10']]);
check('the same punch sent again does not raise it again', (await exceptionsOf(k, D3)).find(x => x.kind === 'conflicting_punches').status === 'resolved', null);

// ---------- Accepting and refusing ----------
const mx = (await exceptionsOf(s4, D2))[0];
r = await call('POST', `/api/attendance/exceptions/${mx.id}/accept`, {});
check('a missing check-out cannot be accepted without a time', r.status === 400 && /verified time/.test(r.error), r);
const sx = (await exceptionsOf(u2, D1))[0];
r = await call('POST', `/api/attendance/exceptions/${sx.id}/review`, { on: true });
check('an unusual day can be marked under review', r.status === 'review', r);
r = await call('POST', `/api/attendance/exceptions/${sx.id}/accept`, { note: 'Left for a medical appointment' });
check('...and accepted as recorded; the attendance record is not changed', r.status === 'resolved' && r.resolution === 'accepted' && !(await dayOf(u2, D1)).manual, r);
await processDay(u2.id, D1);
check('an accepted exception does not come back when the day is worked out again', (await exceptionsOf(u2, D1))[0].status === 'resolved' && (await dayOf(u2, D1)).flag === null, await exceptionsOf(u2, D1));

// ---------- Repeated patterns ----------
const pt = await mk('Never Punches Out');
const days = [weekdayBefore(today, 10)]; while (days.length < 3) days.push(weekdayBefore(days.at(-1), 1));
await push(days.map(d => [pt, d, '08:40']));
sum = await call('GET', '/api/attendance/exceptions/summary');
const pat = sum.patterns.find(p => p.employee_id === pt.id);
check('the same problem three times becomes one pattern line', pat?.kind === 'missing_out' && pat.days === 3 && pat.days_at_work === 3, sum.patterns);
list = (await call('GET', `/api/attendance/exceptions?employee_id=${pt.id}`)).list;
check('...while every day stays its own exception', list.length === 3 && list.every(x => x.exception_status === 'pending'), list.length);
list = (await call('GET', '/api/attendance/exceptions?category=break')).list;
check('filter by category', list.length >= 2 && list.every(x => x.category === 'break'), list.map(x => x.kind));
list = (await call('GET', '/api/attendance/exceptions?q=never%20punches')).list;
check('search by name', list.length === 3 && list.every(x => x.employee_id === pt.id), list.length);
check('a backwards date range is refused', (await call('GET', `/api/attendance/exceptions?from=${today}&to=${D1}`)).status === 400, null);

// ---------- Migration of exceptions from earlier versions ----------
// Days as an earlier version left them: an open flag, one under review, one resolved with the resolved_*
// columns, and one resolved before those columns existed (only the audit log knows).
const mg = await mk('Earlier Version');
const DM = [weekdayBefore(today, 20)]; while (DM.length < 4) DM.push(weekdayBefore(DM.at(-1), 1));
const admin = await q1("SELECT id FROM employees WHERE employee_no='ADMIN'");
const mkDay = (date, extra) => q1(`INSERT INTO attendance (employee_id, date, check_in, status, flag, manual, review_by, review_at, resolved_flag, resolved_by, resolved_at, note)
  VALUES ($1,$2,$3,'present',$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [mg.id, date, at(date, '08:45'), extra.flag ?? null, !!extra.manual,
  extra.review_by ?? null, extra.review_at ?? null, extra.resolved_flag ?? null, extra.resolved_by ?? null, extra.resolved_at ?? null, extra.note ?? null]);
const m1 = await mkDay(DM[0], { flag: 'missing_out' });
const m2 = await mkDay(DM[1], { flag: 'missing_out', review_by: admin.id, review_at: new Date() });
const m3 = await mkDay(DM[2], { manual: true, resolved_flag: 'missing_out', resolved_by: admin.id, resolved_at: new Date(), note: 'No check-out recorded: end of the working day used' });
await q("INSERT INTO audit_log (user_id, action, entity, entity_id, old_value, new_value) VALUES ($1,'bulk-fix','attendance',$2,$3,$4)",
  [admin.id, String(m3.id), { ...m3, flag: 'missing_out', resolved_flag: null }, { ...m3, correction: 'Added check-out' }]);
const m4 = await mkDay(DM[3], { manual: true, note: 'Agreed' });
await q("INSERT INTO audit_log (user_id, action, entity, entity_id, old_value, new_value) VALUES ($1,'accept','attendance',$2,$3,$4)",
  [admin.id, String(m4.id), { ...m4, flag: 'unscheduled' }, { ...m4, flag: null, note: 'Agreed' }]);
const auditBefore = (await q1('SELECT count(*)::int AS n FROM audit_log')).n;
await q("DELETE FROM settings WHERE key='exceptions_table_done'");
await initDb();
const mrows = await q('SELECT * FROM attendance_exceptions WHERE employee_id=$1 ORDER BY date DESC', [mg.id]);
const byDate = Object.fromEntries(mrows.map(x => [x.date, x]));
check('migration: an open flag becomes an open exception', byDate[DM[0]]?.status === 'open' && byDate[DM[0]].kind === 'missing_out' && byDate[DM[0]].origin === 'migrated', byDate[DM[0]]);
check('...one under review keeps its reviewer and time', byDate[DM[1]]?.status === 'review' && byDate[DM[1]].review_by === admin.id && byDate[DM[1]].review_at, byDate[DM[1]]);
check('...a resolved day keeps who and when, and how (the old bulk action, labelled as such)', byDate[DM[2]]?.status === 'resolved' && byDate[DM[2]].resolved_by === admin.id && byDate[DM[2]].resolution === 'legacy_working_day_time', byDate[DM[2]]);
check('...a day settled before the resolved columns existed is rebuilt from the audit log', byDate[DM[3]]?.status === 'resolved' && byDate[DM[3]].kind === 'unscheduled' && byDate[DM[3]].resolution === 'accepted' && byDate[DM[3]].detail.migrated_from === 'audit_log', byDate[DM[3]]);
const after = await q1('SELECT flag, resolved_flag, manual, note FROM attendance WHERE id=$1', [m3.id]);
check('...the attendance rows themselves are untouched', after.flag === null && after.resolved_flag === 'missing_out' && after.manual && (await dayOf(mg, DM[0])).flag === 'missing_out', after);
check('...the audit log is untouched (nothing removed)', (await q1('SELECT count(*)::int AS n FROM audit_log')).n >= auditBefore, null);
await q("DELETE FROM settings WHERE key='exceptions_table_done'");
await initDb();
check('...and running it again copies nothing twice', (await q1('SELECT count(*)::int AS n FROM attendance_exceptions WHERE employee_id=$1', [mg.id])).n === mrows.length, null);
// Installing on a database whose reader stopped over an hour ago: the days since are worked out again once.
await q('UPDATE devices SET last_sync_at=$2 WHERE id=$1', [dev.id, at(D2, '15:00')]);
await q("DELETE FROM settings WHERE key IN ('exceptions_table_done', 'recalc_from')");
await initDb();
check('a reader behind by more than an hour asks for one recalculation from the day it stopped', (await q1("SELECT value FROM settings WHERE key='recalc_from'"))?.value === D2, null);
// The reader catches up. Short of time, the recalculation goes a day at a time and remembers where it is.
await q('UPDATE devices SET last_sync_at=now() WHERE id=$1', [dev.id]);
const recalcAt = async () => (await q1("SELECT value FROM settings WHERE key='recalc_from'"))?.value;
for (let i = 0; i < 50 && await recalcAt() === D2; i++) await recheckAfterSync({ budgetMs: 0 });
const moved = await recalcAt();
check('a recalculation out of time moves on a day and keeps the rest for the next run', moved > D2 && moved <= today, moved);
await recheckAfterSync();
check('...and the next run with time finishes it', !(await recalcAt()), await recalcAt());

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
await pool.end();
process.exit(failed ? 1 : 0);
