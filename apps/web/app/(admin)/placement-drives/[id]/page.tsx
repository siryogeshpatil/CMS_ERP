'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { ApplicantsPanel, type Applicant, EligiblePanel } from '@/components/placement-applicants';
import { InterviewSlots } from '@/components/interview-slots';
import { DriveDialog } from '@/components/placement-drive-dialog';
import { DRIVE_STATUS, type Drive, fmtDateTime, pay, rulesText, StatusBadge } from '@/components/placements';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function PlacementDrivePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const drive = useResource<Drive>(`/placement-drives/${id}`);
  const applicants = useResource<{ data: Applicant[] }>(`/placement-drives/${id}/applicants`);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const d = drive.data;
  if (drive.error) return <Alert>{errorText(drive.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('plc.drive.manage');
  const reload = () => {
    drive.reload();
    applicants.reload();
  };
  const act = (path: string, body?: unknown) => (reason: string) => api('POST', `/placement-drives/${id}/${path}`, { body: body ?? {}, ifMatch: d.version, reason: reason || undefined });
  return (
    <div className="space-y-6">
      <PageHeader
        title={d.title}
        description={`${d.employer} · ${d.kind === 'internship' ? 'Internship' : 'Placement'}${d.location ? ` · ${d.location}` : ''}`}
        actions={
          manage ? (
            <div className="flex flex-wrap gap-2">
              {d.status !== 'completed' && d.status !== 'cancelled' ? (
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              ) : null}
              {d.status === 'draft' ? (
                <>
                  <ConfirmAction
                    label="Publish"
                    title="Publish this drive"
                    message="The drive opens for applications at its opening time, and every eligible student in its batches is told now."
                    run={async (r) => {
                      const res = await api<{ notified: number }>('POST', `/placement-drives/${id}/publish`, { ifMatch: d.version, reason: r || undefined });
                      setNotice(`Published. ${res.notified} eligible ${res.notified === 1 ? 'student was' : 'students were'} told.`);
                    }}
                    onDone={reload}
                  />
                  <ConfirmAction
                    label="Delete"
                    danger
                    title="Delete this draft"
                    message="The draft drive is removed."
                    run={(r) => api('DELETE', `/placement-drives/${id}`, { ifMatch: d.version, reason: r || undefined })}
                    onDone={() => router.push('/placement-drives')}
                  />
                </>
              ) : null}
              {d.status === 'open' ? (
                <ConfirmAction label="Close applications" title="Close applications" message="Students can no longer apply. You can then record the round results." run={act('close')} onDone={reload} />
              ) : null}
              {d.status === 'closed' ? (
                <>
                  <ConfirmAction label="Reopen" title="Reopen applications" message="Students can apply again until the closing time." run={act('reopen')} onDone={reload} />
                  <ConfirmAction label="Mark completed" title="Mark the drive completed" message="Every applicant must have a final result first. A completed drive can no longer change." run={act('complete')} onDone={reload} />
                </>
              ) : null}
              {d.status !== 'completed' && d.status !== 'cancelled' ? (
                <ConfirmAction
                  label="Cancel drive"
                  danger
                  title="Cancel this drive"
                  message="Applicants still waiting are told the drive is cancelled. Give a reason of at least 5 characters; students see it."
                  run={(r) => act('cancel', { reason: r })('')}
                  onDone={reload}
                />
              ) : null}
            </div>
          ) : null
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <section aria-label="Drive details" className="grid gap-4 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-2">
        <dl className="space-y-2">
          <div>
            <dt className="text-muted">Status</dt>
            <dd>
              <StatusBadge map={DRIVE_STATUS} status={d.status} />
              {d.cancelReason ? <span className="ml-2">{d.cancelReason}</span> : null}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Pay</dt>
            <dd>{pay(d.kind, d.payMin, d.payMax) || 'Not stated'}</dd>
          </div>
          <div>
            <dt className="text-muted">Applications</dt>
            <dd>
              {fmtDateTime(d.applyFrom)} to {fmtDateTime(d.applyUntil)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Batches</dt>
            <dd>{d.batchCodes.join(', ')}</dd>
          </div>
          <div>
            <dt className="text-muted">Eligibility</dt>
            <dd>{rulesText(d, d.kind)}</dd>
          </div>
        </dl>
        <div>
          <p className="text-muted">Selection rounds</p>
          <table className="mt-1 w-full">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1">Round</th>
                <th className="py-1">Taken</th>
                <th className="py-1">Cleared</th>
                <th className="py-1">Waiting</th>
              </tr>
            </thead>
            <tbody>
              {(d.funnel ?? []).map((f) => (
                <tr key={f.round} aria-label={`Round ${f.round}`}>
                  <td className="py-1">
                    {f.round}. {f.name}
                  </td>
                  <td className="py-1">{f.taken}</td>
                  <td className="py-1">{f.cleared}</td>
                  <td className="py-1">{f.waiting}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2">
            {d.applicants} applied · {d.selected} selected · {d.accepted} accepted an offer
          </p>
          {d.description ? <p className="mt-2 whitespace-pre-line">{d.description}</p> : null}
        </div>
      </section>
      {d.status === 'draft' || d.status === 'open' ? <EligiblePanel driveId={id} /> : null}
      <ApplicantsPanel
        drive={d}
        rows={applicants.data?.data ?? null}
        error={applicants.error}
        onChanged={(rows) => {
          if (rows) applicants.setData({ data: rows });
          drive.reload();
        }}
      />
      {d.status !== 'draft' ? <InterviewSlots drive={d} applicants={applicants.data?.data ?? []} /> : null}
      <p className="text-sm">
        <Link className="text-brand underline" href="/placement-drives">
          All drives
        </Link>
      </p>
      <DriveDialog
        existing={d}
        open={editing}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          drive.reload();
        }}
      />
    </div>
  );
}
