'use client';

import { VersionBadge } from './academics';
import { Badge } from './ui';

export interface VersionRow {
  id: string;
  frameworkId: string;
  label: string;
  status: 'draft' | 'published' | 'retired';
  copiedFrom: string | null;
  publishedAt: string | null;
  version: number;
  criteria: number;
  metrics: number;
}

export interface FrameworkRow {
  id: string;
  groupId: string;
  institutionId: string | null;
  institutionName: string | null;
  code: string;
  name: string;
  body: string;
  unit: 'institution' | 'programme';
  description: string;
  version: number;
  canManage: boolean;
  versions: VersionRow[];
}

export interface Criterion {
  id: string;
  parentId: string | null;
  code: string;
  title: string;
  seq: number;
  version: number;
}

export interface Metric {
  id: string;
  criterionId: string;
  code: string;
  title: string;
  kind: 'quantitative' | 'qualitative';
  valueType: 'number' | 'percent' | 'text' | 'yes_no';
  unit: string;
  weightage: number | null;
  description: string;
  seq: number;
  /** The data source the metric is filled from, if linked. */
  source: string | null;
  version: number;
}

/** A figure the system can work out from the other modules (GET /accreditation/sources). */
export interface DataSource {
  key: string;
  label: string;
  area: string;
  description: string;
  valueType: 'number' | 'percent';
  byProgramme: boolean;
}

export interface VersionDetail extends Omit<VersionRow, 'criteria' | 'metrics'> {
  framework: FrameworkRow;
  criteria: Criterion[];
  metrics: Metric[];
}

export interface MetricValue {
  id: string;
  metricId: string;
  numberValue: number | null;
  textValue: string | null;
  boolValue: boolean | null;
  notes: string;
  status: 'draft' | 'final';
  finalisedAt: string | null;
  finalisedBy: string | null;
  version: number;
}

export interface EvidenceRef {
  id: string;
  title: string;
  url: string | null;
  fileName: string | null;
}

export interface Tally {
  metrics: number;
  withValue: number;
  final: number;
  withEvidence: number;
  ready: number;
}

export interface Workspace {
  framework: FrameworkRow;
  version: { id: string; label: string; status: string };
  institutionId: string;
  academicYearId: string;
  programmeId: string | null;
  canManage: boolean;
  canVerify: boolean;
  criteria: Criterion[];
  metrics: (Metric & { value: MetricValue | null; evidence: EvidenceRef[] })[];
  readiness: (Tally & { criterionId: string; code: string; title: string })[];
  total: Tally;
}

export interface Evidence {
  id: string;
  institutionId: string;
  academicYearId: string;
  yearLabel: string;
  programmeId: string | null;
  programmeCode: string | null;
  title: string;
  description: string;
  url: string | null;
  fileId: string | null;
  fileName: string | null;
  fileSize: number | null;
  version: number;
  metrics: { id: string; code: string; title: string }[];
}

export const valueTypes = [
  { value: 'number', label: 'Number' },
  { value: 'percent', label: 'Percentage' },
  { value: 'text', label: 'Description' },
  { value: 'yes_no', label: 'Yes or no' },
];

export const StatusBadge = VersionBadge;

/** A value as shown in a table. */
export function showValue(m: Pick<Metric, 'valueType' | 'unit'>, v: MetricValue | null): string {
  if (!v) return '—';
  if (m.valueType === 'yes_no') return v.boolValue ? 'Yes' : 'No';
  if (m.valueType === 'text') return v.textValue ?? '';
  const n = v.numberValue ?? 0;
  return m.valueType === 'percent' ? `${n}%` : `${n}${m.unit ? ` ${m.unit}` : ''}`;
}

export function ValueBadge({ v }: { v: MetricValue | null }) {
  if (!v) return <Badge tone="bad">No value</Badge>;
  return v.status === 'final' ? <Badge tone="good">Final</Badge> : <Badge tone="warn">Draft</Badge>;
}

/** Share of metrics that are ready (final value and evidence), as a whole percentage. */
export function readyPercent(t: Tally): number {
  return t.metrics ? Math.round((t.ready * 100) / t.metrics) : 0;
}

/** Criteria in display order: each top-level criterion followed by its key indicators. */
export function ordered(criteria: Criterion[]): (Criterion & { depth: number })[] {
  const tops = criteria.filter((c) => !c.parentId);
  return tops.flatMap((t) => [{ ...t, depth: 0 }, ...criteria.filter((c) => c.parentId === t.id).map((c) => ({ ...c, depth: 1 }))]);
}
