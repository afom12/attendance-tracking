// Security checks (Phase 1): headers, sessions, lockout, rate limits, input checks, audit log.
// Run through the test runner: node --env-file=.env test/run.js security.js
import jwt from 'jsonwebtoken';
import pg from 'pg';

const B = process.env.BASE || 'http://localhost:4100';
let token = '';
const raw = (method, path, { body, tk = token, headers = {}, text } = {}) => fetch(B + path, {
  method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}), ...headers },
  body: text ?? (body && JSON.stringify(body)) });
const call = async (method, path, body, tk = token, headers) => {
  const r = await raw(method, path, { body, tk, headers });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...(Array.isArray(j) ? { list: j } : j) };
};
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const login = (username, password) => call('POST', '/api/auth/login', { username, password }, '');

// ---------- Headers ----------
let x = await raw('GET', '/api/me', { tk: '' });
const h = n => x.headers.get(n) || '';
check('no token = 401', x.status === 401, x.status);
check('content security policy allows only this site', /default-src 'self'/.test(h('content-security-policy')) && /frame-ancestors 'none'/.test(h('content-security-policy')) && /object-src 'none'/.test(h('content-security-policy')), h('content-security-policy'));
check('the policy does not force HTTPS on an office network without it', !/upgrade-insecure-requests/.test(h('content-security-policy')), h('content-security-policy'));
check('nosniff, no framing, HSTS and referrer headers are set', h('x-content-type-options') === 'nosniff' && h('x-frame-options') !== '' && /max-age=\d+/.test(h('strict-transport-security')) && h('referrer-policy') === 'same-origin', [...x.headers]);
check('the server does not advertise Express', !h('x-powered-by'), h('x-powered-by'));
check('API answers are never cached', h('cache-control') === 'no-store', h('cache-control'));
check('camera and microphone are switched off for the page', /camera=\(\)/.test(h('permissions-policy')), h('permissions-policy'));

// ---------- Session cookie and tokens ----------
x = await raw('POST', '/api/auth/login', { tk: '', body: { username: 'admin', password: 'ChangeMe123' } });
const setCookie = x.headers.get('set-cookie') || '';
const first = await x.json();
check('login sets an HttpOnly, SameSite=Strict session cookie', /^session=/.test(setCookie) && /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && /Path=\/api/i.test(setCookie), setCookie);
check('the cookie is not marked Secure over plain HTTP (it is over HTTPS)', !/;\s*Secure/i.test(setCookie), setCookie);
const cookieOf = sc => sc.split(';')[0];
let r = await call('GET', '/api/me', null, '', { cookie: cookieOf(setCookie) });
check('the cookie alone opens the session', r.status === 200 && r.employee_no === 'ADMIN', r);
check('the password hash and session number are never sent', !('password_hash' in r) && !('token_version' in r), Object.keys(r));
r = await call('GET', `/api/me?token=${first.token}`, null, '');
check('a token in the address is no longer accepted', r.status === 401, r);

r = await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, first.token);
check('changing the password gives a new token', r.ok && r.token && r.token !== first.token, r);
token = r.token;
r = await call('GET', '/api/me', null, first.token);
check('the token from before the password change stops working', r.status === 401, r);
r = await call('GET', '/api/setup');
check('the new token works', r.status === 200, r);

x = await raw('POST', '/api/auth/login', { tk: '', body: { username: 'admin', password: 'Admin-Test-2026' } });
const cookie = cookieOf(x.headers.get('set-cookie'));
r = await call('POST', '/api/notifications/read', {}, '', { cookie, origin: 'https://evil.example' });
check('a change sent from another website with the cookie is refused', r.status === 403, r);
r = await call('POST', '/api/notifications/read', {}, '', { cookie, origin: B });
check('the same change from the system\'s own pages is accepted', r.ok === true, r);
r = await call('GET', '/api/me', null, '', { cookie, origin: 'https://evil.example' });
check('reading with the cookie is not affected by the origin check', r.status === 200, r);
x = await raw('POST', '/api/auth/logout', { tk: '', headers: { cookie } });
check('logging out clears the cookie', /session=;/.test(x.headers.get('set-cookie') || ''), x.headers.get('set-cookie'));

// Behind the HTTPS proxy (TRUST_PROXY=1) the cookie is marked Secure, so it never travels over plain HTTP.
x = await raw('POST', '/api/auth/login', { tk: '', body: { username: 'admin', password: 'Admin-Test-2026' }, headers: { 'x-forwarded-proto': 'https' } });
check('over HTTPS the session cookie is marked Secure', /;\s*Secure/i.test(x.headers.get('set-cookie') || ''), x.headers.get('set-cookie'));

// ---------- Settings are checked when the server starts ----------
const { spawn } = await import('node:child_process');
const start = env => new Promise(resolve => {
  const child = spawn(process.execPath, ['src/index.js'], { env: { ...process.env, NODE_ENV: 'production', PORT: '4199', ...env } });
  let stderr = ''; child.stderr.on('data', d => { stderr += d; });
  const timer = setTimeout(() => child.kill(), 20000);
  child.on('exit', status => { clearTimeout(timer); resolve({ status, stderr }); });
});
let s = await start({ JWT_SECRET: 'change-this-to-a-long-random-string' });
check('in production the server refuses to start with the example secret', s.status === 1 && /JWT_SECRET/.test(s.stderr), s);
s = await start({ JWT_SECRET: 'short-secret-1' });
check('in production the server refuses to start with a short secret', s.status === 1 && /at least 32/.test(s.stderr), s);
check('the refusal never prints the secret itself', !s.stderr.includes('short-secret-1'), s.stderr);
s = await start({ JWT_SECRET: 'x'.repeat(40), DATABASE_URL: '' });
check('in production the server refuses to start without a database address', s.status === 1 && /DATABASE_URL/.test(s.stderr), s);

// ---------- Forged and broken tokens ----------
const adminId = (await call('GET', '/api/me')).id;
r = await call('GET', '/api/me', null, 'not-a-token');
check('a made-up token = 401', r.status === 401, r);
r = await call('GET', '/api/me', null, jwt.sign({ id: adminId, v: 1 }, 'some-other-secret-that-is-not-the-servers'));
check('a token signed with another secret = 401', r.status === 401, r);
const none = [{ alg: 'none', typ: 'JWT' }, { id: adminId, v: 1 }].map(o => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.') + '.';
r = await call('GET', '/api/me', null, none);
check('an unsigned ("alg none") token = 401', r.status === 401, r);
r = await call('GET', '/api/me', null, jwt.sign({ id: adminId, v: 1 }, process.env.JWT_SECRET, { expiresIn: -10 }));
check('an expired token = 401', r.status === 401, r);

// ---------- Roles ----------
const dept = (await call('POST', '/api/departments', { name: 'Sales' })).id;
const mk = (no, name, role = 'employee') => call('POST', '/api/employees', { employee_no: no, full_name: name, role, department_id: dept, hire_date: '2024-01-01', on_probation: false });
const emp = await mk('S001', 'Dawit Employee'), officer = await mk('S002', 'Marta Officer', 'hr'), victim = await mk('S003', 'Lock Me');
const own = async (username, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await login(username, temp)).token)).token;
const empTk = await own('S001', emp.temp_password), officerTk = await own('S002', officer.temp_password);
for (const [method, path] of [['GET', '/api/audit'], ['GET', '/api/settings'], ['GET', '/api/devices'], ['POST', '/api/employees'], ['POST', '/api/attendance/reprocess'],
  ['GET', '/api/system/backup'], ['POST', '/api/system/backup'], ['GET', '/api/dashboard/team'], ['POST', `/api/employees/${victim.id}/reset-password`]]) {
  r = await call(method, path, method === 'POST' ? {} : null, empTk);
  check(`employee refused: ${method} ${path}`, r.status === 403, r);
}
r = await call('POST', '/api/system/backup', {}, officerTk);
check('only an administrator can start a backup', r.status === 403, r);
r = await call('POST', `/api/employees/${adminId}/reset-password`, {}, officerTk);
check('an HR officer cannot set the administrator\'s password', r.status === 403, r);
r = await call('GET', '/api/audit');
check('a refused request is written to the audit log', r.list.some(e => e.action === 'denied' && e.user_id === emp.id && /\/api\/audit/.test(e.new_value?.path)), r.list.filter(e => e.action === 'denied')[0]);

// A new password set by HR ends the person's open sessions.
r = await call('POST', `/api/employees/${emp.id}/reset-password`, {});
check('HR sets a new password', !!r.temp_password, r);
check('their old session ends at once', (await call('GET', '/api/me', null, empTk)).status === 401, null);

// ---------- Lockout (FR-05) ----------
for (let i = 0; i < 4; i++) await login('S003', 'wrong-' + i);
r = await login('S003', victim.temp_password);
check('four wrong passwords do not lock the account', r.status === 200, r);
for (let i = 0; i < 5; i++) r = await login('S003', 'wrong-' + i);
check('the fifth wrong password in a row is still answered as "wrong"', r.status === 401, r);
r = await login('S003', victim.temp_password);
check('after five, even the right password is refused for 15 minutes', r.status === 423, r);
r = await call('GET', '/api/audit');
check('failed logins and the lock are in the audit log', r.list.filter(e => e.action === 'login-failed' && e.entity_id === String(victim.id)).length === 9
  && r.list.some(e => e.action === 'account-locked' && e.entity_id === String(victim.id) && e.new_value?.ip), r.list.filter(e => /login-failed|locked/.test(e.action)).length);
r = await call('GET', '/api/notifications');
check('administrators are told about the locked account', r.list.some(n => n.title === 'An account was locked' && /Lock Me/.test(n.body)), r.list.map(n => n.title));
r = await call('POST', `/api/employees/${victim.id}/reset-password`, {});
check('a new password from HR opens the account again', (await login('S003', r.temp_password)).status === 200, r);
r = await login('nobody-here', 'x');
const r2 = await login('S003', 'wrong');
check('unknown ID and wrong password get the same answer', r.status === 401 && r2.status === 401 && r.error === r2.error, [r, r2]);

// ---------- What is sent in ----------
r = await call('POST', '/api/auth/login', { username: { $ne: '' }, password: ['x'] }, '');
check('login with values that are not text = 400, not a crash', r.status === 400, r);
r = await call('POST', '/api/auth/login', {}, '');
check('empty login = 400', r.status === 400, r);
x = await raw('POST', '/api/auth/login', { tk: '', text: '{"username": "admin", ' });
check('broken JSON = 400 with a clear message', x.status === 400 && /JSON/.test((await x.json()).error), x.status);
x = await raw('POST', '/api/departments', { text: '[1,2,3]' });
check('a list where a form is expected = 400', x.status === 400, x.status);
r = await call('GET', `/api/employees/abc/history`);
check('an ID that is not a number = 400', r.status === 400, r);
r = await call('GET', `/api/employees/1;DROP TABLE employees/history`);
check('an ID with SQL in it = 400', r.status === 400, r);
r = await call('POST', '/api/employees', { employee_no: "X' OR '1'='1", full_name: "Robert'); DROP TABLE employees;--", department_id: dept });
check('SQL in a text field is stored as plain text', !!r.id && (await call('GET', '/api/employees')).list.some(e => e.full_name === "Robert'); DROP TABLE employees;--"), r);
r = await call('POST', '/api/employees', { employee_no: 'S050', full_name: 'Bad Dept', department_id: 'abc' });
check('text where a number belongs = 400, not 500', r.status === 400, r);
r = await call('POST', '/api/employees', { employee_no: 'S051', full_name: 'No Dept', department_id: 999999 });
check('a department that does not exist = 400, not 500', r.status === 400, r);
r = await call('POST', '/api/departments', { name: 'x'.repeat(5001) });
check('a text that is far too long = 400', r.status === 400 && /too long/.test(r.error), r);
r = await call('POST', '/api/departments', { name: 'Bad\u0000Name' });
check('a text with a NUL character = 400, not 500', r.status === 400, r);
r = await call('POST', '/api/departments', { name: 'Big', note: 'y'.repeat(300000) });
check('an oversized request = 413', r.status === 413, r);
r = await call('POST', '/api/punches/import', { csv: Array.from({ length: 9000 }, (_, i) => `777,2026-01-05 08:${String(i % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`).join('\n') });
check('a large punch file is still accepted by the import', r.received === 9000, r);
r = await call('POST', '/api/auth/change-password', { current: 'Admin-Test-2026', next: 'short' });
check('a new password under 8 characters is refused', r.status === 400, r);
r = await call('GET', '/api/nothing-here');
check('an unknown address answers 404 in JSON', r.status === 404 && r.error, r);

// ---------- Audit log cannot be changed ----------
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const before = (await db.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
let upd = await db.query("UPDATE audit_log SET action = 'x'").then(() => 'changed', e => e.message);
let del = await db.query('DELETE FROM audit_log').then(() => 'deleted', e => e.message);
const after = (await db.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
check('the audit log refuses UPDATE and DELETE, even straight in the database', /cannot be changed/.test(upd) && /cannot be changed/.test(del) && after === before && before > 0, [upd, del, before, after]);
r = await call('GET', '/api/audit');
check('sensitive actions are recorded with who and from where', ['login', 'change-password', 'reset-password', 'create', 'denied'].every(a => r.list.some(e => e.action === a))
  && r.list.find(e => e.action === 'login')?.new_value?.ip, [...new Set(r.list.map(e => e.action))]);
check('no password or hash is ever written to the audit log', !/password_hash|\$2[aby]\$|Admin-Test-2026|ChangeMe123/.test(JSON.stringify(r.list)), null);

// ---------- Rate limits (NFR-08) ----------
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'SEC1' });
const hik = (key, body = '{"employeeNoString":"777","dateTime":"2026-01-06T08:00:00+03:00"}') => fetch(`${B}/hik/${key}`, { method: 'POST', body });
let codes = [];
for (let i = 0; i < 32; i++) codes.push((await hik('guess-' + i)).status);
check('guessing reader keys: 30 refusals, then blocked', codes.slice(0, 30).every(c => c === 401) && codes[30] === 429 && codes[31] === 429, codes.join());
x = await hik(dev.api_key);
check('the registered reader still gets through while guesses are blocked', x.status === 200 && (await x.text()) === 'OK', x.status);
x = await fetch(`${B}/iclock/cdata?SN=NOPE`, { method: 'POST', body: 'x' });
check('the block covers the other reader addresses too', x.status === 429, x.status);
x = await fetch(`${B}/api/devices/push`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key }, body: JSON.stringify({ punches: [{ fingerprint_id: '777', time: new Date(Date.now() - 21 * 36e5).toISOString().slice(0, 10) + ' 17:30:00' }] }) });
check('the registered reader can still push punches', x.status === 200 && (await x.json()).saved === 1, x.status);

codes = [];
for (let i = 0; i < 30 && codes.at(-1) !== 429; i++) codes.push((await login('ghost-' + i, 'nope')).status);
check('wrong logins from one address are cut off (20 in 15 minutes)', codes.at(-1) === 429 && codes.length <= 21 && codes.slice(0, -1).every(c => c === 401 || c === 400 || c === 423), codes.join());
x = await raw('POST', '/api/auth/login', { tk: '', body: { username: 'ghost', password: 'nope' } });
check('the refusal says when to try again', x.status === 429 && x.headers.get('retry-after') && /15 minutes/.test((await x.json()).error), x.status);
r = await call('GET', '/api/setup');
check('people already logged in keep working during the block', r.status === 200, r);
r = await call('GET', '/api/audit');
check('each block is written to the audit log once', r.list.filter(e => e.action === 'rate-limited' && e.entity === 'login').length === 1 && r.list.filter(e => e.action === 'rate-limited' && e.entity === 'device').length === 1,
  r.list.filter(e => e.action === 'rate-limited').map(e => e.entity));
await db.end();

console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
