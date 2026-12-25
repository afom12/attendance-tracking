// System health: the relay's reports (stored, kept during an outage, no passwords or keys), who may see the page
// (IT admin and administrator; 403 for everyone else), each card's green/amber/red rule, unknown fingerprint IDs,
// and the alert to IT: sent once when a card turns red during working hours, and once when it is fixed.
// The reader is SIMULATED (a stand-in on this machine); the relay code is the real relay/relay.mjs.
// Run through the test runner: node --env-file=.env test/run.js health.js
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { q, q1 } from '../src/db.js';

const B = process.env.BASE || 'http://localhost:4100';
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, p, body, tk) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const H = await import('../src/health.js');
const { createRelay, settingsFrom, redact: relayRedact, RELAY_VERSION } = await import('../../relay/relay.mjs');

// ---------- People ----------
const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD });
const admin = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Health' }, admin)).id;
const mk = (no, name, role, fp) => call('POST', '/api/employees', { employee_no: no, full_name: name, role, department_id: dept, hire_date: '2024-01-01', on_probation: false, fingerprint_id: fp }, admin);
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp })).token)).token;
const hrE = await mk('H-HR', 'Hana HR', 'hr', '801'), itE = await mk('H-IT', 'Ivan IT', 'it_admin', '802');
const supE = await mk('H-SUP', 'Sara Supervisor', 'supervisor', '803'), empE = await mk('H-EMP', 'Eli Employee', 'employee', '804');
const mgE = await mk('H-MG', 'Mulu Management', 'management', '805');
const hr = await own('H-HR', hrE.temp_password), it = await own('H-IT', itE.temp_password), sup = await own('H-SUP', supE.temp_password);
const emp = await own('H-EMP', empE.temp_password), mg = await own('H-MG', mgE.temp_password);
const adminId = (await call('GET', '/api/me', null, admin)).id;

// ---------- Who may see it ----------
for (const [who, tk] of [['HR', hr], ['supervisor', sup], ['employee', emp], ['management', mg]]) {
  check(`${who}: the health page is refused (403)`, (await call('GET', '/api/health', null, tk)).status === 403, null);
  check(`${who}: the timeline is refused (403)`, (await call('GET', '/api/health/events', null, tk)).status === 403, null);
}
check('no login: refused (401)', (await call('GET', '/api/health')).status === 401, null);
for (const [who, tk] of [['IT admin', it], ['administrator', admin]]) {
  const r = await call('GET', '/api/health', null, tk);
  check(`${who}: sees the health page with six cards`, r.status === 200 && r.cards?.length === 6 && typeof r.summary === 'string', r);
}
const hrCounts = await call('GET', '/api/counts', null, hr), itCounts = await call('GET', '/api/counts', null, it);
check('menu dot: IT admin gets a health count, HR does not', typeof itCounts.health === 'number' && !('health' in hrCounts), { hrCounts, itCounts });

// ---------- Reports from the relay ----------
const dev = await call('POST', '/api/devices', { name: 'Health door', serial_no: 'DS-HEALTH' }, admin);
const report = (body, key = dev.api_key) => fetch(`${B}/api/devices/report`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': key }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
check('a report with a wrong key is refused (401)', (await report({ reports: [] }, 'wrong-key')).status === 401, null);
const id = () => crypto.randomUUID();
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const base = { version: RELAY_VERSION, host: 'OFFICE-PC', started_at: ago(30), reader_url: 'http://192.168.100.44', reader_ok: true, reader_ok_at: ago(0), cloud_ok_at: ago(0), last_run: { at: ago(0), fetched: 3, sent: 1 } };
const r1 = await report({ reports: [{ ...base, id: id(), at: ago(0), log: ['[x] Relay started', `[x] READER_PASS=Reader-Secret-99 oops`, `[x] key ${dev.api_key} leaked`, '[x] url http://admin:Reader-Secret-99@192.168.100.44/'] }] });
check('a report is stored', r1.status === 200 && r1.stored === 1, r1);
const stored = await q1('SELECT * FROM relay_reports ORDER BY id DESC LIMIT 1');
check('heartbeat storage: version, computer, reader, counts kept', stored.version === RELAY_VERSION && stored.host === 'OFFICE-PC' && stored.reader_url === 'http://192.168.100.44' && stored.reader_ok === true && stored.fetched === 3 && stored.sent === 1, stored);
const logText = JSON.stringify(stored.log);
check('the server hides passwords and keys in the log lines, even if the relay missed them', !logText.includes('Reader-Secret-99') && !logText.includes(dev.api_key) && logText.includes('[hidden]'), stored.log);
const again = await report({ reports: [{ ...base, id: stored.report_id, at: ago(0) }] });
check('the same report sent twice is stored once', again.stored === 0, again);
const page = await call('GET', '/api/health', null, it);
check('the page never shows a device key or password', !JSON.stringify(page).includes(dev.api_key) && !JSON.stringify(page).includes('Reader-Secret-99') && !/pull_secret|api_key/.test(JSON.stringify(page)), null);
check('the page shows the last relay log lines as received', Array.isArray(page.log) && page.log.length === 4 && page.log[0].includes('Relay started'), page.log);
let events = (await call('GET', '/api/health/events', null, it)).list || [];
check('timeline: "relay started" with the computer name', events.some(e => e.kind === 'relay_started' && /OFFICE-PC/.test(e.message)), events);

// The reader is lost, then found; the relay restarts; the reader address changes.
await report({ reports: [{ ...base, id: id(), at: ago(0), reader_ok: false, reader_ok_at: ago(5), reader_error: 'No answer in time from the reader at http://192.168.100.44.' }] });
await report({ reports: [{ ...base, id: id(), at: ago(0), reader_ok: true }] });
await report({ reports: [{ ...base, id: id(), at: ago(0), started_at: ago(0), reader_url: 'http://192.168.100.45' }] });
events = (await call('GET', '/api/health/events', null, it)).list;
check('timeline: reader lost, with the reason in plain words', events.some(e => e.kind === 'reader_lost' && /No answer in time from the reader/.test(e.message)), events.map(e => e.message));
check('timeline: reader found again', events.some(e => e.kind === 'reader_found'), null);
check('timeline: relay restart and address change', events.filter(e => e.kind === 'relay_started').length === 2 && events.some(e => e.kind === 'address_changed' && /192\.168\.100\.45/.test(e.message)), events.map(e => e.kind));
check('timeline: filter by type', ((await call('GET', '/api/health/events?kind=reader_lost', null, it)).list || []).every(e => e.kind === 'reader_lost'), null);
check('timeline: search', ((await call('GET', '/api/health/events?q=OFFICE-PC', null, it)).list || []).length >= 2 && ((await call('GET', '/api/health/events?q=zzz-nothing', null, it)).list || []).length === 0, null);
check('timeline: newest first', events.every((e, i) => !i || new Date(events[i - 1].at) >= new Date(e.at)), null);

// Reports kept during an internet outage arrive late, together: one "cloud unreachable" line with the times.
const late = [40, 35, 30].map(m => ({ ...base, id: id(), at: ago(m) }));
const rl = await report({ reports: late });
events = (await call('GET', '/api/health/events?kind=cloud_unreachable', null, it)).list;
check('reports kept during an outage are stored, and the outage is on the timeline', rl.stored === 3 && events.length === 1 && /could not reach/.test(events[0].message) && /3 reports/.test(events[0].message), [rl, events]);

// 30 days kept
await q(`INSERT INTO relay_reports (report_id, at, version) VALUES ('old-one', now() - interval '31 days', 'x')`);
await q(`INSERT INTO health_events (at, kind, message) VALUES (now() - interval '31 days', 'relay_started', 'old line')`);
await H.checkHealth();
check('reports and timeline lines older than 30 days are removed', !(await q1(`SELECT 1 FROM relay_reports WHERE report_id = 'old-one'`)) && !(await q1(`SELECT 1 FROM health_events WHERE message = 'old line'`)), null);

// ---------- Card rules (pure: facts in, cards out) ----------
const NOW = new Date('2026-12-24T07:30:00Z');   // 10:30 in Addis Ababa
const WIN = { start: 8 * 60 + 30, end: 17 * 60 + 30 };
const at = m => new Date(NOW.getTime() - m * 60000);
const good = (over = {}) => ({
  now: NOW, win: WIN, lastReceived: at(1), pushAt: at(2), devices: [],
  latest: { at: at(1), received_at: at(1), version: H.RELAY_VERSION, host: 'OFFICE-PC', started_at: at(120), reader_url: 'http://192.168.100.44', reader_ok: true, reader_ok_at: at(1),
    reader_ip: '192.168.100.44', reader_dhcp: false, reader_clock_diff_sec: 20, queued: 0, stopping: false },
  punches: { last_received: at(2), today: 40 }, unknown: [], unprocessed: { n: 0 }, processedAt: at(3), recalc: null,
  addresses: { urls: ['http://192.168.100.44'], ips: ['192.168.100.44'] }, outage: null, ...over,
});
const card = (h, k) => h.cards.find(c => c.key === k);
let h = H.computeHealth(good());
check('all green: every card green and the line says so', h.overall === 'green' && h.cards.every(c => c.status === 'green') && /^Everything is working — last punch received 2 min ago/.test(h.summary), h.cards.map(c => [c.key, c.status, c.headline]));
check('every card has "what this means" and "what to do"', h.cards.every(c => c.means && c.todo && c.title), null);

h = H.computeHealth(good({ lastReceived: at(11), pushAt: at(11), latest: { ...good().latest, at: at(11), received_at: at(11) } }));
check('relay: no report for 11 min in working hours = red, and the top line names the time', card(h, 'relay').status === 'red' && /^Punches are NOT arriving: the office computer has not reported since 10:19/.test(h.summary), [card(h, 'relay'), h.summary]);
check('relay red: "what to do" says check it is on', /off, asleep, or the relay isn't running/.test(card(h, 'relay').todo), card(h, 'relay').todo);
check('relay red: the reader card cannot tell (grey), the cloud card is amber', card(h, 'reader').status === 'grey' && card(h, 'cloud').status === 'amber', [card(h, 'reader').status, card(h, 'cloud').status]);
h = H.computeHealth(good({ lastReceived: at(9), pushAt: at(9), latest: { ...good().latest, at: at(9), received_at: at(9) } }));
check('relay: 9 minutes = still green', card(h, 'relay').status === 'green', card(h, 'relay'));
h = H.computeHealth(good({ now: new Date('2026-12-24T18:30:00Z'), lastReceived: at(0), pushAt: at(0) }));
check('relay: silent at night = grey (normal), not red', card(h, 'relay').status === 'grey' && h.overall !== 'red' && /Outside working hours/.test(h.summary), [card(h, 'relay'), h.summary]);
h = H.computeHealth(good({ win: null, lastReceived: at(60), pushAt: at(60) }));
check('relay: silent on a day off = grey', card(h, 'relay').status === 'grey', card(h, 'relay'));
h = H.computeHealth(good({ lastReceived: null, pushAt: null, latest: null }));
check('relay: never reported, in working hours = red', card(h, 'relay').status === 'red', card(h, 'relay'));

h = H.computeHealth(good({ latest: { ...good().latest, reader_ok: false, reader_ok_at: at(5), reader_error: 'No answer in time from the reader at http://192.168.100.44.' } }));
check('reader: unreachable for 5 min in working hours = red, with the address and where to look', card(h, 'reader').status === 'red'
  && /can't reach the reader at http:\/\/192\.168\.100\.44/.test(card(h, 'reader').todo) && /Menu → Communication → Network/.test(card(h, 'reader').todo), card(h, 'reader'));
check('reader red: the top line says the relay cannot reach the reader', /^Punches are NOT arriving: the relay can't reach the fingerprint reader/.test(h.summary), h.summary);
h = H.computeHealth(good({ latest: { ...good().latest, reader_ok: false, reader_ok_at: at(1) } }));
check('reader: a one-minute blip = amber, not red', card(h, 'reader').status === 'amber', card(h, 'reader'));
h = H.computeHealth(good({ latest: { ...good().latest, reader_ok: false, reader_ok_at: at(60) }, now: new Date('2026-12-24T03:00:00Z'), lastReceived: new Date('2026-12-24T02:59:00Z') }));
check('reader: unreachable before working hours = amber', card(h, 'reader').status === 'amber', card(h, 'reader'));

h = H.computeHealth(good({ outage: { at: at(30), message: 'The office computer could not reach the attendance system online from 09:50 to 10:00' } }));
check('cloud: green, and the last outage is listed', card(h, 'cloud').status === 'green' && card(h, 'cloud').facts.some(([k, v]) => k === 'Last internet outage' && /09:50/.test(v)), card(h, 'cloud'));

h = H.computeHealth(good({ unknown: [{ fingerprint_id: '77', punches: 3, last_at: at(10) }, { fingerprint_id: '78', punches: 1, last_at: at(20) }] }));
check('punches: unknown IDs = amber, with the IDs, counts and where to link them', card(h, 'punches').status === 'amber' && /77 \(3\), 78 \(1\)/.test(card(h, 'punches').headline)
  && /Employees → Fingerprint ID/.test(card(h, 'punches').todo) && card(h, 'punches').unknown.length === 2, card(h, 'punches'));
h = H.computeHealth(good({ punches: { last_received: at(1000), today: 0 } }));
check('punches: none 2 hours into the day while the relay and reader answer = red', card(h, 'punches').status === 'red' && /no punch today/.test(h.summary), [card(h, 'punches'), h.summary]);
h = H.computeHealth(good({ now: new Date('2026-12-24T06:00:00Z'), lastReceived: new Date('2026-12-24T05:59:00Z'), punches: { last_received: at(1000), today: 0 } }));
check('punches: none at 09:00 (half an hour into the day) = not red', card(h, 'punches').status !== 'red', card(h, 'punches'));

h = H.computeHealth(good({ unprocessed: { n: 2, oldest: at(15) } }));
check('processing: punches not turned into attendance = red', card(h, 'processing').status === 'red' && /2 punches received but not turned into attendance/.test(card(h, 'processing').headline), card(h, 'processing'));
h = H.computeHealth(good({ processedAt: at(45) }));
check('processing: regular recalculation silent 45 min = amber', card(h, 'processing').status === 'amber', card(h, 'processing'));

h = H.computeHealth(good({ latest: { ...good().latest, reader_dhcp: true } }));
check('settings: reader on DHCP = amber', card(h, 'settings').status === 'amber' && /DHCP/.test(card(h, 'settings').headline), card(h, 'settings'));
h = H.computeHealth(good({ addresses: { urls: ['http://192.168.100.44'], ips: ['192.168.100.44', '192.168.100.61'] } }));
check('settings: the reader address changed in 30 days = amber, with the addresses', card(h, 'settings').status === 'amber' && /192\.168\.100\.61/.test(card(h, 'settings').headline), card(h, 'settings'));
h = H.computeHealth(good({ latest: { ...good().latest, reader_clock_diff_sec: -200 } }));
check('settings: reader clock 3 min slow = amber', card(h, 'settings').status === 'amber' && /3 min slow/.test(card(h, 'settings').headline), card(h, 'settings'));
h = H.computeHealth(good({ latest: { ...good().latest, reader_clock_diff_sec: 100 } }));
check('settings: reader clock 100 s off = fine', card(h, 'settings').status === 'green', card(h, 'settings'));
h = H.computeHealth(good({ latest: { ...good().latest, version: '2026-12-19' } }));
check('settings: old relay version = amber', card(h, 'settings').status === 'amber' && /2026-12-19/.test(card(h, 'settings').headline), card(h, 'settings'));
check('an amber card: the line says working, with things to check', h.overall === 'amber' && /^Working, with 1 thing to check/.test(h.summary), h.summary);

// ---------- Unknown fingerprint IDs from real punches ----------
await fetch(`${B}/api/devices/push`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key },
  body: JSON.stringify({ punches: [{ fingerprint_id: '9999', time: new Date(Date.now() + 3 * 36e5 - 600000).toISOString().slice(0, 19).replace('T', ' ') },
    { fingerprint_id: '9999', time: new Date(Date.now() + 3 * 36e5 - 300000).toISOString().slice(0, 19).replace('T', ' ') }] }) });
await H.checkHealth();
const pc = (await call('GET', '/api/health', null, it)).cards.find(c => c.key === 'punches');
check('unknown IDs: punches from ID 9999 are counted on the Punches card', pc.unknown.some(u => u.fingerprint_id === '9999' && u.punches === 2), pc);
events = (await call('GET', '/api/health/events?kind=unknown_ids', null, it)).list;
check('unknown IDs: one timeline line, said once', events.length === 1 && /9999 \(2 punches\)/.test(events[0].message), events);
await H.checkHealth();
check('...not repeated by the next check', (await call('GET', '/api/health/events?kind=unknown_ids', null, it)).list.length === 1, null);

// ---------- Alerts: once when red, once when fixed ----------
const notes = async (who, like) => (await q1(`SELECT count(*)::int AS n FROM notifications WHERE employee_id=$1 AND title ILIKE $2`, [who, like])).n;
const itId = itE.id, hrId = hrE.id;
// Start clean (opening the page above may already have run a check on the server's own clock), and keep the
// server's own once-a-minute check out of the way while these run with a fixed working day.
await q("DELETE FROM health_state WHERE key = 'alerts'"); await q("DELETE FROM notifications WHERE link = '/health'");
await q("INSERT INTO health_state (key, value, updated_at) VALUES ('checked', 'null', now() + interval '1 hour') ON CONFLICT (key) DO UPDATE SET updated_at = now() + interval '1 hour'");
await q('DELETE FROM relay_reports'); await q('UPDATE devices SET last_sync_at = now() - interval \'2 hours\'');
const inWork = { start: 0, end: 1439 };
await H.checkHealth({ win: inWork });
check('relay silent 2 h in working hours: IT admin and administrator are told', await notes(itId, 'The office computer has stopped reporting') === 1 && await notes(adminId, 'The office computer has stopped reporting') === 1, null);
check('...and HR is not', await notes(hrId, '%office computer%') === 0, null);
await H.checkHealth({ win: inWork }); await H.checkHealth({ win: inWork });
check('alert sent once, not at every check', await notes(itId, 'The office computer has stopped reporting') === 1, null);
const itNote = await q1(`SELECT body, link FROM notifications WHERE employee_id=$1 AND title = 'The office computer has stopped reporting'`, [itId]);
check('the alert says what to do and opens System health', /What to do: The office computer is off, asleep/.test(itNote.body) && itNote.link === '/health', itNote);
const dot = await call('GET', '/api/counts', null, it);
check('menu dot: red count while the relay is silent', dot.health >= 1, dot);
await report({ reports: [{ ...base, id: id(), at: new Date().toISOString(), started_at: new Date().toISOString() }] });
await H.checkHealth({ win: inWork });
check('fixed: IT admin and administrator are told once', await notes(itId, 'Fixed: the office computer reports again') === 1 && await notes(adminId, 'Fixed: the office computer reports again') === 1, null);
await H.checkHealth({ win: inWork });
check('...and not again', await notes(itId, 'Fixed: the office computer reports again') === 1, null);
events = (await call('GET', '/api/health/events', null, it)).list;
check('timeline: the alert and the fix are listed', events.some(e => e.kind === 'alert') && events.some(e => e.kind === 'alert_fixed'), events.map(e => e.kind));
await H.checkHealth({ win: inWork });
check('menu dot: back to 0 once fixed', (await call('GET', '/api/counts', null, it)).health === 0, null);
// A red card outside working hours alerts nobody.
await q('DELETE FROM relay_reports'); await q('UPDATE devices SET last_sync_at = now() - interval \'2 hours\'');
const before = await notes(itId, 'The office computer has stopped reporting');
await H.checkHealth({ win: null });
check('outside working hours: no alert', await notes(itId, 'The office computer has stopped reporting') === before, null);

// ---------- The real relay: reports even when the reader fails, kept while the cloud is down ----------
const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const REALM = 'IP Camera(TEST)', NONCE = 'health123', PASS = 'Reader-Pass-Health';
let readerUp = true, readerDhcp = 'static';
const starts = [];   // every startTime the relay asked the reader for
const reader = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c).on('end', () => {
    if (!readerUp) { req.socket.destroy(); return; }
    const auth = req.headers.authorization || '';
    const f = {}; for (const m of auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) f[m[1]] = m[2] ?? m[3];
    const ok = /^Digest /.test(auth) && f.response === md5(`${md5(`${f.username}:${REALM}:${PASS}`)}:${NONCE}:${f.nc}:${f.cnonce}:${f.qop}:${md5(`${req.method}:${f.uri}`)}`);
    if (!ok) { res.writeHead(401, { 'www-authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"` }); return res.end(''); }
    if (req.url.startsWith('/ISAPI/System/Network/interfaces')) { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(`<NetworkInterfaceList><NetworkInterface><IPAddress><ipVersion>v4</ipVersion><addressingType>${readerDhcp}</addressingType><ipAddress>192.168.100.44</ipAddress></IPAddress></NetworkInterface></NetworkInterfaceList>`); }
    if (req.url.startsWith('/ISAPI/System/deviceInfo')) { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end('<DeviceInfo><deviceName>Access Controller</deviceName><model>DS-K1T341AM</model><serialNumber>DS-K1T341AM20241101TEST</serialNumber></DeviceInfo>'); }
    if (req.url.startsWith('/ISAPI/System/time')) { const t = new Date(Date.now() + 3 * 36e5 + 240000).toISOString().slice(0, 19) + '+03:00'; res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(`<Time><timeMode>manual</timeMode><localTime>${t}</localTime></Time>`); }
    const c = JSON.parse(body).AcsEventCond; starts.push(c.startTime);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ AcsEvent: { searchID: c.searchID, totalMatches: 0, numOfMatches: 0, InfoList: [], responseStatusStrg: 'NO MATCH' } }));
  });
});
await new Promise(d => reader.listen(0, '127.0.0.1', d));
const dir = mkdtempSync(path.join(tmpdir(), 'relay-health-'));
const statePath = path.join(dir, 'state.json'), logFile = path.join(dir, 'relay.log');
writeFileSync(logFile, ['[t] Starting the relay', `[t] READER_PASS=${PASS}`, `[t] DEVICE_KEY=${dev.api_key}`, '[t] Bearer abc.def.ghi', ...Array.from({ length: 30 }, (_, i) => `[t] line ${i}`)].join('\r\n') + '\r\n');
const env = { CLOUD_URL: B, DEVICE_KEY: dev.api_key, READER_URL: `http://127.0.0.1:${reader.address().port}`, READER_USER: 'admin', READER_PASS: PASS, QUIET_HOURS: 'none', QUIET_DAYS: '' };
// The relay's clock starts an hour back, so reports kept during the outage below arrive visibly late.
let clock = Date.now() - 3600000;
const lines = [];
const make = (e = {}) => createRelay(settingsFrom({ ...env, ...e }), { statePath, logFile, host: 'TEST-PC', now: () => new Date(clock), log: (...a) => lines.push(a.join(' ')) });
await q('DELETE FROM relay_reports');
let relay = make();
await relay.fetchOnce();
let last = await q1('SELECT * FROM relay_reports ORDER BY id DESC LIMIT 1');
check('relay: the first run sends a report (version, computer, reader reachable)', last?.version === RELAY_VERSION && last.host === 'TEST-PC' && last.reader_ok === true && last.started_at, last);
check('relay: reader model and serial, and this computer\'s own address', last.reader_model === 'DS-K1T341AM' && last.reader_serial === 'DS-K1T341AM20241101TEST' && /^\d+\.\d+\.\d+\.\d+$/.test(last.relay_ip || ''), last);
check('relay: reader settings read (fixed address, clock 4 min fast)', last.reader_dhcp === false && last.reader_ip === '192.168.100.44' && Math.abs(last.reader_clock_diff_sec - 3600 - 240) <= 5, last);   // the relay's clock runs an hour back here
check('relay: the last 20 log lines, without passwords or keys', last.log.length === 20 && last.log.at(-1) === '[t] line 29' && !JSON.stringify(last.log).includes(PASS) && !JSON.stringify(last.log).includes(dev.api_key), last.log);
const first20 = (await q1(`SELECT log FROM relay_reports WHERE report_id = $1`, [last.report_id])).log;
check('relay: the relay itself hides secrets before sending', relayRedact(`READER_PASS=${PASS} Bearer x.y`, [PASS]).includes('[hidden]') && !relayRedact(`pass ${PASS}`, [PASS]).includes(PASS) && first20.every(l => !l.includes('abc.def.ghi')), null);
const n0 = (await q1('SELECT count(*)::int AS n FROM relay_reports')).n;
clock += 10000; await relay.fetchOnce();
check('relay: nothing changed 10 s later = no new report', (await q1('SELECT count(*)::int AS n FROM relay_reports')).n === n0, null);
clock += 5 * 60000; await relay.fetchOnce();
check('relay: a report every 5 minutes', (await q1('SELECT count(*)::int AS n FROM relay_reports')).n === n0 + 1, null);

readerUp = false;
clock += 10000;
const res = await relay.fetchOnce();
last = await q1('SELECT * FROM relay_reports ORDER BY id DESC LIMIT 1');
check('relay: the reader fails and the report still goes out at once, saying so', res === null && last.reader_ok === false && /reader/i.test(last.reader_error || '') && last.last_error, last);
check('relay: the reader address is in the report, without any login', last.reader_url === env.READER_URL, last.reader_url);
readerUp = true;

// The cloud is down: reports are kept on disk and sent when it is back.
const closed = net.createServer(); await new Promise(d => closed.listen(0, '127.0.0.1', d)); const deadPort = closed.address().port; closed.close();
const down = make({ CLOUD_URL: `http://127.0.0.1:${deadPort}` });
const before2 = (await q1('SELECT count(*)::int AS n FROM relay_reports')).n;
for (let i = 0; i < 4; i++) { clock += 5 * 60000; await down.fetchOnce(); }
check('cloud down: the reports are kept on this computer', down.state.reports.length >= 4 && (await q1('SELECT count(*)::int AS n FROM relay_reports')).n === before2, down.state.reports.length);
check('cloud down: only the newest kept report carries log lines', down.state.reports.slice(0, -1).every(r => !r.log) && down.state.reports.at(-1).log?.length === 20, null);
const kept = down.state.reports.length;
relay = make();   // the internet is back (and the relay restarted, reading the kept reports from state.json)
clock = Date.now();
await relay.fetchOnce();
check('back online: the kept reports are delivered', (await q1('SELECT count(*)::int AS n FROM relay_reports')).n >= before2 + kept && relay.state.reports.length === 0, relay.state.reports.length);
events = (await call('GET', '/api/health/events?kind=cloud_unreachable', null, it)).list;
check('back online: the timeline says when the cloud could not be reached', events.length >= 2 && /could not reach the attendance system online/.test(events[0].message), events.map(e => e.message));

// A damaged state.json: on 23 Dec 2026 the office relay's file was found full of spaces, and the relay failed at every
// start for two days. Now it is set aside and the relay carries on, reading the last 7 days again.
writeFileSync(statePath, ' '.repeat(2000));
lines.length = 0; starts.length = 0;
let healed = null; try { healed = make(); } catch (e) { lines.push('THREW ' + e.message); }
check('damaged state.json: the relay still starts', !!healed, lines);
check('damaged state.json: set aside, and the log says so', readdirSync(dir).some(f => /^state-damaged-\d+\.json$/.test(f)) && lines.some(l => /state\.json was damaged/.test(l)), [readdirSync(dir), lines]);
if (healed) await healed.fetchOnce();
const earliest = Math.min(...starts.map(s => Date.parse(s)));
check('damaged state.json: the last 7 days are read from the reader again', Math.abs((clock - earliest) / 864e5 - 7) < 0.1, starts.slice(0, 3));
check('damaged state.json: a good one is saved again (no temporary file left)', !!JSON.parse(readFileSync(statePath, 'utf8')).last_ok && !existsSync(statePath + '.tmp'), null);
for (const bad of ['', 'null', '[1,2]', '{"last_ok":']) {
  writeFileSync(statePath, bad); let ok = true; try { make(); } catch { ok = false; }
  if (!ok) { check(`damaged state.json: survives ${JSON.stringify(bad)}`, false, null); }
}
check('damaged state.json: also survives empty, null, a list and a cut-off file', true, null);

reader.close();
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll health checks passed');
process.exit(failed ? 1 : 0);
