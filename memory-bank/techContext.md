# Tech context

**Stack**

- Language / runtime: Node.js 20+ (ES modules), developed on Node 22 / Windows 11
- Framework: Express 4 API (server/), React 18 + Vite 5 + react-router 6 (client/), PostgreSQL 14+ (local: 18 on port 5433)
- Package manager: npm (separate package.json in server/ and client/)
- Major dependencies: pg, bcryptjs, jsonwebtoken, exceljs, helmet, express-rate-limit

**Environment**

- Node / Python / etc. versions:
- Required env vars (names only; no secrets): DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD, PORT; optional NODE_ENV, TRUST_PROXY, HOST, BACKUP_DIR, BACKUP_KEEP_DAYS, PG_BIN, SESSION_HOURS, *_RATE_LIMIT (see server/.env.example)

**Build & test**

- Commands: server `npm run dev`, `npm test`, `npm run backup`, `npm run backup:verify`; client `npm run dev`, `npm run build` (the server serves client/dist)

**Constraints**

- Hosting, browser support, API limits: one server process (scheduler and rate limits are in-process); HTTPS by a proxy in front (deploy/Caddyfile); pg_dump/pg_restore needed for backups; all business times are EAT (UTC+3)
