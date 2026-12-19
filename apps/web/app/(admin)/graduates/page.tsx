'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ImportButton } from '@/components/imports';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, post, query } from '@/lib/api';

interface Candidate {
  enrolmentId: string;
  enrolmentNo: string;
  name: string;
  programmeLabel: string;
  batchCode: string;
  email: string | null;
  hasAccount: boolean;
  completedAt: string | null;
}

export default function GraduatesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const [batchId, setBatchId] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const batches = useResource<Page<{ id: string; code: string }>>(institutionId ? `/batches?institutionId=${institutionId}&limit=200` : null);
  const list = useResource<{ data: Candidate[] }>(institutionId ? `/alumni/candidates${query({ institutionId, batchId: batchId || undefined })}` : null);
  const rows = list.data?.data ?? [];
  const all = rows.length > 0 && rows.every((r) => picked.includes(r.enrolmentId));
  const convert = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await post<{ converted: number; portalAccess: number }>('/alumni/convert', { enrolmentIds: picked, graduationYear: Number(year) });
      setNotice(
        `${r.converted} ${r.converted === 1 ? 'graduate is' : 'graduates are'} now alumni. ${r.portalAccess} with an account can use the alumni portal; give the rest access from their alumni record.`,
      );
      setPicked([]);
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader
        title="Convert graduates to alumni"
        description="Students whose enrolment is completed. Converting them creates their alumni record and moves the enrolment to alumni; this cannot be undone. To add graduates from before this system, or many alumni's details at once, choose their batch and import from Excel."
        actions={
          batchId ? (
            <ImportButton template="AL-v1" context={{ batchId }} title="Import alumni from Excel" label="Import alumni" onDone={() => list.reload()} />
          ) : null
        }
      />
      {picker}
      <div className="mb-4 grid max-w-xl grid-cols-2 gap-3">
        <Field label="Batch">
          {(id) => (
            <Select id={id} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
              <option value="">All batches</option>
              {(batches.data?.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Graduation year" required>
          {(id) => <Input id={id} type="number" min={1950} max={new Date().getFullYear()} required value={year} onChange={(e) => setYear(e.target.value)} />}
        </Field>
      </div>
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {!institutionId ? null : list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !rows.length ? (
        <EmptyState title="No completed enrolments waiting">Mark enrolments completed from the student record first.</EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">
                    <input type="checkbox" aria-label="Select all" checked={all} onChange={(e) => setPicked(e.target.checked ? rows.map((r) => r.enrolmentId) : [])} />
                  </th>
                  <th className="px-4 py-2">Graduate</th>
                  <th className="px-4 py-2">Programme</th>
                  <th className="px-4 py-2">Completed</th>
                  <th className="px-4 py-2">Account</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.enrolmentId} aria-label={r.name}>
                    <td className="px-4 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        checked={picked.includes(r.enrolmentId)}
                        onChange={(e) => setPicked(e.target.checked ? [...picked, r.enrolmentId] : picked.filter((x) => x !== r.enrolmentId))}
                      />
                    </td>
                    <td className="px-4 py-2">
                      <p className="font-medium">{r.name}</p>
                      <p className="text-muted">{r.enrolmentNo}</p>
                    </td>
                    <td className="px-4 py-2">
                      {r.programmeLabel}
                      <p className="text-muted">{r.batchCode}</p>
                    </td>
                    <td className="px-4 py-2">{r.completedAt ? new Date(r.completedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—'}</td>
                    <td className="px-4 py-2">{r.hasAccount ? <Badge tone="good">Has an account</Badge> : <Badge>No account</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex justify-end">
            <Button busy={busy} disabled={!picked.length || !year} onClick={convert}>
              Convert {picked.length || ''} to alumni
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
