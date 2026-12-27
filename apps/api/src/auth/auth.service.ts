import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { Problem, unprocessable } from '../common/problem';
import { AccessContext, type Assignment, type ScopeType } from './access';
import {
  decryptField,
  dummyPasswordHash,
  encryptField,
  hashPassword,
  newToken,
  newTotpSecret,
  otpauthUrl,
  sha256,
  verifyPassword,
  verifyTotp,
} from './crypto';
import { AccountMail } from '../ntf/account-mail.service';

export interface RequestMeta {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  token: string;
  csrfToken: string;
  absoluteExpiresAt: Date;
}

export type LoginResult =
  | ({ status: 'ok'; userId: string } & IssuedSession)
  | { status: 'mfa_required'; challengeToken: string };

const invalidCredentials = () => new Problem(401, 'invalid-credentials', 'Invalid email or password');

export const PASSWORD_RULES = 'at least 12 characters, not containing your email name';

export function checkPasswordPolicy(password: string, email: string): void {
  const local = email.split('@')[0].toLowerCase();
  if (password.length < 12 || password.length > 128 || (local.length >= 4 && password.toLowerCase().includes(local))) {
    throw unprocessable(`Password must be ${PASSWORD_RULES}`, [{ path: 'password', message: PASSWORD_RULES }]);
  }
}

@Injectable()
export class AuthService {
  private mfaPermissions?: Set<string>;

  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly mail: AccountMail,
  ) {}

  // -------------------------------------------------------------------------
  // Sign-in
  // -------------------------------------------------------------------------

  async login(emailInput: string, password: string, meta: RequestMeta): Promise<LoginResult> {
    const email = emailInput.trim().toLowerCase();
    const user = await this.db.authTx(async (tx) => {
      const { rows } = await tx.query(
        `select id, password_hash, status, failed_attempts, locked_until, mfa_enabled, valid_until
           from iam.users where email = $1 for update`,
        [email],
      );
      return rows[0] as
        | {
            id: string;
            password_hash: string;
            status: string;
            failed_attempts: number;
            locked_until: Date | null;
            mfa_enabled: boolean;
            valid_until: Date | null;
          }
        | undefined;
    });

    if (!user) {
      await verifyPassword(await dummyPasswordHash(), password); // equal timing for unknown emails
      throw invalidCredentials();
    }

    const ok = await verifyPassword(user.password_hash, password);
    const now = new Date();
    const locked = user.locked_until && user.locked_until > now;
    const usable = user.status === 'active' && (!user.valid_until || user.valid_until > now);

    if (!ok || locked || !usable) {
      if (!ok && !locked) await this.recordFailure(user.id, user.failed_attempts, meta);
      else await this.logEvent(user.id, 'auth.login_refused', { reason: locked ? 'locked' : 'inactive' }, meta);
      throw invalidCredentials();
    }

    if (user.mfa_enabled) {
      const challengeToken = newToken();
      await this.db.authTx(
        async (tx) => {
          await tx.query(
            `insert into iam.one_time_tokens (user_id, purpose, token_hash, expires_at)
             values ($1, 'mfa_login', $2, now() + interval '5 minutes')`,
            [user.id, sha256(challengeToken)],
          );
          await tx.query('update iam.users set failed_attempts = 0 where id = $1', [user.id]);
        },
        user.id,
        meta,
      );
      return { status: 'mfa_required', challengeToken };
    }

    const session = await this.issueSession(user.id, false, meta);
    return { status: 'ok', userId: user.id, ...session };
  }

  async verifyMfaLogin(challengeToken: string, code: string, meta: RequestMeta): Promise<LoginResult> {
    const row = await this.db.authTx(async (tx) => {
      const { rows } = await tx.query(
        `select t.id, t.user_id, t.attempts, u.mfa_secret_enc
           from iam.one_time_tokens t join iam.users u on u.id = t.user_id
          where t.token_hash = $1 and t.purpose = 'mfa_login' and t.used_at is null and t.expires_at > now()
            and u.status = 'active'
          for update of t`,
        [sha256(challengeToken)],
      );
      return rows[0] as { id: string; user_id: string; attempts: number; mfa_secret_enc: string } | undefined;
    });
    if (!row) throw new Problem(401, 'invalid-challenge', 'Sign-in challenge expired. Sign in again');

    const secret = decryptField(row.mfa_secret_enc, this.config.FIELD_ENCRYPTION_KEY);
    if (!verifyTotp(secret, code)) {
      await this.db.authTx(
        async (tx) => {
          // Five wrong codes burn the challenge.
          await tx.query(
            `update iam.one_time_tokens set attempts = attempts + 1,
                    used_at = case when attempts + 1 >= 5 then now() else null end
              where id = $1`,
            [row.id],
          );
          await this.logEventTx(tx, row.user_id, 'auth.mfa_failed', {});
        },
        row.user_id,
        meta,
      );
      throw new Problem(401, 'invalid-mfa-code', 'The verification code is not correct');
    }

    await this.db.authTx(
      (tx) => tx.query('update iam.one_time_tokens set used_at = now() where id = $1', [row.id]),
      row.user_id,
      meta,
    );
    const session = await this.issueSession(row.user_id, true, meta);
    return { status: 'ok', userId: row.user_id, ...session };
  }

  private async recordFailure(userId: string, previous: number, meta: RequestMeta) {
    const attempts = previous + 1;
    const lock = attempts >= this.config.LOCKOUT_THRESHOLD;
    await this.db.authTx(
      async (tx) => {
        await tx.query(
          `update iam.users
              set failed_attempts = $2,
                  locked_until = case when $3 then now() + make_interval(mins => $4) else locked_until end
            where id = $1`,
          [userId, lock ? 0 : attempts, lock, this.config.LOCKOUT_MINUTES],
        );
        await this.logEventTx(tx, userId, lock ? 'auth.locked' : 'auth.login_failed', { attempts });
      },
      userId,
      meta,
    );
  }

  private async issueSession(userId: string, mfaVerified: boolean, meta: RequestMeta): Promise<IssuedSession> {
    const token = newToken();
    const csrfToken = newToken();
    const absoluteExpiresAt = new Date(Date.now() + this.config.SESSION_ABSOLUTE_HOURS * 3_600_000);
    await this.db.authTx(
      async (tx) => {
        await tx.query(
          `insert into iam.sessions (user_id, token_hash, csrf_hash, mfa_verified_at, ip, user_agent,
                                     expires_at, absolute_expires_at)
           values ($1, $2, $3, case when $4 then now() end, $5, $6, now() + make_interval(mins => $7), $8)`,
          [
            userId,
            sha256(token),
            sha256(csrfToken),
            mfaVerified,
            meta.ip,
            meta.userAgent?.slice(0, 400) ?? null,
            this.config.SESSION_IDLE_MINUTES,
            absoluteExpiresAt,
          ],
        );
        await tx.query('update iam.users set failed_attempts = 0, locked_until = null, last_login_at = now() where id = $1', [
          userId,
        ]);
        await this.logEventTx(tx, userId, 'auth.login', { mfa: mfaVerified });
      },
      userId,
      meta,
    );
    return { token, csrfToken, absoluteExpiresAt };
  }

  // -------------------------------------------------------------------------
  // Per-request authentication
  // -------------------------------------------------------------------------

  /** Resolves a session token to an access context, sliding the idle expiry. */
  async authenticate(token: string, meta: RequestMeta): Promise<{ access: AccessContext; csrfHash: string } | null> {
    const session = await this.db.authTx(async (tx) => {
      const { rows } = await tx.query(
        `select s.id, s.user_id, s.csrf_hash, s.mfa_verified_at, s.last_seen_at,
                u.email, u.display_name, u.mfa_enabled
           from iam.sessions s join iam.users u on u.id = s.user_id
          where s.token_hash = $1 and s.revoked_at is null
            and s.expires_at > now() and s.absolute_expires_at > now()
            and u.status = 'active' and (u.valid_until is null or u.valid_until > now())`,
        [sha256(token)],
      );
      const s = rows[0];
      if (s && Date.now() - new Date(s.last_seen_at).getTime() > 60_000) {
        await tx.query(
          `update iam.sessions set last_seen_at = now(),
                  expires_at = least(absolute_expires_at, now() + make_interval(mins => $2))
            where id = $1`,
          [s.id, this.config.SESSION_IDLE_MINUTES],
        );
      }
      return s;
    });
    if (!session) return null;

    const assignments = await this.loadAssignments(session.user_id);
    const access = new AccessContext(
      { id: session.user_id, email: session.email, displayName: session.display_name, mfaEnabled: session.mfa_enabled },
      session.id,
      assignments,
      !!session.mfa_verified_at,
      await this.getMfaPermissions(),
      meta.requestId,
      meta.ip,
    );
    return { access, csrfHash: session.csrf_hash };
  }

  async loadAssignments(userId: string): Promise<Assignment[]> {
    return this.db.authTx(async (tx) => {
      const { rows } = await tx.query(
        `select a.id, a.role_id, r.code as role_code, a.scope_type, a.scope_id, a.group_id, a.institution_id,
                coalesce(array_agg(rp.permission_code) filter (where rp.permission_code is not null), '{}') as perms
           from iam.user_role_assignments a
           join iam.roles r on r.id = a.role_id and r.deleted_at is null
           left join iam.role_permissions rp on rp.role_id = r.id
          where a.user_id = $1 and a.revoked_at is null
            and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
          group by a.id, r.code`,
        [userId],
      );
      return rows.map((r) => ({
        id: r.id,
        roleId: r.role_id,
        roleCode: r.role_code,
        scopeType: r.scope_type as ScopeType,
        scopeId: r.scope_id,
        groupId: r.group_id,
        institutionId: r.institution_id,
        permissions: new Set<string>(r.perms),
      }));
    }, userId);
  }

  async getMfaPermissions(): Promise<Set<string>> {
    if (!this.mfaPermissions) {
      const { rows } = await this.db.pool.query('select code from iam.permissions where requires_mfa');
      this.mfaPermissions = new Set(rows.map((r) => r.code));
    }
    return this.mfaPermissions;
  }

  async logout(access: AccessContext, meta: RequestMeta): Promise<void> {
    await this.db.authTx(
      async (tx) => {
        await tx.query('update iam.sessions set revoked_at = now() where id = $1', [access.sessionId]);
        await this.logEventTx(tx, access.user.id, 'auth.logout', {});
      },
      access.user.id,
      meta,
    );
  }

  // -------------------------------------------------------------------------
  // MFA enrolment
  // -------------------------------------------------------------------------

  async startMfaEnrolment(access: AccessContext): Promise<{ secret: string; otpauthUrl: string }> {
    const secret = newTotpSecret();
    await this.db.authTx(
      (tx) =>
        tx.query('update iam.users set mfa_pending_secret_enc = $2 where id = $1', [
          access.user.id,
          encryptField(secret, this.config.FIELD_ENCRYPTION_KEY),
        ]),
      access.user.id,
    );
    return { secret, otpauthUrl: otpauthUrl(secret, access.user.email) };
  }

  async confirmMfaEnrolment(access: AccessContext, code: string, meta: RequestMeta): Promise<void> {
    await this.db.authTx(
      async (tx) => {
        const { rows } = await tx.query('select mfa_pending_secret_enc from iam.users where id = $1 for update', [
          access.user.id,
        ]);
        const pending = rows[0]?.mfa_pending_secret_enc as string | null;
        if (!pending) throw new Problem(409, 'conflict', 'Start MFA enrolment first');
        const secret = decryptField(pending, this.config.FIELD_ENCRYPTION_KEY);
        if (!verifyTotp(secret, code)) throw new Problem(422, 'invalid-mfa-code', 'The verification code is not correct');
        await tx.query(
          `update iam.users set mfa_enabled = true, mfa_secret_enc = mfa_pending_secret_enc,
                  mfa_pending_secret_enc = null where id = $1`,
          [access.user.id],
        );
        // The session that proved the code counts as MFA-verified.
        await tx.query('update iam.sessions set mfa_verified_at = now() where id = $1', [access.sessionId]);
        await this.logEventTx(tx, access.user.id, 'auth.mfa_enabled', {});
      },
      access.user.id,
      meta,
    );
  }

  // -------------------------------------------------------------------------
  // Passwords
  // -------------------------------------------------------------------------

  /** Always succeeds from the caller's view, so it cannot be used to discover accounts. */
  async forgotPassword(emailInput: string, meta: RequestMeta): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    const token = newToken();
    const userId = await this.db.authTx(async (tx) => {
      const { rows } = await tx.query(`select id from iam.users where email = $1 and status = 'active'`, [email]);
      if (!rows[0]) return null;
      await tx.query(
        `insert into iam.one_time_tokens (user_id, purpose, token_hash, expires_at)
         values ($1, 'password_reset', $2, now() + interval '30 minutes')`,
        [rows[0].id, sha256(token)],
      );
      return rows[0].id as string;
    });
    if (userId) {
      await this.logEvent(userId, 'auth.password_reset_requested', {}, meta);
      // A failed send is recorded in the delivery log; the answer stays the same, so it reveals nothing about the account.
      await this.mail.send(userId, email, 'password_reset', token).catch(() => undefined);
    }
  }

  async resetPassword(token: string, newPassword: string, meta: RequestMeta): Promise<void> {
    await this.db.authTx(async (tx) => {
      const { rows } = await tx.query(
        `select t.id, t.user_id, u.email from iam.one_time_tokens t join iam.users u on u.id = t.user_id
          where t.token_hash = $1 and t.purpose = 'password_reset' and t.used_at is null and t.expires_at > now()
          for update of t`,
        [sha256(token)],
      );
      const row = rows[0];
      if (!row) throw new Problem(400, 'invalid-token', 'This reset link is invalid or has expired');
      checkPasswordPolicy(newPassword, row.email);
      await tx.query('select set_config($1, $2, true)', ['app.user_id', row.user_id]);
      await this.setPasswordTx(tx, row.user_id, newPassword);
      await tx.query('update iam.one_time_tokens set used_at = now() where id = $1', [row.id]);
      await this.logEventTx(tx, row.user_id, 'auth.password_reset', {});
    }, undefined, meta);
  }

  async changePassword(access: AccessContext, current: string, next: string, meta: RequestMeta): Promise<void> {
    await this.db.authTx(
      async (tx) => {
        const { rows } = await tx.query('select password_hash from iam.users where id = $1 for update', [access.user.id]);
        if (!(await verifyPassword(rows[0].password_hash, current))) throw invalidCredentials();
        checkPasswordPolicy(next, access.user.email);
        await this.setPasswordTx(tx, access.user.id, next, access.sessionId);
        await this.logEventTx(tx, access.user.id, 'auth.password_changed', {});
      },
      access.user.id,
      meta,
    );
  }

  /** Sets a new password and signs out every other session. */
  private async setPasswordTx(tx: Tx, userId: string, password: string, keepSessionId?: string) {
    await tx.query(
      `update iam.users set password_hash = $2, password_changed_at = now(), failed_attempts = 0, locked_until = null
        where id = $1`,
      [userId, await hashPassword(password)],
    );
    await tx.query(
      `update iam.sessions set revoked_at = now()
        where user_id = $1 and revoked_at is null and ($2::uuid is null or id <> $2::uuid)`,
      [userId, keepSessionId ?? null],
    );
  }

  // -------------------------------------------------------------------------

  private async logEvent(userId: string, action: string, details: Record<string, unknown>, meta: RequestMeta) {
    await this.db.authTx((tx) => this.logEventTx(tx, userId, action, details), userId, meta);
  }

  private async logEventTx(tx: Tx, userId: string, action: string, details: Record<string, unknown>) {
    await tx.query(`select ops.log_event($1, 'iam.users', $2, $3::jsonb)`, [action, userId, JSON.stringify(details)]);
  }
}
