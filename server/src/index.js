import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, checkConfig } from './config.js';
import { api, iclock, hik } from './routes.js';
import { processRange } from './engine.js';
import { runAlerts } from './alerts.js';
import { dailyBackup } from './backup.js';
import { checkReaders, pullReaders } from './devices.js';
import { initDb, getSettings } from './db.js';
import { today, addDays } from './util.js';
import { headers, noStore, apiLimiter, errorHandler } from './security.js';

checkConfig();
const app = express();
app.set('trust proxy', config.trustProxy);
app.use(headers);
app.use('/iclock', express.text({ type: '*/*', limit: '5mb' }), iclock);
app.use('/hik', express.text({ type: '*/*', limit: '10mb' }), hik);
// Only the file imports and leave documents may be large; everything else is a small form.
app.use(['/api/punches/import', '/api/employees/import'], express.json({ limit: '5mb' }));
// A leave document is at most 5 MB, which is about 7 MB once written as text.
app.use(/^\/api\/leave\/requests\/\d+\/attachments$/, express.json({ limit: '8mb' }));
app.use('/api', noStore, apiLimiter, express.json({ limit: '200kb' }), api);

// In production the built React app is served from the same server.
const dist = fileURLToPath(new URL('../../client/dist', import.meta.url));
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(dist + '/index.html'));
}
app.use(errorHandler);

await initDb();
// Keep today's records current (absences, missing check-outs) and close yesterday.
let busy = false;
const tick = async () => {
  if (busy) return; busy = true;
  try { await processRange(addDays(today(), -1), today()); } catch (e) { console.error('processing failed', e); }
  try { await runAlerts(await getSettings()); } catch (e) { console.error('reminders failed', e); }
  try { await dailyBackup(); } catch (e) { console.error('backup failed', e); }
  busy = false;
};
if (process.env.NO_SCHEDULER !== '1') {
  tick(); setInterval(tick, 10 * 60000);
  // Readers on the office network are checked every minute, so an unplugged reader is noticed quickly.
  const reach = () => checkReaders().catch(e => console.error('reader check failed', e));
  reach(); setInterval(reach, 60000);
  // Readers with fetching switched on are asked for their new punches every two minutes.
  const pull = () => pullReaders().catch(e => console.error('reader fetch failed', e));
  pull(); setInterval(pull, 2 * 60000);
}
app.listen(config.port, config.host, () => console.log(`Attendance server on http://localhost:${config.port}`));
