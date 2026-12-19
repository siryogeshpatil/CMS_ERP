'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import type { Evidence } from '@/components/accreditation';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { api, type Page } from '@/lib/api';

export default function AccreditationEvidencePage() {
  const { institutionId, picker } = useInstitutionChoice();
  const years = useResource<Page<{ id: string; label: string }>>(institutionId ? `/academic-years?institutionId=${institutionId}&limit=200` : null);
  const [yearId, setYearId] = useState('');
  const list = useResource<{ data: Evidence[]; canManage: boolean }>(
    institutionId ? `/accreditation/evidence?institutionId=${institutionId}${yearId ? `&academicYearId=${yearId}` : ''}` : null,
  );
  const [error, setError] = useState<string | null>(null);
  const rows = list.data?.data ?? [];
  const remove = async (e: Evidence) => {
    setError(null);
    try {
      await api('DELETE', `/accreditation/evidence/${e.id}`, { ifMatch: e.version });
      list.reload();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div>
      <PageHeader
        title="Accreditation evidence"
        description="Every document and link kept as accreditation evidence, by academic year, with the metrics it supports. Add evidence from Accreditation data, against the metric it proves."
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
      {error ? (
        <Alert>
          <span className="whitespace-pre-line">{error}</span>
        </Alert>
      ) : null}
      {list.data && !rows.length ? <EmptyState title="No evidence yet" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Evidence</th>
                <th className="px-4 py-2">Year</th>
                <th className="px-4 py-2">Metrics</th>
                <th className="px-4 py-2">File or link</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((e) => (
                <tr key={e.id} aria-label={e.title}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{e.title}</span>
                    {e.description ? <p className="text-muted">{e.description}</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    {e.yearLabel}
                    {e.programmeCode ? ` · ${e.programmeCode}` : ''}
                  </td>
                  <td className="px-4 py-2">{e.metrics.length ? e.metrics.map((m) => m.code).join(', ') : '—'}</td>
                  <td className="px-4 py-2">
                    {e.fileId ? (
                      <a className="text-brand underline" href={`/api/v1/accreditation/evidence/${e.id}/file`}>
                        {e.fileName}
                      </a>
                    ) : e.url ? (
                      <a className="text-brand underline" href={e.url} target="_blank" rel="noreferrer">
                        Open link
                      </a>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {list.data?.canManage ? (
                      <Button variant="ghost" onClick={() => void remove(e)}>
                        Remove
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
