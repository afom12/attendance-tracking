// Copies the whole attendance database (this computer) into the cloud database, for the move to Vercel.
// The cloud address is read from server/.env.cloud (DATABASE_URL=...), so it never has to be typed or shown.
// Run from server/: node --env-file=.env scripts/copy-to-cloud.js
// Stop the office server first, so no punch arrives between the copy and the switch to the relay.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import pg from 'pg';

const cloudFile = new URL('../.env.cloud', import.meta.url);
if (!existsSync(cloudFile)) { console.error('Put DATABASE_URL=<the cloud connection string> in server/.env.cloud first.'); process.exit(1); }
const cloud = /^DATABASE_URL=(.+)$/m.exec(readFileSync(cloudFile, 'utf8'))?.[1]?.trim().replace(/^["']|["']$/g, '');
if (!cloud) { console.error('server/.env.cloud has no DATABASE_URL line.'); process.exit(1); }
const local = new URL(process.env.DATABASE_URL.trim());
const bin = (process.env.PG_BIN || 'C:\\Program Files\\PostgreSQL\\18\\bin') + '\\';

// 1. The cloud database must be empty, so nothing there is overwritten by mistake.
const c = new pg.Client({ connectionString: cloud }); await c.connect();
const tables = (await c.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].n;
const version = (await c.query('SHOW server_version')).rows[0].server_version;
console.log(`Cloud database: PostgreSQL ${version}, ${tables} tables.`);
if (tables > 0 && process.argv[2] !== '--replace') {
  console.error('The cloud database already has tables. Run again with --replace to overwrite them with this computer\'s data.');
  await c.end(); process.exit(1);
}

// 2. Copy: a dump of this computer's database, restored into the cloud.
const dir = 'C:\\Users\\TE\\Downloads\\trade-ethiopia-attendance-backups'; mkdirSync(dir, { recursive: true });
const file = `${dir}\\move-to-cloud-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.dump`;
const env = { ...process.env, PGPASSWORD: decodeURIComponent(local.password) };
execFileSync(bin + 'pg_dump', ['-Fc', '-h', local.hostname, '-p', local.port || '5432', '-U', decodeURIComponent(local.username), '-f', file, local.pathname.slice(1)], { env, stdio: 'inherit' });
console.log('Copy of this computer\'s data: ' + file);
try {
  // Neon's pooled address ("-pooler") hands each statement to any connection; a restore needs one
  // steady session, so it goes to the direct address of the same database.
  const direct = new URL(cloud); direct.hostname = direct.hostname.replace('-pooler.', '.');
  execFileSync(bin + 'pg_restore', ['--no-owner', '--no-acl', '--clean', '--if-exists', '-d', direct.toString(), file], { stdio: 'inherit' });
} catch (e) {
  console.warn('pg_restore reported problems (often harmless version notes). The counts below show whether the data arrived.');
}

// 3. Ethiopian time as the database default, then compare row counts on both sides.
const db = (await c.query('SELECT current_database() AS d')).rows[0].d;
await c.query(`ALTER DATABASE "${db.replace(/"/g, '""')}" SET timezone TO 'Africa/Addis_Ababa'`).catch(e => console.warn('Time zone not set:', e.message));
const l = new pg.Client({ connectionString: process.env.DATABASE_URL }); await l.connect();
let same = true;
for (const t of ['employees', 'punches', 'attendance', 'leave_requests', 'leave_balances', 'audit_log', 'devices', 'settings']) {
  const a = (await l.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, b = (await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
  console.log(`${t.padEnd(16)} here ${String(a).padStart(6)}   cloud ${String(b).padStart(6)}${a === b ? '' : '   <- DIFFERENT'}`);
  if (a !== b) same = false;
}
await l.end(); await c.end();
console.log(same ? '\nAll data is in the cloud.' : '\nSome tables differ: do not switch over yet.');
process.exit(same ? 0 : 1);
