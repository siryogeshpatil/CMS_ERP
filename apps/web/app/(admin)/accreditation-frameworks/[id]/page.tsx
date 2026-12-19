'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type FrameworkRow, StatusBadge, type VersionRow } from '@/components/accreditation';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

export default function AccreditationFrameworkPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<FrameworkRow>(`/accreditation/frameworks/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'version' | null>(null);
  const f = r.data;
  const latest: VersionRow | undefined = f?.versions[f.versions.length - 1];
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/accreditation-frameworks" className="text-brand underline">
          Accreditation frameworks
        </Link>
      </p>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!f ? (
        r.error ? null : <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <PageHeader
            title={`${f.code} · ${f.name}`}
            description={`${f.body}; values recorded per ${f.unit}. Used by ${f.institutionName ?? 'every institution of the group'}.`}
            actions={
              f.canManage ? (
                <>
                  <Button variant="secondary" onClick={() => setDialog('edit')}>
                    Edit
                  </Button>
                  <Button onClick={() => setDialog('version')}>New version</Button>
                </>
              ) : null
            }
          />
          {f.description ? <p className="mb-4 whitespace-pre-line text-sm">{f.description}</p> : null}
          <h2 className="mb-2 text-lg font-semibold text-navy">Versions</h2>
          {!f.versions.length ? (
            <EmptyState title="No versions yet">Add the first version of the manual, then its criteria and metrics.</EmptyState>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
              {f.versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
                  <Link href={`/accreditation-versions/${v.id}`} className="font-medium text-brand underline">
                    {v.label}
                  </Link>
                  <StatusBadge status={v.status} />
                  <span className="text-muted">
                    {v.criteria} criteria · {v.metrics} metrics
                    {v.copiedFrom ? ` · copied from ${f.versions.find((x) => x.id === v.copiedFrom)?.label ?? 'an earlier version'}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <FormDialog
            open={dialog === 'edit'}
            title="Edit framework"
            initial={{ name: f.name, body: f.body, unit: f.unit, description: f.description }}
            fields={[
              { name: 'name', label: 'Name', required: true },
              { name: 'body', label: 'Accrediting body', required: true },
              {
                name: 'unit',
                label: 'Values recorded per',
                type: 'select',
                required: true,
                options: [
                  { value: 'institution', label: 'Institution' },
                  { value: 'programme', label: 'Programme' },
                ],
              },
              { name: 'description', label: 'Description' },
            ]}
            submit={(v) =>
              api('PATCH', `/accreditation/frameworks/${f.id}`, {
                ifMatch: f.version,
                body: { name: v.name.trim(), body: v.body.trim(), unit: v.unit, description: (v.description ?? '').trim() },
              })
            }
            onClose={() => setDialog(null)}
            onDone={() => {
              setDialog(null);
              r.reload();
            }}
          />
          <FormDialog
            open={dialog === 'version'}
            title="New version"
            intro={<p className="text-sm text-muted">Start from a copy of an earlier version to carry its criteria and metrics over, then change what the new manual changes.</p>}
            initial={{ copyFrom: latest?.id ?? '' }}
            fields={[
              { name: 'label', label: 'Label', required: true, hint: 'For example "2024 manual"' },
              { name: 'copyFrom', label: 'Copy from', type: 'select', options: f.versions.map((v) => ({ value: v.id, label: v.label })) },
            ]}
            submit={async (v) => {
              const made = await api<{ id: string }>('POST', `/accreditation/frameworks/${f.id}/versions`, {
                body: { label: v.label.trim(), ...(v.copyFrom ? { copyFrom: v.copyFrom } : {}) },
              });
              router.push(`/accreditation-versions/${made.id}`);
            }}
            onClose={() => setDialog(null)}
            onDone={() => setDialog(null)}
          />
        </>
      )}
    </div>
  );
}
