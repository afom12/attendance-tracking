// Make a backup now, or test the newest one by restoring it. Run from the server folder:
//   node --env-file=.env scripts/backup.js           make a backup in BACKUP_DIR
//   node --env-file=.env scripts/backup.js verify    restore the newest backup into a temporary database and compare
//   node --env-file=.env scripts/backup.js list      show the backups that exist
import { backupNow, verifyNow, listBackups } from '../src/backup.js';
import { pool } from '../src/db.js';

const what = process.argv[2] || 'backup';
let code = 0;
try {
  if (what === 'list') {
    const all = await listBackups();
    for (const b of all) console.log(`${b.name}  ${(b.size / 1024).toFixed(0)} KB`);
    console.log(all.length ? `${all.length} backup(s)` : 'No backups yet');
  } else if (what === 'verify') {
    const r = await verifyNow();
    console.log(`Restore check passed: ${r.file} restored into a temporary database, ${r.tables} tables and ${r.rows} rows match.`);
  } else if (what === 'backup') {
    const r = await backupNow();
    console.log(`Backup made: ${r.path} (${(r.size / 1024).toFixed(0)} KB)${r.removed.length ? `, ${r.removed.length} old backup(s) removed` : ''}`);
  } else { console.error('Use: backup.js [backup | verify | list]'); code = 2; }
} catch (e) { console.error(e.message); code = 1; }
await pool.end();
process.exit(code);
