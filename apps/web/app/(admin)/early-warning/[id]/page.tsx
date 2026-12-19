'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Flag, FlagStatus, interventionKinds, SeverityBadge } from '@/components/early-warning';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Button, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Detail extends Flag {
  interventionList: { id: string; kind: string; happenedOn: string; notes: string; followUpOn: string | null; by: string; createdAt: string }[];
  history: { id: string; ruleName: string; status: Flag['status']; raisedAt: string; closedAt: string | null }[];
}

const today = () => new Date().toLocaleDateString('en-CA');

export default function FlagPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Detail>(`/early-warning/flags/${id}`);
  const [closing, setClosing] = useState(false);
  const f = r.data;
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/early-warning" className="text-brand underline">
          Early warning
        </Link>
      </p>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!f ? (
        r.error ? null : <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <PageHeader
            title={f.studentName}
            description={`${f.enrolmentNo} · ${f.batchCode}${f.mentorName ? ` · mentor ${f.mentorName}` : ' · no mentor assigned'}`}
            actions={f.canAct ? <Button variant="secondary" onClick={() => setClosing(true)}>Close flag</Button> : null}
          />
          <section aria-label="Flag" className="mb-6 rounded-lg border border-line bg-white p-5 text-sm">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-semibold">{f.ruleName}</span>
              <SeverityBadge s={f.severity} />
              <FlagStatus s={f.status} />
            </div>
            <p>{f.detail}</p>
            <p className="mt-1 text-muted">
              Raised {new Date(f.raisedAt).toLocaleString('en-IN')}; last checked {new Date(f.checkedAt).toLocaleString('en-IN')}.
            </p>
            {f.outcome ? (
              <p className="mt-2">
                <span className="font-medium">Outcome:</span> {f.outcome}
                {f.closedBy ? <span className="text-muted"> ({f.closedBy})</span> : null}
              </p>
            ) : null}
          </section>
          <h2 className="mb-2 text-lg font-semibold text-navy">Interventions</h2>
          {f.interventionList.length ? (
            <ul className="mb-6 divide-y divide-line rounded-lg border border-line bg-white text-sm">
              {f.interventionList.map((i) => (
                <li key={i.id} className="px-4 py-3">
                  <p className="font-medium">
                    {interventionKinds.find((k) => k.value === i.kind)?.label} · {i.happenedOn} · {i.by}
                  </p>
                  <p className="whitespace-pre-line">{i.notes}</p>
                  {i.followUpOn ? <p className="text-muted">Follow up on {i.followUpOn}</p> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-6 text-sm text-muted">None recorded yet.</p>
          )}
          {f.canAct ? <InterventionForm flagId={f.id} onDone={() => r.reload()} /> : null}
          {f.history.length ? (
            <section aria-label="Earlier flags" className="mt-6">
              <h2 className="mb-2 text-lg font-semibold text-navy">Other flags for this student</h2>
              <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
                {f.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-2 px-4 py-2">
                    <Link href={`/early-warning/${h.id}`} className="text-brand underline">
                      {h.ruleName}
                    </Link>
                    <FlagStatus s={h.status} />
                    <span className="text-muted">{new Date(h.raisedAt).toLocaleDateString('en-IN')}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <FormDialog
            open={closing}
            title="Close this flag"
            intro={<p className="text-sm text-muted">Record what happened. A closed flag stays on the student’s record of support; if the rule still matches, the next check raises a new flag.</p>}
            fields={[{ name: 'outcome', label: 'Outcome', required: true }]}
            submit={(v) => api('POST', `/early-warning/flags/${f.id}/close`, { ifMatch: f.version, body: { outcome: v.outcome.trim() } })}
            onClose={() => setClosing(false)}
            onDone={() => {
              setClosing(false);
              r.reload();
            }}
          />
        </>
      )}
    </div>
  );
}

function InterventionForm({ flagId, onDone }: { flagId: string; onDone: () => void }) {
  const [v, setV] = useState({ kind: 'meeting', happenedOn: today(), notes: '', followUpOn: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/early-warning/flags/${flagId}/interventions`, {
        body: { kind: v.kind, happenedOn: v.happenedOn, notes: v.notes.trim(), followUpOn: v.followUpOn || null },
      });
      setV({ kind: 'meeting', happenedOn: today(), notes: '', followUpOn: '' });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Record an intervention" className="space-y-3 rounded-lg border border-line bg-white p-5">
      <h3 className="font-semibold text-navy">Record an intervention</h3>
      {error ? <Alert>{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="What" required>
          {(id) => (
            <Select id={id} required value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
              {interventionKinds.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="On" required>
          {(id) => <Input id={id} type="date" required max={today()} value={v.happenedOn} onChange={(e) => setV({ ...v, happenedOn: e.target.value })} />}
        </Field>
        <Field label="Follow up on">
          {(id) => <Input id={id} type="date" min={v.happenedOn} value={v.followUpOn} onChange={(e) => setV({ ...v, followUpOn: e.target.value })} />}
        </Field>
      </div>
      <Field label="Notes" required>
        {(id) => <Textarea id={id} required minLength={3} maxLength={4000} rows={3} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}
      </Field>
      <Button type="submit" busy={busy}>
        Save
      </Button>
    </form>
  );
}
