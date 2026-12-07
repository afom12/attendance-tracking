# Moving the attendance system to Vercel

## How it fits together

```
 Staff (phone / computer, anywhere)  ──HTTPS──▶  Vercel  ◀──▶  Neon PostgreSQL (Frankfurt)
                                                   ▲
                    punches every 2 min, and       │
                    "run the regular work" (5 min) │
                                                   │
 Office: fingerprint reader ◀── office computer running the relay (relay/relay.mjs)
         192.168.100.44          (must stay on, cabled to the reader's network)
```

- **Vercel** serves the screens (client/dist) and the API (`api/index.mjs` → `server/src/app.js`).
- **Neon** holds the database. Vercel cannot keep a database itself.
- **The relay** is needed because Vercel cannot reach a device inside the office network.
  It reads the reader and sends punches to `/api/devices/push`, and every 5 minutes it starts the
  cloud's regular work (`/api/cron/tick`: absences, missing check-outs, reminders).
  Vercel Cron also runs that work once a day (midnight Ethiopian time) in case the relay is off.
- If the office computer is off, staff can still open the system, but new punches arrive only when
  it is back on. The reader keeps them meanwhile.

## Limits on Vercel

- **Plan:** Vercel's free Hobby plan is for personal, non-commercial use. A company system belongs on Pro.
- Leave documents are limited to 3 MB, because Vercel accepts at most 4.5 MB per request.
- Some Settings > Devices buttons ("Check now", "Fetch now", "Show people on this reader") need to reach
  the reader, so they only work from the office server, not from Vercel. The relay does the fetching instead.
- Backups: Neon keeps its own history (point-in-time restore). The office backup folder is not used in the cloud.

## Steps

1. Push the code to GitHub.
2. vercel.com → sign up with the GitHub account that owns the repository → **Add New → Project** →
   import the repository. Leave the build settings alone (vercel.json sets them).
3. In the project: **Storage → Create Database → Neon (Postgres)**, region **Frankfurt (eu-central-1)**,
   connect it to the project. This adds `DATABASE_URL` to the project.
4. **Settings → Environment Variables**: add `JWT_SECRET`, `CRON_SECRET` and `TRUST_PROXY` from `server/.env.cloud`.
5. Copy the Neon connection string into `server/.env.cloud` (the `DATABASE_URL=` line).
6. Move the data (stop the office server first):
   `cd server` → `node --env-file=.env scripts/copy-to-cloud.js`. It refuses a cloud database that is not empty
   and compares row counts at the end.
7. **Deployments → Redeploy**. Open the vercel.app address and log in with the usual account.
8. Fill in `relay/.env` (see `relay/.env.example`), then switch the office computer from the server to the relay:
   run `deploy/windows/stop-attendance.cmd`, then change the Startup shortcut to point to `start-relay-hidden.vbs`.
