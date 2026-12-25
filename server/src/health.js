// System health: where the chain office computer -> reader -> internet -> punches -> attendance is broken, in
// plain words, for the IT admin (page "System health", IT admin and administrator only).
//
// The office relay sends a report every few minutes, also when the reader does not answer (storeReports). The
// check (checkHealth) turns those reports and the punches into six cards, writes a timeline, and tells IT once
// when a card turns red during working hours, and again when it is fixed.
//
// The check must also run when the office computer is off, because then the relay no longer starts the cloud's
// regular work (/api/cron/tick). So it also runs, at most once a minute, when an IT admin or administrator opens
// any page (menu counts) and when a page polls /live/version: someone with the system open is enough.
import { q, q1 } from './db.js';
import { workingWindow } from './devices.js';
import { local, addDays, notify } from './util.js';

// The relay version this server expects. Reports from an older relay show "update the relay" under Settings check.
export const RELAY_VERSION = '2026-12-25.2';
export const KEEP_DAYS = 30;
export const SILENT_MIN = 10;          // no report for this long during working hours = the office computer is red
export const READER_DOWN_MIN = 3;      // the reader not answering for this long during working hours = red
export const LATE_REPORT_MIN = 3;      // a report that arrives this much after it was made was kept during an outage
export const CLOCK_TOLERANCE_SEC = 120;
export const NO_PUNCH_AFTER_MIN = 120; // no punch at all this long after the working day started = red
export const UNPROCESSED_AFTER_MIN = 2;
const CHECK_EVERY_MS = 60000;

// ---------- Keeping passwords and keys out ----------
// Everything that leaves the office computer or reaches the page passes here. The relay does the same before
// sending; this is the second net. Known secrets are replaced wherever they appear, and anything that looks like
// "password=...", "key: ...", "Bearer ..." or a web address with a login in it is hidden.
const PATTERNS = [
  [/\b(Bearer|Basic|Digest)\s+[^\s,;"']+/gi, '$1 [hidden]'],
  [/\b([A-Z0-9_]*(?:PASS|PASSWORD|PWD|SECRET|KEY|TOKEN)[A-Z0-9_]*)\s*([=:])\s*("?)[^\s"',;]+\3/gi, '$1$2[hidden]'],
  [/\b(password|passwd|pass|pwd|secret|api[_-]?key|device[_-]?key|token)(\s*[=:]\s*|\s+is\s+)("?)[^\s"',;]+\3/gi, '$1$2[hidden]'],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[hidden]@'],
  [/\b(x-device-key|authorization)("?\s*[:=]\s*"?)[^\s"',;]+/gi, '$1$2[hidden]'],
];
export function redact(text, secrets = []) {
  let t = String(text ?? '');
  for (const s of secrets) if (s && String(s).length >= 4) t = t.split(String(s)).join('[hidden]');
  for (const [re, to] of PATTERNS) t = t.replace(re, to);
  return t;
}
const serverSecrets = dev => [dev?.api_key, process.env.CRON_SECRET, process.env.JWT_SECRET, process.env.DATABASE_URL].filter(Boolean);

// ---------- Small helpers ----------
const pad = n => String(Math.floor(n)).padStart(2, '0');
const hm = d => { const l = local(d); return `${pad(l.min / 60)}:${pad(l.min % 60)}`; };
// "07:52", "yesterday 17:55", "17:55 on 2026-12-20"
export function when(d, now = new Date()) {
  if (!d) return 'never';
  const l = local(d), n = local(now);
  if (l.date === n.date) return hm(d);
  if (l.date === addDays(n.date, -1)) return `yesterday ${hm(d)}`;
  return `${hm(d)} on ${l.date}`;
}
export function ago(d, now = new Date()) {
  if (!d) return 'never';
  const m = Math.round((now - new Date(d)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  const days = Math.round(m / 1440);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
const minutesSince = (d, now) => (d ? (now - new Date(d)) / 60000 : Infinity);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const punches = n => `${n} punch${n === 1 ? '' : 'es'}`;
const str = (v, max = 300) => (v == null || v === '' ? null : String(v).slice(0, max));
const time = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; };
const int = v => (Number.isFinite(+v) && v !== null && v !== '' ? Math.round(+v) : null);
const bool = v => (v === true || v === false ? v : null);
// The reader's address without any login that might have been written into it.
const cleanUrl = v => str(v, 200)?.replace(/\/\/[^/@\s]*@/, '//');

export async function event(kind, level, message, detail = null, at = new Date()) {
  await q('INSERT INTO health_events (at, kind, level, message, detail) VALUES ($1,$2,$3,$4,$5)', [at, kind, level, message, detail]);
}
const getState = async key => (await q1('SELECT value FROM health_state WHERE key=$1', [key]))?.value ?? null;
const setState = (key, value) => q(`INSERT INTO health_state (key, value, updated_at) VALUES ($1,$2,now())
  ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [key, JSON.stringify(value)]);

// ---------- Reports from the relay ----------
// Takes one report or a list (the ones kept while the internet was down come together, oldest first).
// Each report is stored once (report_id), so a batch sent twice is harmless. Changes become timeline lines.
export async function storeReports(dev, body, receivedAt = new Date()) {
  const list = (Array.isArray(body?.reports) ? body.reports : body && typeof body === 'object' && body.id ? [body] : [])
    .filter(r => r && typeof r === 'object' && str(r.id, 80) && time(r.at)).slice(0, 100)
    .sort((a, b) => time(a.at) - time(b.at));
  const secrets = serverSecrets(dev);
  let stored = 0, late = [];
  for (const r of list) {
    const at = time(r.at) > receivedAt ? receivedAt : time(r.at);   // a computer clock ahead of real time cannot date a report in the future
    const log = Array.isArray(r.log) ? r.log.slice(-20).map(l => redact(str(l, 400) || '', secrets)) : null;
    const row = {
      version: str(r.version, 40), host: str(r.host, 80), started_at: time(r.started_at), stopping: r.stopping === true, quiet: r.quiet === true,
      reader_url: cleanUrl(r.reader_url), reader_ok: bool(r.reader_ok), reader_ok_at: time(r.reader_ok_at), reader_error: str(r.reader_error && redact(r.reader_error, secrets)),
      reader_ip: str(r.reader_ip, 60), reader_dhcp: bool(r.reader_dhcp), reader_clock_diff_sec: int(r.reader_clock_diff_sec),
      cloud_ok_at: time(r.cloud_ok_at), cloud_error: str(r.cloud_error && redact(r.cloud_error, secrets)),
      run_at: time(r.last_run?.at), fetched: int(r.last_run?.fetched), sent: int(r.last_run?.sent), queued: int(r.queued),
      last_error: str(r.last_error && redact(r.last_error, secrets)),
      relay_ip: str(r.relay_ip, 60), reader_model: str(r.reader_model, 80), reader_serial: str(r.reader_serial, 80),
    };
    const prev = await q1('SELECT * FROM relay_reports WHERE at <= $1 ORDER BY at DESC, id DESC LIMIT 1', [at]);
    const ins = await q1(`INSERT INTO relay_reports (device_id, report_id, at, received_at, version, host, started_at, stopping, quiet, reader_url, reader_ok,
        reader_ok_at, reader_error, reader_ip, reader_dhcp, reader_clock_diff_sec, cloud_ok_at, cloud_error, run_at, fetched, sent, queued, last_error, log,
        relay_ip, reader_model, reader_serial)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) ON CONFLICT (report_id) DO NOTHING RETURNING id`,
      [dev.id, str(r.id, 80), at, receivedAt, row.version, row.host, row.started_at, row.stopping, row.quiet, row.reader_url, row.reader_ok, row.reader_ok_at,
        row.reader_error, row.reader_ip, row.reader_dhcp, row.reader_clock_diff_sec, row.cloud_ok_at, row.cloud_error, row.run_at, row.fetched, row.sent,
        row.queued, row.last_error, log ? JSON.stringify(log) : null, row.relay_ip, row.reader_model, row.reader_serial]);
    if (!ins) continue;
    stored++;
    if (receivedAt - at > LATE_REPORT_MIN * 60000) late.push(at);
    await reportEvents(prev, { ...row, at }, receivedAt);
  }
  if (late.length) {
    const from = late[0], to = late.at(-1);
    await event('cloud_unreachable', 'warn', `The office computer could not reach the attendance system online from ${when(from, receivedAt)} to ${when(to, receivedAt)} `
      + `(internet down or too slow). It kept ${plural(late.length, 'report')} and sent ${late.length === 1 ? 'it' : 'them'} when the connection was back at ${when(receivedAt, receivedAt)}.`,
    { from, to, reports: late.length }, receivedAt);
  }
  return { stored, received: list.length };
}

// What changed since the relay's previous report, as timeline lines.
async function reportEvents(prev, r, now) {
  const on = r.host ? ` on ${r.host}` : '';
  if (!prev || (r.started_at && +new Date(prev.started_at || 0) !== +r.started_at))
    await event('relay_started', 'info', `The relay started${on}${r.version ? ` (version ${r.version})` : ''}${r.started_at ? ` at ${when(r.started_at, now)}` : ''}.`, { version: r.version, host: r.host }, r.at);
  if (r.stopping) await event('relay_stopped', 'warn', `The relay was stopped${on}. It starts again by itself (at the next start of the computer, or within 5 minutes through the scheduled task).`, null, r.at);
  if (r.reader_ok === false && prev?.reader_ok !== false)
    await event('reader_lost', 'error', `The relay cannot reach the fingerprint reader at ${r.reader_url || 'its address'}: ${r.reader_error || r.last_error || 'no answer'}`, { reader_url: r.reader_url }, r.at);
  if (r.reader_ok === true && prev?.reader_ok === false) await event('reader_found', 'ok', `The fingerprint reader at ${r.reader_url || 'its address'} answers again.`, null, r.at);
  if (prev?.reader_url && r.reader_url && prev.reader_url !== r.reader_url)
    await event('address_changed', 'warn', `The reader address in the relay's settings changed from ${prev.reader_url} to ${r.reader_url}.`, { from: prev.reader_url, to: r.reader_url }, r.at);
  if (prev?.reader_ip && r.reader_ip && prev.reader_ip !== r.reader_ip)
    await event('address_changed', 'warn', `The fingerprint reader's own IP address changed from ${prev.reader_ip} to ${r.reader_ip}${r.reader_dhcp ? ' (it gets its address automatically: DHCP)' : ''}.`, { from: prev.reader_ip, to: r.reader_ip }, r.at);
}

// ---------- Facts ----------
// Everything the cards need, read in one go. Never the devices' keys or passwords.
export async function gatherFacts(now = new Date(), { win } = {}) {
  const t = local(now).date, dayStart = new Date(Date.parse(t + 'T00:00:00Z') - 180 * 60000);
  const latest = await q1('SELECT * FROM relay_reports ORDER BY at DESC, id DESC LIMIT 1');
  const lastReceived = (await q1('SELECT max(received_at) AS at FROM relay_reports')).at;
  // An older relay sends no reports, only its "still here" push (which needs the reader to answer).
  const devices = await q(`SELECT id, name, kind, last_sync_at, last_heartbeat_at, last_punch_at, status FROM devices ORDER BY id`);
  const pushAt = devices.filter(d => d.kind === 'api').map(d => d.last_sync_at).filter(Boolean).sort((a, b) => b - a)[0] || null;
  const punches = await q1(`SELECT (SELECT max(received_at) FROM punches WHERE device_id IS NOT NULL) AS last_received,
      (SELECT max(punched_at) FROM punches WHERE device_id IS NOT NULL) AS last_punched,
      (SELECT count(*)::int FROM punches WHERE device_id IS NOT NULL AND punched_at >= $1) AS today`, [dayStart]);
  const unknown = await q(`SELECT fingerprint_id, count(*)::int AS punches, max(punched_at) AS last_at FROM punches
      WHERE employee_id IS NULL AND punched_at > $1::timestamptz - interval '30 days' GROUP BY fingerprint_id ORDER BY max(punched_at) DESC`, [now]);
  // A punch of a known employee always gives that day an attendance row (engine.js computeDay). A punch without one
  // was stored but not worked out: processing failed or stopped half-way.
  const unprocessed = await q1(`SELECT count(*)::int AS n, min(p.received_at) AS oldest FROM punches p
      WHERE p.employee_id IS NOT NULL AND p.received_at > $1::timestamptz - interval '7 days' AND p.received_at < $1::timestamptz - make_interval(mins => $2)
        AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = p.employee_id AND a.date = (p.punched_at AT TIME ZONE 'Africa/Addis_Ababa')::date)`,
  [now, UNPROCESSED_AFTER_MIN]);
  const processedAt = (await getState('processed_at'))?.at || null;
  const recalc = await q1(`SELECT l.created_at AS at, e.full_name AS by, l.new_value FROM audit_log l LEFT JOIN employees e ON e.id = l.user_id
      WHERE l.action = 'reprocess' ORDER BY l.id DESC LIMIT 1`).catch(() => null);
  const addresses = await q1(`SELECT array_remove(array_agg(DISTINCT reader_url), NULL) AS urls, array_remove(array_agg(DISTINCT reader_ip), NULL) AS ips
      FROM relay_reports WHERE at > $1::timestamptz - interval '30 days'`, [now]);
  const outage = await q1(`SELECT at, message FROM health_events WHERE kind = 'cloud_unreachable' AND at > $1::timestamptz - interval '24 hours' ORDER BY at DESC LIMIT 1`, [now]);
  return {
    now, win: win !== undefined ? win : await workingWindow(t), latest, lastReceived, pushAt, devices, punches, unknown,
    unprocessed, processedAt, recalc, addresses: { urls: addresses.urls || [], ips: addresses.ips || [] }, outage,
  };
}

// ---------- The six cards ----------
// Pure: the same facts always give the same cards (tested in test/health.js).
// status: green (fine), amber (have a look), red (punches are not arriving or not counted), grey (cannot tell:
// a step before it is broken, or the office is closed).
export function computeHealth(f) {
  const now = f.now, l = local(now), win = f.win;
  const inWork = !!win && l.min >= win.start && l.min <= win.end;
  const latest = f.latest;
  const contact = [f.lastReceived, f.pushAt].filter(Boolean).map(d => new Date(d)).sort((a, b) => b - a)[0] || null;
  const silentMin = minutesSince(contact, now);
  const cards = [];

  // 1. Office computer (relay)
  const relay = { key: 'relay', step: 1, title: 'Office computer (relay)' };
  relay.means = 'The office computer runs the relay: it reads the fingerprint reader every 10 seconds and sends the punches to the attendance system online.';
  if (!contact) {
    Object.assign(relay, { status: inWork ? 'red' : 'amber', headline: 'The office computer has never reported.',
      todo: 'Install the relay on the office computer (relay-update.zip, then install-relay-task.cmd), so that it starts by itself.' });
  } else if (silentMin > SILENT_MIN) {
    const stopped = latest?.stopping && +new Date(latest.received_at) >= +contact - 1000;
    Object.assign(relay, inWork
      ? { status: 'red', headline: `The office computer has not reported since ${when(contact, now)} (${ago(contact, now)}).`,
        todo: "The office computer is off, asleep, or the relay isn't running. Check it's on; the relay starts by itself." + (stopped ? ' The relay was stopped by hand at that time.' : '') }
      : silentMin > 24 * 60
        ? { status: 'amber', headline: `The office computer has not reported since ${when(contact, now)} (${ago(contact, now)}).`,
          todo: "Outside working hours this can be normal. If the office is open, check that the office computer is on; the relay starts by itself." }
        : { status: 'grey', headline: `Outside working hours. Last report ${when(contact, now)}.`,
          todo: 'Nothing to do. At night and on days off the relay only sends new punches, so a quiet office computer is normal.' });
  } else {
    Object.assign(relay, { status: 'green', headline: `Reporting. Last report ${ago(contact, now)}${latest?.host ? ` from ${latest.host}` : ''}.`, todo: 'Nothing to do.' });
  }
  relay.facts = [
    ['Last report', contact ? `${when(contact, now)} (${ago(contact, now)})` : 'never'],
    ['Computer', latest?.host || 'not known (older relay)'],
    ['Relay version', latest?.version || 'older than 2026-12-25 (sends no reports)'],
    ['Relay started', latest?.started_at ? when(latest.started_at, now) : 'not known'],
  ];
  cards.push(relay);
  const relayUp = relay.status === 'green';

  // 2. Fingerprint reader
  const reader = { key: 'reader', step: 2, title: 'Fingerprint reader' };
  const addr = latest?.reader_url || 'its address';
  reader.means = 'The relay asks the reader for new punches over the office network. If it cannot reach the reader, punches stay on the reader until it can.';
  const readerOkAt = latest?.reader_ok_at || (!latest ? f.pushAt : null);
  if (!relayUp) {
    Object.assign(reader, { status: 'grey', headline: "Not known: the office computer isn't reporting, so it can't say whether it reaches the reader.",
      todo: 'Fix step 1 first.' });
  } else if (!latest) {
    Object.assign(reader, { status: 'green', headline: `Reached. Last successful read ${when(f.pushAt, now)} (older relay: no details).`, todo: 'Nothing to do. Update the relay to see more here.' });
  } else if (latest.reader_ok === false) {
    const down = minutesSince(latest.reader_ok_at || latest.at, now);
    Object.assign(reader, {
      status: inWork && down >= READER_DOWN_MIN ? 'red' : 'amber',
      headline: `The relay can't reach the reader at ${addr}${latest.reader_ok_at ? ` since ${when(latest.reader_ok_at, now)}` : ''}.`,
      todo: `The relay can't reach the reader at ${addr}. Check the reader's cable, power and IP address (Menu → Communication → Network).`
        + (/refused the username or password/i.test(latest.reader_error || latest.last_error || '') ? ' The reader refused the relay\'s login: fix READER_USER / READER_PASS in relay\\.env and restart the relay.' : ''),
    });
  } else if (latest.reader_ok === true) {
    Object.assign(reader, { status: 'green', headline: `Reachable at ${addr}. Last successful read ${ago(latest.reader_ok_at || latest.at, now)}.`, todo: 'Nothing to do.' });
  } else {
    Object.assign(reader, { status: 'grey', headline: 'The relay has just started and has not asked the reader yet.', todo: 'Wait a minute.' });
  }
  reader.facts = [
    ['Address used', latest?.reader_url || 'not known'],
    [relayUp ? 'Reachable' : 'Reachable (last known)', latest ? (latest.reader_ok === true ? 'yes' : latest.reader_ok === false ? 'no' : 'not checked yet') : 'not known'],
    ['Last successful read', readerOkAt ? `${when(readerOkAt, now)} (${ago(readerOkAt, now)})` : 'never'],
    ...(latest?.reader_ok === false && (latest.reader_error || latest.last_error) ? [['Error', latest.reader_error || latest.last_error]] : []),
  ];
  cards.push(reader);

  // 3. Internet / cloud
  const cloud = { key: 'cloud', step: 3, title: 'Internet / cloud' };
  cloud.means = "The relay sends punches and its reports over the office computer's internet connection. When it is down, the relay keeps them and sends them when it is back.";
  if (!relayUp && relay.status !== 'grey') {
    Object.assign(cloud, { status: relay.status === 'red' ? 'amber' : 'grey',
      headline: `Not known: nothing has arrived ${contact ? `since ${when(contact, now)}` : 'yet'}. Either the office computer is off or its internet is down.`,
      todo: 'If the office computer is on, open any website on it. If that fails, check its network cable or Wi-Fi and the office router. Nothing is lost: the relay sends what it kept once it is back.' });
  } else if (relay.status === 'grey') {
    Object.assign(cloud, { status: 'grey', headline: `Outside working hours. Last reached the cloud ${when(contact, now)}.`, todo: 'Nothing to do.' });
  } else {
    Object.assign(cloud, { status: 'green', headline: `Connected. Last reached the cloud ${ago(contact, now)}.`, todo: 'Nothing to do.' });
  }
  cloud.facts = [
    ['Last reached the cloud', contact ? `${when(contact, now)} (${ago(contact, now)})` : 'never'],
    ...(latest?.queued ? [['Reports waiting on the computer', String(latest.queued)]] : []),
    ...(f.outage ? [['Last internet outage', f.outage.message]] : []),
  ];
  cards.push(cloud);

  // 4. Punches
  const p = f.punches || {}, unknown = f.unknown || [];
  const punch = { key: 'punches', step: 4, title: 'Punches' };
  punch.means = 'Every finger on the reader becomes a punch here. A punch from a fingerprint ID that no employee has is kept, but counts for nobody until the ID is linked.';
  const dayGoing = inWork && l.min >= win.start + NO_PUNCH_AFTER_MIN;
  if (!relayUp && relay.status !== 'grey') {
    Object.assign(punch, { status: 'grey', headline: `No new punches can arrive while the office computer isn't reporting. ${p.last_received ? `Last punch received ${when(p.last_received, now)}.` : 'No punch received yet.'}`,
      todo: 'Fix step 1 first. Nothing is lost: the reader keeps every punch and the relay sends them when it runs again.' });
  } else if (dayGoing && !p.today && reader.status === 'green') {
    Object.assign(punch, { status: 'red', headline: `No punch has arrived today, although the relay and the reader answer.`,
      todo: "Punch once at the reader and watch this page. If nothing arrives within a minute, check the reader's own clock and date (Menu → System → Time), then send the report to support." });
  } else if (unknown.length) {
    const ids = unknown.slice(0, 8).map(u => `${u.fingerprint_id} (${u.punches})`).join(', ');
    Object.assign(punch, { status: 'amber', headline: `${plural(unknown.length, 'fingerprint ID')} not linked to any employee: ${ids}${unknown.length > 8 ? ', …' : ''}.`,
      todo: 'Link these IDs to employees in Employees → Fingerprint ID.' });
  } else {
    Object.assign(punch, { status: 'green', headline: p.last_received ? `Arriving. Last punch received ${ago(p.last_received, now)}; ${punches(p.today || 0)} today.` : 'No punches yet.', todo: 'Nothing to do.' });
  }
  punch.facts = [
    ['Last punch received', p.last_received ? `${when(p.last_received, now)} (${ago(p.last_received, now)})` : 'never'],
    ['Punches today', String(p.today || 0)],
    ['Unknown fingerprint IDs (30 days)', unknown.length ? unknown.map(u => `${u.fingerprint_id}: ${punches(u.punches)}`).join(', ') : 'none'],
  ];
  punch.unknown = unknown.map(u => ({ fingerprint_id: u.fingerprint_id, punches: u.punches, last_at: u.last_at }));
  cards.push(punch);

  // 5. Processing
  const proc = { key: 'processing', step: 5, title: 'Processing' };
  proc.means = 'Each punch is turned into the day\'s attendance (arrival, breaks, departure) as soon as it arrives. The count below should always be 0.';
  const un = f.unprocessed?.n || 0;
  const lastCalc = [f.processedAt, f.recalc?.at].filter(Boolean).map(d => new Date(d)).sort((a, b) => b - a)[0] || null;
  if (un > 0) {
    Object.assign(proc, { status: 'red', headline: `${punches(un)} received but not turned into attendance (the oldest arrived ${when(f.unprocessed.oldest, now)}).`,
      todo: 'Open Settings → Recalculate and recalculate the days concerned. If the number stays above 0, copy the report and send it to support.' });
  } else if (inWork && relayUp && minutesSince(lastCalc, now) > 30) {
    Object.assign(proc, { status: 'amber', headline: `0 punches waiting, but the regular recalculation has not run since ${when(lastCalc, now)}.`,
      todo: 'The office computer starts the regular work every 5 minutes. Check that CRON_SECRET in relay\\.env matches the one in the Vercel project settings.' });
  } else {
    Object.assign(proc, { status: 'green', headline: `0 punches waiting. Last recalculated ${lastCalc ? `${when(lastCalc, now)} (${ago(lastCalc, now)})` : 'not yet'}.`, todo: 'Nothing to do.' });
  }
  proc.facts = [
    ['Punches not yet in attendance', String(un)],
    ['Last regular recalculation', f.processedAt ? when(f.processedAt, now) : 'not yet'],
    ...(f.recalc ? [['Last recalculation by hand', `${when(f.recalc.at, now)}${f.recalc.by ? ` by ${f.recalc.by}` : ''}`]] : []),
  ];
  cards.push(proc);

  // 6. Settings check
  const set = { key: 'settings', step: 6, title: 'Settings check' };
  set.means = 'Settings that do not stop punches today, but cause trouble later: a reader address that can change, a wrong reader clock, an old relay.';
  const warn = [];
  const ipChanged = (f.addresses?.ips || []).length > 1 || (f.addresses?.urls || []).length > 1;
  if (latest?.reader_dhcp === true || ipChanged)
    warn.push(`The reader ${latest?.reader_dhcp ? 'gets its address automatically (DHCP)' : 'address changed'}${ipChanged ? ` — addresses seen in 30 days: ${[...(f.addresses.ips.length ? f.addresses.ips : f.addresses.urls)].join(', ')}` : ''}. `
      + 'Give it a fixed address: on the reader, Menu → Communication → Network, switch DHCP off and keep the address the relay uses.');
  let clock = null;
  if (latest?.reader_clock_diff_sec != null) {
    // The reader is compared with the office computer; the office computer with the server's clock (real time).
    const late = new Date(latest.received_at) - new Date(latest.at);
    const pcDiff = late >= 0 && late < 60000 ? Math.round((new Date(latest.at) - new Date(latest.received_at)) / 1000) : 0;
    clock = latest.reader_clock_diff_sec + pcDiff;
    if (Math.abs(clock) > CLOCK_TOLERANCE_SEC)
      warn.push(`The reader's clock is ${Math.round(Math.abs(clock) / 60)} min ${clock > 0 ? 'fast' : 'slow'}. Punches get the wrong time: set it on the reader (Menu → System → Time) or switch on NTP.`);
  }
  if (!latest) warn.push('The office computer runs an older relay that sends no reports. Install relay-update.zip on it (see UPDATE-RELAY.md).');
  else if (!latest.version || latest.version < RELAY_VERSION) warn.push(`The relay is version ${latest.version || 'unknown'}; the current one is ${RELAY_VERSION}. Install relay-update.zip on the office computer.`);
  Object.assign(set, warn.length ? { status: 'amber', headline: warn[0], todo: warn.join(' ') } : { status: 'green', headline: 'Fixed reader address, reader clock right, relay up to date.', todo: 'Nothing to do.' });
  set.warnings = warn;
  set.facts = [
    ['Reader address', latest ? `${latest.reader_ip || latest.reader_url || 'not known'}${latest.reader_dhcp === true ? ' (DHCP)' : latest.reader_dhcp === false ? ' (fixed)' : ''}` : 'not known'],
    ['Reader clock', clock == null ? 'not known' : Math.abs(clock) <= CLOCK_TOLERANCE_SEC ? `right (within ${Math.max(1, Math.round(Math.abs(clock)))} s)` : `${Math.round(Math.abs(clock) / 60)} min ${clock > 0 ? 'fast' : 'slow'}`],
    ['Relay version', `${latest?.version || 'older'} (current ${RELAY_VERSION})`],
  ];
  cards.push(set);

  // The one line at the top: the first broken step, else what to look at, else all good.
  const red = cards.filter(c => c.status === 'red'), amber = cards.filter(c => c.status === 'amber');
  const lastPunch = p.last_received ? `last punch received ${ago(p.last_received, now)}` : 'no punch received yet';
  let summary;
  if (red.length) {
    const c = red[0];
    summary = c.key === 'relay' ? (contact ? `Punches are NOT arriving: the office computer has not reported since ${when(contact, now)}.` : 'Punches are NOT arriving: the office computer has never reported.')
      : c.key === 'reader' ? `Punches are NOT arriving: the relay can't reach the fingerprint reader at ${addr}${latest?.reader_ok_at ? ` (since ${when(latest.reader_ok_at, now)})` : ''}.`
        : c.key === 'punches' ? 'Punches are NOT arriving: no punch today, although the relay and the reader answer.'
          : c.key === 'processing' ? `Punches arrive but are NOT counted: ${un} waiting to be turned into attendance.`
            : c.headline;
  } else if (relay.status === 'grey') {
    summary = `Outside working hours — the office computer last reported ${when(contact, now)}; ${lastPunch}.`;
  } else if (amber.length) {
    summary = `Working, with ${plural(amber.length, 'thing')} to check — ${lastPunch}.`;
  } else {
    summary = `Everything is working — ${lastPunch}.`;
  }
  return { overall: red.length ? 'red' : amber.length ? 'amber' : 'green', summary, in_working_hours: inWork, cards, red: red.map(c => c.key) };
}

// ---------- The check: alerts, timeline, cleaning ----------
// [title when it turns red, title when it is fixed]
const ALERT_TEXT = {
  relay: ['The office computer has stopped reporting', 'Fixed: the office computer reports again'],
  reader: ['The relay cannot reach the fingerprint reader', 'Fixed: the fingerprint reader answers again'],
  cloud: ['The office computer cannot reach the internet', 'Fixed: the office computer is online again'],
  punches: ['No punches are arriving', 'Fixed: punches are arriving again'],
  processing: ['Punches are not being turned into attendance', 'Fixed: punches are turned into attendance again'],
  settings: ['A reader setting needs attention', 'Fixed: the reader settings are right again'],
};
const lasted = mins => (mins < 60 ? `${mins} min` : `${Math.round(mins / 6) / 10} h`);
export async function tellIt(title, body, key) {
  for (const u of await q("SELECT id FROM employees WHERE role IN ('it_admin', 'admin') AND active AND NOT login_disabled"))
    await notify(u.id, title, body, { key, link: '/health' });
}

// A card that turns red during working hours: IT admin and administrator are told once. When it is green (or
// amber/grey) again they are told it is fixed, once. The open alerts are kept in health_state.
export async function runAlerts(h, now = new Date()) {
  const open = (await getState('alerts')) || {};
  let changed = false;
  for (const c of h.cards) {
    const was = open[c.key];
    if (c.status === 'red' && !was && h.in_working_hours) {
      const since = now.toISOString();
      open[c.key] = { since, headline: c.headline };
      changed = true;
      await tellIt(ALERT_TEXT[c.key][0], `${c.headline} What to do: ${c.todo}`, `health-red-${c.key}-${since}`);
      await event('alert', 'error', `Alert sent to IT: ${c.title} — ${c.headline}`, { card: c.key }, now);
    } else if (c.status !== 'red' && was) {
      delete open[c.key];
      changed = true;
      const mins = Math.round((now - new Date(was.since)) / 60000);
      await tellIt(ALERT_TEXT[c.key][1], `${c.title}: ${c.headline} The problem lasted about ${lasted(mins)}.`, `health-fixed-${c.key}-${was.since}`);
      await event('alert_fixed', 'ok', `Fixed: ${c.title} works again after about ${lasted(mins)}.`, { card: c.key }, now);
    }
  }
  if (changed) await setState('alerts', open);
  return open;
}

// Fingerprint IDs not linked to anyone: one timeline line when a new one appears.
async function unknownEvents(unknown, now) {
  const seen = new Set((await getState('unknown_ids')) || []);
  const fresh = unknown.filter(u => !seen.has(u.fingerprint_id));
  if (fresh.length)
    await event('unknown_ids', 'warn', `Punches from ${fresh.length === 1 ? 'fingerprint ID' : 'fingerprint IDs'} not linked to any employee: `
      + `${fresh.map(u => `${u.fingerprint_id} (${punches(u.punches)})`).join(', ')}. Link ${fresh.length === 1 ? 'it' : 'them'} in Employees → Fingerprint ID.`,
    { ids: fresh.map(u => u.fingerprint_id) }, now);
  if (fresh.length || seen.size !== unknown.length) await setState('unknown_ids', unknown.map(u => u.fingerprint_id));
}

export async function checkHealth({ now = new Date(), win } = {}) {
  const f = await gatherFacts(now, { win });
  const h = computeHealth(f);
  await unknownEvents(f.unknown, now);
  await runAlerts(h, now);
  await setState('last', { at: now.toISOString(), overall: h.overall, red: h.red.length });
  await q(`DELETE FROM relay_reports WHERE at < $1::timestamptz - make_interval(days => $2)`, [now, KEEP_DAYS]);
  await q(`DELETE FROM health_events WHERE at < $1::timestamptz - make_interval(days => $2)`, [now, KEEP_DAYS]);
  return { h, f };
}

// At most once a minute across every running copy of the server: only the request that moves the stored time runs it.
export async function maybeCheckHealth() {
  try {
    const won = await q1(`INSERT INTO health_state (key, value, updated_at) VALUES ('checked', 'null', now())
      ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE health_state.updated_at < now() - make_interval(secs => $1) RETURNING 1`, [CHECK_EVERY_MS / 1000]);
    if (won) await checkHealth();
  } catch (e) { console.error('health check failed', e); }
}
export const lastHealth = async () => (await getState('last')) || null;

// The regular work (jobs.js) records when it last recalculated attendance.
export const markProcessed = (at = new Date()) => setState('processed_at', { at: at.toISOString() });

// The timeline: newest first, with optional kind filter and text search. Recalculations by hand come from the audit log.
export async function healthEvents({ kind = '', search = '', limit = 200 } = {}) {
  const lim = Math.min(Math.max(+limit || 200, 1), 500), s = String(search || '').trim();
  const rows = await q(`SELECT * FROM (
      SELECT 'e' || id AS id, at, kind, level, message FROM health_events
      UNION ALL
      SELECT 'a' || l.id, l.created_at, 'recalculated', 'info',
        'Attendance recalculated by hand' || COALESCE(' by ' || e.full_name, '') || COALESCE(' for ' || (l.new_value->>'from') || ' to ' || (l.new_value->>'to'), '') || '.'
      FROM audit_log l LEFT JOIN employees e ON e.id = l.user_id WHERE l.action = 'reprocess' AND l.created_at > now() - make_interval(days => $4)
    ) x WHERE ($1 = '' OR kind = $1) AND ($2 = '' OR message ILIKE '%' || $2 || '%') ORDER BY at DESC LIMIT $3`, [String(kind || ''), s, lim, KEEP_DAYS]);
  return rows;
}
export const EVENT_KINDS = {
  relay_started: 'Relay started', relay_stopped: 'Relay stopped', reader_lost: 'Reader lost', reader_found: 'Reader found',
  address_changed: 'Address changed', cloud_unreachable: 'Cloud unreachable', unknown_ids: 'Unknown IDs', recalculated: 'Recalculations',
  alert: 'Alerts', alert_fixed: 'Fixed',
};

// Everything the page shows, in one answer. Safe to show: no keys, no passwords, log lines already cleaned.
export async function healthPage() {
  const { h, f } = await checkHealthForPage();
  const latest = f.latest;
  return {
    ...h, generated_at: f.now, relay_version: RELAY_VERSION,
    relay: latest ? {
      host: latest.host, version: latest.version, started_at: latest.started_at, reader_url: latest.reader_url, reader_ok: latest.reader_ok,
      reader_ok_at: latest.reader_ok_at, cloud_ok_at: latest.cloud_ok_at, last_run: { at: latest.run_at, fetched: latest.fetched, sent: latest.sent },
      last_error: latest.last_error, report_at: latest.at, received_at: latest.received_at, stopping: latest.stopping, quiet: latest.quiet,
    } : null,
    log: latest?.log ? latest.log.map(x => redact(x, serverSecrets(null))) : [],
    log_at: latest?.at || null,
    alerts: (await getState('alerts')) || {},
    event_kinds: EVENT_KINDS,
  };
}
// Opening the page runs the full check (alerts included) unless it ran in the last minute; then only the cards.
async function checkHealthForPage() {
  const won = await q1(`INSERT INTO health_state (key, value, updated_at) VALUES ('checked', 'null', now())
    ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE health_state.updated_at < now() - make_interval(secs => $1) RETURNING 1`, [CHECK_EVERY_MS / 1000]);
  if (won) return checkHealth();
  const f = await gatherFacts(new Date());
  return { h: computeHealth(f), f };
}
