'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CATEGORY, EMPLOYMENT } from '@/components/hr';
import { ImportButton } from '@/components/imports';
import { useInstitutionChoice } from '@/components/library';
import { type Staff, StaffDialog } from '@/components/staff-dialog';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function StaffPage() {
  const { can } = useSession();
  const router = useRouter();
  const [f, setF] = useState({ category: '', status: 'active', q: '' });
  const [creating, setCreating] = useState(false);
  const choice = useInstitutionChoice();
  const manage = can('hrm.staff.manage');
  const list = useResource<{ data: Staff[] }>(`/staff${query({ institutionId: choice.institutionId || undefined, category: f.category || undefined, status: f.status || undefined, q: f.q.trim().length >= 2 ? f.q.trim() : undefined })}`);
  return (
    <div>
      <PageHeader
        title="Staff"
        description="Teaching and non-teaching staff: their profiles, qualifications, research, programmes and leave."
        actions={
          manage ? (
            <div className="flex items-center gap-2">
              {choice.institutionId ? (
                <a className="rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-navy hover:bg-surface" href={`/api/v1/staff-identity-cards?institutionId=${choice.institutionId}`} download>
                  Print identity cards
                </a>
              ) : null}
              {choice.institutionId ? (
                <ImportButton template="EM-v1" context={{ institutionId: choice.institutionId }} title="Import staff from Excel" onDone={list.reload} />
              ) : null}
              <Button onClick={() => setCreating(true)}>New staff profile</Button>
            </div>
          ) : null
        }
      />
      {choice.picker}
      <div className="mb-4 grid max-w-2xl grid-cols-3 gap-3">
        <Field label="Category">
          {(id) => (
            <Select id={id} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              <option value="">All</option>
              <option value="teaching">Teaching</option>
              <option value="non_teaching">Non-teaching</option>
            </Select>
          )}
        </Field>
        <Field label="Status">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="active">Working</option>
              <option value="relieved">Relieved</option>
              <option value="">All</option>
            </Select>
          )}
        </Field>
        <Field label="Search" hint="Name, code or email">
          {(id) => <Input id={id} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No staff to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Designation</th>
                <th className="px-4 py-2">Department</th>
                <th className="px-4 py-2">Employment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((s) => (
                <tr key={s.id} aria-label={s.name}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/staff/${s.id}`}>
                      {s.name}
                    </Link>
                    <p className="text-muted">
                      {s.employeeCode} · {s.email}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {s.designation}
                    <p className="text-muted">{CATEGORY[s.category]}</p>
                  </td>
                  <td className="px-4 py-2">{s.departmentName ?? '—'}</td>
                  <td className="px-4 py-2">
                    {EMPLOYMENT[s.employment]} {s.status === 'relieved' ? <Badge>Relieved</Badge> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <StaffDialog existing={null} open={creating} onClose={() => setCreating(false)} onDone={(s) => router.push(`/staff/${s.id}`)} />
    </div>
  );
}
