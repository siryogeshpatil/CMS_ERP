import { Badge } from '@/components/ui';

export const rupees = (n: number | null | undefined) => `₹${Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const claimStatusText: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', closed: 'Closed' };

export function ClaimBadge({ status }: { status: string }) {
  return <Badge tone={status === 'closed' ? 'good' : status === 'submitted' ? 'warn' : 'neutral'}>{claimStatusText[status] ?? status}</Badge>;
}

export function DecisionBadge({ decision }: { decision: string }) {
  if (decision === 'sanctioned') return <Badge tone="good">Sanctioned</Badge>;
  if (decision === 'rejected') return <Badge tone="bad">Turned down</Badge>;
  return <Badge>Awaiting decision</Badge>;
}

export interface ClaimTotals {
  students: number;
  pending: number;
  claimed: number;
  sanctioned: number;
  rejected: number;
  received: number;
  outstanding: number;
}
