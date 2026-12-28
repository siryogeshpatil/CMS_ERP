'use client';

import { rupees } from '@/components/fees';
import { Badge } from '@/components/ui';

export const DRIVE_STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  draft: ['neutral', 'Draft'], open: ['good', 'Open'], closed: ['warn', 'Applications closed'], completed: ['neutral', 'Completed'], cancelled: ['bad', 'Cancelled'],
};
export const APP_STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  applied: ['neutral', 'Applied'], in_process: ['warn', 'In process'], selected: ['good', 'Selected'], rejected: ['bad', 'Not selected'], withdrawn: ['neutral', 'Withdrawn'],
};
export const OFFER_STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  offered: ['warn', 'Offered'], accepted: ['good', 'Accepted'], declined: ['neutral', 'Declined'], revoked: ['bad', 'Revoked'],
};

export function StatusBadge({ map, status }: { map: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]>; status: string }) {
  const [tone, label] = map[status] ?? ['neutral', status];
  return <Badge tone={tone}>{label}</Badge>;
}

/** Pay for a drive or offer: a yearly CTC for placements, a monthly stipend for internships. */
export function pay(kind: string, min: number | null, max?: number | null) {
  const unit = kind === 'internship' ? ' a month' : ' a year';
  if (min === null && (max === null || max === undefined)) return '';
  if (max === null || max === undefined || max === min) return `${rupees(min ?? 0)}${unit}`;
  if (min === null) return `up to ${rupees(max)}${unit}`;
  return `${rupees(min)} to ${rupees(max)}${unit}`;
}

export const fmtDateTime = (s: string) => new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** A datetime-local value for an input, in the browser's time zone. */
export function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface Drive {
  id: string;
  version: number;
  institutionId: string;
  employerId: string;
  employer: string;
  kind: 'placement' | 'internship';
  title: string;
  description: string;
  location: string | null;
  payMin: number | null;
  payMax: number | null;
  applyFrom: string;
  applyUntil: string;
  rounds: string[];
  batchIds: string[];
  batchCodes: string[];
  minCgpa: number | null;
  maxBacklogs: number | null;
  minSecondaryPct: number | null;
  minHigherSecondaryPct: number | null;
  minSessionsAttended: number | null;
  /** Which kinds of session count; null for every kind. */
  sessionKinds: ('talk' | 'training')[] | null;
  openToPlaced: boolean;
  status: string;
  openedAt: string | null;
  cancelReason: string | null;
  applicants: number;
  selected: number;
  accepted: number;
  funnel?: { round: number; name: string; taken: number; cleared: number; waiting: number }[];
}

/** How a drive's attendance rule names the sessions it counts. */
export function sessionsText(kinds: string[] | null, n: number) {
  const one = n === 1;
  if (!kinds || kinds.length !== 1) return one ? 'talk or training session' : 'talks or training sessions';
  return kinds[0] === 'talk' ? (one ? 'pre-placement talk' : 'pre-placement talks') : one ? 'training session' : 'training sessions';
}

/** The eligibility rules of a drive in plain words. */
export function rulesText(r: { minCgpa: number | null; maxBacklogs: number | null; minSecondaryPct: number | null; minHigherSecondaryPct: number | null; openToPlaced: boolean; minSessionsAttended?: number | null; sessionKinds?: string[] | null }, kind: string) {
  const out: string[] = [];
  if (r.minCgpa !== null) out.push(`CGPA ${r.minCgpa} or more`);
  if (r.maxBacklogs !== null) out.push(r.maxBacklogs === 0 ? 'no backlogs' : `at most ${r.maxBacklogs} backlogs`);
  if (r.minSecondaryPct !== null) out.push(`Class 10 ${r.minSecondaryPct}% or more`);
  if (r.minHigherSecondaryPct !== null) out.push(`Class 12 ${r.minHigherSecondaryPct}% or more`);
  if (r.minSessionsAttended) out.push(`${r.minSessionsAttended} ${sessionsText(r.sessionKinds ?? null, r.minSessionsAttended)} attended`);
  if (kind === 'placement' && r.openToPlaced) out.push('open to students already placed');
  return out.length ? out.join(' · ') : 'No minimum rules';
}

export const INTERNSHIP_STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  ongoing: ['warn', 'Ongoing'], completed: ['good', 'Completed'], dropped: ['bad', 'Dropped'],
};
