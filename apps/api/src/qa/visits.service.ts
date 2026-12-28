import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const visitQuery = z.object({ institutionId: uuid });
export const visitCreate = z.strictObject({
  institutionId: uuid,
  frameworkId: uuid,
  title: z.string().trim().min(3).max(200),
  startsOn: day,
  endsOn: day,
  notes: z.string().max(10000).default(''),
});
export const visitUpdate = z
  .strictObject({
    frameworkId: uuid,
    title: z.string().trim().min(3).max(200),
    startsOn: day,
    endsOn: day,
    notes: z.string().max(10000),
    /** Completing or cancelling the visit fixes its record; say how it went, or why it was called off. */
    status: z.enum(['completed', 'cancelled']),
    outcome: z.string().trim().min(3).max(10000),
  })
  .partial()
  .refine((v) => !v.status || v.outcome, { path: ['outcome'], message: 'give the outcome of the visit, or why it was cancelled' });
const member = { name: z.string().trim().min(2).max(200), role: z.enum(['chair', 'member', 'coordinator']), affiliation: z.string().trim().max(500) };
export const memberCreate = z.strictObject({ ...member, affiliation: member.affiliation.default('') });
export const memberUpdate = z.strictObject(member).partial();
const session = {
  onDate: day,
  startsAt: time,
  endsAt: time,
  activity: z.string().trim().min(2).max(500),
  venue: z.string().trim().max(200),
  departmentId: uuid.nullable(),
  host: z.string().trim().max(200),
};
export const sessionCreate = z
  .strictObject({ ...session, venue: session.venue.default(''), departmentId: session.departmentId.default(null), host: session.host.default('') })
  .refine((s) => s.endsAt > s.startsAt, { path: ['endsAt'], message: 'the session must end after it starts' });
export const sessionUpdate = z
  .strictObject(session)
  .partial()
  .refine((s) => !s.startsAt || !s.endsAt || s.endsAt > s.startsAt, { path: ['endsAt'], message: 'the session must end after it starts' });
export const scheduleQuery = z.object({ format: z.enum(['pdf', 'csv', 'xlsx']).optional() });

const VISIT = `select v.id, v.version, v.group_id as "groupId", v.institution_id as "institutionId", v.framework_id as "frameworkId", f.name as "frameworkName",
                      f.body, v.title, v.starts_on::text as "startsOn", v.ends_on::text as "endsOn", v.status, v.outcome, v.notes
                 from qa.peer_visits v join qa.frameworks f on f.id = v.framework_id`;
const MEMBER = `select m.id, m.version, m.seq, m.name, m.role, m.affiliation from qa.peer_visit_members m`;
const SESSION = `select s.id, s.version, s.on_date::text as "onDate", to_char(s.starts_at, 'HH24:MI') as "startsAt", to_char(s.ends_at, 'HH24:MI') as "endsAt",
                        s.activity, s.venue, s.department_id as "departmentId", d.name as "departmentName", s.host
                   from qa.peer_visit_sessions s left join org.departments d on d.id = s.department_id`;
const ROLE: Record<string, string> = { chair: 'Chair', member: 'Member', coordinator: 'Member coordinator' };
const COLUMNS: Record<string, string> = {
  frameworkId: 'framework_id', title: 'title', startsOn: 'starts_on', endsOn: 'ends_on', notes: 'notes', status: 'status', outcome: 'outcome',
  name: 'name', role: 'role', affiliation: 'affiliation',
  onDate: 'on_date', startsAt: 'starts_at', endsAt: 'ends_at', activity: 'activity', venue: 'venue', departmentId: 'department_id', host: 'host',
};

/** Planning the peer-team visit of an accrediting body: the team and the day-wise schedule. */
@Injectable()
export class VisitsService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof visitQuery>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `select v.id, v.title, f.name as "frameworkName", f.body, v.starts_on::text as "startsOn", v.ends_on::text as "endsOn", v.status,
                (select count(*)::int from qa.peer_visit_members m where m.visit_id = v.id) as members,
                (select count(*)::int from qa.peer_visit_sessions s where s.visit_id = v.id) as sessions
           from qa.peer_visits v join qa.frameworks f on f.id = v.framework_id
          where v.institution_id = $1 order by v.starts_on desc, v.id desc limit 200`,
        [q.institutionId],
      );
      return { data: rows, canManage: access.hasInInstitution('qa.data.manage', t.groupId, q.institutionId) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof visitCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      access.assert('qa.data.manage', t);
      const { rows } = await tx.query(
        `insert into qa.peer_visits (group_id, institution_id, framework_id, title, starts_on, ends_on, notes, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [t.groupId, input.institutionId, input.frameworkId, input.title, input.startsOn, input.endsOn, input.notes, access.user.id],
      );
      return this.detail(tx, access, rows[0].id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof visitUpdate>) {
    return this.db.tx(access, async (tx) => {
      const v = await this.visit(tx, access, id);
      access.assert('qa.data.manage', v.target);
      await this.set(tx, 'qa.peer_visits', id, version, input);
      return this.detail(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const v = await this.visit(tx, access, id);
      access.assert('qa.data.manage', v.target);
      const r = await tx.query('delete from qa.peer_visits where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  addMember(access: AccessContext, visitId: string, input: z.infer<typeof memberCreate>) {
    return this.db.tx(access, async (tx) => {
      const v = await this.visit(tx, access, visitId);
      access.assert('qa.data.manage', v.target);
      await tx.query(
        `insert into qa.peer_visit_members (group_id, institution_id, visit_id, seq, name, role, affiliation, created_by, updated_by)
         values ($1, $2, $3, (select coalesce(max(seq), 0) + 1 from qa.peer_visit_members where visit_id = $3), $4, $5, $6, $7, $7)`,
        [v.target.groupId, v.target.institutionId, visitId, input.name, input.role, input.affiliation, access.user.id],
      );
      return this.detail(tx, access, visitId);
    });
  }

  addSession(access: AccessContext, visitId: string, input: z.infer<typeof sessionCreate>) {
    return this.db.tx(access, async (tx) => {
      const v = await this.visit(tx, access, visitId);
      access.assert('qa.data.manage', v.target);
      await tx.query(
        `insert into qa.peer_visit_sessions (group_id, institution_id, visit_id, on_date, starts_at, ends_at, activity, venue, department_id, host, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
        [v.target.groupId, v.target.institutionId, visitId, input.onDate, input.startsAt, input.endsAt, input.activity, input.venue, input.departmentId, input.host, access.user.id],
      );
      return this.detail(tx, access, visitId);
    });
  }

  updatePart(access: AccessContext, kind: 'members' | 'sessions', id: string, version: number, input: Record<string, unknown>) {
    return this.db.tx(access, async (tx) => {
      const visitId = await this.visitOf(tx, kind, id);
      const v = await this.visit(tx, access, visitId);
      access.assert('qa.data.manage', v.target);
      if (kind === 'sessions' && (input.startsAt || input.endsAt)) {
        const cur = (await tx.query(`select to_char(starts_at, 'HH24:MI') as s, to_char(ends_at, 'HH24:MI') as e from qa.peer_visit_sessions where id = $1`, [id])).rows[0];
        if (((input.endsAt as string) ?? cur.e) <= ((input.startsAt as string) ?? cur.s))
          throw new Problem(422, 'validation', 'The session must end after it starts', 'Change the times');
      }
      await this.set(tx, `qa.peer_visit_${kind}`, id, version, input);
      return this.detail(tx, access, visitId);
    });
  }

  removePart(access: AccessContext, kind: 'members' | 'sessions', id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const visitId = await this.visitOf(tx, kind, id);
      const v = await this.visit(tx, access, visitId);
      access.assert('qa.data.manage', v.target);
      const r = await tx.query(`delete from qa.peer_visit_${kind} where id = $1 and version = $2`, [id, version]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, visitId);
    });
  }

  /** The visit schedule, day by day, with the team, for the team and the departments. */
  async scheduleTable(access: AccessContext, id: string): Promise<Table> {
    const d = await this.get(access, id);
    const name = await this.db.tx(access, async (tx) => (await tx.query('select name from org.institutions where id = $1', [d.institutionId])).rows[0]?.name as string);
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const fmt = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    return {
      title: `${d.title}: ${name}`,
      subtitle: [
        `${d.frameworkName} (${d.body}), ${fmt(d.startsOn)} to ${fmt(d.endsOn)}.${d.status === 'cancelled' ? ' This visit was cancelled.' : ''}`,
        d.members.length ? `Team: ${d.members.map((m: Record<string, string>) => `${m.name}${m.affiliation ? `, ${m.affiliation}` : ''} (${ROLE[m.role as string]})`).join('; ')}.` : 'Team not yet known.',
        `Generated ${stamp} IST by ${access.user.displayName}.`,
      ],
      columns: [
        { key: 'day', label: 'Day', type: 'text' },
        { key: 'time', label: 'Time', type: 'text' },
        { key: 'activity', label: 'Activity', type: 'text' },
        { key: 'venue', label: 'Venue', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'host', label: 'Host', type: 'text' },
      ],
      rows: d.sessions.map((s: Record<string, string | null>) => ({
        day: fmt(s.onDate as string),
        time: `${s.startsAt} to ${s.endsAt}`,
        activity: s.activity,
        venue: s.venue,
        department: s.departmentName ?? '',
        host: s.host,
      })),
    };
  }

  private async set(tx: Tx, table: string, id: string, version: number, values: Record<string, unknown>) {
    const sets = Object.entries(values).filter(([, v]) => v !== undefined);
    if (!sets.length) return;
    const r = await tx.query(`update ${table} set ${sets.map(([k], i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
      id, version, ...sets.map(([, v]) => v),
    ]);
    if (!r.rowCount) throw precondition();
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const v = await this.visit(tx, access, id);
    const members = (await tx.query(`${MEMBER} where m.visit_id = $1 order by case m.role when 'chair' then 0 when 'member' then 1 else 2 end, m.seq`, [id])).rows;
    const sessions = (await tx.query(`${SESSION} where s.visit_id = $1 order by s.on_date, s.starts_at, s.ends_at`, [id])).rows;
    // Sessions of the same day that overlap; the team may split, so this is a warning, not a rule.
    const clashes = sessions
      .filter((s, i) => sessions.some((o, j) => i !== j && o.onDate === s.onDate && o.startsAt < s.endsAt && s.startsAt < o.endsAt))
      .map((s) => s.id as string);
    return {
      ...v.row,
      members,
      sessions,
      clashes,
      canManage: access.hasInInstitution('qa.data.manage', v.target.groupId, v.target.institutionId),
    };
  }

  private async visit(tx: Tx, access: AccessContext, id: string) {
    const row = (await tx.query(`${VISIT} where v.id = $1`, [id])).rows[0];
    if (!row || !VIEW.some((p) => access.hasInInstitution(p, row.groupId, row.institutionId))) throw notFound('Visit');
    return { row, target: { groupId: row.groupId as string, institutionId: row.institutionId as string } };
  }

  private async visitOf(tx: Tx, kind: 'members' | 'sessions', id: string): Promise<string> {
    const r = (await tx.query(`select visit_id from qa.peer_visit_${kind} where id = $1`, [id])).rows[0];
    if (!r) throw notFound(kind === 'members' ? 'Team member' : 'Session');
    return r.visit_id;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!r || !VIEW.some((p) => access.hasInInstitution(p, r.group_id, institutionId))) throw notFound('Institution');
    return { groupId: r.group_id as string, institutionId } satisfies Target;
  }
}
