'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, subjectTypes, useResource } from '@/components/academics';
import { PrerequisitesPanel } from '@/components/electives';
import { Alert, Button, Dialog, Field, Input, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Topic {
  id: string;
  version: number;
  seqNo: number;
  title: string;
  plannedHours: number | null;
}
interface Unit extends Topic {
  topics: Topic[];
}
interface Syllabus {
  subject: { id: string; code: string; name: string; subjectType: string; credits: number };
  units: Unit[];
}

const typeLabel = new Map(subjectTypes.map((t) => [t.value, t.label]));

/** A subject's syllabus: numbered units, each with numbered topics and planned teaching hours. */
export default function SubjectSyllabusPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const s = useResource<Syllabus>(`/subjects/${id}/syllabus`);
  const [dialog, setDialog] = useState<{ kind: 'unit' } | { kind: 'topic'; unit: Unit } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (s.error) return <Alert>{s.error.status === 404 ? 'This subject does not exist or is outside your access.' : errorText(s.error)}</Alert>;
  if (!s.data) return <p className="text-sm text-muted">Loading…</p>;
  const { subject, units } = s.data;
  const canEdit = can('acad.subject.manage');
  const hours = units.reduce((t, u) => t + (u.plannedHours ?? 0), 0);

  const remove = async (path: string, version: number) => {
    setError(null);
    try {
      await api('DELETE', path, { ifMatch: version });
      s.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const nextSeq = (rows: { seqNo: number }[]) => rows.reduce((m, r) => Math.max(m, r.seqNo), 0) + 1;

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/subjects" className="text-brand hover:underline">
          Subjects
        </Link>
      </p>
      <PageHeader
        title={`${subject.code} · ${subject.name}`}
        description={`${typeLabel.get(subject.subjectType) ?? subject.subjectType} · ${subject.credits} credits · ${units.length} units · ${hours} planned hours`}
        actions={canEdit ? <Button onClick={() => setDialog({ kind: 'unit' })}>Add unit</Button> : null}
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      <PrerequisitesPanel subjectId={id} canEdit={canEdit} />
      {units.length === 0 ? <p className="text-sm text-muted">No units yet. Add the units of the syllabus in order.</p> : null}
      <div className="space-y-4">
        {units.map((u) => (
          <section key={u.id} aria-label={`Unit ${u.seqNo}`} className="rounded-lg border border-line bg-white">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h2 className="font-semibold text-navy">
                Unit {u.seqNo}: {u.title}
              </h2>
              <div className="flex items-center gap-2 text-sm text-muted">
                {u.plannedHours !== null ? <span>{u.plannedHours} h</span> : null}
                {canEdit ? (
                  <>
                    <Button variant="secondary" onClick={() => setDialog({ kind: 'topic', unit: u })}>
                      Add topic
                    </Button>
                    <Button variant="ghost" aria-label={`Delete unit ${u.seqNo}`} onClick={() => void remove(`/syllabus-units/${u.id}`, u.version)}>
                      Delete
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
            {u.topics.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted">No topics yet.</p>
            ) : (
              <ol className="divide-y divide-line text-sm">
                {u.topics.map((t) => (
                  <li key={t.id} className="flex items-center justify-between px-4 py-2">
                    <span>
                      {u.seqNo}.{t.seqNo} {t.title}
                      {t.plannedHours !== null ? <span className="ml-2 text-muted">{t.plannedHours} h</span> : null}
                    </span>
                    {canEdit ? (
                      <Button variant="ghost" aria-label={`Delete topic ${u.seqNo}.${t.seqNo}`} onClick={() => void remove(`/topics/${t.id}`, t.version)}>
                        Delete
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        ))}
      </div>
      <NumberedItemDialog
        open={dialog !== null}
        title={dialog?.kind === 'topic' ? `Add a topic to unit ${dialog.unit.seqNo}` : 'Add a unit'}
        nextSeq={dialog?.kind === 'topic' ? nextSeq(dialog.unit.topics) : nextSeq(units)}
        onClose={() => setDialog(null)}
        save={(body) => post(dialog?.kind === 'topic' ? `/syllabus-units/${dialog.unit.id}/topics` : `/subjects/${id}/units`, body)}
        onSaved={() => {
          setDialog(null);
          s.reload();
        }}
      />
    </div>
  );
}

function NumberedItemDialog({
  open,
  title,
  nextSeq,
  onClose,
  save,
  onSaved,
}: {
  open: boolean;
  title: string;
  nextSeq: number;
  onClose: () => void;
  save: (body: { seqNo: number; title: string; plannedHours: number | null }) => Promise<unknown>;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({ seqNo: '', title: '', hours: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setForm({ seqNo: String(nextSeq), title: '', hours: '' });
      setError(null);
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save({ seqNo: Number(form.seqNo), title: form.title, plannedHours: form.hours === '' ? null : Number(form.hours) });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Number" required>
          {(fid) => <Input id={fid} type="number" min={1} required value={form.seqNo} onChange={(e) => setForm({ ...form, seqNo: e.target.value })} />}
        </Field>
        <Field label="Title" required>
          {(fid) => <Input id={fid} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <Field label="Planned hours">
          {(fid) => <Input id={fid} type="number" min={0} step="0.5" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} />}
        </Field>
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
