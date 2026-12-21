// Saved only once. On a slow or broken connection a save (approve, fix a day, add leave...) can reach the
// server and be saved while its answer never comes back; the screen then says "Not saved, try again". If the
// person tries again, the same change must not be saved a second time. So every save from the web app carries a
// random key in the Idempotency-Key header, and a retry of the same save carries the same key:
// - the first request with a key is run normally and its answer is stored with the key;
// - a later request with that key gets the stored answer back and changes nothing;
// - while the first is still running, a second gets 409 "still being saved";
// - an answer of 500 or more is not stored (nothing was saved), so trying again really tries again.
// Requests without the header (other clients, older pages, readers, the relay) work as before.
import { q, q1 } from './db.js';

const KEY = /^[A-Za-z0-9_-]{16,80}$/;
// A first request that never finished (the server stopped mid-way) no longer blocks its key after this long.
export const STUCK_MS = 2 * 60 * 1000;
// Logging in and out set cookies, which a stored answer cannot give back; they are safe to repeat anyway.
const SKIP = /^\/api\/auth\//;

export async function once(req, res, next) {
  const key = req.get('Idempotency-Key');
  if (!key || ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || SKIP.test(req.originalUrl)) return next();
  if (!KEY.test(key)) return res.status(400).json({ error: 'The request key is not valid. Reload the page and try again.' });
  const path = req.originalUrl.split('?')[0];
  try {
    const mine = await q1(`INSERT INTO request_keys (key, method, path) VALUES ($1, $2, $3)
      ON CONFLICT (key) DO UPDATE SET created_at = now(), status = NULL, body = NULL
        WHERE request_keys.status IS NULL AND request_keys.created_at < now() - make_interval(secs => $4)
      RETURNING key`, [key, req.method, path, STUCK_MS / 1000]);
    if (!mine) {
      const was = await q1('SELECT method, path, status, body FROM request_keys WHERE key = $1', [key]);
      if (!was) return next();   // removed in between (a failed first try): nothing was saved, so run it
      if (was.method !== req.method || was.path !== path) return res.status(422).json({ error: 'This request key belongs to another change. Reload the page and try again.' });
      if (was.status == null) return res.status(409).json({ error: 'This change is still being saved. Wait a moment, then look again before trying.' });
      res.set('Idempotent-Replay', 'true');
      return res.status(was.status).json(was.body ?? {});
    }
  } catch (e) { return next(e); }

  // Store the answer before it is sent: on Vercel the function may be frozen as soon as the answer leaves.
  const json = res.json.bind(res);
  let stored = false;
  res.json = body => {
    stored = true;
    const done = res.statusCode >= 500
      ? q('DELETE FROM request_keys WHERE key = $1', [key])
      : q('UPDATE request_keys SET status = $2, body = $3 WHERE key = $1', [key, res.statusCode, JSON.stringify(body ?? {})]);
    done.catch(e => console.error('could not store the answer of a save', e.message)).finally(() => json(body));
    return res;
  };
  // An answer that is not JSON (rare for a save) is not stored: free the key so a retry runs again.
  res.on('finish', () => { if (!stored) q('DELETE FROM request_keys WHERE key = $1', [key]).catch(() => {}); });
  next();
}

export const forgetOldKeys = () => q(`DELETE FROM request_keys WHERE created_at < now() - interval '1 day'`);
