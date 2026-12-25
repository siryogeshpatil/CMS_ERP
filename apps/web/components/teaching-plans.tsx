import { Badge } from '@/components/ui';

export type PlanStatus = 'none' | 'draft' | 'submitted' | 'approved' | 'returned';

export interface PlanProgress {
  entries: number;
  due: number;
  covered: number;
  behind: number;
  lecturesPlanned: number;
  unplannedLectures?: number;
}

export const planStatusText: Record<PlanStatus, string> = {
  none: 'Not started',
  draft: 'Draft',
  submitted: 'Waiting for approval',
  approved: 'Approved',
  returned: 'Returned for changes',
};

export function PlanBadge({ status }: { status: PlanStatus }) {
  const tone = status === 'approved' ? 'good' : status === 'returned' ? 'bad' : status === 'submitted' ? 'warn' : 'neutral';
  return <Badge tone={tone}>{planStatusText[status]}</Badge>;
}

/** "3 of 4 due covered, 1 behind" in words. */
export function progressText(p: PlanProgress | null) {
  if (!p) return 'No plan yet';
  if (!p.entries) return 'No entries yet';
  const due = p.due ? `${p.due - p.behind} of ${p.due} due so far covered` : 'nothing due yet';
  return `${p.entries} ${p.entries === 1 ? 'entry' : 'entries'}, ${due}${p.behind ? `, ${p.behind} behind` : ''}`;
}
