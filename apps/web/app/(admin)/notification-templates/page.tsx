'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CHANNEL, type Kind, type Template, TemplateDialog } from '@/components/notify';
import { Alert, Badge, Field, PageHeader, Select } from '@/components/ui';
import type { Page } from '@/lib/api';

export default function NotificationTemplatesPage() {
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const kinds = useResource<{ data: Kind[]; placeholders: string[]; channels: ('email' | 'sms')[] }>('/notification-kinds');
  const [picked, setPicked] = useState('');
  const insts = institutions.data?.data ?? [];
  const institutionId = picked || (insts.length === 1 ? insts[0].id : '');
  const templates = useResource<{ data: Template[] }>(institutionId ? `/notification-templates?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<{ kind: Kind; channel: 'email' | 'sms'; current: Template | null } | null>(null);
  const channels = kinds.data?.channels ?? ['email', 'sms'];

  return (
    <div>
      <PageHeader
        title="Email and SMS templates"
        description="Everything reaches people's in-app inbox. Write a template to also send a kind of news by email or SMS; with no template, nothing goes out on that channel."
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
      {!channels.includes('sms') ? <Alert tone="info">SMS is not set up on this server, so SMS templates are kept but not sent.</Alert> : null}
      {templates.error ? <Alert>{errorText(templates.error)}</Alert> : null}
      {institutionId && kinds.data && templates.data ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Templates" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-3 py-2">News</th>
                <th className="px-3 py-2">Goes to</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">SMS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {kinds.data.data.map((k) => (
                <tr key={k.kind}>
                  <td className="px-3 py-2 font-medium">{k.label}</td>
                  <td className="px-3 py-2 text-muted">{k.recipients}</td>
                  {(['email', 'sms'] as const).map((c) => {
                    const cur = templates.data?.data.find((x) => x.kind === k.kind && x.channel === c) ?? null;
                    return (
                      <td key={c} className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          {cur ? <Badge tone={cur.active ? 'good' : 'neutral'}>{cur.active ? 'Sending' : 'Paused'}</Badge> : <span className="text-muted">Not sent</span>}
                          <button
                            type="button"
                            className="text-brand underline"
                            aria-label={`${cur ? 'Edit' : 'Write'} ${CHANNEL[c]} for ${k.label}`}
                            onClick={() => setEdit({ kind: k, channel: c, current: cur })}
                          >
                            {cur ? 'Edit' : 'Write'}
                          </button>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : !institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : null}
      <TemplateDialog
        open={!!edit}
        institutionId={institutionId}
        kind={edit?.kind ?? null}
        channel={edit?.channel ?? 'email'}
        current={edit?.current ?? null}
        placeholders={kinds.data?.placeholders ?? []}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          templates.reload();
        }}
      />
    </div>
  );
}
