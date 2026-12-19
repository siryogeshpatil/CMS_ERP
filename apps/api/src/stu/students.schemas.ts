import { z } from 'zod';
import { code, name, updateOf, uuid } from '../common/validation';
import { normaliseAadhaar } from './identity';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const status = z.enum(['active', 'inactive']);
const personName = z.string().trim().min(1).max(100);
const mobile = z.string().trim().regex(/^\+?[0-9]{10,15}$/, '10 to 15 digits, optional +');
const email = z.string().trim().email().max(254);
const aadhaar = z
  .string()
  .transform((v, ctx) => {
    const n = normaliseAadhaar(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'not a valid Aadhaar number (12 digits with a valid check digit)' });
      return z.NEVER;
    }
    return n;
  });
const recordNo = z.string().trim().regex(/^[A-Za-z0-9/_-]{2,40}$/, 'letters, digits, / _ or -, 2 to 40 characters');

// ------------------------------------------------------------- categories
export const categoryCreate = z.strictObject({ groupId: uuid, code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/), name });
export const categoryUpdate = z.strictObject({ name: name.optional(), status: status.optional() });
export const categoryListQuery = z.object({ groupId: uuid.optional(), status: status.optional() });

// ------------------------------------------------------------- batches
export const batchCreate = z.strictObject({
  programmeVersionId: uuid,
  code,
  name,
  admissionYear: z.number().int().min(1950).max(2200),
});
export const batchUpdate = z.strictObject({ name: name.optional(), status: status.optional() });
export const batchListQuery = z.object({
  institutionId: uuid.optional(),
  programmeVersionId: uuid.optional(),
  status: status.optional(),
});
export const divisionCreate = z.strictObject({
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/, 'letters, digits, _ or -, up to 16'),
  capacity: z.number().int().min(1).max(2000).nullable().optional(),
});
export const divisionUpdate = z.strictObject({
  capacity: z.number().int().min(1).max(2000).nullable().optional(),
  status: status.optional(),
});

// ------------------------------------------------------------- students
const consent = z
  .strictObject({
    purpose: z.string().regex(/^[a-z_]{3,60}$/).default('admission_and_academic_records'),
    noticeVersion: z.string().trim().min(1).max(40),
    givenBy: z.enum(['self', 'guardian']),
    guardianName: z.string().trim().min(2).max(200).optional(),
  })
  .refine((c) => (c.givenBy === 'guardian') === !!c.guardianName, {
    path: ['guardianName'],
    message: 'give the guardian’s name when a guardian consents, and only then',
  });

const personal = {
  firstName: personName,
  middleName: personName.nullable().optional(),
  lastName: personName.nullable().optional(),
  dateOfBirth: isoDate,
  gender: z.enum(['female', 'male', 'transgender', 'undisclosed']),
  categoryId: uuid.nullable().optional(),
  email: email.nullable().optional(),
  mobile: mobile.nullable().optional(),
  abcId: z.string().regex(/^[0-9]{12}$/, '12 digits').nullable().optional(),
};

export const studentCreate = z.strictObject({
  institutionId: uuid,
  ...personal,
  aadhaar: aadhaar.optional(),
  /** DPDP: notice given and consent recorded when the record is created. */
  consent,
});
export const studentUpdate = z.strictObject({
  firstName: personal.firstName.optional(),
  middleName: personal.middleName,
  lastName: personal.lastName,
  dateOfBirth: isoDate.optional(),
  gender: personal.gender.optional(),
  categoryId: personal.categoryId,
  email: personal.email,
  mobile: personal.mobile,
  abcId: personal.abcId,
  aadhaar: aadhaar.optional(),
  status: status.optional(),
});
export const studentListQuery = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  institutionId: uuid.optional(),
  batchId: uuid.optional(),
  status: status.optional(),
});

export const guardianCreate = z.strictObject({
  relation: z.string().trim().min(2).max(40),
  name,
  mobile: mobile.nullable().optional(),
  email: email.nullable().optional(),
  occupation: z.string().trim().max(100).nullable().optional(),
  isPrimary: z.boolean().default(false),
});
export const guardianUpdate = updateOf(guardianCreate);

export const educationCreate = z
  .strictObject({
    level: z.enum(['secondary', 'higher_secondary', 'diploma', 'undergraduate', 'postgraduate', 'doctorate', 'other']),
    qualification: z.string().trim().min(2).max(100),
    boardOrUniversity: z.string().trim().min(2).max(200),
    institutionName: z.string().trim().max(200).nullable().optional(),
    yearOfPassing: z.number().int().min(1950).max(2200),
    marksObtained: z.number().min(0).nullable().optional(),
    marksMax: z.number().positive().nullable().optional(),
    grade: z.string().trim().max(20).nullable().optional(),
  })
  .refine((e) => (e.marksObtained == null) === (e.marksMax == null), { path: ['marksMax'], message: 'give both marks obtained and maximum marks, or neither' })
  .refine((e) => e.marksObtained == null || e.marksMax == null || e.marksObtained <= e.marksMax, {
    path: ['marksObtained'],
    message: 'cannot exceed maximum marks',
  });

export const consentCreate = consent;

// ------------------------------------------------------------- enrolments
export const enrolmentCreate = z.strictObject({
  studentId: uuid,
  programmeVersionId: uuid,
  batchId: uuid,
  divisionId: uuid.nullable().optional(),
  admittedOn: isoDate,
  enrolmentNo: recordNo.optional(),
  prn: recordNo.nullable().optional(),
  categoryId: uuid.nullable().optional(),
  /** Needed only to enrol a person whose record another institution of the group created. */
  aadhaar: aadhaar.optional(),
});
export const enrolmentUpdate = z.strictObject({
  divisionId: uuid.nullable().optional(),
  currentPeriodSeq: z.number().int().min(1).max(40).optional(),
  prn: recordNo.nullable().optional(),
});
export const enrolmentStatus = z.strictObject({
  status: z.enum(['active', 'detained', 'transferred', 'withdrawn', 'completed', 'alumni']),
});
export const enrolmentListQuery = z.object({
  studentId: uuid.optional(),
  institutionId: uuid.optional(),
  batchId: uuid.optional(),
  divisionId: uuid.optional(),
  status: z.enum(['admitted', 'active', 'detained', 'transferred', 'withdrawn', 'completed', 'alumni']).optional(),
});

/** One checked row of a students import (ST-v1); the Aadhaar number stays encrypted until it is written. */
export interface ImportedStudent {
  student: Omit<StudentCreate, 'institutionId' | 'aadhaar'> & { aadhaarSealed?: string };
  guardian?: z.infer<typeof guardianCreate>;
  education?: z.infer<typeof educationCreate>;
  enrolment: { divisionId: string | null; admittedOn: string; enrolmentNo?: string; prn?: string | null };
}

export type CategoryCreate = z.infer<typeof categoryCreate>;
export type CategoryUpdate = z.infer<typeof categoryUpdate>;
export type BatchCreate = z.infer<typeof batchCreate>;
export type BatchUpdate = z.infer<typeof batchUpdate>;
export type DivisionCreate = z.infer<typeof divisionCreate>;
export type DivisionUpdate = z.infer<typeof divisionUpdate>;
export type StudentCreate = z.infer<typeof studentCreate>;
export type StudentUpdate = z.infer<typeof studentUpdate>;
export type GuardianCreate = z.infer<typeof guardianCreate>;
export type GuardianUpdate = z.infer<typeof guardianUpdate>;
export type EducationCreate = z.infer<typeof educationCreate>;
export type ConsentCreate = z.infer<typeof consentCreate>;
export type EnrolmentCreate = z.infer<typeof enrolmentCreate>;
export type EnrolmentUpdate = z.infer<typeof enrolmentUpdate>;
