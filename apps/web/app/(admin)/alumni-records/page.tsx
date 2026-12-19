'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Alumnus, OCCUPATION } from '@/components/alumni';
import { Alert, Badge, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AlumniRecordsPage() {
  const { can } = useSession();
  const [f, setF] = useState({ q: '', graduationYear: '', occupation: '' });
  const list = useResource<{ data: Alumnus[] }>(
    `/alumni${query({ q: f.q.trim() || undefined, graduationYear: f.graduationYear || undefined, occupation: f.occupation || undefined })}`,
  );
  return (
    <div>
      <PageHeader
        title="Alumni"
        description="Graduates of the college. Alumni keep their own details up to date from the alumni portal, and decide for themselves whether they may be contacted."
        actions={
          can('alu.alumni.manage') ? (
            <Link href="/graduates" className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-white">
              Convert graduates
            </Link>
          ) : null
        }
      />
      <div className="mb-4 grid max-w-3xl grid-cols-3 gap-3">
        <Field label="Search">
          {(id) => <Input id={id} value={f.q} placeholder="Name, enrolment no., organisation, city" onChange={(e) => setF({ ...f, q: e.target.value })} />}
        </Field>
        <Field label="Graduation year">
          {(id) => <Input id={id} type="number" min={1950} max={2200} value={f.graduationYear} onChange={(e) => setF({ ...f, graduationYear: e.target.value })} />}
        </Field>
        <Field label="Doing now">
          {(id) => (
            <Select id={id} value={f.occupation} onChange={(e) => setF({ ...f, occupation: e.target.value })}>
              <option value="">Any</option>
              {Object.entries(OCCUPATION).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No alumni to show">Graduates appear here once their completed enrolments are converted.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Programme</th>
                <th className="px-4 py-2">Year</th>
                <th className="px-4 py-2">Doing now</th>
                <th className="px-4 py-2">Contact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((a) => (
                <tr key={a.id} aria-label={a.name}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/alumni-records/${a.id}`}>
                      {a.name}
                    </Link>
                    <p className="text-muted">{a.enrolmentNo}</p>
                  </td>
                  <td className="px-4 py-2">
                    {a.programmeLabel}
                    <p className="text-muted">{a.batchCode}</p>
                  </td>
                  <td className="px-4 py-2">{a.graduationYear}</td>
                  <td className="px-4 py-2">
                    {a.occupation ? OCCUPATION[a.occupation] : '—'}
                    <p className="text-muted">{[a.designation, a.organisation, a.city].filter(Boolean).join(', ')}</p>
                  </td>
                  <td className="px-4 py-2">
                    {a.contactConsent ? <Badge tone="good">May be contacted</Badge> : <Badge>No contact</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
