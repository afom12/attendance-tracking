// Fingerprint readers: understanding what a reader sends, refusing punches with an impossible time,
// keeping a log per reader, and working out whether each reader is connected (FR-49).
import net from 'node:net';
import crypto from 'node:crypto';
import { config } from './config.js';
import { q, q1, getSettings } from './db.js';
import { ingestPunches } from './engine.js';
import { local, today, weekdayOf, parseLocal, notify } from './util.js';

// ---------- Log ----------
// What happened on a reader, in words HR can act on. Repeats of the same quiet problem are written at most every 10 minutes.
export async function deviceLog(deviceId, level, code, message, detail = null, { quiet = false } = {}) {
  if (quiet && await q1("SELECT 1 FROM device_log WHERE device_id=$1 AND code=$2 AND at > now() - interval '10 minutes'", [deviceId, code])) return;
  await q('INSERT INTO device_log (device_id, level, code, message, detail) VALUES ($1,$2,$3,$4,$5)', [deviceId, level, code, message, detail && JSON.stringify(detail)]);
  if (level === 'error') await q('UPDATE devices SET last_error=$2, last_error_at=now() WHERE id=$1', [deviceId, message]);
}
// Reader problems go to IT (who looks after the readers) and the administrator. HR sees the effect on the
// Dashboard ("waiting for the reader") without being sent to a settings page it cannot open.
export const tellHr = async (title, body, key) => {
  for (const h of await q("SELECT id FROM employees WHERE role IN ('it_admin', 'admin') AND active")) await notify(h.id, title, body, { key, link: '/settings?tab=Devices' });
};
const stamp = d => { const l = local(d); return `${String(Math.floor(l.min / 60)).padStart(2, '0')}:${String(l.min % 60).padStart(2, '0')} on ${l.date}`; };
const span = ms => { const m = Math.round(ms / 60000); return m < 90 ? `${m} minutes` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`; };

// ---------- Times ----------
// A reader's time with a zone ("...+03:00" or "Z") is exact; without one it is the reader's own clock, which is East Africa Time.
export function parseDeviceTime(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const d = /(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? new Date(s) : parseLocal(s);
  return d && !isNaN(d) ? d : null;
}
// A punch from the future, or from long ago, means the reader's clock is wrong. It is refused (and
// written to the reader's log with its details, so nothing is lost) instead of becoming a wrong attendance record.
export function checkTime(at, s, now = Date.now()) {
  const ahead = at.getTime() - now, tolerance = +s.device_clock_tolerance_min * 60000, maxAge = +s.device_max_age_days * 864e5;
  if (ahead > tolerance) return { code: 'clock-ahead',
    message: `Punch refused: the reader's clock is ${span(ahead)} ahead of the real time. Set the date and time on the reader (or switch on its automatic time setting).` };
  if (maxAge > 0 && -ahead > maxAge) return { code: 'clock-old',
    message: `Punch refused: it is dated ${local(at).date}, more than ${s.device_max_age_days} days ago. The reader's clock may have been reset. If these are real old records, bring them in with the file import.` };
  return null;
}

// ---------- Contact ----------
// Every request from a registered reader passes here: it proves the reader is alive.
export async function contact(dev, req, { kind, punch = false, payload = null } = {}) {
  await q(`UPDATE devices SET last_sync_at = now(), kind = COALESCE($2, kind), last_ip = COALESCE($3, last_ip),
      last_punch_at = CASE WHEN $4 THEN now() ELSE last_punch_at END,
      last_heartbeat_at = CASE WHEN $4 THEN last_heartbeat_at ELSE now() END,
      last_payload = COALESCE($5, last_payload), status = 'online', offline_since = NULL WHERE id=$1`,
    [dev.id, kind || null, req?.ip || null, punch, payload ? String(payload).slice(0, 1500) : null]);
  if (dev.status === 'never') await deviceLog(dev.id, 'info', 'first-contact', 'The reader connected for the first time.');
  if (dev.status === 'offline') {
    const gone = dev.offline_since ? Date.now() - new Date(dev.offline_since).getTime() : 0;
    await deviceLog(dev.id, 'info', 'online', `The reader is connected again${gone ? ` after ${span(gone)}` : ''}.`);
    await tellHr('A fingerprint reader is connected again',
      `${dev.name} is back${gone ? ` after ${span(gone)}` : ''}. Punches made while it was not connected arrive only if the reader kept them and sends them again; check Team today, and import the reader's own record file for any day that looks incomplete.`,
      `device-online-${dev.id}-${dev.offline_since ? new Date(dev.offline_since).toISOString() : ''}`);
  }
  dev.status = 'online';
}

// Punches from a reader: check each time, store the good ones, log the refused ones.
// olderAllowed: HR chose the start date of a fetch on purpose, so old punches are expected; the age limit (which
// guards against a reader whose clock was reset) does not apply. Punches from the future are still refused.
export async function receive(dev, req, kind, list, payload = null, { olderAllowed = false } = {}) {
  const s0 = await getSettings(), now = Date.now(), s = olderAllowed ? { ...s0, device_max_age_days: '0' } : s0;
  const good = [], refused = [];
  let invalid = 0;
  for (const p of list) {
    if (!p.fingerprint_id || !(p.at instanceof Date) || isNaN(p.at)) { invalid++; continue; }
    const bad = checkTime(p.at, s, now);
    bad ? refused.push({ ...p, ...bad }) : good.push(p);
  }
  const r = await ingestPunches(good, { deviceId: dev.id });
  for (const p of refused)
    await deviceLog(dev.id, 'error', p.code, p.message, { fingerprint_id: String(p.fingerprint_id), time: p.at.toISOString() });
  if (invalid) await deviceLog(dev.id, 'warn', 'bad-line', `${invalid} punch${invalid === 1 ? '' : 'es'} had no fingerprint ID or no readable date and time, and ${invalid === 1 ? 'was' : 'were'} skipped.`, null, { quiet: true });
  if (r.unknown) await deviceLog(dev.id, 'warn', 'unknown-id', 'A punch came from a fingerprint ID that no employee has. Give that ID to the right employee (Employees), and the punch becomes their attendance.', null, { quiet: true });
  await contact(dev, req, { kind, punch: good.length > 0, payload });
  return { received: list.length, saved: r.saved, unknown: r.unknown, duplicates: good.length - r.saved, refused: refused.length, invalid };
}

// ---------- Hikvision "HTTP Listening" ----------
// The reader sends one request per event: usually multipart with a JSON part (and sometimes a picture),
// on some models plain JSON or XML. Only text parts are read. Returns what the message is:
//   punch      an access event with an employee number and a time
//   heartbeat  any other event the reader sends (door, alarm, heartbeat) or an empty request
//   unreadable something arrived that could not be understood
export function parseHik(body, contentType = '') {
  body = typeof body === 'string' ? body : '';
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  let texts = [body];
  if (boundary && body.includes('--' + boundary)) {
    texts = [];
    for (const part of body.split('--' + boundary)) {
      const cut = part.search(/\r?\n\r?\n/);
      if (cut < 0) continue;
      const head = part.slice(0, cut);
      if (/content-type:\s*(image|application\/octet-stream)/i.test(head)) continue;   // the picture
      texts.push(part.slice(cut).trim());
    }
  }
  const sample = texts.join('\n').trim().slice(0, 1500);
  if (!sample) return { type: 'heartbeat', sample: null };
  for (const t of texts) {
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b <= a) continue;
    let ev;
    try { ev = JSON.parse(t.slice(a, b + 1)); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    const ace = ev.AccessControllerEvent && typeof ev.AccessControllerEvent === 'object' ? ev.AccessControllerEvent : {};
    const who = ace.employeeNoString ?? (ace.employeeNo != null ? String(ace.employeeNo) : null);
    const at = parseDeviceTime(ev.dateTime);
    const info = { eventType: ev.eventType ?? null, major: ace.majorEventType ?? null, sub: ace.subEventType ?? null };
    if (who && String(who).trim() && at) return { type: 'punch', who: String(who).trim(), at, sample, ...info };
    if (who && !at) return { type: 'unreadable', why: 'The message has an employee number but no readable date and time.', sample, ...info };
    return { type: 'heartbeat', sample, ...info };
  }
  // Not JSON: the same fields as quoted text or XML tags.
  const pick = name => (new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`).exec(sample) || new RegExp(`<${name}>([^<]+)</${name}>`).exec(sample) || [])[1];
  const who = pick('employeeNoString'), at = parseDeviceTime(pick('dateTime')), eventType = pick('eventType') ?? null;
  if (who && at) return { type: 'punch', who: who.trim(), at, sample, eventType };
  if (who) return { type: 'unreadable', why: 'The message has an employee number but no readable date and time.', sample, eventType };
  if (eventType || pick('dateTime')) return { type: 'heartbeat', sample, eventType };
  return { type: 'unreadable', why: 'The message is not in a form this system knows.', sample };
}
export async function receiveHik(dev, req) {
  const m = parseHik(req.body, req.headers['content-type']);
  if (m.type === 'punch') return receive(dev, req, 'hikvision', [{ fingerprint_id: m.who, at: m.at }], m.sample);
  await contact(dev, req, { kind: 'hikvision', payload: m.sample });
  if (m.type === 'unreadable')
    await deviceLog(dev.id, 'warn', 'unreadable', `The reader sent a message that could not be understood. ${m.why} The message is kept under "Last message" so it can be checked.`, null, { quiet: true });
  return null;
}

// ---------- Health ----------
// The working hours of today across all schedules, or null when nobody is due to work.
export async function workingWindow(date) {
  if (await q1('SELECT 1 FROM holidays WHERE date=$1', [date])) return null;
  const w = await q1(`SELECT min(start_min) AS start, max(end_min) AS "end" FROM (
      SELECT start_min, end_min FROM shift_days WHERE weekday=$1 UNION ALL SELECT start_min, end_min FROM employee_days WHERE weekday=$1) x`, [weekdayOf(date)]);
  return w?.start == null ? null : w;
}
// online   heard from recently
// idle     a reader that only speaks when someone punches, and nobody was expected to
// offline  silent when it should not be
// never    registered, never heard from
export function stateOf(dev, s, win, now = new Date()) {
  if (!dev.last_sync_at) return 'never';
  const quiet = now - new Date(dev.last_sync_at), limit = +s.device_alert_min * 60000;
  if (!(limit > 0) || quiet <= limit) return 'online';
  // A reader that sends a regular sign of life (heartbeats, the ZKTeco polling, or the office relay) is offline as
  // soon as that stops during working hours. Outside them it is "idle": the office relay computer is switched off
  // at night and on days off, which is not a fault (it used to raise a false alarm every night). If it is still
  // silent once the working day has started, the alarm comes then.
  const beats = dev.last_heartbeat_at && new Date(dev.last_sync_at) - new Date(dev.last_heartbeat_at) < 864e5;
  if (beats) {
    if (!win) return 'idle';
    const m = local(now).min;
    return m >= win.start && m <= win.end + 60 ? 'offline' : 'idle';
  }
  // A reader that speaks only when someone punches: silence is a fault only once people should have arrived.
  if (!win) return 'idle';
  const l = local(now), since = local(dev.last_sync_at);
  const arrived = l.min >= win.start + limit / 60000 && l.min <= win.end + 60;
  const heardToday = since.date === l.date && since.min >= win.start - 120;
  return arrived && !heardToday ? 'offline' : 'idle';
}
const STATE_TEXT = { online: 'Connected', idle: 'Waiting for the next punch', offline: 'Not connected', never: 'Never connected' };

export async function devicesHealth() {
  const s = await getSettings(), t = today(), win = await workingWindow(t), dayStart = new Date(Date.parse(t + 'T00:00:00Z') - 180 * 60000);
  const rows = await q(`SELECT d.*, b.name AS branch,
      (SELECT count(*)::int FROM punches p WHERE p.device_id = d.id AND p.punched_at >= $1) AS punches_today,
      (SELECT count(*)::int FROM punches p WHERE p.device_id = d.id AND p.punched_at >= $1::timestamptz - interval '6 days') AS punches_week,
      (SELECT count(DISTINCT p.fingerprint_id)::int FROM punches p WHERE p.device_id = d.id AND p.employee_id IS NULL) AS unknown_ids,
      (SELECT count(*)::int FROM device_log l WHERE l.device_id = d.id AND l.level = 'error' AND l.at > now() - interval '24 hours') AS errors_day
    FROM devices d LEFT JOIN branches b ON b.id = d.branch_id ORDER BY d.name`, [dayStart]);
  return rows.map(d => {
    // A reader the server cannot reach on the office network cannot be sending, whatever it last said.
    const unreachable = d.reachable === false && d.unreachable_told;
    const state = unreachable ? 'offline' : stateOf(d, s, win);
    // The reader's password never leaves the server; the screen only learns whether one is saved.
    const { pull_secret, ...rest } = d;
    return { ...rest, pull_password_saved: !!pull_secret, state, state_text: unreachable ? 'Cannot be reached' : STATE_TEXT[state], unreachable,
      online: state === 'online' || state === 'idle', alert_min: +s.device_alert_min };
  });
}

// ---------- Local network check ----------
// The server knocks on the reader's door every minute. This works only when the server sits on the same
// office network as the reader (or one routed to it), which is how Trade Ethiopia runs it.
// Only private office addresses are accepted, so the server cannot be used to probe machines elsewhere.
// A web port other than 80 may follow the address (192.168.100.44:8080), for readers whose port was changed.
export function localIp(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const [a, b, c, d] = m.slice(1, 5).map(Number), port = m[5] ? Number(m[5]) : 80;
  if ([a, b, c, d].some(n => n > 255) || d === 0 || d === 255 || port < 1 || port > 65535) return null;
  const office = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return office ? [a, b, c, d].join('.') + (port === 80 ? '' : ':' + port) : null;
}
// Any answer on the reader's web port, even "refused", means the reader is switched on and on the network.
// No answer within the time limit means it is not.
export function probe(addr, port, timeoutMs = 3000) {
  const [ip, own] = String(addr).split(':');
  port ??= own ? Number(own) : 80;
  return new Promise(resolve => {
    const sock = net.connect({ host: ip, port });
    const done = ok => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', e => done(e.code === 'ECONNREFUSED'));
  });
}
// One missed answer is not an outage (a busy network, a reader restarting): HR is told after this long.
export const UNREACHABLE_GRACE_MIN = 3;

// Store one result and tell HR about a change. Returns the reader's new local state.
export async function recordReach(d, ok, now = new Date()) {
  if (ok) {
    await q('UPDATE devices SET reachable = true, reach_checked_at = $2, unreachable_since = NULL, unreachable_told = false WHERE id=$1', [d.id, now]);
    if (d.reachable === null) await deviceLog(d.id, 'info', 'local-ok', `The reader answers on the office network at ${d.local_ip}.`);
    else if (d.reachable === false && d.unreachable_told) {
      const gone = d.unreachable_since ? now - new Date(d.unreachable_since) : 0;
      await deviceLog(d.id, 'info', 'local-back', `The reader answers on the office network again${gone ? ` after ${span(gone)}` : ''}.`);
      await tellHr('A fingerprint reader is back on the office network',
        `${d.name} (${d.local_ip}) answers again${gone ? ` after ${span(gone)}` : ''}. Punches made while it was unreachable arrive only if the reader kept them and sends them again; check Team today, and import the reader's own record file for any day that looks incomplete.`,
        `device-local-back-${d.id}-${new Date(d.unreachable_since || now).toISOString()}`);
    }
    return { reachable: true, checked_at: now, unreachable_since: null };
  }
  const since = d.reachable === false && d.unreachable_since ? new Date(d.unreachable_since) : now;
  let told = d.reachable === false && d.unreachable_told;
  if (!told && now - since >= UNREACHABLE_GRACE_MIN * 60000) {
    told = true;
    const msg = `The reader at ${d.local_ip} has not answered on the office network since ${stamp(since)}.`;
    await deviceLog(d.id, 'error', 'local-down', `${msg} Check its power and network cable, and that this server is still connected to the reader's network.`);
    await tellHr('A fingerprint reader cannot be reached',
      `${d.name}: ${msg} Punches cannot arrive while it is unreachable. Check the reader's power and its network cable, and that the computer running this system is still on the same network. Staff can check in by phone until it is back.`,
      `device-local-down-${d.id}-${since.toISOString()}`);
  }
  await q('UPDATE devices SET reachable = false, reach_checked_at = $2, unreachable_since = $3, unreachable_told = $4 WHERE id=$1', [d.id, now, since, told]);
  return { reachable: false, checked_at: now, unreachable_since: since };
}

// Run every minute by the server: check every reader that has a local address. The checks run side by side,
// so one silent reader does not hold up the others.
let checking = false;
export async function checkReaders({ probeFn = probe, now } = {}) {
  if (checking) return [];
  checking = true;
  try {
    const rows = await q('SELECT * FROM devices WHERE local_ip IS NOT NULL');
    const answers = await Promise.all(rows.map(d => probeFn(d.local_ip).catch(() => false)));
    const out = [];
    for (let i = 0; i < rows.length; i++) out.push({ id: rows[i].id, ...(await recordReach(rows[i], answers[i], now || new Date())) });
    return out;
  } finally { checking = false; }
}

// ---------- Fetching punches from the reader (Hikvision ISAPI) ----------
// Instead of waiting for the reader to send (HTTP Listening), the server asks the reader for its
// stored access events every few minutes. The reader always asks for its login first, so this needs the
// reader's username and password, kept encrypted. Because it asks "everything since the last fetch",
// punches made while this server was switched off are collected too, as long as the reader kept them.
// NOT YET TESTED ON THE REAL READER: built from Hikvision's ISAPI description and tested against a
// simulated reader (test/devices.js).

// The password is encrypted with a key made from JWT_SECRET. If JWT_SECRET changes, it can no longer be
// read and HR is asked to enter it again; nothing worse happens.
const secretKey = () => crypto.createHash('sha256').update(config.jwtSecret + ':reader-password').digest();
export function sealSecret(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map(b => b.toString('base64url')).join('.');
}
export function openSecret(sealed) {
  try {
    const [iv, tag, body] = String(sealed).split('.').map(s => Buffer.from(s, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch { return null; }
}

// Hikvision readers use HTTP Digest login: the first request is refused with a challenge, the second answers it.
const md5 = s => crypto.createHash('md5').update(s).digest('hex');
function digestHeader(www, { user, pass, method, uri }) {
  const f = {};
  for (const m of www.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) f[m[1].toLowerCase()] = m[2] ?? m[3];
  const qop = (f.qop || '').split(',').map(s => s.trim()).includes('auth') ? 'auth' : null;
  const nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex');
  const ha1 = md5(`${user}:${f.realm}:${pass}`), ha2 = md5(`${method}:${uri}`);
  const response = qop ? md5(`${ha1}:${f.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${f.nonce}:${ha2}`);
  return `Digest username="${user}", realm="${f.realm}", nonce="${f.nonce}", uri="${uri}", response="${response}"` +
    (f.algorithm ? `, algorithm=${f.algorithm}` : '') + (f.opaque ? `, opaque="${f.opaque}"` : '') + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : '');
}
export async function isapi(base, path, { user, pass, method = 'GET', body = null, timeoutMs = 10000 } = {}) {
  const opts = () => ({ method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
  let r = await fetch(base + path, opts());
  const www = r.headers.get('www-authenticate') || '';
  if (r.status === 401 && www) {
    await r.arrayBuffer().catch(() => {});
    const o = opts();
    o.headers.authorization = /^digest/i.test(www) ? digestHeader(www, { user, pass, method, uri: path }) : 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
    r = await fetch(base + path, o);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* XML or empty */ }
  return { status: r.status, text, json };
}
// What a refused login means, in words HR can act on. A locked reader says when it unlocks.
function loginProblem(text) {
  const unlock = /unlockTime"?\s*[:>]\s*"?(\d+)/i.exec(text)?.[1], left = /retryLoginTime"?\s*[:>]\s*"?(\d+)/i.exec(text)?.[1];
  if (/lockStatus"?\s*[:>]\s*"?lock\b/i.test(text) || (unlock && +unlock > 0))
    return `The reader has locked its login after too many wrong passwords${unlock ? `; it unlocks in about ${Math.ceil(+unlock / 60)} minutes` : ''}. Do not try again until then.`;
  return `The reader refused the username or password${left ? ` (${left} tries left before it locks)` : ''}. Enter the reader's web login again.`;
}

// The reader's own clock is East Africa Time; it is asked for times in that zone.
const eatText = d => new Date(new Date(d).getTime() + 180 * 60000).toISOString().slice(0, 19) + '+03:00';
export const PULL_PAGE = 30, PULL_MAX_PAGES = 200, PULL_OVERLAP_MIN = 10;

// Fetch one reader's punches from `from` (default: where the last fetch stopped, or the last 24 hours) until now.
// Each fetch starts a little before the last one ended, in case the reader stored an event late; the same punch is only ever stored once.
export async function pullReader(d, { base, from, now = new Date() } = {}) {
  base ||= `http://${d.local_ip}`;
  const start = from || (d.pull_from ? new Date(d.pull_from) : new Date(now.getTime() - 864e5));
  const failed = async (message, { stop = false, detail = null } = {}) => {
    await q('UPDATE devices SET last_pull_at = $2, last_pull_error = $3, pull_enabled = pull_enabled AND NOT $4 WHERE id=$1', [d.id, now, message, stop]);
    await deviceLog(d.id, stop ? 'error' : 'warn', 'pull-failed', message, detail, { quiet: !stop });
    return { ok: false, error: message, stopped: stop };
  };
  const pass = openSecret(d.pull_secret);
  if (!d.pull_user || pass == null) return failed("The reader's password is not saved, or can no longer be read. Enter the reader's web login again.", { stop: true });

  // Each day's search includes both its first and last second, so a punch on the second where one day
  // ends and the next begins comes back twice. Keep it once, so it is not counted or refused twice.
  const list = [], kept = new Set();
  try {
    // One search per day. Seen on the real reader (DS-K1T341AMF): one long search stopped part-way and
    // reported nothing more, losing three weeks. Short searches each stay well under that limit.
    for (let from_ = start; from_ < now; ) {
      const to = new Date(Math.min(now.getTime(), from_.getTime() + 864e5)), searchID = crypto.randomUUID();
      let pos = 0;
      for (let page = 0; page < PULL_MAX_PAGES; page++) {
        const r = await isapi(base, '/ISAPI/AccessControl/AcsEvent?format=json', { user: d.pull_user, pass, method: 'POST',
          body: { AcsEventCond: { searchID, searchResultPosition: pos, maxResults: PULL_PAGE, major: 5, minor: 0, startTime: eatText(from_), endTime: eatText(to) } } });
        // A refused login stops automatic fetching: trying a wrong password every few minutes would keep the reader locked.
        if (r.status === 401) return failed(loginProblem(r.text) + ' Automatic fetching is paused until the login is saved again.', { stop: true });
        const ev = r.json?.AcsEvent;
        if (r.status !== 200 || !ev) return failed(`The reader gave an answer this system does not understand (HTTP ${r.status}). This model may not offer event search; use HTTP Listening or the file import instead.`, { detail: { answer: r.text.slice(0, 500) } });
        const info = Array.isArray(ev.InfoList) ? ev.InfoList : [];
        for (const e of info) {
          const who = e.employeeNoString ?? (e.employeeNo != null ? String(e.employeeNo) : null), at = parseDeviceTime(e.time);
          const key = who && at ? `${String(who).trim()}|${at.getTime()}` : null;
          if (key && String(who).trim() && !kept.has(key)) { kept.add(key); list.push({ fingerprint_id: String(who).trim(), at }); }
        }
        pos += info.length;
        if (ev.responseStatusStrg !== 'MORE' || !info.length) break;
      }
      from_ = to;
    }
  } catch (e) {
    const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
    return failed(`Could not ${timeout ? 'get an answer from' : 'reach'} the reader at ${d.local_ip}. Check its power and network cable, and that this computer is on the reader's network.`);
  }
  const r = await receive(d, null, 'hikvision', list, null, { olderAllowed: !!from });
  const next = new Date(Math.max(start.getTime(), now.getTime() - PULL_OVERLAP_MIN * 60000));
  await q('UPDATE devices SET pull_from = $2, last_pull_at = $3, last_pull_ok_at = $3, last_pull_error = NULL, last_pull_saved = $4 WHERE id=$1', [d.id, next, now, r.saved]);
  if (d.last_pull_error) await deviceLog(d.id, 'info', 'pull-ok', 'Fetching punches from the reader works again.');
  return { ok: true, from: start, ...r };
}

// The people registered on the reader: its "Employee No." (the fingerprint ID in this system) and name.
// Used to add the real staff to this system without typing them in. Throws an Error with a plain message.
export async function readerPeople(d, { base } = {}) {
  base ||= `http://${d.local_ip}`;
  const pass = openSecret(d.pull_secret);
  if (!d.local_ip || !d.pull_user || pass == null) throw Object.assign(new Error("Enter the reader's address and web login first."), { status: 400 });
  const people = [], searchID = crypto.randomUUID();
  let pos = 0;
  for (let page = 0; page < 200; page++) {
    let r;
    try {
      r = await isapi(base, '/ISAPI/AccessControl/UserInfo/Search?format=json', { user: d.pull_user, pass, method: 'POST',
        body: { UserInfoSearchCond: { searchID, searchResultPosition: pos, maxResults: PULL_PAGE } } });
    } catch { throw Object.assign(new Error(`Could not reach the reader at ${d.local_ip}.`), { status: 400 }); }
    if (r.status === 401) throw Object.assign(new Error(loginProblem(r.text)), { status: 400 });
    const s = r.json?.UserInfoSearch;
    if (r.status !== 200 || !s) throw Object.assign(new Error(`The reader gave an answer this system does not understand (HTTP ${r.status}).`), { status: 400 });
    const list = Array.isArray(s.UserInfo) ? s.UserInfo : [];
    for (const u of list) {
      const no = String(u.employeeNo ?? '').trim();
      if (no) people.push({ fingerprint_id: no, name: String(u.name ?? '').trim() });
    }
    pos += list.length;
    if (s.responseStatusStrg !== 'MORE' || !list.length) break;
  }
  return people;
}

// Run every two minutes by the server, for each reader with fetching switched on.
let pulling = false;
export async function pullReaders() {
  if (pulling) return [];
  pulling = true;
  try {
    const out = [];
    for (const d of await q('SELECT * FROM devices WHERE pull_enabled AND local_ip IS NOT NULL')) out.push({ id: d.id, ...(await pullReader(d)) });
    return out;
  } finally { pulling = false; }
}

// Run by the scheduler: tell HR once when a reader goes quiet, and keep the log from growing for ever.
export async function deviceAlerts(s) {
  const win = await workingWindow(today());
  for (const d of await q('SELECT * FROM devices')) {
    if (stateOf(d, s, win) !== 'offline' || d.status === 'offline') continue;
    await q("UPDATE devices SET status = 'offline', offline_since = last_sync_at WHERE id=$1", [d.id]);
    const msg = `Nothing has been heard from the reader since ${stamp(d.last_sync_at)}.`;
    await deviceLog(d.id, 'error', 'offline', `${msg} Check its power and its network cable or Wi-Fi.`);
    await tellHr('A fingerprint reader is not connected',
      `${d.name}: ${msg} Punches are not arriving. Check the reader's power and network. Until it is back, staff can check in by phone, and the reader's own record file can be imported afterwards (Settings > Fingerprint readers).`,
      `device-offline-${d.id}-${new Date(d.last_sync_at).toISOString()}`);
  }
  await q("DELETE FROM device_log WHERE at < now() - interval '60 days'");
}
