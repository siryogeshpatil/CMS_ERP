'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import {
  type Balance, BalancesTable, CATEGORY, EMPLOYMENT, type HrRecord, LEAVE_STATUS, LeaveDialog, leaveDates, type LeaveRow, type RecordKind, RecordDialog,
  type Records, RecordsView, Status, FileLink, UploadButton,
} from '@/components/hr';
import { type Staff, StaffDialog } from '@/components/staff-dialog';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, post, upload } from '@/lib/api';

type Detail = Staff &
  Records & {
    leaveYear: number;
    balances: Balance[];
    adjustments: { id: string; typeCode: string; leaveYear: number; days: number; reason: string; createdAt: string; createdBy: string | null }[];
    leave: LeaveRow[];
    canManage: boolean;
  };

export default function StaffDetailPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Detail>(`/staff/${id}`);
  const [editing, setEditing] = useState(false);
  const [relieving, setRelieving] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [entering, setEntering] = useState(false);
  const [record, setRecord] = useState<{ kind: RecordKind; existing: HrRecord | null } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const s = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!s) return <p className="text-sm text-muted">Loading…</p>;
  const manage = s.canManage;
  const active = s.status === 'active';
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setNotice(null);
    try {
      await fn();
      setNotice({ tone: 'success', text: ok });
      r.reload();
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  };
  return (
    <div className="space-y-4">
      <PageHeader
        title={s.name}
        description={`${s.designation}${s.departmentName ? `, ${s.departmentName}` : ''} · ${s.institutionName}`}
        actions={
          manage && active ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button variant="danger" onClick={() => setRelieving(true)}>
                Relieve
              </Button>
            </div>
          ) : null
        }
      />
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      <section aria-label="Profile" className="grid gap-3 rounded-lg border border-line bg-white p-4 text-sm sm:grid-cols-3">
        {[
          ['Employee code', s.employeeCode],
          ['Email', s.email],
          ['Category', CATEGORY[s.category]],
          ['Employment', EMPLOYMENT[s.employment]],
          ['Joined on', s.joinedOn],
          ['University approval', s.approvalRef ?? '—'],
          ['Teaching hours a week', s.expectedWeeklyHours ?? '—'],
          ['Experience before joining', `${Math.floor(s.priorExperienceMonths / 12)} years ${s.priorExperienceMonths % 12} months`],
          ['Status', active ? 'Working' : `Relieved on ${s.relievedOn}: ${s.relieveReason}`],
          ['Specialisation', s.specialisation ?? '—'],
          ['ORCID', s.orcid ?? '—'],
        ].map(([k, v]) => (
          <div key={k}>
            <p className="text-muted">{k}</p>
            <p>{v}</p>
          </div>
        ))}
        {s.bio ? <p className="whitespace-pre-line sm:col-span-3">{s.bio}</p> : null}
      </section>

      <section aria-label="Identity card" className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-white p-4 text-sm">
        {s.photoUploadedAt ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/v1/staff/${s.id}/photo?v=${s.version}`} alt={`Photo of ${s.name}`} className="h-24 w-[4.5rem] rounded border border-line object-cover" />
        ) : (
          <div className="flex h-24 w-[4.5rem] items-center justify-center rounded border border-dashed border-line text-center text-xs text-muted">No photo</div>
        )}
        <div className="flex-1 space-y-1">
          <h2 className="font-semibold text-navy">Identity card</h2>
          <p className="text-muted">
            {s.photoUploadedAt
              ? 'The photo below prints on the card.'
              : 'Without a photo the card has an empty box to paste one in.'}{' '}
            Anyone can scan the card to check that {s.name} still works here.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {active ? (
              <a className="text-sm font-medium text-brand hover:underline" href={`/api/v1/staff/${s.id}/identity-card`} download>
                Download identity card
              </a>
            ) : (
              <span className="text-muted">No card: no longer working here.</span>
            )}
            {manage && active ? (
              <UploadButton
                label={`${s.photoUploadedAt ? 'Replace' : 'Upload'} photo of ${s.name}`}
                text={s.photoUploadedAt ? 'Replace photo' : 'Upload photo'}
                accept="image/png,image/jpeg"
                onFile={(f) => act(() => upload(`/staff/${s.id}/photo`, f, s.version), 'Photo saved for the identity card.')}
              />
            ) : null}
          </div>
        </div>
      </section>

      <section aria-label="Leave" className="rounded-lg border border-line bg-white p-4 text-sm">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-navy">Leave</h2>
          {manage && active ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setAdjusting(true)}>
                Adjust balance
              </Button>
              <Button variant="secondary" onClick={() => setEntering(true)}>
                Enter leave
              </Button>
            </div>
          ) : null}
        </div>
        {s.balances.length ? <BalancesTable balances={s.balances} year={s.leaveYear} /> : <p className="text-muted">No leave types apply.</p>}
        {s.adjustments.length ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-muted">Adjustments</summary>
            <ul className="mt-1 list-inside list-disc">
              {s.adjustments.map((a) => (
                <li key={a.id}>
                  {a.typeCode} {a.leaveYear}: {a.days > 0 ? '+' : ''}
                  {a.days} — {a.reason} ({a.createdBy})
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {s.leave.length ? (
          <ul className="mt-3 divide-y divide-line">
            {s.leave.map((l) => (
              <li key={l.id} className="py-2">
                {l.typeName}: {leaveDates(l)} ({l.days} {l.days === 1 ? 'day' : 'days'}) <Status map={LEAVE_STATUS} status={l.status} />
                <p className="text-muted">
                  {l.reason}
                  {l.decisionNote ? ` · ${l.decidedBy}: ${l.decisionNote}` : ''}
                  {l.cancelReason ? ` · ${l.cancelReason}` : ''}
                </p>
                {l.file ? <FileLink href={`/api/v1/leave-requests/${l.id}/file`} file={l.file} /> : null}
                {l.documentNeeded && !l.file ? <p className="text-amber-800">No supporting document yet.</p> : null}
                {manage && ['pending', 'approved'].includes(l.status) ? (
                  <UploadButton
                    label={`${l.file ? 'Replace' : 'Attach'} document for ${l.typeName} ${l.fromDate}`}
                    text={l.file ? 'Replace document' : 'Attach document'}
                    onFile={(f) => act(() => upload(`/leave-requests/${l.id}/file`, f), 'Document attached.')}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <RecordsView
        records={s}
        onAdd={manage ? (kind) => setRecord({ kind, existing: null }) : undefined}
        onEdit={manage ? (kind, existing) => setRecord({ kind, existing }) : undefined}
        onDelete={manage ? (kind, rec) => void act(() => api('DELETE', `/staff-records/${kind}/${rec.id}`, { ifMatch: rec.version }), 'Removed.') : undefined}
        onVerify={
          manage
            ? (kind, rec) => void act(() => api('POST', `/staff-records/${kind}/${rec.id}/verify`, { body: { verified: !rec.verifiedAt }, ifMatch: rec.version }), rec.verifiedAt ? 'Verification removed.' : 'Verified.')
            : undefined
        }
        fileHref={(kind, rec) => `/api/v1/staff-records/${kind}/${rec.id}/file`}
        onUpload={manage ? (kind, rec, f) => act(() => upload(`/staff-records/${kind}/${rec.id}/file`, f, rec.version), 'File attached.') : undefined}
      />
      <p className="text-sm">
        <Link className="text-brand underline" href="/staff">
          All staff
        </Link>
        <Link className="ml-4 text-brand underline" href={`/staff/${s.id}/service-book`}>
          Service book
        </Link>
      </p>

      <StaffDialog existing={s} open={editing} onClose={() => setEditing(false)} onDone={() => { setEditing(false); r.reload(); }} />
      <RecordDialog
        kind={record?.kind ?? null}
        existing={record?.existing ?? null}
        onClose={() => setRecord(null)}
        save={async (kind, body) => {
          if (record?.existing) await api('PATCH', `/staff-records/${kind}/${record.existing.id}`, { body, ifMatch: record.existing.version });
          else await post(`/staff/${s.id}/${kind}`, body);
          setRecord(null);
          r.reload();
        }}
      />
      <LeaveDialog
        open={entering}
        types={s.balances}
        onClose={() => setEntering(false)}
        save={async (body) => {
          await post('/leave-requests', { staffId: s.id, ...body });
          setEntering(false);
          setNotice({ tone: 'success', text: 'Leave entered. It waits for approval like any other request.' });
          r.reload();
        }}
      />
      <AdjustDialog s={s} open={adjusting} onClose={() => setAdjusting(false)} onDone={() => { setAdjusting(false); r.reload(); }} />
      <RelieveDialog s={s} open={relieving} onClose={() => setRelieving(false)} onDone={() => { setRelieving(false); r.reload(); }} />
    </div>
  );
}

function AdjustDialog({ s, open, onClose, onDone }: { s: Detail; open: boolean; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ leaveTypeId: '', leaveYear: '', days: '', reason: '' });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV({ leaveTypeId: s.balances.find((b) => b.quota !== null)?.leaveTypeId ?? '', leaveYear: String(s.leaveYear), days: '', reason: '' });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/leave-adjustments', { staffId: s.id, leaveTypeId: v.leaveTypeId, leaveYear: Number(v.leaveYear), days: Number(v.days), reason: v.reason.trim() });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Adjust leave balance" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-sm text-muted">For an opening balance, leave carried forward, or a correction. Adjustments cannot be edited; correct one with another.</p>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Leave type">
            {(id) => (
              <Select id={id} value={v.leaveTypeId} onChange={(e) => setV({ ...v, leaveTypeId: e.target.value })}>
                {s.balances
                  .filter((b) => b.quota !== null)
                  .map((b) => (
                    <option key={b.leaveTypeId} value={b.leaveTypeId}>
                      {b.code}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Leave year">{(id) => <Input id={id} type="number" min={2000} max={2100} required value={v.leaveYear} onChange={(e) => setV({ ...v, leaveYear: e.target.value })} />}</Field>
          <Field label="Days" hint="Negative to deduct">
            {(id) => <Input id={id} type="number" step="0.5" required value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })} />}
          </Field>
        </div>
        <Field label="Reason" required>{(id) => <Input id={id} required minLength={5} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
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

function RelieveDialog({ s, open, onClose, onDone }: { s: Detail; open: boolean; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ relievedOn: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/staff/${s.id}/relieve`, { body: { relievedOn: v.relievedOn, reason: v.reason.trim() }, ifMatch: s.version });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={`Relieve ${s.name}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-sm text-muted">Their records are kept. Approved leave after the relieving date is cancelled. Remove their roles under Users separately.</p>
        <Field label="Relieved on" required>{(id) => <Input id={id} type="date" required value={v.relievedOn} onChange={(e) => setV({ ...v, relievedOn: e.target.value })} />}</Field>
        <Field label="Reason" required>{(id) => <Input id={id} required minLength={5} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Relieve
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
