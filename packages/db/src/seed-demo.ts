// Demonstration data only. Never run against production.
// Creates a fictional group with two colleges and a platform administrator.
//   DATABASE_OWNER_URL=... SEED_ADMIN_EMAIL=admin@demo.test SEED_ADMIN_PASSWORD=... node src/seed-demo.ts
import { hash } from '@node-rs/argon2';
import pg from 'pg';

const url = process.env.DATABASE_OWNER_URL;
const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@demo.test';
const password = process.env.SEED_ADMIN_PASSWORD;
if (!url || !password || password.length < 12) {
  console.error('Set DATABASE_OWNER_URL and SEED_ADMIN_PASSWORD (12+ characters)');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to load demo data with NODE_ENV=production');
  process.exit(1);
}

const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  await c.query('begin');
  const exists = await c.query(`select 1 from org.groups where code = 'DEMO'`);
  if (exists.rowCount) {
    console.log('Demo data already present');
    await c.query('rollback');
  } else {
    const one = async (sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0].id as string;
    const g = await one(`insert into org.groups (code, name) values ('DEMO', 'Demo Educational Group') returning id`, []);
    for (const [code, name, city] of [
      ['DAC', 'Demo Arts and Commerce College', 'Pune'],
      ['DEC', 'Demo Engineering College', 'Nashik'],
    ]) {
      const inst = await one(
        `insert into org.institutions (group_id, code, name, address) values ($1, $2, $3, $4) returning id`,
        [g, code, name, JSON.stringify({ city, state: 'Maharashtra' })],
      );
      const campus = await one(
        `insert into org.campuses (group_id, institution_id, code, name) values ($1, $2, 'MAIN', 'Main campus') returning id`,
        [g, inst],
      );
      await c.query(
        `insert into org.departments (group_id, institution_id, campus_id, code, name)
         values ($1, $2, $3, 'GEN', 'General Studies')`,
        [g, inst, campus],
      );
    }
    await c.query(
      `insert into org.awarding_authorities (authority_type, code, name, state)
       values ('university', 'DEMO-UNI', 'Demo State University', 'Maharashtra')`,
    );
    const admin = await one(
      `insert into iam.users (email, display_name, password_hash) values ($1, 'Demo Administrator', $2) returning id`,
      [email, await hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 })],
    );
    await c.query(
      `insert into iam.user_role_assignments (user_id, role_id, scope_type)
       select $1, id, 'platform' from iam.roles where code = 'super_admin' and group_id is null`,
      [admin],
    );
    await c.query('commit');
    console.log(`Demo data loaded. Sign in as ${email}, then enrol MFA to unlock administrative actions.`);
  }
} finally {
  await c.end();
}
