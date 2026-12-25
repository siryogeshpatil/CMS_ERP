'use client';

import { useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api';
import { usePublishedVersions } from './students';
import { Badge, Field, Select } from './ui';

export const weekdays = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const kindLabels: Record<string, string> = { lecture: 'Lecture', tutorial: 'Tutorial', practical: 'Practical' };

export interface Lecture {
  id: string;
  version: number;
  lectureNo: string;
  assignmentId: string;
  termId: string;
  batchId: string;
  batchCode: string;
  divisionId: string | null;
  divisionCode: string | null;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  kind: string;
  facultyUserId: string;
  facultyName: string;
  scheduledFacultyUserId: string;
  roomId: string | null;
  roomCode: string | null;
  lectureDate: string;
  startTime: string;
  endTime: string;
  status: 'scheduled' | 'completed' | 'cancelled';
  topicCovered: string | null;
  planItemId?: string | null;
  planItemTitle?: string | null;
  note: string | null;
  institutionId: string;
  marked: number;
}

export const classLabel = (x: { batchCode: string; divisionCode: string | null }) =>
  `${x.batchCode}${x.divisionCode ? ` · Division ${x.divisionCode}` : ' · whole batch'}`;

export function LectureBadge({ status }: { status: string }) {
  return (
    <Badge tone={status === 'completed' ? 'good' : status === 'cancelled' ? 'bad' : 'neutral'}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>
  );
}

export const standingLabels: Record<string, string> = {
  eligible: 'Eligible',
  needs_condonation: 'Needs condonation',
  not_eligible: 'Not eligible',
};
export function StandingBadge({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted">No lectures yet</span>;
  return <Badge tone={value === 'eligible' ? 'good' : value === 'needs_condonation' ? 'warn' : 'bad'}>{standingLabels[value]}</Badge>;
}

export interface TermOption {
  id: string;
  label: string;
  programmeVersionId: string | null;
  periodSeq: number | null;
  institutionId: string;
  startDate: string;
  endDate: string;
}

/** Terms the user can see, labelled with their programme ("Semester 1 · BCOM 2026"). */
export function useTerms() {
  const versions = usePublishedVersions();
  const [terms, setTerms] = useState<TermOption[] | null>(null);
  useEffect(() => {
    get<Page<TermOption>>('/academic-terms?limit=200')
      .then((r) => setTerms(r.data))
      .catch(() => setTerms([]));
  }, []);
  if (!terms || !versions) return null;
  const pv = new Map(versions.map((v) => [v.id, v.label]));
  return terms.map((t) => ({ ...t, label: `${t.label}${t.programmeVersionId ? ` · ${pv.get(t.programmeVersionId) ?? ''}` : ''} (${t.startDate} to ${t.endDate})` }));
}

export interface ClassChoice {
  term: TermOption | null;
  batchId: string;
  divisionId: string;
}

/** Term, then batch, then division (or the whole batch). */
export function ClassPicker({ value, onChange, divisions = true }: { value: ClassChoice; onChange: (v: ClassChoice) => void; divisions?: boolean }) {
  const terms = useTerms();
  const [batches, setBatches] = useState<{ id: string; code: string; name: string }[]>([]);
  const [divs, setDivs] = useState<{ id: string; code: string }[]>([]);
  const pv = value.term?.programmeVersionId;
  const inst = value.term?.institutionId;
  useEffect(() => {
    setBatches([]);
    if (!value.term) return;
    get<Page<{ id: string; code: string; name: string }>>(
      pv ? `/batches?programmeVersionId=${pv}&status=active&limit=200` : `/batches?institutionId=${inst}&status=active&limit=200`,
    )
      .then((r) => setBatches(r.data))
      .catch(() => setBatches([]));
  }, [value.term, pv, inst]);
  useEffect(() => {
    setDivs([]);
    if (!value.batchId || !divisions) return;
    get<{ divisions: { id: string; code: string; status: string }[] }>(`/batches/${value.batchId}`)
      .then((b) => setDivs(b.divisions.filter((d) => d.status === 'active')))
      .catch(() => setDivs([]));
  }, [value.batchId, divisions]);
  return (
    <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-3">
      <Field label="Term">
        {(id) => (
          <Select
            id={id}
            value={value.term?.id ?? ''}
            onChange={(e) => onChange({ term: terms?.find((t) => t.id === e.target.value) ?? null, batchId: '', divisionId: '' })}
          >
            <option value="">{terms === null ? 'Loading…' : 'Select a term…'}</option>
            {terms?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Batch">
        {(id) => (
          <Select id={id} value={value.batchId} disabled={!value.term} onChange={(e) => onChange({ ...value, batchId: e.target.value, divisionId: '' })}>
            <option value="">Select a batch…</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} · {b.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {divisions ? (
        <Field label="Division">
          {(id) => (
            <Select id={id} value={value.divisionId} disabled={!value.batchId} onChange={(e) => onChange({ ...value, divisionId: e.target.value })}>
              <option value="">Whole batch</option>
              {divs.map((d) => (
                <option key={d.id} value={d.id}>
                  Division {d.code}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </div>
  );
}
