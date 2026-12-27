import { Inject, Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { checkDocument } from '../files/document-file';
import { FileStore } from '../files/file-store';
import { pdfImage } from '../rpt/image';
import { type IdentityCard, identityCardsPdf } from '../stu/identity-card-pdf';

interface StaffRow {
  id: string;
  groupId: string;
  institutionId: string;
  departmentId: string | null;
  userId: string;
  institution: string;
  name: string;
  employeeCode: string;
  designation: string;
  department: string | null;
  joinedOn: string;
  status: string;
  cardCode: string;
  photoKey: string | null;
}

const ROW = `
  select s.id, s.group_id as "groupId", s.institution_id as "institutionId", s.department_id as "departmentId", s.user_id as "userId",
         i.name as institution, u.display_name as name, s.employee_code::text as "employeeCode", s.designation, d.name as department,
         s.joined_on::text as "joinedOn", s.status, s.card_code as "cardCode", s.photo_storage_key as "photoKey"
    from hrm.staff s join iam.users u on u.id = s.user_id join org.institutions i on i.id = s.institution_id
    left join org.departments d on d.id = s.department_id`;

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-');
const target = (r: StaffRow): Target => ({ groupId: r.groupId, institutionId: r.institutionId, departmentId: r.departmentId });
const canView = (a: AccessContext, t: Target) => a.has('hrm.staff.view', t) || a.has('hrm.staff.manage', t);
const joined = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * Staff identity cards: HR keeps a photo for each staff member and prints one card or everyone's at an
 * institution (or a department); each staff member downloads their own from My HR while working there.
 */
@Injectable()
export class StaffCardsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Sets (or replaces) the photo HR keeps for the card: a JPEG or PNG. */
  async setPhoto(access: AccessContext, staffId: string, version: number, content: unknown, rawName: string | undefined) {
    const f = checkDocument(content, rawName);
    if (f.kind === 'pdf' || !pdfImage(f.content)) {
      throw unprocessable('Not a usable photo', [{ path: 'file', message: 'send a JPEG or PNG photo (not a PDF, and not an interlaced PNG)' }]);
    }
    const key = await this.store.put(f.content);
    try {
      const out = await this.db.tx(access, async (tx) => {
        const s = await this.one(tx, staffId);
        if (!s || !canView(access, target(s))) throw notFound('Staff member');
        access.assert('hrm.staff.manage', target(s));
        const r = await tx.query(
          `update hrm.staff x set photo_storage_key = $3, photo_media_type = $4, photo_uploaded_at = now(), updated_by = $5
             from (select photo_storage_key as old from hrm.staff where id = $1) o
            where x.id = $1 and x.version = $2 returning x.version, x.photo_uploaded_at as "photoUploadedAt", o.old`,
          [staffId, version, key, f.mediaType, access.user.id],
        );
        if (!r.rowCount) throw precondition();
        return r.rows[0] as { version: number; photoUploadedAt: string; old: string | null };
      });
      if (out.old) await this.store.discard(out.old).catch(() => undefined);
      return { version: out.version, photoUploadedAt: out.photoUploadedAt };
    } catch (e) {
      await this.store.discard(key).catch(() => undefined);
      throw e;
    }
  }

  /** The photo itself, for HR to check what will print. */
  photo(access: AccessContext, staffId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.one(tx, staffId);
      if (!s || !canView(access, target(s))) throw notFound('Staff member');
      const m = (await tx.query('select photo_storage_key as key, photo_media_type as type from hrm.staff where id = $1', [staffId])).rows[0];
      if (!m?.key) throw notFound('Photo');
      return { mediaType: m.type as string, content: await this.store.read(m.key) };
    });
  }

  /** HR: one staff member's card, while they work here. */
  forStaff(access: AccessContext, staffId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.one(tx, staffId);
      if (!s || !canView(access, target(s))) throw notFound('Staff member');
      if (s.status !== 'active') throw conflict('This person no longer works here, so no card is printed');
      return this.render(tx, [s], 'hrm.staff', s.id, `identity-card-${safe(s.employeeCode)}.pdf`);
    });
  }

  /** HR: a card for everyone working at an institution, or in one of its departments, that the caller may see. */
  forInstitution(access: AccessContext, institutionId: string, departmentId?: string) {
    return this.db.tx(access, async (tx) => {
      const rows = (
        await tx.query(`${ROW} where s.institution_id = $1 and s.status = 'active' and ($2::uuid is null or s.department_id = $2) order by s.employee_code`, [
          institutionId,
          departmentId ?? null,
        ])
      ).rows.filter((r: StaffRow) => canView(access, target(r))) as StaffRow[];
      if (!rows.length) throw notFound('Staff member');
      return this.render(tx, rows, departmentId ? 'org.departments' : 'org.institutions', departmentId ?? institutionId, 'staff-identity-cards.pdf');
    });
  }

  /** The staff member's own card, from My HR. */
  mine(access: AccessContext, staffId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.one(tx, staffId);
      if (!s || s.userId !== access.user.id) throw notFound('Staff member');
      if (s.status !== 'active') throw conflict('Your profile here is closed');
      return this.render(tx, [s], 'hrm.staff', s.id, `identity-card-${safe(s.employeeCode)}.pdf`);
    });
  }

  private async one(tx: Tx, id: string) {
    return (await tx.query(`${ROW} where s.id = $1`, [id])).rows[0] as StaffRow | undefined;
  }

  private async render(tx: Tx, rows: StaffRow[], table: string, subject: string, filename: string) {
    const cards: IdentityCard[] = [];
    for (const s of rows) {
      cards.push({
        kind: 'Staff identity card',
        institution: s.institution,
        name: s.name,
        reference: s.employeeCode,
        rows: [
          ['Employee code', s.employeeCode],
          ['Designation', s.designation],
          ...(s.department ? ([['Department', s.department]] as [string, string][]) : []),
          ['Joined', joined(s.joinedOn)],
        ],
        verifyCode: s.cardCode,
        validity: 'valid while working here',
        photo: s.photoKey ? pdfImage(await this.store.read(s.photoKey)) : null,
      });
    }
    await tx.query(`select ops.log_event('hrm.identity_cards_printed', $1, $2, $3::jsonb)`, [table, subject, JSON.stringify({ count: cards.length })]);
    return { filename, content: identityCardsPdf(cards, this.config.WEB_BASE_URL) };
  }
}
