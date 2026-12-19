'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, Field, PageHeader, Select } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

interface RequestType {
  id: string;
  version: number;
  name: string;
  description: string;
  workflowId: string;
  workflowName: string;
  requesters: 'students' | 'staff' | 'everyone';
  active: boolean;
}
const WHO = { students: 'Students', staff: 'Staff', everyone: 'Students and staff' };

export default function RequestTypesPage() {
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const insts = institutions.data?.data ?? [];
  const [picked, setPicked] = useState('');
  const institutionId = picked || (insts.length === 1 ? insts[0].id : '');
  const list = useResource<{ data: RequestType[] }>(institutionId ? `/request-types?institutionId=${institutionId}` : null);
  const workflows = useResource<{ data: { id: string; name: string; active: boolean }[] }>(institutionId ? `/workflows?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<RequestType | 'new' | null>(null);
  const current = edit === 'new' ? null : edit;

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Request types"
        description="What students and staff can ask for, such as a bonafide certificate or an experience letter, and the approval workflow each follows."
        actions={institutionId ? <Button onClick={() => setEdit('new')}>New request type</Button> : null}
      />
      <div className="mb-4 max-w-md">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Request types" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                {['Request', 'Who can ask', 'Workflow', ''].map((h) => (
                  <th key={h} className="px-3 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((t) => (
                <tr key={t.id}>
                  <td className="px-3 py-2">
                    <span className="font-medium">{t.name}</span> {t.active ? null : <Badge>Inactive</Badge>}
                    {t.description ? <span className="block text-xs text-muted">{t.description}</span> : null}
                  </td>
                  <td className="px-3 py-2">{WHO[t.requesters]}</td>
                  <td className="px-3 py-2">{t.workflowName}</td>
                  <td className="px-3 py-2">
                    <button type="button" className="text-brand underline" aria-label={`Edit ${t.name}`} onClick={() => setEdit(t)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
              {!list.data.data.length ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-muted">
                    No request types yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : !institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : null}
      <FormDialog
        open={edit !== null}
        title={current ? `Edit ${current.name}` : 'New request type'}
        initial={
          current
            ? { name: current.name, description: current.description, workflowId: current.workflowId, requesters: current.requesters, active: String(current.active) }
            : { requesters: 'students', active: 'true' }
        }
        fields={[
          { name: 'name', label: 'Name', required: true },
          { name: 'description', label: 'Description', type: 'textarea' },
          {
            name: 'workflowId',
            label: 'Workflow',
            type: 'select',
            required: true,
            options: (workflows.data?.data ?? []).filter((x) => x.active || x.id === current?.workflowId).map((x) => ({ value: x.id, label: x.name })),
          },
          { name: 'requesters', label: 'Who can ask', type: 'select', required: true, options: Object.entries(WHO).map(([value, label]) => ({ value, label })) },
          { name: 'active', label: 'Offered to people now', type: 'checkbox' },
        ]}
        submit={(x) => {
          const body = { name: x.name, description: x.description ?? '', workflowId: x.workflowId, requesters: x.requesters, active: x.active === 'true' };
          return current ? api('PATCH', `/request-types/${current.id}`, { body, ifMatch: current.version }) : post('/request-types', { ...body, institutionId });
        }}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          list.reload();
        }}
      />
    </div>
  );
}
