// The regular background work, in one place: keep today's and yesterday's records current
// (absences, missing check-outs), send reminders, and make the daily backup when a folder is set.
// On a computer it runs every 10 minutes (src/index.js); in the cloud /api/cron/tick runs it.
import { processRange, recheckAfterSync } from './engine.js';
import { runAlerts } from './alerts.js';
import { dailyBackup } from './backup.js';
import { forgetOldKeys } from './once.js';
import { markProcessed, checkHealth } from './health.js';
import { forgetOldSessions } from './sessions.js';
import { getSettings } from './db.js';
import { today, addDays } from './util.js';

let busy = false;
export async function tick() {
  if (busy) return { ok: true, skipped: 'already running' };
  busy = true;
  const done = { ok: true };
  try {
    try { await processRange(addDays(today(), -1), today()); done.processed = true; await markProcessed(); } catch (e) { console.error('processing failed', e); done.ok = false; }
    // Days held back while a reader was not sending are worked out again once its data has arrived.
    try { done.rechecked = await recheckAfterSync(); } catch (e) { console.error('re-checking after a reader sync failed', e); done.ok = false; }
    try { await runAlerts(await getSettings()); done.reminders = true; } catch (e) { console.error('reminders failed', e); done.ok = false; }
    try { await dailyBackup(); } catch (e) { console.error('backup failed', e); done.ok = false; }
    try { await forgetOldKeys(); } catch (e) { console.error('cleaning old save keys failed', e); }
    try { await forgetOldSessions(); } catch (e) { console.error('cleaning old sessions failed', e); }
    // System health: cards, alerts to IT, timeline, 30-day cleaning (also run when IT has the system open).
    try { await checkHealth(); done.health = true; } catch (e) { console.error('health check failed', e); done.ok = false; }
  } finally { busy = false; }
  return done;
}
