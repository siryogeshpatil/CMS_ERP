'use client';

import { useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api';
import { Badge } from './ui';

export const enrolmentStatusLabels: Record<string, string> = {
  admitted: 'Admitted',
  active: 'Active',
  detained: 'Detained',
  transferred: 'Transferred',
  withdrawn: 'Withdrawn',
  completed: 'Completed',
  alumni: 'Alumni',
};

/** The moves the server allows from each status (the database enforces the same list). */
export const nextStatuses: Record<string, string[]> = {
  admitted: ['active', 'withdrawn'],
  active: ['detained', 'transferred', 'withdrawn', 'completed'],
  detained: ['active', 'withdrawn'],
  completed: ['alumni'],
};
export const statusNeedsReason = new Set(['detained', 'transferred', 'withdrawn']);

export function EnrolmentBadge({ status }: { status: string }) {
  const tone = status === 'active' || status === 'completed' || status === 'alumni' ? 'good' : status === 'admitted' ? 'neutral' : status === 'detained' ? 'warn' : 'bad';
  return <Badge tone={tone}>{enrolmentStatusLabels[status] ?? status}</Badge>;
}

export const genderOptions = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'transgender', label: 'Transgender' },
  { value: 'undisclosed', label: 'Prefer not to say' },
];

export const educationLevels = [
  { value: 'secondary', label: 'Secondary (10th)' },
  { value: 'higher_secondary', label: 'Higher secondary (12th)' },
  { value: 'diploma', label: 'Diploma' },
  { value: 'undergraduate', label: 'Undergraduate' },
  { value: 'postgraduate', label: 'Postgraduate' },
  { value: 'doctorate', label: 'Doctorate' },
  { value: 'other', label: 'Other' },
];

export const fullName = (s: { firstName?: unknown; middleName?: unknown; lastName?: unknown }) =>
  [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

export interface VersionOption {
  id: string;
  label: string;
  institutionId: string;
  periodCount: number;
}

/** Published programme versions the user can see, labelled "BCOM 2026". */
export function usePublishedVersions(enabled = true) {
  const [versions, setVersions] = useState<VersionOption[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    Promise.all([
      get<Page<{ id: string; code: string }>>('/programmes?limit=200'),
      get<Page<{ id: string; programmeId: string; versionLabel: string; institutionId: string; periodCount: number }>>(
        '/programme-versions?status=published&limit=200',
      ),
    ])
      .then(([p, v]) => {
        const code = new Map(p.data.map((x) => [x.id, x.code]));
        setVersions(
          v.data
            .filter((x) => code.has(x.programmeId))
            .map((x) => ({ id: x.id, label: `${code.get(x.programmeId)} ${x.versionLabel}`, institutionId: x.institutionId, periodCount: x.periodCount })),
        );
      })
      .catch(() => setVersions([]));
  }, [enabled]);
  return versions;
}
