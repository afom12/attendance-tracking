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
// - it also sends a short report on itself (/api/devices/report) every 5 minutes outside quiet hours, and at once
//   when something changes, even when the reader does not answer: version, computer name, reader reachable or not,
//   the last error in plain words and the last 20 log lines. Passwords and keys are removed first (redact). When
//   the internet is down the reports are kept (relay/state.json) and sent when it is back. This is what the page
//   "System health" shows, so nobody has to come to this computer to read logs\relay.log.
// Settings: relay/.env (see .env.example). Run: node --env-file=relay/.env relay/relay.mjs
import crypto from 'node:crypto';
import os from 'node:os';
import { readFileSync, writeFileSync, renameSync, existsSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isapi, parseDeviceTime, PULL_PAGE, PULL_MAX_PAGES, PULL_OVERLAP_MIN } from '../server/src/devices.js';

const eatText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19) + '+03:00';
const localText = d => new Date(d.getTime() + 180 * 60000).toISOString().slice(0, 19).replace('T', ' ');
// The date of this version. The cloud compares it with the version it expects (System health > Settings check).
export const RELAY_VERSION = '2026-12-25.3';

// This computer's address on the office network: the IPv4 address on the reader's network if there is one
// (same first three numbers), otherwise the first one that is not the computer itself.
export function localAddress(readerUrl, nets = os.networkInterfaces()) {
  const all = Object.values(nets).flat().filter(n => n && (n.family === 'IPv4' || n.family === 4) && !n.internal).map(n => n.address);
  const host = /\/\/(?:[^@/]*@)?(\d+\.\d+\.\d+)\.\d+/.exec(readerUrl || '')?.[1];
  return (host && all.find(a => a.startsWith(host + '.'))) || all[0] || null;
}
const REPORT_QUEUE_MAX = 300, LOG_LINES = 20;
// Days read from the reader again when relay/state.json was damaged (punches the cloud already has are skipped there).
export const RECOVER_DAYS = 7;

// Passwords and keys never leave this computer: the values from relay/.env are replaced wherever they appear, and
// anything that looks like "password=...", "Bearer ..." or a web address with a login in it is hidden.
export function redact(text, secrets = []) {
  let t = String(text ?? '');
  for (const s of secrets) if (s && String(s).length >= 4) t = t.split(String(s)).join('[hidden]');
  return t.replace(/\b(Bearer|Basic|Digest)\s+[^\s,;"']+/gi, '$1 [hidden]')
    .replace(/\b([A-Z0-9_]*(?:PASS|PASSWORD|PWD|SECRET|KEY|TOKEN)[A-Z0-9_]*)\s*([=:])\s*("?)[^\s"',;]+\3/gi, '$1$2[hidden]')
    .replace(/\b(password|passwd|pass|pwd|secret|api[_-]?key|device[_-]?key|token)(\s*[=:]\s*|\s+is\s+)("?)[^\s"',;]+\3/gi, '$1$2[hidden]')
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[hidden]@')
    .replace(/\b(x-device-key|authorization)("?\s*[:=]\s*"?)[^\s"',;]+/gi, '$1$2[hidden]');
}
// The last lines of a log file (only its end is read, however large it is).
export function tailFile(file, lines = LOG_LINES, bytes = 16384) {
  if (!file || !existsSync(file)) return null;
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const all = buf.toString('utf8').split(/\r?\n/).filter(l => l.trim());
    return (size > len ? all.slice(1) : all).slice(-lines);
  } finally { closeSync(fd); }
}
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

export function createRelay(cfg, { statePath, log: write = (...a) => console.log(`[${new Date().toISOString()}]`, ...a), now = () => new Date(), logFile = null, host = os.hostname() } = {}) {
  // state.json is the relay's memory (last good fetch, unsent reports). It is saved to a temporary file and then swapped
  // in, so a power cut while saving cannot leave it half-written. If it is damaged anyway (on 23 Dec 2026 it was found full
  // of spaces and the relay stopped for two days, failing at every start), it is set aside and the relay carries on,
  // reading the last RECOVER_DAYS days from the reader again.
  let state = {}, damaged = null;
  if (existsSync(statePath)) {
    try {
      state = JSON.parse(readFileSync(statePath, 'utf8'));
      if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('not a settings object');
    } catch (e) {
      state = {}; damaged = { error: e.message.slice(0, 80), kept: statePath.replace(/\.json$/i, '') + `-damaged-${Date.now()}.json` };
      try { renameSync(statePath, damaged.kept); } catch { damaged.kept = null; }
    }
  }
  // The last lines this relay wrote, for the report when the log file cannot be read.
  const recent = [];
  const log = (...a) => { recent.push(`[${new Date().toISOString()}] ${a.join(' ')}`); if (recent.length > LOG_LINES) recent.shift(); write(...a); };
  let savedAt = 0;
  const save = (force = false) => {
    if (!force && Date.now() - savedAt <= 60000) return;
    writeFileSync(statePath + '.tmp', JSON.stringify(state, null, 2)); renameSync(statePath + '.tmp', statePath); savedAt = Date.now();
  };
  if (damaged) log(`relay/state.json was damaged (${damaged.error})${damaged.kept ? `; kept as ${path.basename(damaged.kept)}` : ''}. ` +
    `Carrying on: the last ${RECOVER_DAYS} days are read from the reader again.`);
  // A refused login is not retried with the same password: the reader locks after a few wrong tries.
  const loginId = crypto.createHash('sha256').update(cfg.user + '\n' + cfg.pass).digest('hex');
  // Punches already delivered to the cloud (fingerprint ID + time), so each is sent once. Kept in memory only:
  // after a restart the last few minutes are sent again, which the cloud ignores (it stores each punch once).
  const sent = new Map();
  // cloudCalls: punches, "still here" and regular work. The reports are counted on their own.
  const stats = { readerChecks: 0, cloudCalls: 0, punchesSent: 0, heartbeats: 0, ticks: 0, reportCalls: 0, reportsSent: 0 };
  let lastCloudAt = 0, lastTickAt = 0, fetching = false, lastErr = null, lastErrAt = 0;
  // What the report says: whether the reader and the cloud answered, and what the last run did.
  const startedAt = now();
  const health = { readerOk: null, readerOkAt: state.reader_ok_at || null, readerError: null, cloudOkAt: state.cloud_ok_at || null, cloudError: null,
    lastRun: null, readerIp: null, readerDhcp: null, readerClockDiff: null, readerModel: null, readerSerial: null, settingsAt: 0 };
  let lastReportAt = 0, lastReportKey = null, lastSendTry = 0, reporting = false;
  state.reports ||= [];
  const secrets = [cfg.pass, cfg.deviceKey, cfg.cronSecret];
  const cloudOk = t => { health.cloudOkAt = t.toISOString(); health.cloudError = null; state.cloud_ok_at = health.cloudOkAt; };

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

  // The reader's own network and clock settings, read once an hour (only for the report; punches are not touched).
  // A reader that refuses these questions is simply not reported on.
  async function readSettings(t) {
    if (t.getTime() - health.settingsAt < 3600000 || state.refused_login === loginId) return;
    health.settingsAt = t.getTime();
    const opts = { user: cfg.user, pass: cfg.pass, timeoutMs: 5000 };
    try {
      const n = await isapi(cfg.reader, '/ISAPI/System/Network/interfaces', opts);
      if (n.status === 200) {
        const type = /<addressingType>\s*([^<]+?)\s*</i.exec(n.text)?.[1], ip = /<ipAddress>\s*([^<]+?)\s*</i.exec(n.text)?.[1];
        health.readerDhcp = type ? /dynamic|dhcp/i.test(type) : null; health.readerIp = ip || null;
      }
    } catch { /* not every model answers this */ }
    try {
      const d = await isapi(cfg.reader, '/ISAPI/System/deviceInfo', opts);
      if (d.status === 200) {
        health.readerModel = /<model>\s*([^<]+?)\s*</i.exec(d.text)?.[1] || null;
        health.readerSerial = /<serialNumber>\s*([^<]+?)\s*</i.exec(d.text)?.[1] || null;
      }
    } catch { /* not every model answers this */ }
    try {
      const c = await isapi(cfg.reader, '/ISAPI/System/time', opts), sent = now();
      const at = c.status === 200 && parseDeviceTime(/<localTime>\s*([^<]+?)\s*</i.exec(c.text)?.[1]);
      health.readerClockDiff = at ? Math.round((at.getTime() - sent.getTime()) / 1000) : null;
    } catch { /* not every model answers this */ }
  }

  function makeReport(t, extra = {}) {
    const logLines = tailFile(logFile) || recent;
    return {
      id: crypto.randomUUID(), at: t.toISOString(), version: RELAY_VERSION, host, started_at: startedAt.toISOString(),
      reader_url: cfg.reader.replace(/\/\/[^/@]*@/, '//'), reader_ok: health.readerOk, reader_ok_at: health.readerOkAt, reader_error: health.readerError && redact(health.readerError, secrets),
      reader_ip: health.readerIp, reader_dhcp: health.readerDhcp, reader_clock_diff_sec: health.readerClockDiff,
      reader_model: health.readerModel, reader_serial: health.readerSerial, relay_ip: localAddress(cfg.reader),
      cloud_ok_at: health.cloudOkAt, cloud_error: health.cloudError && redact(health.cloudError, secrets),
      last_run: health.lastRun, last_error: state.last_error ? redact(state.last_error, secrets) : null, quiet: isQuiet(t, cfg),
      queued: state.reports.length, log: logLines.map(l => redact(l, secrets)), ...extra,
    };
  }
  // A new report joins the ones kept on disk (at most REPORT_QUEUE_MAX; the oldest are dropped). Only the newest
  // keeps its log lines, so a long outage does not make a large upload.
  function addReport(t, extra = {}) {
    for (const old of state.reports) delete old.log;
    state.reports.push(makeReport(t, extra));
    if (state.reports.length > REPORT_QUEUE_MAX) state.reports.splice(0, state.reports.length - REPORT_QUEUE_MAX);
    lastReportAt = t.getTime();
    save();   // written at least once a minute; at once when sending fails (below)
  }
  // Sends the kept reports, oldest first. Not at night or on days off (the database sleeps then) unless force:
  // they wait until the morning.
  async function sendReports(t, { force = false } = {}) {
    if (reporting || !state.reports.length || (isQuiet(t, cfg) && !force)) return false;
    reporting = true; lastSendTry = t.getTime();
    try {
      while (state.reports.length) {
        const batch = state.reports.slice(0, 50);
        stats.reportCalls++;
        const res = await fetch(cfg.cloud + '/api/devices/report', { method: 'POST', signal: AbortSignal.timeout(20000),
          headers: { 'content-type': 'application/json', 'x-device-key': cfg.deviceKey }, body: JSON.stringify({ reports: batch }) });
        if (!res.ok) throw new Error(`The cloud refused the report (HTTP ${res.status}).`);
        state.reports.splice(0, batch.length);
        stats.reportsSent += batch.length;
      }
      cloudOk(now());
      save();
      return true;
    } catch (e) {
      health.cloudError = e.name === 'TimeoutError' ? 'No answer in time from the attendance system online (internet slow or down).' : /refused the report/.test(e.message) ? e.message
        : "Cannot reach the attendance system online (this computer's internet connection).";
      save(true);
      return false;
    } finally { reporting = false; }
  }
  // A report is due every HEARTBEAT_EVERY_MIN minutes outside quiet hours, and at once when the reader is lost or
  // found, the error changes, or the relay has just started.
  function reportDue(t) {
    const key = `${health.readerOk}|${state.last_error || ''}`;
    const changed = key !== lastReportKey;
    lastReportKey = key;
    return !lastReportAt || changed || (!isQuiet(t, cfg) && t.getTime() - lastReportAt >= cfg.heartbeatMin * 60000);
  }

  async function report(t, { force = false, extra = {} } = {}) { addReport(t, extra); return sendReports(t, { force }); }
  // After a new report, or once a minute while some are still waiting (the internet is down), they are sent.
  async function reportIfDue(t) {
    const fresh = reportDue(t);
    if (fresh) addReport(t);
    if (fresh || t.getTime() - lastSendTry >= 60000) await sendReports(t);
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
      const from = state.last_ok ? new Date(Date.parse(state.last_ok) - PULL_OVERLAP_MIN * 60000) : new Date(t.getTime() - (damaged ? Math.max(cfg.firstDays, RECOVER_DAYS) : cfg.firstDays) * 864e5);
      const list = await readReader(from, t).then(l => { health.readerOk = true; health.readerOkAt = t.toISOString(); health.readerError = null; state.reader_ok_at = health.readerOkAt; return l; },
        e => { health.readerOk = false; health.readerError = e.name === 'TimeoutError' || e.name === 'AbortError' ? `No answer in time from the reader at ${cfg.reader}.` : e.message; throw e; });
      stats.readerChecks++;
      const fresh = list.filter(p => !sent.has(p.key));
      const heartbeat = !fresh.length && !isQuiet(t, cfg) && t.getTime() - lastCloudAt >= cfg.heartbeatMin * 60000;
      let r = null;
      if (fresh.length || heartbeat) {
        r = await send(fresh).catch(e => { health.cloudError = e.name === 'TimeoutError' ? 'No answer in time from the attendance system online (internet slow or down).' : e.message; throw e; });
        lastCloudAt = t.getTime(); cloudOk(t);
        for (const p of fresh) sent.set(p.key, p.at.getTime());
        if (fresh.length) { stats.punchesSent += fresh.length; log(`Sent ${fresh.length} new punch${fresh.length === 1 ? '' : 'es'}; new in the cloud: ${r.saved}${r.unknown ? `, unknown IDs: ${r.unknown}` : ''}${r.refused ? `, refused: ${r.refused}` : ''}`); }
        else stats.heartbeats++;
      }
      // Forget what is older than the next search window.
      for (const [k, at] of sent) if (at < from.getTime() - 3600000) sent.delete(k);
      if (lastErr) { log('Working again: the reader and the cloud answer.'); lastErr = null; }
      state.last_ok = t.toISOString(); state.last_error = null; save(fresh.length > 0);
      health.lastRun = { at: t.toISOString(), fetched: list.length, sent: fresh.length };
      return { read: list.length, sent: fresh.length, heartbeat, result: r };
    } catch (e) {
      // Which side did not answer in time: the reader (asked first) or the cloud.
      const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
      problem(timeout ? (health.readerOk === false ? health.readerError : 'No answer in time from the attendance system online (internet slow or down).') : e.message);
      if (health.readerOk === false) health.lastRun = { at: now().toISOString(), fetched: null, sent: 0 };
      return null;
    } finally {
      // The report goes out whatever happened above: that is the point of it.
      const t = now();
      try {
        if (health.readerOk) await readSettings(t);
        await reportIfDue(t);
      } catch (e) { write('Report failed:', e.message); }
      fetching = false;
    }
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

  // Said once when the relay is stopped on purpose (Ctrl+C, a service stop), if the cloud can be reached in time.
  const stopping = () => report(now(), { force: true, extra: { stopping: true } });

  return { fetchOnce, tickOnce, maybeTick, report, stopping, stats, state, health };
}

// ---------- Running as a program ----------
// (Windows may spell the same path with a different drive-letter case, so the comparison ignores case.)
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  const cfg = settingsFrom(process.env);
  if (cfg.missing.length) { console.error('Missing in relay/.env: ' + cfg.missing.join(', ')); process.exit(1); }
  const relay = createRelay(cfg, { statePath: fileURLToPath(new URL('./state.json', import.meta.url)), logFile: fileURLToPath(new URL('../logs/relay.log', import.meta.url)) });
  const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
  log(`Relay started (version ${RELAY_VERSION} on ${os.hostname()}): reader ${cfg.reader} -> ${cfg.cloud}. Reader checked every ${cfg.fetchSec} s; the cloud is called for new punches, ` +
    `plus every ${cfg.heartbeatMin} min outside quiet hours (${cfg.quietFrom == null ? 'none' : process.env.QUIET_HOURS || '20:00-06:00'}${cfg.quietDays.length ? ', and all day on ' + cfg.quietDays.map(d => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]).join(', ') : ''}).`);
  relay.fetchOnce(); setInterval(relay.fetchOnce, cfg.fetchSec * 1000);
  relay.maybeTick(); setInterval(relay.maybeTick, 30000);
  // One line an hour says the relay is alive and what it did, instead of one line per check.
  let last = { ...relay.stats };
  setInterval(() => {
    const s = relay.stats, d = k => s[k] - last[k];
    log(`Last hour: ${d('readerChecks')} reader checks, ${d('punchesSent')} punches sent, ${d('heartbeats')} "still here" messages, ${d('ticks')} regular-work calls, ${d('reportsSent')} health reports sent${relay.state.reports?.length ? ` (${relay.state.reports.length} waiting for the internet)` : ''}.`);
    last = { ...s };
  }, 3600000);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { log('The relay is stopping.'); Promise.race([relay.stopping(), new Promise(r => setTimeout(r, 5000))]).finally(() => process.exit(0)); });
}
