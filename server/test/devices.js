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
check('a reader with heartbeats (or the office relay), silent 45 minutes during working hours = offline', stateOf(beat('2026-11-12T10:00:00', '2026-11-12T10:00:00'), S, win, at('2026-11-12T10:45:00')) === 'offline', null);
check('a reader with heartbeats, silent at night (relay computer switched off) = idle, not a false alarm', stateOf(beat('2026-11-11T17:36:00', '2026-11-11T17:36:00'), S, win, at('2026-11-12T00:48:00')) === 'idle', null);
check('a reader with heartbeats, silent on a day off = idle', stateOf(beat('2026-11-14T12:00:00', '2026-11-14T12:00:00'), S, null, at('2026-11-15T10:00:00')) === 'idle', null);
check('a reader with heartbeats, still silent when the working day starts = offline', stateOf(beat('2026-11-11T17:36:00', '2026-11-11T17:36:00'), S, win, at('2026-11-12T08:45:00')) === 'offline', null);
check('a reader with heartbeats, silent in the hour after the working day = still offline', stateOf(beat('2026-11-12T17:00:00', '2026-11-12T17:00:00'), S, win, at('2026-11-12T18:00:00')) === 'offline', null);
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
// The checks below use the real clock. A reader that sends signs of life is reported only during working hours,
// so the test database gets a shift that covers the whole day, every day: the result is then the same at any hour.
const allDay = (await q1("INSERT INTO shifts (name) VALUES ('Test all day') RETURNING id")).id;
for (let w = 0; w < 7; w++) await q('INSERT INTO shift_days (shift_id, weekday, start_min, end_min) VALUES ($1, $2, 0, 1439)', [allDay, w]);
await q("DELETE FROM holidays WHERE date = (now() AT TIME ZONE 'Africa/Addis_Ababa')::date");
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

await q('DELETE FROM shifts WHERE id=$1', [allDay]);

// ---------- Local network check ----------
// The address rule and the knock itself use real sockets on this machine; the reader's answers over time are
// simulated by handing checkReaders a stand-in for the knock, with the clock set by the test.
const { localIp, probe, checkReaders, UNREACHABLE_GRACE_MIN } = await import('../src/devices.js');
check('office addresses are accepted', localIp(' 192.168.100.44 ') === '192.168.100.44' && localIp('10.0.0.5') === '10.0.0.5' && localIp('172.20.1.1') === '172.20.1.1', null);
check('internet, loopback, broadcast and nonsense addresses are refused',
  ['8.8.8.8', '127.0.0.1', '192.168.1.255', '192.168.1.0', '172.32.0.1', '999.1.1.1', 'reader.local', '', null].every(v => localIp(v) === null), null);
const net = await import('node:net');
const listener = net.createServer(c => c.end()); await new Promise(r => listener.listen(0, '127.0.0.1', r));
const openPort = listener.address().port;
check('a machine that answers is reachable', await probe('127.0.0.1', openPort), null);
listener.close(); await new Promise(r => setTimeout(r, 50));
check('a machine that refuses is still switched on, so reachable', await probe('127.0.0.1', openPort), null);
check('a machine that does not answer in time is not reachable', !(await probe('192.0.2.1', 80, 500)), null);

const plain = await call('POST', '/api/employees', { employee_no: 'D010', full_name: 'Another Employee', department_id: dept, on_probation: false });
const plainTk = (await call('POST', '/api/auth/change-password', { current: plain.temp_password, next: plain.temp_password + '-own' }, (await call('POST', '/api/auth/login', { username: 'D010', password: plain.temp_password })).token)).token;
const side = await call('POST', '/api/devices', { name: 'Side door', serial_no: 'DS-SIDE' });
const sideCard = async () => (await call('GET', '/api/devices')).list.find(e => e.id === side.id);
const sideLog = async () => (await call('GET', `/api/devices/${side.id}/log`)).list.map(e => e.code);
x = await call('PUT', `/api/devices/${side.id}/local-ip`, { local_ip: '8.8.8.8' });
check('an address outside the office is refused with what to enter', x.status === 400 && /192\.168\.100\.44/.test(x.error), x);
check('an employee cannot set a reader address or run a check', (await call('PUT', `/api/devices/${side.id}/local-ip`, { local_ip: '10.0.0.9' }, plainTk)).status === 403 && (await call('POST', `/api/devices/${side.id}/check`, null, plainTk)).status === 403, null);
check('"Check now" without an address says what to do', (await call('POST', `/api/devices/${side.id}/check`)).status === 400, null);
x = await call('PUT', `/api/devices/${side.id}/local-ip`, { local_ip: '192.168.255.254' });
r = await sideCard();
check('saving an address checks it at once', x.reachable === false && r.local_ip === '192.168.255.254' && r.reachable === false && r.reach_checked_at, [x, r]);
check('one missed answer is not reported as an outage', !r.unreachable && r.state === 'never' && !(await notes()).some(n => /cannot be reached/.test(n.title)), r);
check('the address change is audited', !!(await q1("SELECT 1 FROM audit_log WHERE entity='device' AND entity_id=$1 AND new_value->>'local_ip' = '192.168.255.254'", [side.id])), null);

const t = ms => new Date(Date.now() + ms), MIN = 60000;
const knock = ok => ({ probeFn: async ip => ip === '192.168.255.254' ? ok : true });
await checkReaders({ ...knock(false), now: t((UNREACHABLE_GRACE_MIN + 1) * MIN) });
n = (await notes()).filter(e => e.title === 'A fingerprint reader cannot be reached');
check(`unreachable for more than ${UNREACHABLE_GRACE_MIN} minutes: HR is told once, with what to check`, n.length === 1 && /Side door/.test(n[0].body) && /network cable/.test(n[0].body), n);
r = await sideCard();
check('the card shows "Cannot be reached" and the dashboard counts it offline', r.state === 'offline' && r.state_text === 'Cannot be reached' && r.online === false, r);
await checkReaders({ ...knock(false), now: t((UNREACHABLE_GRACE_MIN + 2) * MIN) });
check('the same outage is not reported twice', (await notes()).filter(e => e.title === 'A fingerprint reader cannot be reached').length === 1, null);
await checkReaders({ ...knock(true), now: t((UNREACHABLE_GRACE_MIN + 8) * MIN) });
n = (await notes()).filter(e => e.title === 'A fingerprint reader is back on the office network');
r = await sideCard();
check('when it answers again HR is told, and the card is no longer offline', n.length === 1 && r.reachable === true && !r.unreachable && r.state === 'never', [n, r]);
check('the outage is in the reader log from start to end', (await sideLog()).includes('local-down') && (await sideLog()).includes('local-back'), await sideLog());
await checkReaders({ ...knock(false), now: t(20 * MIN) });
await checkReaders({ ...knock(true), now: t(21 * MIN) });
check('a one-minute blip tells nobody', (await notes()).filter(e => /cannot be reached|back on the office/.test(e.title)).length === 2, null);
await call('PUT', `/api/devices/${side.id}/local-ip`, { local_ip: '' });
r = await sideCard();
check('clearing the address switches the check off', r.local_ip === null && r.reachable === null && !(await checkReaders(knock(false))).some(e => e.id === side.id), r);
await call('DELETE', `/api/devices/${side.id}`);

// ---------- Fetching punches from the reader (simulated Hikvision ISAPI) ----------
// A stand-in reader on this machine: Digest login, event search answered in pages of 30, the way Hikvision
// documents /ISAPI/AccessControl/AcsEvent. The real reader has NOT been tested.
const { sealSecret, openSecret, pullReader, PULL_OVERLAP_MIN } = await import('../src/devices.js');
const http = await import('node:http'), cryptoT = await import('node:crypto');
const sealed = sealSecret('Reader-Pass-1');
check('the reader password is stored encrypted and can be read back', !sealed.includes('Reader-Pass-1') && openSecret(sealed) === 'Reader-Pass-1', null);
check('a damaged stored password reads as nothing, never as garbage', openSecret(sealed.slice(0, -2) + 'xx') === null && openSecret(null) === null, null);

const md5T = s => cryptoT.createHash('md5').update(s).digest('hex');
const REALM = 'IP Camera(TEST)', NONCE = 'abc123nonce', READER_PASS = 'Reader-Pass-1';
const minsAgo = m => new Date(Date.now() - m * 60000);
const evAt = m => eat(minsAgo(m)).toISOString().slice(0, 19) + '+03:00';
const events = [];
for (let i = 0; i < 40; i++) events.push({ major: 5, minor: 38, time: evAt(300 - i * 5), employeeNoString: i % 2 ? '201' : '202' });
for (let i = 0; i < 5; i++) events.push({ major: 5, minor: 21, time: evAt(100 + i) });   // door events, no person
events.push({ major: 5, minor: 38, time: evAt(50), employeeNoString: '299' });
events.push({ major: 5, minor: 38, time: evAt(100 * 1440), employeeNoString: '201' });   // 100 days ago, older than the age limit             // nobody has this ID
const seen = [];
// People on the stand-in reader: one already linked (201), one whose name matches an employee without an ID,
// the person behind the unknown punch (299), and enough others to need two pages.
const readerUsers = [{ employeeNo: '201', name: 'Hana Reader', userType: 'normal' }, { employeeNo: '302', name: 'another  EMPLOYEE', userType: 'normal' },
  { employeeNo: '299', name: 'Mulu Newcomer', userType: 'normal' }, ...Array.from({ length: 30 }, (_, i) => ({ employeeNo: String(400 + i), name: 'Reader Person ' + i, userType: 'normal' }))];
const fakeReader = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c).on('end', () => {
    const auth = req.headers.authorization || '';
    const f = {}; for (const m of auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) f[m[1]] = m[2] ?? m[3];
    const good = /^Digest /.test(auth) && f.response === md5T(`${md5T(`${f.username}:${REALM}:${READER_PASS}`)}:${NONCE}:${f.nc}:${f.cnonce}:${f.qop}:${md5T(`${req.method}:${f.uri}`)}`);
    if (!good) {
      res.writeHead(401, { 'www-authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"`, 'content-type': 'application/xml' });
      return res.end(auth ? '<userCheck><statusValue>401</statusValue><lockStatus>unlock</lockStatus><unlockTime>0</unlockTime><retryLoginTime>4</retryLoginTime></userCheck>' : '');
    }
    if (req.url === '/ISAPI/AccessControl/UserInfo/Search?format=json') {
      const c = JSON.parse(body).UserInfoSearchCond, page = readerUsers.slice(c.searchResultPosition, c.searchResultPosition + c.maxResults);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ UserInfoSearch: { searchID: c.searchID, responseStatusStrg: c.searchResultPosition + page.length < readerUsers.length ? 'MORE' : 'OK', numOfMatches: page.length, totalMatches: readerUsers.length, UserInfo: page } }));
    }
    if (req.url !== '/ISAPI/AccessControl/AcsEvent?format=json') { res.writeHead(404); return res.end('not here'); }
    const c = JSON.parse(body).AcsEventCond; seen.push(c);
    const inRange = events.filter(e => Date.parse(e.time) >= Date.parse(c.startTime) && Date.parse(e.time) <= Date.parse(c.endTime));
    const page = inRange.slice(c.searchResultPosition, c.searchResultPosition + c.maxResults);
    const more = c.searchResultPosition + page.length < inRange.length;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ AcsEvent: { searchID: c.searchID, totalMatches: inRange.length, responseStatusStrg: more ? 'MORE' : inRange.length ? 'OK' : 'NO MATCH', numOfMatches: page.length, InfoList: page } }));
  });
});
await new Promise(done => fakeReader.listen(0, '127.0.0.1', done));
const readerBase = `http://127.0.0.1:${fakeReader.address().port}`;

const pd = await call('POST', '/api/devices', { name: 'Pull door', serial_no: 'DS-PULL' });
x = await call('PUT', `/api/devices/${pd.id}/pull`, { user: 'admin', password: READER_PASS });
check('fetching needs the reader address first', x.status === 400 && /address/.test(x.error), x);
await q("UPDATE devices SET local_ip = '192.168.255.253' WHERE id=$1", [pd.id]);
check('an employee cannot set a reader login or fetch', (await call('PUT', `/api/devices/${pd.id}/pull`, { password: 'x' }, plainTk)).status === 403 && (await call('POST', `/api/devices/${pd.id}/pull`, {}, plainTk)).status === 403, null);
x = await call('PUT', `/api/devices/${pd.id}/pull`, { user: 'admin', password: READER_PASS, enabled: false });
r = (await call('GET', '/api/devices')).list.find(e => e.id === pd.id);
check('the login is saved; the screen learns only that a password exists', x.ok && r.pull_password_saved === true && r.pull_user === 'admin' && !('pull_secret' in r) && !JSON.stringify(r).includes(READER_PASS), r);
check('the password is not written to the audit log', !(await q1("SELECT 1 FROM audit_log WHERE entity='device' AND (new_value::text LIKE '%Reader-Pass%' OR old_value::text LIKE '%Reader-Pass%')")), null);
check('a date in the future is refused', (await call('POST', `/api/devices/${pd.id}/pull`, { from: addDays(today, 2) })).status === 400, null);

const row = () => q1('SELECT * FROM devices WHERE id=$1', [pd.id]);
const before201 = await punches('201'), before202 = await punches('202');
let pr = await pullReader(await row(), { base: readerBase, from: minsAgo(400) });
check('a fetch logs in, reads every page, and stores each punch', pr.ok && pr.saved === 41 && pr.unknown === 1 && seen.length === 2 && await punches('201') === before201 + 20 && await punches('202') === before202 + 20, [pr, seen.length]);
check('one search ID across the pages, positions 0 then 30, East Africa Time asked for', seen[0].searchID === seen[1]?.searchID && seen[1].searchResultPosition === 30 && /\+03:00$/.test(seen[0].startTime) && seen[0].major === 5, seen);
r = (await call('GET', '/api/devices')).list.find(e => e.id === pd.id);
check('the card shows when it last fetched and how many were new; the reader counts as connected', r.last_pull_ok_at && r.last_pull_saved === 41 && !r.last_pull_error && r.state === 'online' && r.kind === 'hikvision', r);
const pf = new Date((await row()).pull_from);
check(`the next fetch starts ${PULL_OVERLAP_MIN} minutes before this one ended, to catch late events`, Math.abs(Date.now() - PULL_OVERLAP_MIN * 60000 - pf) < 60000, pf);
pr = await pullReader(await row(), { base: readerBase, from: minsAgo(400) });
check('fetching the same time again stores nothing twice', pr.ok && pr.saved === 0 && pr.duplicates === 41, pr);
seen.length = 0;
pr = await pullReader(await row(), { base: readerBase, from: minsAgo(101 * 1440) });
check('a start date HR chose on purpose brings in punches older than the age limit', pr.ok && pr.saved === 1 && pr.refused === 0, pr);
check('a long fetch asks one day at a time', seen.length >= 101 && seen.every(c => Date.parse(c.endTime) - Date.parse(c.startTime) <= 864e5), seen.length);
const late = await pullReader({ ...(await row()), pull_from: minsAgo(101 * 1440) }, { base: readerBase });
check('an automatic fetch still refuses punches older than the limit (a reset reader clock)', late.ok && late.refused === 1 && late.saved === 0, late);

// A punch on the exact second where one day's search ends and the next begins is returned by both searches.
const edgeFrom = new Date(Math.floor((Date.now() - 2.5 * 864e5) / 1000) * 1000), edgeAt = new Date(edgeFrom.getTime() + 864e5);
events.push({ major: 5, minor: 38, time: eat(edgeAt).toISOString().slice(0, 19) + '+03:00', employeeNoString: '201' });
const distinct = events.filter(e => e.employeeNoString && Date.parse(e.time) >= edgeFrom.getTime()).length;
pr = await pullReader(await row(), { base: readerBase, from: edgeFrom });
events.pop();
check('a punch on the second between two days of searching is stored and counted once', pr.ok && pr.saved === 1 && pr.received === distinct && pr.refused === 0, [pr, distinct]);
await q('UPDATE devices SET pull_secret=$2, pull_enabled=true WHERE id=$1', [pd.id, sealSecret('wrong-password')]);
pr = await pullReader(await row(), { base: readerBase });
r = await row();
check('a wrong password: says so, with the tries left, and pauses automatic fetching (so the reader does not lock)', !pr.ok && pr.stopped && /refused the username or password \(4 tries left/.test(pr.error) && r.pull_enabled === false && r.last_pull_error === pr.error, [pr, r.pull_enabled]);
check('...and it is in the reader log as an error', (await call('GET', `/api/devices/${pd.id}/log`)).list.some(e => e.code === 'pull-failed' && e.level === 'error'), null);
await q('UPDATE devices SET pull_secret=$2, pull_enabled=true WHERE id=$1', [pd.id, sealSecret(READER_PASS)]);
const closed = net.createServer(); await new Promise(done => closed.listen(0, '127.0.0.1', done)); const closedPort = closed.address().port; closed.close();
await new Promise(done => setTimeout(done, 50));
pr = await pullReader(await row(), { base: `http://127.0.0.1:${closedPort}` });
r = await row();
check('a reader that cannot be reached: says what to check, and keeps trying', !pr.ok && !pr.stopped && /Could not reach/.test(pr.error) && r.pull_enabled === true, [pr, r.pull_enabled]);
pr = await pullReader(await row(), { base: readerBase + '/nothing' });
check('an answer that is not an event search: explained, not a crash', !pr.ok && /does not understand/.test(pr.error), pr);
pr = await pullReader(await row(), { base: readerBase, from: minsAgo(400) });
check('when it works again, the error clears and the log says so', pr.ok && !(await row()).last_pull_error && (await call('GET', `/api/devices/${pd.id}/log`)).list.some(e => e.code === 'pull-ok'), pr);
// People on the reader, added through the API (the reader is reached at its saved address, so point it at the stand-in).
const { readerPeople } = await import('../src/devices.js');
let people = await readerPeople(await row(), { base: readerBase });
check('the people on the reader are read across pages', people.length === 33 && people[0].fingerprint_id === '201' && people[2].name === 'Mulu Newcomer', people.length);
check('an address may carry a web port', localIp('192.168.100.44:8080') === '192.168.100.44:8080' && localIp('192.168.100.44:80') === '192.168.100.44' && localIp('192.168.100.44:70000') === null, null);
// Loopback is refused by the API, so the stand-in's address is written straight into the database.
await q('UPDATE devices SET local_ip = $2 WHERE id=$1', [pd.id, `127.0.0.1:${fakeReader.address().port}`]);
x = await call('GET', `/api/devices/${pd.id}/people`, null, plainTk);
check('an employee cannot list or add the reader people', x.status === 403 && (await call('POST', `/api/devices/${pd.id}/people`, { create: ['400'] }, plainTk)).status === 403, x.status);
check('adding nobody is refused', (await call('POST', `/api/devices/${pd.id}/people`, {})).status === 400, null);
people = (await call('GET', `/api/devices/${pd.id}/people`)).list;
const st = fp => people.find(p => p.fingerprint_id === fp);
check('each person is marked: already linked, same name found, or new', st('201').status === 'linked' && st('201').employee_id === hana.id && st('302').status === 'match' && st('302').employee_id === plain.id && st('299').status === 'new' && st('400').status === 'new', [st('201'), st('302'), st('299')]);
x = await call('POST', `/api/devices/${pd.id}/people`, { link: ['302', '201'], create: ['299', '400', '401'], department_id: dept });
check('chosen people are added and linked; an already linked person is left alone', x.linked?.length === 1 && x.created?.length === 3 && x.created.every(c => c.temp_password), x);
const mulu = await q1("SELECT * FROM employees WHERE fingerprint_id = '299'");
check('a new person: reader number as login and fingerprint ID, reader name, chosen department, not on probation', mulu?.employee_no === '299' && mulu.full_name === 'Mulu Newcomer' && mulu.department_id === dept && mulu.employment_status === 'permanent', mulu);
check('the punch stored earlier for that number now belongs to the new person', (await q1("SELECT count(*)::int AS n FROM punches WHERE fingerprint_id = '299' AND employee_id = $1", [mulu.id])).n === 1, null);
check('the matched employee got the reader number', (await q1('SELECT fingerprint_id FROM employees WHERE id=$1', [plain.id])).fingerprint_id === '302', null);
people = (await call('GET', `/api/devices/${pd.id}/people`)).list;
check('afterwards they show as linked, and the others are still new', ['302', '299', '400', '401'].every(fp => st(fp).status === 'linked') && st('402').status === 'new', null);
x = await call('POST', `/api/devices/${pd.id}/people`, { create: ['299'] });
check('adding someone twice does nothing', x.status === 400 || (x.created?.length === 0), x);
fakeReader.close();
await call('DELETE', `/api/devices/${pd.id}`);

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
