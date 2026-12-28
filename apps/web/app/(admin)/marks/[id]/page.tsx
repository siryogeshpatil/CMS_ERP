'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { SheetBadge, when } from '@/components/exams';
import { ImportButton } from '@/components/imports';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';

interface Sheet {
  id: string;
  version: number;
  status: 'open' | 'submitted' | 'reviewed' | 'approved';
  batchCode: string;
  component: { name: string; maxMarks: number; examTypeCode: string; head: string; subjectCode: string; subjectName: string };
  roster: { enrolmentId: string; enrolmentNo: string; divisionCode: string | null; name: string; attendance: string | null; marks: number | null; parts: Record<string, number> }[];
  /** The questions of an assessment split into questions, for question-wise marks. */
  parts: { id: string; label: string; maxMarks: number; coCodes: string[] }[];
  reviewRequired: boolean;
  canEnter: boolean;
  canReview: boolean;
  canApprove: boolean;
  submittedAt: string | null;
  reviewedAt: string | null;
  approvedAt: string | null;
}
interface HistoryRow {
  markId: string;
  enrolmentNo: string;
  name: string;
  oldAttendance: string | null;
  newAttendance: string;
  oldMarks: number | null;
  newMarks: number | null;
  reason: string | null;
  changedAt: string;
  changedBy: string | null;
}
type Entry = { attendance: string; marks: string; parts: Record<string, string> };
const sumOf = (parts: Record<string, string>) => Math.round(Object.values(parts).reduce((t, x) => t + (x.trim() ? Number(x) : 0), 0) * 100) / 100;
const show = (a: string | null, m: number | null) => (a === null ? '—' : a === 'present' ? String(m) : a.charAt(0).toUpperCase() + a.slice(1));

export default function MarkSheetPage() {
  const { id } = useParams<{ id: string }>();
  const s = useResource<Sheet>(`/mark-sheets/${id}`);
  const history = useResource<{ data: HistoryRow[] }>(`/mark-sheets/${id}/history`);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const roster = s.data?.roster;
  useEffect(() => {
    if (!roster) return;
    setEntries(
      Object.fromEntries(
        roster.map((r) => [
          r.enrolmentId,
          { attendance: r.attendance ?? '', marks: r.marks === null ? '' : String(r.marks), parts: Object.fromEntries(Object.entries(r.parts ?? {}).map(([k, v]) => [k, String(v)])) },
        ]),
      ),
    );
  }, [roster]);

  if (s.error) return <Alert>{s.error.status === 404 ? 'This mark sheet does not exist or is outside your access.' : errorText(s.error)}</Alert>;
  if (!s.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = s.data;
  const editable = d.canEnter && d.status === 'open';
  const changed = d.roster.some((r) => r.attendance !== null);
  const reload = () => {
    s.reload();
    history.reload();
  };
  const setEntry = (k: string, e: Partial<Entry>) => setEntries({ ...entries, [k]: { ...entries[k], ...e } });
  const status = (to: string, why?: string) => api('POST', `/mark-sheets/${id}/status`, { ifMatch: d.version, body: { status: to }, reason: why });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const marks = Object.entries(entries)
        .filter(([, v]) => v.attendance)
        .map(([enrolmentId, v]) =>
          v.attendance === 'present' && d.parts.length
            ? {
                enrolmentId, attendance: v.attendance, marks: sumOf(v.parts),
                parts: Object.fromEntries(d.parts.map((p) => [p.id, (v.parts[p.id] ?? '').trim() ? Number(v.parts[p.id]) : null])),
              }
            : { enrolmentId, attendance: v.attendance, marks: v.attendance === 'present' ? Number(v.marks) : null },
        );
      if (!marks.length) throw new Error('Enter at least one student.');
      await api('PUT', `/mark-sheets/${id}/marks`, { body: { marks }, reason: reason.trim() || undefined });
      setNotice('Marks saved.');
      setReason('');
      reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const canReview = d.canReview && d.reviewRequired && d.status === 'submitted';
  const canApprove = d.canApprove && (d.status === 'reviewed' || (d.status === 'submitted' && !d.reviewRequired));
  const canSendBack = d.status !== 'open' && (d.status === 'approved' ? d.canApprove : d.canReview || d.canApprove);

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/marks" className="text-brand hover:underline">
          Marks
        </Link>
      </p>
      <PageHeader
        title={`${d.component.subjectCode} · ${d.component.name}`}
        description={`${d.component.subjectName} · ${d.batchCode} · ${d.component.examTypeCode}, counts towards ${d.component.head} · out of ${d.component.maxMarks}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SheetBadge status={d.status} />
            {editable ? <ImportButton template="MK-v1" context={{ sheetId: id }} title="Import marks from Excel" onDone={reload} /> : null}
            {d.canEnter && d.status === 'open' ? (
              <ConfirmAction
                label="Submit"
                title="Submit marks"
                message="Every student must have marks, or be marked absent or exempt. After submitting you cannot change the marks unless they are sent back."
                run={() => status('submitted')}
                onDone={reload}
              />
            ) : null}
            {canReview ? (
              <ConfirmAction label="Mark reviewed" title="Mark reviewed" message="You confirm you have checked these marks." run={() => status('reviewed')} onDone={reload} />
            ) : null}
            {canApprove ? (
              <ConfirmAction
                label="Approve"
                title="Approve marks"
                message="Approved marks are used for results. You cannot approve marks you entered or reviewed."
                run={() => status('approved')}
                onDone={reload}
              />
            ) : null}
            {canSendBack ? (
              <ConfirmAction
                label="Send back"
                title="Send back for correction"
                danger
                message="The sheet opens again for the teacher and the signatures are cleared. Give the reason; it is recorded."
                run={(why) => status('open', why)}
                onDone={reload}
              />
            ) : null}
          </div>
        }
      />
      <p className="mb-4 text-xs text-muted">
        Submitted {when(d.submittedAt)} · Reviewed {d.reviewRequired ? when(d.reviewedAt) : 'not required'} · Approved {when(d.approvedAt)}
      </p>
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

      <form onSubmit={save} className="mb-6 rounded-lg border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Student</th>
              <th className="px-4 py-2 font-medium">Enrolment no.</th>
              <th className="px-4 py-2 font-medium">Attendance</th>
              {d.parts.map((p) => (
                <th key={p.id} className="px-2 py-2 font-medium" title={p.coCodes.length ? `Assesses ${p.coCodes.join(', ')}` : undefined}>
                  {p.label} <span className="font-normal">/ {p.maxMarks}</span>
                </th>
              ))}
              <th className="px-4 py-2 font-medium">{d.parts.length ? 'Total' : 'Marks'}</th>
            </tr>
          </thead>
          <tbody>
            {d.roster.map((r) => {
              const e = entries[r.enrolmentId] ?? { attendance: '', marks: '', parts: {} };
              return (
                <tr key={r.enrolmentId} className="border-t border-line">
                  <td className="px-4 py-2 font-medium">{r.name}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.enrolmentNo}</td>
                  <td className="px-4 py-2">
                    {editable ? (
                      <Select
                        aria-label={`Attendance for ${r.name}`}
                        value={e.attendance}
                        onChange={(x) =>
                          setEntry(r.enrolmentId, { attendance: x.target.value, marks: x.target.value === 'present' ? e.marks : '', parts: x.target.value === 'present' ? e.parts : {} })
                        }
                        className="w-36"
                      >
                        <option value="">Not entered</option>
                        <option value="present">Present</option>
                        <option value="absent">Absent</option>
                        <option value="exempt">Exempt</option>
                      </Select>
                    ) : r.attendance ? (
                      r.attendance.charAt(0).toUpperCase() + r.attendance.slice(1)
                    ) : (
                      '—'
                    )}
                  </td>
                  {d.parts.map((p) => (
                    <td key={p.id} className="px-2 py-2">
                      {editable ? (
                        <Input
                          aria-label={`${p.label} marks for ${r.name}`}
                          type="number"
                          min={0}
                          max={p.maxMarks}
                          step="any"
                          className="w-20"
                          disabled={e.attendance !== 'present'}
                          value={e.parts[p.id] ?? ''}
                          onChange={(x) => setEntry(r.enrolmentId, { parts: { ...e.parts, [p.id]: x.target.value } })}
                        />
                      ) : (
                        (r.parts?.[p.id] ?? '—')
                      )}
                    </td>
                  ))}
                  <td className="px-4 py-2">
                    {editable && d.parts.length ? (
                      <span aria-label={`Total for ${r.name}`}>{e.attendance === 'present' ? sumOf(e.parts) : '—'}</span>
                    ) : editable ? (
                      <Input
                        aria-label={`Marks for ${r.name}`}
                        type="number"
                        min={0}
                        max={d.component.maxMarks}
                        step="any"
                        className="w-28"
                        required={e.attendance === 'present'}
                        disabled={e.attendance !== 'present'}
                        value={e.marks}
                        onChange={(x) => setEntry(r.enrolmentId, { marks: x.target.value })}
                      />
                    ) : (
                      (r.marks ?? '—')
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {editable ? (
          <div className="flex flex-wrap items-end gap-3 border-t border-line px-4 py-3">
            {changed ? (
              <div className="min-w-72 flex-1">
                <Field label="Reason for changes" hint="Recorded in the history of each changed mark">
                  {(fid) => <Input id={fid} value={reason} onChange={(x) => setReason(x.target.value)} />}
                </Field>
              </div>
            ) : null}
            <Button type="submit" busy={busy}>
              Save marks
            </Button>
          </div>
        ) : null}
      </form>

      <section aria-label="History" className="rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">History</h2>
        {!history.data?.data.length ? (
          <p className="p-4 text-sm text-muted">No marks yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">When</th>
                <th className="px-4 py-2 font-medium">Student</th>
                <th className="px-4 py-2 font-medium">From</th>
                <th className="px-4 py-2 font-medium">To</th>
                <th className="px-4 py-2 font-medium">By</th>
                <th className="px-4 py-2 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody>
              {history.data.data.map((h, i) => (
                <tr key={`${h.markId}-${i}`} className="border-t border-line">
                  <td className="px-4 py-2">{when(h.changedAt)}</td>
                  <td className="px-4 py-2">{h.name}</td>
                  <td className="px-4 py-2">{show(h.oldAttendance, h.oldMarks)}</td>
                  <td className="px-4 py-2">{show(h.newAttendance, h.newMarks)}</td>
                  <td className="px-4 py-2">{h.changedBy ?? '—'}</td>
                  <td className="px-4 py-2">{h.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
