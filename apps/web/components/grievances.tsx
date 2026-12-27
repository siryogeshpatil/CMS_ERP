'use client';

import { when } from '@/components/exams';
import { Badge } from '@/components/ui';

export type GrievanceStatus = 'open' | 'in_progress' | 'resolved' | 'rejected' | 'closed';

export const STATUS: Record<GrievanceStatus, [string, 'warn' | 'good' | 'neutral' | 'bad']> = {
  open: ['Open', 'warn'],
  in_progress: ['Being looked into', 'warn'],
  resolved: ['Resolved', 'good'],
  rejected: ['Not upheld', 'bad'],
  closed: ['Closed', 'neutral'],
};

export function StatusBadge({ status }: { status: GrievanceStatus }) {
  const [label, tone] = STATUS[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

export interface TrailItem {
  id: string;
  at: string;
  kind: string;
  by: string;
  fromStatus: GrievanceStatus | null;
  toStatus: GrievanceStatus | null;
  body: string | null;
  internal?: boolean;
  assignedToName?: string | null;
}

function describe(a: TrailItem): string {
  switch (a.kind) {
    case 'submitted':
      return 'raised the grievance';
    case 'comment':
      return a.internal ? 'added an internal note' : 'replied';
    case 'assigned':
      return `assigned it to ${a.assignedToName ?? 'a handler'}`;
    case 'status':
      return a.toStatus === 'in_progress' ? 'took it up' : a.toStatus === 'resolved' ? 'resolved it' : 'did not uphold it';
    case 'escalated':
      return 'escalated it';
    case 'reopened':
      return 'reopened it';
    case 'closed':
      return 'closed it';
    case 'withdrawn':
      return 'withdrew it';
    default:
      return a.kind;
  }
}

/** The action trail, oldest first. Staff see internal notes marked as such; students never receive them. */
export function Trail({ items }: { items: TrailItem[] }) {
  return (
    <ol aria-label="History" className="space-y-3">
      {items.map((a) => (
        <li key={a.id} className={`rounded-lg border p-3 text-sm ${a.internal ? 'border-accent/40 bg-accent/5' : 'border-line bg-white'}`}>
          <p className="text-muted">
            <span className="font-medium text-ink">{a.by}</span> {describe(a)} · {when(a.at)}
            {a.internal ? ' · staff only' : ''}
          </p>
          {a.body ? <p className="mt-1 whitespace-pre-line">{a.body}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export const hoursLabel = (h: number) => (h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`);

export interface GrievanceFile {
  id: string;
  name: string;
  kind: string;
  sizeBytes: number;
  at: string;
}

/** Files with a grievance, as download links. */
export function GrievanceFiles({ files, base, q = '' }: { files: GrievanceFile[]; base: string; q?: string }) {
  if (!files.length) return null;
  return (
    <ul aria-label="Files" className="mt-3 space-y-1 text-sm">
      {files.map((f) => (
        <li key={f.id}>
          <a className="text-brand hover:underline" href={`/api/v1${base}/files/${f.id}${q}`}>
            {f.name}
          </a>{' '}
          <span className="text-muted">{f.sizeBytes >= 1048576 ? `${(f.sizeBytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.sizeBytes / 1024))} KB`}</span>
        </li>
      ))}
    </ul>
  );
}
