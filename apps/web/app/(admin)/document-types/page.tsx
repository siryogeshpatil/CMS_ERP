'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface DocType {
  id: string;
  version: number;
  code: string;
  label: string;
  required: boolean;
  studentUpload: boolean;
  expires: boolean;
  remindDays: number | null;
  photo: boolean;
  active: boolean;
}
interface Pending {
  studentId: string;
  studentNo: string;
  name: string;
  enrolmentNo: string | null;
  documents: { label: string; status: 'missing' | 'uploaded' | 'rejected' | 'expired' }[];
}
const PENDING = { missing: 'missing', uploaded: 'waiting for verification', rejected: 'turned down', expired: 'expired' } as const;

/** The documents a college keeps on student records, and the students whose documents need attention. */
export default function DocumentTypesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const { can } = useSession();
  const manage = can('stu.document.manage');
  const types = useResource<{ data: DocType[] }>(institutionId ? `/document-types?institutionId=${institutionId}` : null);
  const pending = useResource<{ data: Pending[] }>(institutionId && can('stu.document.view') ? `/student-documents/pending?institutionId=${institutionId}` : null);
  const [editing, setEditing] = useState<DocType | 'new' | null>(null);

  const fields = [
    ...(editing === 'new' ? [{ name: 'code', label: 'Code', required: true, hint: 'Lower-case letters, digits and _. Use the code of the admission document to carry it over.' }] : []),
    { name: 'label', label: 'Name', required: true },
    { name: 'required', label: 'Required of every student', type: 'checkbox' as const },
    { name: 'studentUpload', label: 'Students may upload it on the portal', type: 'checkbox' as const },
    { name: 'expires', label: 'Expires (the office gives a valid-until date when verifying)', type: 'checkbox' as const },
    {
      name: 'remindDays',
      label: 'Remind the student this many days before it expires',
      type: 'number' as const,
      hint: 'From 1 to 180. Leave it empty to send no reminder. The student is also told once it has expired.',
      when: (v: Record<string, string>) => v.expires === 'true',
    },
    { name: 'photo', label: "The student's photo (printed on hall tickets once verified)", type: 'checkbox' as const },
    ...(editing !== 'new' ? [{ name: 'active', label: 'In use', type: 'checkbox' as const }] : []),
  ];

  return (
    <div>
      <PageHeader
        title="Document types"
        description="The documents this college keeps on student records. Documents accepted at admission carry over to the record when the code matches."
        actions={manage && institutionId ? <Button onClick={() => setEditing('new')}>Add document type</Button> : null}
      />
      {picker}
      {types.error ? <Alert>{errorText(types.error)}</Alert> : null}
      <ul aria-label="Document types" className="mb-8 divide-y divide-line rounded-lg border border-line bg-white">
        {(types.data?.data ?? []).map((t) => (
          <li key={t.id} aria-label={t.label} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div>
              <p className="font-medium">
                {t.label} <span className="font-normal text-muted">· {t.code}</span>
              </p>
              <p className="text-muted">
                {t.required ? 'Required' : 'Optional'} · {t.studentUpload ? 'students may upload' : 'the office adds it'}
                {t.expires ? ' · expires' : ''}
                {t.expires && t.remindDays ? `, reminder ${t.remindDays} days before` : ''}
                {t.photo ? ' · photo on hall tickets' : ''}
              </p>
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
        {types.data && !types.data.data.length ? <li className="px-4 py-3 text-sm text-muted">No document types yet.</li> : null}
      </ul>

      {manage && institutionId && types.data?.data.some((t) => t.expires && t.remindDays) ? <Reminders institutionId={institutionId} /> : null}

      {pending.data ? (
        <section aria-label="Students with documents to see to">
          <h2 className="mb-2 font-semibold text-navy">Students with documents to see to</h2>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white">
            {pending.data.data.map((p) => (
              <li key={p.studentId} aria-label={p.name} className="px-4 py-3 text-sm">
                <a href={`/students/${p.studentId}`} className="font-medium text-brand hover:underline">
                  {p.name}
                </a>{' '}
                <span className="text-muted">· {p.enrolmentNo ?? p.studentNo}</span>
                <p className="text-muted">{p.documents.map((d) => `${d.label} ${PENDING[d.status]}`).join(', ')}</p>
              </li>
            ))}
            {!pending.data.data.length ? <li className="px-4 py-3 text-sm text-muted">Every student has the required documents verified.</li> : null}
          </ul>
        </section>
      ) : null}

      {editing ? (
        <FormDialog
          open
          title={editing === 'new' ? 'Add document type' : `Edit ${editing.label}`}
          fields={fields}
          initial={
            editing === 'new'
              ? { studentUpload: 'true' }
              : { label: editing.label, required: String(editing.required), studentUpload: String(editing.studentUpload), expires: String(editing.expires), remindDays: editing.remindDays ? String(editing.remindDays) : '', photo: String(editing.photo), active: String(editing.active) }
          }
          submit={(v) => {
            const body = { label: v.label.trim(), required: v.required === 'true', studentUpload: v.studentUpload === 'true', expires: v.expires === 'true', remindDays: v.expires === 'true' && v.remindDays?.trim() ? Number(v.remindDays) : null, photo: v.photo === 'true' };
            return editing === 'new'
              ? post('/document-types', { ...body, institutionId, code: v.code.trim() })
              : api('PATCH', `/document-types/${editing.id}`, { body: { ...body, active: v.active === 'true' }, ifMatch: editing.version });
          }}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            types.reload();
            pending.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** Sends the expiry reminders that are due now, instead of waiting for the hourly run. */
function Reminders({ institutionId }: { institutionId: string }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <section aria-label="Expiry reminders" className="mb-8 rounded-lg border border-line bg-white px-4 py-3 text-sm">
      <h2 className="font-semibold text-navy">Expiry reminders</h2>
      <p className="mb-2 text-muted">Students are reminded every hour when a document is about to expire, and once it has. Each reminder goes once.</p>
      {error ? <Alert>{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          busy={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            setDone(null);
            try {
              const r = await post<{ reminded: number }>(`/student-documents/send-reminders?institutionId=${institutionId}`, {});
              setDone(r.reminded === 1 ? '1 student reminded.' : `${r.reminded} students reminded.`);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Send due reminders now
        </Button>
        {done ? <p role="status">{done}</p> : null}
      </div>
    </section>
  );
}
