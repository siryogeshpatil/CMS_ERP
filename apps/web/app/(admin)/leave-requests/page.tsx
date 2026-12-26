'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FileLink, LEAVE_STATUS, leaveDates, type LeaveRow, Status } from '@/components/hr';
import { Alert, Button, Dialog, EmptyState, Field, PageHeader, Select, Textarea } from '@/components/ui';
import { api, query } from '@/lib/api';
import { useSession } from '@/lib/session';

/** Leave to approve: heads of department see their department, the office everyone. */
export default function LeaveRequestsPage() {
  const { can } = useSession();
  const [status, setStatus] = useState('pending');
  const list = useResource<{ data: LeaveRow[] }>(`/leave-requests${query({ status: status || undefined })}`);
  const [deciding, setDeciding] = useState<{ row: LeaveRow; approve: boolean } | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Leave requests" description="Approve or reject leave. Balances shown are what is left once the request is approved." />
      <div className="mb-4 max-w-xs">
        <Field label="Show">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">Waiting for a decision</option>
              <option value="approved">Approved</option>
              <option value="rejected">Not approved</option>
              <option value="cancelled">Cancelled</option>
              <option value="withdrawn">Withdrawn</option>
              <option value="">All</option>
            </Select>
          )}
        </Field>
      </div>
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No leave requests to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Staff</th>
                <th className="px-4 py-2">Leave</th>
                <th className="px-4 py-2">Reason</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((l) => (
                <tr key={l.id} aria-label={`${l.staffName} ${l.typeName}`}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/staff/${l.staffId}`}>
                      {l.staffName}
                    </Link>
                    <p className="text-muted">
                      {l.employeeCode}
                      {l.departmentName ? ` · ${l.departmentName}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {l.typeName}: {l.days} {l.days === 1 ? 'day' : 'days'}
                    <p className="text-muted">{leaveDates(l)}</p>
                    {l.available !== undefined && l.available !== null ? <p className="text-muted">{l.available} left after this</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    {l.reason}
                    {l.file ? <FileLink href={`/api/v1/leave-requests/${l.id}/file`} file={l.file} /> : null}
                    {l.documentNeeded && !l.file ? <p className="text-amber-800">No supporting document yet</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    <Status map={LEAVE_STATUS} status={l.status} />
                    {l.decidedBy ? <p className="text-muted">{l.decidedBy}{l.decisionNote ? `: ${l.decisionNote}` : ''}</p> : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {l.status === 'pending' && l.workflowStatus === 'in_progress' ? (
                      <Link href={`/approvals/${l.workflowRequestId}`} className="text-brand hover:underline">
                        In approvals: {l.workflowStep}
                      </Link>
                    ) : l.status === 'pending' && l.canDecide ? (
                      <div className="flex justify-end gap-2">
                        <Button onClick={() => setDeciding({ row: l, approve: true })}>Approve</Button>
                        <Button variant="secondary" onClick={() => setDeciding({ row: l, approve: false })}>
                          Reject
                        </Button>
                      </div>
                    ) : l.status === 'approved' && (l.canDecide || can('hrm.staff.manage')) ? (
                      <Button variant="secondary" onClick={() => setCancelling(l)}>
                        Cancel leave
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NoteDialog
        open={!!deciding}
        title={deciding ? `${deciding.approve ? 'Approve' : 'Reject'} ${deciding.row.staffName}'s ${deciding.row.typeName.toLowerCase()}` : ''}
        label={deciding?.approve ? 'Note (optional)' : 'Reason'}
        required={!deciding?.approve}
        action={deciding?.approve ? 'Approve' : 'Reject'}
        onClose={() => setDeciding(null)}
        run={async (note) => {
          await api('POST', `/leave-requests/${deciding!.row.id}/decide`, { body: { approve: deciding!.approve, note }, ifMatch: deciding!.row.version });
          setNotice(`${deciding!.approve ? 'Approved' : 'Rejected'}. ${deciding!.row.staffName} has been told.`);
          setDeciding(null);
          list.reload();
        }}
      />
      <NoteDialog
        open={!!cancelling}
        title={cancelling ? `Cancel ${cancelling.staffName}'s leave` : ''}
        label="Reason"
        required
        action="Cancel leave"
        onClose={() => setCancelling(null)}
        run={async (reason) => {
          await api('POST', `/leave-requests/${cancelling!.id}/cancel`, { body: { reason }, ifMatch: cancelling!.version });
          setNotice(`Cancelled. ${cancelling!.staffName} has been told.`);
          setCancelling(null);
          list.reload();
        }}
      />
    </div>
  );
}

function NoteDialog({
  open, title, label, required, action, onClose, run,
}: { open: boolean; title: string; label: string; required: boolean; action: string; onClose: () => void; run: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    setNote('');
    setError(null);
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run(note.trim());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label={label} required={required}>
          {(id) => <Textarea id={id} rows={2} required={required} minLength={required ? 5 : undefined} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Back
          </Button>
          <Button type="submit" busy={busy}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
