// HR workflow checks (Phase 3): Ethiopian holidays, half-day leave, permissions, overtime approval,
// delegation, leave documents, bulk exceptions, bulk employee import, month close and payroll.
// Run through the test runner: node --env-file=.env test/run.js hr.js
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
const wd = s => new Date(s).getUTCDay();
const isWork = s => wd(s) >= 1 && wd(s) <= 5;
const hhmm = t => { const e = eat(new Date(t)); return e.getUTCHours() * 60 + e.getUTCMinutes(); };

// The month before this one is the one that gets closed. Its working days carry the test data.
const [cy, cm] = today.slice(0, 7).split('-').map(Number);
const PM = cm === 1 ? `${cy - 1}-12` : `${cy}-${String(cm - 1).padStart(2, '0')}`;
const pmEnd = new Date(Date.UTC(+PM.slice(0, 4), +PM.slice(5, 7), 0)).toISOString().slice(0, 10);
const pw = [], pmDays = [];
for (let d = PM + '-01'; d <= pmEnd; d = addDays(d, 1)) { pmDays.push(d); if (isWork(d)) pw.push(d); }
const psun = pmDays.find(d => wd(d) === 0);
let recent = addDays(today, -1); while (!isWork(recent)) recent = addDays(recent, -1);
let nm = addDays(today, 7); while (wd(nm) !== 1) nm = addDays(nm, 1);

// ---------- Ethiopian calendar (no server needed) ----------
const { ethiopianToGregorian, orthodoxEaster, ethiopianHolidays } = await import('../src/holidays.js');
const { expectedHours } = await import('../src/engine.js');
check('Ethiopian New Year 2017 = 11 September 2024', ethiopianToGregorian(2017, 1, 1) === '2024-09-11', ethiopianToGregorian(2017, 1, 1));
check('Ethiopian New Year after a leap year = 12 September 2023', ethiopianToGregorian(2016, 1, 1) === '2023-09-12', ethiopianToGregorian(2016, 1, 1));
check('Timkat falls on 20 January 2024 and 19 January 2025', ethiopianToGregorian(2016, 5, 11) === '2024-01-20' && ethiopianToGregorian(2017, 5, 11) === '2025-01-19', null);
check('Orthodox Easter: 5 May 2024, 20 April 2025, 12 April 2026, 2 May 2027', [2024, 2025, 2026, 2027].map(orthodoxEaster).join() === '2024-05-05,2025-04-20,2026-04-12,2027-05-02', [2024, 2025, 2026, 2027].map(orthodoxEaster));
const h26 = Object.fromEntries(ethiopianHolidays(2026).map(h => [h.name.split(' (')[0], h.date]));
check('2026 holidays: Genna, Adwa, Good Friday, Labour Day, Enkutatash, Meskel on the right days',
  h26.Genna === '2026-01-07' && h26['Adwa Victory Day'] === '2026-03-02' && h26.Siklet === '2026-04-10' && h26['International Labour Day'] === '2026-05-01'
  && h26.Enkutatash === '2026-09-11' && h26.Meskel === '2026-09-27' && h26['Patriots Victory Day'] === '2026-05-05' && h26['Downfall of the Derg'] === '2026-05-28', h26);
const std = { start_min: 525, end_min: 1050, break_start: 750, break_end: 810 }, sat = { start_min: 525, end_min: 750, break_start: null, break_end: null };
check('half day, morning off: the day starts after the break', expectedHours(std, { half: 'am' }).start_min === 810 && expectedHours(std, { half: 'am' }).end_min === 1050, null);
check('half day, afternoon off: the day ends at the break', expectedHours(std, { half: 'pm' }).end_min === 750, null);
check('half day with no break (Saturday): the middle of the day', expectedHours(sat, { half: 'am' }).start_min === 638 && expectedHours(sat, { half: 'pm' }).end_min === 638, expectedHours(sat, { half: 'am' }));
check('a permission at the start of the day moves the expected arrival', expectedHours(std, { perms: [{ from_min: 525, to_min: 630 }] }).start_min === 630, null);
check('a permission at the end of the day moves the expected departure', expectedHours(std, { perms: [{ from_min: 960, to_min: 1050 }] }).end_min === 960, null);
check('a permission in the middle of the day changes neither', JSON.stringify(expectedHours(std, { perms: [{ from_min: 660, to_min: 720 }] })) === JSON.stringify(std), null);
check('a day off stays a day off', expectedHours(null, { half: 'am' }) === null, null);

// ---------- People ----------
let r = await call('POST', '/api/auth/login', { username: 'admin', password: 'ChangeMe123' });
token = (await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, r.token)).token;
const adminId = (await call('GET', '/api/me')).id;
const setup = await call('GET', '/api/setup');
const type = name => setup.leave_types.find(x => x.name === name).id;
const dept = (await call('POST', '/api/departments', { name: 'Training' })).id;
const mk = (no, name, fp, role = 'employee', extra = {}) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, ...extra });
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp }, '')).token)).token;
const abel = await mk('H001', 'Abel Tesfaye', '401'), sara = await mk('H002', 'Sara Bekele', '402'), hana = await mk('H003', 'Hana Supervisor', '403', 'supervisor');
const marta = await mk('H004', 'Marta Officer', null, 'hr'), girma = await mk('H005', 'Girma Manager', null, 'management', { track_attendance: false });
await call('POST', '/api/departments', { id: dept, name: 'Training', supervisor_id: hana.id });
const abelTk = await own('H001', abel.temp_password), saraTk = await own('H002', sara.temp_password), hanaTk = await own('H003', hana.temp_password);
const martaTk = await own('H004', marta.temp_password), girmaTk = await own('H005', girma.temp_password);
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'HR1' });
const push = punches => fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key }, body: JSON.stringify({ punches: punches.map(([fingerprint_id, time]) => ({ fingerprint_id, time })) }) }).then(x => x.json());
const day = async (id, date) => (await call('GET', `/api/attendance?employee_id=${id}&from=${date}&to=${date}`)).list[0];
const notes = async tk => (await call('GET', '/api/notifications', null, tk)).list;

// ---------- Ethiopian public holidays ----------
r = await call('GET', '/api/holidays/ethiopian?year=2027');
check('the list for a year can be looked at before adding it', r.holidays?.length === 10 && r.holidays.every(h => h.exists === false) && r.announced.length === 3, r);
r = await call('POST', '/api/holidays/preload', { year: 2027 });
check('adding 2027 saves ten holidays and names the ones announced each year', r.added.length === 10 && r.already === 0 && /Eid al-Fitr/.test(r.announced.join()), r);
r = await call('POST', '/api/holidays/preload', { year: 2027 });
check('adding the same year again adds nothing twice', r.added.length === 0 && r.already === 10, r);
check('the holidays are in the setup list', (await call('GET', '/api/setup')).holidays.filter(h => h.date.startsWith('2027')).length === 10, null);
check('an employee cannot add holidays', (await call('POST', '/api/holidays/preload', { year: 2028 }, abelTk)).status === 403, null);
r = await call('POST', '/api/holidays', { date: '2027-02-30', name: 'No such day' });
check('a day that does not exist (30 February) is refused', r.status === 400, r);
r = await call('POST', '/api/leave/requests', { leave_type_id: setup.leave_types[0].id, start_date: '2027-04-31', end_date: '2027-04-31' }, abelTk);
check('leave on a day that does not exist (31 April) is refused', r.status === 400 && /valid/.test(r.error), r);
check('a year far outside the range is refused', (await call('POST', '/api/holidays/preload', { year: 1999 })).status === 400, null);

// ---------- Half-day leave ----------
const annual = type('Annual');
r = await call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: nm, end_date: addDays(nm, 1), half: 'pm' }, abelTk);
check('half a day over two days is refused', r.status === 400 && /one day/.test(r.error), r);
r = await call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: nm, end_date: nm, half: 'noon' }, abelTk);
check('half must be the morning or the afternoon', r.status === 400, r);
r = await call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: nm, end_date: nm, half: 'pm', reason: 'Bank' }, abelTk);
check('half a day of leave counts as 0.5 day', r.days === 0.5 && r.status === 'pending', r);
const halfReq = r.id;
r = (await call('GET', '/api/leave/balances', null, abelTk)).list.find(x => x.leave_type_id === annual);
check('the balance shows half a day waiting', r.pending === 0.5 && r.remaining === 15.5, r);
// HR writes down half days already taken last month, then the punches arrive.
const rec = (id, date, half) => call('POST', '/api/leave/requests', { employee_id: id, leave_type_id: annual, start_date: date, end_date: date, half });
await rec(abel.id, pw[2], 'am'); await rec(sara.id, pw[2], 'pm'); await rec(hana.id, pw[2], 'am'); await rec(abel.id, pw[3], 'am');
await push([['401', pw[2] + ' 13:28:00'], ['401', pw[2] + ' 17:31:00'], ['402', pw[2] + ' 08:44:00'], ['402', pw[2] + ' 12:31:00'], ['403', pw[2] + ' 14:00:00'], ['403', pw[2] + ' 17:30:00']]);
let a = await day(abel.id, pw[2]);
check('morning off, arrives 13:28: on time, half the day is leave', a.status === 'present' && a.late_min === 0 && a.leave_part === 0.5 && a.worked_min === 241, a);
a = await day(sara.id, pw[2]);
check('afternoon off, leaves 12:31: not an early departure, no overtime', a.status === 'present' && a.early_min === 0 && a.overtime_min === 0 && a.leave_part === 0.5, a);
a = await day(hana.id, pw[2]);
check('morning off but arrives 14:00: late by 30 minutes against the afternoon start', a.status === 'late' && a.late_min === 30, a);
await call('POST', '/api/attendance/reprocess', { from: pw[0], to: pw[4] });
a = await day(abel.id, pw[3]);
check('half-day leave and no punch at all: absent for the other half', a.status === 'absent' && a.leave_part === 0.5, a);
r = (await call('GET', '/api/leave/balances', null, abelTk)).list.find(x => x.leave_type_id === annual);
check('two recorded half days use one day of the balance', r.used === 1, r);
// Full leave and holidays against attendance (unchanged rules, checked here with the new ones beside them).
await call('POST', '/api/leave/requests', { employee_id: sara.id, leave_type_id: annual, start_date: pw[6], end_date: pw[6] });
await push([['402', pw[6] + ' 09:00:00'], ['402', pw[6] + ' 12:00:00']]);
a = await day(sara.id, pw[6]);
check('punches on a full day of leave are shown to HR, not silently counted', a.status === 'extra' && a.flag === 'unscheduled', a);
await call('POST', '/api/holidays', { date: pw[7], name: 'Company day' });
await push([['401', pw[7] + ' 09:00:00'], ['401', pw[7] + ' 13:00:00']]);
check('a holiday with no punch is a holiday, not an absence', (await day(sara.id, pw[7]))?.status === 'holiday', await day(sara.id, pw[7]));
a = await day(abel.id, pw[7]);
check('working on a holiday is an extra day, shown to HR', a.status === 'extra' && a.flag === 'unscheduled' && a.late_min === 0, a);

// ---------- Permission for a few hours ----------
const perm = (body, tk = abelTk) => call('POST', '/api/permissions', body, tk);
check('a permission needs a reason', (await perm({ date: nm, from: '15:30', to: '17:30' })).status === 400, null);
r = await perm({ date: nm, from: '13:00', to: '17:30', reason: 'Long errand' });
check('more than 3 hours is refused, with the alternative', r.status === 400 && /half a day/.test(r.error), r);
r = await perm({ date: nm, from: '07:00', to: '09:00', reason: 'Early' });
check('a permission outside working hours is refused', r.status === 400 && /inside working hours/.test(r.error), r);
r = await perm({ date: addDays(nm, 6), from: '09:00', to: '10:00', reason: 'Sunday' });
check('a permission on a day off is refused', r.status === 400 && /not a working day/.test(r.error), r);
r = await perm({ date: addDays(nm, 1), from: '15:30', to: '17:30', reason: 'Clinic appointment' });
check('a permission request waits for the supervisor', r.status === 'pending' && r.waiting_for.join() === 'Hana Supervisor', r);
const permId = r.id;
r = await perm({ date: addDays(nm, 1), from: '17:00', to: '17:30', reason: 'Again' });
check('an overlapping permission is refused', r.status === 400 && /overlaps/.test(r.error), r);
check('nobody decides their own permission', (await call('POST', `/api/permissions/${permId}/decide`, { approve: true }, abelTk)).status === 403, null);
check('another employee cannot read it', (await call('GET', `/api/permissions?employee_id=${abel.id}`, null, saraTk)).status === 403, null);
r = await call('GET', '/api/permissions?scope=pending', null, hanaTk);
check('the supervisor sees it in what waits for her', r.list.length === 1 && r.list[0].id === permId, r);
check('rejecting needs a reason', (await call('POST', `/api/permissions/${permId}/decide`, { approve: false }, hanaTk)).status === 400, null);
r = await call('POST', `/api/permissions/${permId}/decide`, { approve: true }, hanaTk);
check('the supervisor approves, and the employee is told', r.ok && (await notes(abelTk)).some(n => /Permission approved by Hana/.test(n.title)), r);
// What an approved permission does to the day (recorded by HR for a day just past).
r = await call('POST', '/api/permissions', { employee_id: sara.id, date: recent, from: '08:45', to: '10:30', reason: 'School meeting' });
check('HR can record a permission for someone, approved at once', r.status === 'approved', r);
await call('POST', '/api/permissions', { employee_id: abel.id, date: recent, from: '16:00', to: '17:30', reason: 'Embassy' });
const midPerm = await call('POST', '/api/permissions', { employee_id: hana.id, date: recent, from: '11:00', to: '12:00', reason: 'Bank' });
await push([['402', recent + ' 10:25:00'], ['402', recent + ' 17:31:00'], ['401', recent + ' 08:40:00'], ['401', recent + ' 16:02:00'], ['403', recent + ' 09:10:00'], ['403', recent + ' 17:30:00']]);
a = await day(sara.id, recent);
check('arriving 10:25 with a permission until 10:30: not late, 105 minutes excused', a.status === 'present' && a.late_min === 0 && a.excused_min === 105, a);
a = await day(abel.id, recent);
check('leaving 16:02 with a permission from 16:00: not an early departure', a.early_min === 0 && a.excused_min === 90, a);
a = await day(hana.id, recent);
check('a permission in the middle of the day does not excuse arriving late', a.status === 'late' && a.late_min === 25 && a.excused_min === 60, a);
const saraPerm = (await call('GET', `/api/permissions?employee_id=${sara.id}`)).list[0];
await call('POST', `/api/permissions/${saraPerm.id}/cancel`, {});
a = await day(sara.id, recent);
check('when HR cancels the permission, the day is worked out again: late', a.status === 'late' && a.late_min === 100 && a.excused_min === 0, a);
await call('POST', `/api/permissions/${midPerm.id}/cancel`, {});

// ---------- Overtime approval ----------
await push([['401', pw[0] + ' 08:40:00'], ['401', pw[0] + ' 19:00:00']]);
a = await day(abel.id, pw[0]);
check('staying until 19:00 records 90 minutes, waiting for approval', a.overtime_min === 90 && a.overtime_status === 'pending' && a.overtime_ok_min === 0, a);
const otId = a.id;
r = await call('GET', '/api/overtime?scope=pending', null, hanaTk);
check('the supervisor sees the overtime to decide', r.list.some(x => x.id === otId && x.overtime_min === 90), r.list);
check('the employee does not get their own overtime to decide', (await call('GET', '/api/overtime?scope=pending', null, abelTk)).list.length === 0
  && (await call('POST', `/api/overtime/${otId}/decide`, { approve: true }, abelTk)).status === 403, null);
check('approving more than was recorded is refused', (await call('POST', `/api/overtime/${otId}/decide`, { approve: true, minutes: 200 }, hanaTk)).status === 400, null);
check('rejecting overtime needs a reason', (await call('POST', `/api/overtime/${otId}/decide`, { approve: false }, hanaTk)).status === 400, null);
r = await call('POST', `/api/overtime/${otId}/decide`, { approve: true, minutes: 60, note: 'One hour was agreed' }, hanaTk);
a = await day(abel.id, pw[0]);
check('the supervisor approves 60 of the 90 minutes', r.overtime_ok_min === 60 && a.overtime_status === 'approved' && a.overtime_ok_min === 60, a);
check('the employee is told how much counts', (await notes(abelTk)).some(n => /Overtime approved/.test(n.title) && /60 of 90/.test(n.body)), null);
await call('POST', '/api/attendance/reprocess', { from: pw[0], to: pw[0] });
a = await day(abel.id, pw[0]);
check('recalculating the day keeps the decision', a.overtime_status === 'approved' && a.overtime_ok_min === 60, a);
await push([['401', pw[0] + ' 19:30:00']]);
a = await day(abel.id, pw[0]);
check('a later punch changes the amount, so it is asked again', a.overtime_min === 120 && a.overtime_status === 'pending' && a.overtime_ok_min === 0, a);
await call('POST', `/api/overtime/${otId}/decide`, { approve: true }, hanaTk);
check('approving with no amount approves all of it', (await day(abel.id, pw[0])).overtime_ok_min === 120, null);
await push([['402', pw[1] + ' 08:44:00'], ['402', pw[1] + ' 18:30:00']]);
const saraOt = await day(sara.id, pw[1]);
r = await call('POST', `/api/overtime/${saraOt.id}/decide`, { approve: false, note: 'Not asked for' }, hanaTk);
a = await day(sara.id, pw[1]);
check('rejected overtime counts as zero', a.overtime_status === 'rejected' && a.overtime_ok_min === 0 && a.overtime_min === 60, a);
await call('PUT', '/api/settings', { overtime_needs_approval: 'false' });
await push([['403', pw[1] + ' 08:44:00'], ['403', pw[1] + ' 18:30:00']]);
a = await day(hana.id, pw[1]);
check('with approval switched off, overtime counts by itself', a.overtime_status === 'approved' && a.overtime_ok_min === 60, a);
await call('PUT', '/api/settings', { overtime_needs_approval: 'true' });

// ---------- Delegation ----------
r = await call('GET', '/api/leave/requests?scope=pending', null, girmaTk);
check('before any hand-over, the manager has nothing of Abel\'s to decide', r.list.length === 0 && (await call('POST', `/api/leave/requests/${halfReq}/decide`, { approve: true }, girmaTk)).status === 403, r.list);
const dg = body => call('POST', '/api/delegations', body, hanaTk);
check('handing over to yourself is refused', (await dg({ to_id: hana.id, start_date: today, end_date: addDays(today, 5) })).status === 400, null);
check('handing over to an ordinary employee is refused', (await dg({ to_id: sara.id, start_date: today, end_date: addDays(today, 5) })).status === 400, null);
check('an employee cannot hand anything over', (await call('POST', '/api/delegations', { to_id: hana.id, start_date: today, end_date: today }, abelTk)).status === 403, null);
check('a hand-over that ended in the past is refused', (await dg({ to_id: girma.id, start_date: addDays(today, -9), end_date: addDays(today, -2) })).status === 400, null);
r = await dg({ to_id: girma.id, start_date: addDays(today, 20), end_date: addDays(today, 25), reason: 'Later trip' });
const later = r.id;
check('a hand-over for later is saved but not active yet', !!later && (await call('GET', '/api/leave/requests?scope=pending', null, girmaTk)).list.length === 0, r);
r = await dg({ to_id: girma.id, start_date: today, end_date: addDays(today, 5), reason: 'Field trip' });
const nowDg = r.id;
check('the supervisor hands over to the manager for this week', !!nowDg && (await notes(girmaTk)).some(n => /You decide requests for Hana/.test(n.title)), r);
check('a second hand-over for the same days is refused', (await dg({ to_id: marta.id, start_date: addDays(today, 3), end_date: addDays(today, 8) })).status === 400, null);
r = await call('GET', '/api/approvers', null, abelTk);
check('the employee sees who stands in', r.names.join(' | ') === 'Hana Supervisor | Girma Manager (standing in for Hana Supervisor)', r);
r = await call('GET', '/api/leave/requests?scope=pending', null, girmaTk);
check('the stand-in now sees the request', r.list.length === 1 && r.list[0].id === halfReq, r.list);
check('the stand-in has it in their count', (await call('GET', '/api/counts', null, girmaTk)).approvals === 1, null);
r = await call('POST', `/api/leave/requests/${halfReq}/decide`, { approve: true }, girmaTk);
check('the stand-in approves the half day', r.ok && (await call('GET', '/api/leave/balances', null, abelTk)).list.find(x => x.leave_type_id === annual).used === 1.5, r);
check('the supervisor can still decide while handed over', (await call('GET', '/api/approvers', null, saraTk)).names[0] === 'Hana Supervisor', null);
r = await call('POST', `/api/delegations/${nowDg}/cancel`, {}, girmaTk);
check('the stand-in cannot end the hand-over themselves', r.status === 403, r);
await call('POST', `/api/delegations/${nowDg}/cancel`, {}, hanaTk);
check('after it ends, the stand-in decides nothing more', (await call('GET', '/api/approvers', null, abelTk)).names.join() === 'Hana Supervisor', null);
r = await call('POST', '/api/delegations', { from_id: hana.id, to_id: marta.id, start_date: today, end_date: addDays(today, 2) });
check('HR can set a stand-in for a supervisor who is already away', !!r.id && (await notes(hanaTk)).some(n => /Marta Officer stands in for you/.test(n.title)), r);
await call('POST', `/api/delegations/${r.id}/cancel`, {}); await call('POST', `/api/delegations/${later}/cancel`, {});
check('the list shows only hand-overs still running', (await call('GET', '/api/delegations')).list.length === 0, null);

// ---------- Documents for leave ----------
const sick = type('Sick');
const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'), Buffer.alloc(2000, 0x20), Buffer.from('\n%%EOF')]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 1)]);
const upload = (id, name, buf, tk = abelTk) => call('POST', `/api/leave/requests/${id}/attachments`, { name, data: buf.toString('base64') }, tk);
r = await call('POST', '/api/leave/requests', { leave_type_id: sick, start_date: addDays(nm, 2), end_date: addDays(nm, 3), reason: 'Flu' }, abelTk);
const sickReq = r.id;
check('sick leave says a document is needed', r.status === 'pending' && r.needs_document === true, r);
r = await call('POST', `/api/leave/requests/${sickReq}/decide`, { approve: true, document_waived: 'I saw it' }, hanaTk);
check('it cannot be approved without the document (a supervisor cannot waive it)', r.status === 400 && /needs a document/.test(r.error), r);
check('a program disguised as a PDF is refused', (await upload(sickReq, 'certificate.pdf', Buffer.from('MZ\u0090\u0000 this is a program'))).status === 400, null);
check('an empty file is refused', (await upload(sickReq, 'empty.pdf', Buffer.alloc(0))).status === 400, null);
r = await upload(sickReq, 'big.pdf', Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(5.2 * 1024 * 1024, 0x20)]));
check('a file over 5 MB is refused, with advice', r.status === 400 && /5 MB/.test(r.error), r);
check('someone else cannot add a document to the request', (await upload(sickReq, 'x.pdf', pdf, saraTk)).status === 403, null);
r = await upload(sickReq, 'medical/certificate:2026.pdf', pdf);
const fileId = r.id;
check('a real PDF is accepted and its name is made safe', r.mime === 'application/pdf' && r.size === pdf.length && r.name === 'medical_certificate_2026.pdf', r);
r = await upload(sickReq, 'photo.pdf', png);
check('the file type comes from the content, not the name', r.mime === 'image/png', r);
r = await call('GET', '/api/leave/requests?scope=pending', null, hanaTk);
check('the approver sees that documents are attached', r.list.find(x => x.id === sickReq)?.documents === 2 && r.list.find(x => x.id === sickReq).requires_attachment, r.list);
let x = await fetch(`${B}/api/leave/requests/${sickReq}/attachments/${fileId}`, { headers: { authorization: 'Bearer ' + saraTk } });
check('another employee cannot open the document', x.status === 403, x.status);
x = await fetch(`${B}/api/leave/requests/${sickReq}/attachments/${fileId}`, { headers: { authorization: 'Bearer ' + hanaTk } });
const got = Buffer.from(await x.arrayBuffer());
check('the approver downloads exactly the file that was sent', x.status === 200 && got.equals(pdf) && x.headers.get('content-type') === 'application/pdf' && /attachment/.test(x.headers.get('content-disposition')), x.status);
check('opening someone\'s medical paper is written to the audit log', (await call('GET', '/api/audit')).list.some(e => e.action === 'view-document' && e.user_id === hana.id), null);
r = await call('POST', `/api/leave/requests/${sickReq}/decide`, { approve: true }, hanaTk);
check('with the document attached, the supervisor can approve', r.ok, r);
r = await call('DELETE', `/api/leave/requests/${sickReq}/attachments/${fileId}`, null, abelTk);
check('after the decision the employee cannot remove the document', r.status === 403, r);
r = await call('POST', '/api/leave/requests', { leave_type_id: sick, start_date: addDays(nm, 8), end_date: addDays(nm, 8), reason: 'Check-up' }, saraTk);
const sick2 = r.id;
check('HR cannot waive the document without saying why', (await call('POST', `/api/leave/requests/${sick2}/decide`, { approve: true }, martaTk)).status === 400, null);
r = await call('POST', `/api/leave/requests/${sick2}/decide`, { approve: true, document_waived: 'Paper certificate seen at the HR desk' }, martaTk);
check('HR can approve after seeing the paper, and the reason is kept', r.ok && (await call('GET', `/api/leave/requests?employee_id=${sara.id}`)).list.find(q => q.id === sick2).document_waived === 'Paper certificate seen at the HR desk', r);

// ---------- Bulk exceptions ----------
await push([['401', pw[4] + ' 08:50:00'], ['402', pw[4] + ' 08:41:00'], ['403', pw[4] + ' 17:45:00'], ['401', psun + ' 09:00:00'], ['401', psun + ' 12:00:00'], ['403', psun + ' 10:00:00'], ['403', psun + ' 12:30:00']]);
let ex = (await call('GET', '/api/attendance/exceptions')).list;
const exOf = (id, date) => ex.find(e => e.employee_id === id && e.date === date);
const missing = [exOf(abel.id, pw[4]), exOf(sara.id, pw[4]), exOf(hana.id, pw[4])], sunday = [exOf(abel.id, psun), exOf(hana.id, psun)];
// A single punch at 17:45 is someone leaving with no arrival recorded, not an arrival nine hours late.
check('the test days are waiting in Exceptions', missing[0]?.flag === 'missing_out' && missing[1]?.flag === 'missing_out' && missing[2]?.flag === 'missing_in' && missing[2].status === 'present' && !missing[2].check_in && sunday.every(e => e?.flag === 'unscheduled'), ex.map(e => [e.full_name, e.date, e.flag]));
check('bulk: nothing chosen is refused', (await call('POST', '/api/attendance/exceptions/bulk', { ids: [], action: 'accept' })).status === 400, null);
check('bulk: an unknown action is refused', (await call('POST', '/api/attendance/exceptions/bulk', { ids: [missing[0].id], action: 'delete' })).status === 400, null);
r = await call('POST', '/api/attendance/exceptions/bulk', { ids: [sunday[0].id, sunday[1].id, missing[0].id], action: 'accept' }, hanaTk);
check('bulk accept by the supervisor: her own day and the missing check-out are left, each with the reason',
  r.done === 1 && r.failed === 2 && r.results.find(q => q.id === sunday[1].id).error === 'Not allowed' && /needs a time/.test(r.results.find(q => q.id === missing[0].id).error), r);
check('a supervisor cannot fill in check-out times in bulk', (await call('POST', '/api/attendance/exceptions/bulk', { ids: [missing[0].id], action: 'scheduled_out' }, hanaTk)).status === 403, null);
r = await call('POST', '/api/attendance/exceptions/bulk', { ids: missing.map(e => e.id), action: 'scheduled_out' });
a = await day(abel.id, pw[4]);
check('bulk "use the working-day time": a missing check-out becomes 17:30, no longer waiting', r.done === 3 && a.flag === null && a.manual && hhmm(a.check_out) === 1050 && a.worked_min === 460, [r, a]);
a = await day(hana.id, pw[4]);
check('...and a missing check-in becomes the start of the day (08:45), keeping the 17:45 punch', a.flag === null && a.manual && hhmm(a.check_in) === 525 && hhmm(a.check_out) === 1065 && /No check-in recorded/.test(a.note), a);
await call('POST', '/api/attendance', { employee_id: hana.id, date: pw[4], status: 'present', note: 'Was in a workshop all day' });
await call('POST', '/api/attendance/exceptions/bulk', { ids: [sunday[1].id], action: 'accept', note: 'Agreed weekend work' });
check('each bulk change is in the audit log', (await call('GET', '/api/audit')).list.filter(e => e.action === 'bulk-fix').length === 3, null);

// ---------- Bulk import of employees ----------
x = await fetch(`${B}/api/employees/import-template.xlsx`, { headers: { authorization: 'Bearer ' + token } });
const template = Buffer.from(await x.arrayBuffer());
check('the template downloads', x.status === 200 && template.length > 3000, x.status);
const imp = (body, tk = token) => call('POST', '/api/employees/import', body, tk);
check('an employee cannot import', (await imp({ csv: 'Employee ID,Name\nX1,X' }, abelTk)).status === 403, null);
check('a table without the column names is refused', (await imp({ csv: 'I900,No Header Person' })).status === 400, null);
const bad = `Employee ID,Name,Email,Role,Department,Start date,Fingerprint ID
H001,Duplicate Of Abel,,employee,Training,2026-01-05,
I901,,not-an-email,boss,Training,2026-13-45,
I902,Twin One,,employee,Training,,777
I903,Twin Two,,employee,Training,,777
I904,New Admin,,admin,Training,,`;
r = await imp({ csv: bad, dry_run: true }, martaTk);
const errs = n => r.rows.find(q => q.line === n)?.errors.join(' | ') || '';
check('checking a table finds each problem on its line', r.saved === false && r.invalid === 4 && r.valid === 1 && /already used/.test(errs(2)) && /Name is missing/.test(errs(3)) && /not valid/.test(errs(3)) && /Role "boss"/.test(errs(3)) && /not a date/.test(errs(3))
  && errs(4) === '' && /appears twice/.test(errs(5)) && /Only an administrator/.test(errs(6)), r.rows?.map(q => [q.line, q.errors]));
r = await imp({ csv: bad });
check('a table with problems saves nothing', r.status === 400 && r.saved === false && !(await call('GET', '/api/employees')).list.some(e => e.employee_no === 'I902'), r.error);
const good = `Employee ID;Name;Email;Phone;Role;Department;Start date;Fingerprint ID;On probation
I910;"Kebede, Alemu";alemu@example.com;0911223344;employee;Finance;05/01/2026;910;no
I911;Tigist Haile;;;supervisor;finance;2026-10-01;911;yes
I912;Dawit Mekonnen;;;employee;Training;;;`;
r = await imp({ csv: good, dry_run: true });
check('a good table passes the check and says which department is new', r.valid === 3 && r.invalid === 0 && r.new_departments.join() === 'Finance' && r.saved === false, r);
r = await imp({ csv: good });
check('importing saves everyone and gives each a temporary password', r.saved && r.created.length === 3 && r.created.every(c => c.temp_password?.length >= 6), r);
const list = (await call('GET', '/api/employees')).list, alemu = list.find(e => e.employee_no === 'I910'), tig = list.find(e => e.employee_no === 'I911');
check('names with commas, day/month/year dates and yes/no are read correctly', alemu?.full_name === 'Kebede, Alemu' && alemu.hire_date === '2026-01-05' && alemu.employment_status === 'permanent' && alemu.department === 'Finance' && alemu.fingerprint_id === '910'
  && tig.employment_status === 'probation' && tig.department === 'Finance' && tig.role === 'supervisor', [alemu, tig]);
check('the new department was made once', (await call('GET', '/api/setup')).departments.filter(d => d.name.toLowerCase() === 'finance').length === 1, null);
r = await call('POST', '/api/auth/login', { username: 'I912', password: r.created[2].temp_password }, '');
check('an imported person can log in and must choose a password', r.status === 200 && r.user.must_change_password, r);
check('importing the same table again is refused as duplicates', (await imp({ csv: good })).status === 400, null);
const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Employees');
ws.addRow(['Employee ID', 'Name', 'Email', 'Phone', 'Role', 'Department', 'Start date', 'Fingerprint ID', 'On probation']);
ws.addRow(['I920', 'Excel Person', '', '', 'employee', 'Training', new Date(Date.UTC(2026, 2, 16)), 920, 'no']);
ws.addRow(['I921', 'Second Excel', '', '', '', '', '', '', '']);
ws.addRow([]); ws.addRow(['Replace the example line with your employees.']);
r = await imp({ xlsx: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') });
const xp = (await call('GET', '/api/employees')).list.find(e => e.employee_no === 'I920');
check('an Excel file imports, with real date cells and number cells', r.saved && r.created.length === 2 && xp.hire_date === '2026-03-16' && xp.fingerprint_id === '920', [r.error, xp]);
check('a file that is not Excel is refused clearly', /could not be read/.test((await imp({ xlsx: Buffer.from('not excel').toString('base64') })).error), null);
check('more than 500 lines is refused', (await imp({ csv: 'Employee ID,Name\n' + Array.from({ length: 501 }, (_, i) => `Z${i},Person ${i}`).join('\n'), dry_run: true })).status === 400, null);
check('the import is in the audit log', (await call('GET', '/api/audit')).list.some(e => e.action === 'import' && e.entity === 'employees' && e.new_value?.count === 3), null);

// ---------- Month close and payroll ----------
// The newly imported people were hired this year; give last month one tidy state before closing.
r = await call('GET', '/api/months', null, martaTk);
let m = r.list.find(q => q.month === PM);
check('the month list shows last month open, with work left to settle', m?.status === 'open' && m.to_settle > 0 && m.can_close === false && r.list[0].status === 'running', r.list);
check('this month cannot be closed: it is not over', /not over yet/.test((await call('POST', `/api/months/${today.slice(0, 7)}/close`, {}, martaTk)).error), null);
check('an address that is not a month is refused', (await call('GET', '/api/months/2026-13')).status === 400, null);
await call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: pw[8], end_date: pw[8], reason: 'Late paperwork' }, saraTk);
await push([['403', pw[5] + ' 08:44:00'], ['403', pw[5] + ' 18:45:00']]);   // overtime nobody has decided yet
r = await call('GET', `/api/months/${PM}`, null, martaTk);
const keys = r.checks.blocking.map(b => b.key);
check('the month says exactly what is in the way, and who', keys.includes('exceptions') && keys.includes('leave') && keys.includes('overtime') && r.checks.blocking.find(b => b.key === 'leave').people.join() === 'Sara Bekele', r.checks.blocking);
r = await call('POST', `/api/months/${PM}/close`, {}, martaTk);
check('closing is refused while things are open, with the list', r.status === 409 && /Exceptions/.test(r.error) && /leave request/.test(r.error), r);
// Settle everything.
ex = (await call('GET', '/api/attendance/exceptions')).list.filter(e => e.date.startsWith(PM));
await call('POST', '/api/attendance/exceptions/bulk', { ids: ex.map(e => e.id), action: 'accept', note: 'Checked for month end' });
const sLeave = (await call('GET', '/api/leave/requests?scope=pending', null, hanaTk)).list.find(q => q.start_date === pw[8]);
await call('POST', `/api/leave/requests/${sLeave.id}/decide`, { approve: true }, hanaTk);
await call('POST', '/api/attendance/reprocess', { from: PM + '-01', to: pmEnd });
for (const o of (await call('GET', '/api/overtime?scope=pending', null, martaTk)).list) await call('POST', `/api/overtime/${o.id}/decide`, { approve: false, note: 'Not agreed beforehand' }, martaTk);
r = await call('GET', `/api/months/${PM}`, null, martaTk);
check('once everything is settled the month can close', r.checks.can_close === true, r.checks.blocking);
check('a supervisor cannot close a month', (await call('POST', `/api/months/${PM}/close`, {}, hanaTk)).status === 403, null);
check('management can look but not close', (await call('GET', `/api/months/${PM}`, null, girmaTk)).month === PM && (await call('POST', `/api/months/${PM}/close`, {}, girmaTk)).status === 403, null);
x = await fetch(`${B}/api/months/${PM}/payroll.xlsx`, { headers: { authorization: 'Bearer ' + martaTk } });
check('there is no payroll file before the month is closed', x.status === 409, x.status);
r = await call('POST', `/api/months/${PM}/close`, { note: 'Checked with supervisors' }, martaTk);
check('HR closes the month', r.ok && r.people >= 3, r);
check('closing twice is refused', (await call('POST', `/api/months/${PM}/close`, {}, martaTk)).status === 400, null);
const closed = await call('GET', `/api/months/${PM}`, null, martaTk);
const row = no => closed.rows.find(q => q.employee_no === no);
const att = async id => (await call('GET', `/api/attendance?employee_id=${id}&from=${PM}-01&to=${pmEnd}`)).list;
const abelDays = await att(abel.id), n = (rows, f) => rows.filter(f).length;
check('the closed month keeps who closed it and when', closed.closed && closed.closed_by_name === 'Marta Officer' && closed.note === 'Checked with supervisors' && !('payroll' in closed), closed.closed_by_name);
check('payroll row: days worked and late days match the daily records', row('H001').days_worked === n(abelDays, d => ['present', 'late', 'half_day', 'extra'].includes(d.status)) && row('H001').late_days === n(abelDays, d => d.status === 'late'), row('H001'));
check('payroll row: half days of leave and absence add up in halves', row('H001').paid_leave_days === 1 && row('H001').absent_days === n(abelDays, d => d.status === 'absent') - 0.5 && row('H001').unpaid_days === row('H001').absent_days, row('H001'));
check('payroll row: only approved overtime counts (120 of Abel\'s, none of Sara\'s 60)', row('H001').overtime_approved_min === 120 && row('H001').overtime_min >= 120 && row('H002').overtime_min === 60 && row('H002').overtime_approved_min === 0, [row('H001'), row('H002')]);
// Sara: half a day, plus one full day. The leave day she worked through counts as a worked day, not as leave.
check('payroll row: the holiday and paid leave are counted for Sara', row('H002').holidays === 1 && row('H002').paid_leave_days === 1.5, row('H002'));
check('a login that is not a person at work is not in the payroll', !row('ADMIN') && !row('H005'), closed.rows.map(q => q.employee_no));
x = await fetch(`${B}/api/months/${PM}/payroll.xlsx`, { headers: { authorization: 'Bearer ' + girmaTk } });
const sheet = new ExcelJS.Workbook(); await sheet.xlsx.load(Buffer.from(await x.arrayBuffer()));
const cells = []; sheet.worksheets[0].eachRow(rw => cells.push(rw.values.slice(1)));
const xAbel = cells.find(c => c[0] === 'H001');
check('the payroll file opens and carries the closed figures', x.status === 200 && cells[0][0] === 'Employee ID' && xAbel[3] === row('H001').days_worked && xAbel[16] === 2 && /Closed by Marta Officer/.test(cells.at(-2)[0]), [cells[0], xAbel]);

// Nothing inside a closed month can change.
const before = JSON.stringify(await att(abel.id));
const refused = async (name, p) => { const q = await p; check(`closed month: ${name} is refused`, q.status === 409 && /closed for payroll/.test(q.error), q); };
await refused('an HR edit', call('POST', '/api/attendance', { employee_id: abel.id, date: pw[1], status: 'present', note: 'Try' }));
await refused('a leave request', call('POST', '/api/leave/requests', { leave_type_id: annual, start_date: pw[9], end_date: pw[9] }, abelTk));
await refused('leave recorded by HR', call('POST', '/api/leave/requests', { employee_id: abel.id, leave_type_id: annual, start_date: pw[9], end_date: pw[9] }));
await refused('cancelling approved leave', call('POST', `/api/leave/requests/${sLeave.id}/cancel`, {}));
await refused('a new holiday', call('POST', '/api/holidays', { date: pw[9], name: 'Late holiday' }));
const hol = (await call('GET', '/api/setup')).holidays.find(h => h.date === pw[7]);
await refused('removing a holiday', call('DELETE', `/api/holidays/${hol.id}`));
r = await call('POST', '/api/attendance/exceptions/bulk', { ids: [abelDays.find(d => d.date === pw[0]).id], action: 'accept' });
check('closed month: a bulk change fails for that day', r.done === 0, r);
r = await push([['401', pw[1] + ' 08:50:00'], ['401', pw[1] + ' 17:40:00']]);
check('closed month: late punches are stored', r.saved === 2, r);
await call('POST', '/api/attendance/reprocess', { from: PM + '-01', to: pmEnd });
check('...but the closed days do not move, even when recalculated', JSON.stringify(await att(abel.id)) === before, null);
check('...and HR is told that punches arrived for a closed month', (await notes(martaTk)).filter(q => q.title === 'Punches arrived for a closed month').length === 1, null);
r = await call('POST', '/api/holidays/preload', { year: +PM.slice(0, 4) });
check('adding the year\'s holidays skips the closed month and says so', r.closed.every(h => h.date.startsWith(PM)) && !r.added.some(h => h.date.startsWith(PM)), r);

// Reopening
check('HR cannot reopen a month', (await call('POST', `/api/months/${PM}/reopen`, { reason: 'Mistake' }, martaTk)).status === 403, null);
check('reopening needs a reason', (await call('POST', `/api/months/${PM}/reopen`, {})).status === 400, null);
r = await call('POST', `/api/months/${PM}/reopen`, { reason: 'Reader record for one day was imported late' });
check('an administrator reopens the month with a reason', r.ok, r);
r = (await call('GET', '/api/audit')).list.find(e => e.action === 'reopen-month');
check('the reopening is in the audit log with the reason, and HR is told', r?.new_value?.reason === 'Reader record for one day was imported late' && (await notes(martaTk)).some(q => /was reopened/.test(q.title)), r);
x = await fetch(`${B}/api/months/${PM}/payroll.xlsx`, { headers: { authorization: 'Bearer ' + martaTk } });
check('a reopened month gives no payroll file until it is closed again', x.status === 409, x.status);
await call('POST', '/api/attendance/reprocess', { from: PM + '-01', to: pmEnd });
a = await day(abel.id, pw[1]);
check('after reopening, the late punches become attendance', a.status === 'present' && a.worked_min > 400, a);
m = (await call('GET', '/api/months', null, martaTk)).list.find(q => q.month === PM);
check('the list shows the month open again, and who reopened it', m.status === 'open' && m.reopened_by_name === 'System Administrator' && m.closed === false, m);
r = await call('POST', `/api/months/${PM}/close`, {}, martaTk);
const again = await call('GET', `/api/months/${PM}`, null, martaTk);
check('closing again takes the new figures', r.ok && again.rows.find(q => q.employee_no === 'H001').days_worked === row('H001').days_worked + 1 && again.rows.find(q => q.employee_no === 'H001').absent_days === row('H001').absent_days - 1, [r, again.rows?.find(q => q.employee_no === 'H001')]);
check('months are in the audit log: closed, reopened, closed', (await call('GET', '/api/audit')).list.filter(e => e.entity === 'month').map(e => e.action).reverse().join() === 'close-month,reopen-month,close-month', null);
// The answer is the saved day (its "status" is the attendance status, not the HTTP code), so look for the saved row.
r = await call('POST', '/api/attendance', { employee_id: abel.id, date: today, check_in: '08:45', note: 'Reader was down' });
check('work in the running month is not touched by the closed one', (r.id > 0 && r.manual === true) || isWork(today) === false, r);

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
