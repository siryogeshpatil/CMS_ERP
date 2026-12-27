'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ImportButton } from '@/components/imports';
import { StatusBadge } from '@/components/resource';
import { EnrolmentBadge } from '@/components/students';
import { Alert, Button, Dialog, Field, Input, PageHeader } from '@/components/ui';
import { type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Division {
  id: string;
  version: number;
  code: string;
  capacity: number | null;
  enrolled: number;
  status: string;
}
interface Batch {
  id: string;
  code: string;
  name: string;
  admissionYear: number;
  programmeVersionId: string;
  status: string;
  enrolled: number;
  divisions: Division[];
}
interface Enrolment {
  id: string;
  studentId: string;
  enrolmentNo: string;
  divisionId: string | null;
  currentPeriodSeq: number;
  status: string;
}

/** One batch: its divisions with seats taken, and the students enrolled in it. */
export default function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const b = useResource<Batch>(`/batches/${id}`);
  const e = useResource<Page<Enrolment>>(can('stu.student.view') ? `/enrolments?batchId=${id}&limit=200` : null);
  const [adding, setAdding] = useState(false);

  if (b.error) return <Alert>{b.error.status === 404 ? 'This batch does not exist or is outside your access.' : errorText(b.error)}</Alert>;
  if (!b.data) return <p className="text-sm text-muted">Loading…</p>;
  const batch = b.data;
  const divCode = new Map(batch.divisions.map((d) => [d.id, d.code]));

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/batches" className="text-brand hover:underline">
          Batches
        </Link>{' '}
        /{' '}
        <Link href={`/programme-versions/${batch.programmeVersionId}`} className="text-brand hover:underline">
          Programme version
        </Link>
      </p>
      <PageHeader
        title={`${batch.code} · ${batch.name}`}
        description={`Admission year ${batch.admissionYear} · ${batch.enrolled} students enrolled`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge value={batch.status} />
            {batch.enrolled > 0 ? (
              <a className="text-sm font-medium text-brand hover:underline" href={`/api/v1/batches/${id}/identity-cards`} download>
                Print identity cards
              </a>
            ) : null}
            {can('stu.student.manage') && can('stu.enrolment.manage') && batch.status === 'active' ? (
              <ImportButton
                template="ST-v1"
                context={{ batchId: id }}
                title="Import students from Excel"
                onDone={() => {
                  b.reload();
                  e.reload();
                }}
              />
            ) : null}
            {(can('att.mark.any') || can('att.mark.own')) && batch.status === 'active' ? (
              <ImportButton template="AT-v1" context={{ batchId: id }} title="Import attendance from Excel" label="Import attendance" onDone={() => b.reload()} />
            ) : null}
            {can('acad.batch.manage') && batch.status === 'active' ? <Button onClick={() => setAdding(true)}>Add division</Button> : null}
          </div>
        }
      />
      <section aria-label="Divisions" className="mb-6 rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Divisions</h2>
        {batch.divisions.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">No divisions. Students can still be enrolled in the batch without one.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {batch.divisions.map((d) => (
                <tr key={d.id} className="border-t border-line first:border-0">
                  <td className="w-32 px-4 py-2 font-medium">Division {d.code}</td>
                  <td className="px-4 py-2">
                    {d.enrolled} {d.capacity ? `of ${d.capacity} seats` : 'students (no limit)'}
                  </td>
                  <td className="w-28 px-4 py-2">
                    <StatusBadge value={d.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {e.data ? (
        <section aria-label="Students" className="rounded-lg border border-line bg-white">
          <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Students</h2>
          {e.data.data.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">Nobody is enrolled yet.</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {e.data.data.map((x) => (
                  <tr key={x.id} className="border-t border-line first:border-0">
                    <td className="px-4 py-2 font-mono text-xs">
                      <Link href={`/students/${x.studentId}`} className="text-brand hover:underline">
                        {x.enrolmentNo}
                      </Link>
                    </td>
                    <td className="px-4 py-2">{x.divisionId ? `Division ${divCode.get(x.divisionId) ?? ''}` : 'No division'}</td>
                    <td className="px-4 py-2">Period {x.currentPeriodSeq}</td>
                    <td className="w-32 px-4 py-2">
                      <EnrolmentBadge status={x.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
      <AddDivisionDialog
        open={adding}
        batchId={id}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          b.reload();
        }}
      />
    </div>
  );
}

function AddDivisionDialog({ open, batchId, onClose, onAdded }: { open: boolean; batchId: string; onClose: () => void; onAdded: () => void }) {
  const [code, setCode] = useState('');
  const [capacity, setCapacity] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setCode('');
      setCapacity('');
      setError(null);
    }
  }
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/batches/${batchId}/divisions`, { code, capacity: capacity ? Number(capacity) : null });
      onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Add a division" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Division" required hint="e.g. A, B, Morning">
          {(fid) => <Input id={fid} required value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        <Field label="Seats" hint="Leave empty for no limit">
          {(fid) => <Input id={fid} type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
