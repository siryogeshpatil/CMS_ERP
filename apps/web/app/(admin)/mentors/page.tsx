'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { api, type Page } from '@/lib/api';

interface Mentee {
  enrolmentId: string;
  enrolmentNo: string;
  name: string;
  divisionCode: string | null;
  mentorUserId: string | null;
  mentorName: string | null;
  liveFlags: number;
}

export default function MentorsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const batches = useResource<Page<{ id: string; code: string; name: string; institutionId: string }>>(institutionId ? `/batches?institutionId=${institutionId}&status=active&limit=200` : null);
  const staff = useResource<{ data: { id: string; name: string }[] }>(institutionId ? `/early-warning/staff?institutionId=${institutionId}` : null);
  const [batchId, setBatchId] = useState('');
  const list = useResource<{ batchCode: string; canManage: boolean; data: Mentee[] }>(batchId ? `/early-warning/mentors?batchId=${batchId}` : null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [mentor, setMentor] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const rows = list.data?.data ?? [];
  const assign = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ assigned: number }>('PUT', '/early-warning/mentors', { body: { enrolmentIds: chosen, mentorUserId: mentor } });
      setMsg({ tone: 'success', text: `Mentor assigned to ${r.assigned} student${r.assigned === 1 ? '' : 's'}.` });
      setChosen([]);
      list.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader title="Mentors" description="Each student's mentor is told when the student is flagged, and follows up with them." />
      {picker}
      {institutionId ? (
        <div className="mb-4 max-w-sm">
          <Field label="Batch">
            {(id) => (
              <Select
                id={id}
                value={batchId}
                onChange={(e) => {
                  setBatchId(e.target.value);
                  setChosen([]);
                }}
              >
                <option value="">Select…</option>
                {(batches.data?.data ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No current students in this batch" /> : null}
      {rows.length ? (
        <>
          {list.data?.canManage ? (
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <div className="w-64">
                <Field label="Mentor">
                  {(id) => (
                    <Select id={id} value={mentor} onChange={(e) => setMentor(e.target.value)}>
                      <option value="">Select…</option>
                      {(staff.data?.data ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              <Button busy={busy} disabled={!mentor || !chosen.length} onClick={() => void assign()}>
                Assign to {chosen.length} selected
              </Button>
            </div>
          ) : null}
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">
                    {list.data?.canManage ? (
                      <input
                        type="checkbox"
                        aria-label="Select all"
                        checked={chosen.length === rows.length}
                        onChange={(e) => setChosen(e.target.checked ? rows.map((x) => x.enrolmentId) : [])}
                      />
                    ) : null}
                  </th>
                  <th className="px-4 py-2">Student</th>
                  <th className="px-4 py-2">Division</th>
                  <th className="px-4 py-2">Mentor</th>
                  <th className="px-4 py-2">Live flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((s) => (
                  <tr key={s.enrolmentId} aria-label={s.name}>
                    <td className="px-4 py-2">
                      {list.data?.canManage ? (
                        <input
                          type="checkbox"
                          aria-label={`Select ${s.name}`}
                          checked={chosen.includes(s.enrolmentId)}
                          onChange={(e) => setChosen((x) => (e.target.checked ? [...x, s.enrolmentId] : x.filter((y) => y !== s.enrolmentId)))}
                        />
                      ) : null}
                    </td>
                    <td className="px-4 py-2">
                      <span className="font-medium">{s.name}</span>
                      <p className="text-muted">{s.enrolmentNo}</p>
                    </td>
                    <td className="px-4 py-2">{s.divisionCode ?? '—'}</td>
                    <td className="px-4 py-2">{s.mentorName ?? '—'}</td>
                    <td className="px-4 py-2">{s.liveFlags}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
