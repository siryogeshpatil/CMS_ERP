import { forbidden, Problem } from '../common/problem';

export type ScopeType =
  | 'platform'
  | 'group'
  | 'institution'
  | 'campus'
  | 'department'
  | 'programme'
  | 'subject_offering'
  | 'student_set'
  | 'self';

export interface Assignment {
  id: string;
  roleId: string;
  roleCode: string;
  scopeType: ScopeType;
  scopeId: string | null;
  groupId: string | null;
  institutionId: string | null;
  permissions: Set<string>;
}

/** The org position of a record being acted on. Pass every level you know. */
export interface Target {
  groupId?: string;
  institutionId?: string | null;
  campusId?: string | null;
  departmentId?: string | null;
}

export interface PermissionScope {
  all: boolean;
  groupIds: string[];
  institutionIds: string[];
  campusIds: string[];
  departmentIds: string[];
}

export interface UserSummary {
  id: string;
  email: string;
  displayName: string;
  mfaEnabled: boolean;
}

/**
 * What the signed-in user may do, and where. Built once per request from the
 * user's active role assignments. Row-level security in PostgreSQL enforces the
 * tenant boundary again underneath.
 */
export class AccessContext {
  constructor(
    readonly user: UserSummary,
    readonly sessionId: string,
    readonly assignments: Assignment[],
    readonly mfaVerified: boolean,
    readonly mfaPermissions: Set<string>,
    readonly requestId: string,
    readonly ip: string | null,
  ) {}

  get isPlatform(): boolean {
    return this.assignments.some((a) => a.scopeType === 'platform');
  }

  /**
   * Assignments that reach org data. A 'self' assignment (a student's own portal access) reaches
   * none: it is left out of the row-level security context, and the portal reads the student's
   * own records only through the portal.* database functions.
   */
  private get orgAssignments(): Assignment[] {
    return this.assignments.filter((a) => a.scopeType !== 'self');
  }

  /** Groups the user belongs to at any level. */
  get groupIds(): string[] {
    return unique(this.orgAssignments.map((a) => a.groupId).filter(isString));
  }

  /** Groups where the user has a group-wide scope. */
  get fullGroupIds(): string[] {
    return unique(this.assignments.filter((a) => a.scopeType === 'group').map((a) => a.groupId).filter(isString));
  }

  /** Institutions reached through institution-level or narrower scopes. */
  get institutionIds(): string[] {
    return unique(this.orgAssignments.map((a) => a.institutionId).filter(isString));
  }

  /** All permission codes the user holds anywhere. */
  get permissionCodes(): string[] {
    return unique(this.assignments.flatMap((a) => [...a.permissions])).sort();
  }

  /**
   * True if the user holds `permission` at a scope covering `target`.
   * Without a target, true if the user holds it anywhere (used by route guards).
   */
  has(permission: string, target?: Target): boolean {
    return this.assignments.some((a) => a.permissions.has(permission) && covers(a, target));
  }

  /**
   * True if the user holds `permission` at any scope inside `groupId` (or platform-wide).
   * Only for reading group-owned masters, such as regulations, that every unit of a group uses.
   */
  hasInGroup(permission: string, groupId: string): boolean {
    return this.assignments.some(
      (a) => a.permissions.has(permission) && (a.scopeType === 'platform' || a.groupId === groupId),
    );
  }

  /**
   * True if the user holds `permission` at any scope inside the institution (or above it).
   * Only for reading institution-wide settings that department staff also work under.
   */
  hasInInstitution(permission: string, groupId: string, institutionId: string): boolean {
    return this.assignments.some(
      (a) =>
        a.permissions.has(permission) &&
        (a.scopeType === 'platform' || (a.scopeType === 'group' && a.groupId === groupId) || a.institutionId === institutionId),
    );
  }

  assertInGroup(permission: string, groupId: string): void {
    if (!this.hasInGroup(permission, groupId)) throw forbidden(`Missing permission ${permission} for this group`);
    this.assertMfa(permission);
  }

  /**
   * Where the user holds `permission`, for filtering lists of records that sit below the
   * institution level (such as students) more tightly than row-level security does.
   */
  scopeOf(permission: string): PermissionScope {
    const held = this.assignments.filter((a) => a.permissions.has(permission));
    const ids = (t: ScopeType, key: 'groupId' | 'institutionId' | 'scopeId') =>
      unique(held.filter((a) => a.scopeType === t).map((a) => a[key]).filter(isString));
    return {
      all: held.some((a) => a.scopeType === 'platform'),
      groupIds: ids('group', 'groupId'),
      institutionIds: ids('institution', 'institutionId'),
      campusIds: ids('campus', 'scopeId'),
      departmentIds: ids('department', 'scopeId'),
    };
  }

  /** Throws 403 unless allowed; also enforces MFA step-up for sensitive permissions. */
  assert(permission: string, target?: Target): void {
    if (!this.has(permission, target)) throw forbidden(`Missing permission ${permission} for this scope`);
    this.assertMfa(permission);
  }

  /** MFA step-up for an act that a sensitive permission would cover, where the act is allowed some other way (such as a workflow step). */
  requireMfaAs(permission: string): void {
    this.assertMfa(permission);
  }

  private assertMfa(permission: string): void {
    if (this.mfaPermissions.has(permission) && !this.mfaVerified) {
      throw new Problem(
        403,
        'mfa-required',
        'Multi-factor authentication required',
        'Enable MFA on your account and sign in with it to perform this action',
      );
    }
  }
}

function covers(a: Assignment, t?: Target): boolean {
  if (a.scopeType === 'platform') return true;
  if (!t) return true;
  switch (a.scopeType) {
    case 'group':
      return !!t.groupId && t.groupId === a.groupId;
    case 'institution':
      return !!t.institutionId && t.institutionId === a.institutionId;
    case 'campus':
      return !!t.campusId && t.campusId === a.scopeId;
    case 'department':
      return !!t.departmentId && t.departmentId === a.scopeId;
    default:
      // Programme, subject and student scopes never cover org-level records.
      return false;
  }
}

const isString = (v: unknown): v is string => typeof v === 'string';
const unique = <T>(xs: T[]): T[] => [...new Set(xs)];
