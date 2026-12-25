// Runs each test file against its own empty, throwaway database and a fresh server, then removes the database.
// Run from the server folder:  node --env-file=.env test/run.js [file ...]     (default: every test)
// DATABASE_URL is used only to reach the PostgreSQL server; the real database is never touched.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = p => fileURLToPath(new URL(p, import.meta.url));
const ALL = ['it-pages.js', 'health.js', 'breaks.js', 'smoke.js', 'security.js', 'backup.js', 'devices.js', 'hr.js', 'monthreport.js', 'exceptions.js', 'exception-rules.js', 'dashboard.js', 'approvals.js', 'live.js', 'once.js', 'roles.js'];
const files = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL (it is used only to reach the PostgreSQL server).'); process.exit(2); }
const dbUrl = name => { const u = new URL(process.env.DATABASE_URL.trim()); u.pathname = '/' + name; return u.toString(); };
const TEST_DB = 'attendance_smoketest', PORT = process.env.TEST_PORT || '4100';

async function admin(sql) {
  const c = new pg.Client({ connectionString: dbUrl('postgres') });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}
const run = (file, env, opts = {}) => spawn(process.execPath, [file], { cwd: here('..'), env: { ...process.env, ...env }, stdio: 'inherit', ...opts });
const exit = child => new Promise(resolve => child.on('exit', code => resolve(code ?? 1)));

let failed = 0;
for (const file of files) {
  console.log(`\n===== ${file} =====`);
  // Tests that need no server or database of their own say so in their first line.
  const { readFileSync, existsSync } = await import('node:fs');
  if (!existsSync(here('./' + file))) { console.log('(not found, skipped)'); continue; }
  const standalone = /^\/\/ standalone/.test(readFileSync(here('./' + file), 'utf8'));
  const env = { DATABASE_URL: dbUrl(TEST_DB), PORT, BASE: `http://localhost:${PORT}`, NO_SCHEDULER: '1',
    ADMIN_PASSWORD: 'ChangeMe123', JWT_SECRET: 'test-secret-used-only-by-the-automated-tests', NODE_ENV: 'test', BACKUP_DIR: '', TRUST_PROXY: '1' };
  if (standalone) { if (await exit(run('test/' + file, env))) failed++; continue; }

  await admin(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${TEST_DB}`);
  const server = run('src/index.js', env, { stdio: ['ignore', 'ignore', 'inherit'] });
  let up = false;
  for (let i = 0; i < 100 && !up && server.exitCode == null; i++) {
    await new Promise(r => setTimeout(r, 200));
    up = await fetch(`${env.BASE}/api/me`).then(() => true, () => false);
  }
  if (!up) { console.error('The test server did not start.'); failed++; }
  else if (await exit(run('test/' + file, env))) failed++;
  server.kill();
  await exit(server).catch(() => {});
  await admin(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
}
console.log(failed ? `\n${failed} test file(s) FAILED` : '\nAll test files passed');
process.exit(failed ? 1 : 0);
