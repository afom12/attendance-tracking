// Database backups (NFR-05): one file a day made with pg_dump, kept for BACKUP_KEEP_DAYS days,
// and a restore check that proves a backup can really be read back.
// A backup holds everything, including password hashes: keep the folder private and copy it off this computer.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile, stat, unlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.js';
import { q, q1 } from './db.js';
import { today, weekdayOf, notify } from './util.js';

const FILE = /^attendance_\d{8}-\d{6}\.dump$/;
const exe = process.platform === 'win32' ? '.exe' : '';

// pg_dump and pg_restore: from PG_BIN, else the usual install folders, else the PATH.
function tool(name) {
  const dirs = [config.pgBin];
  for (const [root, sub] of [['C:\\Program Files\\PostgreSQL', 'bin'], ['/usr/lib/postgresql', 'bin']]) {
    if (!existsSync(root)) continue;
    for (const v of readdirSync(root).sort((a, b) => parseFloat(b) - parseFloat(a))) dirs.push(path.join(root, v, sub));
  }
  for (const d of dirs) if (d && existsSync(path.join(d, name + exe))) return path.join(d, name + exe);
  return name;
}
// The password travels in the environment of the child process, never on its command line.
function pgEnv(url, database) {
  const u = new URL(url.trim());
  const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: database || decodeURIComponent(u.pathname.slice(1)) };
  if (u.searchParams.get('sslmode')) env.PGSSLMODE = u.searchParams.get('sslmode');
  return env;
}
function run(name, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool(name), args, { env, windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => reject(new Error(e.code === 'ENOENT'
      ? `${name} was not found. Install the PostgreSQL client tools, or set PG_BIN to the folder that holds ${name}.` : e.message)));
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${name} failed: ${err.trim().slice(0, 500) || 'exit ' + code}`)));
  });
}
const sha256 = file => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});
async function tableCounts(client) {
  const out = {};
  for (const { tablename } of (await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).rows)
    out[tablename] = (await client.query(`SELECT count(*)::int AS n FROM "${tablename}"`)).rows[0].n;
  return out;
}
const stamp = d => new Date(d.getTime() + 180 * 60000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);   // East Africa Time
const remember = (key, value) => q('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [key, String(value)]);

export async function listBackups(dir = config.backupDir) {
  if (!dir || !existsSync(dir)) return [];
  const out = [];
  for (const name of (await readdir(dir)).filter(n => FILE.test(n)).sort().reverse()) {
    const s = await stat(path.join(dir, name));
    out.push({ name, file: path.join(dir, name), size: s.size, made_at: s.mtime });
  }
  return out;
}

// Make one backup. The row counts in the note beside it come from the very same moment as the dump
// (one shared snapshot), so the restore check can compare them exactly.
export async function runBackup({ dir = config.backupDir, keepDays = config.backupKeepDays, url = process.env.DATABASE_URL } = {}) {
  if (!dir) throw new Error('BACKUP_DIR is not set: say where backups are kept');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `attendance_${stamp(new Date())}.dump`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  let tables;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snap = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    tables = await tableCounts(client);
    await run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--snapshot=${snap}`, `--file=${file}`], pgEnv(url));
    await client.query('COMMIT');
  } catch (e) {
    await unlink(file).catch(() => {});
    throw e;
  } finally { await client.end().catch(() => {}); }
  const note = { file: path.basename(file), made_at: new Date().toISOString(), size: (await stat(file)).size, sha256: await sha256(file), tables };
  await writeFile(file + '.json', JSON.stringify(note, null, 2));

  // Old backups go, but the newest three always stay, whatever their age.
  const all = await listBackups(dir), removed = [];
  for (const b of all.slice(3)) {
    if (Date.now() - b.made_at.getTime() <= keepDays * 864e5) continue;
    await unlink(b.file).catch(() => {}); await unlink(b.file + '.json').catch(() => {});
    removed.push(b.name);
  }
  return { ...note, path: file, removed };
}

// Prove a backup works: check the file is unchanged, restore it into a new empty database,
// compare every table's row count with the note made at backup time, then remove that database.
export async function verifyBackup({ file, dir = config.backupDir, url = process.env.DATABASE_URL } = {}) {
  file = file || (await listBackups(dir))[0]?.file;
  if (!file || !existsSync(file)) throw new Error('There is no backup to check');
  if (!existsSync(file + '.json')) throw new Error(`The note for ${path.basename(file)} is missing, so there is nothing to compare with`);
  const note = JSON.parse(await readFile(file + '.json', 'utf8'));
  if (await sha256(file) !== note.sha256) throw new Error(`${path.basename(file)} has changed since it was made (the checksum does not match). Do not rely on it.`);

  const temp = `attendance_restorecheck_${Date.now()}`;
  const main = new pg.Client({ connectionString: url });
  await main.connect();
  const problems = [];
  let restored = {};
  try {
    try { await main.query(`CREATE DATABASE ${temp}`); }
    catch (e) { throw new Error(`Could not create a database for the restore check (${e.message}). The database user needs permission to create databases.`); }
    try {
      await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${temp}`, file], pgEnv(url, temp));
      const u = new URL(url.trim()); u.pathname = '/' + temp;
      const check = new pg.Client({ connectionString: u.toString() });
      await check.connect();
      try { restored = await tableCounts(check); } finally { await check.end(); }
      for (const [table, n] of Object.entries(note.tables))
        if (restored[table] !== n) problems.push(`${table}: ${n} rows in the backup note, ${restored[table] ?? 'missing'} after restoring`);
    } finally { await main.query(`DROP DATABASE IF EXISTS ${temp} WITH (FORCE)`).catch(() => {}); }
  } finally { await main.end().catch(() => {}); }
  if (problems.length) throw new Error(`Restore check of ${path.basename(file)} failed: ${problems.join('; ')}`);
  const rows = Object.values(restored).reduce((a, b) => a + b, 0);
  return { ok: true, file: path.basename(file), tables: Object.keys(restored).length, rows };
}

export async function backupStatus() {
  const s = Object.fromEntries((await q("SELECT key, value FROM settings WHERE key LIKE 'backup_%'")).map(r => [r.key.slice(7), r.value]));
  const files = await listBackups();
  return { enabled: !!config.backupDir, keep_days: config.backupKeepDays, count: files.length,
    latest: files[0] ? { name: files[0].name, size: files[0].size, made_at: files[0].made_at } : null,
    last_ok_at: s.last_ok_at || null, last_error: s.last_error || null, verified_at: s.verified_at || null,
    verified_file: s.verified_file || null, verify_error: s.verify_error || null };
}
// One step with its result remembered, so HR can see on screen when it last worked.
export async function backupNow() {
  try {
    const r = await runBackup();
    await remember('backup_last_ok_at', new Date().toISOString()); await remember('backup_last_error', '');
    return r;
  } catch (e) { await remember('backup_last_error', e.message); throw e; }
}
export async function verifyNow() {
  try {
    const r = await verifyBackup();
    await remember('backup_verified_at', new Date().toISOString()); await remember('backup_verified_file', r.file); await remember('backup_verify_error', '');
    return r;
  } catch (e) { await remember('backup_verify_error', e.message); throw e; }
}

const tellAdmins = async (title, body, key) => {
  for (const a of await q("SELECT id FROM employees WHERE role IN ('admin', 'it_admin') AND active")) await notify(a.id, title, body, { key, link: '/settings?tab=Backups' });
};
// Called by the 10-minute scheduler: the first run of each day makes the backup, and once a week
// (Sunday, or when it has never been done) the newest backup is restored as a test.
// A failure is retried at the next run and administrators are told once that day.
export async function dailyBackup() {
  if (!config.backupDir) return null;
  const t = today(), eat = iso => iso ? new Date(new Date(iso).getTime() + 180 * 60000).toISOString().slice(0, 10) : '';
  const last = await q1("SELECT value FROM settings WHERE key = 'backup_last_ok_at'");
  if (eat(last?.value) === t) return null;
  try { await backupNow(); }
  catch (e) {
    console.error('Backup failed:', e.message);
    await tellAdmins('The database backup failed', `Today's backup could not be made: ${e.message}`, `backup-failed-${t}`);
    return { ok: false };
  }
  const verified = await q1("SELECT value FROM settings WHERE key = 'backup_verified_at'");
  if (!verified?.value || weekdayOf(t) === 0) {
    try { await verifyNow(); }
    catch (e) {
      console.error('Backup restore check failed:', e.message);
      await tellAdmins('The backup restore check failed', e.message, `backup-verify-failed-${t}`);
    }
  }
  return { ok: true };
}
