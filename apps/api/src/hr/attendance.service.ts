import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const MARK = 'hrm.attendance.mark';
const STATUSES = ['present', 'absent', 'half_day', 'on_duty'] as const;
type Status = (typeof STATUSES)[number];
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month such as 2026-12');

export const registerQuery = z.object({ institutionId: uuid, month, departmentId: uuid.optional() });
export const myQuery = z.object({ month });
export const marksPut = z.strictObject({
  institutionId: uuid,
  date: z.iso.date(),
  marks: z
    .array(z.strictObject({ staffId: uuid, status: z.enum(STATUSES), note: z.string().trim().min(1).max(200).nullish() }))
    .min(1)
    .max(1000),
  /** Needed when a mark already made is changed. */
  reason: z.string().trim().min(5).max(500).optional(),
});

interface Cell {
  status?: Status;
  note?: string | null;
  leave?: string;
  halfLeave?: boolean;
}
interface StaffRow {
  id: string;
  groupId: string;
  institutionId: string;
  departmentId: string | null;
  name: string;
  employeeCode: string;
  designation: string;
  departmentName: string | null;
  joinedOn: string;
  relievedOn: string | null;
}

/** Staff attendance: a register per institution and month, marked by the HR office. */
@Injectable()
export class StaffAttendanceService {
  constructor(private readonly db: DbService) {}

  register(access: AccessContext, q: z.infer<typeof registerQuery>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, q.institutionId);
      const canMark = access.has(MARK, t);
      const staff = (await this.staffOf(tx, q.institutionId, q.month, q.departmentId ?? null)).filter((s) => {
        const st: Target = { groupId: s.groupId, institutionId: s.institutionId, departmentId: s.departmentId };
        return access.has(MARK, st) || access.has('hrm.staff.view', st) || access.has('hrm.staff.manage', st);
      });
      return { ...(await this.build(tx, q.institutionId, q.month, staff)), canMark };
    });
  }

  /** The signed-in staff member's own month, at each institution where they work. */
  mine(access: AccessContext, q: z.infer<typeof myQuery>) {
    return this.run(access, async (tx) => {
      const profiles = (await tx.query(`select id, institution_id as "institutionId" from hrm.staff where user_id = $1`, [access.user.id])).rows as { id: string; institutionId: string }[];
      const out = [];
      for (const p of profiles) {
        const staff = (await this.staffOf(tx, p.institutionId, q.month, null)).filter((s) => s.id === p.id);
        if (!staff.length) continue;
        const inst = (await tx.query('select name from org.institutions where id = $1', [p.institutionId])).rows[0];
        const r = await this.build(tx, p.institutionId, q.month, staff);
        out.push({ institutionId: p.institutionId, institutionName: inst.name as string, days: r.days, today: r.today, ...r.staff[0] });
      }
      return { month: q.month, data: out };
    });
  }

  mark(access: AccessContext, input: z.infer<typeof marksPut>) {
    return this.run(
      access,
      async (tx) => {
        const t = await this.institution(tx, input.institutionId);
        access.assert(MARK, t);
        const ids = [...new Set(input.marks.map((m) => m.staffId))];
        if (ids.length !== input.marks.length) throw invalid('Each staff member appears once');
        const here = (await tx.query('select id from hrm.staff where id = any($1::uuid[]) and institution_id = $2', [ids, input.institutionId])).rows.length;
        if (here !== ids.length) throw invalid('Every staff member must work at this institution');
        let changed = 0;
        for (const m of input.marks) {
          const r = await tx.query(
            `insert into hrm.attendance (group_id, institution_id, staff_id, on_date, status, note, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $7)
             on conflict (staff_id, on_date) do update set status = excluded.status, note = excluded.note, updated_by = excluded.updated_by
               where (hrm.attendance.status, hrm.attendance.note) is distinct from (excluded.status, excluded.note)`,
            [t.groupId, input.institutionId, m.staffId, input.date, m.status, m.note ?? null, access.user.id],
          );
          changed += r.rowCount ?? 0;
        }
        return { date: input.date, changed };
      },
      input.reason,
    );
  }

  // ------------------------------------------------------------ helpers

  private async build(tx: Tx, institutionId: string, m: string, staff: StaffRow[]) {
    const start = `${m}-01`;
    const days = (await tx.query('select on_date::text as date, off, holiday from hrm.month_days($1, $2)', [institutionId, start])).rows as {
      date: string;
      off: boolean;
      holiday: string | null;
    }[];
    const end = days[days.length - 1].date;
    const today = (await tx.query('select app.today($1)::text as d', [institutionId])).rows[0].d as string;
    const ids = staff.map((s) => s.id);
    const marks = (
      await tx.query(`select staff_id as "staffId", on_date::text as date, status::text as status, note from hrm.attendance where staff_id = any($1::uuid[]) and on_date between $2 and $3`, [
        ids, start, end,
      ])
    ).rows as { staffId: string; date: string; status: Status; note: string | null }[];
    const leave = (
      await tx.query(
        `select r.staff_id as "staffId", greatest(r.from_date, $2::date)::text as "from", least(r.to_date, $3::date)::text as "to", r.half is not null as half, t.name
           from hrm.leave_requests r join hrm.leave_types t on t.id = r.leave_type_id
          where r.staff_id = any($1::uuid[]) and r.status = 'approved' and r.from_date <= $3 and r.to_date >= $2`,
        [ids, start, end],
      )
    ).rows as { staffId: string; from: string; to: string; half: boolean; name: string }[];
    const off = new Map(days.map((d) => [d.date, d.off]));
    const rows = staff.map((s) => {
      const cells: Record<string, Cell> = {};
      for (const l of leave.filter((x) => x.staffId === s.id)) {
        for (const d of days) if (d.date >= l.from && d.date <= l.to && !d.off) cells[d.date] = { leave: l.name, halfLeave: l.half };
      }
      for (const x of marks.filter((y) => y.staffId === s.id)) cells[x.date] = { ...cells[x.date], status: x.status, note: x.note };
      const totals = { present: 0, absent: 0, halfDay: 0, onDuty: 0, leave: 0, unmarked: 0 };
      for (const d of days) {
        const c = cells[d.date];
        if (d.date > today || d.date < s.joinedOn || (s.relievedOn && d.date > s.relievedOn)) continue;
        if (c?.leave) totals.leave += c.halfLeave ? 0.5 : 1;
        if (c?.status === 'present') totals.present += 1;
        else if (c?.status === 'absent') totals.absent += 1;
        else if (c?.status === 'half_day') totals.halfDay += 1;
        else if (c?.status === 'on_duty') totals.onDuty += 1;
        else if (!off.get(d.date) && !(c?.leave && !c.halfLeave)) totals.unmarked += 1;
      }
      const { groupId: _g, institutionId: _i, departmentId: _d, ...rest } = s;
      return { ...rest, cells, totals };
    });
    return { month: m, today, days, staff: rows };
  }

  private async staffOf(tx: Tx, institutionId: string, m: string, departmentId: string | null) {
    const { rows } = await tx.query(
      `select s.id, s.group_id as "groupId", s.institution_id as "institutionId", s.department_id as "departmentId", u.display_name as name,
              s.employee_code::text as "employeeCode", s.designation, d.name as "departmentName", s.joined_on::text as "joinedOn", s.relieved_on::text as "relievedOn"
         from hrm.staff s join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
        where s.institution_id = $1 and ($2::uuid is null or s.department_id = $2)
          and s.joined_on <= (date_trunc('month', $3::date) + interval '1 month - 1 day')::date
          and (s.relieved_on is null or s.relieved_on >= $3::date)
        order by d.name nulls last, u.display_name`,
      [institutionId, departmentId, `${m}-01`],
    );
    return rows as StaffRow[];
  }

  private async institution(tx: Tx, id: string) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [id]);
    if (!rows[0]) throw notFound('Institution');
    return { groupId: rows[0].group_id as string, institutionId: id };
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        try {
          return await fn(tx);
        } catch (e) {
          const code = (e as { code?: string }).code;
          const msg = (e as Error).message ?? '';
          const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
          if (code === '55000') throw new Problem(409, 'conflict', 'Conflict', nice);
          if (code === '22023') throw invalid(nice);
          if (code === 'P0002') throw notFound('Staff member');
          throw e;
        }
      },
      { reason },
    );
  }
}

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
