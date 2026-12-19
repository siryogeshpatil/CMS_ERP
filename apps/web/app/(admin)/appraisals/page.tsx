'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Cycle, CycleDialog } from '@/components/appraisal-cycle-dialog';
import { CATEGORY } from '@/components/hr';
import { Badge, Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { useSession } from '@/lib/session';

const CYCLE_STATUS: Record<string, ['good' | 'warn' | 'neutral', string]> = { draft: ['neutral', 'Draft'], open: ['good', 'Open'], closed: ['warn', 'Closed'] };

export default function AppraisalsPage() {
  const { can } = useSession();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const list = useResource<{ data: (Cycle & { submitted: number; reviewed: number })[] }>('/appraisal-cycles');
  return (
    <div>
      <PageHeader
        title="Appraisals"
        description="Appraisal cycles: staff score themselves against the criteria, then a reviewer scores them and they acknowledge the review."
        actions={can('hrm.staff.manage') ? <Button onClick={() => setCreating(true)}>New cycle</Button> : null}
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No appraisal cycles yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Cycle</th>
                <th className="px-4 py-2">Period</th>
                <th className="px-4 py-2">Submitted</th>
                <th className="px-4 py-2">Reviewed</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((c) => (
                <tr key={c.id} aria-label={c.title}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/appraisals/${c.id}`}>
                      {c.title}
                    </Link>
                    <p className="text-muted">{c.forCategory ? `${CATEGORY[c.forCategory]} staff` : 'All staff'}</p>
                  </td>
                  <td className="px-4 py-2">
                    {c.periodFrom} to {c.periodTo}
                  </td>
                  <td className="px-4 py-2">{c.submitted}</td>
                  <td className="px-4 py-2">{c.reviewed}</td>
                  <td className="px-4 py-2">
                    <Badge tone={CYCLE_STATUS[c.status][0]}>{CYCLE_STATUS[c.status][1]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <CycleDialog existing={null} open={creating} onClose={() => setCreating(false)} onDone={(c) => router.push(`/appraisals/${c.id}`)} />
    </div>
  );
}
