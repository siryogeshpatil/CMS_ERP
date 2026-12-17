import pg from 'pg';
import { migrate } from '@ucmaqs/db/migrate';

export const TEST_DB = process.env.TEST_DB_NAME ?? 'ucmaqs_test';
const SUPER = process.env.PGSUPER_URL ?? 'postgres://postgres@localhost:5432/postgres';

/** Recreates the test database from scratch and applies every migration once per run. */
export default async function setup() {
  const admin = new pg.Client({ connectionString: SUPER });
  await admin.connect();
  try {
    await admin.query(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'ucmaqs_owner') then
        create role ucmaqs_owner login password 'ucmaqs_owner_dev'; end if;
      if not exists (select 1 from pg_roles where rolname = 'ucmaqs_app') then
        create role ucmaqs_app login password 'ucmaqs_app_dev' nobypassrls; end if;
    end $$`);
    await admin.query(`drop database if exists ${TEST_DB} with (force)`);
    await admin.query(`create database ${TEST_DB} owner ucmaqs_owner`);
  } finally {
    await admin.end();
  }
  const db = new pg.Client({ connectionString: superUrlFor(TEST_DB) });
  await db.connect();
  await db.query('create extension pgcrypto; create extension btree_gist; create extension citext');
  await db.query(`grant connect on database ${TEST_DB} to ucmaqs_app`);
  await db.end();
  await migrate(urlFor('ucmaqs_owner', 'ucmaqs_owner_dev', TEST_DB), () => {});
}

export function urlFor(user: string, password: string, db: string): string {
  const base = new URL(SUPER);
  base.username = user;
  base.password = password;
  base.pathname = `/${db}`;
  return base.toString();
}

/** The superuser from PGSUPER_URL, with its password, connected to another database. */
export function superUrlFor(db: string): string {
  const base = new URL(SUPER);
  base.pathname = `/${db}`;
  return base.toString();
}
