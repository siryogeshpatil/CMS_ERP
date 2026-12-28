'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import {
  type Answers, cleanQuestions, type FbForm, type FbQuestion, FeedbackFields, KIND_LABELS, QuestionsEditor, TYPE_LABELS, VersionBadge,
} from '@/components/feedback';
import { Alert, Button, Dialog, Field, Input, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';

export default function FeedbackFormPage() {
  const { id } = useParams<{ id: string }>();
  const form = useResource<FbForm>(`/feedback/forms/${id}`);
  const [draft, setDraft] = useState<{ versionId: string; questions: FbQuestion[] } | null>(null);
  const [preview, setPreview] = useState(false);
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (form.error) return <Alert>{errorText(form.error)}</Alert>;
  if (!form.data) return <p className="text-sm text-muted">Loading…</p>;
  const f = form.data;
  const versions = f.versions ?? [];
  const dv = versions.find((v) => v.status === 'draft');
  const pv = versions.find((v) => v.status === 'published');
  // The editor holds its own copy of the draft until it is saved.
  if (dv && draft?.versionId !== dv.id) setDraft({ versionId: dv.id, questions: dv.questions });
  const questions = dv && draft ? draft.questions : [];
  const dirty = !!dv && JSON.stringify(cleanQuestions(questions)) !== JSON.stringify(dv.questions);

  const run = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      form.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const saveDraft = () => api('PATCH', `/feedback/versions/${dv!.id}`, { body: { questions: cleanQuestions(questions) }, ifMatch: dv!.version });

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/feedback-forms" className="text-brand hover:underline">
          Feedback forms
        </Link>
      </p>
      <PageHeader
        title={f.name}
        description={`${f.code} · ${KIND_LABELS[f.kind]} · ${f.institutionName}`}
        actions={
          f.canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Settings
              </Button>
              {!dv ? (
                <Button busy={busy === 'new'} onClick={() => run('new', () => post(`/feedback/forms/${id}/versions`))}>
                  Change the form
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      <section aria-label="About this form" className="mb-6 rounded-lg border border-line bg-white p-4 text-sm">
        <p>
          {f.confidential ? 'Confidential: no answer can be traced to the student who gave it.' : 'Not confidential: answers are kept with the student’s enrolment.'}
        </p>
        <p>
          Results show once at least {f.minResponses} students and {f.minSharePct}% of those asked have answered.
        </p>
      </section>

      {dv && f.canManage ? (
        <section aria-labelledby="draft" className="mb-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 id="draft" className="text-lg font-semibold">
              Version {dv.versionNo} <VersionBadge status="draft" />
            </h2>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setPreview((p) => !p)}>
                {preview ? 'Back to editing' : 'Preview'}
              </Button>
              <Button variant="secondary" disabled={!dirty} busy={busy === 'save'} onClick={() => run('save', saveDraft, 'Saved.')}>
                Save
              </Button>
              <Button
                busy={busy === 'publish'}
                onClick={() =>
                  run(
                    'publish',
                    async () => {
                      let version = dv.version;
                      if (dirty) version = ((await saveDraft()) as FbForm).versions!.find((v) => v.id === dv.id)!.version;
                      await api('POST', `/feedback/versions/${dv.id}/publish`, { body: {}, ifMatch: version });
                    },
                    `Version ${dv.versionNo} is published.`,
                  )
                }
              >
                Publish
              </Button>
            </div>
          </div>
          {preview ? (
            <FeedbackFields questions={cleanQuestions(questions)} value={previewAnswers} onChange={setPreviewAnswers} />
          ) : (
            <QuestionsEditor value={questions} onChange={(q) => setDraft({ versionId: dv.id, questions: q })} />
          )}
        </section>
      ) : null}

      {pv ? (
        <section aria-labelledby="published" className="mb-6">
          <h2 id="published" className="mb-2 text-lg font-semibold">
            Version {pv.versionNo} <VersionBadge status="published" />
          </h2>
          <p className="mb-2 text-sm text-muted">
            Published {when(pv.publishedAt)}
            {pv.publishedBy ? ` by ${pv.publishedBy}` : ''} · sent {pv.sent} time{pv.sent === 1 ? '' : 's'}
          </p>
          <ol className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {pv.questions.map((q) => (
              <li key={q.code} className="flex justify-between gap-3 px-4 py-2">
                <span>
                  <span className="text-muted">{q.code}</span> {q.text}
                </span>
                <span className="shrink-0 text-muted">
                  {TYPE_LABELS[q.type]}
                  {q.mandatory ? '' : ' · optional'}
                  {q.showIf ? ` · only if ${q.showIf.code} is ${q.showIf.answers.map((x) => (x === 'yes' ? 'Yes' : x === 'no' ? 'No' : String(x))).join(' or ')}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section aria-labelledby="history">
        <h2 id="history" className="mb-2 text-lg font-semibold">
          Versions
        </h2>
        <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
          {versions.map((v) => (
            <li key={v.id} className="flex justify-between gap-3 px-4 py-2">
              <span>
                Version {v.versionNo} · {v.questions.length} question{v.questions.length === 1 ? '' : 's'}
              </span>
              <VersionBadge status={v.status} />
            </li>
          ))}
        </ul>
      </section>
      <SettingsDialog form={f} open={editing} onClose={() => setEditing(false)} onDone={() => { setEditing(false); form.reload(); }} />
    </div>
  );
}

function SettingsDialog({ form, open, onClose, onDone }: { form: FbForm; open: boolean; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ name: '', confidential: true, minResponses: '', minSharePct: '' });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV({ name: form.name, confidential: form.confidential, minResponses: String(form.minResponses), minSharePct: String(form.minSharePct) });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/feedback/forms/${form.id}`, {
        body: { name: v.name, confidential: v.confidential, minResponses: Number(v.minResponses), minSharePct: Number(v.minSharePct) },
        ifMatch: form.version,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Form settings" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Fewest answers before results show" required>
            {(id) => <Input id={id} type="number" min={1} max={1000} required value={v.minResponses} onChange={(e) => setV({ ...v, minResponses: e.target.value })} />}
          </Field>
          <Field label="And at least this % of the class" required>
            {(id) => <Input id={id} type="number" min={0} max={100} required value={v.minSharePct} onChange={(e) => setV({ ...v, minSharePct: e.target.value })} />}
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={v.confidential} onChange={(e) => setV({ ...v, confidential: e.target.checked })} />
          <span>Confidential: no answer can be traced to the student who gave it.</span>
        </label>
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
