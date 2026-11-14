import jwt from 'jsonwebtoken';
import { q, q1 } from './db.js';
import { config } from './config.js';
import { COOKIE, readCookie, sameOrigin } from './security.js';

// All business dates and times are East Africa Time (UTC+3, no daylight saving).
const TZ_MIN = 180;
export const local = d => {
  const t = new Date(new Date(d).getTime() + TZ_MIN * 60000);
  return { date: t.toISOString().slice(0, 10), min: t.getUTCHours() * 60 + t.getUTCMinutes(), weekday: t.getUTCDay() };
};
export const toUTC = (date, min) => new Date(Date.parse(date + 'T00:00:00Z') + (min - TZ_MIN) * 60000);
export const today = () => local(new Date()).date;
export const weekdayOf = date => new Date(date + 'T00:00:00Z').getUTCDay();
export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const hhmmToMin = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
// A real calendar day: 2026-02-30 is refused (JavaScript alone would quietly turn it into 2 March).
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
// "YYYY-MM-DD HH:MM[:SS]" written in local (EAT) time -> Date
export const parseLocal = s => {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec((s || '').trim());
  if (!m || !isDate(m[1])) return null;
  return new Date(toUTC(m[1], +m[2] * 60 + +m[3]).getTime() + (+(m[4] || 0)) * 1000);
};

export const SECRET = config.jwtSecret;
// `v` is the person's session number: it goes up when their password changes, which ends every older session.
export const sign = u => jwt.sign({ id: u.id, v: u.token_version || 0 }, SECRET, { algorithm: 'HS256', expiresIn: `${config.sessionHours}h` });

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const fail = (status, message) => { throw new HttpError(status, message); };
export const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

export const auth = wrap(async (req, res, next) => {
  // Programs send the token in the Authorization header; the browser sends it in its HttpOnly cookie.
  // A token in the address (?token=) is no longer accepted: addresses end up in logs and history.
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
  const token = bearer && bearer !== 'null' && bearer !== 'undefined' ? bearer : readCookie(req, COOKIE);
  if (token !== bearer && !['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) fail(403, 'This request did not come from the attendance system');
  let payload;
  try { payload = jwt.verify(token, SECRET, { algorithms: ['HS256'] }); } catch { fail(401, 'Please log in'); }
  const u = await q1('SELECT id, employee_no, full_name, role, department_id, shift_id, active, must_change_password, track_attendance, token_version FROM employees WHERE id=$1', [payload.id]);
  if (!u || !u.active) fail(401, 'Account is not active');
  if ((payload.v || 0) !== u.token_version) fail(401, 'Please log in again');
  delete u.token_version;
  // FR-02: with a temporary password, the only thing a user may do is choose their own.
  if (u.must_change_password && !['/me', '/auth/change-password'].includes(req.path))
    fail(403, 'Choose your own password first');
  req.user = u;
  next();
});
export const allow = (...roles) => (req, res, next) => {
  if (roles.includes(req.user.role)) return next();
  // The screens never offer what a role may not do, so a refusal here is worth a line in the audit log.
  audit(req.user, 'denied', 'api', null, null, { method: req.method, path: req.baseUrl + req.path, ip: req.ip }).catch(() => {});
  next(new HttpError(403, 'You do not have permission for this'));
};
export const isHr = u => u.role === 'hr' || u.role === 'admin';

// Departments a user may see: all for HR/admin/management, own supervised ones for supervisors.
export async function visibleDepartments(u) {
  if (isHr(u) || u.role === 'management') return null; // null = all
  const rows = await q('SELECT id FROM departments WHERE supervisor_id=$1', [u.id]);
  return rows.map(r => r.id);
}
export async function canSee(u, employeeId) {
  if (u.id === +employeeId) return true;
  const depts = await visibleDepartments(u);
  if (depts === null) return true;
  const e = await q1('SELECT department_id FROM employees WHERE id=$1', [employeeId]);
  return !!e && depts.includes(e.department_id);
}
export const audit = (user, action, entity, entityId, oldValue = null, newValue = null) =>
  q('INSERT INTO audit_log (user_id, action, entity, entity_id, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6)',
    [user?.id ?? null, action, entity, entityId == null ? null : String(entityId),
     oldValue && JSON.stringify(oldValue), newValue && JSON.stringify(newValue)]);
// A key makes the notification one-off: the same key sent to the same person again does nothing.
// A link is the screen the notification opens.
export const notify = (employeeId, title, body = '', { key = null, link = null } = {}) =>
  q(`INSERT INTO notifications (employee_id, title, body, key, link) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (employee_id, key) WHERE key IS NOT NULL DO NOTHING`, [employeeId, title, body, key, link]);
// Calendar months, clamped to the month end: 31 Dec + 2 months = 28 (or 29) Feb.
export const addMonths = (date, n) => {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
};
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
