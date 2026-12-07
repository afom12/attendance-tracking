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
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(dist + '/index.html'));
}
app.use(errorHandler);

await whenReady();
if (process.env.NO_SCHEDULER !== '1') {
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
