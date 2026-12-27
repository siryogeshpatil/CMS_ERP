import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { checkPasswordPolicy } from '../auth/auth.service';
import { hashPassword, newToken, sha256 } from '../auth/crypto';
import { AccountMail } from '../ntf/account-mail.service';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/problem';
import type * as S from './iam.schemas';

const USERS: TableDef = {
  table: 'iam.users',
  fields: {
    email: 'email', mobile: 'mobile', displayName: 'display_name', status: 'status', mfaEnabled: 'mfa_enabled',
    lockedUntil: 'locked_until', lastLoginAt: 'last_login_at', validUntil: 'valid_until',
  },
};
const ROLES: TableDef = {
  table: 'iam.roles',
  fields: { groupId: 'group_id', code: 'code', name: 'name', description: 'description', isSystem: 'is_system' },
};
const ASSIGNMENTS: TableDef = {
  table: 'iam.user_role_assignments',
  fields: {
    userId: 'user_id', roleId: 'role_id', scopeType: 'scope_type', scopeId: 'scope_id', groupId: 'group_id',
    institutionId: 'institution_id', validFrom: 'valid_from', validTo: 'valid_to', revokedAt: 'revoked_at',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };

@Injectable()
export class IamService {
  constructor(
    private readonly db: DbService,
    private readonly mail: AccountMail,
  ) {}

  // ----------------------------------------------------------------- users

  /** Users the caller can manage: those with a role in the caller's scope, or created by the caller. */
  listUsers(access: AccessContext, q: S.UserListQuery & { limit: number; cursor?: string }) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.where.push(`(app.is_platform() or created_by = app.current_user_id()
        or exists (select 1 from iam.user_role_assignments a where a.user_id = iam.users.id))`);
      f.add((p) => `(email ilike '%' || ${p} || '%' or display_name ilike '%' || ${p} || '%')`, q.q);
      f.add((p) => `status = ${p}::iam.user_status`, q.status);
      return listRows<Row>(tx, USERS, f, q);
    });
  }

  getUser(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.assertUserInScope(tx, access, id, 'iam.user.view');
      const user = await getRow<Row>(tx, USERS, id, 'User');
      const { rows } = await tx.query(
        `select a.id, r.code as role, a.scope_type as "scopeType", a.scope_id as "scopeId", a.group_id as "groupId",
                a.institution_id as "institutionId", a.valid_from as "validFrom", a.valid_to as "validTo",
                a.revoked_at as "revokedAt"
           from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
          where a.user_id = $1 order by a.id`,
        [id],
      );
      return { ...user, assignments: rows };
    });
  }

  /**
   * Creates an account and emails a link to set the password (valid 72 hours).
   * The first role assignment is created in the same transaction so the account
   * is never left outside every scope.
   */
  async createUser(access: AccessContext, input: S.UserCreate) {
    const { user, token } = await this.db.tx(access, (tx) => this.inviteIn(tx, access, input));
    await this.sendInvite(user.id as string, user.email as string, token);
    return user;
  }

  /**
   * Creates the account, its first role and the invite token in the caller's transaction.
   * The caller sends the invite with sendInvite once the transaction has committed.
   */
  async inviteIn(tx: Tx, access: AccessContext, input: S.UserCreate) {
    const token = newToken();
    // Unusable random password until the invite is accepted.
    const { rows } = await tx.query(
      `insert into iam.users (email, mobile, display_name, valid_until, password_hash, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6, $6) returning id`,
      [input.email.toLowerCase(), input.mobile ?? null, input.displayName, input.validUntil ?? null,
       await hashPassword(newToken()), access.user.id],
    );
    const user = await getRow<Row>(tx, USERS, rows[0].id, 'User');
    await this.createAssignmentTx(tx, access, { ...input.assignment, userId: user.id }, 'iam.user.manage');
    await tx.query(
      `insert into iam.one_time_tokens (user_id, purpose, token_hash, expires_at)
       values ($1, 'password_reset', $2, now() + interval '72 hours')`,
      [user.id, sha256(token)],
    );
    return { user, token };
  }

  sendInvite(userId: string, email: string, token: string) {
    return this.mail.send(userId, email, 'account_invite', token);
  }

  /** Grants a role in the caller's transaction, with the same checks as a role assignment. */
  assignIn(tx: Tx, access: AccessContext, input: S.AssignmentCreate) {
    return this.createAssignmentTx(tx, access, input, 'iam.assignment.manage');
  }

  /**
   * Why the caller cannot give this role at this scope (to a new account, or to an existing one),
   * or null when they can. For checking imports before anything is written.
   */
  async grantProblem(tx: Tx, access: AccessContext, roleId: string, target: Target, newAccount: boolean): Promise<string | null> {
    if (newAccount && !access.has('iam.user.manage', target)) return 'You cannot create user accounts here';
    if (!access.has('iam.assignment.manage', target)) return 'You cannot give roles here';
    const { rows } = await tx.query('select permission_code as p from iam.role_permissions where role_id = $1', [roleId]);
    const missing = rows.map((r) => r.p as string).filter((p) => !access.has(p, target));
    return missing.length ? `You cannot give this role: it holds permissions you do not hold here (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''})` : null;
  }

  updateUser(access: AccessContext, id: string, version: number, input: S.UserUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        await this.assertUserInScope(tx, access, id, 'iam.user.manage');
        if (id === access.user.id && input.status === 'disabled') throw forbidden('You cannot disable your own account');
        const row = await updateRow<Row>(tx, USERS, id, version, input, 'User');
        if (input.status === 'disabled') {
          await tx.query('update iam.sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
        }
        return row;
      },
      { reason },
    );
  }

  unlockUser(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.assertUserInScope(tx, access, id, 'iam.user.manage');
      await tx.query('update iam.users set locked_until = null, failed_attempts = 0 where id = $1', [id]);
      await tx.query(`select ops.log_event('iam.user_unlocked', 'iam.users', $1, '{}'::jsonb)`, [id]);
      return getRow<Row>(tx, USERS, id, 'User');
    });
  }

  /** The caller must hold `permission` at the scope of at least one of the user's assignments. */
  private async assertUserInScope(tx: Tx, access: AccessContext, userId: string, permission: string) {
    const { rows: users } = await tx.query('select created_by from iam.users where id = $1', [userId]);
    if (!users[0]) throw notFound('User');
    if (access.isPlatform && access.has(permission)) return access.assert(permission);
    const { rows } = await tx.query(
      `select a.group_id, a.institution_id, a.scope_type, a.scope_id
         from iam.user_role_assignments a where a.user_id = $1 and a.revoked_at is null`,
      [userId],
    );
    const target = rows.map((r) => assignmentTarget(r)).find((t) => access.has(permission, t));
    if (target) return access.assert(permission, target);
    if (users[0].created_by === access.user.id && access.has(permission)) return access.assert(permission);
    throw notFound('User'); // outside the caller's scope: do not reveal it exists
  }

  // ----------------------------------------------------------------- roles

  listPermissions(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        'select code, module, description, requires_mfa as "requiresMfa" from iam.permissions order by code',
      );
      return { data: rows };
    });
  }

  listRoles(access: AccessContext, q: S.RoleListQuery & { limit: number; cursor?: string }) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.where.push('deleted_at is null');
      f.add((p) => `(group_id is null or group_id = ${p})`, q.groupId);
      return listRows<Row>(tx, ROLES, f, q);
    });
  }

  getRole(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const role = await getRow<Row>(tx, ROLES, id, 'Role');
      const { rows } = await tx.query(
        'select permission_code from iam.role_permissions where role_id = $1 order by 1',
        [id],
      );
      return { ...role, permissions: rows.map((r) => r.permission_code) };
    });
  }

  createRole(access: AccessContext, input: S.RoleCreate) {
    return this.db.tx(access, async (tx) => {
      const target = { groupId: input.groupId };
      access.assert('iam.role.manage', target);
      await this.assertGrantable(tx, access, input.permissions, target);
      const role = await insertRow<Row>(
        tx,
        ROLES,
        { groupId: input.groupId, code: input.code, name: input.name, description: input.description },
        access.user.id,
      );
      await this.writeRolePermissions(tx, role.id, input.permissions);
      return { ...role, permissions: [...input.permissions].sort() };
    });
  }

  setRolePermissions(access: AccessContext, id: string, permissions: string[]) {
    return this.db.tx(access, async (tx) => {
      const role = await getRow<Row>(tx, ROLES, id, 'Role');
      if (role.isSystem) throw forbidden('System roles cannot be edited; clone the role into your group instead');
      const target = { groupId: role.groupId as string };
      access.assert('iam.role.manage', target);
      await this.assertGrantable(tx, access, permissions, target);
      await tx.query('delete from iam.role_permissions where role_id = $1', [id]);
      await this.writeRolePermissions(tx, id, permissions);
      await tx.query('update iam.roles set updated_at = now() where id = $1', [id]);
      return { ...role, permissions: [...permissions].sort() };
    });
  }

  private async writeRolePermissions(tx: Tx, roleId: string, permissions: string[]) {
    if (!permissions.length) return;
    await tx.query(
      'insert into iam.role_permissions (role_id, permission_code) select $1, unnest($2::text[])',
      [roleId, permissions],
    );
  }

  /** No privilege escalation: you can only hand out permissions you hold at that scope. */
  private async assertGrantable(tx: Tx, access: AccessContext, permissions: string[], target: Target) {
    const { rows } = await tx.query('select code from iam.permissions where code = any($1::text[])', [permissions]);
    const known = new Set(rows.map((r) => r.code));
    const unknown = permissions.filter((p) => !known.has(p));
    if (unknown.length) throw unprocessable(`Unknown permissions: ${unknown.join(', ')}`);
    const missing = permissions.filter((p) => !access.has(p, target));
    if (missing.length) throw forbidden(`You cannot grant permissions you do not hold here: ${missing.join(', ')}`);
  }

  // ----------------------------------------------------------- assignments

  listAssignments(access: AccessContext, q: S.AssignmentListQuery & { limit: number; cursor?: string }) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `user_id = ${p}`, q.userId);
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      if (!q.includeRevoked) f.where.push('revoked_at is null');
      return listRows<Row>(tx, ASSIGNMENTS, f, q);
    });
  }

  createAssignment(access: AccessContext, input: S.AssignmentCreate) {
    return this.db.tx(access, (tx) => this.createAssignmentTx(tx, access, input, 'iam.assignment.manage'));
  }

  private async createAssignmentTx(tx: Tx, access: AccessContext, input: S.AssignmentCreate, permission: string) {
    if (input.userId === access.user.id) throw forbidden('You cannot grant roles to yourself');
    const target = await this.resolveScope(tx, input.scopeType, input.scopeId);
    if (input.scopeType === 'platform' && !access.isPlatform) throw forbidden('Only platform administrators grant platform scope');
    access.assert(permission, target);
    access.assert('iam.assignment.manage', target);

    const role = await getRow<Row>(tx, ROLES, input.roleId, 'Role');
    if (role.groupId && role.groupId !== target.groupId) throw unprocessable('This role belongs to another group');
    const { rows } = await tx.query('select permission_code from iam.role_permissions where role_id = $1', [role.id]);
    await this.assertGrantable(tx, access, rows.map((r) => r.permission_code), target);

    const scopeId = ['platform', 'group', 'institution'].includes(input.scopeType) ? null : (input.scopeId ?? null);
    const { rows: dup } = await tx.query(
      `select 1 from iam.user_role_assignments
        where user_id = $1 and role_id = $2 and scope_type = $3::iam.scope_type and revoked_at is null
          and scope_id is not distinct from $4::uuid and group_id is not distinct from $5::uuid
          and institution_id is not distinct from $6::uuid`,
      [input.userId, input.roleId, input.scopeType, scopeId, target.groupId ?? null, target.institutionId ?? null],
    );
    if (dup.length) throw conflict('The user already has this role at this scope');

    return insertRow<Row>(
      tx,
      ASSIGNMENTS,
      {
        userId: input.userId,
        roleId: input.roleId,
        scopeType: input.scopeType,
        scopeId,
        groupId: target.groupId ?? null,
        institutionId: target.institutionId ?? null,
        validTo: input.validTo,
      },
      access.user.id,
    );
  }

  revokeAssignment(access: AccessContext, id: string, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const a = await getRow<Row>(tx, ASSIGNMENTS, id, 'Role assignment', true);
        if (a.revokedAt) throw conflict('Already revoked');
        if (a.scopeType === 'platform' && !access.isPlatform) throw forbidden();
        access.assert(
          'iam.assignment.manage',
          assignmentTarget({ group_id: a.groupId, institution_id: a.institutionId, scope_type: a.scopeType, scope_id: a.scopeId }),
        );
        const { rows } = await tx.query(
          'update iam.user_role_assignments set revoked_at = now() where id = $1 returning id',
          [id],
        );
        return { id: rows[0].id, revoked: true };
      },
      { reason },
    );
  }

  /** Looks up where a scope sits in the hierarchy (under RLS: out-of-scope ids are not found). */
  private async resolveScope(tx: Tx, scopeType: S.AssignableScope, scopeId?: string): Promise<Target> {
    const one = async (sql: string) => {
      const { rows } = await tx.query(sql, [scopeId]);
      if (!rows[0]) throw unprocessable('Scope does not exist or is not in your scope');
      return rows[0];
    };
    switch (scopeType) {
      case 'platform':
        return {};
      case 'group':
        return { groupId: (await one('select id from org.groups where id = $1')).id };
      case 'institution': {
        const r = await one('select id, group_id from org.institutions where id = $1');
        return { groupId: r.group_id, institutionId: r.id };
      }
      case 'campus': {
        const r = await one('select id, group_id, institution_id from org.campuses where id = $1');
        return { groupId: r.group_id, institutionId: r.institution_id, campusId: r.id };
      }
      case 'department': {
        const r = await one('select id, group_id, institution_id, campus_id from org.departments where id = $1');
        return { groupId: r.group_id, institutionId: r.institution_id, campusId: r.campus_id, departmentId: r.id };
      }
    }
  }
}

function assignmentTarget(r: { group_id: unknown; institution_id: unknown; scope_type: unknown; scope_id: unknown }): Target {
  const t: Target = { groupId: (r.group_id as string) ?? undefined, institutionId: (r.institution_id as string) ?? null };
  if (r.scope_type === 'campus') t.campusId = r.scope_id as string;
  if (r.scope_type === 'department') t.departmentId = r.scope_id as string;
  return t;
}
