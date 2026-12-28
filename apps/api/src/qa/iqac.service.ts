import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const meetingQuery = z.object({ institutionId: uuid });
export const meetingCreate = z.strictObject({
  institutionId: uuid,
  meetingDate: day,
  title: z.string().trim().min(3).max(200),
  agenda: z.string().max(10000).default(''),
  attendees: z.string().max(5000).default(''),
  minutes: z.string().max(50000).default(''),
});
export const meetingUpdate = z
  .strictObject({
    meetingDate: day,
    title: z.string().trim().min(3).max(200),
    agenda: z.string().max(10000),
    attendees: z.string().max(5000),
    minutes: z.string().max(50000),
  })
  .partial();
export const actionCreate = z.strictObject({
  description: z.string().trim().min(3).max(2000),
  responsible: z.string().trim().min(2).max(200),
  dueOn: day.nullable().default(null),
});
export const actionUpdate = z
  .strictObject({
    description: z.string().trim().min(3).max(2000),
    responsible: z.string().trim().min(2).max(200),
    dueOn: day.nullable(),
    status: z.enum(['open', 'in_progress', 'done', 'dropped']),
    /** What was done, or why the action was dropped; needed to close it. */
    actionTaken: z.string().trim().min(3).max(5000).nullable(),
  })
  .partial()
  .refine((a) => !(a.status === 'done' || a.status === 'dropped') || a.actionTaken, {
    path: ['actionTaken'],
    message: 'say what was done, or why the action is dropped',
  });
export const atrQuery = z.object({ institutionId: uuid, from: day.optional(), to: day.optional(), format: z.enum(['pdf', 'csv', 'xlsx']).optional() });

const MEETING = `select m.id, m.version, m.group_id as "groupId", m.institution_id as "institutionId", m.meeting_date::text as "meetingDate",
                        m.title, m.agenda, m.attendees, m.minutes, m.status, m.approved_at as "approvedAt", u.display_name as "approvedBy"
                   from qa.iqac_meetings m left join iam.users u on u.id = m.approved_by`;
const ACTION = `select a.id, a.version, a.meeting_id as "meetingId", a.seq, a.description, a.responsible, a.due_on::text as "dueOn", a.status,
                       a.action_taken as "actionTaken", a.closed_on::text as "closedOn",
                       (a.status in ('open', 'in_progress') and a.due_on < current_date) as overdue
                  from qa.iqac_actions a`;
const STATUS: Record<string, string> = { open: 'Open', in_progress: 'In progress', done: 'Done', dropped: 'Dropped' };

/** IQAC meetings: agenda, attendance and minutes, the actions decided and the action taken report. */
@Injectable()
export class IqacService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId, VIEW);
      const { rows } = await tx.query(
        `select m.id, m.version, m.meeting_date::text as "meetingDate", m.title, m.status,
                (select count(*)::int from qa.iqac_actions a where a.meeting_id = m.id) as actions,
                (select count(*)::int from qa.iqac_actions a where a.meeting_id = m.id and a.status in ('open', 'in_progress')) as pending,
                (select count(*)::int from qa.iqac_actions a where a.meeting_id = m.id and a.status in ('open', 'in_progress') and a.due_on < current_date) as overdue
           from qa.iqac_meetings m where m.institution_id = $1 order by m.meeting_date desc, m.id desc limit 500`,
        [institutionId],
      );
      return { data: rows, canManage: access.hasInInstitution('qa.data.manage', ...(await this.pair(tx, institutionId))) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof meetingCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId, VIEW);
      access.assert('qa.data.manage', t);
      const { rows } = await tx.query(
        `insert into qa.iqac_meetings (group_id, institution_id, meeting_date, title, agenda, attendees, minutes, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [t.groupId, t.institutionId, input.meetingDate, input.title, input.agenda, input.attendees, input.minutes, access.user.id],
      );
      return this.detail(tx, access, rows[0].id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof meetingUpdate>) {
    return this.db.tx(access, async (tx) => {
      const m = await this.meeting(tx, access, id);
      access.assert('qa.data.manage', m.target);
      const cols: Record<string, string> = { meetingDate: 'meeting_date', title: 'title', agenda: 'agenda', attendees: 'attendees', minutes: 'minutes' };
      const sets = Object.entries(input).filter(([, v]) => v !== undefined);
      if (sets.length) {
        const r = await tx.query(
          `update qa.iqac_meetings set ${sets.map(([k], i) => `${cols[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`,
          [id, version, ...sets.map(([, v]) => v)],
        );
        if (!r.rowCount) throw precondition();
      }
      return this.detail(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const m = await this.meeting(tx, access, id);
      access.assert('qa.data.manage', m.target);
      const r = await tx.query('delete from qa.iqac_meetings where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Approving the minutes fixes the record of the meeting and what it decided. */
  approve(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const m = await this.meeting(tx, access, id);
      access.assert('qa.data.verify', m.target);
      const r = await tx.query(`update qa.iqac_meetings set status = 'approved' where id = $1 and version = $2`, [id, version]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, id);
    });
  }

  addAction(access: AccessContext, meetingId: string, input: z.infer<typeof actionCreate>) {
    return this.db.tx(access, async (tx) => {
      const m = await this.meeting(tx, access, meetingId);
      access.assert('qa.data.manage', m.target);
      await tx.query(
        `insert into qa.iqac_actions (group_id, institution_id, meeting_id, seq, description, responsible, due_on, created_by, updated_by)
         values ($1, $2, $3, (select coalesce(max(seq), 0) + 1 from qa.iqac_actions where meeting_id = $3), $4, $5, $6, $7, $7)`,
        [m.target.groupId, m.target.institutionId, meetingId, input.description, input.responsible, input.dueOn, access.user.id],
      );
      return this.detail(tx, access, meetingId);
    });
  }

  updateAction(access: AccessContext, id: string, version: number, input: z.infer<typeof actionUpdate>) {
    return this.db.tx(access, async (tx) => {
      const meetingId = await this.actionMeeting(tx, id);
      const m = await this.meeting(tx, access, meetingId);
      access.assert('qa.data.manage', m.target);
      const cols: Record<string, string> = { description: 'description', responsible: 'responsible', dueOn: 'due_on', status: 'status', actionTaken: 'action_taken' };
      const sets = Object.entries(input).filter(([, v]) => v !== undefined) as [string, unknown][];
      if (input.status) {
        // Closing records the day; reopening clears it.
        sets.push(['closedOn', input.status === 'done' || input.status === 'dropped' ? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null]);
        cols.closedOn = 'closed_on';
      }
      if (sets.length) {
        const r = await tx.query(`update qa.iqac_actions set ${sets.map(([k], i) => `${cols[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
          id, version, ...sets.map(([, v]) => v),
        ]);
        if (!r.rowCount) throw precondition();
      }
      return this.detail(tx, access, meetingId);
    });
  }

  removeAction(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const meetingId = await this.actionMeeting(tx, id);
      const m = await this.meeting(tx, access, meetingId);
      access.assert('qa.data.manage', m.target);
      const r = await tx.query('delete from qa.iqac_actions where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, meetingId);
    });
  }

  /** The action taken report: every action of the approved meetings in a period, and what came of it. */
  atr(access: AccessContext, q: z.infer<typeof atrQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, q.institutionId, VIEW);
      const { rows } = await tx.query(
        `select m.id as "meetingId", m.meeting_date::text as "meetingDate", m.title as "meetingTitle", a.id, a.seq, a.description, a.responsible,
                a.due_on::text as "dueOn", a.status, a.action_taken as "actionTaken", a.closed_on::text as "closedOn",
                (a.status in ('open', 'in_progress') and a.due_on < current_date) as overdue
           from qa.iqac_meetings m join qa.iqac_actions a on a.meeting_id = m.id
          where m.institution_id = $1 and m.status = 'approved' and ($2::date is null or m.meeting_date >= $2) and ($3::date is null or m.meeting_date <= $3)
          order by m.meeting_date, a.seq`,
        [q.institutionId, q.from ?? null, q.to ?? null],
      );
      const count = (s: string) => rows.filter((r) => r.status === s).length;
      return {
        data: rows,
        totals: { actions: rows.length, done: count('done'), inProgress: count('in_progress'), open: count('open'), dropped: count('dropped'), overdue: rows.filter((r) => r.overdue).length },
      };
    });
  }

  async atrTable(access: AccessContext, q: z.infer<typeof atrQuery>): Promise<Table> {
    const r = await this.atr(access, q);
    const name = await this.db.tx(access, async (tx) => (await tx.query('select name from org.institutions where id = $1', [q.institutionId])).rows[0]?.name as string);
    const period = q.from || q.to ? `${q.from ?? 'the start'} to ${q.to ?? 'today'}` : 'all meetings';
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const t = r.totals;
    return {
      title: `IQAC action taken report: ${name}`,
      subtitle: [
        `Period: ${period}. ${t.actions} actions: ${t.done} done, ${t.inProgress} in progress, ${t.open} open (${t.overdue} overdue), ${t.dropped} dropped.`,
        `Generated ${stamp} IST by ${access.user.displayName}. Only meetings whose minutes are approved are included.`,
      ],
      columns: [
        { key: 'meeting', label: 'Meeting', type: 'text' },
        { key: 'decision', label: 'Action decided', type: 'text' },
        { key: 'responsible', label: 'Responsible', type: 'text' },
        { key: 'dueOn', label: 'Due', type: 'text' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'actionTaken', label: 'Action taken', type: 'text' },
      ],
      rows: r.data.map((a) => ({
        meeting: `${a.meetingDate} ${a.meetingTitle}`,
        decision: `${a.seq}. ${a.description}`,
        responsible: a.responsible,
        dueOn: a.dueOn ?? '',
        status: `${STATUS[a.status as string]}${a.closedOn ? ` on ${a.closedOn}` : ''}${a.overdue ? ' (overdue)' : ''}`,
        actionTaken: a.actionTaken ?? '',
      })),
    };
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const m = await this.meeting(tx, access, id);
    const actions = (await tx.query(`${ACTION} where a.meeting_id = $1 order by a.seq`, [id])).rows;
    const { groupId, institutionId } = m.target;
    return {
      ...m.row,
      actions,
      canManage: access.hasInInstitution('qa.data.manage', groupId, institutionId),
      canApprove: access.hasInInstitution('qa.data.verify', groupId, institutionId),
    };
  }

  private async meeting(tx: Tx, access: AccessContext, id: string) {
    const row = (await tx.query(`${MEETING} where m.id = $1`, [id])).rows[0];
    if (!row || !VIEW.some((p) => access.hasInInstitution(p, row.groupId, row.institutionId))) throw notFound('Meeting');
    return { row, target: { groupId: row.groupId as string, institutionId: row.institutionId as string } };
  }

  private async actionMeeting(tx: Tx, id: string): Promise<string> {
    const r = (await tx.query('select meeting_id from qa.iqac_actions where id = $1', [id])).rows[0];
    if (!r) throw notFound('Action');
    return r.meeting_id;
  }

  private async pair(tx: Tx, institutionId: string): Promise<[string, string]> {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!r) throw notFound('Institution');
    return [r.group_id, institutionId];
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string, perms: string[]) {
    const [groupId] = await this.pair(tx, institutionId);
    if (!perms.some((p) => access.hasInInstitution(p, groupId, institutionId))) throw notFound('Institution');
    return { groupId, institutionId } as Target;
  }
}
