// Everything the server reads from the environment, checked once when it starts.
// Secrets live only in environment variables (or the .env file, which is never committed).
import crypto from 'node:crypto';

const env = process.env;
const num = (name, fallback, min = 0) => {
  const v = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
  if (!Number.isFinite(v) || v < min) throw new Error(`${name} must be a number of at least ${min}`);
  return v;
};
const KNOWN_SECRETS = ['dev-secret-change-me', 'change-this-to-a-long-random-string'];

export const PROD = env.NODE_ENV === 'production';
const fatal = [], warnings = [];
// In production a weak setting stops the server; on a developer's computer it is a warning.
const problem = text => (PROD ? fatal : warnings).push(text);

let jwtSecret = (env.JWT_SECRET || '').trim();
if (!jwtSecret || KNOWN_SECRETS.includes(jwtSecret) || jwtSecret.length < 32) {
  problem('JWT_SECRET must be a random text of at least 32 characters. Make one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"');
  // Never fall back to a secret that is written in the source code: use a random one for this run.
  if (!jwtSecret || KNOWN_SECRETS.includes(jwtSecret)) jwtSecret = crypto.randomBytes(48).toString('base64url');
}
if (!env.DATABASE_URL) problem('DATABASE_URL is not set');
if (PROD && (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD === 'ChangeMe123'))
  warnings.push('ADMIN_PASSWORD is the example value. It is used only when the database is empty, but choose your own before the first start.');
if (PROD && !env.BACKUP_DIR) warnings.push('BACKUP_DIR is not set, so the daily database backup is off (NFR-05).');

// "1" when the server sits behind one reverse proxy that adds HTTPS (Caddy, nginx). Without it the
// server would see the proxy's address for every visitor and could not tell HTTPS from HTTP.
const tp = (env.TRUST_PROXY || '').trim();
const trustProxy = tp === '' || tp === 'false' || tp === '0' ? false : /^\d+$/.test(tp) ? +tp : tp === 'true' ? 1 : tp;

export const config = {
  jwtSecret,
  trustProxy,
  port: num('PORT', 4000, 1),
  host: (env.HOST || '').trim() || undefined,
  sessionHours: num('SESSION_HOURS', 12, 1),
  // Failed attempts allowed from one address in 15 minutes.
  loginRateLimit: num('LOGIN_RATE_LIMIT', 20, 1),
  deviceRateLimit: num('DEVICE_RATE_LIMIT', 30, 1),
  // All API requests from one address in one minute (a whole office can share one address).
  apiRateLimit: num('API_RATE_LIMIT', 1200, 1),
  backupDir: (env.BACKUP_DIR || '').trim(),
  backupKeepDays: num('BACKUP_KEEP_DAYS', 30, 1),
  pgBin: (env.PG_BIN || '').trim(),
};

export function checkConfig() {
  for (const w of warnings) console.warn('WARNING: ' + w);
  if (fatal.length) {
    for (const f of fatal) console.error('CONFIGURATION ERROR: ' + f);
    console.error('The server did not start. Fix the settings above in the environment or the .env file.');
    process.exit(1);
  }
}
