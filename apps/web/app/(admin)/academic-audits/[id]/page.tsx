'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Action {
  id: string;
  version: number;
  seq: number;
  recommendation: string;
  responsible: string;
  dueOn: string | null;
  status: 'open' | 'in_progress' | 'complied' | 'dropped';
  compliance: string | null;
  closedOn: string | null;
  overdue: boolean;
}
interface Meeting {
  id: string;
  version: number;
  auditDate: string;
  yearLabel: string;
  departmentName: string | null;
  kind: 'internal' | 'external';
  auditors: string;
  scope: string;
  findings: string;
  status: 'draft' | 'approved';
  approvedAt: string | null;
  approvedBy: string | null;
  recommendations: Action[];
  canManage: boolean;
  canApprove: boolean;
}
const STATUS: Record<Action['status'], string> = { open: 'Open', in_progress: 'In progress', complied: 'Complied', dropped: 'Dropped' };

export default function AcademicAuditPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Meeting>(`/accreditation/audits/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [progress, setProgress] = useState<Action | null>(null);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const draft = d.status === 'draft';
  const run = async (fn: () => Promise<Meeting | void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next) r.setData(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title={`Academic audit: ${d.departmentName ?? 'Whole institution'}`}
        description={`${d.kind === 'external' ? 'External' : 'Internal'} audit on ${d.auditDate}, ${d.yearLabel}`}
      />
      <p className="text-sm">
        <Link href="/academic-audits" className="text-brand underline">
          All academic audits
        </Link>
      </p>
      {error ? <Alert>{error}</Alert> : null}
      {draft ? (
        d.canManage ? (
          <MeetingForm key={d.version} m={d} busy={busy} onSave={(v) => run(() => api<Meeting>('PATCH', `/accreditation/audits/${id}`, { body: v, ifMatch: d.version }))} />
        ) : (
          <MeetingText m={d} />
        )
      ) : (
        <>
          <Alert tone="success">
            Report approved{d.approvedBy ? ` by ${d.approvedBy}` : ''}
            {d.approvedAt ? ` on ${new Date(d.approvedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}` : ''}. The findings and recommendations are fixed; record compliance below.
          </Alert>
          <MeetingText m={d} />
        </>
      )}
      <section aria-label="Recommendations">
        <h2 className="mb-1 text-lg font-semibold text-navy">Recommendations</h2>
        {!d.recommendations.length ? <p className="mb-2 text-sm text-muted">No recommendations recorded.</p> : null}
        {d.recommendations.length ? (
          <div className="mb-2 overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Recommendation</th>
                  <th className="px-4 py-2">Responsible</th>
                  <th className="px-4 py-2">Due</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">Compliance</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.recommendations.map((a) => (
                  <tr key={a.id} aria-label={`Recommendation ${a.seq}`}>
                    <td className="px-4 py-2">
                      {a.seq}. {a.recommendation}
                    </td>
                    <td className="px-4 py-2">{a.responsible}</td>
                    <td className="px-4 py-2">{a.dueOn ?? '—'}</td>
                    <td className="px-4 py-2">
                      <Badge tone={a.status === 'complied' ? 'good' : a.overdue ? 'bad' : 'neutral'}>{STATUS[a.status]}</Badge>
                      {a.overdue ? <span className="ml-1 text-muted">overdue</span> : null}
                      {a.closedOn ? <p className="text-muted">on {a.closedOn}</p> : null}
                    </td>
                    <td className="px-4 py-2">{a.compliance ?? '—'}</td>
                    <td className="px-4 py-2 text-right">
                      {d.canManage && draft ? (
                        <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Meeting>('DELETE', `/accreditation/audits/recommendations/${a.id}`, { ifMatch: a.version }))}>
                          Remove
                        </Button>
                      ) : null}
                      {d.canManage && !draft ? (
                        <Button variant="secondary" onClick={() => setProgress(a)}>
                          Compliance
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {d.canManage && draft ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add a recommendation
          </Button>
        ) : null}
      </section>
      {draft && (d.canApprove || d.canManage) ? (
        <div className="flex gap-2">
          {d.canApprove ? (
            <Button busy={busy} onClick={() => run(() => api<Meeting>('POST', `/accreditation/audits/${id}/approve`, { ifMatch: d.version }))}>
              Approve the report
            </Button>
          ) : null}
          {d.canManage ? (
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                run(async () => {
                  await api('DELETE', `/accreditation/audits/${id}`, { ifMatch: d.version });
                  router.push('/academic-audits');
                })
              }
            >
              Delete the draft
            </Button>
          ) : null}
        </div>
      ) : null}
      <ActionDialog
        open={adding}
        onClose={() => setAdding(false)}
        onSave={(v) => api<Meeting>('POST', `/accreditation/audits/${id}/recommendations`, { body: v }).then((next) => (r.setData(next), setAdding(false)))}
      />
      <ProgressDialog
        action={progress}
        onClose={() => setProgress(null)}
        onSave={(a, v) => api<Meeting>('PATCH', `/accreditation/audits/recommendations/${a.id}`, { body: v, ifMatch: a.version }).then((next) => (r.setData(next), setProgress(null)))}
      />
    </div>
  );
}

function MeetingText({ m }: { m: Meeting }) {
  return (
    <section aria-label="Audit report" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      {(
        [
          ['Auditors', m.auditors],
          ['What was audited', m.scope],
          ['Findings', m.findings],
        ] as const
      ).map(([label, text]) => (
        <div key={label}>
          <h3 className="font-medium">{label}</h3>
          <p className="whitespace-pre-line text-muted">{text || '—'}</p>
        </div>
      ))}
    </section>
  );
}

function MeetingForm({ m, busy, onSave }: { m: Meeting; busy: boolean; onSave: (v: Partial<Meeting>) => void }) {
  const [v, setV] = useState({ auditDate: m.auditDate, auditors: m.auditors, scope: m.scope, findings: m.findings });
  return (
    <form
      aria-label="Audit report"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v);
      }}
      className="max-w-3xl space-y-3 rounded-lg border border-line bg-white p-4"
    >
      <div className="grid grid-cols-3 gap-3">
        <Field label="Date" required>
          {(id) => <Input id={id} type="date" required value={v.auditDate} onChange={(e) => setV({ ...v, auditDate: e.target.value })} />}
        </Field>
        <div className="col-span-2">
          <Field label="Auditors" required>
            {(id) => <Input id={id} required minLength={2} maxLength={2000} value={v.auditors} onChange={(e) => setV({ ...v, auditors: e.target.value })} />}
          </Field>
        </div>
      </div>
      <Field label="What was audited">{(id) => <Textarea id={id} rows={3} maxLength={10000} value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} />}</Field>
      <Field label="Findings" hint="Needed before the report can be approved.">
        {(id) => <Textarea id={id} rows={8} maxLength={50000} value={v.findings} onChange={(e) => setV({ ...v, findings: e.target.value })} />}
      </Field>
      <Button type="submit" busy={busy}>
        Save
      </Button>
    </form>
  );
}

function ActionDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (v: { recommendation: string; responsible: string; dueOn: string | null }) => Promise<unknown> }) {
  const [v, setV] = useState({ description: '', responsible: '', dueOn: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [was, setWas] = useState(open);
  if (open !== was) {
    setWas(open);
    if (open) {
      setV({ description: '', responsible: '', dueOn: '' });
      setError(null);
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave({ recommendation: v.description.trim(), responsible: v.responsible.trim(), dueOn: v.dueOn || null });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Add a recommendation" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Recommendation" required>
          {(id) => <Textarea id={id} rows={3} required minLength={3} maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Responsible" required>
            {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.responsible} onChange={(e) => setV({ ...v, responsible: e.target.value })} />}
          </Field>
          <Field label="Due by">{(id) => <Input id={id} type="date" value={v.dueOn} onChange={(e) => setV({ ...v, dueOn: e.target.value })} />}</Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ProgressDialog({
  action,
  onClose,
  onSave,
}: {
  action: Action | null;
  onClose: () => void;
  onSave: (a: Action, v: { status: Action['status']; compliance: string | null }) => Promise<unknown>;
}) {
  const [v, setV] = useState<{ status: Action['status']; actionTaken: string }>({ status: 'open', actionTaken: '' });
  const [last, setLast] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (action !== last) {
    setLast(action);
    setError(null);
    if (action) setV({ status: action.status, actionTaken: action.compliance ?? '' });
  }
  const closing = v.status === 'complied' || v.status === 'dropped';
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!action) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(action, { status: v.status, compliance: v.actionTaken.trim() || null });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={action !== null} title={action ? `Compliance with recommendation ${action.seq}` : 'Compliance'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {action ? <p className="text-sm text-muted">{action.recommendation}</p> : null}
        <Field label="Status" required>
          {(id) => (
            <Select id={id} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as Action['status'] })}>
              {Object.entries(STATUS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={v.status === 'dropped' ? 'Why it was dropped' : 'What was done'} required={closing}>
          {(id) => (
            <Textarea id={id} rows={3} required={closing} minLength={3} maxLength={5000} value={v.actionTaken} onChange={(e) => setV({ ...v, actionTaken: e.target.value })} />
          )}
        </Field>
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
