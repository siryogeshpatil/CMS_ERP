'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { formulaLabels, SchemeBadge } from '@/components/exams';
import { FormDialog, numOrNull, orNull } from '@/components/form-dialog';
import { Alert, Button, PageHeader, Textarea } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Component {
  id: string;
  version: number;
  seq: number;
  name: string;
  maxMarks: number;
  weight: number | null;
  scheduledOn: string | null;
  examTypeId: string;
  examTypeCode: string;
  examTypeName: string;
  head: string;
  evaluatorUserId: string | null;
  evaluatorName: string | null;
}
interface Scheme {
  id: string;
  version: number;
  status: string;
  groupId: string;
  institutionId: string;
  programmeLabel: string;
  subjectCode: string;
  subjectName: string;
  yearLabel: string;
  heads: Record<string, { formula: string; outOf: number; n?: number }>;
  components: Component[];
  problems: string[];
}
type Option = { value: string; label: string };

export default function SchemePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const s = useResource<Scheme>(`/assessment-schemes/${id}`);
  const [heads, setHeads] = useState('');
  const [types, setTypes] = useState<Option[]>([]);
  const [staff, setStaff] = useState<Option[]>([]);
  const [dialog, setDialog] = useState<null | 'add' | Component>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = s.data;
  const draft = data?.status === 'draft';
  const manage = can('exm.scheme.manage') && draft;

  useEffect(() => {
    if (data) setHeads(JSON.stringify(data.heads, null, 2));
  }, [data]);
  const groupId = data?.groupId;
  const institutionId = data?.institutionId;
  useEffect(() => {
    if (!groupId || !manage) return;
    get<Page<{ id: string; code: string; name: string; head: string }>>(`/exam-types?groupId=${groupId}&status=active&limit=200`)
      .then((r) => setTypes(r.data.map((t) => ({ value: t.id, label: `${t.code} · ${t.name} (${t.head})` }))))
      .catch(() => setTypes([]));
    get<{ data: { id: string; displayName: string }[] }>(`/teaching-staff?institutionId=${institutionId}`)
      .then((r) => setStaff(r.data.map((u) => ({ value: u.id, label: u.displayName }))))
      .catch(() => setStaff([]));
  }, [groupId, institutionId, manage]);

  if (s.error) return <Alert>{s.error.status === 404 ? 'This scheme does not exist or is outside your access.' : errorText(s.error)}</Alert>;
  if (!data) return <p className="text-sm text-muted">Loading…</p>;

  const saveHeads = async () => {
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
      await api('PATCH', `/assessment-schemes/${id}`, { ifMatch: data.version, body: { heads: parsed } });
      s.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const componentFields = [
    { name: 'examTypeId', label: 'Exam type', type: 'select' as const, options: types, required: true },
    { name: 'seq', label: 'Order', type: 'number' as const, required: true },
    { name: 'name', label: 'Name', type: 'text' as const, required: true, hint: 'Unit test 1, End-semester theory' },
    { name: 'maxMarks', label: 'Maximum marks', type: 'number' as const, required: true },
    { name: 'weight', label: 'Weight (weighted heads only)', type: 'number' as const },
    { name: 'scheduledOn', label: 'Date', type: 'date' as const },
    {
      name: 'evaluatorUserId', label: 'Evaluator', type: 'select' as const, options: staff,
      hint: 'Optional. Teachers of the subject can always enter its marks; an evaluator can too',
    },
  ];
  const toBody = (v: Record<string, string>) => ({
    examTypeId: v.examTypeId, seq: Number(v.seq), name: v.name, maxMarks: Number(v.maxMarks), weight: numOrNull(v.weight),
    scheduledOn: orNull(v.scheduledOn), evaluatorUserId: orNull(v.evaluatorUserId),
  });

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/assessment-schemes" className="text-brand hover:underline">
          Assessment schemes
        </Link>
      </p>
      <PageHeader
        title={`${data.subjectCode} · ${data.subjectName}`}
        description={`${data.programmeLabel} · ${data.yearLabel}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SchemeBadge status={data.status} />
            {can('exm.scheme.approve') && draft ? (
              <ConfirmAction
                label="Approve"
                title="Approve scheme"
                message="Once approved, the heads and the exams' maximum marks are fixed and teachers can enter marks. To change it later, retire it and create a new one."
                run={(reason) => api('POST', `/assessment-schemes/${id}/approve`, { ifMatch: data.version, reason })}
                onDone={s.reload}
              />
            ) : null}
            {can('exm.scheme.approve') && data.status === 'approved' ? (
              <ConfirmAction
                label="Retire"
                title="Retire scheme"
                danger
                message="Results can no longer be computed from this scheme. Give the reason; it is recorded."
                run={(reason) => api('POST', `/assessment-schemes/${id}/retire`, { ifMatch: data.version, reason })}
                onDone={s.reload}
              />
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {draft && data.problems.length ? (
        <div className="mb-4">
          <Alert tone="warning">
            <p className="font-medium">Before this scheme can be approved:</p>
            <ul className="ml-5 list-disc">
              {data.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}

      <section aria-label="Heads" className="mb-6 rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Heads</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Head</th>
              <th className="px-4 py-2 font-medium">Out of</th>
              <th className="px-4 py-2 font-medium">Worked out by</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(data.heads).map(([h, r]) => (
              <tr key={h} className="border-t border-line">
                <td className="px-4 py-2 font-medium">{h}</td>
                <td className="px-4 py-2">{r.outOf}</td>
                <td className="px-4 py-2">{r.formula === 'best_n' ? `Best ${r.n} components, scaled` : formulaLabels[r.formula]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {manage ? (
          <div className="space-y-2 border-t border-line p-4">
            <Textarea aria-label="Heads (JSON)" rows={6} value={heads} onChange={(e) => setHeads(e.target.value)} className="font-mono text-xs" />
            <Button variant="secondary" busy={busy} onClick={saveHeads}>
              Save heads
            </Button>
          </div>
        ) : null}
      </section>

      <section aria-label="Exams" className="rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold text-navy">Exams</h2>
          {manage ? <Button onClick={() => setDialog('add')}>Add exam</Button> : null}
        </div>
        {data.components.length === 0 ? (
          <p className="p-4 text-sm text-muted">No exams yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">#</th>
                <th className="px-4 py-2 font-medium">Exam</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Head</th>
                <th className="px-4 py-2 font-medium">Max</th>
                <th className="px-4 py-2 font-medium">Weight</th>
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">Evaluator</th>
                {manage ? <th className="px-4 py-2" /> : null}
              </tr>
            </thead>
            <tbody>
              {data.components.map((c) => (
                <tr key={c.id} className="border-t border-line">
                  <td className="px-4 py-2">{c.seq}</td>
                  <td className="px-4 py-2 font-medium">{c.name}</td>
                  <td className="px-4 py-2">{c.examTypeCode}</td>
                  <td className="px-4 py-2">{c.head}</td>
                  <td className="px-4 py-2">{c.maxMarks}</td>
                  <td className="px-4 py-2">{c.weight ?? '—'}</td>
                  <td className="px-4 py-2">{c.scheduledOn ?? '—'}</td>
                  <td className="px-4 py-2">{c.evaluatorName ?? '—'}</td>
                  {manage ? (
                    <td className="space-x-3 px-4 py-2 text-right">
                      <button type="button" className="text-brand hover:underline" onClick={() => setDialog(c)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="text-red-700 hover:underline"
                        onClick={() =>
                          api('DELETE', `/scheme-components/${c.id}`)
                            .then(s.reload)
                            .catch((e) => setError(errorText(e)))
                        }
                      >
                        Remove
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <FormDialog
        open={dialog !== null}
        title={dialog === 'add' ? 'Add exam' : 'Edit exam'}
        fields={componentFields}
        initial={
          dialog && dialog !== 'add'
            ? {
                examTypeId: dialog.examTypeId, seq: String(dialog.seq), name: dialog.name, maxMarks: String(dialog.maxMarks),
                weight: dialog.weight === null ? '' : String(dialog.weight), scheduledOn: dialog.scheduledOn ?? '', evaluatorUserId: dialog.evaluatorUserId ?? '',
              }
            : { seq: String(data.components.length + 1) }
        }
        submit={(v) =>
          dialog === 'add' || dialog === null
            ? post(`/assessment-schemes/${id}/components`, toBody(v))
            : api('PATCH', `/scheme-components/${dialog.id}`, { ifMatch: dialog.version, body: toBody(v) })
        }
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          s.reload();
        }}
      />
    </div>
  );
}
