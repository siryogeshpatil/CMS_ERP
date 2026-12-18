'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { SchemeBadge, useBatchesAndYears } from '@/components/exams';
import { usePublishedVersions } from '@/components/students';
import { Alert, Button, Dialog, EmptyState, Field, PageHeader, Select, Textarea } from '@/components/ui';
import { get, type Page, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface SchemeRow {
  id: string;
  status: string;
  programmeLabel: string;
  subjectCode: string;
  subjectName: string;
  yearLabel: string;
  components: number;
  heads: Record<string, { formula: string; outOf: number }>;
}

export default function AssessmentSchemesPage() {
  const { can } = useSession();
  const versions = usePublishedVersions();
  const { years } = useBatchesAndYears();
  const [pv, setPv] = useState('');
  const [year, setYear] = useState('');
  const [status, setStatus] = useState('');
  const list = useResource<Page<SchemeRow>>(`/assessment-schemes${query({ programmeVersionId: pv, academicYearId: year, status, limit: 200 })}`);
  const [creating, setCreating] = useState(false);

  return (
    <div>
      <PageHeader
        title="Assessment schemes"
        description="For each subject and academic year: the heads the regulation passes on (such as internal and external), how each is worked out, and the exams that feed it. Marks can be entered once a scheme is approved."
        actions={can('exm.scheme.manage') ? <Button onClick={() => setCreating(true)}>New scheme</Button> : null}
      />
      <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-3">
        <Field label="Programme">
          {(id) => (
            <Select id={id} value={pv} onChange={(e) => setPv(e.target.value)}>
              <option value="">All</option>
              {versions?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Academic year">
          {(id) => (
            <Select id={id} value={year} onChange={(e) => setYear(e.target.value)}>
              <option value="">All</option>
              {years?.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              <option value="draft">Draft</option>
              <option value="approved">Approved</option>
              <option value="retired">Retired</option>
            </Select>
          )}
        </Field>
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {!list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : list.data.data.length === 0 ? (
        <EmptyState title="No assessment schemes">Create one for each subject before the year's exams.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Subject</th>
                <th className="px-4 py-2 font-medium">Programme</th>
                <th className="px-4 py-2 font-medium">Year</th>
                <th className="px-4 py-2 font-medium">Heads</th>
                <th className="px-4 py-2 font-medium">Exams</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((s) => (
                <tr key={s.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <Link href={`/assessment-schemes/${s.id}`} className="font-medium text-brand hover:underline">
                      {s.subjectCode} · {s.subjectName}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{s.programmeLabel}</td>
                  <td className="px-4 py-2">{s.yearLabel}</td>
                  <td className="px-4 py-2">
                    {Object.entries(s.heads)
                      .map(([h, r]) => `${h} ${r.outOf}`)
                      .join(' + ')}
                  </td>
                  <td className="px-4 py-2">{s.components}</td>
                  <td className="px-4 py-2">
                    <SchemeBadge status={s.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewScheme open={creating} onClose={() => setCreating(false)} versions={versions ?? []} years={years ?? []} />
    </div>
  );
}

function NewScheme({
  open,
  onClose,
  versions,
  years,
}: {
  open: boolean;
  onClose: () => void;
  versions: { id: string; label: string; institutionId: string }[];
  years: { id: string; label: string; institutionId: string }[];
}) {
  const router = useRouter();
  const [pv, setPv] = useState('');
  const [subject, setSubject] = useState('');
  const [year, setYear] = useState('');
  const [heads, setHeads] = useState('');
  const [subjects, setSubjects] = useState<{ subjectId: string; code: string; name: string; periodLabel: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = versions.find((v) => v.id === pv);

  useEffect(() => {
    setSubjects([]);
    setSubject('');
    if (!pv) return;
    get<{ periods: { label: string; subjects: { subjectId: string; code: string; name: string }[] }[] }>(`/programme-versions/${pv}/structure`)
      .then((s) => setSubjects(s.periods.flatMap((p) => p.subjects.map((x) => ({ subjectId: x.subjectId, code: x.code, name: x.name, periodLabel: p.label })))))
      .catch((e) => setError(errorText(e)));
    get<Record<string, unknown>>(`/assessment-schemes/template?programmeVersionId=${pv}`)
      .then((t) => {
        const { _etag, ...rest } = t as Record<string, unknown> & { _etag?: number };
        void _etag;
        setHeads(JSON.stringify(rest, null, 2));
      })
      .catch((e) => setError(errorText(e)));
  }, [pv]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(heads);
    } catch {
      setError('The heads are not valid JSON.');
      return;
    }
    setBusy(true);
    try {
      const s = await post<{ id: string }>('/assessment-schemes', { programmeVersionId: pv, subjectId: subject, academicYearId: year, heads: parsed });
      router.push(`/assessment-schemes/${s.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title="New assessment scheme" onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Programme" required>
          {(id) => (
            <Select id={id} required value={pv} onChange={(e) => setPv(e.target.value)}>
              <option value="">Select…</option>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Subject" required>
          {(id) => (
            <Select id={id} required value={subject} disabled={!pv} onChange={(e) => setSubject(e.target.value)}>
              <option value="">Select…</option>
              {subjects.map((s) => (
                <option key={s.subjectId} value={s.subjectId}>
                  {s.code} · {s.name} ({s.periodLabel})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Academic year" required>
          {(id) => (
            <Select id={id} required value={year} disabled={!pv} onChange={(e) => setYear(e.target.value)}>
              <option value="">Select…</option>
              {years
                .filter((y) => !version || y.institutionId === version.institutionId)
                .map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field
          label="Heads"
          required
          hint='One entry per head the regulation has a passing rule for. formula: sum, scaled, weighted, best_n (with "n") or average; outOf: the head maximum.'
        >
          {(id) => <Textarea id={id} required rows={8} value={heads} onChange={(e) => setHeads(e.target.value)} className="font-mono text-xs" />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
