'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { type ClassChoice, ClassPicker, kindLabels, weekdays } from '@/components/teaching';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { api, get, type Page, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Slot {
  id: string;
  assignmentId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  roomCode: string | null;
  subjectCode: string;
  subjectName: string;
  kind: string;
  divisionCode: string | null;
  facultyName: string;
}
interface Assignment {
  id: string;
  version: number;
  subjectCode: string;
  subjectName: string;
  kind: string;
  divisionId: string | null;
  divisionCode: string | null;
  facultyUserId: string;
  facultyName: string;
  status: string;
}
type Option = { value: string; label: string };
type DialogState = null | { kind: 'assign' } | { kind: 'slot' | 'teacher'; a: Assignment } | { kind: 'generate' };

export default function TimetablePage() {
  const { can } = useSession();
  const [cls, setCls] = useState<ClassChoice>({ term: null, batchId: '', divisionId: '' });
  const ready = !!cls.term && !!cls.batchId;
  const grid = useResource<{ data: Slot[] }>(ready ? `/timetable${query({ termId: cls.term!.id, batchId: cls.batchId, divisionId: cls.divisionId })}` : null);
  const assignments = useResource<Page<Assignment>>(ready ? `/teaching-assignments${query({ termId: cls.term!.id, batchId: cls.batchId, limit: 200 })}` : null);
  const [subjects, setSubjects] = useState<Option[]>([]);
  const [staff, setStaff] = useState<Option[]>([]);
  const [rooms, setRooms] = useState<Option[]>([]);
  const [divisions, setDivisions] = useState<Option[]>([]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manage = can('tt.timetable.manage');

  // Options for the dialogs: the class curriculum for the term's period, teachers and rooms of the institution.
  useEffect(() => {
    if (!ready || !manage) return;
    const term = cls.term!;
    get<{ programmeVersionId: string; divisions: { id: string; code: string; status: string }[] }>(`/batches/${cls.batchId}`)
      .then(async (b) => {
        setDivisions(b.divisions.filter((d) => d.status === 'active').map((d) => ({ value: d.id, label: `Division ${d.code}` })));
        const st = await get<{ periods: { seqNo: number; subjects: { subjectId: string; code: string; name: string }[] }[] }>(
          `/programme-versions/${b.programmeVersionId}/structure`,
        );
        setSubjects(
          st.periods
            .filter((p) => term.periodSeq === null || p.seqNo === term.periodSeq)
            .flatMap((p) => p.subjects)
            .map((s) => ({ value: s.subjectId, label: `${s.code} · ${s.name}` })),
        );
      })
      .catch((e) => setError(errorText(e)));
    get<{ data: { id: string; displayName: string }[] }>(`/teaching-staff?institutionId=${term.institutionId}`)
      .then((r) => setStaff(r.data.map((u) => ({ value: u.id, label: u.displayName }))))
      .catch(() => setStaff([]));
    get<Page<{ id: string; code: string; name: string }>>(`/rooms?institutionId=${term.institutionId}&status=active&limit=200`)
      .then((r) => setRooms(r.data.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))))
      .catch(() => setRooms([]));
  }, [ready, manage, cls.term, cls.batchId]);

  const reload = () => {
    grid.reload();
    assignments.reload();
  };
  const done = () => {
    setDialog(null);
    reload();
  };
  const removeSlot = async (id: string) => {
    setError(null);
    try {
      await api('DELETE', `/timetable-slots/${id}`);
      reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const slots = grid.data?.data ?? [];
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => d <= 6 || slots.some((s) => s.weekday === d));

  return (
    <div>
      <PageHeader
        title="Timetable"
        description="Who teaches what to each class, and the weekly slots. Generating the timetable creates the dated lectures, skipping holidays."
        actions={
          manage && ready ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setDialog({ kind: 'generate' })}>
                Generate lectures
              </Button>
              <Button onClick={() => setDialog({ kind: 'assign' })}>Assign a teacher</Button>
            </div>
          ) : null
        }
      />
      <ClassPicker value={cls} onChange={setCls} />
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
      {!ready ? <EmptyState title="Choose a term and a batch">The weekly timetable and teaching assignments appear here.</EmptyState> : null}

      {ready ? (
        <section aria-label="Weekly timetable" className="mb-6 overflow-x-auto">
          <div className="grid min-w-[56rem] gap-2" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
            {days.map((d) => (
              <div key={d} aria-label={weekdays[d]} role="group" className="rounded-lg border border-line bg-white">
                <h3 className="border-b border-line px-3 py-2 text-sm font-semibold text-navy">{weekdays[d]}</h3>
                <ul className="space-y-2 p-2">
                  {slots
                    .filter((s) => s.weekday === d)
                    .map((s) => (
                      <li key={s.id} className="rounded-md bg-surface p-2 text-xs">
                        <div className="font-semibold">
                          {s.startTime}–{s.endTime} {s.subjectCode}
                        </div>
                        <div>
                          {kindLabels[s.kind]}
                          {s.divisionCode ? ` · Div ${s.divisionCode}` : ''}
                          {s.roomCode ? ` · ${s.roomCode}` : ''}
                        </div>
                        <div className="text-muted">{s.facultyName}</div>
                        {manage ? (
                          <button
                            type="button"
                            className="mt-1 text-danger hover:underline"
                            aria-label={`Remove ${weekdays[d]} ${s.startTime} ${s.subjectCode}`}
                            onClick={() => removeSlot(s.id)}
                          >
                            Remove
                          </button>
                        ) : null}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {ready ? (
        <section aria-label="Teaching assignments">
          <h2 className="mb-2 font-semibold text-navy">Teaching assignments</h2>
          {assignments.data?.data.length === 0 ? <p className="text-sm text-muted">No subjects assigned yet.</p> : null}
          {assignments.data?.data.length ? (
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">Subject</th>
                    <th className="px-4 py-2 font-medium">Class</th>
                    <th className="px-4 py-2 font-medium">Teacher</th>
                    <th className="px-4 py-2 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {assignments.data.data.map((a) => (
                    <tr key={a.id} className="border-t border-line">
                      <td className="px-4 py-2">
                        <span className="font-medium">{a.subjectCode}</span> {a.subjectName} · {kindLabels[a.kind]}
                      </td>
                      <td className="px-4 py-2">{a.divisionCode ? `Division ${a.divisionCode}` : 'Whole batch'}</td>
                      <td className="px-4 py-2">{a.facultyName}</td>
                      <td className="px-4 py-2 text-right">
                        <Link href={`/attendance?assignmentId=${a.id}`} className="mr-3 text-brand hover:underline">
                          Attendance
                        </Link>
                        {manage ? (
                          <>
                            <Button variant="ghost" onClick={() => setDialog({ kind: 'slot', a })}>
                              Add slot
                            </Button>
                            <Button variant="ghost" onClick={() => setDialog({ kind: 'teacher', a })}>
                              Change teacher
                            </Button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      <FormDialog
        open={dialog?.kind === 'assign'}
        title="Assign a teacher"
        fields={[
          { name: 'subjectId', label: 'Subject', type: 'select', required: true, options: subjects, hint: 'From the curriculum for this term' },
          { name: 'kind', label: 'Session type', type: 'select', required: true, options: Object.entries(kindLabels).map(([value, label]) => ({ value, label })) },
          { name: 'divisionId', label: 'Division', type: 'select', options: divisions, hint: 'Leave unset for the whole batch' },
          { name: 'facultyUserId', label: 'Teacher', type: 'select', required: true, options: staff },
        ]}
        initial={{ kind: 'lecture', divisionId: cls.divisionId }}
        submitLabel="Assign"
        submit={(v) =>
          post('/teaching-assignments', {
            termId: cls.term!.id, batchId: cls.batchId, divisionId: v.divisionId || null, subjectId: v.subjectId, kind: v.kind, facultyUserId: v.facultyUserId,
          })
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'slot'}
        title={dialog?.kind === 'slot' ? `Add a weekly slot for ${dialog.a.subjectCode}` : 'Add slot'}
        fields={[
          { name: 'weekday', label: 'Day', type: 'select', required: true, options: weekdays.slice(1).map((d, i) => ({ value: String(i + 1), label: d })) },
          { name: 'startTime', label: 'Starts', type: 'text', required: true, hint: '24-hour, e.g. 09:00' },
          { name: 'endTime', label: 'Ends', type: 'text', required: true, hint: '24-hour, e.g. 10:00' },
          { name: 'roomId', label: 'Room', type: 'select', options: rooms },
        ]}
        submitLabel="Add slot"
        submit={(v) =>
          dialog?.kind === 'slot'
            ? post(`/teaching-assignments/${dialog.a.id}/slots`, {
                weekday: Number(v.weekday), startTime: v.startTime.trim(), endTime: v.endTime.trim(), roomId: v.roomId || null,
              })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'teacher'}
        title="Change teacher"
        intro={<p className="text-sm text-muted">Future lectures move to the new teacher, except any already given to a substitute.</p>}
        fields={[{ name: 'facultyUserId', label: 'Teacher', type: 'select', required: true, options: staff }]}
        initial={dialog?.kind === 'teacher' ? { facultyUserId: dialog.a.facultyUserId } : {}}
        submit={(v) =>
          dialog?.kind === 'teacher'
            ? api('PATCH', `/teaching-assignments/${dialog.a.id}`, { ifMatch: dialog.a.version, body: { facultyUserId: v.facultyUserId } })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'generate'}
        title="Generate lectures"
        intro={
          <p className="text-sm text-muted">
            Creates a dated lecture for every weekly slot of this batch, skipping holidays and vacations on the calendar. Running it again only adds what is
            missing.
          </p>
        }
        fields={[
          { name: 'from', label: 'From', type: 'date', hint: 'Leave empty for the start of the term' },
          { name: 'to', label: 'To', type: 'date', hint: 'Leave empty for the end of the term' },
        ]}
        submitLabel="Generate"
        submit={async (v) => {
          const r = await post<{ created: number; skippedHolidays: number; alreadyThere: number }>(`/academic-terms/${cls.term!.id}/generate-lectures`, {
            batchId: cls.batchId, from: v.from || undefined, to: v.to || undefined,
          });
          setNotice(`${r.created} lectures created, ${r.skippedHolidays} skipped for holidays, ${r.alreadyThere} already there.`);
        }}
        onClose={() => setDialog(null)}
        onDone={done}
      />
    </div>
  );
}
