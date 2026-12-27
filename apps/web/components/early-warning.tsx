'use client';

import { Badge } from './ui';

export interface Flag {
  id: string;
  institutionId: string;
  enrolmentId: string;
  enrolmentNo: string;
  studentName: string;
  batchCode: string;
  ruleId: string;
  ruleName: string;
  kind: string;
  severity: 'low' | 'medium' | 'high';
  firstValue: number;
  lastValue: number;
  detail: string;
  status: 'open' | 'in_progress' | 'closed' | 'cleared';
  raisedAt: string;
  checkedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  outcome: string | null;
  version: number;
  mentorName: string | null;
  interventions: number;
  canAct: boolean;
}

export type SimpleKind = 'attendance_below' | 'marks_below' | 'fees_overdue' | 'backlogs';
export interface Condition {
  kind: SimpleKind;
  params: Record<string, number>;
}

export interface Rule {
  id: string;
  institutionId: string;
  name: string;
  kind: SimpleKind | 'combined';
  /** A simple rule's numbers; a combined rule's are under conditions. */
  params: Record<string, number> & { conditions?: Condition[] };
  severity: 'low' | 'medium' | 'high';
  active: boolean;
  /** Shown to the student with their flag; null keeps the flags to staff. */
  studentMessage: string | null;
  lastRunAt: string | null;
  liveFlags: number;
  version: number;
}

export const kinds: { value: SimpleKind; label: string; params: { name: string; label: string }[] }[] = [
  { value: 'attendance_below', label: 'Attendance below', params: [
    { name: 'percent', label: 'Attendance below (%)' }, { name: 'days', label: 'Over the last (days)' }, { name: 'minLectures', label: 'Only after this many lectures' },
  ] },
  { value: 'marks_below', label: 'Marks below', params: [
    { name: 'percent', label: 'Marks below (%)' }, { name: 'days', label: 'In assessments approved in the last (days)' }, { name: 'minAssessments', label: 'Only after this many assessments' },
  ] },
  { value: 'fees_overdue', label: 'Fees overdue', params: [
    { name: 'graceDays', label: 'Days after the due date' }, { name: 'minAmount', label: 'At least this much owed (₹)' },
  ] },
  { value: 'backlogs', label: 'Backlogs', params: [{ name: 'count', label: 'Backlogs in the latest result, at least' }] },
];

export const interventionKinds = [
  { value: 'meeting', label: 'Meeting' },
  { value: 'phone_call', label: 'Phone call' },
  { value: 'parent_contact', label: 'Contacted parent' },
  { value: 'counselling', label: 'Counselling' },
  { value: 'remedial_class', label: 'Remedial class' },
  { value: 'other', label: 'Other' },
];

export function ruleText(r: { kind: Rule['kind']; params: Rule['params'] }): string {
  const p = r.params;
  switch (r.kind) {
    case 'combined':
      return (p.conditions ?? []).map((c) => ruleText(c)).join(', and ');
    case 'attendance_below':
      return `Attendance under ${p.percent}% over ${p.days} days (after ${p.minLectures} lectures)`;
    case 'marks_below':
      return `Marks under ${p.percent}% in assessments approved in ${p.days} days (after ${p.minAssessments})`;
    case 'fees_overdue':
      return `At least ₹${p.minAmount} owed ${p.graceDays} days after the due date`;
    default:
      return `${p.count} or more backlogs in the latest published result`;
  }
}

export function SeverityBadge({ s }: { s: Flag['severity'] }) {
  return <Badge tone={s === 'high' ? 'bad' : s === 'medium' ? 'warn' : 'neutral'}>{s.charAt(0).toUpperCase() + s.slice(1)}</Badge>;
}

export function FlagStatus({ s }: { s: Flag['status'] }) {
  const label = { open: 'Open', in_progress: 'In progress', closed: 'Closed', cleared: 'Cleared' }[s];
  return <Badge tone={s === 'open' ? 'warn' : s === 'in_progress' ? 'neutral' : 'good'}>{label}</Badge>;
}
