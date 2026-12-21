// Break out / break in: how a day's punches are split, and what that does to worked time.
// Pure rules (no server calls). Run through the test runner: node --env-file=.env test/run.js breaks.js
import { splitPunches, breakFigures, computeRecord } from '../src/engine.js';
import { detectIssues } from '../src/exceptions.js';
import { toUTC, local } from '../src/util.js';

let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const D = '2026-12-02';                                               // a Wednesday
const at = hhmm => { const [h, m] = hhmm.split(':').map(Number); return toUTC(D, h * 60 + m); };
const day = (...list) => list.map(at);
const hm = d => d ? `${String(Math.floor(local(d).min / 60)).padStart(2, '0')}:${String(local(d).min % 60).padStart(2, '0')}` : null;
const sched = { start_min: 525, end_min: 1050, break_start: 750, break_end: 810 };   // 08:45-17:30, break 12:30-13:30
const s = { grace_min: 10, half_day_min: 120, early_tolerance_min: 0, overtime_min: 30 };
const view = sp => ({ in: hm(sp.inAt), out: hm(sp.outAt), breaks: sp.breaks.map(b => [hm(b.out), hm(b.in)]) });

let sp = splitPunches(day('08:40', '12:31', '13:29', '17:35'), sched);
check('four punches: arrival, break out, break in, departure', JSON.stringify(view(sp)) === JSON.stringify({ in: '08:40', out: '17:35', breaks: [['12:31', '13:29']] }), view(sp));
let r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('a break shorter than the hour still takes off the scheduled hour (08:40-17:35 = 475 min)', r.worked_min === 475 && r.break_min === 58 && r.long_break_min === 0, r);

sp = splitPunches(day('08:40', '12:30', '14:00', '17:30'), sched);
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('a 90-minute break takes off 90 minutes and shows 30 minutes over', r.worked_min === 530 - 90 && r.break_min === 90 && r.long_break_min === 30, r);

sp = splitPunches(day('08:40', '12:30', '13:35', '17:30'), sched);
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('a few minutes over the hour (within the grace time) is not a long break', r.long_break_min === 0 && r.break_min === 65, r);

sp = splitPunches(day('08:16', '12:32', '13:29'), sched);
check('three punches ending just after the break: back from the break, not gone home', JSON.stringify(view(sp)) === JSON.stringify({ in: '08:16', out: null, breaks: [['12:32', '13:29']] }), view(sp));
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('...and once the day is over the missing departure is flagged', r.flag === 'missing_out' && r.break_out && r.break_in && r.check_out === null, r);

sp = splitPunches(day('08:36', '11:43', '17:33'), sched);
check('three punches ending in the evening: one out with no return, then the departure', JSON.stringify(view(sp)) === JSON.stringify({ in: '08:36', out: '17:33', breaks: [['11:43', null]] }), view(sp));
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('...an out with no return is shown but not counted as time away', r.break_min === 0 && r.worked_min === 537 - 60 && r.break_out && !r.break_in, r);

sp = splitPunches(day('08:30', '12:35'), sched);
check('a second punch at the break: on break, not gone home', sp.outAt === null && hm(sp.breaks[0].out) === '12:35' && sp.breaks[0].in === null, view(sp));

sp = splitPunches(day('07:52', '12:30', '13:25', '15:05', '15:27', '17:37'), sched);
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('two breaks: the lunch one is shown, both count as time away', hm(r.break_out) === '12:30' && hm(r.break_in) === '13:25' && r.break_min === 55 + 22 && r.worked_min === 585 - 77, r);

sp = splitPunches(day('08:45', '12:30'), { start_min: 525, end_min: 750, break_start: null, break_end: null });
check('a half day with no break: two punches are arrival and departure', hm(sp.inAt) === '08:45' && hm(sp.outAt) === '12:30' && !sp.breaks.length, view(sp));

const half = { ...sched, end_min: 750 };                                 // afternoon leave: the day ends at the break
sp = splitPunches(day('08:45', '12:30', '13:10'), half);
check('with afternoon leave there is no break to come back from: the last punch is the departure', hm(sp.outAt) === '13:10', view(sp));

// ---------- Breaks at any time of day ----------
const S = { ...s, early_tolerance_min: 10, short_day_min: 0, long_day_min: 0, night_from_hour: 0, night_to_hour: 0, break_punch_required: 'false' };
const ctx = { holiday: false, fullLeave: false, excused: 0 };
const run = (list, { today = false, sc = sched } = {}) => {
  const times = day(...list), sp = splitPunches(times, sc);
  const r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched: sc, dayOver: !today, s: S, breaks: sp.breaks });
  const issues = today ? [] : detectIssues({ r, times, sched: sc, ctx, s: S, breaks: sp.breaks });
  return { ...view(sp), long: r.long_break_min, away: r.break_min, worked: r.worked_min, flag: r.flag, issues: issues.map(i => i.kind).sort().join(','),
           onBreak: !!r.break_out && !r.break_in && !r.check_out };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const t of ['12:31', '12:45', '13:10', '14:00']) {
  const back = { '12:31': '13:30', '12:45': '13:40', '13:10': '14:05', '14:00': '14:45' }[t];
  const x = run(['08:40', t, back, '17:35']);
  check(`break-out at ${t}, back at ${back}: read as break-out and break-in`, same(x.breaks, [[t, back]]) && x.out === '17:35' && x.issues === '', x);
}
let x = run(['08:40', '12:45', '13:40', '17:35']);
check('out 12:45, back 13:40 (55 min, 10 min after the break end): not a long break', x.long === 0 && x.away === 55, x);
x = run(['08:40', '13:10', '14:05', '17:35']);
check('late break: out 13:10, back 14:05 = back 35 min after the break end: +35', x.long === 35 && x.away === 55, x);
x = run(['08:40', '12:35', '13:55', '17:35']);
check('late break-in: out 12:35, back 13:55 (80 min): +25 (back 25 min late, 20 min over the hour)', x.long === 25, x);
x = run(['08:40', '14:00', '14:45', '17:35']);
check('a break that starts after the scheduled one ended (14:00-14:45) is judged by length only: not long', x.long === 0 && x.away === 45, x);
x = run(['08:40', '12:40', '13:30', '15:05', '15:20', '17:35']);
check('two breaks, 12:40 and 15:05: both recorded, lunch shown, 65 min away', same(x.breaks, [['12:40', '13:30'], ['15:05', '15:20']]) && x.away === 65 && x.issues === '' && x.out === '17:35', x);
x = run(['08:40', '13:10'], { today: true });
check('today, check-in and a break-out at 13:10: On break, not gone home', x.onBreak && x.out === null && x.flag === null, x);
x = run(['08:40', '14:00'], { today: true });
check('today, check-in and a punch at 14:00: On break, not gone home', x.onBreak && x.out === null, x);
x = run(['08:40', '13:10']);
check('a finished day with check-in and a 13:10 break-out only: no break-in / left early? raised for HR', x.out === null && x.issues === 'missing_break_in,missing_out' && x.worked === 0, x);
x = run(['08:40', '16:45']);
check('a last punch within 60 min of the end (16:45) is the departure (leaving early)', x.out === '16:45' && !x.breaks.length && x.issues === '', x);
x = run(['08:40', '12:30', '13:30', '16:00']);
check('a back-from-break then a punch at 16:00 (90 min before the end): out with no return, HR asked', same(x.breaks, [['12:30', '13:30'], ['16:00', null]]) && x.issues === 'missing_break_in,missing_out', x);
// The person's own break at 15:00 (Employees > working days), and the company break at 12:30.
const pm = { ...sched, break_start: 900, break_end: 930 };
x = run(['08:40', '15:00', '15:40', '17:35']);
check('afternoon break 15:00-15:40: break-out and break-in, not a check-out; 40 min is not long', same(x.breaks, [['15:00', '15:40']]) && x.out === '17:35' && x.long === 0 && x.issues === '', x);
x = run(['08:40', '15:00', '16:10', '17:35']);
check('afternoon break 15:00-16:10 (70 min against the 60-min break): +10 is within the 10-min grace, not long', x.long === 0 && x.away === 70, x);
x = run(['08:40', '15:00', '16:20', '17:35']);
check('afternoon break 15:00-16:20: 20 min over the 60-min break: +20 (not "late" for not being at 12:30)', x.long === 20, x);
x = run(['08:40', '15:00', '16:10', '17:35'], { sc: pm });
check('with their own 15:00-15:30 break, 15:00-16:10 is +40', x.long === 40 && x.away === 70, x);
x = run(['08:40', '15:00', '15:30', '17:35'], { sc: pm });
check('with their own 15:00-15:30 break, 15:00-15:30 is on time', x.long === 0, x);
x = run(['08:40', '15:00']);
check('a 15:00 punch with nothing after, day over: no break-in / left early? raised, not a silent departure', x.out === null && x.issues === 'missing_break_in,missing_out', x);
x = run(['08:40', '15:00'], { today: true });
check('...and today it is On break', x.onBreak, x);
// Saturday: 08:45-12:30, no break: the last punch is the departure, middle punches are pairs.
const sat = { start_min: 525, end_min: 750, break_start: null, break_end: null };
x = run(['08:40', '10:30', '10:50', '12:35'], { sc: sat });
check('Saturday: a 10:30-10:50 break and the departure at 12:35', same(x.breaks, [['10:30', '10:50']]) && x.out === '12:35' && x.issues === '', x);
x = run(['08:40', '11:00'], { sc: sat });
check('Saturday (no break in the schedule): two punches are arrival and departure', x.out === '11:00' && !x.breaks.length, x);
// Part-time: their own hours 13:00-17:00 with no break, and 08:00-13:00 with a 10:30-10:45 break.
x = run(['13:00', '15:00', '15:20', '17:05'], { sc: { start_min: 780, end_min: 1020, break_start: null, break_end: null } });
check('part-time afternoon (13:00-17:00, no break): a 15:00 pair is a break, 17:05 the departure', same(x.breaks, [['15:00', '15:20']]) && x.out === '17:05', x);
const ptm = { start_min: 480, end_min: 780, break_start: 630, break_end: 645 };
x = run(['07:58', '10:30', '10:50', '13:02'], { sc: ptm });
check('part-time morning (08:00-13:00, break 10:30-10:45): 20 min break is +5, within grace', same(x.breaks, [['10:30', '10:50']]) && x.out === '13:02' && x.long === 0, x);
x = run(['07:58', '10:30'], { sc: ptm });
check('part-time morning: a 10:30 punch with nothing after (day over): HR asked', x.out === null && x.issues === 'missing_break_in,missing_out', x);
x = run(['07:58', '12:10'], { sc: ptm });
check('part-time morning: a punch at 12:10 (within 60 min of 13:00) is the departure', x.out === '12:10', x);

// ---------- Settings: break grace (separate from the arrival grace) and the leaving window ----------
const fig = (list, set) => { const sp = splitPunches(day(...list), sched, set); return computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s: set, breaks: sp.breaks }); };
const live = { ...s, grace_min: '0', break_grace_min: '10' };
r = fig(['08:46', '12:30', '13:38', '17:35'], live);
check('arrival grace 0, break grace 10: arriving 1 min late is late, an 8-min-over break is not long', r.status === 'late' && r.late_min === 1 && r.long_break_min === 0, r);
r = fig(['08:40', '12:30', '13:45', '17:35'], live);
check('...a break 15 min over is +15', r.long_break_min === 15, r);
r = fig(['08:40', '12:35', '13:40', '17:35'], live);
check('...back 10 min after the break end is still within the break grace', r.long_break_min === 0, r);
r = fig(['08:40', '12:30', '13:38', '17:35'], { ...live, break_grace_min: '0' });
check('break grace set to 0: the same 8 minutes over shows +8', r.long_break_min === 8, r);
r = fig(['08:40', '12:30', '13:38', '17:35'], { ...s, grace_min: '30', break_grace_min: '5' });
check('the arrival grace does not change the break: grace 30, break grace 5 still gives +8', r.long_break_min === 8, r);
sp = splitPunches(day('08:40', '16:45'), sched, { leave_window_min: '30' });
check('leaving window 30 min: a last punch at 16:45 (45 min before 17:30) is a break, not the departure', sp.outAt === null && hm(sp.breaks[0].out) === '16:45', view(sp));
sp = splitPunches(day('08:40', '17:05'), sched, { leave_window_min: '30' });
check('leaving window 30 min: 17:05 is the departure', hm(sp.outAt) === '17:05', view(sp));
sp = splitPunches(day('08:40', '15:00'), sched, { leave_window_min: '180' });
check('leaving window 180 min: 15:00 is the departure', hm(sp.outAt) === '15:00' && !sp.breaks.length, view(sp));
sp = splitPunches(day('08:40', '16:30'), sched, {});
check('no setting given: the default 60 min (16:30 is the departure)', hm(sp.outAt) === '16:30', view(sp));

check('no breaks gives empty break figures', JSON.stringify(breakFigures([], sched, s)) === JSON.stringify({ break_out: null, break_in: null, break_min: 0, long_break_min: 0, break_count: 0 }), breakFigures([], sched, s));

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
