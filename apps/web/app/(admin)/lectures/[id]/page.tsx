'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { classLabel, type Lecture, LectureBadge, kindLabels } from '@/components/teaching';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Register {
  lecture: Lecture;
  statusCodes: { id: string; code: string; label: string; kind: string }[];
  roster: { enrolmentId: string; enrolmentNo: string; divisionCode: string | null; name: string; statusCodeId: string | null; source: string | null }[];
  window: { hours: number | null; closesAt: string | null; started: boolean; open: boolean };
  pendingCorrections: { enrolmentId: string; toStatusCodeId: string }[];
  canMark: boolean;
}
type Option = { value: string; label: string };
const when = (ts: string) => new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export default function LecturePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const lec = useResource<Lecture>(`/lectures/${id}`);
  const canSeeRegister = can('att.mark.own') || can('att.mark.any') || can('att.report.view') || can('att.correction.approve');
  const reg = useResource<Register>(canSeeRegister ? `/lectures/${id}/attendance` : null);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [topic, setTopic] = useState('');
  const [planItem, setPlanItem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | 'reschedule' | 'substitute' | { enrolmentId: string; name: string }>(null);
  const [staff, setStaff] = useState<Option[]>([]);
  const [rooms, setRooms] = useState<Option[]>([]);

  const roster = reg.data?.roster;
  useEffect(() => {
    if (!roster) return;
    setMarks(Object.fromEntries(roster.map((r) => [r.enrolmentId, r.statusCodeId ?? ''])));
  }, [roster]);
  const planned = useResource<{ items: { id: string; seq: number; title: string; plannedOn: string; coveredOn: string | null }[] }>(
    lec.data && (can('tt.plan.own') || can('tt.plan.approve')) ? `/teaching-assignments/${lec.data.assignmentId}/plan` : null,
  );
  const planItems = planned.data?.items ?? [];
  const institutionId = lec.data?.institutionId;
  const manage = can('tt.timetable.manage');
  useEffect(() => {
    if (!institutionId || !manage) return;
    get<{ data: { id: string; displayName: string }[] }>(`/teaching-staff?institutionId=${institutionId}`)
      .then((r) => setStaff(r.data.map((u) => ({ value: u.id, label: u.displayName }))))
      .catch(() => setStaff([]));
    get<Page<{ id: string; code: string; name: string }>>(`/rooms?institutionId=${institutionId}&status=active&limit=200`)
      .then((r) => setRooms(r.data.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))))
      .catch(() => setRooms([]));
  }, [institutionId, manage]);

  if (lec.error) return <Alert>{lec.error.status === 404 ? 'This lecture does not exist or is outside your access.' : errorText(lec.error)}</Alert>;
  if (!lec.data) return <p className="text-sm text-muted">Loading…</p>;
  const l = lec.data;
  const r = reg.data;
  const editable = !!r && r.canMark && r.window.open && l.status !== 'cancelled';
  const code = new Map((r?.statusCodes ?? []).map((c) => [c.id, c]));
  const present = r?.statusCodes.find((c) => c.kind === 'present');
  const pending = new Map((r?.pendingCorrections ?? []).map((p) => [p.enrolmentId, p.toStatusCodeId]));
  const reload = () => {
    lec.reload();
    reg.reload();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!r) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/lectures/${id}/attendance`, {
        body: {
          topicCovered: topic.trim() || undefined,
          planItemId: planItem || undefined,
          marks: Object.entries(marks)
            .filter(([, v]) => v)
            .map(([enrolmentId, statusCodeId]) => ({ enrolmentId, statusCodeId })),
        },
      });
      setNotice('Attendance saved.');
      setTopic('');
      setPlanItem('');
      reload();
      planned.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/lectures" className="text-brand hover:underline">
          Lectures
        </Link>
      </p>
      <PageHeader
        title={`${l.subjectCode} ${kindLabels[l.kind]} · ${l.subjectName}`}
        description={`${l.lectureNo} · ${classLabel(l)} · ${l.lectureDate}, ${l.startTime}–${l.endTime}${l.roomCode ? ` · Room ${l.roomCode}` : ''} · ${l.facultyName}${l.facultyUserId !== l.scheduledFacultyUserId ? ' (substitute)' : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <LectureBadge status={l.status} />
            {manage && l.status === 'scheduled' ? (
              <>
                <Button variant="secondary" onClick={() => setDialog('reschedule')}>
                  Reschedule
                </Button>
                <Button variant="secondary" onClick={() => setDialog('substitute')}>
                  Substitute
                </Button>
                <ConfirmAction
                  label="Cancel lecture"
                  title="Cancel lecture"
                  danger
                  message="The lecture will not count towards attendance. Give the reason; it is recorded."
                  run={(reason) => api('POST', `/lectures/${id}/cancel`, { ifMatch: l.version, body: { reason: reason || '' } })}
                  onDone={reload}
                />
              </>
            ) : null}
          </div>
        }
      />
      {l.topicCovered ? (
        <p className="mb-4 text-sm">
          Topic covered: {l.topicCovered}
          {l.planItemTitle ? <span className="text-muted"> (teaching plan: {l.planItemTitle})</span> : null}
        </p>
      ) : null}
      {l.status === 'cancelled' && l.note ? <Alert tone="warning">Cancelled: {l.note}</Alert> : null}
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}

      {r ? (
        <section aria-label="Attendance register" className="rounded-lg border border-line bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div>
              <h2 className="font-semibold text-navy">Attendance</h2>
              <p className="text-xs text-muted">
                {r.window.hours === null
                  ? 'The marking window has not been set for this institution.'
                  : !r.window.started
                    ? 'Attendance can be marked once the lecture starts.'
                    : r.window.open
                      ? `Marking is open until ${when(r.window.closesAt!)}.`
                      : `Marking closed on ${when(r.window.closesAt!)}. Changes now need a correction request.`}
              </p>
            </div>
            <Link href={`/attendance?assignmentId=${l.assignmentId}`} className="text-sm text-brand hover:underline">
              Class attendance so far
            </Link>
          </div>
          <form onSubmit={save}>
            {editable ? (
              <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
                {planItems.length ? (
                  <div className="min-w-64">
                    <Field label="From the teaching plan">
                      {(fid) => (
                        <Select id={fid} value={planItem} onChange={(e) => setPlanItem(e.target.value)}>
                          <option value="">{l.planItemId ? 'Keep as marked' : 'Not from the plan'}</option>
                          {planItems.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.seq}. {i.title}
                              {i.coveredOn ? ' (covered)' : ''}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </div>
                ) : null}
                <div className="min-w-72 flex-1">
                  <Field label="Topic covered" required={l.status === 'scheduled' && !planItem}>
                    {(fid) => <Input id={fid} value={topic} required={l.status === 'scheduled' && !planItem} placeholder={planItem ? 'The plan entry, unless you say otherwise' : undefined} onChange={(e) => setTopic(e.target.value)} />}
                  </Field>
                </div>
                {present ? (
                  <Button type="button" variant="secondary" onClick={() => setMarks(Object.fromEntries(r.roster.map((s) => [s.enrolmentId, present.id])))}>
                    Mark everyone {present.label.toLowerCase()}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <table className="w-full text-sm">
              <thead className="text-left text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Student</th>
                  <th className="px-4 py-2 font-medium">Enrolment no.</th>
                  <th className="px-4 py-2 font-medium">Mark</th>
                </tr>
              </thead>
              <tbody>
                {r.roster.map((s) => (
                  <tr key={s.enrolmentId} className="border-t border-line">
                    <td className="px-4 py-2 font-medium">{s.name}</td>
                    <td className="px-4 py-2 font-mono text-xs">{s.enrolmentNo}</td>
                    <td className="px-4 py-2">
                      {editable ? (
                        <Select aria-label={`Mark for ${s.name}`} required value={marks[s.enrolmentId] ?? ''} onChange={(e) => setMarks({ ...marks, [s.enrolmentId]: e.target.value })} className="w-52">
                          <option value="">Not marked</option>
                          {r.statusCodes.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.code} · {c.label}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <span className="flex flex-wrap items-center gap-2">
                          {s.statusCodeId ? `${code.get(s.statusCodeId)?.code} · ${code.get(s.statusCodeId)?.label}` : 'Not marked'}
                          {pending.has(s.enrolmentId) ? (
                            <span className="text-xs text-warn">Correction to {code.get(pending.get(s.enrolmentId)!)?.code} pending</span>
                          ) : r.canMark && l.status === 'completed' && !r.window.open && (can('att.correction.request') || can('att.mark.any')) ? (
                            <Button type="button" variant="ghost" onClick={() => setDialog({ enrolmentId: s.enrolmentId, name: s.name })}>
                              Request correction
                            </Button>
                          ) : null}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {r.roster.length === 0 ? <p className="px-4 py-3 text-sm text-muted">No students in this class.</p> : null}
            {editable && r.roster.length ? (
              <div className="flex justify-end border-t border-line px-4 py-3">
                <Button type="submit" busy={busy}>
                  {l.status === 'scheduled' ? 'Save attendance and complete lecture' : 'Save changes'}
                </Button>
              </div>
            ) : null}
          </form>
        </section>
      ) : reg.error ? (
        <Alert>{errorText(reg.error)}</Alert>
      ) : null}

      <FormDialog
        open={dialog === 'reschedule'}
        title="Reschedule lecture"
        fields={[
          { name: 'lectureDate', label: 'Date', type: 'date', required: true },
          { name: 'startTime', label: 'Starts', required: true, hint: '24-hour, e.g. 09:00' },
          { name: 'endTime', label: 'Ends', required: true },
          { name: 'roomId', label: 'Room', type: 'select', options: rooms },
          { name: 'reason', label: 'Reason (saved in the audit log)' },
        ]}
        initial={{ lectureDate: l.lectureDate, startTime: l.startTime, endTime: l.endTime, roomId: l.roomId ?? '' }}
        submit={(v) =>
          api('PATCH', `/lectures/${id}`, {
            ifMatch: l.version,
            reason: v.reason?.trim() || undefined,
            body: { lectureDate: v.lectureDate, startTime: v.startTime.trim(), endTime: v.endTime.trim(), roomId: v.roomId || null },
          })
        }
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <FormDialog
        open={dialog === 'substitute'}
        title="Substitute teacher"
        fields={[
          { name: 'facultyUserId', label: 'Teacher for this lecture', type: 'select', required: true, options: staff },
          { name: 'reason', label: 'Reason (saved in the audit log)' },
        ]}
        initial={{ facultyUserId: l.facultyUserId }}
        submit={(v) => api('PATCH', `/lectures/${id}`, { ifMatch: l.version, reason: v.reason?.trim() || undefined, body: { facultyUserId: v.facultyUserId } })}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <FormDialog
        open={typeof dialog === 'object' && dialog !== null}
        title={typeof dialog === 'object' && dialog ? `Request a correction for ${dialog.name}` : 'Request a correction'}
        intro={<p className="text-sm text-muted">Someone with approval rights reviews the request. The mark changes only when it is approved.</p>}
        fields={[
          { name: 'toStatusCodeId', label: 'Correct mark', type: 'select', required: true, options: (r?.statusCodes ?? []).map((c) => ({ value: c.id, label: `${c.code} · ${c.label}` })) },
          { name: 'reason', label: 'Reason', required: true, hint: 'For example, the medical certificate received' },
        ]}
        submitLabel="Send request"
        submit={(v) =>
          typeof dialog === 'object' && dialog
            ? post('/attendance-corrections', { lectureId: id, enrolmentId: dialog.enrolmentId, toStatusCodeId: v.toStatusCodeId, reason: v.reason.trim() })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          setNotice('Correction requested.');
          reload();
        }}
      />
    </div>
  );
}
