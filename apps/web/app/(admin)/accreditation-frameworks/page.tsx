'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type FrameworkRow, StatusBadge } from '@/components/accreditation';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { api, type Page } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AccreditationFrameworksPage() {
  const { can, me } = useSession();
  const list = useResource<{ data: FrameworkRow[] }>('/accreditation/frameworks');
  const insts = useResource<Page<{ id: string; name: string; groupId: string }>>('/institutions?limit=200');
  const [open, setOpen] = useState(false);
  // A framework is shared by the group (group-wide administrators) or belongs to one institution.
  const groupWide = me.assignments.filter((a) => a.scopeType === 'group' || a.scopeType === 'platform');
  const groups = [...new Set((insts.data?.data ?? []).map((i) => i.groupId))].filter(
    (g) => groupWide.some((a) => a.scopeType === 'platform' || a.groupId === g),
  );
  const owners = [
    ...groups.map((g) => ({ value: `group:${g}`, label: 'Every institution of the group' })),
    ...(insts.data?.data ?? []).map((i) => ({ value: `inst:${i.id}`, label: i.name })),
  ];
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Accreditation frameworks"
        description="NAAC, NBA and other frameworks as data: each version is one manual with its criteria, key indicators and metrics. A published version is frozen; a new manual is a new version."
        actions={can('qa.framework.manage') ? <Button onClick={() => setOpen(true)}>New framework</Button> : null}
      />
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No accreditation frameworks yet" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Framework</th>
                <th className="px-4 py-2">Body</th>
                <th className="px-4 py-2">Values per</th>
                <th className="px-4 py-2">Used by</th>
                <th className="px-4 py-2">Versions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((f) => (
                <tr key={f.id} aria-label={f.code}>
                  <td className="px-4 py-2">
                    <Link href={`/accreditation-frameworks/${f.id}`} className="font-medium text-brand underline">
                      {f.code}
                    </Link>
                    <p className="text-muted">{f.name}</p>
                  </td>
                  <td className="px-4 py-2">{f.body}</td>
                  <td className="px-4 py-2">{f.unit === 'programme' ? 'Programme' : 'Institution'}</td>
                  <td className="px-4 py-2">{f.institutionName ?? <Badge>Whole group</Badge>}</td>
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap gap-2">
                      {f.versions.length
                        ? f.versions.map((v) => (
                            <span key={v.id} className="inline-flex items-center gap-1">
                              {v.label} <StatusBadge status={v.status} />
                            </span>
                          ))
                        : '—'}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <FormDialog
        open={open}
        title="New accreditation framework"
        initial={{ unit: 'institution', owner: owners.length === 1 ? owners[0].value : '' }}
        fields={[
          { name: 'owner', label: 'Used by', type: 'select', required: true, options: owners },
          { name: 'code', label: 'Code', required: true, hint: 'For example NAAC or NBA-UG' },
          { name: 'name', label: 'Name', required: true },
          { name: 'body', label: 'Accrediting body', required: true, hint: 'For example NAAC, NBA or NIRF' },
          {
            name: 'unit',
            label: 'Values recorded per',
            type: 'select',
            required: true,
            options: [
              { value: 'institution', label: 'Institution (as for NAAC)' },
              { value: 'programme', label: 'Programme (as for NBA)' },
            ],
          },
        ]}
        submit={(v) => {
          const [kind, id] = v.owner.split(':');
          const groupId = kind === 'group' ? id : (insts.data?.data ?? []).find((i) => i.id === id)?.groupId;
          return api('POST', '/accreditation/frameworks', {
            body: { groupId, institutionId: kind === 'inst' ? id : null, code: v.code?.trim(), name: v.name?.trim(), body: v.body?.trim(), unit: v.unit },
          });
        }}
        onClose={() => setOpen(false)}
        onDone={() => {
          setOpen(false);
          list.reload();
        }}
      />
    </div>
  );
}
