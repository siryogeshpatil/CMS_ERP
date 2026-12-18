'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { classLabel, type Lecture, LectureBadge, kindLabels } from '@/components/teaching';
import { Alert, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';
import { useSession } from '@/lib/session';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const dateLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

export default function LecturesPage() {
  const { can } = useSession();
  const teacher = can('att.mark.own') && !can('tt.timetable.view');
  const [mine, setMine] = useState(can('att.mark.own'));
  const [from, setFrom] = useState(day(-7));
  const [to, setTo] = useState(day(7));
  const [status, setStatus] = useState('');
  const list = useResource<Page<Lecture>>(`/lectures${query({ mine: mine ? 'true' : undefined, from, to, status, limit: 200 })}`);

  return (
    <div>
      <PageHeader title="Lectures" description="Dated lecture sessions with their Lecture ID. Open one to take attendance or change it." />
      <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-4">
        <Field label="From">{(id) => <Input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(id) => <Input id={id} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any</option>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          )}
        </Field>
        {!teacher ? (
          <label className="mt-7 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            Only lectures I teach
          </label>
        ) : null}
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && list.data.data.length === 0 ? <EmptyState title="No lectures in this range">Lectures appear once the timetable is generated.</EmptyState> : null}
      {list.data?.data.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">When</th>
                <th className="px-4 py-2 font-medium">Lecture</th>
                <th className="px-4 py-2 font-medium">Class</th>
                <th className="px-4 py-2 font-medium">Teacher</th>
                <th className="px-4 py-2 font-medium">Room</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td className="px-4 py-2 whitespace-nowrap">
                    {dateLabel(l.lectureDate)}, {l.startTime}–{l.endTime}
                  </td>
                  <td className="px-4 py-2">
                    <Link href={`/lectures/${l.id}`} className="font-medium text-brand hover:underline">
                      {l.subjectCode} {kindLabels[l.kind]}
                    </Link>
                    <div className="font-mono text-xs text-muted">{l.lectureNo}</div>
                  </td>
                  <td className="px-4 py-2">{classLabel(l)}</td>
                  <td className="px-4 py-2">
                    {l.facultyName}
                    {l.facultyUserId !== l.scheduledFacultyUserId ? <span className="text-xs text-muted"> (substitute)</span> : null}
                  </td>
                  <td className="px-4 py-2">{l.roomCode ?? '—'}</td>
                  <td className="px-4 py-2">
                    <LectureBadge status={l.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
