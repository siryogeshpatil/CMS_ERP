'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page } from '@/lib/api';

interface AuditRow {
  id: string;
  auditDate: string;
  yearLabel: string;
  unitName: string;
  kind: 'internal' | 'external';
  status: 'draft' | 'approved';
  recommendations: number;
  pending: number;
  overdue: number;
}

export default function AcademicAuditsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const years = useResource<Page<{ id: string; label: string }>>(institutionId ? `/academic-years?institutionId=${institutionId}&limit=200` : null);
  const [yearId, setYearId] = useState('');
  const list = useResource<{ data: AuditRow[]; canManage: boolean }>(
    institutionId ? `/accreditation/audits?institutionId=${institutionId}${yearId ? `&academicYearId=${yearId}` : ''}` : null,
  );
  const [creating, setCreating] = useState(false);
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Academic audits"
        description="Academic and administrative audits of departments: who audited, the findings and recommendations, and compliance with each for the compliance report."
        actions={
          list.data?.canManage ? (
            <Button onClick={() => setCreating(true)} disabled={!institutionId}>
              New audit
            </Button>
          ) : null
        }
      />
      {picker}
      {institutionId ? (
        <div className="mb-4 max-w-xs">
          <Field label="Academic year">
            {(id) => (
              <Select id={id} value={yearId} onChange={(e) => setYearId(e.target.value)}>
                <option value="">All years</option>
                {(years.data?.data ?? []).map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No academic audits recorded yet" /> : null}
      {rows.length ? (
        <div className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Date</th>
                <th className="px-4 py-2">Audited</th>
                <th className="px-4 py-2">Year</th>
                <th className="px-4 py-2">Report</th>
                <th className="px-4 py-2">Recommendations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((a) => (
                <tr key={a.id} aria-label={`${a.unitName} ${a.auditDate}`}>
                  <td className="px-4 py-2">{a.auditDate}</td>
                  <td className="px-4 py-2">
                    <Link href={`/academic-audits/${a.id}`} className="font-medium text-brand underline">
                      {a.unitName}
                    </Link>
                    <p className="text-muted">{a.kind === 'external' ? 'External audit' : 'Internal audit'}</p>
                  </td>
                  <td className="px-4 py-2">{a.yearLabel}</td>
                  <td className="px-4 py-2">{a.status === 'approved' ? <Badge tone="good">Approved</Badge> : <Badge>Draft</Badge>}</td>
                  <td className="px-4 py-2">
                    {a.recommendations} ({a.pending} pending{a.overdue ? `, ${a.overdue} overdue` : ''})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {institutionId ? (
        <section aria-label="Compliance report" className="max-w-2xl rounded-lg border border-line bg-white p-4">
          <h2 className="mb-1 text-lg font-semibold text-navy">Compliance report</h2>
          {yearId ? (
            <>
              <p className="mb-2 text-sm text-muted">Every recommendation of the year&apos;s approved audit reports, and what was done to comply.</p>
              <div className="flex gap-3 text-sm">
                {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
                  <a
                    key={f}
                    className="font-medium text-brand underline"
                    href={`/api/v1/accreditation/audits/compliance?institutionId=${institutionId}&academicYearId=${yearId}&format=${f}`}
                  >
                    Download {f.toUpperCase()}
                  </a>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">Choose an academic year to download its compliance report.</p>
          )}
        </section>
      ) : null}
      <NewAuditDialog open={creating} institutionId={institutionId} years={years.data?.data ?? []} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewAuditDialog({ open, institutionId, years, onClose }: { open: boolean; institutionId: string; years: { id: string; label: string }[]; onClose: () => void }) {
  const router = useRouter();
  const departments = useResource<Page<{ id: string; name: string }>>(open && institutionId ? `/departments?institutionId=${institutionId}&status=active&limit=200` : null);
  const [v, setV] = useState({ academicYearId: '', departmentId: '', kind: 'internal', auditDate: '', auditors: '', scope: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const a = await api<{ id: string }>('POST', '/accreditation/audits', {
        body: { institutionId, ...v, departmentId: v.departmentId || null, auditors: v.auditors.trim() },
      });
      router.push(`/academic-audits/${a.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New academic audit" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Academic year" required>
            {(id) => (
              <Select id={id} required value={v.academicYearId} onChange={(e) => setV({ ...v, academicYearId: e.target.value })}>
                <option value="">Select…</option>
                {years.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Date" required>
            {(id) => <Input id={id} type="date" required value={v.auditDate} onChange={(e) => setV({ ...v, auditDate: e.target.value })} />}
          </Field>
          <Field label="Department">
            {(id) => (
              <Select id={id} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                <option value="">Whole institution</option>
                {(departments.data?.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Kind" required>
            {(id) => (
              <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                <option value="internal">Internal</option>
                <option value="external">External (outside experts)</option>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Auditors" required>
          {(id) => <Input id={id} required minLength={2} maxLength={2000} value={v.auditors} onChange={(e) => setV({ ...v, auditors: e.target.value })} />}
        </Field>
        <Field label="What was audited">{(id) => <Textarea id={id} rows={3} maxLength={10000} value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} />}</Field>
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
