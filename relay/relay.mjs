// Office relay: the bridge between the fingerprint reader (office network only) and the system on Vercel.
// The cloud cannot reach 192.168.100.x, so a computer in the office does it:
// - every 2 minutes it asks the reader for new punches (Hikvision ISAPI, the same search the office server
//   used) and sends them to the cloud's /api/devices/push with the reader's device key;
// - every 5 minutes it asks the cloud to run its regular work (/api/cron/tick), because Vercel's own
//   schedule runs only once a day on the free plan.
// Settings: relay/.env (see .env.example). Run: node --env-file=relay/.env relay/relay.mjs
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { isapi, parseDeviceTime, PULL_PAGE, PULL_MAX_PAGES, PULL_OVERLAP_MIN } from '../server/src/devices.js';

const env = process.env;
const missing = ['CLOUD_URL', 'DEVICE_KEY', 'READER_URL', 'READER_USER', 'READER_PASS'].filter(k => !(env[k] || '').trim());
if (missing.length) { console.error('Missing in relay/.env: ' + missing.join(', ')); process.exit(1); }
const CLOUD = env.CLOUD_URL.trim().replace(/\/+$/, ''), READER = env.READER_URL.trim().replace(/\/+$/, '');
const user = env.READER_USER.trim(), pass = env.READER_PASS;
const FETCH_MIN = +(env.FETCH_EVERY_MIN || 2), TICK_MIN = +(env.TICK_EVERY_MIN || 5), FIRST_DAYS = +(env.FIRST_RUN_DAYS || 1);

const STATE = new URL('./state.json', import.meta.url);
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const eatText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19) + '+03:00';
const localText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19).replace('T', ' ');
// A refused login is not retried with the same password: the reader locks after a few wrong tries.
const loginId = crypto.createHash('sha256').update(user + '\n' + pass).digest('hex');

// One search per day of time, page by page (the real reader stops long searches part-way).
async function readReader(from, to) {
  const list = [], kept = new Set();
  for (let a = from; a < to; ) {
    const b = new Date(Math.min(to.getTime(), a.getTime() + 864e5)), searchID = crypto.randomUUID();
    let pos = 0;
    for (let page = 0; page < PULL_MAX_PAGES; page++) {
      const r = await isapi(READER, '/ISAPI/AccessControl/AcsEvent?format=json', { user, pass, method: 'POST',
        body: { AcsEventCond: { searchID, searchResultPosition: pos, maxResults: PULL_PAGE, major: 5, minor: 0, startTime: eatText(a), endTime: eatText(b) } } });
      if (r.status === 401) { state.refused_login = loginId; save(); throw new Error('The reader refused the username or password. Fix READER_USER / READER_PASS in relay/.env, then restart the relay.'); }
      const ev = r.json?.AcsEvent;
      if (r.status !== 200 || !ev) throw new Error(`The reader gave an unexpected answer (HTTP ${r.status}).`);
      const info = Array.isArray(ev.InfoList) ? ev.InfoList : [];
      for (const e of info) {
        const who = String(e.employeeNoString ?? e.employeeNo ?? '').trim(), at = parseDeviceTime(e.time);
        const key = who && at ? who + '|' + at.getTime() : null;
        if (key && !kept.has(key)) { kept.add(key); list.push({ fingerprint_id: who, time: localText(at) }); }
      }
      pos += info.length;
      if (ev.responseStatusStrg !== 'MORE' || !info.length) break;
    }
    a = b;
  }
  return list;
}

async function send(punches) {
  const total = { saved: 0, unknown: 0, refused: 0 };
  // An empty send still tells the cloud the reader is reachable (shown as "connected" in Settings).
  for (let i = 0; i === 0 || i < punches.length; i += 500) {
    const r = await fetch(CLOUD + '/api/devices/push', { method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { 'content-type': 'application/json', 'x-device-key': env.DEVICE_KEY.trim() }, body: JSON.stringify({ punches: punches.slice(i, i + 500) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`The cloud refused the punches (HTTP ${r.status}): ${j.error || ''}`);
    for (const k of Object.keys(total)) total[k] += j[k] || 0;
  }
  return total;
}

let fetching = false;
async function fetchOnce() {
  if (fetching) return; fetching = true;
  try {
    if (state.refused_login === loginId) { log('Not fetching: the reader refused this login. Fix relay/.env and restart.'); return; }
    const now = new Date();
    const from = state.last_ok ? new Date(Date.parse(state.last_ok) - PULL_OVERLAP_MIN * 60000) : new Date(now.getTime() - FIRST_DAYS * 864e5);
    const list = await readReader(from, now);
    const r = await send(list);
    state.last_ok = now.toISOString(); state.last_error = null; save();
    log(`Fetched ${list.length} punches since ${eatText(from)}; new in the cloud: ${r.saved}${r.unknown ? `, unknown IDs: ${r.unknown}` : ''}${r.refused ? `, refused: ${r.refused}` : ''}`);
  } catch (e) {
    const msg = e.name === 'TimeoutError' || e.name === 'AbortError' ? 'No answer in time (reader or internet).' : e.message;
    state.last_error = msg; save(); log('Fetch failed:', msg, e.cause?.code || '');
  } finally { fetching = false; }
}

async function tickOnce() {
  if (!(env.CRON_SECRET || '').trim()) return;
  try {
    const r = await fetch(CLOUD + '/api/cron/tick', { method: 'POST', signal: AbortSignal.timeout(120000), headers: { authorization: 'Bearer ' + env.CRON_SECRET.trim() } });
    if (!r.ok) log(`The cloud's regular work answered HTTP ${r.status}`);
  } catch (e) { log('Could not reach the cloud for its regular work:', e.message); }
}

log(`Relay started: reader ${READER} -> ${CLOUD}, every ${FETCH_MIN} min`);
fetchOnce(); setInterval(fetchOnce, FETCH_MIN * 60000);
tickOnce(); setInterval(tickOnce, TICK_MIN * 60000);
