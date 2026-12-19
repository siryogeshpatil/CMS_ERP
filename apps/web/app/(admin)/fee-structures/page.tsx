'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource, VersionBadge } from '@/components/academics';
import { ImportButton } from '@/components/imports';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Structure {
  id: string;
  code: string;
  name: string;
  batchCode: string;
  academicYear: string;
  dueDate: string;
  status: string;
  invoiceCount: number;
  studentCount: number;
}

export default function FeeStructuresPage() {
  const list = useResource<{ data: Structure[] }>('/fee-structures');
  const [open, setOpen] = useState(false);
  const { can } = useSession();
  const choice = useInstitutionChoice();
  const manage = can('fin.config.manage');
  return (
    <div>
      <PageHeader
        title="Fee structures"
        description="What a batch pays in an academic year, head by head, with different amounts for a reservation category where needed. Publishing freezes it; then invoices can be raised."
        actions={
          <div className="flex items-center gap-2">
            {manage && choice.institutionId ? (
              <ImportButton template="FS-v1" context={{ institutionId: choice.institutionId }} title="Import fee structures from Excel" onDone={list.reload} />
            ) : null}
            <Button onClick={() => setOpen(true)}>New fee structure</Button>
          </div>
        }
      />
      {manage ? choice.picker : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No fee structures yet">Create one, or import several from Excel.</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-white">
          {list.data.data.map((s) => (
            <li key={s.id} aria-label={s.name}>
              <Link href={`/fee-structures/${s.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm hover:bg-surface">
                <div>
                  <p className="font-medium text-brand">{s.name}</p>
                  <p className="text-muted">
                    {s.code} · {s.batchCode} · {s.academicYear} · due {s.dueDate}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-muted">
                    {s.invoiceCount} of {s.studentCount} invoiced
                  </span>
                  <VersionBadge status={s.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <NewStructure open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function NewStructure({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const institutions = useResource<Page<{ id: string; name: string }>>(open ? '/institutions?limit=200' : null);
  const [v, setV] = useState({ institutionId: '', code: '', name: '', batchId: '', academicYearId: '', dueDate: '' });
  const insts = institutions.data?.data ?? [];
  const institutionId = v.institutionId || (insts.length === 1 ? insts[0].id : '');
  const batches = useResource<Page<{ id: string; code: string; name: string }>>(open && institutionId ? `/batches?institutionId=${institutionId}&limit=200` : null);
  const years = useResource<Page<{ id: string; label: string }>>(open && institutionId ? `/academic-years?institutionId=${institutionId}&limit=200` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await post<{ id: string }>('/fee-structures', { ...v, institutionId });
      router.push(`/fee-structures/${s.id}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New fee structure" onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Institution" required>
            {(id) => (
              <Select id={id} required value={institutionId} onChange={(e) => setV({ ...v, institutionId: e.target.value })}>
                <option value="">Select…</option>
                {insts.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Code" required>
            {(id) => <Input id={id} required maxLength={30} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
          </Field>
        </div>
        <Field label="Name" required hint="As students will see it, such as “BCom first year 2026-27”.">
          {(id, d) => <Input id={id} aria-describedby={d} required minLength={2} maxLength={200} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Batch" required>
            {(id) => (
              <Select id={id} required value={v.batchId} onChange={(e) => setV({ ...v, batchId: e.target.value })}>
                <option value="">Select…</option>
                {batches.data?.data.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Academic year" required>
            {(id) => (
              <Select id={id} required value={v.academicYearId} onChange={(e) => setV({ ...v, academicYearId: e.target.value })}>
                <option value="">Select…</option>
                {years.data?.data.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Due date" required>
            {(id) => <Input id={id} type="date" required value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />}
          </Field>
        </div>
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
