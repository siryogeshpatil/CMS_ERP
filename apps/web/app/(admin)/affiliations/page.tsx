'use client';

import { useState } from 'react';
import { ResourcePage, StatusBadge, type Row } from '@/components/resource';
import { Alert, Button, Dialog } from '@/components/ui';
import { get } from '@/lib/api';

const statuses = [
  { value: 'active', label: 'Active' },
  { value: 'applied', label: 'Applied' },
  { value: 'expired', label: 'Expired' },
  { value: 'withdrawn', label: 'Withdrawn' },
  { value: 'cancelled', label: 'Cancelled' },
];

interface HistoryEntry {
  at: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

const tracked = ['affiliation_no', 'valid_from', 'valid_to', 'status', 'sanctioned_intake', 'approval_ref', 'registration_no', 'notes'];

function History({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const show = () => {
    setOpen(true);
    setEntries(null);
    get<{ data: HistoryEntry[] }>(`/affiliations/${row.id}/history`)
      .then((r) => setEntries(r.data))
      .catch((e) => setError(e.message));
  };
  return (
    <>
      <Button variant="ghost" onClick={show}>
        History
      </Button>
      <Dialog open={open} title={`History of ${String(row.affiliationNo)}`} onClose={() => setOpen(false)} wide>
        {error ? <Alert>{error}</Alert> : null}
        {entries === null && !error ? <div className="h-4 animate-pulse rounded bg-line" /> : null}
        <ol className="space-y-4 text-sm">
          {entries?.map((e, i) => (
            <li key={i} className="rounded-md border border-line p-3">
              <p className="font-medium">
                {e.action === 'insert' ? 'Recorded' : 'Changed'} on {new Date(e.at).toLocaleString('en-IN')}
              </p>
              {e.reason ? <p className="text-muted">Reason: {e.reason}</p> : null}
              <ul className="mt-2 space-y-1">
                {tracked
                  .filter((k) => e.action === 'insert' ? e.after?.[k] != null : e.before?.[k] !== e.after?.[k])
                  .map((k) => (
                    <li key={k}>
                      <span className="text-muted">{k.replaceAll('_', ' ')}: </span>
                      {e.action === 'insert' ? String(e.after?.[k]) : `${String(e.before?.[k] ?? '—')} → ${String(e.after?.[k] ?? '—')}`}
                    </li>
                  ))}
              </ul>
            </li>
          ))}
        </ol>
      </Dialog>
    </>
  );
}

export default function AffiliationsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Affiliations',
        singular: 'Affiliation',
        description: 'Affiliation and approval records, with validity dates and full change history.',
        path: '/affiliations',
        permissions: { create: 'org.affiliation.manage', update: 'org.affiliation.manage' },
        lookups: { institutions: '/institutions', authorities: '/universities' },
        columns: [
          { key: 'affiliationNo', label: 'Affiliation no.' },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'authorityId', label: 'Awarding body', render: (r, l) => l.authorities?.get(String(r.authorityId)) ?? '—' },
          { key: 'validity', label: 'Valid', render: (r) => `${String(r.validFrom)} to ${r.validTo ? String(r.validTo) : 'open'}` },
          { key: 'sanctionedIntake', label: 'Intake' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => <History row={r} />,
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          { name: 'authorityId', label: 'Awarding body', type: 'ref', ref: { path: '/universities' }, required: true, createOnly: true },
          { name: 'affiliationNo', label: 'Affiliation number', type: 'text', required: true, createOnly: true },
          { name: 'coverageCode', label: 'Coverage', type: 'text', createOnly: true, placeholder: 'ALL', hint: 'Which programmes it covers; ALL until programmes are set up' },
          { name: 'approvalRef', label: 'Approval reference', type: 'text' },
          { name: 'registrationNo', label: 'Registration number', type: 'text' },
          { name: 'validFrom', label: 'Valid from', type: 'date', required: true },
          { name: 'validTo', label: 'Valid to', type: 'date', hint: 'Leave empty if open-ended' },
          { name: 'sanctionedIntake', label: 'Sanctioned intake', type: 'number' },
          { name: 'status', label: 'Status', type: 'select', options: statuses, required: true },
          { name: 'notes', label: 'Notes', type: 'textarea' },
        ],
        filters: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'status', label: 'Status', type: 'select', options: statuses },
          {
            name: 'expiringWithinDays',
            label: 'Expiring',
            type: 'select',
            options: [
              { value: '30', label: 'within 30 days' },
              { value: '90', label: 'within 90 days' },
              { value: '180', label: 'within 180 days' },
            ],
          },
        ],
      }}
    />
  );
}
