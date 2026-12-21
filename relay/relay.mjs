// Office relay: the bridge between the fingerprint reader (office network only) and the system on Vercel.
// The cloud cannot reach 192.168.100.x, so a computer in the office does it:
// - every 10 seconds it asks the reader for new punches (Hikvision ISAPI, the same search the office server
//   used). The reader is on the local network, so this costs nothing outside the office;
// - it calls the cloud's /api/devices/push only when there ARE new punches, so a punch is in the cloud
//   within seconds, and otherwise sends a small "still here" (an empty push) every 5 minutes, which keeps the
//   reader shown as connected;
// - every 5 minutes it asks the cloud to run its regular work (/api/cron/tick), because Vercel's own
//   schedule runs only once a day on the free plan;
// - at night and on Sundays (QUIET_HOURS, QUIET_DAYS) it sends new punches only: no "still here", no regular
//   work. The database then sleeps, which keeps it inside the free plan's monthly hours.
// After any outage (reader, internet or this computer off) it catches up from the last good fetch in
// relay/state.json, as before.
// Settings: relay/.env (see .env.example). Run: node --env-file=relay/.env relay/relay.mjs
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isapi, parseDeviceTime, PULL_PAGE, PULL_MAX_PAGES, PULL_OVERLAP_MIN } from '../server/src/devices.js';

const eatText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19) + '+03:00';
const localText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19).replace('T', ' ');
const hhmm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s).trim()); return m ? +m[1] * 60 + +m[2] : null; };

// The relay's settings, read from relay/.env. Only the first five are required.
export function settingsFrom(env) {
  const missing = ['CLOUD_URL', 'DEVICE_KEY', 'READER_URL', 'READER_USER', 'READER_PASS'].filter(k => !(env[k] || '').trim());
  const quiet = String(env.QUIET_HOURS ?? '20:00-06:00').trim();
  const [qFrom, qTo] = /^none$|^$/i.test(quiet) ? [null, null] : quiet.split('-').map(hhmm);
  return {
    missing,
    cloud: (env.CLOUD_URL || '').trim().replace(/\/+$/, ''), reader: (env.READER_URL || '').trim().replace(/\/+$/, ''),
    user: (env.READER_USER || '').trim(), pass: env.READER_PASS || '', deviceKey: (env.DEVICE_KEY || '').trim(), cronSecret: (env.CRON_SECRET || '').trim(),
    fetchSec: Math.max(5, +(env.FETCH_EVERY_SEC || 10)),
    heartbeatMin: Math.max(1, +(env.HEARTBEAT_EVERY_MIN || 5)),
    tickMin: Math.max(1, +(env.TICK_EVERY_MIN || 5)),
    firstDays: +(env.FIRST_RUN_DAYS || 1),
    quietFrom: qFrom, quietTo: qTo,
    quietDays: String(env.QUIET_DAYS ?? '0').split(',').map(s => s.trim()).filter(Boolean).map(Number),
  };
}

// Night or a day off (East Africa Time): only new punches are sent.
export function isQuiet(date, cfg) {
  const l = new Date(date.getTime() + 180 * 60000), min = l.getUTCHours() * 60 + l.getUTCMinutes();
  if (cfg.quietDays.includes(l.getUTCDay())) return true;
  if (cfg.quietFrom == null || cfg.quietTo == null) return false;
  return cfg.quietFrom <= cfg.quietTo ? min >= cfg.quietFrom && min < cfg.quietTo : min >= cfg.quietFrom || min < cfg.quietTo;
}

export function createRelay(cfg, { statePath, log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a), now = () => new Date() } = {}) {
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  let savedAt = 0;
  const save = (force = false) => { if (force || Date.now() - savedAt > 60000) { writeFileSync(statePath, JSON.stringify(state, null, 2)); savedAt = Date.now(); } };
  // A refused login is not retried with the same password: the reader locks after a few wrong tries.
  const loginId = crypto.createHash('sha256').update(cfg.user + '\n' + cfg.pass).digest('hex');
  // Punches already delivered to the cloud (fingerprint ID + time), so each is sent once. Kept in memory only:
  // after a restart the last few minutes are sent again, which the cloud ignores (it stores each punch once).
  const sent = new Map();
  const stats = { readerChecks: 0, cloudCalls: 0, punchesSent: 0, heartbeats: 0, ticks: 0 };
  let lastCloudAt = 0, lastTickAt = 0, fetching = false, lastErr = null, lastErrAt = 0;

  // One search per day of time, page by page (the real reader stops long searches part-way).
  async function readReader(from, to) {
    const list = [], kept = new Set();
    for (let a = from; a < to; ) {
      const b = new Date(Math.min(to.getTime(), a.getTime() + 864e5)), searchID = crypto.randomUUID();
      let pos = 0;
      for (let page = 0; page < PULL_MAX_PAGES; page++) {
        const r = await isapi(cfg.reader, '/ISAPI/AccessControl/AcsEvent?format=json', { user: cfg.user, pass: cfg.pass, method: 'POST',
          body: { AcsEventCond: { searchID, searchResultPosition: pos, maxResults: PULL_PAGE, major: 5, minor: 0, startTime: eatText(a), endTime: eatText(b) } } })
          .catch(e => { throw new Error(`Cannot reach the reader at ${cfg.reader} (its power, its network cable, or this computer's cable to the reader network).`, { cause: e }); });
        if (r.status === 401) { state.refused_login = loginId; save(true); throw new Error('The reader refused the username or password. Fix READER_USER / READER_PASS in relay/.env, then restart the relay.'); }
        const ev = r.json?.AcsEvent;
        if (r.status !== 200 || !ev) throw new Error(`The reader gave an unexpected answer (HTTP ${r.status}).`);
        const info = Array.isArray(ev.InfoList) ? ev.InfoList : [];
        for (const e of info) {
          const who = String(e.employeeNoString ?? e.employeeNo ?? '').trim(), at = parseDeviceTime(e.time);
          const key = who && at ? who + '|' + at.getTime() : null;
          if (key && !kept.has(key)) { kept.add(key); list.push({ key, at, fingerprint_id: who, time: localText(at) }); }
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
      stats.cloudCalls++;
      const r = await fetch(cfg.cloud + '/api/devices/push', { method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { 'content-type': 'application/json', 'x-device-key': cfg.deviceKey },
        body: JSON.stringify({ punches: punches.slice(i, i + 500).map(p => ({ fingerprint_id: p.fingerprint_id, time: p.time })) }) })
        .catch(e => { throw e.name === 'TimeoutError' ? e : new Error("Cannot reach the attendance system online (this computer's internet connection). The punches wait and are sent when it is back.", { cause: e }); });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`The cloud refused the punches (HTTP ${r.status}): ${j.error || ''}`);
      for (const k of Object.keys(total)) total[k] += j[k] || 0;
    }
    return total;
  }

  // A problem is written to the log when it starts or changes, and then at most every 10 minutes:
  // checking every 10 seconds must not fill the log while the reader or the internet is down.
  function problem(msg) {
    state.last_error = msg;
    if (msg !== lastErr || Date.now() - lastErrAt > 600000) { log('Fetch failed:', msg); lastErrAt = Date.now(); save(true); }
    lastErr = msg;
  }

  async function fetchOnce() {
    if (fetching) return null; fetching = true;
    try {
      if (state.refused_login === loginId) { problem('Not fetching: the reader refused this login. Fix relay/.env and restart.'); return null; }
      const t = now();
      const from = state.last_ok ? new Date(Date.parse(state.last_ok) - PULL_OVERLAP_MIN * 60000) : new Date(t.getTime() - cfg.firstDays * 864e5);
      const list = await readReader(from, t);
      stats.readerChecks++;
      const fresh = list.filter(p => !sent.has(p.key));
      const heartbeat = !fresh.length && !isQuiet(t, cfg) && t.getTime() - lastCloudAt >= cfg.heartbeatMin * 60000;
      let r = null;
      if (fresh.length || heartbeat) {
        r = await send(fresh);
        lastCloudAt = t.getTime();
        for (const p of fresh) sent.set(p.key, p.at.getTime());
        if (fresh.length) { stats.punchesSent += fresh.length; log(`Sent ${fresh.length} new punch${fresh.length === 1 ? '' : 'es'}; new in the cloud: ${r.saved}${r.unknown ? `, unknown IDs: ${r.unknown}` : ''}${r.refused ? `, refused: ${r.refused}` : ''}`); }
        else stats.heartbeats++;
      }
      // Forget what is older than the next search window.
      for (const [k, at] of sent) if (at < from.getTime() - 3600000) sent.delete(k);
      if (lastErr) { log('Working again: the reader and the cloud answer.'); lastErr = null; }
      state.last_ok = t.toISOString(); state.last_error = null; save(fresh.length > 0);
      return { read: list.length, sent: fresh.length, heartbeat, result: r };
    } catch (e) {
      problem(e.name === 'TimeoutError' || e.name === 'AbortError' ? 'No answer in time (reader or internet).' : e.message);
      return null;
    } finally { fetching = false; }
  }

  async function tickOnce() {
    if (!cfg.cronSecret) return false;
    lastTickAt = now().getTime(); stats.ticks++; stats.cloudCalls++;
    try {
      const r = await fetch(cfg.cloud + '/api/cron/tick', { method: 'POST', signal: AbortSignal.timeout(120000), headers: { authorization: 'Bearer ' + cfg.cronSecret } });
      if (!r.ok) log(`The cloud's regular work answered HTTP ${r.status}`);
    } catch (e) { log('Could not reach the cloud for its regular work:', e.message); }
    return true;
  }
  // The regular work runs every TICK_EVERY_MIN minutes, but not at night or on days off.
  const maybeTick = () => (!isQuiet(now(), cfg) && now().getTime() - lastTickAt >= cfg.tickMin * 60000 ? tickOnce() : Promise.resolve(false));

  return { fetchOnce, tickOnce, maybeTick, stats, state };
}

// ---------- Running as a program ----------
// (Windows may spell the same path with a different drive-letter case, so the comparison ignores case.)
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  const cfg = settingsFrom(process.env);
  if (cfg.missing.length) { console.error('Missing in relay/.env: ' + cfg.missing.join(', ')); process.exit(1); }
  const relay = createRelay(cfg, { statePath: fileURLToPath(new URL('./state.json', import.meta.url)) });
  const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
  log(`Relay started: reader ${cfg.reader} -> ${cfg.cloud}. Reader checked every ${cfg.fetchSec} s; the cloud is called for new punches, ` +
    `plus every ${cfg.heartbeatMin} min outside quiet hours (${cfg.quietFrom == null ? 'none' : process.env.QUIET_HOURS || '20:00-06:00'}${cfg.quietDays.length ? ', and all day on ' + cfg.quietDays.map(d => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]).join(', ') : ''}).`);
  relay.fetchOnce(); setInterval(relay.fetchOnce, cfg.fetchSec * 1000);
  relay.maybeTick(); setInterval(relay.maybeTick, 30000);
  // One line an hour says the relay is alive and what it did, instead of one line per check.
  let last = { ...relay.stats };
  setInterval(() => {
    const s = relay.stats, d = k => s[k] - last[k];
    log(`Last hour: ${d('readerChecks')} reader checks, ${d('punchesSent')} punches sent, ${d('heartbeats')} "still here" messages, ${d('ticks')} regular-work calls.`);
    last = { ...s };
  }, 3600000);
}
