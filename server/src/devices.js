// Fingerprint readers: understanding what a reader sends, refusing punches with an impossible time,
// keeping a log per reader, and working out whether each reader is connected (FR-49).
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
const tellHr = async (title, body, key) => {
  for (const h of await q("SELECT id FROM employees WHERE role IN ('hr', 'admin') AND active")) await notify(h.id, title, body, { key, link: '/settings?tab=Devices' });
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
export async function receive(dev, req, kind, list, payload = null) {
  const s = await getSettings(), now = Date.now();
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
async function workingWindow(date) {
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
  // A reader that sends a regular sign of life (heartbeats, or the ZKTeco polling) is offline as soon as that stops.
  const beats = dev.last_heartbeat_at && new Date(dev.last_sync_at) - new Date(dev.last_heartbeat_at) < 864e5;
  if (beats) return 'offline';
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
  return rows.map(d => { const state = stateOf(d, s, win); return { ...d, state, state_text: STATE_TEXT[state], online: state === 'online' || state === 'idle', alert_min: +s.device_alert_min }; });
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
