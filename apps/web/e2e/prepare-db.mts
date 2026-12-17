// Recreates the throwaway e2e database and loads demo data. Playwright runs this
// before starting the API (see playwright.config.ts). Never point it at real data.
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '../../..');
const SUPER = process.env.PGSUPER_URL ?? 'postgres://postgres@localhost:5432/postgres';
const OWNER = 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e';

if (process.env.MAIL_OUTBOX_DIR) await rm(process.env.MAIL_OUTBOX_DIR, { recursive: true, force: true });

const s = new pg.Client({ connectionString: SUPER });
await s.connect();
await s.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = 'ucmaqs_e2e'`);
await s.query('drop database if exists ucmaqs_e2e');
await s.end();

execFileSync('psql', [SUPER, '-q', '-v', 'dbname=ucmaqs_e2e', '-f', path.join(root, 'packages/db/bootstrap.sql')], { stdio: 'inherit' });
const env = { ...process.env, DATABASE_OWNER_URL: OWNER };
execFileSync('node', [path.join(root, 'packages/db/src/migrate.ts')], { env, stdio: 'inherit' });
execFileSync('node', [path.join(root, 'packages/db/src/seed-demo.ts')], { env, stdio: 'inherit' });
