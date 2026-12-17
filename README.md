# UCMAQS

Unified College Management, Academic Quality & Administration System: one platform for many institutions, universities and course structures, with one academic record per student.

The design is in the SRS and architecture document reviewed on 17 Dec 2026. This repository is at **Phase 1 (foundation)**.

## What works today

| Area | Status |
| --- | --- |
| Database foundation | PostgreSQL schemas `app`, `org`, `iam`, `ops`; UUIDv7 keys; optimistic-lock versions; plain SQL migrations with checksums |
| Tenant isolation | Row-level security on every tenant table, driven by a per-transaction context; the API role cannot bypass it |
| Audit log | Append-only, monthly partitions, SHA-256 hash chain with a verification endpoint; secrets are never logged |
| Sign-in | Argon2id passwords, httpOnly session cookies with idle and absolute expiry, CSRF header check, lockout after 5 failures, per-IP and per-email rate limits |
| MFA | TOTP enrolment and sign-in step; sensitive permissions require an MFA-verified session |
| Passwords | Reset by one-time link, change, invite-to-set-password; other sessions revoked on change |
| RBAC | 21 Phase 1 permissions, 20 system roles from SRS section 8, scoped assignments (platform, group, institution, campus, department), custom group roles, no self-grant and no privilege escalation |
| Org masters API | Groups, institutions, campuses, departments, universities and other awarding bodies, affiliations with overlap protection, expiry query and history |
| Tests | 44 integration tests against a real PostgreSQL database (auth, isolation, RLS without the app, org masters, RBAC, audit tamper detection) |

Not done yet in Phase 1: the Next.js admin shell (milestone M1.6), generated OpenAPI documentation, a Redis-backed rate limiter for multiple API instances, and a verified Docker build (the Dockerfile and Compose file are written but have not been run).

## Layout

```
apps/api           NestJS 12 API (TypeScript, SWC build, Vitest + Supertest)
packages/db        SQL migrations, migration runner, bootstrap and demo seed
scripts/dev-db.sh  Creates roles and database, runs migrations
docker/            Container init script for PostgreSQL
```

## Run locally

Requirements: Node.js 22, pnpm 10, PostgreSQL 16 or later (17 recommended) with a superuser.

```bash
pnpm install
PGSUPER_URL=postgres://postgres@localhost:5432/postgres scripts/dev-db.sh ucmaqs

# demo data (fictional group, two colleges, a platform admin)
cd packages/db
DATABASE_OWNER_URL=postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs \
SEED_ADMIN_PASSWORD='choose-a-long-password' node src/seed-demo.ts
cd ../..

# API on http://localhost:4000/api/v1
cp .env.example .env   # then set FIELD_ENCRYPTION_KEY
pnpm --filter @ucmaqs/api build
set -a; . ./.env; set +a; pnpm --filter @ucmaqs/api start
```

The demo admin must enrol MFA (`POST /api/v1/auth/mfa/enroll`, then `/mfa/confirm`) before creating groups or managing users and roles.

## Tests

```bash
PGSUPER_URL=postgres://postgres@localhost:5432/postgres pnpm test
```

The test run drops and recreates a database named `ucmaqs_test`.

## Defaults adopted while the SRS questions are open

These follow SRS section 18.1 and are easy to change:

- Backend is NestJS (decided).
- Deployment is Docker-based and cloud-agnostic; an Indian AWS region is assumed for production.
- One student master record per person per group, with separate enrolments (Phase 2).
- The schema supports many groups; a multi-group admin UI is deferred.
- Pilot universities and team size are still open; demo data uses fictional names.

## Conventions

- Every tenant query runs through `DbService.tx(access, ...)`, which sets the RLS context.
- Services check the exact scope with `access.assert(permission, target)`; routes only check that the permission exists somewhere.
- Records outside the caller's scope return 404, so their existence is not revealed.
- Updates need `If-Match: "<version>"`; an optional `X-Reason` header is stored in the audit log.
- Errors are RFC 9457 `application/problem+json`.
- Organisation records are deactivated, never deleted.
