'use client';

import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from './academics';
import { Alert, Badge, Button } from './ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Access {
  status: 'none' | 'invited' | 'active' | 'revoked';
  email: string | null;
  grantedAt: string | null;
  revokedAt: string | null;
  lastSignIn: string | null;
}
const when = (ts: string | null) => (ts ? new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const labels: Record<Access['status'], [string, 'neutral' | 'good' | 'warn' | 'bad']> = {
  none: ['No access', 'neutral'],
  invited: ['Invited, not signed in yet', 'warn'],
  active: ['Active', 'good'],
  revoked: ['Removed', 'bad'],
};

/** On a student's page: whether they can use the student portal, and the buttons to change it. */
export function PortalAccess({ studentId }: { studentId: string }) {
  const { can } = useSession();
  const a = useResource<Access>(`/students/${studentId}/portal-access`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!a.data) return a.error ? <Alert>{errorText(a.error)}</Alert> : null;
  const d = a.data;
  const manage = can('stu.portal.manage');
  const [label, tone] = labels[d.status];

  const grant = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await post<Access>(`/students/${studentId}/portal-access`);
      setNotice(r.status === 'invited' ? `A link to set a password was sent to ${r.email}.` : 'Access given. The student signs in with their existing password.');
      a.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Student portal" className="mb-6 rounded-lg border border-line bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-navy">Student portal</h2>
          <p className="text-sm text-muted">
            The student sees only their own timetable, attendance and published results.
            {d.status !== 'none' ? ` Given ${when(d.grantedAt)} · last signed in ${when(d.lastSignIn)}.` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={tone}>{label}</Badge>
          {manage && (d.status === 'none' || d.status === 'revoked') ? (
            <Button busy={busy} onClick={grant} disabled={!d.email}>
              Give portal access
            </Button>
          ) : null}
          {manage && (d.status === 'invited' || d.status === 'active') ? (
            <ConfirmAction
              label="Remove portal access"
              title="Remove portal access"
              danger
              message="The student is signed out and can no longer use the portal. Give the reason; it is recorded."
              run={(reason) => api('DELETE', `/students/${studentId}/portal-access`, { reason })}
              onDone={a.reload}
            />
          ) : null}
        </div>
      </div>
      {!d.email && manage ? <p className="mt-2 text-sm text-muted">Add the student&apos;s email address to give access; the sign-in link is sent there.</p> : null}
      {error ? (
        <div className="mt-3">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mt-3">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
    </section>
  );
}
