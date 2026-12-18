'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceStatus, hoursLabel, StatusBadge } from '@/components/grievances';
import { useEnrolment } from '@/components/portal';
import { Alert, Button, Field, Input, Select, Textarea } from '@/components/ui';
import { post } from '@/lib/api';

interface Mine {
  id: string;
  ref: string;
  subject: string;
  categoryName: string;
  status: GrievanceStatus;
  confidential: boolean;
  createdAt: string;
  updatedAt: string;
}

interface Category {
  id: string;
  name: string;
  description: string;
  slaHours: number;
  allowConfidential: boolean;
}

export default function PortalGrievances() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/grievances`;
  const r = useResource<{ data: Mine[] }>(base);
  const [raising, setRaising] = useState(false);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold text-navy">Grievances</h1>
        {!raising ? <Button onClick={() => setRaising(true)}>Raise a grievance</Button> : null}
      </div>
      <p className="text-sm text-muted">
        Tell the college about a problem. You can follow what is done about it here, and you can ask for your name to be kept confidential.
      </p>
      {raising ? <RaiseForm base={base} onCancel={() => setRaising(false)} /> : null}
      {!r.data.data.length ? (
        <p className="text-sm text-muted">You have not raised any grievances.</p>
      ) : (
        <ul aria-label="My grievances" className="divide-y divide-line rounded-lg border border-line bg-white">
          {r.data.data.map((g) => (
            <li key={g.id} aria-label={g.subject}>
              <Link href={`/portal/grievances/${g.id}`} className="block p-4 hover:bg-surface">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-brand">{g.subject}</p>
                    <p className="text-sm text-muted">
                      {g.ref} · {g.categoryName}
                      {g.confidential ? ' · confidential' : ''}
                    </p>
                    <p className="text-sm">Raised {when(g.createdAt)}</p>
                  </div>
                  <StatusBadge status={g.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RaiseForm({ base, onCancel }: { base: string; onCancel: () => void }) {
  const router = useRouter();
  const cats = useResource<{ data: Category[] }>(`${base}/categories`);
  const [v, setV] = useState({ categoryId: '', subject: '', description: '', confidential: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cat = cats.data?.data.find((c) => c.id === v.categoryId);
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const g = await post<{ id: string }>(base, { ...v, confidential: !!cat?.allowConfidential && v.confidential });
      router.push(`/portal/grievances/${g.id}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  if (cats.data && !cats.data.data.length) {
    return <Alert tone="info">Your college has not set up grievance categories yet. Please contact the college office.</Alert>;
  }
  return (
    <form onSubmit={submit} aria-label="Raise a grievance" className="space-y-4 rounded-lg border border-line bg-white p-4">
      {error ? <Alert>{error}</Alert> : null}
      <Field label="Category" required hint={cat ? `${cat.description ? `${cat.description}. ` : ''}A decision is due within ${hoursLabel(cat.slaHours)}.` : undefined}>
        {(id, d) => (
          <Select id={id} aria-describedby={d} required value={v.categoryId} onChange={(e) => setV({ ...v, categoryId: e.target.value })}>
            <option value="">Select…</option>
            {cats.data?.data.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Subject" required>
        {(id) => <Input id={id} required minLength={3} maxLength={200} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />}
      </Field>
      <Field label="What happened" required hint="At least 10 characters. Include dates, places and what you would like done.">
        {(id, d) => (
          <Textarea id={id} aria-describedby={d} required minLength={10} maxLength={5000} rows={5} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        )}
      </Field>
      {cat?.allowConfidential ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={v.confidential} onChange={(e) => setV({ ...v, confidential: e.target.checked })} />
          <span>
            Keep my name confidential. Staff handling it will not see who raised it; only senior staff can reveal it, and every reveal is recorded.
          </span>
        </label>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          Submit
        </Button>
      </div>
    </form>
  );
}
