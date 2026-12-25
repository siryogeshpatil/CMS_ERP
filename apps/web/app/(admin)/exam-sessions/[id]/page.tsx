'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, Dialog, Field, Input, Select } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';
import { SessionFields, sessionBody, type ExamSession, type Round, type Term } from '../shared';

interface Paper {
  id: string;
  version: number;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  examDate: string;
  startsAt: string;
  endsAt: string;
  batches: { id: string; code: string }[];
  candidates: number;
  seated: number;
}
interface Detail extends ExamSession {
  papers: Paper[];
  rooms: { roomId: string; code: string; name: string; seats: number }[];
  sittings: { examDate: string; startsAt: string; endsAt: string; papers: number }[];
}
interface Ticket {
  id: string;
  version: number;
  number: string;
  status: 'issued' | 'withheld';
  withheldReason: string | null;
  decidedReason: string | null;
  decidedByName: string | null;
  enrolmentNo: string;
  name: string;
  batchCode: string;
}
interface Duty {
  id: string;
  examDate: string;
  startsAt: string;
  endsAt: string;
  room: string;
  staffName: string;
  candidates: number;
}

const section = 'rounded-lg border border-line bg-white p-4';

export default function ExamSessionPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const s = useResource<Detail>(`/exam-sessions/${id}`);
  const tickets = useResource<{ data: Ticket[] }>(`/exam-sessions/${id}/hall-tickets`);
  const duties = useResource<{ data: Duty[] }>(`/exam-sessions/${id}/duties`);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const d = s.data;
  const terms = useResource<{ data: Term[] }>(d ? '/academic-terms?limit=200' : null);
  const rounds = useResource<{ data: Round[] }>(d ? `/reexam-rounds?institutionId=${d.institutionId}` : null);
  const reload = () => {
    s.reload();
    tickets.reload();
    duties.reload();
  };
  const act = async (fn: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (s.error) return <Alert>{errorText(s.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const draft = d.status === 'draft';

  return (
    <div className="max-w-5xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link href="/exam-sessions" className="text-sm text-brand underline">
            Exam sessions
          </Link>
          <h1 className="text-xl font-semibold text-navy">{d.name}</h1>
          <p className="text-sm text-muted">
            {d.code} · {d.termLabel} ·{' '}
            {d.reexamRoundName
              ? `re-exams: ${d.reexamRoundName}, for registered students; withholds while their fees are unpaid`
              : d.withholdForAttendance
                ? 'withholds for short attendance'
                : 'ignores attendance'}{' '}
            · {d.withholdForDues ? 'withholds for overdue fees' : 'ignores other fees'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {draft ? <Badge>Draft</Badge> : <Badge tone="good">Published</Badge>}
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
          {draft ? (
            <Button
              onClick={() =>
                act(async () => {
                  await api('POST', `/exam-sessions/${id}/publish`, { ifMatch: d.version });
                  return 'Published. Students can now see their timetable, seats and hall tickets, and have been told.';
                })
              }
            >
              Publish to students
            </Button>
          ) : null}
        </div>
      </div>
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}

      <Papers d={d} onChange={reload} />
      <Rooms d={d} onChange={reload} />

      <section aria-label="Hall tickets" className={section}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-navy">Hall tickets</h2>
          <Button
            variant="secondary"
            onClick={() =>
              act(async () => {
                const r = await post<{ created: number; changed: number; removed: number }>(`/exam-sessions/${id}/hall-tickets`);
                return `Hall tickets: ${r.created} made, ${r.changed} changed, ${r.removed} removed.`;
              })
            }
          >
            Make hall tickets
          </Button>
        </div>
        <p className="mb-2 text-sm text-muted">
          {d.issued} issued, {d.withheld} withheld. Making them again picks up new students and changes in attendance or fees, but leaves tickets you released or withheld by hand.
        </p>
        {tickets.data?.data.length ? (
          <div className="overflow-x-auto">
            <table aria-label="Hall tickets" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Number', 'Student', 'Batch', 'Status', ''].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tickets.data.data.map((t) => (
                  <tr key={t.id} aria-label={t.name}>
                    <td className="px-3 py-2 tabular-nums">{t.number}</td>
                    <td className="px-3 py-2">
                      {t.name} <span className="text-muted">({t.enrolmentNo})</span>
                    </td>
                    <td className="px-3 py-2">{t.batchCode}</td>
                    <td className="px-3 py-2">
                      {t.status === 'issued' ? <Badge tone="good">Issued</Badge> : <Badge tone="bad">Withheld</Badge>}
                      {t.withheldReason ? <span className="block text-xs text-muted">{t.withheldReason}</span> : null}
                      {t.decidedReason ? (
                        <span className="block text-xs text-muted">
                          By hand, {t.decidedByName}: {t.decidedReason}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {t.status === 'issued' ? (
                          <a className="text-brand underline" href={`/api/v1/hall-tickets/${t.id}/pdf`} download>
                            PDF
                          </a>
                        ) : null}
                        {can('exm.hall_ticket.release') ? (
                          <ConfirmAction
                            label={t.status === 'withheld' ? `Release ${t.number}` : `Withhold ${t.number}`}
                            title={t.status === 'withheld' ? `Release ${t.name}'s hall ticket` : `Withhold ${t.name}'s hall ticket`}
                            danger={t.status === 'issued'}
                            message={t.status === 'withheld' ? `Withheld because: ${t.withheldReason}. Say why it is released, for example the attendance was condoned.` : 'Say why it is withheld. The student sees this reason.'}
                            run={(reason) => api('POST', `/hall-tickets/${t.id}/${t.status === 'withheld' ? 'release' : 'withhold'}`, { body: { reason }, ifMatch: t.version })}
                            onDone={reload}
                          />
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section aria-label="Seating" className={section}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-navy">Seating</h2>
          <div className="flex items-center gap-3">
            <a className="text-sm text-brand underline" href={`/api/v1/exam-sessions/${id}/seating.pdf`} download>
              Download seating plan
            </a>
            <Button
              variant="secondary"
              onClick={() =>
                act(async () => {
                  const r = await post<{ sittings: { examDate: string; startsAt: string; candidates: number; rooms: number }[] }>(`/exam-sessions/${id}/seating`);
                  return `Seated: ${r.sittings.map((x) => `${x.examDate} ${x.startsAt}, ${x.candidates} candidates in ${x.rooms} rooms`).join('; ')}.`;
                })
              }
            >
              Plan seating
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted">
          Each sitting&apos;s candidates are seated room by room, taking turns between papers so neighbours write different ones. Plan again after changing papers, rooms or hall tickets.
        </p>
      </section>

      <Invigilators d={d} duties={duties.data?.data ?? []} onChange={reload} />

      <FormDialog
        open={editing}
        title={`Edit ${d.name}`}
        initial={{
          name: d.name,
          code: d.code,
          termId: d.termId,
          instructions: d.instructions,
          withholdForAttendance: String(d.withholdForAttendance),
          withholdForDues: String(d.withholdForDues),
          reexamRoundId: d.reexamRoundId ?? '',
        }}
        fields={SessionFields(
          (terms.data?.data ?? []).filter((t) => t.institutionId === d.institutionId),
          d.reexamRoundId ? [{ id: d.reexamRoundId, name: d.reexamRoundName ?? '' }, ...(rounds.data?.data ?? []).filter((r) => r.id !== d.reexamRoundId)] : (rounds.data?.data ?? []),
        )}
        submit={(x) => api('PATCH', `/exam-sessions/${id}`, { body: sessionBody(x), ifMatch: d.version })}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          reload();
        }}
      />
    </div>
  );
}

function Papers({ d, onChange }: { d: Detail; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subjects = useResource<Page<{ id: string; code: string; name: string }>>(open ? `/subjects?institutionId=${d.institutionId}&status=active&limit=200` : null);
  const batches = useResource<Page<{ id: string; code: string; name: string }>>(open ? `/batches?institutionId=${d.institutionId}&status=active&limit=200` : null);
  const [v, setV] = useState({ subjectId: '', examDate: '', startsAt: '10:00', endsAt: '13:00', batchIds: [] as string[] });
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/exam-sessions/${d.id}/papers`, v);
      setOpen(false);
      setV({ ...v, subjectId: '', batchIds: [] });
      onChange();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p: Paper) => {
    try {
      await api('DELETE', `/exam-sessions/${d.id}/papers/${p.id}`);
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label="Papers" className={section}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Papers</h2>
        {d.status === 'draft' ? <Button onClick={() => setOpen(true)}>Add paper</Button> : null}
      </div>
      {error && !open ? <Alert>{error}</Alert> : null}
      {d.papers.length ? (
        <div className="overflow-x-auto">
          <table aria-label="Papers" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                {['Date', 'Time', 'Paper', 'Batches', 'Candidates', 'Seated', ''].map((h) => (
                  <th key={h} className="px-3 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.papers.map((p) => (
                <tr key={p.id} aria-label={p.subjectCode}>
                  <td className="px-3 py-2">{p.examDate}</td>
                  <td className="px-3 py-2">
                    {p.startsAt} to {p.endsAt}
                  </td>
                  <td className="px-3 py-2">
                    {p.subjectCode} {p.subjectName}
                  </td>
                  <td className="px-3 py-2">{p.batches.map((b) => b.code).join(', ')}</td>
                  <td className="px-3 py-2 tabular-nums">{p.candidates}</td>
                  <td className="px-3 py-2 tabular-nums">{p.seated}</td>
                  <td className="px-3 py-2">
                    {d.status === 'draft' ? (
                      <button type="button" className="text-brand underline" aria-label={`Remove ${p.subjectCode}`} onClick={() => void remove(p)}>
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">No papers yet.</p>
      )}
      <Dialog open={open} title="Add paper" onClose={() => setOpen(false)}>
        <form onSubmit={save} className="space-y-3">
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Subject" required>
            {(fid) => (
              <Select id={fid} required value={v.subjectId} onChange={(e) => setV({ ...v, subjectId: e.target.value })}>
                <option value="">Select…</option>
                {(subjects.data?.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Batches that write it</legend>
            <div className="flex flex-wrap gap-3">
              {(batches.data?.data ?? []).map((b) => (
                <label key={b.id} className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={v.batchIds.includes(b.id)}
                    onChange={(e) => setV({ ...v, batchIds: e.target.checked ? [...v.batchIds, b.id] : v.batchIds.filter((x) => x !== b.id) })}
                  />
                  {b.code}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Date" required>
              {(fid) => <Input id={fid} type="date" required value={v.examDate} onChange={(e) => setV({ ...v, examDate: e.target.value })} />}
            </Field>
            <Field label="Starts" required>
              {(fid) => <Input id={fid} type="time" required value={v.startsAt} onChange={(e) => setV({ ...v, startsAt: e.target.value })} />}
            </Field>
            <Field label="Ends" required>
              {(fid) => <Input id={fid} type="time" required value={v.endsAt} onChange={(e) => setV({ ...v, endsAt: e.target.value })} />}
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Add paper
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}

function Rooms({ d, onChange }: { d: Detail; onChange: () => void }) {
  const rooms = useResource<Page<{ id: string; code: string; name: string; capacity: number | null }>>(`/rooms?institutionId=${d.institutionId}&status=active&limit=200`);
  const [picked, setPicked] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = picked ?? Object.fromEntries(d.rooms.map((r) => [r.roomId, String(r.seats)]));
  const save = async () => {
    setError(null);
    try {
      await api('PUT', `/exam-sessions/${d.id}/rooms`, {
        body: { rooms: Object.entries(current).map(([roomId, seats]) => ({ roomId, seats: seats ? Number(seats) : null })) },
      });
      setPicked(null);
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  const seats = d.rooms.reduce((n, r) => n + r.seats, 0);
  return (
    <section aria-label="Rooms" className={section}>
      <h2 className="mb-1 font-semibold text-navy">Rooms</h2>
      <p className="mb-2 text-sm text-muted">
        {d.rooms.length ? `${d.rooms.length} rooms, ${seats} seats per sitting.` : 'Choose the rooms candidates sit in and how many seats each offers for exams.'}
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <ul className="mb-3 space-y-1">
        {(rooms.data?.data ?? []).map((r) => {
          const on = r.id in current;
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => {
                    const next = { ...current };
                    if (e.target.checked) next[r.id] = r.capacity ? String(r.capacity) : '';
                    else delete next[r.id];
                    setPicked(next);
                  }}
                />
                {r.code} {r.name}
              </label>
              {on ? (
                <input
                  aria-label={`Seats in ${r.code}`}
                  type="number"
                  min={1}
                  className="w-20 rounded border border-line px-2 py-1"
                  value={current[r.id]}
                  onChange={(e) => setPicked({ ...current, [r.id]: e.target.value })}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      <Button variant="secondary" disabled={!picked} onClick={() => void save()}>
        Save rooms
      </Button>
    </section>
  );
}

function Invigilators({ d, duties, onChange }: { d: Detail; duties: Duty[]; onChange: () => void }) {
  const staff = useResource<{ data: { id: string; name: string }[] }>(`/exam-sessions/${d.id}/staff`);
  const [v, setV] = useState({ sitting: '', roomId: '', staffUserId: '' });
  const [error, setError] = useState<string | null>(null);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const [examDate, startsAt] = v.sitting.split(' ');
    try {
      await post(`/exam-sessions/${d.id}/duties`, { examDate, startsAt, roomId: v.roomId, staffUserId: v.staffUserId });
      setV({ ...v, staffUserId: '' });
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  const remove = async (x: Duty) => {
    try {
      await api('DELETE', `/exam-sessions/${d.id}/duties/${x.id}`);
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label="Invigilators" className={section}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Invigilators</h2>
        <a className="text-sm text-brand underline" href={`/api/v1/exam-sessions/${d.id}/duties.pdf`} download>
          Download duty list
        </a>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      <form onSubmit={add} className="mb-3 grid gap-2 sm:grid-cols-4 sm:items-end">
        <Field label="Sitting" required>
          {(fid) => (
            <Select id={fid} required value={v.sitting} onChange={(e) => setV({ ...v, sitting: e.target.value })}>
              <option value="">Select…</option>
              {d.sittings.map((s) => (
                <option key={`${s.examDate} ${s.startsAt}`} value={`${s.examDate} ${s.startsAt}`}>
                  {s.examDate} {s.startsAt} to {s.endsAt}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Room" required>
          {(fid) => (
            <Select id={fid} required value={v.roomId} onChange={(e) => setV({ ...v, roomId: e.target.value })}>
              <option value="">Select…</option>
              {d.rooms.map((r) => (
                <option key={r.roomId} value={r.roomId}>
                  {r.code}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Invigilator" required>
          {(fid) => (
            <Select id={fid} required value={v.staffUserId} onChange={(e) => setV({ ...v, staffUserId: e.target.value })}>
              <option value="">Select…</option>
              {(staff.data?.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit">Put on duty</Button>
      </form>
      {duties.length ? (
        <table aria-label="Duties" className="w-full text-sm">
          <thead className="bg-surface text-left text-muted">
            <tr>
              {['Sitting', 'Room', 'Invigilator', 'Candidates', ''].map((h) => (
                <th key={h} className="px-3 py-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {duties.map((x) => (
              <tr key={x.id}>
                <td className="px-3 py-2">
                  {x.examDate} {x.startsAt} to {x.endsAt}
                </td>
                <td className="px-3 py-2">{x.room}</td>
                <td className="px-3 py-2">{x.staffName}</td>
                <td className="px-3 py-2 tabular-nums">{x.candidates}</td>
                <td className="px-3 py-2">
                  <button type="button" className="text-brand underline" aria-label={`Take ${x.staffName} off ${x.room}`} onClick={() => void remove(x)}>
                    Take off
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-sm text-muted">No one on duty yet.</p>
      )}
    </section>
  );
}
