// Break out / break in: how a day's punches are split, and what that does to worked time.
// Pure rules (no server calls). Run through the test runner: node --env-file=.env test/run.js breaks.js
import { splitPunches, breakFigures, computeRecord } from '../src/engine.js';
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

sp = splitPunches(day('08:30', '12:35'), sched, { dayOver: false });
check('during the day, a second punch at the break: on break, not gone home', sp.outAt === null && hm(sp.breaks[0].out) === '12:35' && sp.breaks[0].in === null, view(sp));
sp = splitPunches(day('08:30', '12:35'), sched, { dayOver: true });
check('after the day, the same two punches: they left at 12:35', hm(sp.outAt) === '12:35' && !sp.breaks.length, view(sp));

sp = splitPunches(day('07:52', '12:30', '13:25', '15:05', '15:27', '17:37'), sched);
r = computeRecord({ inAt: sp.inAt, outAt: sp.outAt, sched, dayOver: true, s, breaks: sp.breaks });
check('two breaks: the lunch one is shown, both count as time away', hm(r.break_out) === '12:30' && hm(r.break_in) === '13:25' && r.break_min === 55 + 22 && r.worked_min === 585 - 77, r);

sp = splitPunches(day('08:45', '12:30'), { start_min: 525, end_min: 750, break_start: null, break_end: null });
check('a half day with no break: two punches are arrival and departure', hm(sp.inAt) === '08:45' && hm(sp.outAt) === '12:30' && !sp.breaks.length, view(sp));

const half = { ...sched, end_min: 750 };                                 // afternoon leave: the day ends at the break
sp = splitPunches(day('08:45', '12:30', '13:10'), half);
check('with afternoon leave there is no break to come back from: the last punch is the departure', hm(sp.outAt) === '13:10', view(sp));

check('no breaks gives empty break figures', JSON.stringify(breakFigures([], sched, s)) === JSON.stringify({ break_out: null, break_in: null, break_min: 0, long_break_min: 0, break_count: 0 }), breakFigures([], sched, s));

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
