import { z } from 'zod';
import { code, name, uuid } from '../common/validation';
import { normaliseAadhaar } from '../stu/identity';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const personName = z.string().trim().min(1).max(100);
const aadhaar = z.string().transform((v, ctx) => {
  const n = normaliseAadhaar(v);
  if (!n) {
    ctx.addIssue({ code: 'custom', message: 'not a valid Aadhaar number (12 digits with a valid check digit)' });
    return z.NEVER;
  }
  return n;
});

// ------------------------------------------------------------- cycles
export const cycleCreate = z
  .strictObject({
    programmeVersionId: uuid,
    batchId: uuid.nullable().optional(),
    code,
    name,
    opensOn: isoDate,
    closesOn: isoDate,
    acceptsPublic: z.boolean().default(false),
    noticeVersion: z.string().trim().min(1).max(40),
    rules: z.unknown(),
    /** The admission fee, charged when the application becomes an enrolment; 0 charges nothing. */
    feeHeadId: uuid.nullable().optional(),
    admissionFee: z.number().min(0).max(10000000).default(0),
    feeDueDays: z.number().int().min(0).max(180).default(15),
  })
  .refine((c) => c.closesOn >= c.opensOn, { path: ['closesOn'], message: 'must be on or after the opening date' });
export const cycleUpdate = z.strictObject({
  batchId: uuid.nullable().optional(),
  name: name.optional(),
  opensOn: isoDate.optional(),
  closesOn: isoDate.optional(),
  acceptsPublic: z.boolean().optional(),
  noticeVersion: z.string().trim().min(1).max(40).optional(),
  rules: z.unknown().optional(),
  feeHeadId: uuid.nullable().optional(),
  admissionFee: z.number().min(0).max(10000000).optional(),
  feeDueDays: z.number().int().min(0).max(180).optional(),
});
export const cycleStatus = z.strictObject({ status: z.enum(['open', 'closed']) });
export const cycleListQuery = z.object({
  institutionId: uuid.optional(),
  programmeVersionId: uuid.optional(),
  status: z.enum(['draft', 'open', 'closed']).optional(),
});
export const seatsReplace = z.strictObject({
  seats: z
    .array(z.strictObject({ categoryId: uuid.nullable(), seats: z.number().int().min(0).max(100000) }))
    .max(50)
    .refine((s) => new Set(s.map((x) => x.categoryId ?? 'open')).size === s.length, 'each pool may appear once'),
});

// ------------------------------------------------------------- applications
const applicant = {
  firstName: personName,
  middleName: personName.nullable().optional(),
  lastName: personName.nullable().optional(),
  dateOfBirth: isoDate,
  gender: z.enum(['female', 'male', 'transgender', 'undisclosed']),
  categoryId: uuid.nullable().optional(),
  email: z.string().trim().email().max(254).nullable().optional(),
  mobile: z.string().trim().regex(/^\+?[0-9]{10,15}$/, '10 to 15 digits, optional +').nullable().optional(),
  aadhaar: aadhaar.optional(),
  inputs: z.record(z.string(), z.number()).default({}),
  consentGivenBy: z.enum(['self', 'guardian']),
  consentGuardianName: z.string().trim().min(2).max(200).optional(),
};
const guardianRule = (a: { consentGivenBy: string; consentGuardianName?: string }) => (a.consentGivenBy === 'guardian') === !!a.consentGuardianName;
const guardianIssue = { path: ['consentGuardianName'], message: 'give the guardian’s name when a guardian consents, and only then' };

export const applicationCreate = z.strictObject({ cycleId: uuid, ...applicant }).refine(guardianRule, guardianIssue);
export const publicApplication = z.strictObject(applicant).refine(guardianRule, guardianIssue);
export const applicationUpdate = z.strictObject({
  firstName: personName.optional(),
  middleName: personName.nullable().optional(),
  lastName: personName.nullable().optional(),
  dateOfBirth: isoDate.optional(),
  gender: applicant.gender.optional(),
  categoryId: uuid.nullable().optional(),
  email: applicant.email,
  mobile: applicant.mobile,
  inputs: z.record(z.string(), z.number()).optional(),
});
export const applicationListQuery = z.object({
  cycleId: uuid.optional(),
  status: z
    .enum(['submitted', 'verified', 'eligible', 'ineligible', 'waitlisted', 'offered', 'accepted', 'declined', 'enrolled', 'rejected', 'withdrawn'])
    .optional(),
  q: z.string().trim().min(1).max(100).optional(),
});
export const applicationAction = z.strictObject({ action: z.enum(['verify', 'reject', 'withdraw', 'accept', 'decline']) });
export const applicationEnrol = z.strictObject({
  batchId: uuid.optional(),
  divisionId: uuid.nullable().optional(),
  admittedOn: isoDate,
  prn: z.string().trim().regex(/^[A-Za-z0-9/_-]{2,40}$/).nullable().optional(),
});
export const statusQuery = z.object({ no: z.string().trim().min(2).max(60), token: z.string().trim().min(10).max(100) });

export type CycleCreate = z.infer<typeof cycleCreate>;
export type CycleUpdate = z.infer<typeof cycleUpdate>;
export type ApplicationCreate = z.infer<typeof applicationCreate>;
export type PublicApplication = z.infer<typeof publicApplication>;
export type ApplicationUpdate = z.infer<typeof applicationUpdate>;
export type ApplicationEnrol = z.infer<typeof applicationEnrol>;
