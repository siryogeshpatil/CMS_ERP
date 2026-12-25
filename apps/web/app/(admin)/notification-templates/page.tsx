'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CHANNEL, type Channel, type Kind, LANGUAGES, type Template, TemplateDialog } from '@/components/notify';
import { Alert, Badge, Field, PageHeader, Select } from '@/components/ui';
import type { Page } from '@/lib/api';

export default function NotificationTemplatesPage() {
  const institutions = useResource<Page<{ id: string; name: string; defaultLanguage?: string }>>('/institutions?limit=200');
  const kinds = useResource<{ data: Kind[]; placeholders: string[]; channels: Channel[] }>('/notification-kinds');
  const [picked, setPicked] = useState('');
  const insts = institutions.data?.data ?? [];
  const institutionId = picked || (insts.length === 1 ? insts[0].id : '');
  const templates = useResource<{ data: Template[] }>(institutionId ? `/notification-templates?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<{ kind: Kind; channel: Channel; current: Template | null } | null>(null);
  const channels = kinds.data?.channels ?? ['email', 'sms', 'whatsapp'];
  const collegeLanguage = insts.find((i) => i.id === institutionId)?.defaultLanguage ?? 'en';
  const [pickedLanguage, setPickedLanguage] = useState('');
  const language = pickedLanguage || collegeLanguage;
  const all = templates.data?.data ?? [];
  const written = (kind: string, channel: Channel) => all.filter((x) => x.kind === kind && x.channel === channel).map((x) => x.language);

  return (
    <div>
      <PageHeader
        title="Message templates"
        description="Everything reaches people's in-app inbox. Write a template to also send a kind of news by email, SMS or WhatsApp; with no template, nothing goes out on that channel. Write one per language: each person gets their own language if it is written, otherwise the college's usual language."
      />
      <div className="mb-4 grid max-w-2xl gap-4 md:grid-cols-2">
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
        <Field label="Language" hint={`The college's usual language is ${LANGUAGES.find((l) => l.code === collegeLanguage)?.name ?? collegeLanguage}`}>
          {(id, h) => (
            <Select id={id} aria-describedby={h} value={language} onChange={(e) => setPickedLanguage(e.target.value)}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {!channels.includes('whatsapp') ? <Alert tone="info">WhatsApp is not set up on this server, so WhatsApp templates are kept but not sent.</Alert> : null}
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
                <th className="px-3 py-2">WhatsApp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {kinds.data.data.map((k) => (
                <tr key={k.kind}>
                  <td className="px-3 py-2 font-medium">{k.label}</td>
                  <td className="px-3 py-2 text-muted">{k.recipients}</td>
                  {(['email', 'sms', 'whatsapp'] as const).map((c) => {
                    const cur = all.find((x) => x.kind === k.kind && x.channel === c && x.language === language) ?? null;
                    const others = written(k.kind, c).filter((l) => l !== language);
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
                        {others.length ? <p className="mt-1 text-xs text-muted">Also in: {others.map((l) => LANGUAGES.find((x) => x.code === l)?.name ?? l).join(', ')}</p> : null}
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
        language={language}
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
