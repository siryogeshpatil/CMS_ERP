import { z } from 'zod';
import { uuid } from '../common/validation';

export const assignableScopes = ['platform', 'group', 'institution', 'campus', 'department'] as const;
export type AssignableScope = (typeof assignableScopes)[number];

export const assignmentCreate = z
  .strictObject({
    userId: uuid,
    roleId: uuid,
    scopeType: z.enum(assignableScopes),
    scopeId: uuid.optional(),
    validTo: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((v) => v.scopeType === 'platform' || !!v.scopeId, { message: 'scopeId is required', path: ['scopeId'] });
export type AssignmentCreate = z.infer<typeof assignmentCreate>;

export const userCreate = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(254),
  mobile: z.string().regex(/^\+?[0-9]{10,15}$/).optional(),
  displayName: z.string().trim().min(1).max(200),
  validUntil: z.iso.datetime({ offset: true }).optional(),
  assignment: z.strictObject({
    roleId: uuid,
    scopeType: z.enum(assignableScopes),
    scopeId: uuid.optional(),
    validTo: z.iso.datetime({ offset: true }).optional(),
  }),
});
export type UserCreate = z.infer<typeof userCreate>;

export const userUpdate = z.strictObject({
  displayName: z.string().trim().min(1).max(200).optional(),
  mobile: z.string().regex(/^\+?[0-9]{10,15}$/).nullable().optional(),
  status: z.enum(['active', 'disabled']).optional(),
  validUntil: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type UserUpdate = z.infer<typeof userUpdate>;

export const userListQuery = z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'disabled']).optional() });
export type UserListQuery = z.infer<typeof userListQuery>;

const permissionList = z.array(z.string().regex(/^[a-z_]+(\.[a-z_]+){2}$/)).max(500).transform((xs) => [...new Set(xs)]);
export const roleCreate = z.strictObject({
  groupId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,48}$/),
  name: z.string().trim().min(2).max(100),
  description: z.string().max(500).optional(),
  permissions: permissionList,
});
export type RoleCreate = z.infer<typeof roleCreate>;
export const rolePermissions = z.strictObject({ permissions: permissionList });
export const roleListQuery = z.object({ groupId: uuid.optional() });
export type RoleListQuery = z.infer<typeof roleListQuery>;

export const assignmentListQuery = z.object({
  userId: uuid.optional(),
  institutionId: uuid.optional(),
  includeRevoked: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});
export type AssignmentListQuery = z.infer<typeof assignmentListQuery>;
