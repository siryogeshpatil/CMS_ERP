'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { api, get } from '@/lib/api';

interface Fees {
  feeHeadId: string | null;
  revaluationFee: number;
  reexamFee: number;
  improvementFee: number;
  dueDays: number;
}

/** Fees per paper for revaluation, re-exams and improvement attempts, charged under one fee head. */
export function ExamFeesForm({ institutionId, canEdit }: { institutionId: string; canEdit: boolean }) {
  const [heads, setHeads] = useState<{ id: string; code: string; name: string; active: boolean }[] | null>(null);
  const [f, setF] = useState<Record<keyof Fees, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setF(null);
    setNotice(null);
    setError(null);
    get<Fees>(`/exam-fees/${institutionId}`)
      .then((x) =>
        setF({
          feeHeadId: x.feeHeadId ?? '',
          revaluationFee: String(x.revaluationFee),
          reexamFee: String(x.reexamFee),
          improvementFee: String(x.improvementFee),
          dueDays: String(x.dueDays),
        }),
      )
      .catch((e) => setError(errorText(e)));
    get<{ data: { id: string; code: string; name: string; active: boolean; institutionId: string }[] }>(`/fee-heads?institutionId=${institutionId}&limit=200`)
      .then((r) => setHeads(r.data.filter((h) => h.active)))
      .catch(() => setHeads([]));
  }, [institutionId]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/exam-fees/${institutionId}`, {
        body: {
          feeHeadId: f.feeHeadId || null,
          revaluationFee: Number(f.revaluationFee || 0),
          reexamFee: Number(f.reexamFee || 0),
          improvementFee: Number(f.improvementFee || 0),
          dueDays: Number(f.dueDays || 0),
        },
      });
      setNotice('Saved. New requests and registrations are charged these fees.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const money = (k: 'revaluationFee' | 'reexamFee' | 'improvementFee', label: string) => (
    <Field label={label}>
      {(id) => (
        <Input id={id} type="number" min={0} step="0.01" value={f?.[k] ?? ''} disabled={!f || !canEdit} onChange={(e) => f && setF({ ...f, [k]: e.target.value })} className="w-40" />
      )}
    </Field>
  );

  return (
    <form aria-label="Exam fees" onSubmit={save} className="mt-6 max-w-xl space-y-4 rounded-lg border border-line bg-white p-6">
      <div>
        <h2 className="font-semibold text-navy">Fees for revaluation and re-exams</h2>
        <p className="text-sm text-muted">
          Charged per paper when a student asks for a revaluation or registers for a re-exam or an improvement attempt. Students pay on their Fees page; marks are recorded once the fee is paid. 0 charges nothing.
        </p>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <Field label="Fee head">
        {(id) => (
          <Select id={id} value={f?.feeHeadId ?? ''} disabled={!f || !canEdit} onChange={(e) => f && setF({ ...f, feeHeadId: e.target.value })}>
            <option value="">None (no fees)</option>
            {(heads ?? []).map((h) => (
              <option key={h.id} value={h.id}>
                {h.code} · {h.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex flex-wrap gap-4">
        {money('revaluationFee', 'Revaluation, per paper (₹)')}
        {money('reexamFee', 'Re-exam, per paper (₹)')}
        {money('improvementFee', 'Improvement, per paper (₹)')}
      </div>
      <Field label="Days to pay">
        {(id) => (
          <Input id={id} type="number" min={0} max={90} value={f?.dueDays ?? ''} disabled={!f || !canEdit} onChange={(e) => f && setF({ ...f, dueDays: e.target.value })} className="w-24" />
        )}
      </Field>
      {canEdit ? (
        <Button type="submit" busy={busy} disabled={!f}>
          Save fees
        </Button>
      ) : null}
    </form>
  );
}

/** One line on an exam fee for the office: paid, or what is still owed. */
export function feeText(fee: { number: string; amount: number; balance: number; status: string; settled: boolean } | null) {
  if (!fee) return null;
  if (fee.status === 'cancelled') return `Fee invoice ${fee.number} cancelled`;
  return fee.settled ? `Fee ₹${fee.amount} paid (${fee.number})` : `Fee ₹${fee.balance} not paid yet (${fee.number})`;
}
