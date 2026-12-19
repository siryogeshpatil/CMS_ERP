'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type Cycle, CycleDialog } from '@/components/appraisal-cycle-dialog';
import { APPRAISAL_STATUS, CATEGORY, type Facts, FactsLine, ScoreTable, Status } from '@/components/hr';
import { Alert, Button, Dialog, Field, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Row {
  staffId: string;
  staffName: string;
  employeeCode: string;
  designation: string;
  departmentName: string | null;
  appraisalId: string | null;
  status: string;
  selfTotal: number | null;
  reviewTotal: number | null;
  canReview: boolean;
}
type Detail = Cycle & { maxTotal: number; staff: Row[]; canManage: boolean };
interface Appraisal {
  id: string;
  version: number;
  staffName: string;
  designation: string;
  departmentName: string | null;
  status: string;
  selfScores: Record<string, number>;
  selfNote: string;
  reviewScores: Record<string, number> | null;
  reviewNote: string | null;
  reviewedBy: string | null;
  staffComment: string | null;
  facts: Facts;
  canReview: boolean;
}

export default function AppraisalCyclePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Detail>(`/appraisal-cycles/${id}`);
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const c = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!c) return <p className="text-sm text-muted">Loading…</p>;
  const act = (path: string) => (reason: string) => api('POST', `/appraisal-cycles/${id}/${path}`, { ifMatch: c.version, reason: reason || undefined });
  return (
    <div className="space-y-4">
      <PageHeader
        title={c.title}
        description={`${c.periodFrom} to ${c.periodTo} · ${c.forCategory ? `${CATEGORY[c.forCategory]} staff` : 'All staff'}${c.selfDue ? ` · self-appraisal due ${c.selfDue}` : ''}`}
        actions={
          c.canManage ? (
            <div className="flex flex-wrap gap-2">
              {c.status === 'draft' ? (
                <>
                  <Button variant="secondary" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                  <ConfirmAction label="Open" title="Open the cycle" message="Staff can now appraise themselves. The period and criteria can no longer change." run={act('open')} onDone={r.reload} />
                  <ConfirmAction
                    label="Delete"
                    danger
                    title="Delete this draft cycle"
                    message="The draft is removed."
                    run={(reason) => api('DELETE', `/appraisal-cycles/${id}`, { ifMatch: c.version, reason: reason || undefined })}
                    onDone={() => router.push('/appraisals')}
                  />
                </>
              ) : c.status === 'open' ? (
                <ConfirmAction label="Close" title="Close the cycle" message="Staff can no longer submit. Reviews can still be finished." run={act('close')} onDone={r.reload} />
              ) : (
                <ConfirmAction label="Reopen" title="Reopen the cycle" message="Staff who have not submitted can do so again." run={act('open')} onDone={r.reload} />
              )}
            </div>
          ) : null
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <section aria-label="Criteria" className="rounded-lg border border-line bg-white p-4 text-sm">
        <h2 className="mb-1 font-semibold text-navy">Criteria</h2>
        <p>
          {c.criteria.map((k) => `${k.label} (${k.max})`).join(' · ')} · total {c.maxTotal}
        </p>
      </section>
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-muted">
            <tr>
              <th className="px-4 py-2">Staff</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Self</th>
              <th className="px-4 py-2">Review</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {c.staff.map((s) => (
              <tr key={s.staffId} aria-label={s.staffName}>
                <td className="px-4 py-2">
                  <p className="font-medium">{s.staffName}</p>
                  <p className="text-muted">
                    {s.designation}
                    {s.departmentName ? ` · ${s.departmentName}` : ''}
                  </p>
                </td>
                <td className="px-4 py-2">
                  <Status map={APPRAISAL_STATUS} status={s.status} />
                </td>
                <td className="px-4 py-2">{s.selfTotal ?? '—'}</td>
                <td className="px-4 py-2">{s.reviewTotal ?? '—'}</td>
                <td className="px-4 py-2 text-right">
                  {s.appraisalId ? (
                    <Button variant={s.canReview && s.status === 'submitted' ? 'primary' : 'secondary'} onClick={() => setReviewing(s.appraisalId)}>
                      {s.canReview && s.status === 'submitted' ? 'Review' : 'Open'}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm">
        <Link className="text-brand underline" href="/appraisals">
          All cycles
        </Link>
      </p>
      <CycleDialog existing={c} open={editing} onClose={() => setEditing(false)} onDone={() => { setEditing(false); r.reload(); }} />
      <ReviewDialog
        id={reviewing}
        criteria={c.criteria}
        onClose={() => setReviewing(null)}
        onDone={(name) => {
          setReviewing(null);
          setNotice(`Review saved. ${name} has been told.`);
          r.reload();
        }}
      />
    </div>
  );
}

function ReviewDialog({ id, criteria, onClose, onDone }: { id: string | null; criteria: Cycle['criteria']; onClose: () => void; onDone: (name: string) => void }) {
  const r = useResource<Appraisal>(id ? `/appraisals/${id}` : null);
  const a = r.data && r.data.id === id ? r.data : null;
  const [scores, setScores] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = a ? `${a.id}:${a.version}` : null;
  if (loaded !== last) {
    setLast(loaded);
    setError(null);
    if (a) {
      setScores(Object.fromEntries(Object.entries(a.reviewScores ?? {}).map(([k, v]) => [k, String(v)])));
      setNote(a.reviewNote ?? '');
    }
  }
  const numeric = Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!a) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/appraisals/${a.id}/review`, { body: { scores: numeric, note: note.trim() }, ifMatch: a.version });
      onDone(a.staffName);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!id} title={a ? `Appraisal of ${a.staffName}` : 'Appraisal'} onClose={onClose} wide>
      {error || r.error ? <Alert>{error ?? errorText(r.error)}</Alert> : null}
      {!a ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <form onSubmit={save} className="space-y-4 text-sm">
          <FactsLine f={a.facts} />
          <ScoreTable criteria={criteria} self={a.selfScores} review={a.canReview ? numeric : a.reviewScores} editing="review" onChange={a.canReview ? (k, v) => setScores({ ...scores, [k]: v }) : undefined} />
          {a.selfNote ? (
            <p className="whitespace-pre-line">
              <span className="font-medium">From {a.staffName}:</span> {a.selfNote}
            </p>
          ) : null}
          {a.staffComment ? <p className="text-muted">Their comment on the review: {a.staffComment}</p> : null}
          {a.canReview ? (
            <>
              <Field label="Review" required>
                {(fid) => <Textarea id={fid} rows={3} required minLength={5} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" busy={busy}>
                  Save review
                </Button>
              </div>
            </>
          ) : a.reviewNote ? (
            <p>
              <span className="font-medium">Review by {a.reviewedBy}:</span> {a.reviewNote}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}
