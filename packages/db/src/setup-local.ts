// One-step local setup that works the same on Windows, macOS and Linux (no bash or psql needed).
//   PGSUPER_URL=postgres://postgres:<password>@localhost:5432/postgres pnpm setup:local
// It creates the two database roles and the database, applies migrations, writes a .env
// file with a fresh encryption key if none exists, and loads demo data when
// SEED_ADMIN_PASSWORD is set. Local machines only: the role passwords are development defaults.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const superUrl = process.env.PGSUPER_URL ?? 'postgres://postgres@localhost:5432/postgres';
const dbName = process.env.DB_NAME ?? 'ucmaqs';
if (!/^[a-z_][a-z0-9_]*$/.test(dbName)) throw new Error('DB_NAME must be lowercase letters, digits and _');
if (process.env.NODE_ENV === 'production') throw new Error('setup-local is for local machines only');

const withDb = (url: string, db: string, user?: string, password?: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = password ?? '';
  }
  return u.toString();
};

async function run(url: string, fn: (c: pg.Client) => Promise<void>) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await fn(c);
  } finally {
    await c.end();
  }
}

console.log(`1/4 Creating roles and database "${dbName}"`);
await run(superUrl, async (c) => {
  await c.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'ucmaqs_owner') then
      create role ucmaqs_owner login password 'ucmaqs_owner_dev';
    end if;
    if not exists (select 1 from pg_roles where rolname = 'ucmaqs_app') then
      create role ucmaqs_app login password 'ucmaqs_app_dev' nobypassrls;
    end if;
  end $$`);
  const { rowCount } = await c.query('select 1 from pg_database where datname = $1', [dbName]);
  if (!rowCount) await c.query(`create database ${dbName} owner ucmaqs_owner`);
});
await run(withDb(superUrl, dbName), async (c) => {
  for (const ext of ['pgcrypto', 'btree_gist', 'citext']) await c.query(`create extension if not exists ${ext}`);
  await c.query(`grant connect on database ${dbName} to ucmaqs_app`);
});

const host = new URL(superUrl);
const ownerUrl = withDb(superUrl, dbName, 'ucmaqs_owner', 'ucmaqs_owner_dev');
const appUrl = withDb(superUrl, dbName, 'ucmaqs_app', 'ucmaqs_app_dev');

console.log('2/4 Applying migrations');
execFileSync(process.execPath, [join(here, 'migrate.ts')], { stdio: 'inherit', env: { ...process.env, DATABASE_OWNER_URL: ownerUrl } });

const envFile = join(root, '.env');
if (existsSync(envFile)) {
  console.log('3/4 Keeping the existing .env file');
} else {
  console.log('3/4 Writing .env with a new encryption key');
  writeFileSync(
    envFile,
    [
      '# Local development settings, created by setup-local. Never commit this file.',
      `DATABASE_URL=${appUrl}`,
      `DATABASE_OWNER_URL=${ownerUrl}`,
      `FIELD_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
      'COOKIE_SECURE=false',
      'PORT=4000',
      'WEB_BASE_URL=http://localhost:3000',
      `MAIL_OUTBOX_DIR=${join(root, 'local-mail')}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
}

if (process.env.SEED_ADMIN_PASSWORD) {
  console.log('4/4 Loading demo data');
  execFileSync(process.execPath, [join(here, 'seed-demo.ts')], { stdio: 'inherit', env: { ...process.env, DATABASE_OWNER_URL: ownerUrl } });
} else {
  console.log('4/4 Skipped demo data (set SEED_ADMIN_PASSWORD to load it)');
}
console.log(`\nDone. Database ${dbName} on ${host.hostname}:${host.port || 5432}. Start the app with: pnpm local`);
