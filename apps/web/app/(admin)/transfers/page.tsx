'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { FormDialog } from '@/components/form-dialog';
import { PlaceDialog, type Transfer } from '@/components/transfers';
import { Alert, Badge, Button, PageHeader, Select } from '@/components/ui';
import { post } from '@/lib/api';
import { useSession } from '@/lib/session';

const STATUS: Record<Transfer['status'], ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  pending: ['warn', 'Waiting'],
  completed: ['good', 'Completed'],
  rejected: ['bad', 'Turned down'],
  cancelled: ['neutral', 'Withdrawn'],
};
const KIND: Record<Transfer['kind'], string> = { division: 'Division', batch: 'Batch or programme', institution: 'Between colleges' };

/** Transfers of the college's students: incoming requests from other colleges, and moves out or within. */
export default function TransfersPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const { can } = useSession();
  const manage = can('stu.enrolment.status');
  const [direction, setDirection] = useState('incoming');
  const list = useResource<{ data: Transfer[] }>(institutionId ? `/transfers?institutionId=${institutionId}&direction=${direction}` : null);
  const [placing, setPlacing] = useState<Transfer | null>(null);
  const [deciding, setDeciding] = useState<{ t: Transfer; action: 'reject' | 'cancel' } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div>
      <PageHeader title="Transfers" description="Students moving between divisions, batches and colleges of the group. A college sees a student from another college only once it accepts the transfer." />
      {picker}
      <div className="mb-4 max-w-xs">
        <label className="text-sm">
          Show
          <Select aria-label="Show" value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="incoming">Coming from other colleges</option>
            <option value="outgoing">From this college</option>
          </Select>
        </label>
      </div>
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      <ul aria-label="Transfers" className="space-y-3">
        {(list.data?.data ?? []).map((t) => (
          <li key={t.id} aria-label={t.studentName} className="rounded-lg border border-line bg-white p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">
                  {t.studentName} · {t.fromEnrolmentNo}
                </p>
                <p className="text-muted">
                  {KIND[t.kind]}: {t.fromInstitution} {t.fromBatch}
                  {t.fromDivision ? ` division ${t.fromDivision}` : ''} → {t.toInstitution}
                  {t.toBatch ? ` ${t.toBatch}` : ''}
                  {t.toDivision ? ` division ${t.toDivision}` : ''} · from {t.effectiveOn}
                </p>
                <p>Reason: {t.reason}</p>
                {t.toEnrolmentNo && t.kind !== 'division' ? <p>New enrolment number: {t.toEnrolmentNo}</p> : null}
                {t.decisionNote ? <p className="text-muted">Note: {t.decisionNote}</p> : null}
                {t.credits.length ? <p>Credits carried over: {t.credits.map((c) => `${c.fromSubjectCode} as ${c.code} (${c.credits})`).join(', ')}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS[t.status][0]}>{STATUS[t.status][1]}</Badge>
                {manage && t.status === 'pending' && direction === 'incoming' ? (
                  <>
                    <Button onClick={() => setPlacing(t)}>Accept and place</Button>
                    <Button variant="danger" onClick={() => setDeciding({ t, action: 'reject' })}>
                      Turn down
                    </Button>
                  </>
                ) : null}
                {manage && t.status === 'pending' && direction === 'outgoing' ? (
                  <Button variant="secondary" onClick={() => setDeciding({ t, action: 'cancel' })}>
                    Withdraw request
                  </Button>
                ) : null}
              </div>
            </div>
          </li>
        ))}
        {list.data && !list.data.data.length ? <li className="text-sm text-muted">No transfers.</li> : null}
      </ul>
      <PlaceDialog
        transfer={placing}
        onClose={() => setPlacing(null)}
        onDone={() => {
          setNotice(`${placing?.studentName} is placed and enrolled.`);
          setPlacing(null);
          list.reload();
        }}
      />
      {deciding ? (
        <FormDialog
          open
          title={deciding.action === 'reject' ? `Turn down the transfer of ${deciding.t.studentName}` : `Withdraw the transfer request for ${deciding.t.studentName}`}
          fields={[{ name: 'note', label: 'Note', required: true }]}
          submitLabel={deciding.action === 'reject' ? 'Turn down' : 'Withdraw'}
          submit={(v) => post(`/transfers/${deciding.t.id}/${deciding.action}`, { note: v.note.trim() })}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}
