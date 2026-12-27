'use client';

import { useRef, useState } from 'react';
import { errorText } from '@/components/academics';
import { rupees } from '@/components/fees';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui';

type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export const CATEGORY: Record<string, string> = { teaching: 'Teaching', non_teaching: 'Non-teaching' };
export const EMPLOYMENT: Record<string, string> = { permanent: 'Permanent', probation: 'On probation', contract: 'Contract', visiting: 'Visiting', adhoc: 'Ad hoc' };
export const QUAL_LEVEL: Record<string, string> = {
  doctorate: 'Doctorate', mphil: 'MPhil', postgraduate: 'Postgraduate', graduate: 'Graduate', diploma: 'Diploma', eligibility_test: 'NET / SET / SLET', other: 'Other',
};
export const RESEARCH_KIND: Record<string, string> = {
  journal_article: 'Journal article', conference_paper: 'Conference paper', book: 'Book', book_chapter: 'Book chapter', patent: 'Patent',
  funded_project: 'Funded project', phd_guided: 'PhD guided',
};
export const INDEXING: Record<string, string> = { scopus: 'Scopus', web_of_science: 'Web of Science', ugc_care: 'UGC-CARE', peer_reviewed: 'Peer reviewed' };
export const DEV_KIND: Record<string, string> = {
  fdp: 'Faculty development programme', refresher: 'Refresher course', orientation: 'Orientation programme', workshop: 'Workshop', seminar: 'Seminar',
  conference: 'Conference', short_term_course: 'Short-term course', mooc: 'MOOC', other: 'Other',
};
export const DEV_ROLE: Record<string, string> = { participant: 'Participant', resource_person: 'Resource person', organiser: 'Organiser' };
export const LEAVE_STATUS: Record<string, [Tone, string]> = {
  pending: ['warn', 'Pending'], approved: ['good', 'Approved'], rejected: ['bad', 'Not approved'], withdrawn: ['neutral', 'Withdrawn'], cancelled: ['neutral', 'Cancelled'],
};
export const APPRAISAL_STATUS: Record<string, [Tone, string]> = {
  not_started: ['neutral', 'Not started'], draft: ['neutral', 'Draft'], submitted: ['warn', 'Submitted'], reviewed: ['good', 'Reviewed'], acknowledged: ['good', 'Acknowledged'],
};
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function Status({ map, status }: { map: Record<string, [Tone, string]>; status: string }) {
  const [tone, label] = map[status] ?? ['neutral', status];
  return <Badge tone={tone}>{label}</Badge>;
}

export type RecordKind = 'qualifications' | 'research' | 'development';
export interface HrRecord {
  id: string;
  version: number;
  verifiedAt: string | null;
  verifiedBy: string | null;
  file: StaffFile | null;
  [k: string]: unknown;
}
export interface StaffFile {
  name: string;
  sizeBytes: number;
  uploadedAt: string;
}
export interface Records {
  qualifications: HrRecord[];
  research: HrRecord[];
  development: HrRecord[];
}
export interface Balance {
  leaveTypeId: string;
  code: string;
  name: string;
  active: boolean;
  halfDayAllowed: boolean;
  minNoticeDays: number;
  quota: number | null;
  adjusted: number;
  taken: number;
  pending: number;
  available: number | null;
}
export interface LeaveRow {
  id: string;
  version: number;
  staffId: string;
  staffName: string;
  employeeCode: string;
  departmentName: string | null;
  typeCode: string;
  typeName: string;
  leaveYear: number;
  fromDate: string;
  toDate: string;
  half: string | null;
  days: number;
  reason: string;
  status: string;
  decidedBy: string | null;
  decisionNote: string | null;
  cancelReason: string | null;
  appliedAt: string;
  available?: number | null;
  canDecide?: boolean;
  /** Set when the leave goes through an approval workflow. */
  workflowRequestId?: string | null;
  workflowStatus?: string | null;
  workflowStep?: string | null;
  file: StaffFile | null;
  /** The leave type asks for a document for leave this long. */
  documentNeeded: boolean;
}
export interface Criterion {
  key: string;
  label: string;
  max: number;
}

const SECTION: Record<RecordKind, string> = { qualifications: 'Qualifications', research: 'Research and publications', development: 'Development programmes' };

export function describeRecord(kind: RecordKind, r: HrRecord) {
  if (kind === 'qualifications') {
    return { title: `${r.degree}${r.subject ? ` (${r.subject})` : ''}`, detail: [QUAL_LEVEL[r.level as string], r.awardedBy, r.year, r.grade].filter(Boolean).join(' · ') };
  }
  if (kind === 'research') {
    const idx = (r.indexing as string[]).map((i) => INDEXING[i]).join(', ');
    return {
      title: r.title as string,
      detail: [RESEARCH_KIND[r.kind as string], r.venue, r.year, r.identifier, idx, r.role, r.amount !== null && r.amount !== undefined ? rupees(r.amount as number) : null]
        .filter(Boolean)
        .join(' · '),
    };
  }
  return {
    title: r.title as string,
    detail: [DEV_KIND[r.kind as string], r.organiser, `${r.startDate} to ${r.endDate} (${r.days} ${r.days === 1 ? 'day' : 'days'})`, r.mode, DEV_ROLE[r.role as string]]
      .filter(Boolean)
      .join(' · '),
  };
}

/** Qualifications, research and development programmes, with the actions the viewer may take. */
export function RecordsView({
  records,
  onAdd,
  onEdit,
  onDelete,
  onVerify,
  canChange,
  fileHref,
  onUpload,
}: {
  records: Records;
  onAdd?: (kind: RecordKind) => void;
  onEdit?: (kind: RecordKind, r: HrRecord) => void;
  onDelete?: (kind: RecordKind, r: HrRecord) => void;
  onVerify?: (kind: RecordKind, r: HrRecord) => void;
  canChange?: (r: HrRecord) => boolean;
  /** Where the entry's file downloads from. */
  fileHref?: (kind: RecordKind, r: HrRecord) => string;
  onUpload?: (kind: RecordKind, r: HrRecord, file: File) => Promise<unknown>;
}) {
  return (
    <div className="space-y-4">
      {(Object.keys(SECTION) as RecordKind[]).map((kind) => (
        <section key={kind} aria-label={SECTION[kind]} className="rounded-lg border border-line bg-white p-4 text-sm">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">{SECTION[kind]}</h2>
            {onAdd ? (
              <Button variant="secondary" onClick={() => onAdd(kind)}>
                Add
              </Button>
            ) : null}
          </div>
          {!records[kind].length ? (
            <p className="text-muted">None recorded.</p>
          ) : (
            <ul className="divide-y divide-line">
              {records[kind].map((r) => {
                const d = describeRecord(kind, r);
                const change = !canChange || canChange(r);
                return (
                  <li key={r.id} aria-label={d.title} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <div>
                      <p className="font-medium">
                        {d.title} {r.verifiedAt ? <Badge tone="good">Verified</Badge> : <Badge>Not verified</Badge>}
                      </p>
                      <p className="text-muted">{d.detail}</p>
                      {r.file && fileHref ? <FileLink href={fileHref(kind, r)} file={r.file} /> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {onUpload && change ? <UploadButton label={`${r.file ? 'Replace' : 'Attach'} certificate for ${d.title}`} text={r.file ? 'Replace file' : 'Attach file'} onFile={(f) => onUpload(kind, r, f)} /> : null}
                      {onVerify ? (
                        <Button variant="secondary" onClick={() => onVerify(kind, r)}>
                          {r.verifiedAt ? 'Unverify' : 'Verify'}
                        </Button>
                      ) : null}
                      {onEdit && change ? (
                        <Button variant="secondary" onClick={() => onEdit(kind, r)}>
                          Edit
                        </Button>
                      ) : null}
                      {onDelete && change && !(canChange && r.verifiedAt) ? (
                        <Button variant="secondary" onClick={() => onDelete(kind, r)}>
                          Remove
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

const BLANK: Record<RecordKind, Record<string, string | string[]>> = {
  qualifications: { level: 'postgraduate', degree: '', subject: '', awardedBy: '', year: '', grade: '' },
  research: { kind: 'journal_article', title: '', venue: '', year: '', identifier: '', indexing: [], amount: '', role: '', url: '' },
  development: { kind: 'fdp', title: '', organiser: '', mode: 'offline', role: 'participant', startDate: '', endDate: '' },
};

/** Add or edit one record. `save` sends the body and resolves when stored. */
export function RecordDialog({
  kind,
  existing,
  onClose,
  save,
}: {
  kind: RecordKind | null;
  existing: HrRecord | null;
  onClose: () => void;
  save: (kind: RecordKind, body: Record<string, unknown>) => Promise<unknown>;
}) {
  const [v, setV] = useState<Record<string, string | string[]>>({});
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = kind ? `${kind}:${existing?.id ?? 'new'}` : null;
  if (key !== last) {
    setLast(key);
    setError(null);
    if (kind) {
      const b = { ...BLANK[kind] };
      if (existing) for (const k of Object.keys(b)) b[k] = Array.isArray(existing[k]) ? (existing[k] as string[]) : existing[k] === null || existing[k] === undefined ? '' : String(existing[k]);
      setV(b);
    }
  }
  const str = (k: string) => (v[k] as string) ?? '';
  const o = (k: string) => str(k).trim() || null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kind) return;
    setBusy(true);
    setError(null);
    let body: Record<string, unknown>;
    if (kind === 'qualifications') body = { level: str('level'), degree: str('degree').trim(), subject: o('subject'), awardedBy: str('awardedBy').trim(), year: Number(str('year')), grade: o('grade') };
    else if (kind === 'research') {
      body = {
        kind: str('kind'), title: str('title').trim(), venue: o('venue'), year: Number(str('year')), identifier: o('identifier'), indexing: v.indexing,
        amount: str('kind') === 'funded_project' && str('amount') ? Number(str('amount')) : null, role: o('role'), url: o('url'),
      };
    } else body = { kind: str('kind'), title: str('title').trim(), organiser: str('organiser').trim(), mode: str('mode'), role: str('role'), startDate: str('startDate'), endDate: str('endDate') };
    try {
      await save(kind, body);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={str(k)} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  const choice = (k: string, label: string, options: Record<string, string>) => (
    <Field label={label}>
      {(id) => (
        <Select id={id} value={str(k)} onChange={(e) => setV({ ...v, [k]: e.target.value })}>
          {Object.entries(options).map(([val, l]) => (
            <option key={val} value={val}>
              {l}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  const title = kind ? `${existing ? 'Edit' : 'Add'} ${kind === 'qualifications' ? 'qualification' : kind === 'research' ? 'research entry' : 'programme'}` : '';
  return (
    <Dialog open={!!kind} title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {existing?.verifiedAt ? <Alert tone="info">Changing a verified entry sends it back to HR to verify again.</Alert> : null}
        {kind === 'qualifications' ? (
          <div className="grid grid-cols-2 gap-3">
            {choice('level', 'Level', QUAL_LEVEL)}
            {text('degree', 'Degree or test', { required: true, minLength: 2, maxLength: 120, placeholder: 'PhD, M.Com, UGC-NET' })}
            {text('subject', 'Subject', { maxLength: 120 })}
            {text('awardedBy', 'University or body', { required: true, minLength: 2, maxLength: 200 })}
            {text('year', 'Year', { type: 'number', required: true, min: 1950, max: 2100 })}
            {text('grade', 'Class or grade', { maxLength: 40 })}
          </div>
        ) : null}
        {kind === 'research' ? (
          <>
            {choice('kind', 'Kind', RESEARCH_KIND)}
            {text('title', 'Title', { required: true, minLength: 2, maxLength: 500 })}
            <div className="grid grid-cols-2 gap-3">
              {text('venue', str('kind') === 'funded_project' ? 'Funding agency' : 'Journal, conference or publisher', { maxLength: 300 })}
              {text('year', 'Year', { type: 'number', required: true, min: 1950, max: 2100 })}
              {text('identifier', 'DOI, ISBN, ISSN or patent no.', { maxLength: 120 })}
              {text('role', 'Your role', { maxLength: 80, placeholder: 'First author, PI' })}
              {str('kind') === 'funded_project' ? text('amount', 'Amount sanctioned (₹)', { type: 'number', min: 0, step: '0.01' }) : null}
              {text('url', 'Link (https)', { type: 'url', maxLength: 500 })}
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Indexed in</legend>
              <div className="flex flex-wrap gap-3 text-sm">
                {Object.entries(INDEXING).map(([k, l]) => (
                  <label key={k} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={(v.indexing as string[] | undefined)?.includes(k) ?? false}
                      onChange={(e) => setV({ ...v, indexing: e.target.checked ? [...(v.indexing as string[]), k] : (v.indexing as string[]).filter((x) => x !== k) })}
                    />
                    {l}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        ) : null}
        {kind === 'development' ? (
          <>
            {choice('kind', 'Kind', DEV_KIND)}
            {text('title', 'Title', { required: true, minLength: 2, maxLength: 300 })}
            <div className="grid grid-cols-2 gap-3">
              {text('organiser', 'Organised by', { required: true, minLength: 2, maxLength: 200 })}
              {choice('mode', 'Mode', { offline: 'In person', online: 'Online', hybrid: 'Hybrid' })}
              {text('startDate', 'From', { type: 'date', required: true })}
              {text('endDate', 'To', { type: 'date', required: true })}
              {choice('role', 'Your role', DEV_ROLE)}
            </div>
          </>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function BalancesTable({ balances, year }: { balances: Balance[]; year: number }) {
  return (
    <table className="w-full text-sm">
      <caption className="mb-1 text-left text-muted">Leave year {year}</caption>
      <thead className="text-left text-muted">
        <tr>
          <th className="py-1">Leave</th>
          <th className="py-1">Allowed</th>
          <th className="py-1">Taken</th>
          <th className="py-1">Pending</th>
          <th className="py-1">Left</th>
        </tr>
      </thead>
      <tbody>
        {balances.map((b) => (
          <tr key={b.leaveTypeId} aria-label={b.name}>
            <td className="py-1">
              {b.name} <span className="text-muted">({b.code})</span>
            </td>
            <td className="py-1">{b.quota === null ? 'No limit' : b.quota + b.adjusted}</td>
            <td className="py-1">{b.taken}</td>
            <td className="py-1">{b.pending}</td>
            <td className="py-1 font-medium">{b.available ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const leaveDates = (l: { fromDate: string; toDate: string; half: string | null }) =>
  l.fromDate === l.toDate ? `${l.fromDate}${l.half ? (l.half === 'first_half' ? ' (morning)' : ' (afternoon)') : ''}` : `${l.fromDate} to ${l.toDate}`;

/** Apply for leave, or enter it for someone. */
export function LeaveDialog({ open, types, onClose, save }: { open: boolean; types: Balance[]; onClose: () => void; save: (body: Record<string, unknown>) => Promise<unknown> }) {
  const blank = { leaveTypeId: '', fromDate: '', toDate: '', half: '', reason: '' };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV({ ...blank, leaveTypeId: types.find((t) => t.active)?.leaveTypeId ?? '' });
    }
  }
  const type = types.find((t) => t.leaveTypeId === v.leaveTypeId);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save({ leaveTypeId: v.leaveTypeId, fromDate: v.fromDate, toDate: v.half ? v.fromDate : v.toDate || v.fromDate, half: v.half || null, reason: v.reason.trim() });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Apply for leave" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Leave type" required>
          {(id) => (
            <Select id={id} required value={v.leaveTypeId} onChange={(e) => setV({ ...v, leaveTypeId: e.target.value, half: '' })}>
              <option value="">Select…</option>
              {types
                .filter((t) => t.active)
                .map((t) => (
                  <option key={t.leaveTypeId} value={t.leaveTypeId}>
                    {t.name}
                    {t.available !== null ? ` (${t.available} left)` : ''}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" required>
            {(id) => <Input id={id} type="date" required value={v.fromDate} onChange={(e) => setV({ ...v, fromDate: e.target.value })} />}
          </Field>
          {v.half ? null : (
            <Field label="To" hint="Leave empty for one day">
              {(id) => <Input id={id} type="date" min={v.fromDate} value={v.toDate} onChange={(e) => setV({ ...v, toDate: e.target.value })} />}
            </Field>
          )}
        </div>
        {type?.halfDayAllowed ? (
          <Field label="Half day">
            {(id) => (
              <Select id={id} value={v.half} onChange={(e) => setV({ ...v, half: e.target.value })}>
                <option value="">No, full days</option>
                <option value="first_half">Morning only</option>
                <option value="second_half">Afternoon only</option>
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Reason" required>
          {(id) => <Textarea id={id} rows={2} required minLength={2} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}
        </Field>
        <p className="text-sm text-muted">
          Weekly off days and holidays are not counted.{type && type.minNoticeDays ? ` ${type.name} needs ${type.minNoticeDays} days' notice.` : ''}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Apply
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Scores for each criterion; read-only when `onChange` is absent. */
export function ScoreTable({
  criteria,
  self,
  review,
  onChange,
  editing,
}: {
  criteria: Criterion[];
  self: Record<string, number> | null;
  review?: Record<string, number> | null;
  onChange?: (key: string, value: string) => void;
  editing?: 'self' | 'review';
}) {
  const sum = (s: Record<string, number> | null | undefined) => (s ? Object.values(s).reduce((t, x) => t + (Number(x) || 0), 0) : null);
  const max = criteria.reduce((t, c) => t + c.max, 0);
  const cell = (which: 'self' | 'review', c: Criterion, s: Record<string, number> | null | undefined) =>
    onChange && editing === which ? (
      <Input
        aria-label={`${c.label} (${which === 'self' ? 'self' : 'review'})`}
        type="number"
        min={0}
        max={c.max}
        step="0.5"
        className="w-24"
        value={s?.[c.key] ?? ''}
        onChange={(e) => onChange(c.key, e.target.value)}
      />
    ) : (
      (s?.[c.key] ?? '—')
    );
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted">
        <tr>
          <th className="py-1">Criterion</th>
          <th className="py-1">Out of</th>
          <th className="py-1">Self</th>
          {review !== undefined ? <th className="py-1">Review</th> : null}
        </tr>
      </thead>
      <tbody>
        {criteria.map((c) => (
          <tr key={c.key}>
            <td className="py-1">{c.label}</td>
            <td className="py-1">{c.max}</td>
            <td className="py-1">{cell('self', c, self)}</td>
            {review !== undefined ? <td className="py-1">{cell('review', c, review)}</td> : null}
          </tr>
        ))}
        <tr className="font-medium">
          <td className="py-1">Total</td>
          <td className="py-1">{max}</td>
          <td className="py-1">{sum(self) ?? '—'}</td>
          {review !== undefined ? <td className="py-1">{sum(review) ?? '—'}</td> : null}
        </tr>
      </tbody>
    </table>
  );
}

export interface Facts {
  research: number;
  indexedResearch: number;
  programmes: number;
  programmeDays: number;
  lecturesTaken: number;
  leaveDays: number;
}
export function FactsLine({ f }: { f: Facts }) {
  return (
    <p className="text-sm text-muted">
      From the records for this period: {f.research} research entries ({f.indexedResearch} indexed), {f.programmes} development programmes ({f.programmeDays} days),{' '}
      {f.lecturesTaken} lectures taken, {f.leaveDays} days of leave.
    </p>
  );
}

/** A link that downloads a staff member's document. */
export function FileLink({ href, file }: { href: string; file: StaffFile }) {
  return (
    <p>
      <a href={href} className="text-brand hover:underline">
        {file.name}
      </a>{' '}
      <span className="text-muted">({Math.max(1, Math.round(file.sizeBytes / 1024))} KB)</span>
    </p>
  );
}

/** A button that picks a PDF, PNG or JPEG and hands it on; errors show beside it. */
export function UploadButton({ label, text, onFile, accept = 'application/pdf,image/png,image/jpeg' }: { label: string; text: string; onFile: (file: File) => Promise<unknown>; accept?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <input
        ref={input}
        type="file"
        aria-label={label}
        accept={accept}
        className="sr-only"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          setError(null);
          try {
            await onFile(f);
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      />
      <Button variant="secondary" busy={busy} onClick={() => input.current?.click()}>
        {text}
      </Button>
      {error ? <span role="alert" className="text-xs text-red-700">{error}</span> : null}
    </span>
  );
}
