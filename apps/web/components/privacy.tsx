'use client';

import { useResource } from '@/components/academics';
import { Badge, Field, Select } from '@/components/ui';
import type { Page } from '@/lib/api';

export type RequestKind = 'access' | 'correction' | 'erasure' | 'nomination' | 'grievance';
export const KIND_LABELS: Record<RequestKind, string> = {
  access: 'Copy of my personal data',
  correction: 'Correct my personal data',
  erasure: 'Erase my personal data',
  nomination: 'Nominate someone',
  grievance: 'Privacy grievance',
};
export const KIND_HINTS: Record<RequestKind, string> = {
  access: 'A summary of the personal data the college holds about you, to download as a file.',
  correction: 'Say what is wrong and what it should be. The office may ask for a document.',
  erasure: 'Say what you want removed. Records the law requires the college to keep (results, fees, admission) are kept.',
  nomination: 'Name someone who may use these rights for you if you die or cannot act. Give their name, relation and contact.',
  grievance: 'Tell the college how your personal data was misused or mishandled.',
};
export const ERASE_LABELS: Record<string, string> = {
  aadhaar: 'Aadhaar number',
  abc_id: 'ABC ID',
  mobile: 'Mobile number',
  email: 'Email address',
  guardian_contacts: 'Guardians’ phone and email',
  education: 'Previous education records',
};
export type RequestStatus = 'open' | 'completed' | 'rejected';
const STATUS: Record<RequestStatus, [string, 'warn' | 'good' | 'bad']> = { open: ['Open', 'warn'], completed: ['Completed', 'good'], rejected: ['Declined', 'bad'] };
export function RequestBadge({ status, overdue }: { status: RequestStatus; overdue?: boolean }) {
  if (status === 'open' && overdue) return <Badge tone="bad">Overdue</Badge>;
  const [label, tone] = STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}
export const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** The institution to work in: picked, or the only one the user has. */
export function useInstitution(chosen: string) {
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const list = institutions.data?.data ?? [];
  return { list, institutionId: chosen || (list.length === 1 ? list[0].id : '') };
}

export function InstitutionPicker({ list, value, onChange }: { list: { id: string; name: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Institution">
      {(id) => (
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select…</option>
          {list.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}
