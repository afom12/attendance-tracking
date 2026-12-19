// Saved only once: a save retried with the same Idempotency-Key (after its answer was lost on a slow or broken
// connection) is not saved a second time; it gets the first answer back.
// Run through the test runner: node --env-file=.env test/run.js once.js
const B = process.env.BASE || 'http://localhost:4100';
let token = '', failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, p, body, key, tk = token) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}), ...(key ? { 'idempotency-key': key } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, replay: r.headers.get('idempotent-replay') === 'true', ...(Array.isArray(j) ? { list: j } : j) };
};
const { q, q1 } = await import('../src/db.js');
const { forgetOldKeys } = await import('../src/once.js');
const newKey = () => crypto.randomUUID();
const count = async name => +(await q1('SELECT count(*) AS n FROM departments WHERE name = $1', [name])).n;

let r = await call('POST', '/api/auth/login', { username: 'admin', password: 'ChangeMe123' }, newKey());
token = (await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, null, r.token)).token;
check('logging in is never stored under a key (it sets a cookie)', !(await q1('SELECT 1 FROM request_keys LIMIT 1')), null);

// A save, then the same save again with the same key (the person pressed "Try again").
const k1 = newKey();
const first = await call('POST', '/api/departments', { name: 'Once Office' }, k1);
const again = await call('POST', '/api/departments', { name: 'Once Office' }, k1);
check('the first save works', first.status === 200 && first.id > 0 && !first.replay, first);
check('the retry gets the same answer back', again.status === 200 && again.id === first.id && again.replay, again);
check('and it is saved only once', await count('Once Office') === 1, await count('Once Office'));
const row = await q1('SELECT method, path, status FROM request_keys WHERE key = $1', [k1]);
check('the key is kept with the answer', row?.method === 'POST' && row.path === '/api/departments' && row.status === 200, row);

// A new key is a new change.
const second = await call('POST', '/api/departments', { name: 'Twice Office' }, newKey());
check('a different key is a different save', second.status === 200 && second.id !== first.id && !second.replay, second);

// A key used for another kind of request is refused, and nothing is saved.
const wrong = await call('POST', '/api/departments/' + first.id + '/x', { name: 'Elsewhere' }, k1);
check('a key reused on another address is refused', wrong.status === 422, wrong);

// A refusal (4xx) is an answer too: it is given back the same way, and still nothing is saved.
const k2 = newKey();
const bad1 = await call('POST', '/api/departments', { name: '' }, k2);
const bad2 = await call('POST', '/api/departments', { name: '' }, k2);
check('a refused save is refused again with the same key', bad1.status >= 400 && bad1.status < 500 && bad2.status === bad1.status && bad2.replay && bad2.error === bad1.error, [bad1, bad2]);

// While the first request is still running, a second one waits instead of saving again.
const k3 = newKey();
await q('INSERT INTO request_keys (key, method, path) VALUES ($1, $2, $3)', [k3, 'POST', '/api/departments']);
const busy = await call('POST', '/api/departments', { name: 'Busy Office' }, k3);
check('a retry while the first is still being saved is told to wait', busy.status === 409 && /still being saved/.test(busy.error), busy);
check('and saves nothing', await count('Busy Office') === 0, await count('Busy Office'));

// A first request that never finished (the server stopped) does not block its key for ever.
await q(`UPDATE request_keys SET created_at = now() - interval '3 minutes' WHERE key = $1`, [k3]);
const late = await call('POST', '/api/departments', { name: 'Busy Office' }, k3);
check('a key left unfinished for minutes is run again', late.status === 200 && late.id > 0 && !late.replay, late);
check('and saved once', await count('Busy Office') === 1, await count('Busy Office'));

// Requests without a key work as before; a malformed key is refused.
const plain = await call('POST', '/api/departments', { name: 'Plain Office' });
check('a save without a key works as before', plain.status === 200 && plain.id > 0, plain);
const odd = await call('POST', '/api/departments', { name: 'Odd Office' }, 'short');
check('a malformed key is refused and nothing is saved', odd.status === 400 && await count('Odd Office') === 0, odd);
const read = await call('GET', '/api/me', null, k1);
check('reading with a key is not affected', read.status === 200 && !read.replay && !!read.role, read.status);

// Keys are forgotten after a day (the regular background job).
await q(`UPDATE request_keys SET created_at = now() - interval '25 hours' WHERE key = $1`, [k1]);
await forgetOldKeys();
check('keys older than a day are cleaned away', !(await q1('SELECT 1 FROM request_keys WHERE key = $1', [k1])) && !!(await q1('SELECT 1 FROM request_keys WHERE key = $1', [k2])), null);

console.log(failed ? `${failed} check(s) FAILED` : 'All checks passed');
process.exit(failed ? 1 : 0);
