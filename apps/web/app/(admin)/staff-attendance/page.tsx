'use client';

import { useEffect, useMemo, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InstitutionPicker, useInstitution } from '@/components/privacy';
import { type AttendanceCell, type AttendanceDay, type AttendanceStatus, type AttendanceTotals, cellText, STATUS_LABEL, thisMonth, todayIst } from '@/components/staff-attendance';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';

interface StaffRow {
  id: string;
  name: string;
  employeeCode: string;
  designation: string;
  departmentName: string | null;
  joinedOn: string;
  relievedOn: string | null;
  cells: Record<string, AttendanceCell>;
  totals: AttendanceTotals;
}
interface Register {
  month: string;
  today: string;
  days: AttendanceDay[];
  staff: StaffRow[];
  canMark: boolean;
}

function MarkDay({ institutionId, reg, onSaved }: { institutionId: string; reg: Register; onSaved: () => void }) {
  const [date, setDate] = useState(() => (reg.today.startsWith(reg.month) ? reg.today : reg.days.findLast((d) => !d.off)?.date ?? reg.days[0].date));
  const [v, setV] = useState<Record<string, { status: AttendanceStatus | ''; note: string }>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const inService = (s: StaffRow) => date >= s.joinedOn && (!s.relievedOn || date <= s.relievedOn);
  const onLeave = (s: StaffRow) => !!s.cells[date]?.leave && !s.cells[date]?.halfLeave;
  const markable = reg.staff.filter((s) => inService(s) && !onLeave(s));
  useEffect(() => {
    const init: Record<string, { status: AttendanceStatus | ''; note: string }> = {};
    for (const s of reg.staff) init[s.id] = { status: s.cells[date]?.status ?? '', note: s.cells[date]?.note ?? '' };
    setV(init);
    setReason('');
  }, [date, reg]);
  const changing = markable.some((s) => s.cells[date]?.status && (v[s.id]?.status !== s.cells[date]?.status || (v[s.id]?.note || null) !== (s.cells[date]?.note ?? null)));
  const day = reg.days.find((d) => d.date === date);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const marks = markable.filter((s) => v[s.id]?.status).map((s) => ({ staffId: s.id, status: v[s.id].status, note: v[s.id].note.trim() || null }));
    if (!marks.length) return setMsg({ tone: 'error', text: 'Choose a mark for at least one person.' });
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ changed: number }>('PUT', '/staff-attendance', { body: { institutionId, date, marks, ...(changing ? { reason } : {}) } });
      setMsg({ tone: 'success', text: `Saved ${r.changed} ${r.changed === 1 ? 'mark' : 'marks'}.` });
      onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Mark a day" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="w-48">
          <Field label="Day">
            {(id) => <Input id={id} type="date" min={reg.days[0].date} max={reg.days[reg.days.length - 1].date < reg.today ? reg.days[reg.days.length - 1].date : reg.today} value={date} onChange={(e) => setDate(e.target.value)} />}
          </Field>
        </div>
        <Button type="button" variant="secondary" onClick={() => setV(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.status ? x : { ...x, status: 'present' }])))}>
          Mark everyone else present
        </Button>
      </div>
      {day?.off ? <Alert tone="info">{day.holiday ?? 'Weekly off'}: mark only those who came in.</Alert> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <table className="w-full">
        <thead className="text-left text-muted">
          <tr>
            <th className="py-1 pr-3 font-medium">Staff</th>
            <th className="py-1 pr-3 font-medium">Mark</th>
            <th className="py-1 font-medium">Note</th>
          </tr>
        </thead>
        <tbody>
          {reg.staff.filter(inService).map((s) => (
            <tr key={s.id} aria-label={s.name} className="border-t border-line">
              <td className="py-1 pr-3">
                {s.name} <span className="text-muted">· {s.employeeCode}</span>
              </td>
              {onLeave(s) ? (
                <td colSpan={2} className="py-1 text-muted">
                  On {s.cells[date].leave}
                </td>
              ) : (
                <>
                  <td className="py-1 pr-3">
                    <Select aria-label={`Mark for ${s.name}`} value={v[s.id]?.status ?? ''} onChange={(e) => setV({ ...v, [s.id]: { ...v[s.id], status: e.target.value as AttendanceStatus } })}>
                      <option value="">Not marked</option>
                      {Object.entries(STATUS_LABEL).map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="py-1">
                    <Input aria-label={`Note for ${s.name}`} maxLength={200} value={v[s.id]?.note ?? ''} onChange={(e) => setV({ ...v, [s.id]: { ...v[s.id], note: e.target.value } })} />
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {changing ? (
        <Field label="Why are marks changing?" required hint="Kept in the audit log with the change.">
          {(id, h) => <Input id={id} aria-describedby={h} required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" busy={busy}>
          Save the day
        </Button>
      </div>
    </form>
  );
}

export default function StaffAttendancePage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const [month, setMonth] = useState(thisMonth);
  const r = useResource<Register>(institutionId && month ? `/staff-attendance?institutionId=${institutionId}&month=${month}` : null);
  const today = useMemo(todayIst, []);
  return (
    <div className="space-y-4">
      <PageHeader title="Staff attendance" description="Mark each working day. Approved leave, weekly off days and holidays come from their own records. Changing a mark already saved needs a reason." />
      <div className="flex flex-wrap gap-4">
        <div className="w-80">
          <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
        </div>
        <div className="w-44">
          <Field label="Month">{(id) => <Input id={id} type="month" max={today.slice(0, 7)} value={month} onChange={(e) => setMonth(e.target.value)} />}</Field>
        </div>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data ? (
        <>
          {r.data.canMark && r.data.staff.length && r.data.days[0].date <= r.data.today ? <MarkDay key={r.data.month} institutionId={institutionId} reg={r.data} onSaved={r.reload} /> : null}
          <section aria-label="Register" className="overflow-x-auto rounded-lg border border-line bg-white">
            <h2 className="px-4 py-3 font-semibold text-navy">Register</h2>
            {!r.data.staff.length ? (
              <p className="px-4 pb-4 text-sm text-muted">No staff here this month.</p>
            ) : (
              <table aria-label="Register" className="text-xs">
                <thead>
                  <tr className="text-muted">
                    <th className="sticky left-0 bg-white px-3 py-1 text-left font-medium">Staff</th>
                    {r.data.days.map((d) => (
                      <th key={d.date} title={d.holiday ?? undefined} className={`w-7 px-1 py-1 font-medium ${d.off ? 'bg-surface' : ''}`}>
                        {Number(d.date.slice(8))}
                      </th>
                    ))}
                    <th className="px-2 py-1 font-medium">P</th>
                    <th className="px-2 py-1 font-medium">A</th>
                    <th className="px-2 py-1 font-medium">H</th>
                    <th className="px-2 py-1 font-medium">OD</th>
                    <th className="px-2 py-1 font-medium">L</th>
                    <th className="px-2 py-1 font-medium">Not marked</th>
                  </tr>
                </thead>
                <tbody>
                  {r.data.staff.map((s) => (
                    <tr key={s.id} aria-label={s.name} className="border-t border-line">
                      <td className="sticky left-0 bg-white px-3 py-1 whitespace-nowrap">
                        {s.name}
                        <span className="block text-muted">{s.departmentName ?? s.designation}</span>
                      </td>
                      {r.data!.days.map((d) => {
                        const c = cellText(d, s.cells[d.date]);
                        return (
                          <td key={d.date} title={c.title} aria-label={`${d.date}: ${c.title}`} className={`px-1 py-1 text-center ${d.off ? 'bg-surface' : ''} ${s.cells[d.date]?.status === 'absent' ? 'font-semibold text-red-700' : ''}`}>
                            {c.code}
                          </td>
                        );
                      })}
                      <td className="px-2 py-1 text-center">{s.totals.present}</td>
                      <td className="px-2 py-1 text-center">{s.totals.absent}</td>
                      <td className="px-2 py-1 text-center">{s.totals.halfDay}</td>
                      <td className="px-2 py-1 text-center">{s.totals.onDuty}</td>
                      <td className="px-2 py-1 text-center">{s.totals.leave}</td>
                      <td className="px-2 py-1 text-center">{s.totals.unmarked}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="px-4 py-2 text-xs text-muted">P present · A absent · H half day · OD on duty · L approved leave · · weekly off or holiday</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
