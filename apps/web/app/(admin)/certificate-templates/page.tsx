'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Template {
  id: string;
  version: number;
  code: string;
  title: string;
  body: string;
  signatory: string;
  active: boolean;
}

/** The certificates a college issues to students (leaving, character and so on), with their text. */
export default function CertificateTemplatesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const { can } = useSession();
  const manage = can('stu.certificate.issue');
  const list = useResource<{ data: Template[]; placeholders: string[] }>(institutionId ? `/certificate-templates?institutionId=${institutionId}` : null);
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const placeholders = (list.data?.placeholders ?? []).map((p) => `{{${p}}}`).join(', ');

  return (
    <div>
      <PageHeader
        title="Certificate templates"
        description="The certificates this college issues to students. Issue one from the student's record; the text is filled from the record and frozen."
        actions={manage && institutionId ? <Button onClick={() => setEditing('new')}>Add certificate template</Button> : null}
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      <ul aria-label="Certificate templates" className="divide-y divide-line rounded-lg border border-line bg-white">
        {(list.data?.data ?? []).map((t) => (
          <li key={t.id} aria-label={t.title} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium">
                {t.title} <span className="font-normal text-muted">· {t.code}</span>
              </p>
              <p className="line-clamp-2 whitespace-pre-line text-muted">{t.body}</p>
              <p className="text-muted">Signed by {t.signatory}</p>
            </div>
            <div className="flex items-center gap-2">
              {t.active ? null : <Badge tone="neutral">Not in use</Badge>}
              {manage ? (
                <Button variant="secondary" onClick={() => setEditing(t)}>
                  Edit
                </Button>
              ) : null}
            </div>
          </li>
        ))}
        {list.data && !list.data.data.length ? <li className="px-4 py-3 text-sm text-muted">No certificate templates yet.</li> : null}
      </ul>

      {editing ? (
        <FormDialog
          open
          wide
          title={editing === 'new' ? 'Add certificate template' : `Edit ${editing.title}`}
          fields={[
            ...(editing === 'new' ? [{ name: 'code', label: 'Code', required: true, hint: 'Lower-case letters, digits and _, for example leaving.' }] : []),
            { name: 'title', label: 'Title', required: true },
            { name: 'body', label: 'Text', type: 'textarea' as const, required: true, hint: `Placeholders: ${placeholders}. {{remarks}} is what the office writes when issuing.` },
            { name: 'signatory', label: 'Signed by', required: true, hint: 'For example Principal.' },
            ...(editing !== 'new' ? [{ name: 'active', label: 'In use', type: 'checkbox' as const }] : []),
          ]}
          initial={editing === 'new' ? {} : { title: editing.title, body: editing.body, signatory: editing.signatory, active: String(editing.active) }}
          submit={(v) => {
            const body = { title: v.title.trim(), body: v.body.trim(), signatory: v.signatory.trim() };
            return editing === 'new'
              ? post('/certificate-templates', { ...body, institutionId, code: v.code.trim() })
              : api('PATCH', `/certificate-templates/${editing.id}`, { body: { ...body, active: v.active === 'true' }, ifMatch: editing.version });
          }}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}
