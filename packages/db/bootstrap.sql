-- One-time database bootstrap, run by a superuser (DBA) before the first migration.
-- Creates two roles:
--   ucmaqs_owner  owns all objects and runs migrations
--   ucmaqs_app    used by the API and worker; cannot bypass row-level security
-- Replace the passwords outside development.
\set ON_ERROR_STOP on

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ucmaqs_owner') then
    create role ucmaqs_owner login password 'ucmaqs_owner_dev';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'ucmaqs_app') then
    create role ucmaqs_app login password 'ucmaqs_app_dev' nobypassrls;
  end if;
end $$;

select format('create database %I owner ucmaqs_owner', :'dbname')
where not exists (select 1 from pg_database where datname = :'dbname') \gexec

\connect :dbname
create extension if not exists pgcrypto;
create extension if not exists btree_gist;
create extension if not exists citext;
grant connect on database :"dbname" to ucmaqs_app;
