'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Chapter {
  id: string;
  version: number;
  institutionId: string;
  name: string;
  city: string;
  description: string;
  active: boolean;
  members: number;
  memberList?: { alumniId: string; name: string; graduationYear: number; city: string | null; organisation: string | null; joinedAt: string }[];
}

export default function AlumniChaptersPage() {
  const { can } = useSession();
  const choice = useInstitutionChoice();
  const list = useResource<{ data: Chapter[] }>(choice.institutionId ? `/alumni-chapters?institutionId=${choice.institutionId}` : null);
  const [edit, setEdit] = useState<Chapter | 'new' | null>(null);
  const [view, setView] = useState<string | null>(null);
  const manage = can('alu.alumni.manage');
  return (
    <div>
      <PageHeader
        title="Alumni chapters"
        description="Groups of alumni by city. Alumni join and leave chapters themselves from the alumni portal; an event can be for one chapter's members."
        actions={manage && choice.institutionId ? <Button onClick={() => setEdit('new')}>New chapter</Button> : null}
      />
      {choice.picker}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !choice.institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No chapters yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Chapters" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Chapter</th>
                <th className="px-4 py-2">City</th>
                <th className="px-4 py-2">Members</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((c) => (
                <tr key={c.id} aria-label={c.name}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{c.name}</span> {c.active ? null : <Badge>Inactive</Badge>}
                    {c.description ? <p className="text-muted">{c.description}</p> : null}
                  </td>
                  <td className="px-4 py-2">{c.city}</td>
                  <td className="px-4 py-2">{c.members}</td>
                  <td className="space-x-3 px-4 py-2 text-right">
                    <button type="button" className="text-brand underline" onClick={() => setView(c.id)}>
                      See members
                    </button>
                    {manage ? (
                      <button type="button" className="text-brand underline" onClick={() => setEdit(c)}>
                        Edit
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ChapterDialog
        open={edit !== null}
        institutionId={choice.institutionId}
        existing={edit === 'new' ? null : edit}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          list.reload();
        }}
      />
      <Members id={view} onClose={() => setView(null)} />
    </div>
  );
}

function Members({ id, onClose }: { id: string | null; onClose: () => void }) {
  const c = useResource<Chapter>(id ? `/alumni-chapters/${id}` : null);
  const d = id && c.data?.id === id ? c.data : null;
  return (
    <Dialog open={!!id} title={d ? `Members of the ${d.name}` : 'Members'} onClose={onClose}>
      {c.error ? <Alert>{errorText(c.error)}</Alert> : null}
      {!d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !d.memberList?.length ? (
        <p className="text-sm text-muted">Nobody has joined yet.</p>
      ) : (
        <ul aria-label="Members" className="divide-y divide-line text-sm">
          {d.memberList.map((m) => (
            <li key={m.alumniId} className="py-2">
              <span className="font-medium">{m.name}</span>, class of {m.graduationYear}
              <span className="text-muted">{[m.organisation, m.city].filter(Boolean).length ? ` · ${[m.organisation, m.city].filter(Boolean).join(', ')}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function ChapterDialog({
  open,
  institutionId,
  existing,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  existing: Chapter | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ name: '', city: '', description: '', active: true });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (open !== last) {
    setLast(open);
    if (open) {
      setError('');
      setV({ name: existing?.name ?? '', city: existing?.city ?? '', description: existing?.description ?? '', active: existing?.active ?? true });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { name: v.name.trim(), city: v.city.trim(), description: v.description.trim() };
      if (existing) await api('PATCH', `/alumni-chapters/${existing.id}`, { body: { ...body, active: v.active }, ifMatch: existing.version });
      else await post('/alumni-chapters', { institutionId, ...body });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New chapter'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" required>
          {(id) => <Input id={id} required minLength={2} maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="City" required>
          {(id) => <Input id={id} required minLength={2} maxLength={100} value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} />}
        </Field>
        <Field label="About the chapter">
          {(id) => <Textarea id={id} rows={3} maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        {existing ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            Active (untick to stop new members joining; current members stay)
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
