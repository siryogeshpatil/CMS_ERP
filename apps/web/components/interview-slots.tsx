'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import type { Applicant } from '@/components/placement-applicants';
import { type Drive, fmtDateTime } from '@/components/placements';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

export interface Slot {
  id: string;
  roundNo: number;
  round: string;
  startsAt: string;
  minutes: number;
  venue: string;
  capacity: number;
  note: string | null;
  booked: { applicationId: string; enrolmentNo: string; studentName: string }[];
}

const waitingFor = (a: Applicant) => (a.status === 'applied' || a.status === 'in_process' ? a.clearedRounds + 1 : null);

/** Interview slots for a drive's rounds: when, where, how many, and who is booked into each. */
export function InterviewSlots({ drive, applicants }: { drive: Drive; applicants: Applicant[] }) {
  const { can } = useSession();
  const manage = can('plc.selection.manage');
  const slots = useResource<{ data: Slot[] }>(`/placement-drives/${drive.id}/slots`);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [pick, setPick] = useState<Record<string, string>>({});
  const live = drive.status === 'open' || drive.status === 'closed';
  const rows = slots.data?.data ?? [];
  if (!live && !rows.length) return null;

  const run = async (key: string, fn: () => Promise<{ data: Slot[] }>) => {
    setBusy(key);
    setError('');
    try {
      slots.setData({ data: (await fn()).data });
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy('');
    }
  };

  return (
    <section aria-label="Interview slots" className="space-y-3">
      <h2 className="font-semibold text-navy">Interview slots</h2>
      {error ? <Alert>{error}</Alert> : null}
      {slots.error ? <Alert>{errorText(slots.error)}</Alert> : null}
      {rows.length ? (
        <ul className="space-y-2">
          {rows.map((s) => {
            const label = `${s.round}, ${fmtDateTime(s.startsAt)}, ${s.venue}`;
            const inSlot = new Set(s.booked.map((b) => b.applicationId));
            const free = applicants.filter((a) => waitingFor(a) === s.roundNo && !inSlot.has(a.id));
            const future = new Date(s.startsAt) > new Date();
            return (
              <li key={s.id} aria-label={label} className="rounded-lg border border-line bg-white p-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p>
                    <strong>{s.round}</strong> · {fmtDateTime(s.startsAt)} · {s.minutes} minutes · {s.venue}
                    {s.note ? <span className="text-muted"> · {s.note}</span> : null}
                  </p>
                  <span className="text-muted">
                    {s.booked.length} of {s.capacity} booked
                  </span>
                </div>
                {s.booked.length ? (
                  <ul aria-label="Booked" className="mt-2 space-y-1">
                    {s.booked.map((b) => (
                      <li key={b.applicationId} className="flex items-center justify-between gap-2">
                        <span>
                          {b.studentName} <span className="text-muted">({b.enrolmentNo})</span>
                        </span>
                        {manage ? (
                          <button
                            type="button"
                            className="text-danger underline"
                            disabled={!!busy}
                            onClick={() => void run(`c${b.applicationId}`, () => api('DELETE', `/placement-applications/${b.applicationId}/interviews/${s.roundNo}`))}
                          >
                            Cancel {b.studentName}&apos;s interview
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {manage && live && future ? (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    {free.length && s.booked.length < s.capacity ? (
                      <>
                        <Select aria-label={`Student for ${label}`} className="w-auto" value={pick[s.id] ?? ''} onChange={(e) => setPick({ ...pick, [s.id]: e.target.value })}>
                          <option value="">Choose a student…</option>
                          {free.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.studentName} ({a.enrolmentNo})
                            </option>
                          ))}
                        </Select>
                        <Button
                          variant="secondary"
                          busy={busy === `b${s.id}`}
                          disabled={!pick[s.id]}
                          onClick={async () => {
                            if (await run(`b${s.id}`, () => post(`/placement-slots/${s.id}/bookings`, { applicationIds: [pick[s.id]] }))) setPick({ ...pick, [s.id]: '' });
                          }}
                        >
                          Book
                        </Button>
                      </>
                    ) : null}
                    {!s.booked.length ? (
                      <button type="button" className="text-danger underline" disabled={!!busy} onClick={() => void run(`d${s.id}`, () => api('DELETE', `/placement-slots/${s.id}`))}>
                        Delete slot
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">No interview slots yet.</p>
      )}
      {manage && live ? <NewSlot drive={drive} onDone={(data) => slots.setData({ data })} /> : null}
      {manage && live ? (
        <p className="text-xs text-muted">Booking a student again for the same round moves them. Students are told of each booking, move and cancellation.</p>
      ) : null}
    </section>
  );
}

function NewSlot({ drive, onDone }: { drive: Drive; onDone: (rows: Slot[]) => void }) {
  const blank = { roundNo: '1', startsAt: '', minutes: '30', venue: '', capacity: '1', note: '' };
  const [v, setV] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await post<{ data: Slot[] }>(`/placement-drives/${drive.id}/slots`, {
        roundNo: Number(v.roundNo),
        startsAt: v.startsAt ? new Date(v.startsAt).toISOString() : '',
        minutes: Number(v.minutes),
        venue: v.venue,
        capacity: Number(v.capacity),
        note: v.note.trim() || null,
      });
      onDone(res.data);
      setV({ ...blank, roundNo: v.roundNo, minutes: v.minutes, venue: v.venue, capacity: v.capacity });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="New interview slot" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <h3 className="font-semibold text-navy">Add a slot</h3>
      {error ? <Alert>{error}</Alert> : null}
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Round" required>
          {(id) => (
            <Select id={id} value={v.roundNo} onChange={set('roundNo')}>
              {drive.rounds.map((r, i) => (
                <option key={r} value={i + 1}>
                  {i + 1}. {r}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Starts at" required>
          {(id) => <Input id={id} type="datetime-local" required value={v.startsAt} onChange={set('startsAt')} />}
        </Field>
        <Field label="Minutes" required>
          {(id) => <Input id={id} type="number" min={5} max={480} required value={v.minutes} onChange={set('minutes')} />}
        </Field>
        <Field label="Venue" required hint="A room, or an online meeting">
          {(id, desc) => <Input id={id} aria-describedby={desc} required maxLength={200} value={v.venue} onChange={set('venue')} />}
        </Field>
        <Field label="Students in this slot" required>
          {(id) => <Input id={id} type="number" min={1} max={500} required value={v.capacity} onChange={set('capacity')} />}
        </Field>
        <Field label="Note for students">{(id) => <Input id={id} maxLength={500} value={v.note} onChange={set('note')} />}</Field>
      </div>
      <Button type="submit" busy={busy}>
        Add slot
      </Button>
    </form>
  );
}
