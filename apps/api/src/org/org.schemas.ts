import { z } from 'zod';
import { code, name, updateOf, uuid } from '../common/validation';
import { LANGUAGE_CODES } from '../ntf/languages';

const status = z.enum(['active', 'inactive']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const address = z
  .strictObject({
    line1: z.string().max(200).optional(),
    line2: z.string().max(200).optional(),
    city: z.string().max(100).optional(),
    district: z.string().max(100).optional(),
    state: z.string().max(100).optional(),
    pincode: z.string().regex(/^\d{6}$/).optional(),
    country: z.string().max(100).optional(),
  })
  .default({});
const search = z.string().trim().max(100).optional();

export const groupCreate = z.strictObject({ code, name, settings: z.record(z.string(), z.unknown()).default({}) });
export const groupUpdate = z.strictObject({ name: name.optional(), settings: z.record(z.string(), z.unknown()).optional(), status: status.optional() });
export const groupListQuery = z.object({ status: status.optional(), q: search });

export const institutionCreate = z.strictObject({
  groupId: uuid,
  code,
  name,
  institutionType: z.string().trim().min(2).max(50).default('college'),
  aisheCode: z.string().trim().max(20).optional(),
  address,
  timezone: z.string().max(64).default('Asia/Kolkata'),
  /** The language messages go out in when a person has not chosen one. */
  defaultLanguage: z.enum(LANGUAGE_CODES, { message: 'not a language templates can be written in' }).default('en'),
});
export const institutionUpdate = updateOf(institutionCreate.omit({ groupId: true, code: true })).extend({ status: status.optional() });
export const institutionListQuery = z.object({ groupId: uuid.optional(), status: status.optional(), q: search });

const childCode = z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/, 'letters, digits, _ or -, up to 32 characters');
export const campusCreate = z.strictObject({ institutionId: uuid, code: childCode, name, address });
export const campusUpdate = z.strictObject({ name: name.optional(), address: address.unwrap().optional(), status: status.optional() });
export const childListQuery = z.object({ institutionId: uuid.optional(), status: status.optional(), q: search });

export const departmentCreate = z.strictObject({ institutionId: uuid, campusId: uuid.optional(), code: childCode, name });
export const departmentUpdate = z.strictObject({ name: name.optional(), campusId: uuid.nullable().optional(), status: status.optional() });
export const departmentListQuery = childListQuery.extend({ campusId: uuid.optional() });

const authorityType = z.enum([
  'university', 'board', 'awarding_authority', 'certification_authority', 'professional_body', 'industry_partner',
]);
export const authorityCreate = z.strictObject({
  groupId: uuid.optional(),
  authorityType,
  code,
  name: z.string().trim().min(2).max(300),
  state: z.string().trim().max(100).optional(),
  website: z.string().url().max(300).optional(),
});
export const authorityUpdate = authorityCreate.omit({ groupId: true, code: true }).partial().extend({ status: status.optional() });
export const authorityListQuery = z.object({ authorityType: authorityType.optional(), status: status.optional(), q: search });

const affiliationStatus = z.enum(['applied', 'active', 'expired', 'withdrawn', 'cancelled']);
export const affiliationCreate = z
  .strictObject({
    institutionId: uuid,
    authorityId: uuid,
    coverageCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,32}$/).default('ALL'),
    affiliationNo: z.string().trim().min(1).max(100),
    approvalRef: z.string().trim().max(200).optional(),
    registrationNo: z.string().trim().max(100).optional(),
    validFrom: isoDate,
    validTo: isoDate.optional(),
    sanctionedIntake: z.number().int().min(0).max(100_000).optional(),
    status: affiliationStatus.default('active'),
    notes: z.string().max(2000).optional(),
  })
  .refine((v) => !v.validTo || v.validTo >= v.validFrom, { message: 'validTo must be on or after validFrom', path: ['validTo'] });
export const affiliationUpdate = z.strictObject({
  approvalRef: z.string().trim().max(200).optional(),
  registrationNo: z.string().trim().max(100).optional(),
  validFrom: isoDate.optional(),
  validTo: isoDate.nullable().optional(),
  sanctionedIntake: z.number().int().min(0).max(100_000).nullable().optional(),
  status: affiliationStatus.optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export const affiliationListQuery = z.object({
  institutionId: uuid.optional(),
  authorityId: uuid.optional(),
  status: affiliationStatus.optional(),
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
});

export type GroupCreate = z.infer<typeof groupCreate>;
export type GroupUpdate = z.infer<typeof groupUpdate>;
export type GroupListQuery = z.infer<typeof groupListQuery>;
export type InstitutionCreate = z.infer<typeof institutionCreate>;
export type InstitutionUpdate = z.infer<typeof institutionUpdate>;
export type InstitutionListQuery = z.infer<typeof institutionListQuery>;
export type CampusCreate = z.infer<typeof campusCreate>;
export type CampusUpdate = z.infer<typeof campusUpdate>;
export type ChildListQuery = z.infer<typeof childListQuery>;
export type DepartmentCreate = z.infer<typeof departmentCreate>;
export type DepartmentUpdate = z.infer<typeof departmentUpdate>;
export type DepartmentListQuery = z.infer<typeof departmentListQuery>;
export type AuthorityCreate = z.infer<typeof authorityCreate>;
export type AuthorityUpdate = z.infer<typeof authorityUpdate>;
export type AuthorityListQuery = z.infer<typeof authorityListQuery>;
export type AffiliationCreate = z.infer<typeof affiliationCreate>;
export type AffiliationUpdate = z.infer<typeof affiliationUpdate>;
export type AffiliationListQuery = z.infer<typeof affiliationListQuery>;
