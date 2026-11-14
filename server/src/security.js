// Protection that sits in front of every request: security headers, rate limits (NFR-08),
// the session cookie, and basic checks on what is sent in.
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { audit, HttpError } from './util.js';

// ---------- Headers ----------
export const headers = [
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], connectSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],          // React sets sizes and colours with style attributes
        imgSrc: ["'self'", 'data:', 'blob:'], fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'same-origin' },
  }),
  (req, res, next) => {
    // Location is used only for the phone check-in; the camera and microphone are never used.
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
    next();
  },
];
// Answers from the API hold personal data: browsers and proxies must not keep copies.
export const noStore = (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); };

// ---------- Rate limits ----------
// The first refusal in a window is written to the audit log; the rest of the flood is not.
const limiter = ({ name, limit, windowMs = 15 * 60000, failedOnly = true, text = false, message }) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, skipSuccessfulRequests: failedOnly,
  handler(req, res) {
    if (req.rateLimit.used === req.rateLimit.limit + 1)
      audit(null, 'rate-limited', name, null, null, { ip: req.ip, path: req.originalUrl.split('?')[0].replace(/^\/hik\/.*/, '/hik/…') }).catch(() => {});
    res.status(429);
    text ? res.type('text').send('TOO MANY REQUESTS') : res.json({ error: message });
  },
});
// Wrong passwords from one address. Correct logins are not counted, so a busy office is never shut out.
export const loginLimiter = limiter({ name: 'login', limit: config.loginRateLimit,
  message: 'Too many failed attempts from this network. Wait 15 minutes and try again.' });
export const passwordLimiter = limiter({ name: 'change-password', limit: config.loginRateLimit,
  message: 'Too many failed attempts. Wait 15 minutes and try again.' });
// Readers: this limit is reached only by requests with an unknown key or serial number. A registered
// reader never passes through it, so one that sends hundreds of stored punches after an outage is not
// slowed down, and a wrongly set up reader on the same network cannot shut out the working one.
const unknownDeviceLimiter = limiter({ name: 'device', limit: config.deviceRateLimit, failedOnly: false, text: true });
export const refuseDevice = (req, res) => unknownDeviceLimiter(req, res, () => res.status(401).type('text').send('UNKNOWN DEVICE'));
// A ceiling on everything else, against a script that hammers the server.
export const apiLimiter = limiter({ name: 'api', limit: config.apiRateLimit, windowMs: 60000, failedOnly: false,
  message: 'Too many requests. Wait a minute and try again.' });

// ---------- Session cookie ----------
// The browser keeps the session in a cookie that scripts cannot read (HttpOnly) and that other
// websites cannot send (SameSite=Strict). It is marked Secure whenever the visitor came over HTTPS.
export const COOKIE = 'session';
export function setSessionCookie(req, res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/api', maxAge: config.sessionHours * 3600000 });
}
export function clearSessionCookie(req, res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/api' });
}
export const readCookie = (req, name) => {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
};
// A change made with the cookie must come from this site's own pages.
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;                       // not a browser, or a same-site page load
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// ---------- What is sent in ----------
const MAX_TEXT = 5000, BIG_FIELDS = ['csv', 'data', 'xlsx'];   // a pasted table, a document, an Excel file
function checkValue(v, key, depth) {
  if (typeof v === 'string') {
    if (v.includes('\u0000')) throw new HttpError(400, 'The text contains a character that cannot be saved');
    if (v.length > MAX_TEXT && !BIG_FIELDS.includes(key)) throw new HttpError(400, `"${key}" is too long (at most ${MAX_TEXT} characters)`);
  } else if (v && typeof v === 'object') {
    if (depth > 5) throw new HttpError(400, 'The request is nested too deeply');
    const entries = Array.isArray(v) ? v.map((x, i) => [key, x]) : Object.entries(v);
    if (entries.length > 2000) throw new HttpError(400, 'The request has too many items');
    for (const [k, x] of entries) checkValue(x, k, depth + 1);
  }
}
// Every request body is one JSON object with texts of a sensible length.
export function cleanBody(req, res, next) {
  if (req.body == null) req.body = {};
  if (typeof req.body !== 'object' || Array.isArray(req.body)) return next(new HttpError(400, 'The request must be a JSON object'));
  try { checkValue(req.body, 'body', 0); } catch (e) { return next(e); }
  next();
}
// Every :id in an address is a whole number.
export const idParam = (req, res, next, value) =>
  /^\d{1,9}$/.test(value) ? next() : next(new HttpError(400, 'That is not a valid ID'));

// Database refusals that mean "what was sent is wrong", not "the server is broken".
const BAD_INPUT = {
  '22P02': 'A value has the wrong form (a number or a date was expected)',
  '22003': 'A number is too large', '22007': 'A date or time is not valid', '22008': 'A date or time is not valid',
  '22001': 'A text is too long', '23502': 'A required value is missing',
  '23503': 'This refers to something that does not exist, or it is still in use and cannot be removed',
  '23514': 'A value is not one of the allowed choices',
};
export function errorHandler(err, req, res, next) {
  if (err.code === '23505') return res.status(400).json({ error: 'That value is already used (employee ID, email, fingerprint ID or name must be unique)' });
  if (BAD_INPUT[err.code]) return res.status(400).json({ error: BAD_INPUT[err.code] });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request is not valid JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large' });
  const status = err.status || err.statusCode;
  if (!status || status >= 500) console.error(err);
  res.status(status || 500).json({ error: status && status < 500 ? err.message : 'Something went wrong on the server' });
}
