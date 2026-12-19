'use client';

import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type AlumniEvent, EVENT_KIND, EVENT_STATUS, EventDialog, REG_STATUS, yearsText } from '@/components/alumni';
import { fmtDateTime, StatusBadge } from '@/components/placements';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AlumniEventPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const r = useResource<AlumniEvent>(`/alumni-events/${id}`);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [present, setPresent] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const e = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!e) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('alu.event.manage');
  const regs = e.registrations ?? [];
  const live = regs.filter((x) => x.status !== 'cancelled');
  const started = Date.parse(e.startsAt) <= Date.now();
  const canMark = manage && started && (e.status === 'published' || e.status === 'completed');
  const marked = present ?? live.filter((x) => x.status === 'attended').map((x) => x.alumniId);
  const saveAttendance = async () => {
    setSaving(true);
    setError(null);
    try {
      await api('PUT', `/alumni-events/${id}/attendance`, { body: { alumniIds: marked } });
      setPresent(null);
      setNotice('Attendance saved.');
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title={e.title}
        description={`${EVENT_KIND[e.kind]} · ${fmtDateTime(e.startsAt)} to ${fmtDateTime(e.endsAt)}`}
        actions={
          manage ? (
            <div className="flex flex-wrap gap-2">
              {e.status === 'draft' || e.status === 'published' ? (
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              ) : null}
              {e.status === 'draft' ? (
                <>
                  <ConfirmAction
                    label="Publish"
                    title="Publish this event"
                    message="Alumni it is open to can see it and register. Those who agreed to be contacted are told now."
                    run={async (reason) => {
                      const res = await api<{ notified: number }>('POST', `/alumni-events/${id}/publish`, { ifMatch: e.version, reason: reason || undefined });
                      setNotice(`Published. ${res.notified} ${res.notified === 1 ? 'alumnus was' : 'alumni were'} told.`);
                    }}
                    onDone={r.reload}
                  />
                  <ConfirmAction
                    label="Delete"
                    danger
                    title="Delete this draft"
                    message="The draft event is removed."
                    run={(reason) => api('DELETE', `/alumni-events/${id}`, { ifMatch: e.version, reason: reason || undefined })}
                    onDone={() => router.push('/alumni-events')}
                  />
                </>
              ) : null}
              {e.status === 'published' && started ? (
                <ConfirmAction
                  label="Mark held"
                  title="Mark the event held"
                  message="The event closes. You can still correct attendance afterwards."
                  run={(reason) => api('POST', `/alumni-events/${id}/complete`, { ifMatch: e.version, reason: reason || undefined })}
                  onDone={r.reload}
                />
              ) : null}
              {e.status === 'published' ? (
                <ConfirmAction
                  label="Cancel event"
                  danger
                  title="Cancel this event"
                  message="Everyone registered is told it is cancelled. Give a reason of at least 5 characters; alumni see it."
                  run={(reason) => api('POST', `/alumni-events/${id}/cancel`, { body: { reason }, ifMatch: e.version })}
                  onDone={r.reload}
                />
              ) : null}
            </div>
          ) : null
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {e.status === 'cancelled' ? <Alert>Cancelled: {e.cancelReason}</Alert> : null}
      <section aria-label="Details" className="grid gap-3 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-3">
        <div>
          <p className="text-muted">Status</p>
          <StatusBadge map={EVENT_STATUS} status={e.status} />
        </div>
        <div>
          <p className="text-muted">Where</p>
          <p>{[e.venue, e.onlineUrl].filter(Boolean).join(' · ')}</p>
        </div>
        <div>
          <p className="text-muted">Open to</p>
          <p>{yearsText(e.yearFrom, e.yearTo)}</p>
        </div>
        <div>
          <p className="text-muted">Registration closes</p>
          <p>{fmtDateTime(e.registerUntil)}</p>
        </div>
        <div>
          <p className="text-muted">Coming</p>
          <p>
            {e.headcount} {e.headcount === 1 ? 'person' : 'people'}
            {e.capacity !== null ? ` of ${e.capacity} places` : ''} · up to {e.maxGuests} guest{e.maxGuests === 1 ? '' : 's'} each
          </p>
        </div>
        <div>
          <p className="text-muted">Attended</p>
          <p>{e.attended}</p>
        </div>
        {e.description ? <p className="whitespace-pre-line md:col-span-3">{e.description}</p> : null}
      </section>
      <section aria-label="Registrations">
        <h2 className="mb-2 text-lg font-semibold text-navy">Registrations</h2>
        {error ? (
          <div className="mb-2">
            <Alert>{error}</Alert>
          </div>
        ) : null}
        {!regs.length ? (
          <p className="text-sm text-muted">No one has registered yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {canMark ? <th className="px-4 py-2">Present</th> : null}
                  <th className="px-4 py-2">Name</th>
                  <th className="px-4 py-2">Class of</th>
                  <th className="px-4 py-2">Guests</th>
                  <th className="px-4 py-2">Contact</th>
                  <th className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {regs.map((x) => (
                  <tr key={x.alumniId} aria-label={x.name}>
                    {canMark ? (
                      <td className="px-4 py-2">
                        {x.status !== 'cancelled' ? (
                          <input
                            type="checkbox"
                            aria-label={`${x.name} present`}
                            checked={marked.includes(x.alumniId)}
                            onChange={(ev) => setPresent(ev.target.checked ? [...marked, x.alumniId] : marked.filter((m) => m !== x.alumniId))}
                          />
                        ) : null}
                      </td>
                    ) : null}
                    <td className="px-4 py-2">{x.name}</td>
                    <td className="px-4 py-2">
                      {x.graduationYear} · {x.programmeCode}
                    </td>
                    <td className="px-4 py-2">{x.guests}</td>
                    <td className="px-4 py-2">{[x.email, x.mobile].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="px-4 py-2">
                      <StatusBadge map={REG_STATUS} status={x.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canMark && live.length ? (
          <div className="mt-3 flex justify-end">
            <Button busy={saving} onClick={saveAttendance}>
              Save attendance
            </Button>
          </div>
        ) : null}
      </section>
      <EventDialog
        existing={e}
        open={editing}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          r.reload();
        }}
      />
    </div>
  );
}
