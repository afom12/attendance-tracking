// Running on a computer (office PC or developer laptop): the app, the built screens, the timers.
// On Vercel, api/index.mjs uses src/app.js directly instead of this file.
import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { app, whenReady } from './app.js';
import { tick } from './jobs.js';
import { checkReaders, pullReaders } from './devices.js';
import { errorHandler } from './security.js';

// In production the built React app is served from the same server.
const dist = fileURLToPath(new URL('../../client/dist', import.meta.url));
if (existsSync(dist)) {
  // Files under /assets have their content's fingerprint in the name, so a browser may keep them for a year and
  // never ask again; a new version has new names. The page itself (index.html) is always checked, so an update
  // reaches everyone at once. Icons and the manifest are kept for a day.
  app.use(express.static(dist, { setHeaders(res, file) {
    res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : /index\.html$/.test(file) ? 'no-cache' : 'public, max-age=86400');
  } }));
  app.get('*', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(dist + '/index.html'); });
}
app.use(errorHandler);

await whenReady();
// Development (npm run dev) starts without the scheduler: a local server must not pull the office reader
// or rewrite records in the local copy while the relay and the hosted system do the real work.
// NO_SCHEDULER=1 does the same; npm run dev:scheduler runs it when a scheduler test is needed.
const scheduler = process.env.NO_SCHEDULER !== '1' && !process.argv.includes('--no-scheduler');
if (!scheduler) console.log('Scheduler off (development): no reader fetches, no daily processing.');
if (scheduler) {
  // Keep today's records current (absences, missing check-outs) and close yesterday.
  tick(); setInterval(tick, 10 * 60000);
  // Readers on the office network are checked every minute, so an unplugged reader is noticed quickly.
  const reach = () => checkReaders().catch(e => console.error('reader check failed', e));
  reach(); setInterval(reach, 60000);
  // Readers with fetching switched on are asked for their new punches every two minutes.
  const pull = () => pullReaders().catch(e => console.error('reader fetch failed', e));
  pull(); setInterval(pull, 2 * 60000);
}
app.listen(config.port, config.host, () => console.log(`Attendance server on http://localhost:${config.port}`));
