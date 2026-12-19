'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type FbForm, KIND_LABELS } from '@/components/feedback';
import { ImportButton } from '@/components/imports';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function FeedbackFormsPage() {
  const { can } = useSession();
  const router = useRouter();
  const forms = useResource<{ data: FbForm[] }>('/feedback/forms');
  const [creating, setCreating] = useState(false);
  const choice = useInstitutionChoice();
  const manage = can('fbk.form.manage');
  return (
    <div>
      <PageHeader
        title="Feedback forms"
        description="Questions students answer about lectures, subjects, teachers and the college. A published form is locked; changing it starts a new version, and feedback already sent keeps its version."
        actions={
          manage ? (
            <div className="flex items-center gap-2">
              {choice.institutionId ? (
                <ImportButton template="FB-v1" context={{ institutionId: choice.institutionId }} title="Import feedback questions from Excel" onDone={forms.reload} />
              ) : null}
              <Button onClick={() => setCreating(true)}>New form</Button>
            </div>
          ) : null
        }
      />
      {manage ? choice.picker : null}
      {forms.error ? (
        <Alert>{errorText(forms.error)}</Alert>
      ) : !forms.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !forms.data.data.length ? (
        <EmptyState title="No feedback forms yet">Start with the standard lecture form, then choose it in feedback settings so it opens after every lecture.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Form</th>
                <th className="px-4 py-2 font-medium">Kind</th>
                <th className="px-4 py-2 font-medium">Institution</th>
                <th className="px-4 py-2 font-medium">Published</th>
                <th className="px-4 py-2 font-medium">Results shown from</th>
              </tr>
            </thead>
            <tbody>
              {forms.data.data.map((f) => (
                <tr key={f.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <Link href={`/feedback-forms/${f.id}`} className="font-medium text-brand hover:underline">
                      {f.name}
                    </Link>
                    <span className="block text-muted">
                      {f.code}
                      {f.confidential ? ' · confidential' : ''}
                    </span>
                  </td>
                  <td className="px-4 py-2">{KIND_LABELS[f.kind]}</td>
                  <td className="px-4 py-2">{f.institutionName}</td>
                  <td className="px-4 py-2">{f.publishedVersion ? `Version ${f.publishedVersion}` : <Badge tone="warn">Not yet</Badge>}</td>
                  <td className="px-4 py-2">
                    {f.minResponses} answers and {f.minSharePct}% of the class
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewFormDialog open={creating} onClose={() => setCreating(false)} onDone={(f) => router.push(`/feedback-forms/${f.id}`)} />
    </div>
  );
}

function NewFormDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (f: FbForm) => void }) {
  const institutions = useResource<Page<{ id: string; name: string }>>(open ? '/institutions?limit=200' : null);
  const [v, setV] = useState({ institutionId: '', code: '', name: '', kind: 'lecture', confidential: true, minResponses: '5', minSharePct: '30', template: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof v>) => setV((o) => ({ ...o, ...patch }));
  const insts = institutions.data?.data ?? [];
  const institutionId = v.institutionId || (insts.length === 1 ? insts[0].id : '');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(
        await post<FbForm>('/feedback/forms', {
          institutionId,
          code: v.code,
          name: v.name,
          kind: v.kind,
          confidential: v.confidential,
          minResponses: Number(v.minResponses),
          minSharePct: Number(v.minSharePct),
          template: v.kind === 'lecture' && v.template ? 'lecture-default' : undefined,
        }),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New feedback form" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Institution" required>
          {(id) => (
            <Select id={id} required value={institutionId} onChange={(e) => set({ institutionId: e.target.value })}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Code" required>
            {(id) => <Input id={id} required pattern="[A-Za-z0-9_\-]{2,20}" value={v.code} onChange={(e) => set({ code: e.target.value })} />}
          </Field>
          <div className="md:col-span-2">
            <Field label="Name" required>
              {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.name} onChange={(e) => set({ name: e.target.value })} />}
            </Field>
          </div>
        </div>
        <Field label="Kind" required>
          {(id) => (
            <Select id={id} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>
              {Object.entries(KIND_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Fewest answers before results show" required>
            {(id) => <Input id={id} type="number" min={1} max={1000} required value={v.minResponses} onChange={(e) => set({ minResponses: e.target.value })} />}
          </Field>
          <Field label="And at least this % of the class" required>
            {(id) => <Input id={id} type="number" min={0} max={100} required value={v.minSharePct} onChange={(e) => set({ minSharePct: e.target.value })} />}
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={v.confidential} onChange={(e) => set({ confidential: e.target.checked })} />
          <span>Confidential: no answer can be traced to the student who gave it.</span>
        </label>
        {v.kind === 'lecture' ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={v.template} onChange={(e) => set({ template: e.target.checked })} />
            <span>Start from the standard lecture form (eight ratings and a comment box)</span>
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
