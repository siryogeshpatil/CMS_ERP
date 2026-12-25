'use client';

import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InstitutionPicker, useInstitution, when } from '@/components/privacy';
import { Alert, Badge, Button, Field, Input, PageHeader } from '@/components/ui';
import { api, get, post } from '@/lib/api';

type Category = 'applications' | 'former_students' | 'notifications';
interface Rule {
  id: string;
  version: number;
  category: Category;
  keepMonths: number;
  enabled: boolean;
}
interface Run {
  id: string;
  category: Category;
  keepMonths: number;
  cutoff: string;
  removed: number;
  ranAt: string;
  runBy: string | null;
}
interface Preview {
  cutoff: string;
  count: number;
  examples: { label: string; since: string }[];
}

const CATEGORIES: { key: Category; title: string; what: string; unit: string }[] = [
  {
    key: 'applications',
    title: 'Applications that did not lead to admission',
    what: 'Deletes applications (with their uploaded documents and history) in admission cycles that closed before the period, unless the applicant was enrolled.',
    unit: 'applications',
  },
  {
    key: 'former_students',
    title: 'Contact details of students who left',
    what: 'For students who completed, withdrew or transferred out before the period (not alumni), removes Aadhaar number, ABC ID, mobile, email, guardians’ phone and email, and previous education. Academic, examination and fee records stay.',
    unit: 'students',
  },
  {
    key: 'notifications',
    title: 'Old notifications',
    what: 'Deletes in-app notifications, and the log of emails and SMS sent for them, from before the period.',
    unit: 'notifications',
  },
];

function RuleCard({ institutionId, def, rule, canManage, onChange }: { institutionId: string; def: (typeof CATEGORIES)[number]; rule: Rule | undefined; canManage: boolean; onChange: () => void }) {
  const [months, setMonths] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  useEffect(() => {
    setMonths(rule ? String(rule.keepMonths) : '');
    setEnabled(rule?.enabled ?? false);
    setPreview(null);
    setConfirming(false);
  }, [rule]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const showPreview = () =>
    act(async () => {
      setPreview(await get<Preview>(`/retention/${def.key}/preview?institutionId=${institutionId}&keepMonths=${Number(months)}`));
    });
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    return act(async () => {
      await api('PUT', `/retention/${def.key}`, { body: { institutionId, keepMonths: Number(months), enabled, version: rule?.version } });
      setMsg({ tone: 'success', text: enabled ? 'Saved. It runs every day from now on.' : 'Saved. Nothing is deleted while it is off.' });
      onChange();
    });
  };
  const runNow = () =>
    act(async () => {
      const r = await post<{ removed: number }>(`/retention/${def.key}/run`, { institutionId });
      setConfirming(false);
      setPreview(null);
      setMsg({ tone: 'success', text: `Removed ${r.removed} ${def.unit}.` });
      onChange();
    });
  return (
    <form onSubmit={save} aria-label={def.title} className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-semibold text-navy">{def.title}</h2>
        {rule?.enabled ? <Badge tone="warn">On: keeps {rule.keepMonths} months</Badge> : <Badge>Off</Badge>}
      </div>
      <p className="text-muted">{def.what}</p>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-40">
          <Field label="Keep for (months)" required>
            {(id) => <Input id={id} type="number" min={1} max={600} required disabled={!canManage} value={months} onChange={(e) => { setMonths(e.target.value); setPreview(null); }} />}
          </Field>
        </div>
        <label className="flex items-center gap-2 pb-2">
          <input type="checkbox" disabled={!canManage} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Delete automatically every day
        </label>
        <Button type="button" variant="secondary" disabled={!months || busy} onClick={showPreview}>
          Preview
        </Button>
        {canManage ? (
          <Button type="submit" busy={busy}>
            Save
          </Button>
        ) : null}
      </div>
      {preview ? (
        <div role="status" aria-label="Preview" className="rounded-md bg-surface p-3">
          <p className="font-medium text-navy">
            {preview.count} {def.unit} from before {preview.cutoff} would be removed.
          </p>
          {preview.examples.length ? (
            <ul className="mt-1 list-disc pl-5 text-muted">
              {preview.examples.map((x, i) => (
                <li key={i}>
                  {x.label} ({x.since})
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {canManage && rule?.enabled ? (
        confirming ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3">
            <span>This removes the {def.unit} past {rule.keepMonths} months now and cannot be undone.</span>
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button type="button" busy={busy} onClick={runNow}>
              Delete permanently
            </Button>
          </div>
        ) : (
          <Button type="button" variant="secondary" onClick={() => setConfirming(true)}>
            Run now
          </Button>
        )
      ) : null}
    </form>
  );
}

export default function RetentionPage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const r = useResource<{ rules: Rule[]; runs: Run[]; canManage: boolean }>(institutionId ? `/retention?institutionId=${institutionId}` : null);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Data retention"
        description="The DPDP Act asks colleges to erase personal data once it is no longer needed. Choose how long to keep each kind; nothing is deleted until you turn a rule on. Preview first: what is removed cannot be recovered. The audit log notes what was removed, without the personal data."
      />
      <div className="max-w-md">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {institutionId && r.data ? (
        <>
          {CATEGORIES.map((c) => (
            <RuleCard key={c.key} institutionId={institutionId} def={c} rule={r.data!.rules.find((x) => x.category === c.key)} canManage={r.data!.canManage} onChange={r.reload} />
          ))}
          <section aria-label="Runs" className="rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Runs</h2>
            {!r.data.runs.length ? (
              <p className="p-4 text-sm text-muted">Nothing has been removed yet.</p>
            ) : (
              <table aria-label="Runs" className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">When</th>
                    <th className="px-4 py-2 font-medium">What</th>
                    <th className="px-4 py-2 font-medium">Before</th>
                    <th className="px-4 py-2 font-medium">Removed</th>
                    <th className="px-4 py-2 font-medium">By</th>
                  </tr>
                </thead>
                <tbody>
                  {r.data.runs.map((x) => (
                    <tr key={x.id} className="border-t border-line">
                      <td className="px-4 py-2">{when(x.ranAt)}</td>
                      <td className="px-4 py-2">{CATEGORIES.find((c) => c.key === x.category)?.title}</td>
                      <td className="px-4 py-2">{x.cutoff}</td>
                      <td className="px-4 py-2">{x.removed}</td>
                      <td className="px-4 py-2">{x.runBy ?? 'Daily schedule'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
