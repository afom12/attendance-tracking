// Monthly attendance activity report (Reports > Monthly activity): days, totals, filters, breaks,
// leave, holidays, missing punches, corrections, permissions, Excel and PDF.
// Run through the test runner: node --env-file=.env test/run.js monthreport.js
import ExcelJS from 'exceljs';

const B = process.env.BASE || 'http://localhost:4100';
let token = '', failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, path, body, tk = token) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const raw = (path, tk = token) => fetch(B + path, { headers: { authorization: 'Bearer ' + tk } });
const eat = (d = new Date()) => new Date(d.getTime() + 3 * 36e5);
const today = eat().toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const wd = s => new Date(s + 'T00:00:00Z').getUTCDay();
const hm = ts => eat(new Date(ts)).toISOString().slice(11, 16);

const first0 = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }, '');
token = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first0.token)).token;
check('logged in as the administrator', !!token, null);

// The month before this one, completely in the past.
const first = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
const PM = first.slice(0, 7), daysIn = new Date(Date.UTC(+PM.slice(0, 4), +PM.slice(5, 7), 0)).getUTCDate();
let m1 = first; while (wd(m1) !== 1) m1 = addDays(m1, 1);            // first Monday; two full weeks follow in the month
const D = n => addDays(m1, n);

const setup = await call('GET', '/api/setup');
const annual = setup.leave_types.find(x => x.is_annual);
const finance = (await call('POST', '/api/departments', { name: 'Finance' })).id, store = (await call('POST', '/api/departments', { name: 'Store' })).id;
const mk = (no, name, fp, dept, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, ...extra });
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp }, '')).token)).token;
const abel = await mk('M001', 'Abel Report', '601', finance, 'employee', { job_title: 'Accountant' });
const sara = await mk('M002', 'Sara Report', '602', finance);
const bethel = await mk('M003', 'Bethel Report', '603', store);
const hana = await mk('M004', 'Hana Finance Lead', null, finance, 'supervisor', { track_attendance: false });
await call('POST', '/api/departments', { id: finance, name: 'Finance', supervisor_id: hana.id });
const abelTk = await own('M001', abel.temp_password), hanaTk = await own('M004', hana.temp_password);

const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'MR1' });
const push = list => fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: list.map(([fingerprint_id, time]) => ({ fingerprint_id, time })) }) }).then(x => x.json());
await push([
  ['601', D(0) + ' 08:40:00'], ['601', D(0) + ' 12:31:00'], ['601', D(0) + ' 13:29:00'], ['601', D(0) + ' 17:35:00'],   // on time, normal lunch
  ['601', D(1) + ' 09:10:00'], ['601', D(1) + ' 12:30:00'], ['601', D(1) + ' 14:00:00'], ['601', D(1) + ' 17:30:00'],   // late, 90-minute break
  ['601', D(3) + ' 08:50:00'],                                                                                           // no check-out
  ['601', D(4) + ' 08:40:00'], ['601', D(4) + ' 08:41:00'], ['601', D(4) + ' 12:30:00'], ['601', D(4) + ' 17:40:00'],   // repeat punch, out with no return
  ['601', D(11) + ' 13:40:00'],                                                                                          // one afternoon punch: no check-in
  ['602', D(0) + ' 09:00:00'], ['602', D(0) + ' 17:30:00'], ['602', D(1) + ' 09:05:00'], ['602', D(1) + ' 17:30:00'],
  ['602', D(2) + ' 09:20:00'], ['602', D(2) + ' 17:30:00'],                                                              // Sara late three times
]);
await call('POST', '/api/holidays', { date: D(7), name: 'Test holiday' });
r0: {
  const r = await call('POST', '/api/leave/requests', { employee_id: abel.id, leave_type_id: annual.id, start_date: D(8), end_date: D(9) });
  check('HR records two days of approved leave', r.status === undefined || r.status === 'approved', r);
}
await call('POST', '/api/attendance', { employee_id: abel.id, date: D(10), check_in: '08:45', check_out: '17:30', note: 'Forgot the card' });

// Expected working days from Abel's own schedule, minus the holiday.
const sc = await call('GET', `/api/employees/${abel.id}/schedule`), sched = sc.custom?.length ? sc.custom : sc.standard || [];
const workWd = new Set(sched.map(d => d.weekday));
let working = 0; for (let i = 1; i <= daysIn; i++) { const d = `${PM}-${String(i).padStart(2, '0')}`; if (workWd.has(wd(d)) && d !== D(7)) working++; }
check('the schedule is known (working weekdays found)', workWd.size >= 5, [...workWd]);

// ---------- Before the scheduler has run: unrecorded working days are worked out with the same rules ----------
let b = await call('GET', `/api/reports/month/${bethel.id}?month=${PM}`);
check('a person with no punches: every working day is absent, worked out now', b.totals?.absent_days === working && b.totals.worked_out_days === working && b.days.length === daysIn, b.totals);
const bethelBefore = b.totals;

// ---------- One person's month ----------
let a = await call('GET', `/api/reports/month/${abel.id}?month=${PM}`);
const t = a.totals, day = n => a.days.find(x => x.date === D(n));
check('employee details: name, ID, position, department', a.employee?.full_name === 'Abel Report' && a.employee.employee_no === 'M001' && a.employee.job_title === 'Accountant' && a.employee.department === 'Finance', a.employee);
check('every day of the month is listed once', a.days.length === daysIn && new Set(a.days.map(x => x.date)).size === daysIn, a.days.length);
check('working days follow the schedule and leave out the holiday', t.scheduled_days === working, [t.scheduled_days, working]);
check('present days: on time, late, no check-out, out with no return, HR-corrected, no check-in', t.present_days === 6, t.present_days);
check('late once, 25 minutes', t.late_days === 1 && t.late_min === 25, [t.late_days, t.late_min]);
check('two days of approved leave', t.leave_days === 2, t.leave_days);
check('absent on every other working day (leave and the holiday are not absences)', t.absent_days === working - 6 - 2, [t.absent_days, working]);
check('one missing check-in and one missing check-out', t.missing_in === 1 && t.missing_out === 1, [t.missing_in, t.missing_out]);
check('one day corrected by HR', t.corrected_days === 1 && day(10).manual && day(10).note === 'Forgot the card', [t.corrected_days, day(10)]);
check('the Sunday is a day off, not an absence', day(6).status === 'off' && !day(6).working, day(6));
check('the public holiday shows its name and is not an absence', day(7).status === 'holiday' && day(7).holiday === 'Test holiday', day(7));
check('the leave days show the leave type', day(8).status === 'leave' && day(8).leave_type === annual.name && day(9).status === 'leave', [day(8).status, day(8).leave_type]);
check('a lone afternoon punch is a departure with no check-in', day(11).flag === 'missing_in' && !day(11).check_in && hm(day(11).check_out) === '13:40', day(11));
check('a missing check-out is flagged', day(3).flag === 'missing_out' && hm(day(3).check_in) === '08:50' && !day(3).check_out, day(3));
check('the repeat punch a minute later is not a break or a second arrival', hm(day(4).check_in) === '08:40' && hm(day(4).break_out) === '12:30' && !day(4).break_in && hm(day(4).check_out) === '17:40', day(4));
// Breaks
check('all four events on a normal day: 08:40, 12:31, 13:29, 17:35', hm(day(0).check_in) === '08:40' && hm(day(0).break_out) === '12:31' && hm(day(0).break_in) === '13:29' && hm(day(0).check_out) === '17:35' && day(0).break_min === 58, day(0));
check('a 90-minute break is 30 minutes over the hour allowed', day(1).break_min === 90 && day(1).long_break_min === 30 && day(1).break_state === 'long', day(1));
check('an out with no return punched is shown, not counted as a zero break', day(4).break_state === 'missing_in' && day(4).break_min === 0, day(4));
check('break figures: 3 breaks, 2 complete, 148 minutes, 74 on average, 1 long, 1 with no return', t.breaks_total === 3 && t.complete_breaks === 2 && t.break_min === 148 && t.avg_break_min === 74 && t.long_breaks === 1 && t.long_break_min === 30 && t.missing_break_in === 1, t);
check('hours worked add up to the days in the table', t.worked_min === a.days.filter(x => ['present', 'late', 'half_day', 'extra'].includes(x.status)).reduce((n, x) => n + x.worked_min, 0) && t.worked_min > 0, t.worked_min);
check('the lunch hour is taken off (08:40-17:35 = 475 minutes)', day(0).worked_min === 475 && day(1).worked_min === 500 - 90, [day(0).worked_min, day(1).worked_min]);
check('the month needs attention: absences and incomplete days', a.attention.some(x => x.key === 'absent') && a.attention.some(x => x.key === 'missing') && a.attention.some(x => x.key === 'breaks'), a.attention);

// ---------- Once the scheduler has recorded the month, the same numbers come from stored records ----------
await call('POST', '/api/attendance/reprocess', { from: first, to: `${PM}-${daysIn}` });
b = await call('GET', `/api/reports/month/${bethel.id}?month=${PM}`);
check('after recording: nothing is worked out on the fly, and the figures are the same', b.totals.worked_out_days === 0 && b.totals.absent_days === bethelBefore.absent_days && b.totals.scheduled_days === bethelBefore.scheduled_days, b.totals);
const a2 = await call('GET', `/api/reports/month/${abel.id}?month=${PM}`);
check('...for Abel too (HR correction kept)', JSON.stringify({ ...a2.totals, worked_out_days: 0 }) === JSON.stringify({ ...t, worked_out_days: 0 }) && a2.totals.corrected_days === 1, [a2.totals, t]);

check('the exact late and absent dates are listed', JSON.stringify(a2.dates.late) === JSON.stringify([D(1)]) && a2.dates.absent.includes(D(2)) && !a2.dates.absent.includes(D(6)) && a2.dates.missing.length === 2, a2.dates);
check('each working day carries its scheduled shift; days off have none', a2.days.find(x => x.date === D(0)).shift?.start_min === 525 && a2.days.find(x => x.date === D(6)).shift === null, null);
check('an incomplete day shows its open exception; the HR-corrected day shows none', a2.days.find(x => x.date === D(3)).exception_status === 'pending' && a2.days.find(x => x.date === D(10)).exception_status === null && a2.totals.open_exceptions === 3, a2.totals.open_exceptions);
check('...the out with no return punched is its own exception (missing break-in)', a2.days.find(x => x.date === D(4)).flag === 'missing_break_in' && a2.days.find(x => x.date === D(4)).exception_status === 'pending', a2.days.find(x => x.date === D(4)));

// ---------- Everyone, with filters ----------
let s = await call('GET', `/api/reports/month?month=${PM}`);
const names = x => x.people.map(p => p.employee.full_name);
check('the summary lists everyone recorded, once each', ['Abel Report', 'Sara Report', 'Bethel Report'].every(n => names(s).includes(n)) && new Set(names(s)).size === s.people.length && !names(s).includes('Hana Finance Lead'), names(s));
check('the summary figures equal the person\'s own report', JSON.stringify(s.people.find(p => p.employee.id === abel.id).totals) === JSON.stringify(a2.totals), null);
s = await call('GET', `/api/reports/month?month=${PM}&status=late`);
check('only late people: Abel and Sara', names(s).includes('Abel Report') && names(s).includes('Sara Report') && !names(s).includes('Bethel Report'), names(s));
check('Sara, late three times, is marked for attention', s.people.find(p => p.employee.full_name === 'Sara Report').attention.some(x => x.key === 'late'), s.people.find(p => p.employee.full_name === 'Sara Report')?.attention);
s = await call('GET', `/api/reports/month?month=${PM}&status=incomplete`);
check('incomplete attendance: Abel (missing punches, no return from break), not Bethel', names(s).includes('Abel Report') && !names(s).includes('Bethel Report'), names(s));
s = await call('GET', `/api/reports/month?month=${today.slice(0, 7)}`);
check('the current month lists every employee too', ['Abel Report', 'Sara Report', 'Bethel Report'].every(n => names(s).includes(n)), names(s));
s = await call('GET', `/api/reports/month?month=${PM}&status=absent`);
check('only absent people includes Bethel', names(s).includes('Bethel Report'), names(s));
s = await call('GET', `/api/reports/month?month=${PM}&department_id=${store}`);
check('department filter: Store has only Bethel', JSON.stringify(names(s)) === JSON.stringify(['Bethel Report']), names(s));
s = await call('GET', `/api/reports/month?month=${PM}&department_id=${finance}&status=late`);
check('filters combine: Finance and late', names(s).length === 2 && !names(s).includes('Bethel Report'), names(s));
s = await call('GET', `/api/reports/month?month=${PM}&search=M003`);
check('search by employee ID', JSON.stringify(names(s)) === JSON.stringify(['Bethel Report']), names(s));
s = await call('GET', `/api/reports/month?month=${PM}&search=abel`);
check('search by name, any capitals', JSON.stringify(names(s)) === JSON.stringify(['Abel Report']), names(s));
check('a month that does not exist is refused', (await call('GET', '/api/reports/month?month=2026-13')).status === 400, null);
check('an unknown status filter is refused', (await call('GET', `/api/reports/month?month=${PM}&status=rich`)).status === 400, null);

// ---------- Permissions ----------
check('an employee cannot open the report', (await call('GET', `/api/reports/month?month=${PM}`, null, abelTk)).status === 403, null);
check('...nor someone\'s month', (await call('GET', `/api/reports/month/${abel.id}?month=${PM}`, null, abelTk)).status === 403, null);
check('...nor the Excel or PDF files', (await raw(`/api/reports/month.xlsx?month=${PM}`, abelTk)).status === 403 && (await raw(`/api/reports/month.pdf?month=${PM}&employee_id=${abel.id}`, abelTk)).status === 403, null);
s = await call('GET', `/api/reports/month?month=${PM}`, null, hanaTk);
check('a supervisor sees only their own department', names(s).includes('Abel Report') && !names(s).includes('Bethel Report'), names(s));
check('...and cannot open someone from another department', (await call('GET', `/api/reports/month/${bethel.id}?month=${PM}`, null, hanaTk)).status === 403, null);
check('...nor export them', (await raw(`/api/reports/month.pdf?month=${PM}&employee_id=${bethel.id}`, hanaTk)).status === 403, null);

// ---------- Excel ----------
let x = await raw(`/api/reports/month.xlsx?month=${PM}&status=late`);
let wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
const sum = wb.getWorksheet('Summary'), daily = wb.getWorksheet('Daily');
check('Excel of the filtered list: a summary row per late person, plus a total row', x.status === 200 && sum.rowCount === 4 && sum.getRow(4).getCell(2).value === 'Total', [x.status, sum?.rowCount]);
const lateScreen = await call('GET', `/api/reports/month?month=${PM}&status=late`), sh = sum.getRow(1).values;
check('exported totals match the screen (late days, present, absent)', ['Late days', 'Present', 'Absent days'].every((h, i) => sum.getRow(4).values[sh.indexOf(h)] === lateScreen.people.reduce((n, p) => n + p.totals[['late_days', 'present_days', 'absent_days'][i]], 0)), sum.getRow(4).values);
const lateDates = wb.getWorksheet('Late dates');
check('a late-only export lists exactly the late dates (Abel once, Sara three times)', lateDates?.rowCount === 1 + 4 && lateDates.getRows(2, 4).every(r => /^Late/.test(r.getCell(6).value)), lateDates?.rowCount);
check('...and every day of each of them', daily.rowCount === 1 + 2 * daysIn, daily.rowCount);
x = await raw(`/api/reports/month.xlsx?month=${PM}&employee_id=${abel.id}`);
wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
const head = wb.getWorksheet('Summary').getRow(1).values, row = wb.getWorksheet('Summary').getRow(2).values;
const col = name => row[head.indexOf(name)];
check('Excel for one person matches the report', col('Name') === 'Abel Report' && col('Present') === t.present_days && col('Late days') === 1 && col('Absent days') === t.absent_days && col('Leave days') === 2 && col('Long breaks') === 1, { present: col('Present'), absent: col('Absent days') });
const d0 = wb.getWorksheet('Daily').getRows(2, daysIn).find(r => r.getCell(3).value === D(0));
check('Excel day row: scheduled shift and all four times', d0 && /^08:45-17:30/.test(d0.getCell(5).value) && d0.getCell(7).value === '08:40' && d0.getCell(8).value === '12:31' && d0.getCell(9).value === '13:29' && d0.getCell(10).value === '17:35', d0?.values);
const xa = await raw(`/api/reports/month.xlsx?month=${PM}&status=absent`), wa = new ExcelJS.Workbook(); await wa.xlsx.load(Buffer.from(await xa.arrayBuffer()));
check('an absent-only export has an "Absent dates" sheet of absent days only', xa.status === 200 && wa.getWorksheet('Absent dates')?.getRows(2, wa.getWorksheet('Absent dates').rowCount - 1).every(r => r.getCell(6).value === 'Absent'), null);
check('Excel file name names the month and the person', /attendance_activity_\d{4}-\d{2}_M001\.xlsx/.test(x.headers.get('content-disposition')), x.headers.get('content-disposition'));

// ---------- PDF ----------
x = await raw(`/api/reports/month.pdf?month=${PM}&employee_id=${abel.id}`);
let buf = Buffer.from(await x.arrayBuffer());
check('PDF for one person', x.status === 200 && x.headers.get('content-type') === 'application/pdf' && buf.subarray(0, 5).toString() === '%PDF-' && buf.length > 3000, [x.status, buf.length]);
// Page count from the page objects; pdfkit writes "Page n of N" text with each page. A month of one person
// (stats + about 31 rows) fits on two landscape pages; the footer must not add blank pages.
const pagesOf = b => (b.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
check('one person\'s PDF has no extra blank pages (at most 2 pages)', pagesOf(buf) >= 1 && pagesOf(buf) <= 2, pagesOf(buf));
x = await raw(`/api/reports/month.pdf?month=${PM}&status=absent`);
buf = Buffer.from(await x.arrayBuffer());
check('PDF summary of a filtered list', x.status === 200 && buf.subarray(0, 5).toString() === '%PDF-', [x.status, buf.length]);
check('...a short list is one page (no blank pages from the footer)', pagesOf(buf) === 1, pagesOf(buf));
check('exports are in the audit log', (await call('GET', '/api/audit')).list.filter(e => e.action === 'export' && e.new_value?.report === 'monthly-activity').length >= 4, null);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
