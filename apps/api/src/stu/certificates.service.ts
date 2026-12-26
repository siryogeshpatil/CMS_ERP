import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { letterPdf, verifyUrl } from '../wfl/letter-pdf';

/** Placeholders a certificate template may use, filled from the student's record when it is issued. */
export const CERTIFICATE_PLACEHOLDERS = [
  'name', 'institution', 'date', 'number', 'enrolment_no', 'prn', 'programme', 'batch', 'department', 'date_of_birth', 'admitted_on', 'status', 'remarks',
];
const template = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .superRefine((v, ctx) => {
      for (const m of v.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
        if (!CERTIFICATE_PLACEHOLDERS.includes(m[1]))
          ctx.addIssue({ code: 'custom', message: `unknown placeholder {{${m[1]}}}; use one of ${CERTIFICATE_PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}` });
      }
    })
    .transform((v) => v.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, '{{$1}}'));

export const templateCreate = z.strictObject({
  institutionId: uuid,
  code: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'lower-case letters, digits and _'),
  title: template(3, 120),
  body: template(10, 5000),
  signatory: z.string().trim().min(2).max(120),
});
export const templatePatch = z.strictObject({
  title: template(3, 120).optional(),
  body: template(10, 5000).optional(),
  signatory: z.string().trim().min(2).max(120).optional(),
  active: z.boolean().optional(),
});
export const institutionQuery = z.object({ institutionId: uuid });
export const issuePost = z.strictObject({
  enrolmentId: uuid,
  templateId: uuid,
  remarks: z.string().trim().min(1).max(500).nullable().default(null),
});
export const cancelPost = z.strictObject({ reason: z.string().trim().min(3).max(500) });

const TEMPLATE_COLS = `id, version, institution_id as "institutionId", code, title, body, signatory, active`;
const CERT_COLS = `c.id, c.number, c.title, c.body, c.remarks, c.issued_on::text as "issuedOn", ib.display_name as "issuedBy",
  c.cancelled_at as "cancelledAt", c.cancel_reason as "cancelReason"`;

/** Certificates the college issues to students: its templates, issuing and cancelling, and the student's own copies. */
@Injectable()
export class StudentCertificatesService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ templates

  listTemplates(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      access.assert('stu.student.view', t);
      const rows = (await tx.query(`select ${TEMPLATE_COLS} from stu.certificate_templates where institution_id = $1 order by active desc, title`, [institutionId])).rows;
      return { data: rows, placeholders: CERTIFICATE_PLACEHOLDERS };
    });
  }

  createTemplate(access: AccessContext, input: z.infer<typeof templateCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, input.institutionId);
      access.assert('stu.certificate.issue', t);
      try {
        return (
          await tx.query(
            `insert into stu.certificate_templates (group_id, institution_id, code, title, body, signatory, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $7) returning ${TEMPLATE_COLS}`,
            [t.groupId, t.institutionId, input.code, input.title, input.body, input.signatory, access.user.id],
          )
        ).rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict(`This institution already has a certificate template with the code ${input.code}`);
        throw e;
      }
    });
  }

  updateTemplate(access: AccessContext, id: string, version: number, input: z.infer<typeof templatePatch>) {
    return this.db.tx(access, async (tx) => {
      const cur = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from stu.certificate_templates where id = $1', [id])).rows[0] as
        | Target
        | undefined;
      if (!cur) throw notFound('Certificate template');
      access.assert('stu.certificate.issue', cur);
      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      const sets = [...entries.map(([k], i) => `${k} = $${i + 3}`), `updated_by = app.current_user_id()`];
      const { rows } = await tx.query(`update stu.certificate_templates set ${sets.join(', ')} where id = $1 and version = $2 returning ${TEMPLATE_COLS}`, [
        id, version, ...entries.map(([, v]) => v),
      ]);
      if (!rows[0]) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return rows[0];
    });
  }

  // ------------------------------------------------------------ the office

  /** The student's certificates, one list per enrolment the user may see. */
  list(access: AccessContext, studentId: string) {
    return this.db.tx(access, (tx) => this.listIn(tx, access, studentId));
  }

  issue(access: AccessContext, studentId: string, input: z.infer<typeof issuePost>) {
    return this.db.tx(access, async (tx) => {
      const e = (
        await tx.query('select group_id as "groupId", institution_id as "institutionId" from stu.enrolments where id = $1 and student_id = $2', [input.enrolmentId, studentId])
      ).rows[0] as Target | undefined;
      if (!e || !access.has('stu.student.view', e)) throw notFound('Enrolment');
      access.assert('stu.certificate.issue', e);
      if (!(await tx.query('select 1 from stu.certificate_templates where id = $1 and institution_id = $2', [input.templateId, e.institutionId])).rows[0])
        throw notFound('Certificate template');
      try {
        await tx.query('insert into stu.certificates (enrolment_id, template_id, remarks, group_id, institution_id) values ($1, $2, $3, $4, $5)', [
          input.enrolmentId, input.templateId, input.remarks, e.groupId, e.institutionId,
        ]);
      } catch (x) {
        if ((x as { code?: string }).code === '22023') throw new Problem(422, 'validation', 'Validation failed', ((x as Error).message ?? '').replace(/^./, (c) => c.toUpperCase()));
        throw x;
      }
      return this.listIn(tx, access, studentId);
    });
  }

  cancel(access: AccessContext, id: string, reason: string) {
    return this.db.tx(access, async (tx) => {
      const c = await this.certificate(tx, access, id);
      access.assert('stu.certificate.issue', c);
      if (c.cancelled) throw conflict('This certificate is already cancelled');
      await tx.query('update stu.certificates set cancel_reason = $2 where id = $1', [id, reason]);
      return this.listIn(tx, access, c.studentId);
    });
  }

  /** A certificate as a PDF; a cancelled one cannot be downloaded. */
  file(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const c = await this.certificate(tx, access, id);
      if (c.cancelled) throw conflict('This certificate was cancelled and can no longer be downloaded');
      return this.pdf(
        (
          await tx.query(
            `select number, title, body, signatory, institution_name as "institutionName", issued_on::text as "issuedOn", verify_code as "verifyCode" from stu.certificates where id = $1`,
            [id],
          )
        ).rows[0],
      );
    });
  }

  // ------------------------------------------------------------ the student

  mine(access: AccessContext, enrolmentId: string) {
    return this.portal(access, async (tx) => ({ data: (await tx.query('select portal.my_certificates($1) as x', [enrolmentId])).rows[0].x }));
  }

  myFile(access: AccessContext, enrolmentId: string, id: string) {
    return this.portal(access, async (tx) => {
      const l = (
        await tx.query(
          `select number, title, body, signatory, institution_name as "institutionName", issued_on as "issuedOn", verify_code as "verifyCode" from portal.certificate($1, $2)`,
          [enrolmentId, id],
        )
      ).rows[0];
      if (!l) throw notFound('Certificate');
      return this.pdf(l);
    });
  }

  // ------------------------------------------------------------ helpers

  private pdf({ verifyCode, ...l }: { number: string; title: string; body: string; signatory: string; institutionName: string; issuedOn: string; verifyCode: string }) {
    const verify = { url: verifyUrl(this.config.WEB_BASE_URL, l.number, verifyCode), code: verifyCode };
    return { filename: `${l.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`, content: letterPdf({ ...l, verify }) };
  }

  private async listIn(tx: Tx, access: AccessContext, studentId: string) {
    const places = (
      await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", e.group_id as "groupId", e.institution_id as "institutionId", i.name as "institutionName"
           from stu.enrolments e join org.institutions i on i.id = e.institution_id
          where e.student_id = $1 order by e.created_at`,
        [studentId],
      )
    ).rows.filter((p) => access.has('stu.student.view', p));
    if (!places.length) throw notFound('Student');
    const data = [];
    for (const p of places) {
      const certificates = (
        await tx.query(`select ${CERT_COLS} from stu.certificates c left join iam.users ib on ib.id = c.issued_by where c.enrolment_id = $1 order by c.created_at desc`, [
          p.enrolmentId,
        ])
      ).rows;
      const canIssue = access.has('stu.certificate.issue', p);
      const templates = canIssue
        ? (await tx.query('select id, title from stu.certificate_templates where institution_id = $1 and active order by title', [p.institutionId])).rows
        : [];
      data.push({ enrolmentId: p.enrolmentId, enrolmentNo: p.enrolmentNo, institutionId: p.institutionId, institutionName: p.institutionName, canIssue, templates, certificates });
    }
    return { data };
  }

  private async certificate(tx: Tx, access: AccessContext, id: string) {
    const c = (
      await tx.query(
        `select c.group_id as "groupId", c.institution_id as "institutionId", e.student_id as "studentId", c.cancelled_at is not null as cancelled
           from stu.certificates c join stu.enrolments e on e.id = c.enrolment_id where c.id = $1`,
        [id],
      )
    ).rows[0] as (Target & { studentId: string; cancelled: boolean }) | undefined;
    if (!c || !access.has('stu.student.view', c)) throw notFound('Certificate');
    return c;
  }

  private async institution(tx: Tx, id: string): Promise<Target> {
    const r = (await tx.query('select group_id as "groupId", id as "institutionId" from org.institutions where id = $1', [id])).rows[0];
    if (!r) throw notFound('Institution');
    return r as Target;
  }

  private portal<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        if ((e as { code?: string }).code === 'P0002') throw notFound('Enrolment');
        throw e;
      }
    });
  }
}
