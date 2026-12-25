// The IT pages: "User management" (every login account in one table) and "Monitor" (readers, the office relay,
// and who is logged in). IT admin and administrator only; the routes refuse everyone else.
// The rules for changing accounts are the existing ones (routes.js: employeeFields, reset-password, login); the
// "can_*" flags below only tell the screen which buttons to offer, and say the same thing as those rules.
import { q, q1 } from './db.js';
import { ROLES, audit, fail } from './util.js';
import { devicesHealth } from './devices.js';
import { gatherFacts, computeHealth, RELAY_VERSION } from './health.js';
import { describeAgent } from './sessions.js';

export const RESETTERS = ['admin', 'it_admin'];   // the roles that can set a new password for someone
export const ACTIVE_MIN = 15;                     // a session used in the last 15 minutes counts as "logged in now"

// Who may do what to an account, mirroring the server's rules:
// - only an administrator touches an administrator's account, or gives the administrator role;
// - an IT admin cannot change their own role, and nobody switches off their own login.
export function allowed(user, target) {
  const adminOnly = target.role === 'admin' && user.role !== 'admin';
  return {
    can_role: !adminOnly && !(target.id === user.id && user.role === 'it_admin'),
    can_reset: !adminOnly,
    can_login: !adminOnly && target.id !== user.id,
  };
}
export const rolesOffered = user => (user.role === 'admin' ? ROLES : ROLES.filter(r => r !== 'admin'));

export async function listUsers(user) {
  const rows = await q(`SELECT e.id, e.employee_no, e.full_name, e.role, e.active, e.login_disabled, e.must_change_password, e.track_attendance,
      d.name AS department, e.locked_until > now() AS locked,
      (SELECT max(l.created_at) FROM audit_log l WHERE l.user_id = e.id AND l.action = 'login') AS last_login
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id ORDER BY e.full_name`);
  const users = rows.map(r => ({ ...r, ...allowed(user, r) }));
  const live = users.filter(u => u.active);
  const byRole = Object.fromEntries(ROLES.map(r => [r, live.filter(u => u.role === r).length]));
  // Accounts that can set a new password for someone else, and can log in themselves.
  const resetters = live.filter(u => RESETTERS.includes(u.role) && !u.login_disabled);
  return {
    users, by_role: byRole, roles: ROLES, roles_offered: rolesOffered(user),
    resetters: resetters.length,
    warning: resetters.length <= 1 ? 'Add a second account that can reset passwords, so nobody gets locked out.' : null,
  };
}

// Sessions of the last 24 hours (and any still open). Ended: signed out, logged out, a new password, the login
// switched off, or simply expired.
export async function listSessions(user, { hours = 24 } = {}) {
  const rows = await q(`SELECT s.id, s.employee_id, e.full_name, e.employee_no, e.role, s.started_at, s.last_seen, s.expires_at, s.ip, s.user_agent,
      s.ended_at, s.ended_reason, b.full_name AS ended_by,
      (s.v <> e.token_version) AS replaced, e.login_disabled, e.active
    FROM sessions s JOIN employees e ON e.id = s.employee_id LEFT JOIN employees b ON b.id = s.ended_by
    WHERE s.last_seen > now() - make_interval(hours => $1) ORDER BY s.last_seen DESC LIMIT 500`, [hours]);
  const now = Date.now();
  return rows.map(s => {
    const ended = s.ended_at ? (s.ended_reason || 'ended') : s.replaced ? 'ended: new password or login switched off' : s.login_disabled ? 'ended: login switched off'
      : !s.active ? 'ended: no longer works here' : s.expires_at && new Date(s.expires_at) < now ? 'expired' : null;
    const state = ended ? 'ended' : now - new Date(s.last_seen) <= ACTIVE_MIN * 60000 ? 'active' : 'idle';
    return {
      id: s.id, employee_id: s.employee_id, full_name: s.full_name, employee_no: s.employee_no, role: s.role, ip: s.ip,
      device: describeAgent(s.user_agent), desktop_app: /TradeEthiopiaAttendanceDesktop\//.test(s.user_agent || ''),
      started_at: s.started_at, last_seen: s.last_seen, state, ended, ended_at: s.ended_at, ended_by: s.ended_by,
      can_end: !ended && !(s.role === 'admin' && user.role !== 'admin'),
    };
  });
}

export async function endSession(user, id, currentSessionId) {
  const s = await q1(`SELECT s.id, s.employee_id, s.ended_at, s.ip, e.role, e.full_name FROM sessions s JOIN employees e ON e.id = s.employee_id WHERE s.id = $1`, [id]);
  if (!s) fail(404, 'Session not found');
  if (s.role === 'admin' && user.role !== 'admin') fail(403, 'Only an administrator can sign out an administrator');
  if (s.ended_at) return { ok: true, already: true };
  await q(`UPDATE sessions SET ended_at = now(), ended_by = $2, ended_reason = 'signed out by IT' WHERE id = $1 AND ended_at IS NULL`, [s.id, user.id]);
  await audit(user, 'session-end', 'employee', s.employee_id, null, { session: s.id, ip: s.ip, by_role: user.role, own: String(s.id) === String(currentSessionId) });
  return { ok: true };
}

// Monitor: readers, the office relay, sessions. Built from what System health already collects.
export async function monitor(user) {
  const f = await gatherFacts(new Date());
  const h = computeHealth(f);
  const latest = f.latest;
  const relayCard = h.cards.find(c => c.key === 'relay');
  const ipChanged = (f.addresses?.ips || []).length > 1 || (f.addresses?.urls || []).length > 1;
  const readerHost = latest?.reader_url ? /\/\/([^/:]+)/.exec(latest.reader_url)?.[1] : null;
  const devices = (await devicesHealth()).map(d => {
    // The reader the relay reads is the device its reports are sent with.
    const mine = latest && latest.device_id === d.id;
    return {
      id: d.id, name: d.name, serial_no: d.serial_no, kind: d.kind,
      ip: (mine && (latest.reader_ip || readerHost)) || d.local_ip || null,
      model: (mine && latest.reader_model) || null, reader_serial: (mine && latest.reader_serial) || null,
      state: d.state, state_text: d.state_text, online: d.online, last_contact: d.last_sync_at, punches_today: d.punches_today,
      dhcp: mine ? latest.reader_dhcp : null, address_changed: mine ? ipChanged : false,
      address_note: mine && (latest.reader_dhcp || ipChanged)
        ? (latest.reader_dhcp ? 'Gets its address automatically (DHCP): it can change.' : '') + (ipChanged ? ` Addresses in 30 days: ${[...(f.addresses.ips.length ? f.addresses.ips : f.addresses.urls)].join(', ')}.` : '')
        : null,
    };
  });
  const relay = latest ? [{
    host: latest.host, ip: latest.relay_ip, version: latest.version, version_old: !latest.version || latest.version < RELAY_VERSION,
    status: relayCard.status, status_text: relayCard.headline, last_report: latest.received_at, reader_ok: latest.reader_ok,
    reader_ok_at: latest.reader_ok_at, last_error: latest.last_error || latest.reader_error || latest.cloud_error || null, started_at: latest.started_at,
  }] : [];
  return { generated_at: f.now, relay_version: RELAY_VERSION, devices, relay, relay_status: relayCard.status, relay_text: relayCard.headline,
    sessions: await listSessions(user) };
}
