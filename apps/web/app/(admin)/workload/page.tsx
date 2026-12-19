'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, EmptyState, Field, Input, PageHeader } from '@/components/ui';
import { query } from '@/lib/api';
import { todayIn } from '@/lib/dates';

interface Row {
  staffId: string;
  employeeCode: string;
  name: string;
  departmentName: string | null;
  designation: string;
  expectedWeeklyHours: number | null;
  timetableHours: number;
  lecturesTaken: number;
  hoursTaught: number;
  hoursTaughtPerWeek: number;
  substitutions: number;
  cancelled: number;
  notMarked: number;
  leaveDays: number;
  flag: 'under' | 'over' | 'ok' | null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Teaching workload from the timetable and the lectures actually taken. */
export default function WorkloadPage() {
  const { institutionId, timezone, picker } = useInstitutionChoice();
  const now = new Date();
  const [f, setF] = useState({ from: iso(new Date(now.getTime() - 27 * 86400000)), to: '' });
  // An empty "to" means today in the institution's own time zone.
  const to = f.to || todayIn(timezone);
  const r = useResource<{ institutionId: string; weeks: number; data: Row[] }>(institutionId && f.from ? `/hr/workload${query({ institutionId, from: f.from, to })}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  return (
    <div>
      <PageHeader
        title="Teaching workload"
        description="Hours a week in the timetable against each teacher's expected load, and the lectures taken, substituted, cancelled or not yet marked in the period."
      />
      <div className="print:hidden">{picker}</div>
      <div className="mb-4 grid max-w-md grid-cols-2 gap-3 print:hidden">
        <Field label="From">{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
        <Field label="To">{(id) => <Input id={id} type="date" value={to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !d.data.length ? (
        <EmptyState title="No teaching staff profiles yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Teacher</th>
                <th className="px-4 py-2">Timetable hours a week</th>
                <th className="px-4 py-2">Expected</th>
                <th className="px-4 py-2">Lectures taken</th>
                <th className="px-4 py-2">Substituted</th>
                <th className="px-4 py-2">Cancelled</th>
                <th className="px-4 py-2">Not marked</th>
                <th className="px-4 py-2">Leave days</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.data.map((w) => (
                <tr key={w.staffId} aria-label={w.name}>
                  <td className="px-4 py-2">
                    <p className="font-medium">{w.name}</p>
                    <p className="text-muted">
                      {w.designation}
                      {w.departmentName ? ` · ${w.departmentName}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {w.timetableHours}{' '}
                    {w.flag === 'under' ? <Badge tone="warn">Under</Badge> : w.flag === 'over' ? <Badge tone="bad">Over</Badge> : null}
                  </td>
                  <td className="px-4 py-2">{w.expectedWeeklyHours ?? '—'}</td>
                  <td className="px-4 py-2">
                    {w.lecturesTaken}
                    <p className="text-muted">
                      {w.hoursTaught} h, {w.hoursTaughtPerWeek} h a week
                    </p>
                  </td>
                  <td className="px-4 py-2">{w.substitutions}</td>
                  <td className="px-4 py-2">{w.cancelled}</td>
                  <td className="px-4 py-2">{w.notMarked}</td>
                  <td className="px-4 py-2">{w.leaveDays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
