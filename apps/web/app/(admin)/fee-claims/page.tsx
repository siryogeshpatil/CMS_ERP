'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ClaimBadge, type ClaimTotals, rupees } from '@/components/fee-claims';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

interface ClaimRow extends ClaimTotals {
  id: string;
  claimNo: string;
  status: string;
  reference: string | null;
  submittedOn: string | null;
  schemeCode: string;
  schemeName: string;
  yearLabel: string;
}
interface Unclaimed {
  schemeId: string;
  schemeCode: string;
  schemeName: string;
  academicYearId: string;
  yearLabel: string;
  students: number;
  amount: number;
}

export default function FeeClaimsPage() {
  const router = useRouter();
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<{ data: ClaimRow[]; unclaimed: Unclaimed[]; canManage: boolean }>(institutionId ? `/fee-claims?institutionId=${institutionId}` : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const start = async (u: Unclaimed) => {
    setError(null);
    setBusy(`${u.schemeId}${u.academicYearId}`);
    try {
      const c = await api<{ id: string }>('POST', '/fee-claims', { body: { institutionId, schemeId: u.schemeId, academicYearId: u.academicYearId } });
      router.push(`/fee-claims/${c.id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy('');
    }
  };
  const d = r.data;
  return (
    <div>
      <PageHeader
        title="Government reimbursements"
        description="Claim government freeships and scholarships back: gather the approved concessions of a scheme and year into a claim, submit it, then record what the government sanctions, turns down and pays."
      />
      {picker}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {d ? (
        <div className="space-y-6">
          <section aria-label="Still to claim">
            <h2 className="mb-2 text-lg font-semibold text-navy">Still to claim</h2>
            {d.unclaimed.length ? (
              <div className="overflow-x-auto rounded-lg border border-line bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-surface text-left text-muted">
                    <tr>
                      <th className="px-4 py-2">Scheme</th>
                      <th className="px-4 py-2">Academic year</th>
                      <th className="px-4 py-2">Students</th>
                      <th className="px-4 py-2">Amount</th>
                      <th className="px-4 py-2"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.unclaimed.map((u) => (
                      <tr key={`${u.schemeId}${u.academicYearId}`}>
                        <td className="px-4 py-2">{u.schemeCode} · {u.schemeName}</td>
                        <td className="px-4 py-2">{u.yearLabel}</td>
                        <td className="px-4 py-2">{u.students}</td>
                        <td className="px-4 py-2">{rupees(u.amount)}</td>
                        <td className="px-4 py-2 text-right">
                          {d.canManage ? (
                            <Button variant="secondary" busy={busy === `${u.schemeId}${u.academicYearId}`} onClick={() => void start(u)}>
                              Start a claim
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted">Every approved government freeship and scholarship is in a claim.</p>
            )}
          </section>
          <section aria-label="Claims">
            <h2 className="mb-2 text-lg font-semibold text-navy">Claims</h2>
            {d.data.length ? (
              <div className="overflow-x-auto rounded-lg border border-line bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-surface text-left text-muted">
                    <tr>
                      <th className="px-4 py-2">Claim</th>
                      <th className="px-4 py-2">Scheme and year</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2">Students</th>
                      <th className="px-4 py-2">Claimed</th>
                      <th className="px-4 py-2">Sanctioned</th>
                      <th className="px-4 py-2">Received</th>
                      <th className="px-4 py-2">Outstanding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.data.map((c) => (
                      <tr key={c.id}>
                        <td className="px-4 py-2">
                          <Link className="font-medium text-brand hover:underline" href={`/fee-claims/${c.id}`}>
                            {c.claimNo}
                          </Link>
                          {c.reference ? <p className="text-muted">{c.reference}</p> : null}
                        </td>
                        <td className="px-4 py-2">
                          {c.schemeCode} · {c.yearLabel}
                        </td>
                        <td className="px-4 py-2"><ClaimBadge status={c.status} /></td>
                        <td className="px-4 py-2">{c.students}</td>
                        <td className="px-4 py-2">{rupees(c.claimed)}</td>
                        <td className="px-4 py-2">{rupees(c.sanctioned)}</td>
                        <td className="px-4 py-2">{rupees(c.received)}</td>
                        <td className={`px-4 py-2 ${c.outstanding > 0 ? 'font-medium text-danger' : ''}`}>{rupees(c.outstanding)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="No claims yet" />
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
