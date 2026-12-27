'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Flag, FlagStatus, SeverityBadge } from '@/components/early-warning';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function EarlyWarningPage() {
  const { can } = useSession();
  const staffView = can('ews.flag.view') || can('ews.flag.manage') || can('ews.rule.manage');
  const { institutionId, picker } = useInstitutionChoice();
  const [status, setStatus] = useState('live');
  const [mineChoice, setMine] = useState<boolean | null>(null);
  // Mentors without wider access see their own mentees.
  const mine = mineChoice ?? !staffView;
  const path = mine ? `/early-warning/flags?mine=true&status=${status}` : institutionId ? `/early-warning/flags?institutionId=${institutionId}&status=${status}` : null;
  const r = useResource<{ data: Flag[] }>(path);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const x = await api<{ raised: number; live: number }>('POST', '/early-warning/run', { body: { institutionId } });
      setMsg({ tone: 'success', text: `Checked: ${x.raised} new flag${x.raised === 1 ? '' : 's'}, ${x.live} live.` });
      r.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const rows = r.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Early warning"
        description="Students flagged by the institution's rules, so a mentor can step in. Flags never change marks, attendance or fees; a flag clears by itself once its condition no longer holds."
        actions={
          <div className="flex items-center gap-4">
            <Link href="/early-warning/trends" className="text-sm text-brand underline">
              Trends
            </Link>
            {can('ews.rule.manage') && institutionId && !mine ? (
              <Button busy={busy} onClick={() => void run()}>
                Check now
              </Button>
            ) : null}
          </div>
        }
      />
      {!mine ? picker : null}
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="w-48">
          <Field label="Show">
            {(id) => (
              <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="live">Live flags</option>
                <option value="closed">Closed</option>
                <option value="cleared">Cleared</option>
                <option value="all">All</option>
              </Select>
            )}
          </Field>
        </div>
        {staffView && can('ews.flag.own') ? (
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only my mentees
          </label>
        ) : null}
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data && !rows.length ? <EmptyState title="No flags" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Student</th>
                <th className="px-4 py-2">Rule</th>
                <th className="px-4 py-2">Severity</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Mentor</th>
                <th className="px-4 py-2">Raised</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((f) => (
                <tr key={f.id} aria-label={`${f.studentName} ${f.ruleName}`}>
                  <td className="px-4 py-2">
                    <Link href={`/early-warning/${f.id}`} className="font-medium text-brand underline">
                      {f.studentName}
                    </Link>
                    <p className="text-muted">
                      {f.enrolmentNo} · {f.batchCode}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {f.ruleName}
                    <p className="text-muted">{f.detail}</p>
                  </td>
                  <td className="px-4 py-2">
                    <SeverityBadge s={f.severity} />
                  </td>
                  <td className="px-4 py-2">
                    <FlagStatus s={f.status} />
                    {f.interventions ? <p className="text-muted">{f.interventions} intervention{f.interventions === 1 ? '' : 's'}</p> : null}
                  </td>
                  <td className="px-4 py-2">{f.mentorName ?? '—'}</td>
                  <td className="px-4 py-2">{new Date(f.raisedAt).toLocaleDateString('en-IN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
