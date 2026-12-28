'use client';

import { Badge } from '@/components/ui';

export interface Rules {
  version: number | null;
  targetPercent: number | null;
  levels: { level: number; minPercent: number }[];
  targetLevel: number | null;
  poDirectWeight: number | null;
  headWeights?: Record<string, number> | null;
  coDirectWeight?: number | null;
}

export interface SchemeRow {
  id: string;
  programmeVersionId: string;
  academicYearId: string;
  programmeLabel: string;
  subjectCode: string;
  subjectName: string;
  yearLabel: string;
  components: number;
  mappedComponents: number;
}

/** A level against the target: met, below, or not assessed yet. */
export function LevelBadge({ level, met }: { level: number | null; met: boolean | null }) {
  if (level === null) return <Badge>Not assessed yet</Badge>;
  return <Badge tone={met ? 'good' : 'warn'}>{`Level ${level}`}</Badge>;
}

export const fmt = (n: number | null) => (n === null ? '—' : String(n));

/** The rules in one line, e.g. "Target 60% of marks; levels 1 at 40%, 2 at 60%, 3 at 80% of students; target level 2". */
export function rulesText(r: Rules) {
  if (r.targetPercent === null) return 'No attainment rules set';
  return `A student attains an outcome with ${r.targetPercent}% of its marks. Levels: ${r.levels
    .map((l) => `${l.level} when ${l.minPercent}% of students attain`)
    .join(', ')}. Target level ${r.targetLevel}.${
    r.headWeights
      ? ` Levels are worked out for each head and blended: ${Object.entries(r.headWeights)
          .map(([h, w]) => `${h} ${w}`)
          .join(', ')}.`
      : ''
  }${
    r.coDirectWeight === null || r.coDirectWeight === undefined
      ? ''
      : ` CO levels blend direct attainment ${r.coDirectWeight}% with course-end surveys ${100 - r.coDirectWeight}%.`
  }`;
}
