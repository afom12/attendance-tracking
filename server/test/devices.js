// Fingerprint reader checks (Phase 2): message parsing, duplicates, clock checks, late arrival of stored
// punches, health states, offline and back-online alerts.
// EVERYTHING HERE IS SIMULATED: the messages are built by this file in the shape Hikvision documents for
// "HTTP Listening" (multipart with a JSON part). No real reader is involved. A pass here does not prove
// that Trade Ethiopia's actual reader sends this shape; that needs a test on the reader itself.
// Run through the test runner: node --env-file=.env test/run.js devices.js
const B = process.env.BASE || 'http://localhost:4100';
let token = '', failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, path, body, tk = token) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const { parseHik, parseDeviceTime, checkTime, stateOf, deviceAlerts } = await import('../src/devices.js');
const { pool, q, q1, getSettings } = await import('../src/db.js');

const pad = n => String(n).padStart(2, '0');
const eat = (d = new Date()) => new Date(d.getTime() + 3 * 36e5);
const today = eat().toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const wd = s => new Date(s).getUTCDay();
const lastWorkday = (from = today) => { let d = addDays(from, -1); while (wd(d) === 0 || wd(d) === 6) d = addDays(d, -1); return d; };
const iso = (date, hhmm) => `${date}T${hhmm}:00+03:00`;
const event = (who, dateTime, extra = {}) => ({ ipAddress: '192.168.1.64', portNo: 80, protocol: 'HTTP', channelID: 1, dateTime, activePostCount: 1,
  eventType: 'AccessControllerEvent', eventState: 'active', eventDescription: 'Access Controller Event',
  AccessControllerEvent: { deviceName: 'Access Controller', majorEventType: 5, subEventType: 38, cardReaderNo: 1, ...(who == null ? {} : { employeeNoString: String(who) }), serialNo: 1234, userType: 'normal', ...extra } });
const multipart = (json, picture = 'ÿØ{not json}ÿ}{') => ({ type: 'multipart/form-data; boundary=MIME_boundary', body:
  `--MIME_boundary\r\nContent-Disposition: form-data; name="event_log"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(json)}\r\n` +
  `--MIME_boundary\r\nContent-Disposition: form-data; name="Picture"; filename="Picture.jpg"\r\nContent-Type: image/jpeg\r\n\r\n${picture}\r\n--MIME_boundary--\r\n` });

// ---------- Reading a message (no server needed) ----------
const t0 = iso('2026-11-12', '08:41');
let m = multipart(event(201, t0)), p = parseHik(m.body, m.type);
check('multipart message with a JSON part and a picture = a punch', p.type === 'punch' && p.who === '201' && p.at.toISOString() === '2026-11-12T05:41:00.000Z' && p.sub === 38, p);
check('the picture is not kept in the stored sample', !p.sample.includes('not json') && p.sample.includes('employeeNoString'), p.sample);
p = parseHik(JSON.stringify(event(202, t0)), 'application/json');
check('plain JSON message = a punch', p.type === 'punch' && p.who === '202', p);
p = parseHik(`<?xml version="1.0"?><EventNotificationAlert><dateTime>${t0}</dateTime><eventType>AccessControllerEvent</eventType><AccessControllerEvent><employeeNoString>203</employeeNoString></AccessControllerEvent></EventNotificationAlert>`, 'application/xml');
check('XML message = a punch', p.type === 'punch' && p.who === '203' && p.at.toISOString() === '2026-11-12T05:41:00.000Z', p);
p = parseHik(JSON.stringify(event(204, '2026-11-12T08:41:00')));
check('a time with no zone is read as East Africa Time, wherever the server runs', p.type === 'punch' && p.at.toISOString() === '2026-11-12T05:41:00.000Z', p.at);
check('a time in UTC ("Z") is read exactly', parseDeviceTime('2026-11-12T05:41:00Z').toISOString() === '2026-11-12T05:41:00.000Z', null);
const numeric = event(null, t0, { employeeNo: 205 });
p = parseHik(JSON.stringify(numeric));
check('an employee number sent as a number is accepted', p.type === 'punch' && p.who === '205', p);
p = parseHik(JSON.stringify(event(null, t0, { subEventType: 21 })));
check('a door event with no employee = a sign of life, not a punch', p.type === 'heartbeat', p);
p = parseHik(JSON.stringify({ dateTime: t0, eventType: 'heartBeat', eventState: 'active' }));
check('a heartbeat = a sign of life', p.type === 'heartbeat' && p.eventType === 'heartBeat', p);
check('an empty request = a sign of life', parseHik('', '').type === 'heartbeat' && parseHik({}, '').type === 'heartbeat', null);
p = parseHik('hello this is not an event');
check('something else entirely = not understood', p.type === 'unreadable', p);
p = parseHik(JSON.stringify(event(206, 'yesterday-ish')));
check('an employee number with no readable time = not understood, never a guessed time', p.type === 'unreadable' && /date and time/.test(p.why), p);
p = parseHik(JSON.stringify(event('   ', t0)));
check('a blank employee number is not a punch', p.type === 'heartbeat', p);

const S = { device_clock_tolerance_min: '5', device_max_age_days: '90', device_alert_min: '30' };
const now = Date.parse('2026-11-12T06:00:00Z');   // 09:00 EAT, a Thursday
check('clock check: on time is fine', checkTime(new Date(now - 60000), S, now) === null, null);
check('clock check: 3 minutes ahead is tolerated', checkTime(new Date(now + 3 * 60000), S, now) === null, null);
check('clock check: 2 hours ahead is refused, with what to do', /2 hours ahead/.test(checkTime(new Date(now + 2 * 36e5), S, now)?.message) && /Set the date and time/.test(checkTime(new Date(now + 2 * 36e5), S, now).message), checkTime(new Date(now + 2 * 36e5), S, now));
check('clock check: a punch from three days ago is fine (a reader catching up)', checkTime(new Date(now - 3 * 864e5), S, now) === null, null);
check('clock check: the year 2000 is refused (the clock was reset)', checkTime(new Date('2000-01-01T08:00:00+03:00'), S, now)?.code === 'clock-old', null);
check('clock check: the age limit can be switched off', checkTime(new Date('2000-01-01T08:00:00+03:00'), { ...S, device_max_age_days: '0' }, now) === null, null);

// Health states, with the clock set by the test. Working hours 08:45-17:30 = minutes 525-1050.
const win = { start: 525, end: 1050 }, at = s => new Date(s + '+03:00');
const beat = (sync, hb) => ({ last_sync_at: at(sync), last_heartbeat_at: hb ? at(hb) : null });
check('never heard from = never', stateOf({ last_sync_at: null }, S, win, at('2026-11-12T10:00:00')) === 'never', null);
check('heard from 10 minutes ago = online', stateOf(beat('2026-11-12T09:50:00'), S, win, at('2026-11-12T10:00:00')) === 'online', null);
check('a reader with heartbeats, silent 45 minutes = offline, even at night', stateOf(beat('2026-11-12T02:00:00', '2026-11-12T02:00:00'), S, null, at('2026-11-12T02:45:00')) === 'offline', null);
check('a punch-only reader, silent at night = idle, not a false alarm', stateOf(beat('2026-11-11T17:35:00'), S, win, at('2026-11-12T02:00:00')) === 'idle', null);
check('a punch-only reader, silent on a day off = idle', stateOf(beat('2026-11-13T17:35:00'), S, null, at('2026-11-15T10:00:00')) === 'idle', null);
check('a punch-only reader, before people arrive = idle', stateOf(beat('2026-11-11T17:35:00'), S, win, at('2026-11-12T08:50:00')) === 'idle', null);
check('a punch-only reader, no punch by 09:15 on a working day = offline', stateOf(beat('2026-11-11T17:35:00'), S, win, at('2026-11-12T09:16:00')) === 'offline', null);
check('a punch-only reader that took this morning\'s punches, quiet at 11:00 = idle', stateOf(beat('2026-11-12T08:50:00'), S, win, at('2026-11-12T11:00:00')) === 'idle', null);
check('the alert can be switched off (0 minutes)', stateOf(beat('2026-11-01T08:00:00', '2026-11-01T08:00:00'), { ...S, device_alert_min: '0' }, win, at('2026-11-12T10:00:00')) === 'online', null);

// ---------- Through the server ----------
let r = await call('POST', '/api/auth/login', { username: 'admin', password: 'ChangeMe123' });
token = (await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, r.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Front Office' })).id;
const mk = (no, name, fp) => call('POST', '/api/employees', { employee_no: no, full_name: name, fingerprint_id: fp, department_id: dept, hire_date: '2024-01-01', on_probation: false });
const hana = await mk('D001', 'Hana Reader', '201'), yonas = await mk('D002', 'Yonas Late', '202');
const dev = await call('POST', '/api/devices', { name: 'Front door', serial_no: 'DS-K1T-TEST' });
const send = (msg, key = dev.api_key) => fetch(`${B}/hik/${key}`, { method: 'POST', headers: msg.type ? { 'content-type': msg.type } : {}, body: msg.body ?? msg });
const day = async (id, date) => (await call('GET', `/api/attendance?employee_id=${id}&from=${date}&to=${date}`)).list[0];
const device = async () => (await call('GET', '/api/devices')).list.find(d => d.id === dev.id);
const log = async () => (await call('GET', `/api/devices/${dev.id}/log`)).list;
const punches = async fp => (await q1('SELECT count(*)::int AS n FROM punches WHERE fingerprint_id=$1', [fp])).n;

let d = await device();
check('a new reader shows as never connected', d.state === 'never' && d.state_text === 'Never connected' && d.punches_today === 0, d);

const yday = lastWorkday();
let x = await send(multipart(event(201, iso(yday, '08:40'))));
check('the reader gets "OK" for a punch', x.status === 200 && (await x.text()) === 'OK', x.status);
let a = await day(hana.id, yday);
check('the punch became attendance', a?.status === 'present' && a.late_min === 0, a);
d = await device();
check('the reader now shows as connected, and what kind it is', d.state === 'online' && d.kind === 'hikvision' && d.last_punch_at && d.last_ip, d);
check('the last message is kept for checking, without the picture', /employeeNoString/.test(d.last_payload) && !/not json/.test(d.last_payload), d.last_payload);
check('the first connection is in the reader log', (await log()).some(l => l.code === 'first-contact'), await log());

// Duplicates and repeats
for (let i = 0; i < 3; i++) await send(multipart(event(201, iso(yday, '08:40'))));
check('the same event sent four times is stored once', await punches('201') === 1, await punches('201'));
await send(multipart(event(201, `${yday}T08:40:30+03:00`))); await send(multipart(event(201, `${yday}T08:41:10+03:00`)));
await send(multipart(event(201, iso(yday, '17:36'))));
a = await day(hana.id, yday);
const inMin = t => { const e = eat(new Date(t)); return e.getUTCHours() * 60 + e.getUTCMinutes(); };
check('finger pressed three times in a minute: first is the check-in, last of the day the check-out', inMin(a.check_in) === 520 && inMin(a.check_out) === 1056, [a.check_in, a.check_out]);
x = await fetch(`${B}/api/devices/push`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: [{ fingerprint_id: '201', time: `${yday} 08:40:00` }, { fingerprint_id: '202', time: `${yday} 09:20:00` }, { fingerprint_id: '202' }] }) });
r = await x.json();
check('a batch says what happened to each punch: saved, repeated, unreadable', r.received === 3 && r.saved === 1 && r.duplicates === 1 && r.invalid === 1 && r.refused === 0, r);

// A reader whose clock is wrong
const ahead = new Date(Date.now() + 2 * 36e5).toISOString();
x = await send(multipart(event(202, ahead)));
check('a punch from two hours in the future still gets "OK" (so the reader does not send it for ever)', x.status === 200, x.status);
check('...but it is not stored', await punches('202') === 1, await punches('202'));
let l = (await log()).find(e => e.code === 'clock-ahead');
check('...and the log says the clock is ahead, with the punch kept in the detail', l?.level === 'error' && /ahead/.test(l.message) && l.detail?.fingerprint_id === '202' && l.detail.time === ahead, l);
d = await device();
check('the reader card shows the problem', /clock is .* ahead/.test(d.last_error) && d.errors_day === 1, d.last_error);
x = await send(multipart(event(202, new Date(Date.now() + 2 * 60000).toISOString())));
check('a clock two minutes fast is tolerated', await punches('202') === 2, await punches('202'));
await send(multipart(event(202, '2000-01-01T00:03:00+03:00')));
check('a punch dated in the year 2000 is refused and logged', await punches('202') === 2 && (await log()).some(e => e.code === 'clock-old' && e.detail?.fingerprint_id === '202'), await punches('202'));

// A reader that was cut off and sends its stored punches later
const earlier = lastWorkday(yday);
await call('POST', '/api/attendance/reprocess', { from: earlier, to: today });
a = await day(yonas.id, earlier);
check('before the stored punches arrive, the day is an absence', a?.status === 'absent', a);
await send(multipart(event(202, iso(earlier, '08:44')))); await send(multipart(event(202, iso(earlier, '17:31'))));
a = await day(yonas.id, earlier);
check('punches arriving days late turn the absence into a worked day', a?.status === 'present' && a.worked_min > 400, a);

// Unknown people and unreadable messages
await send(multipart(event(999, iso(yday, '08:30'))));
d = await device();
check('a fingerprint ID nobody has is counted on the reader, and logged', d.unknown_ids === 1 && (await log()).some(e => e.code === 'unknown-id'), d.unknown_ids);
x = await send({ body: 'EVENT 201 08:40 ???', type: 'text/plain' });
d = await device();
check('a message that is not understood: "OK", logged, and kept for checking', x.status === 200 && (await log()).some(e => e.code === 'unreadable') && d.last_payload === 'EVENT 201 08:40 ???', d.last_payload);
for (let i = 0; i < 3; i++) await send({ body: 'still nonsense ' + i, type: 'text/plain' });
check('the same quiet problem is logged once, not once per message', (await log()).filter(e => e.code === 'unreadable').length === 1, (await log()).filter(e => e.code === 'unreadable').length);
x = await send(multipart(event(201, iso(yday, '12:00'))), 'wrong-key');
check('a wrong reader key = 401 with a plain message', x.status === 401 && (await x.text()) === 'UNKNOWN DEVICE', x.status);
x = await send(JSON.stringify({ eventType: 'heartBeat', dateTime: new Date().toISOString() }));
check('a heartbeat gets "OK" and stores nothing', x.status === 200 && await punches('201') === 4, await punches('201'));

// ZKTeco push: same checks on the other protocol
const zk = await call('POST', '/api/devices', { name: 'Back door', serial_no: 'ZK77' });
const zt = d2 => `${d2.toISOString().slice(0, 10)} ${d2.toISOString().slice(11, 19)}`;
x = await fetch(`${B}/iclock/cdata?SN=ZK77&table=ATTLOG&Stamp=1`, { method: 'POST', body: `201\t${yday} 13:05:00\t0\t1\n202\t${zt(eat(new Date(Date.now() + 3 * 36e5)))}\t0\t1\n` });
check('ZKTeco batch: answered with the count it sent', (await x.text()) === 'OK: 2', x.status);
r = (await call('GET', `/api/devices/${zk.id}/log`)).list;
check('ZKTeco batch: the punch from the future is refused and logged', r.some(e => e.code === 'clock-ahead') && await punches('202') === 4, r.map(e => e.code));
await fetch(`${B}/iclock/getrequest?SN=ZK77`);
r = (await call('GET', '/api/devices')).list.find(e => e.id === zk.id);
check('ZKTeco polling counts as a sign of life', r.kind === 'zkteco' && r.last_heartbeat_at && r.state === 'online', r);

// ---------- Offline and back online ----------
const s = await getSettings();
const notes = async () => (await call('GET', '/api/notifications')).list;
await deviceAlerts(s);
check('while readers are talking, nobody is alerted', !(await notes()).some(n => /reader/.test(n.title)), (await notes()).map(n => n.title));
// The ZKTeco reader (it polls, so silence is a fault at any hour) goes quiet for 45 minutes.
await q("UPDATE devices SET last_sync_at = now() - interval '45 minutes', last_heartbeat_at = now() - interval '45 minutes' WHERE id=$1", [zk.id]);
await deviceAlerts(s); await deviceAlerts(s);
let n = (await notes()).filter(e => e.title === 'A fingerprint reader is not connected');
check('HR is told once that the reader is not connected, and what to do', n.length === 1 && /Back door/.test(n[0].body) && /check in by phone/.test(n[0].body) && n[0].link === '/settings?tab=Devices', n);
r = (await call('GET', '/api/devices')).list.find(e => e.id === zk.id);
check('the reader shows as not connected, with the reason', r.state === 'offline' && r.online === false && /Nothing has been heard/.test(r.last_error), r);
r = await call('GET', '/api/dashboard/team');
check('the dashboard shows it offline too', r.devices.find(e => e.id === zk.id)?.online === false && r.devices.find(e => e.id === dev.id)?.online === true, r.devices);
await fetch(`${B}/iclock/getrequest?SN=ZK77`);
r = (await call('GET', '/api/devices')).list.find(e => e.id === zk.id);
n = (await notes()).filter(e => e.title === 'A fingerprint reader is connected again');
check('when it speaks again it is online, and HR is told once', r.state === 'online' && n.length === 1 && /45 minutes|46 minutes/.test(n[0].body), [r.state, n]);
r = (await call('GET', `/api/devices/${zk.id}/log`)).list.map(e => e.code);
check('the outage is in the reader log from start to end', r.includes('offline') && r.includes('online'), r);
// A second outage is a new event and is reported again.
await q("UPDATE devices SET last_sync_at = now() - interval '2 hours', last_heartbeat_at = now() - interval '2 hours' WHERE id=$1", [zk.id]);
await deviceAlerts(s);
check('a second outage is reported again', (await notes()).filter(e => e.title === 'A fingerprint reader is not connected').length === 2, null);

// Roles, and tidying up
const emp = await call('POST', '/api/employees', { employee_no: 'D009', full_name: 'Plain Employee', department_id: dept, on_probation: false });
const empTk = (await call('POST', '/api/auth/change-password', { current: emp.temp_password, next: emp.temp_password + '-own' }, (await call('POST', '/api/auth/login', { username: 'D009', password: emp.temp_password })).token)).token;
check('an employee cannot read reader health or logs', (await call('GET', '/api/devices', null, empTk)).status === 403 && (await call('GET', `/api/devices/${dev.id}/log`, null, empTk)).status === 403, null);
await q("INSERT INTO device_log (device_id, at, level, code, message) VALUES ($1, now() - interval '61 days', 'info', 'old', 'old line')", [dev.id]);
await deviceAlerts(s);
check('log lines older than 60 days are removed', !(await log()).some(e => e.code === 'old'), null);
const before = await punches('201');
await call('DELETE', `/api/devices/${dev.id}`);
check('removing a reader keeps its punches and removes its log', await punches('201') === before && (await q1('SELECT count(*)::int AS n FROM device_log WHERE device_id=$1', [dev.id])).n === 0, null);

await pool.end();
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
console.log('Reminder: these are simulated reader messages. The real reader has not been tested.');
process.exit(failed ? 1 : 0);
