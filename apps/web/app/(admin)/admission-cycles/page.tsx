'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CycleBadge } from '@/components/admissions';
import { usePublishedVersions } from '@/components/students';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Cycle {
  id: string;
  code: string;
  name: string;
  programmeVersionId: string;
  opensOn: string;
  closesOn: string;
  acceptsPublic: boolean;
  status: string;
}

export default function AdmissionCyclesPage() {
  const { can } = useSession();
  const router = useRouter();
  const list = useResource<Page<Cycle>>('/admission-cycles?limit=200');
  const versions = usePublishedVersions();
  const [creating, setCreating] = useState(false);
  const label = new Map((versions ?? []).map((v) => [v.id, v.label]));

  return (
    <div>
      <PageHeader
        title="Admission cycles"
        description="One cycle per programme and intake: who can apply, how merit is worked out, and how many seats each category has."
        actions={can('adm.cycle.manage') ? <Button onClick={() => setCreating(true)}>New cycle</Button> : null}
      />
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && list.data.data.length === 0 ? <EmptyState title="No admission cycles yet">Create one for a published programme version.</EmptyState> : null}
      {list.data && list.data.data.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Cycle</th>
                <th className="px-4 py-2 font-medium">Programme</th>
                <th className="px-4 py-2 font-medium">Applications</th>
                <th className="px-4 py-2 font-medium">Public form</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((c) => (
                <tr key={c.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <Link href={`/admission-cycles/${c.id}`} className="font-medium text-brand hover:underline">
                      {c.name}
                    </Link>
                    <div className="font-mono text-xs text-muted">{c.code}</div>
                  </td>
                  <td className="px-4 py-2">{label.get(c.programmeVersionId) ?? '—'}</td>
                  <td className="px-4 py-2">
                    {c.opensOn} to {c.closesOn}
                  </td>
                  <td className="px-4 py-2">{c.acceptsPublic ? 'Yes' : 'No'}</td>
                  <td className="px-4 py-2">
                    <CycleBadge status={c.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <NewCycleDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => router.push(`/admission-cycles/${id}`)} />
    </div>
  );
}

function NewCycleDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const versions = usePublishedVersions(open);
  const blank = { pv: '', batch: '', code: '', name: '', opensOn: '', closesOn: '', acceptsPublic: false, noticeVersion: '', rules: '' };
  const [form, setForm] = useState(blank);
  const [batches, setBatches] = useState<{ id: string; code: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setForm(blank);
      setError(null);
    }
  }
  useEffect(() => {
    if (!open) return;
    get<object>('/admission-cycles/template')
      .then(({ _etag, ...t }) => setForm((f) => ({ ...f, rules: JSON.stringify(t, null, 2) })))
      .catch((e) => setError(errorText(e)));
  }, [open]);
  useEffect(() => {
    setBatches([]);
    if (!form.pv) return;
    get<Page<{ id: string; code: string; name: string }>>(`/batches?programmeVersionId=${form.pv}&status=active&limit=200`)
      .then((r) => setBatches(r.data))
      .catch(() => setBatches([]));
  }, [form.pv]);
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let rules: unknown;
    try {
      rules = JSON.parse(form.rules);
    } catch {
      setError('The rules are not valid JSON.');
      return;
    }
    setBusy(true);
    try {
      const c = await post<{ id: string }>('/admission-cycles', {
        programmeVersionId: form.pv, batchId: form.batch || null, code: form.code.trim(), name: form.name.trim(),
        opensOn: form.opensOn, closesOn: form.closesOn, acceptsPublic: form.acceptsPublic, noticeVersion: form.noticeVersion.trim(), rules,
      });
      onCreated(c.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title="New admission cycle" onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Programme" required>
            {(fid) => (
              <Select id={fid} required value={form.pv} onChange={(e) => setForm({ ...form, pv: e.target.value, batch: '' })}>
                <option value="">{versions === null ? 'Loading…' : 'Select a published programme version…'}</option>
                {versions?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Batch to enrol into" hint="Can be chosen later">
            {(fid) => (
              <Select id={fid} value={form.batch} onChange={set('batch')} disabled={!form.pv}>
                <option value="">Not yet</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Code" required hint="e.g. BCOM-2026">
            {(fid) => <Input id={fid} required value={form.code} onChange={set('code')} />}
          </Field>
          <Field label="Name" required>
            {(fid) => <Input id={fid} required value={form.name} onChange={set('name')} />}
          </Field>
          <Field label="Applications open" required>
            {(fid) => <Input id={fid} type="date" required value={form.opensOn} onChange={set('opensOn')} />}
          </Field>
          <Field label="Applications close" required>
            {(fid) => <Input id={fid} type="date" required value={form.closesOn} onChange={set('closesOn')} />}
          </Field>
          <Field label="Privacy notice version" required hint="The notice applicants are shown">
            {(fid) => <Input id={fid} required value={form.noticeVersion} onChange={set('noticeVersion')} />}
          </Field>
          <label className="mt-7 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.acceptsPublic} onChange={(e) => setForm({ ...form, acceptsPublic: e.target.checked })} />
            Accept applications from the public form
          </label>
        </div>
        <Field label="Rules (JSON)" required hint="Inputs, eligibility minimums with category relaxations, and merit weights adding up to 100">
          {(fid) => <Textarea id={fid} rows={14} spellCheck={false} className="font-mono text-xs" value={form.rules} onChange={set('rules')} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
