'use client';

import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface WindowRow {
  id: string;
  version: number;
  batchId: string;
  batchCode: string;
  batchName: string;
  periodSeq: number;
  periodLabel: string;
  opensOn: string;
  closesOn: string;
  choicesPerGroup: number;
  registered: number;
}
interface WindowDetail extends WindowRow {
  seats: Record<string, number>;
  groups: string[];
  incomplete: number;
  subjects: { subjectId: string; code: string; name: string; group: string; credits: number; registered: number; waiting: number; seats: number | null; prerequisites: string[];
    minimum: number | null; withdrawn: { reason: string; students: number; at: string; by: string | null } | null }[];
  students: {
    enrolmentId: string;
    enrolmentNo: string;
    name: string;
    complete: boolean;
    choices: { id: string; subjectId: string; group: string; source: string; waiverReason: string | null }[];
  }[];
}

const date = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });

/** Elective registration windows per batch and period, seats per subject, and each student's choices. */
export default function ElectivesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const { can } = useSession();
  const manage = can('stu.enrolment.manage');
  const list = useResource<{ data: WindowRow[] }>(institutionId ? `/elective-windows?institutionId=${institutionId}` : null);
  const [chosen, setChosen] = useState<string | null>(null);
  const detail = useResource<WindowDetail>(chosen ? `/elective-windows/${chosen}` : null);
  const [batches, setBatches] = useState<{ id: string; code: string; name: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ batchId: '', periodSeq: '1', opensOn: '', closesOn: '', choicesPerGroup: '1' });
  const [seats, setSeats] = useState<Record<string, string>>({});
  const [minimums, setMinimums] = useState<Record<string, string>>({});
  const [registering, setRegistering] = useState(false);
  const [reg, setReg] = useState({ enrolmentId: '', subjectId: '', waiverReason: '' });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!institutionId) return;
    get<Page<{ id: string; code: string; name: string }>>(`/batches?institutionId=${institutionId}&status=active&limit=200`)
      .then((r) => setBatches(r.data))
      .catch(() => setBatches([]));
  }, [institutionId]);
  const w = detail.data;
  useEffect(() => {
    if (w) setSeats(Object.fromEntries(w.subjects.map((s) => [s.subjectId, s.seats === null ? '' : String(s.seats)])));
    if (w) setMinimums(Object.fromEntries(w.subjects.map((s) => [s.subjectId, s.minimum === null ? '' : String(s.minimum)])));
  }, [w]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const reload = () => {
    detail.reload();
    list.reload();
  };

  return (
    <div>
      <PageHeader
        title="Electives"
        description="Open a window for a batch to choose the electives of a period. Students choose on their phone; the office can register anyone, even after the window closes."
        actions={manage && institutionId ? <Button onClick={() => setCreating(true)}>New window</Button> : null}
      />
      {picker}
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}

      <section aria-label="Windows" className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-muted">
            <tr>
              <th className="px-3 py-2">Batch</th>
              <th className="px-3 py-2">Period</th>
              <th className="px-3 py-2">Open</th>
              <th className="px-3 py-2">Students registered</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {(list.data?.data ?? []).map((r) => (
              <tr key={r.id} className="border-t border-line">
                <td className="px-3 py-2">{r.batchCode}</td>
                <td className="px-3 py-2">{r.periodLabel}</td>
                <td className="px-3 py-2">
                  {date(r.opensOn)} to {date(r.closesOn)}
                </td>
                <td className="px-3 py-2">{r.registered}</td>
                <td className="px-3 py-2 text-right">
                  <Button variant="secondary" onClick={() => setChosen(r.id)}>
                    Open {r.batchCode} {r.periodLabel}
                  </Button>
                </td>
              </tr>
            ))}
            {list.data && !list.data.data.length ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-muted">
                  No elective windows yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      {w ? (
        <>
          <section aria-label="Subjects" className="mb-6 rounded-lg border border-line bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-navy">
                {w.batchCode} · {w.periodLabel}: {w.choicesPerGroup} per group, {date(w.opensOn)} to {date(w.closesOn)}
              </h2>
              {manage ? (
                <Button
                  variant="secondary"
                  busy={busy}
                  onClick={() =>
                    run(async () => {
                      const numbers = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
                      await api('PATCH', `/elective-windows/${w.id}`, { ifMatch: w.version, body: { seats: numbers(seats), minimums: numbers(minimums) } });
                      reload();
                    }, 'Seats saved.')
                  }
                >
                  Save seats and minimums
                </Button>
              ) : null}
            </div>
            <table className="w-full text-sm">
              <thead className="text-left text-muted">
                <tr>
                  <th className="py-1">Group</th>
                  <th className="py-1">Subject</th>
                  <th className="py-1">Prerequisites</th>
                  <th className="py-1">Registered</th>
                  <th className="py-1">Seats (blank for no limit)</th>
                  <th className="py-1">Fewest students to run</th>
                </tr>
              </thead>
              <tbody>
                {w.subjects.map((s) => (
                  <tr key={s.subjectId} className="border-t border-line">
                    <td className="py-1">{s.group || '—'}</td>
                    <td className="py-1">
                      {s.code} · {s.name}
                    </td>
                    <td className="py-1">{s.prerequisites.join(', ') || '—'}</td>
                    <td className="py-1">
                      {s.registered}
                      {s.waiting ? <span className="text-muted"> · {s.waiting} waiting</span> : null}
                    </td>
                    <td className="py-1">
                      <Input
                        aria-label={`Seats: ${s.code}`}
                        type="number"
                        min={0}
                        className="w-24"
                        disabled={!manage}
                        value={seats[s.subjectId] ?? ''}
                        onChange={(e) => setSeats({ ...seats, [s.subjectId]: e.target.value })}
                      />
                    </td>
                    <td className="py-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          aria-label={`Minimum: ${s.code}`}
                          type="number"
                          min={1}
                          className="w-24"
                          disabled={!manage || !!s.withdrawn}
                          value={minimums[s.subjectId] ?? ''}
                          onChange={(e) => setMinimums({ ...minimums, [s.subjectId]: e.target.value })}
                        />
                        {s.withdrawn ? (
                          <>
                            <Badge tone="bad">Withdrawn</Badge>
                            <span className="text-xs text-muted">{s.withdrawn.reason}</span>
                            {manage ? (
                              <Button variant="ghost" disabled={busy} onClick={() => run(async () => (await post(`/elective-windows/${w.id}/subjects/${s.subjectId}/reoffer`), reload()), `${s.code} is offered again.`)}>
                                Offer again
                              </Button>
                            ) : null}
                          </>
                        ) : s.minimum !== null && s.registered < s.minimum ? (
                          <>
                            <Badge tone="warn">{s.minimum - s.registered} short</Badge>
                            {manage ? (
                              <ConfirmAction
                                label={`Withdraw ${s.code}`}
                                title={`Withdraw ${s.code} ${s.name}`}
                                danger
                                message={`${s.registered} of the ${s.minimum} students needed chose it. Their registrations are dropped and they are told to choose another elective.`}
                                run={(reason) => post(`/elective-windows/${w.id}/withdraw-subject`, { subjectId: s.subjectId, reason })}
                                onDone={reload}
                              />
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section aria-label="Students" className="mb-6 rounded-lg border border-line bg-white p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold text-navy">
                Students · {w.incomplete} still to choose
              </h2>
              {manage ? (
                <Button
                  onClick={() => {
                    setReg({ enrolmentId: '', subjectId: '', waiverReason: '' });
                    setRegistering(true);
                  }}
                >
                  Register a student
                </Button>
              ) : null}
            </div>
            <table className="w-full text-sm">
              <thead className="text-left text-muted">
                <tr>
                  <th className="py-1">Student</th>
                  <th className="py-1">Choices</th>
                  <th className="py-1">Status</th>
                </tr>
              </thead>
              <tbody>
                {w.students.map((st) => (
                  <tr key={st.enrolmentId} aria-label={st.name} className="border-t border-line align-top">
                    <td className="py-2">
                      {st.name}
                      <div className="text-xs text-muted">{st.enrolmentNo}</div>
                    </td>
                    <td className="py-2">
                      <ul className="space-y-1">
                        {st.choices.map((c) => {
                          const sub = w.subjects.find((s) => s.subjectId === c.subjectId);
                          return (
                            <li key={c.id} className="flex flex-wrap items-center gap-2">
                              <span>{sub?.code ?? '?'}</span>
                              {c.source === 'office' ? <span className="text-xs text-muted">by the office</span> : c.source === 'waitlist' ? <span className="text-xs text-muted">from the waitlist</span> : null}
                              {c.waiverReason ? <span className="text-xs text-muted">prerequisite waived: {c.waiverReason}</span> : null}
                              {manage ? (
                                <Button
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => run(async () => (await post(`/subject-registrations/${c.id}/withdraw`), reload()), `${sub?.code} dropped for ${st.name}.`)}
                                >
                                  Drop {sub?.code}
                                </Button>
                              ) : null}
                            </li>
                          );
                        })}
                        {!st.choices.length ? <li className="text-muted">None yet</li> : null}
                      </ul>
                    </td>
                    <td className="py-2">{st.complete ? <Badge tone="good">Complete</Badge> : <Badge tone="warn">To choose</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}

      <Dialog open={creating} title="New elective window" onClose={() => setCreating(false)}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            let id = '';
            const ok = await run(async () => {
              id = (
                await post<{ id: string }>('/elective-windows', {
                  batchId: draft.batchId, periodSeq: Number(draft.periodSeq), opensOn: draft.opensOn, closesOn: draft.closesOn,
                  choicesPerGroup: Number(draft.choicesPerGroup),
                })
              ).id;
            }, 'Elective window created.');
            if (ok) {
              setCreating(false);
              list.reload();
              setChosen(id);
            }
          }}
        >
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Batch" required>
            {(id) => (
              <Select id={id} required value={draft.batchId} onChange={(e) => setDraft({ ...draft, batchId: e.target.value })}>
                <option value="">Select…</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Period number" required hint="The semester or year whose electives they choose">
            {(id) => <Input id={id} type="number" min={1} max={40} required value={draft.periodSeq} onChange={(e) => setDraft({ ...draft, periodSeq: e.target.value })} />}
          </Field>
          <Field label="Opens" required>
            {(id) => <Input id={id} type="date" required value={draft.opensOn} onChange={(e) => setDraft({ ...draft, opensOn: e.target.value })} />}
          </Field>
          <Field label="Closes" required>
            {(id) => <Input id={id} type="date" required value={draft.closesOn} onChange={(e) => setDraft({ ...draft, closesOn: e.target.value })} />}
          </Field>
          <Field label="Subjects to choose from each group" required>
            {(id) => (
              <Input id={id} type="number" min={1} max={10} required value={draft.choicesPerGroup} onChange={(e) => setDraft({ ...draft, choicesPerGroup: e.target.value })} />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Create
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={registering} title="Register a student for an elective" onClose={() => setRegistering(false)}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(
              async () =>
                post(`/elective-windows/${w!.id}/registrations`, {
                  enrolmentId: reg.enrolmentId, subjectId: reg.subjectId, waiverReason: reg.waiverReason.trim() || undefined,
                }),
              'Registered.',
            );
            if (ok) {
              setRegistering(false);
              reload();
            }
          }}
        >
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Student" required>
            {(id) => (
              <Select id={id} required value={reg.enrolmentId} onChange={(e) => setReg({ ...reg, enrolmentId: e.target.value })}>
                <option value="">Select…</option>
                {w?.students.map((s) => (
                  <option key={s.enrolmentId} value={s.enrolmentId}>
                    {s.name} ({s.enrolmentNo})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Subject" required>
            {(id) => (
              <Select id={id} required value={reg.subjectId} onChange={(e) => setReg({ ...reg, subjectId: e.target.value })}>
                <option value="">Select…</option>
                {w?.subjects.map((s) => (
                  <option key={s.subjectId} value={s.subjectId}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Waive prerequisites: reason" hint="Only if the student has not passed a prerequisite">
            {(id) => <Input id={id} maxLength={500} value={reg.waiverReason} onChange={(e) => setReg({ ...reg, waiverReason: e.target.value })} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRegistering(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Register
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
