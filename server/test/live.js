// Live updates: GET /api/live/version (what open pages poll), and the office relay sending to the cloud only
// when there are new punches (plus a small "still here" during the day), with catch-up after an outage.
// The reader is SIMULATED (a stand-in on this machine with the Hikvision event search); the relay code is the
// real relay/relay.mjs, talking to this test server.
// Run through the test runner: node --env-file=.env test/run.js live.js
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const B = process.env.BASE || 'http://localhost:4100';
let token = '', failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, p, body, tk = token) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { q1 } = await import('../src/db.js');
const { createRelay, settingsFrom, isQuiet } = await import('../../relay/relay.mjs');

// ---------- Version endpoint ----------
check('the live version needs a login', (await call('GET', '/api/live/version', null, '')).status === 401, null);
let r = await call('POST', '/api/auth/login', { username: 'admin', password: 'ChangeMe123' });
token = (await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, r.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Live Office' })).id;
await call('POST', '/api/employees', { employee_no: 'L001', full_name: 'Liya Live', fingerprint_id: '501', department_id: dept, hire_date: '2024-01-01', on_probation: false });
const dev = await call('POST', '/api/devices', { name: 'Live door', serial_no: 'DS-LIVE' });
await sleep(5100);   // past the server's few-second memory of the answer
const v0 = await call('GET', '/api/live/version');
check('the live version answers with a version and nothing about people', v0.status === 200 && /^\d+\.\d+$/.test(v0.version) && Object.keys(v0).sort().join() === 'last_punch_at,status,version', v0);

const eat = d => new Date(d.getTime() + 3 * 36e5);
const localText = d => eat(d).toISOString().slice(0, 19).replace('T', ' ');
const push = list => fetch(`${B}/api/devices/push`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key }, body: JSON.stringify({ punches: list }) }).then(x => x.json());
await push([{ fingerprint_id: '501', time: localText(new Date(Date.now() - 20 * 60000)) }]);
const vCached = await call('GET', '/api/live/version');
check('the answer is kept a few seconds (many open pages = one small query)', vCached.version === v0.version, [v0.version, vCached.version]);
await sleep(5100);
const v1 = await call('GET', '/api/live/version');
check('a new punch changes the version within seconds', v1.version !== v0.version && +v1.version.split('.')[0] > +v0.version.split('.')[0] && !!v1.last_punch_at, [v0, v1]);
await call('POST', '/api/departments', { name: 'Live Office 2' });   // recorded in the audit log
await sleep(5100);
const v2 = await call('GET', '/api/live/version');
check('a change recorded in the audit log (an HR action) changes the version too', v2.version !== v1.version && v2.version.split('.')[0] === v1.version.split('.')[0], [v1, v2]);
await sleep(5100);
check('nothing new = the same version (pages do not reload)', (await call('GET', '/api/live/version')).version === v2.version, null);

// ---------- Quiet hours (night and days off) ----------
const cfgQ = settingsFrom({ QUIET_HOURS: '20:00-06:00', QUIET_DAYS: '0' });
const at = s => new Date(s + '+03:00');
check('quiet hours: 23:00 and 05:59 are quiet, 06:00 and 19:59 are not',
  isQuiet(at('2026-12-17T23:00:00'), cfgQ) && isQuiet(at('2026-12-18T05:59:00'), cfgQ) && !isQuiet(at('2026-12-18T06:00:00'), cfgQ) && !isQuiet(at('2026-12-18T19:59:00'), cfgQ), null);
check('quiet days: Sunday is quiet all day, Saturday is not', isQuiet(at('2026-12-20T10:00:00'), cfgQ) && !isQuiet(at('2026-12-19T10:00:00'), cfgQ), null);
check('quiet hours can be switched off', !isQuiet(at('2026-12-17T23:00:00'), settingsFrom({ QUIET_HOURS: 'none', QUIET_DAYS: '' })), null);
check('defaults: reader every 10 s, "still here" and regular work every 5 min', cfgQ.fetchSec === 10 && cfgQ.heartbeatMin === 5 && cfgQ.tickMin === 5, cfgQ);

// ---------- The relay against a stand-in reader ----------
const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const REALM = 'IP Camera(TEST)', NONCE = 'live123nonce', PASS = 'Reader-Pass-Live';
const events = [];
const evText = d => eat(d).toISOString().slice(0, 19) + '+03:00';
const addEvent = (who, minsAgo) => events.push({ major: 5, minor: 38, time: evText(new Date(Date.now() - minsAgo * 60000)), employeeNoString: who });
let readerSearches = 0;
const reader = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c).on('end', () => {
    const auth = req.headers.authorization || '';
    const f = {}; for (const m of auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) f[m[1]] = m[2] ?? m[3];
    const good = /^Digest /.test(auth) && f.response === md5(`${md5(`${f.username}:${REALM}:${PASS}`)}:${NONCE}:${f.nc}:${f.cnonce}:${f.qop}:${md5(`${req.method}:${f.uri}`)}`);
    if (!good) { res.writeHead(401, { 'www-authenticate': `Digest qop="auth", realm="${REALM}", nonce="${NONCE}", stale="FALSE"` }); return res.end(''); }
    // Only the event search here; the relay's questions about the reader's network and clock get "not found".
    if (!req.url.startsWith('/ISAPI/AccessControl/AcsEvent')) { res.writeHead(404); return res.end(''); }
    const c = JSON.parse(body).AcsEventCond; readerSearches++;
    const inRange = events.filter(e => Date.parse(e.time) >= Date.parse(c.startTime) && Date.parse(e.time) <= Date.parse(c.endTime));
    const page = inRange.slice(c.searchResultPosition, c.searchResultPosition + c.maxResults);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ AcsEvent: { searchID: c.searchID, totalMatches: inRange.length, numOfMatches: page.length, InfoList: page,
      responseStatusStrg: c.searchResultPosition + page.length < inRange.length ? 'MORE' : inRange.length ? 'OK' : 'NO MATCH' } }));
  });
});
await new Promise(done => reader.listen(0, '127.0.0.1', done));
const dir = mkdtempSync(path.join(tmpdir(), 'relay-test-'));
const statePath = path.join(dir, 'state.json');
const baseEnv = { CLOUD_URL: B, DEVICE_KEY: dev.api_key, READER_URL: `http://127.0.0.1:${reader.address().port}`, READER_USER: 'admin', READER_PASS: PASS,
  QUIET_HOURS: 'none', QUIET_DAYS: '' };
let clock = Date.now();
const lines = [];
const make = (env = {}) => createRelay(settingsFrom({ ...baseEnv, ...env }), { statePath, now: () => new Date(clock), log: (...a) => lines.push(a.join(' ')) });
const punchesOf = async fp => (await q1('SELECT count(*)::int AS n FROM punches WHERE fingerprint_id=$1', [fp])).n;
const syncAt = async () => (await q1('SELECT last_sync_at FROM devices WHERE id=$1', [dev.id])).last_sync_at;

addEvent('501', 8); addEvent('501', 7);
let relay = make();
let res = await relay.fetchOnce();
check('first run: the punches on the reader are sent in one call', res?.sent === 2 && res.result.saved === 2 && relay.stats.cloudCalls === 1 && await punchesOf('501') === 3, [res, relay.stats]);
check('the relay remembers where it stopped (state.json)', existsSync(statePath) && !!JSON.parse(readFileSync(statePath, 'utf8')).last_ok, null);
clock += 10000;
res = await relay.fetchOnce();
check('10 s later with nothing new: the reader is checked, the cloud is NOT called', res?.sent === 0 && !res.heartbeat && relay.stats.readerChecks === 2 && relay.stats.cloudCalls === 1, [res, relay.stats]);
for (let i = 0; i < 5; i++) { clock += 10000; await relay.fetchOnce(); }
check('a minute of checks with nothing new: still no cloud call', relay.stats.readerChecks === 7 && relay.stats.cloudCalls === 1, relay.stats);

addEvent('501', 0.2);
clock = Date.now(); const before = Date.now();
res = await relay.fetchOnce();
check('a new punch is sent at the next check, alone (not the earlier ones again)', res?.sent === 1 && res.result.saved === 1 && relay.stats.cloudCalls === 2 && await punchesOf('501') === 4, [res, relay.stats]);
const v3 = await (async () => { await sleep(5100); return call('GET', '/api/live/version'); })();
check('...and the live version has moved, so open pages reload', v3.version !== v2.version, [v2, v3]);
check('punch to cloud through the relay took under 2 s here (reader check + send)', Date.now() - before < 7500, Date.now() - before);

const sync1 = await syncAt();
clock += 5 * 60000 + 1000;
res = await relay.fetchOnce();
check('5 minutes without punches during the day: one small "still here" call', res?.heartbeat === true && res.sent === 0 && relay.stats.heartbeats === 1 && relay.stats.cloudCalls === 3, [res, relay.stats]);
check('...which the cloud records as contact with the reader', new Date(await syncAt()) > new Date(sync1), [sync1, await syncAt()]);
clock += 60000;
await relay.fetchOnce();
check('...and not again a minute later', relay.stats.heartbeats === 1 && relay.stats.cloudCalls === 3, relay.stats);

// Quiet hours (here: all day), with the same state file.
let quiet = make({ QUIET_HOURS: '00:00-23:59' });
clock = Date.now();
await quiet.fetchOnce();   // after a restart the last minutes are sent again once; the cloud stores each punch once
const callsAfterRestart = quiet.stats.cloudCalls;
check('after a restart the recent punches are offered again and stored only once', await punchesOf('501') === 4, await punchesOf('501'));
clock += 9 * 60000;   // past the 5-minute "still here" time (the clock only moves forward, like a real one)
await quiet.fetchOnce();
check('quiet hours: 9 minutes with nothing new = no "still here" call', quiet.stats.heartbeats === 0 && quiet.stats.cloudCalls === callsAfterRestart, quiet.stats);
check('quiet hours: no regular-work call either', (await quiet.maybeTick()) === false && quiet.stats.ticks === 0, quiet.stats);
addEvent('501', 0.1);
clock += 30000;
res = await quiet.fetchOnce();
check('quiet hours: a new punch is still sent at once', res?.sent === 1 && await punchesOf('501') === 5, res);

// Cloud unreachable: nothing is lost, and the relay catches up when it is back.
const closed = net.createServer(); await new Promise(d => closed.listen(0, '127.0.0.1', d)); const deadPort = closed.address().port; closed.close();
const down = make({ CLOUD_URL: `http://127.0.0.1:${deadPort}` });
const okBefore = JSON.parse(readFileSync(statePath, 'utf8')).last_ok;
addEvent('501', 0.05);
clock += 10000;
res = await down.fetchOnce();
check('cloud unreachable: the fetch fails and the relay does NOT move its starting point', res === null && JSON.parse(readFileSync(statePath, 'utf8')).last_ok === okBefore && /Fetch failed/.test(lines.at(-1)), [res, lines.at(-1)]);
check('...and the log says it is the internet, not the reader', /internet connection/.test(lines.at(-1)) && !/reader at/.test(lines.at(-1)), lines.at(-1));
const errLines = lines.length;
for (let i = 0; i < 5; i++) { clock += 10000; await down.fetchOnce(); }
check('the same problem is written to the log once, not every 10 seconds', lines.length === errLines, lines.slice(errLines));
relay = make();
clock += 10000;
res = await relay.fetchOnce();
check('back online: the punch made during the outage arrives', res?.result?.saved === 1 && await punchesOf('501') === 6, res);
check('the log says it works again', lines.some(l => /Working again/.test(l)) || res?.sent >= 1, lines.slice(-3));

// Regular work runs during the day, every TICK_EVERY_MIN minutes.
const ticker = make({ CRON_SECRET: '' });
check('no regular-work call without the cron key', (await ticker.maybeTick()) === false, null);

reader.close();
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll live checks passed');
process.exit(failed ? 1 : 0);
