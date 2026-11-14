// Backup and restore checks (NFR-05). A real pg_dump and a real pg_restore into a temporary database.
// Run through the test runner: node --env-file=.env test/run.js backup.js
import { mkdtemp, rm, writeFile, appendFile, utimes, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const B = process.env.BASE || 'http://localhost:4100';
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, p, body, tk) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const { runBackup, verifyBackup, listBackups, dailyBackup } = await import('../src/backup.js');
const { pool, q, q1 } = await import('../src/db.js');
const dir = await mkdtemp(path.join(tmpdir(), 'attendance-backup-test-'));

// Some data to carry through the backup.
let r = await call('POST', '/api/auth/login', { username: 'admin', password: 'ChangeMe123' });
const token = (await call('POST', '/api/auth/change-password', { current: 'ChangeMe123', next: 'Admin-Test-2026' }, r.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Stores' }, token)).id;
for (let i = 1; i <= 5; i++) await call('POST', '/api/employees', { employee_no: 'B00' + i, full_name: 'Backup Person ' + i, fingerprint_id: '50' + i, department_id: dept, hire_date: '2024-01-01' }, token);
await call('POST', '/api/punches/import', { csv: [1, 2, 3, 4, 5].map(i => `50${i},2026-01-05 08:4${i}:00\n50${i},2026-01-05 17:3${i}:00`).join('\n') }, token);

const b1 = await runBackup({ dir });
check('pg_dump makes a backup file with a note beside it', b1.size > 1000 && /^attendance_\d{8}-\d{6}\.dump$/.test(b1.file) && /^[0-9a-f]{64}$/.test(b1.sha256), b1);
check('the note records every table and its row count', b1.tables.employees === 6 && b1.tables.punches === 10 && b1.tables.attendance >= 5 && b1.tables.audit_log > 0 && Object.keys(b1.tables).length >= 17, b1.tables);

let v = await verifyBackup({ dir });
check('restore check: the backup restores into a new database and every table matches', v.ok && v.file === b1.file && v.tables === Object.keys(b1.tables).length && v.rows === Object.values(b1.tables).reduce((a, n) => a + n, 0), v);
r = await q("SELECT datname FROM pg_database WHERE datname LIKE 'attendance_restorecheck_%'");
check('the temporary database is removed afterwards', r.length === 0, r);

// The restored copy really holds the data, not just the right number of rows: restore again by hand and read it.
const { spawnSync } = await import('node:child_process');
const pgmod = (await import('pg')).default;
const u = new URL(process.env.DATABASE_URL); const temp = 'attendance_restorecheck_manual';
await q(`DROP DATABASE IF EXISTS ${temp} WITH (FORCE)`); await q(`CREATE DATABASE ${temp}`);
const { existsSync, readdirSync } = await import('node:fs');
const exe = process.platform === 'win32' ? '.exe' : '';
const bins = [process.env.PG_BIN, ...['C:\\Program Files\\PostgreSQL', '/usr/lib/postgresql'].filter(existsSync).flatMap(root => readdirSync(root).sort((a, b) => parseFloat(b) - parseFloat(a)).map(ver => path.join(root, ver, 'bin')))].filter(Boolean);
const pgRestore = bins.map(d => path.join(d, 'pg_restore' + exe)).find(existsSync) || 'pg_restore';
const out = spawnSync(pgRestore, ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${temp}`, b1.path],
  { env: { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password) }, encoding: 'utf8' });
u.pathname = '/' + temp;
const copy = new pgmod.Client({ connectionString: u.toString() }); await copy.connect();
const live = await q("SELECT employee_no, full_name, fingerprint_id, password_hash FROM employees ORDER BY employee_no");
const back = (await copy.query("SELECT employee_no, full_name, fingerprint_id, password_hash FROM employees ORDER BY employee_no")).rows;
const att = (await copy.query("SELECT count(*)::int AS n FROM attendance WHERE status IN ('present','late') AND worked_min > 0")).rows[0].n;
const guard = await copy.query("DELETE FROM audit_log").then(() => 'deleted', e => e.message);
await copy.end(); await q(`DROP DATABASE IF EXISTS ${temp} WITH (FORCE)`);
check('restored employees are identical to the originals', out.status === 0 && JSON.stringify(live) === JSON.stringify(back) && back.length === 6, out.stderr || [live.length, back.length]);
check('restored attendance holds the calculated days', att === 5, att);
check('the audit log protection is restored with the data', /cannot be changed/.test(guard), guard);

// Later changes in the live database do not make an older backup look wrong.
await call('POST', '/api/employees', { employee_no: 'B099', full_name: 'Added Later', department_id: dept }, token);
v = await verifyBackup({ dir });
check('an older backup still checks out after new data is added', v.ok, v);

// A damaged or altered file is caught before it is trusted.
await appendFile(b1.path, 'tampered');
let msg = await verifyBackup({ dir }).then(() => 'accepted', e => e.message);
check('a backup file that was changed is refused (checksum)', /checksum/.test(msg), msg);
await writeFile(b1.path, 'this is not a backup');
const note = JSON.parse(await readFile(b1.path + '.json', 'utf8'));
const { createHash } = await import('node:crypto');
note.sha256 = createHash('sha256').update('this is not a backup').digest('hex');
await writeFile(b1.path + '.json', JSON.stringify(note));
msg = await verifyBackup({ dir }).then(() => 'accepted', e => e.message);
check('a file that is not a real backup fails the restore', /pg_restore failed/.test(msg), msg);
r = await q("SELECT datname FROM pg_database WHERE datname LIKE 'attendance_restorecheck_%'");
check('the temporary database is removed after a failed check too', r.length === 0, r);

// Keeping: old files go after the keep period, but the newest three always stay.
await rm(b1.path); await rm(b1.path + '.json');
const old = new Date(Date.now() - 40 * 864e5);
for (const day of ['01', '02', '03', '04', '05']) {
  const f = path.join(dir, `attendance_202501${day}-010000.dump`);
  await writeFile(f, 'old'); await writeFile(f + '.json', '{}'); await utimes(f, old, old);
}
const b2 = await runBackup({ dir, keepDays: 30 });
let names = (await listBackups(dir)).map(b => b.name);
check('backups older than 30 days are removed, the newest three are kept', b2.removed.length === 3 && names.length === 3 && names[0] === b2.file && names.includes('attendance_20250105-010000.dump') && names.includes('attendance_20250104-010000.dump'), [b2.removed, names]);
check('the notes of removed backups are removed with them', (await readdir(dir)).length === 6, await readdir(dir));

msg = await runBackup({ dir: '' }).then(() => 'made', e => e.message);
check('with no backup folder set, the reason is stated', /BACKUP_DIR/.test(msg), msg);
check('the daily job does nothing when backups are not set up', (await dailyBackup()) === null, null);
r = await call('GET', '/api/system/backup', null, token);
check('HR can see the backup status', r.status === 200 && r.enabled === false && r.keep_days === 30, r);
r = await call('POST', '/api/system/backup', {}, token);
check('starting a backup without a folder is refused with the reason', r.status === 409 && /BACKUP_DIR/.test(r.error), r);
check('a failed backup is remembered for the status screen', /BACKUP_DIR/.test((await q1("SELECT value FROM settings WHERE key = 'backup_last_error'"))?.value || ''), null);

await rm(dir, { recursive: true, force: true });
await pool.end();
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
