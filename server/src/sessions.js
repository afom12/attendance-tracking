// Login sessions: who is logged in, from which address and which device, so IT can see them (Monitor) and sign one
// out. A session is one signed token; only the token's SHA-256 is stored, never the token. Recorded at login and on
// requests (last_seen at most once a minute), kept 30 days.
import crypto from 'node:crypto';
import { q } from './db.js';

export const SESSION_TOUCH_MS = 60000;
export const SESSION_KEEP_DAYS = 30;
export const tokenHash = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const agentOf = req => String(req.headers['user-agent'] || '').slice(0, 400) || null;

// At login: the new token's session starts now.
export async function startSession(token, user, payload, req) {
  await q(`INSERT INTO sessions (token_hash, employee_id, v, expires_at, ip, user_agent) VALUES ($1,$2,$3,to_timestamp($4),$5,$6)
    ON CONFLICT (token_hash) DO NOTHING`, [tokenHash(token), user.id, payload.v || 0, payload.exp || null, req.ip || null, agentOf(req)]);
}

// On a request (auth): `row` is what auth read with the user (session id and last_seen, or nothing yet).
// A token from before sessions were recorded gets its row on its first request.
export async function touchSession(token, payload, row, req, now = Date.now()) {
  if (!row.session_id) {
    await q(`INSERT INTO sessions (token_hash, employee_id, v, started_at, expires_at, ip, user_agent)
      VALUES ($1,$2,$3,COALESCE(to_timestamp($4), now()),to_timestamp($5),$6,$7) ON CONFLICT (token_hash) DO NOTHING`,
    [tokenHash(token), payload.id, payload.v || 0, payload.iat || null, payload.exp || null, req.ip || null, agentOf(req)]);
  } else if (now - new Date(row.session_seen).getTime() >= SESSION_TOUCH_MS) {
    await q(`UPDATE sessions SET last_seen = now(), ip = COALESCE($2, ip), user_agent = COALESCE($3, user_agent)
      WHERE id = $1 AND last_seen < now() - make_interval(secs => $4)`, [row.session_id, req.ip || null, agentOf(req), SESSION_TOUCH_MS / 1000 - 1]);
  }
}

// Logging out ends the session on the server too.
export const endSessionByToken = (token, reason = 'logged out') =>
  q(`UPDATE sessions SET ended_at = now(), ended_reason = $2 WHERE token_hash = $1 AND ended_at IS NULL`, [tokenHash(token), reason]);

export const forgetOldSessions = () => q(`DELETE FROM sessions WHERE last_seen < now() - make_interval(days => $1)`, [SESSION_KEEP_DAYS]);

// "Edge on Windows", "Chrome on Android", "Desktop app (Windows)": enough for IT to recognise a device.
export function describeAgent(ua) {
  const s = String(ua || '');
  if (!s) return 'Unknown';
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iPhone/iPad'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : null;
  if (/TradeEthiopiaAttendanceDesktop\//.test(s)) return `Desktop app${os ? ` (${os})` : ''}`;
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser\//.test(s) ? 'Samsung Internet'
    : /Firefox\/|FxiOS\//.test(s) ? 'Firefox' : /Chrome\/|CriOS\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : null;
  if (browser) return `${browser}${os ? ` on ${os}` : ''}`;
  const program = /^([\w.-]+)\//.exec(s)?.[1];
  return program ? `Program (${program})` : 'Unknown';
}
