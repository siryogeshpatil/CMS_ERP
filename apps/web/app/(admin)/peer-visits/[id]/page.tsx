'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page } from '@/lib/api';

type Role = 'chair' | 'member' | 'coordinator';
interface Member {
  id: string;
  version: number;
  name: string;
  role: Role;
  affiliation: string;
}
interface Session {
  id: string;
  version: number;
  onDate: string;
  startsAt: string;
  endsAt: string;
  activity: string;
  venue: string;
  departmentId: string | null;
  departmentName: string | null;
  host: string;
}
interface Visit {
  id: string;
  version: number;
  institutionId: string;
  frameworkName: string;
  body: string;
  title: string;
  startsOn: string;
  endsOn: string;
  status: 'planned' | 'completed' | 'cancelled';
  outcome: string | null;
  notes: string;
  members: Member[];
  sessions: Session[];
  clashes: string[];
  canManage: boolean;
}
const ROLE: Record<Role, string> = { chair: 'Chair', member: 'Member', coordinator: 'Member coordinator' };
const dayName = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

export default function PeerVisitPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Visit>(`/accreditation/visits/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [member, setMember] = useState(false);
  const [session, setSession] = useState<Session | 'new' | null>(null);
  const [closing, setClosing] = useState<'completed' | 'cancelled' | null>(null);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const planned = d.status === 'planned';
  const edit = planned && d.canManage;
  const run = async (fn: () => Promise<Visit | void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next) r.setData(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const days = [...new Set(d.sessions.map((s) => s.onDate))];
  return (
    <div className="space-y-6">
      <PageHeader title={d.title} description={`${d.frameworkName} (${d.body}), ${d.startsOn === d.endsOn ? d.startsOn : `${d.startsOn} to ${d.endsOn}`}`} />
      <p className="text-sm">
        <Link href="/peer-visits" className="text-brand underline">
          All peer-team visits
        </Link>
      </p>
      {error ? <Alert>{error}</Alert> : null}
      {!planned ? (
        <Alert tone={d.status === 'completed' ? 'success' : 'info'}>
          {d.status === 'completed' ? 'Visit completed' : 'Visit cancelled'}: {d.outcome}. The team and schedule are kept as they were.
        </Alert>
      ) : null}
      {edit ? (
        <VisitForm key={d.version} v={d} busy={busy} onSave={(v) => run(() => api<Visit>('PATCH', `/accreditation/visits/${id}`, { body: v, ifMatch: d.version }))} />
      ) : d.notes ? (
        <p className="whitespace-pre-line text-sm text-muted">{d.notes}</p>
      ) : null}

      <section aria-label="Visiting team">
        <h2 className="mb-1 text-lg font-semibold text-navy">Visiting team</h2>
        {!d.members.length ? <p className="mb-2 text-sm text-muted">The team is not yet known.</p> : null}
        <ul className="mb-2 divide-y divide-line rounded-lg border border-line bg-white text-sm">
          {d.members.map((m) => (
            <li key={m.id} aria-label={m.name} className="flex items-center justify-between gap-3 px-4 py-2">
              <span>
                <span className="font-medium">{m.name}</span>, {ROLE[m.role]}
                {m.affiliation ? <span className="block text-muted">{m.affiliation}</span> : null}
              </span>
              {edit ? (
                <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Visit>('DELETE', `/accreditation/visits/members/${m.id}`, { ifMatch: m.version }))}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {edit ? (
          <Button variant="secondary" onClick={() => setMember(true)}>
            Add a team member
          </Button>
        ) : null}
      </section>

      <section aria-label="Schedule">
        <h2 className="mb-1 text-lg font-semibold text-navy">Schedule</h2>
        {!d.sessions.length ? <p className="mb-2 text-sm text-muted">No sessions planned yet.</p> : null}
        {d.clashes.length ? <Alert tone="info">Some sessions overlap. That is fine if the team splits up; otherwise move one of them.</Alert> : null}
        {days.map((day) => (
          <div key={day} className="mb-3 overflow-x-auto rounded-lg border border-line bg-white">
            <h3 className="bg-surface px-4 py-2 text-sm font-medium">{dayName(day)}</h3>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-line">
                {d.sessions
                  .filter((s) => s.onDate === day)
                  .map((s) => (
                    <tr key={s.id} aria-label={`${s.startsAt} ${s.activity}`}>
                      <td className="w-32 px-4 py-2 whitespace-nowrap">
                        {s.startsAt} to {s.endsAt}
                        {d.clashes.includes(s.id) ? (
                          <span className="ml-1">
                            <Badge tone="bad">overlaps</Badge>
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2">
                        <span className="font-medium">{s.activity}</span>
                        {s.departmentName ? <span className="block text-muted">{s.departmentName}</span> : null}
                      </td>
                      <td className="px-4 py-2">{s.venue}</td>
                      <td className="px-4 py-2">{s.host}</td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {edit ? (
                          <>
                            <Button variant="ghost" onClick={() => setSession(s)}>
                              Edit
                            </Button>
                            <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Visit>('DELETE', `/accreditation/visits/sessions/${s.id}`, { ifMatch: s.version }))}>
                              Remove
                            </Button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {edit ? (
            <Button variant="secondary" onClick={() => setSession('new')}>
              Add a session
            </Button>
          ) : null}
          {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
            <a key={f} className="font-medium text-brand underline" href={`/api/v1/accreditation/visits/${id}/schedule?format=${f}`}>
              Download {f.toUpperCase()}
            </a>
          ))}
        </div>
      </section>

      {edit ? (
        <div className="flex gap-2">
          <Button onClick={() => setClosing('completed')}>Mark the visit completed</Button>
          <Button variant="secondary" onClick={() => setClosing('cancelled')}>
            Cancel the visit
          </Button>
          <Button
            variant="danger"
            busy={busy}
            onClick={() =>
              run(async () => {
                await api('DELETE', `/accreditation/visits/${id}`, { ifMatch: d.version });
                router.push('/peer-visits');
              })
            }
          >
            Delete
          </Button>
        </div>
      ) : null}
      <MemberDialog
        open={member}
        onClose={() => setMember(false)}
        onSave={(v) => api<Visit>('POST', `/accreditation/visits/${id}/members`, { body: v }).then((next) => (r.setData(next), setMember(false)))}
      />
      <SessionDialog
        session={session}
        visit={d}
        onClose={() => setSession(null)}
        onSave={(v) =>
          (session === 'new' || !session
            ? api<Visit>('POST', `/accreditation/visits/${id}/sessions`, { body: v })
            : api<Visit>('PATCH', `/accreditation/visits/sessions/${session.id}`, { body: v, ifMatch: session.version })
          ).then((next) => (r.setData(next), setSession(null)))
        }
      />
      <CloseDialog
        status={closing}
        onClose={() => setClosing(null)}
        onSave={(outcome) =>
          api<Visit>('PATCH', `/accreditation/visits/${id}`, { body: { status: closing, outcome }, ifMatch: d.version }).then((next) => (r.setData(next), setClosing(null)))
        }
      />
    </div>
  );
}

function VisitForm({ v: d, busy, onSave }: { v: Visit; busy: boolean; onSave: (v: Partial<Visit>) => void }) {
  const [v, setV] = useState({ title: d.title, startsOn: d.startsOn, endsOn: d.endsOn, notes: d.notes });
  return (
    <form
      aria-label="Visit"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v);
      }}
      className="max-w-3xl space-y-3 rounded-lg border border-line bg-white p-4"
    >
      <Field label="Title" required>
        {(id) => <Input id={id} required minLength={3} maxLength={200} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From" required>
          {(id) => <Input id={id} type="date" required value={v.startsOn} onChange={(e) => setV({ ...v, startsOn: e.target.value })} />}
        </Field>
        <Field label="To" required>
          {(id) => <Input id={id} type="date" required min={v.startsOn} value={v.endsOn} onChange={(e) => setV({ ...v, endsOn: e.target.value })} />}
        </Field>
      </div>
      <Field label="Notes" hint="For example arrangements for the team's stay and travel.">
        {(id) => <Textarea id={id} rows={3} maxLength={10000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}
      </Field>
      <Button type="submit" busy={busy}>
        Save
      </Button>
    </form>
  );
}

function useDialogForm<T>(open: boolean, initial: () => T) {
  const [v, setV] = useState<T>(initial);
  const [was, setWas] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (open !== was) {
    setWas(open);
    if (open) {
      setV(initial());
      setError(null);
    }
  }
  const submit = (save: () => Promise<unknown>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { v, setV, error, busy, submit };
}

function Buttons({ onClose, busy, label }: { onClose: () => void; busy: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onClose}>
        Cancel
      </Button>
      <Button type="submit" busy={busy}>
        {label}
      </Button>
    </div>
  );
}

function MemberDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (v: { name: string; role: Role; affiliation: string }) => Promise<unknown> }) {
  const f = useDialogForm(open, () => ({ name: '', role: 'member' as Role, affiliation: '' }));
  const { v, setV } = f;
  return (
    <Dialog open={open} title="Add a team member" onClose={onClose}>
      <form onSubmit={f.submit(() => onSave({ name: v.name.trim(), role: v.role, affiliation: v.affiliation.trim() }))} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name" required>
            {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
          </Field>
          <Field label="Role" required>
            {(id) => (
              <Select id={id} value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>
                {Object.entries(ROLE).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Designation and institution">
          {(id) => <Input id={id} maxLength={500} value={v.affiliation} onChange={(e) => setV({ ...v, affiliation: e.target.value })} />}
        </Field>
        <Buttons onClose={onClose} busy={f.busy} label="Add" />
      </form>
    </Dialog>
  );
}

function SessionDialog({
  session,
  visit,
  onClose,
  onSave,
}: {
  session: Session | 'new' | null;
  visit: Visit;
  onClose: () => void;
  onSave: (v: { onDate: string; startsAt: string; endsAt: string; activity: string; venue: string; departmentId: string | null; host: string }) => Promise<unknown>;
}) {
  const open = session !== null;
  const departments = useResource<Page<{ id: string; name: string }>>(open ? `/departments?institutionId=${visit.institutionId}&status=active&limit=200` : null);
  const f = useDialogForm(open, () =>
    session && session !== 'new'
      ? { onDate: session.onDate, startsAt: session.startsAt, endsAt: session.endsAt, activity: session.activity, venue: session.venue, departmentId: session.departmentId ?? '', host: session.host }
      : { onDate: visit.startsOn, startsAt: '', endsAt: '', activity: '', venue: '', departmentId: '', host: '' },
  );
  const { v, setV } = f;
  const save = () => onSave({ ...v, activity: v.activity.trim(), venue: v.venue.trim(), host: v.host.trim(), departmentId: v.departmentId || null });
  return (
    <Dialog open={open} title={session === 'new' ? 'Add a session' : 'Edit the session'} onClose={onClose}>
      <form onSubmit={f.submit(save)} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Day" required>
            {(id) => <Input id={id} type="date" required min={visit.startsOn} max={visit.endsOn} value={v.onDate} onChange={(e) => setV({ ...v, onDate: e.target.value })} />}
          </Field>
          <Field label="From" required>
            {(id) => <Input id={id} type="time" required value={v.startsAt} onChange={(e) => setV({ ...v, startsAt: e.target.value })} />}
          </Field>
          <Field label="To" required>
            {(id) => <Input id={id} type="time" required value={v.endsAt} onChange={(e) => setV({ ...v, endsAt: e.target.value })} />}
          </Field>
        </div>
        <Field label="Activity" required>
          {(id) => <Input id={id} required minLength={2} maxLength={500} value={v.activity} onChange={(e) => setV({ ...v, activity: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Venue">{(id) => <Input id={id} maxLength={200} value={v.venue} onChange={(e) => setV({ ...v, venue: e.target.value })} />}</Field>
          <Field label="Department">
            {(id) => (
              <Select id={id} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                <option value="">None</option>
                {(departments.data?.data ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Host" hint="Who presents or receives the team.">
          {(id) => <Input id={id} maxLength={200} value={v.host} onChange={(e) => setV({ ...v, host: e.target.value })} />}
        </Field>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}

function CloseDialog({ status, onClose, onSave }: { status: 'completed' | 'cancelled' | null; onClose: () => void; onSave: (outcome: string) => Promise<unknown> }) {
  const f = useDialogForm(status !== null, () => '');
  return (
    <Dialog open={status !== null} title={status === 'cancelled' ? 'Cancel the visit' : 'Mark the visit completed'} onClose={onClose}>
      <form onSubmit={f.submit(() => onSave(f.v.trim()))} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <p className="text-sm text-muted">The team and schedule are then kept as they are and cannot change.</p>
        <Field label={status === 'cancelled' ? 'Why it was cancelled' : 'Outcome'} hint={status === 'cancelled' ? undefined : 'For example the grade awarded and the exit meeting remarks.'} required>
          {(id) => <Textarea id={id} rows={3} required minLength={3} maxLength={10000} value={f.v} onChange={(e) => f.setV(e.target.value)} />}
        </Field>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}
