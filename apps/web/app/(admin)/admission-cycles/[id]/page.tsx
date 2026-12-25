'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type AdmissionRules, ApplicationBadge, applicantFields, applicantBody, applicationStatusLabels, CycleBadge, RulesSummary } from '@/components/admissions';
import { rupees } from '@/components/admission-documents';
import { FormDialog } from '@/components/form-dialog';
import { fullName } from '@/components/students';
import { Alert, Button, Input, PageHeader, Select } from '@/components/ui';
import { api, get, type Page, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Seat {
  categoryId: string | null;
  categoryCode: string | null;
  seats: number;
  taken: number;
}
interface Cycle {
  id: string;
  version: number;
  code: string;
  name: string;
  programmeVersionId: string;
  programmeLabel: string | null;
  batchId: string | null;
  opensOn: string;
  closesOn: string;
  acceptsPublic: boolean;
  noticeVersion: string;
  rules: AdmissionRules;
  status: 'draft' | 'open' | 'closed';
  institutionId: string;
  feeHeadId: string | null;
  admissionFee: number;
  feeDueDays: number;
  seats: Seat[];
  counts: Record<string, number>;
}
interface Application {
  id: string;
  applicationNo: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  categoryId: string | null;
  source: string;
  status: string;
  meritScore: number | null;
  meritRank: number | null;
  allottedPool: string | null;
}
type Option = { value: string; label: string };

export default function AdmissionCyclePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const c = useResource<Cycle>(`/admission-cycles/${id}`);
  const [status, setStatus] = useState('');
  const apps = useResource<Page<Application>>(`/applications${query({ cycleId: id, status, limit: 200 })}`);
  const [categories, setCategories] = useState<(Option & { code: string })[]>([]);
  const [batches, setBatches] = useState<Option[]>([]);
  const [heads, setHeads] = useState<Option[]>([]);
  const [seats, setSeats] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<null | 'edit' | 'rules' | 'apply'>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    get<Page<{ id: string; code: string; name: string }>>('/reservation-categories?status=active&limit=200')
      .then((r) => setCategories(r.data.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}`, code: x.code }))))
      .catch(() => setCategories([]));
  }, []);
  const pv = c.data?.programmeVersionId;
  useEffect(() => {
    if (!pv) return;
    get<Page<{ id: string; code: string; name: string }>>(`/batches?programmeVersionId=${pv}&status=active&limit=200`)
      .then((r) => setBatches(r.data.map((b) => ({ value: b.id, label: `${b.code} · ${b.name}` }))))
      .catch(() => setBatches([]));
  }, [pv]);
  const inst = c.data?.institutionId;
  useEffect(() => {
    if (!inst) return;
    get<Page<{ id: string; code: string; name: string; active: boolean }>>(`/fee-heads?institutionId=${inst}&limit=200`)
      .then((r) => setHeads(r.data.filter((h) => h.active).map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` }))))
      .catch(() => setHeads([]));
  }, [inst]);
  const loadedSeats = c.data?.seats;
  useEffect(() => {
    if (!loadedSeats) return;
    setSeats(Object.fromEntries(loadedSeats.map((s) => [s.categoryId ?? 'open', String(s.seats)])));
  }, [loadedSeats]);

  if (c.error) return <Alert>{c.error.status === 404 ? 'This admission cycle does not exist or is outside your access.' : errorText(c.error)}</Alert>;
  if (!c.data) return <p className="text-sm text-muted">Loading…</p>;
  const cy = c.data;
  const manage = can('adm.cycle.manage');
  const merit = can('adm.merit.run');
  const reload = () => {
    c.reload();
    apps.reload();
  };
  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const saveSeats = () =>
    run('seats', async () => {
      const body = Object.entries(seats)
        .filter(([, v]) => v.trim() !== '')
        .map(([k, v]) => ({ categoryId: k === 'open' ? null : k, seats: Number(v) }));
      await api('PUT', `/admission-cycles/${id}/seats`, { body: { seats: body } });
      return 'Seat matrix saved.';
    });
  const setCycleStatus = (to: 'open' | 'closed') => (reason: string) =>
    api('POST', `/admission-cycles/${id}/status`, { body: { status: to }, ifMatch: cy.version, reason });
  const pools: { key: string; label: string; taken: number }[] = [
    { key: 'open', label: 'Open (any category, on merit)', taken: cy.seats.find((s) => s.categoryId === null)?.taken ?? 0 },
    ...categories.map((cat) => ({ key: cat.value, label: `Reserved for ${cat.label}`, taken: cy.seats.find((s) => s.categoryId === cat.value)?.taken ?? 0 })),
  ];
  const totalSeats = Object.values(seats).reduce((n, v) => n + (Number(v) || 0), 0);
  const rows = [...(apps.data?.data ?? [])].sort(
    (a, b) => (a.meritRank ?? Number.MAX_SAFE_INTEGER) - (b.meritRank ?? Number.MAX_SAFE_INTEGER) || a.applicationNo.localeCompare(b.applicationNo),
  );
  const categoryCode = new Map(categories.map((x) => [x.value, x.code]));

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/admission-cycles" className="text-brand hover:underline">
          Admission cycles
        </Link>
      </p>
      <PageHeader
        title={cy.name}
        description={`${cy.code} · ${cy.programmeLabel ?? ''} · applications ${cy.opensOn} to ${cy.closesOn}${cy.acceptsPublic ? ' · public form on' : ''} · ${cy.admissionFee > 0 ? `admission fee ${rupees(cy.admissionFee)}, due ${cy.feeDueDays} days after enrolment` : 'no admission fee'}`}
        actions={
          <div className="flex items-center gap-2">
            <CycleBadge status={cy.status} />
            {manage ? (
              <Button variant="secondary" onClick={() => setDialog('edit')}>
                Edit
              </Button>
            ) : null}
            {manage && cy.status !== 'open' ? (
              <ConfirmAction
                label={cy.status === 'draft' ? 'Open for applications' : 'Reopen'}
                title="Open the cycle"
                message={
                  cy.status === 'draft'
                    ? 'Once open, the programme and the rules are frozen so every applicant is judged the same way.'
                    : 'Applications can be submitted again until the closing date.'
                }
                run={setCycleStatus('open')}
                onDone={reload}
              />
            ) : null}
            {manage && cy.status === 'open' ? (
              <ConfirmAction
                label="Close applications"
                title="Close applications"
                message="No new applications will be accepted. You can then generate the merit list and allot seats."
                run={setCycleStatus('closed')}
                onDone={reload}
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
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}

      <section aria-label="Rules" className="mb-6 rounded-lg border border-line bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-navy">Rules</h2>
          {manage && cy.status === 'draft' ? (
            <Button variant="secondary" onClick={() => setDialog('rules')}>
              Edit rules
            </Button>
          ) : (
            <span className="text-xs text-muted">{cy.status === 'draft' ? '' : 'Frozen while the cycle is in use'}</span>
          )}
        </div>
        <RulesSummary rules={cy.rules} />
      </section>

      <section aria-label="Seat matrix" className="mb-6 rounded-lg border border-line bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-navy">Seats ({totalSeats})</h2>
          {manage && cy.status !== 'closed' ? (
            <Button variant="secondary" busy={busy === 'seats'} onClick={saveSeats}>
              Save seats
            </Button>
          ) : null}
        </div>
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 font-medium">Pool</th>
              <th className="py-1 font-medium">Seats</th>
              <th className="py-1 font-medium">Offered or filled</th>
            </tr>
          </thead>
          <tbody>
            {pools.map((p) => (
              <tr key={p.key} className="border-t border-line">
                <td className="py-2">{p.label}</td>
                <td className="py-2">
                  {manage && cy.status !== 'closed' ? (
                    <Input
                      aria-label={`Seats: ${p.label}`}
                      type="number"
                      min={0}
                      className="w-24"
                      value={seats[p.key] ?? ''}
                      onChange={(e) => setSeats({ ...seats, [p.key]: e.target.value })}
                    />
                  ) : (
                    (seats[p.key] ?? '0')
                  )}
                </td>
                <td className="py-2">{p.taken}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted">
          Seats are offered in merit order: an open seat while any remain, otherwise a seat reserved for the applicant&apos;s category. Seats cannot be changed while
          the cycle is closed.
        </p>
      </section>

      <section aria-label="Applications" className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-navy">Applications</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-44">
              <option value="">All statuses</option>
              {Object.entries(applicationStatusLabels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v} ({cy.counts[k] ?? 0})
                </option>
              ))}
            </Select>
            {merit && cy.status === 'closed' ? (
              <>
                <Button
                  variant="secondary"
                  busy={busy === 'merit'}
                  onClick={() =>
                    run('merit', async () => {
                      const r = await post<{ ranked: number }>(`/admission-cycles/${id}/merit-list`);
                      return `Merit list generated: ${r.ranked} applicants ranked.`;
                    })
                  }
                >
                  Generate merit list
                </Button>
                <Button
                  variant="secondary"
                  busy={busy === 'allot'}
                  onClick={() =>
                    run('allot', async () => {
                      const r = await post<{ offered: number; waitlisted: number }>(`/admission-cycles/${id}/allot`);
                      return `Seats allotted: ${r.offered} offered, ${r.waitlisted} waitlisted.`;
                    })
                  }
                >
                  Allot seats
                </Button>
              </>
            ) : null}
            {can('adm.application.manage') && cy.status === 'open' ? <Button onClick={() => setDialog('apply')}>New application</Button> : null}
          </div>
        </div>
        {apps.error ? <Alert>{errorText(apps.error)}</Alert> : null}
        {apps.data && rows.length === 0 ? <p className="text-sm text-muted">No applications{status ? ' with this status' : ''}.</p> : null}
        {rows.length ? (
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Rank</th>
                  <th className="px-4 py-2 font-medium">Applicant</th>
                  <th className="px-4 py-2 font-medium">Category</th>
                  <th className="px-4 py-2 font-medium">Merit score</th>
                  <th className="px-4 py-2 font-medium">Seat</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id} className="border-t border-line">
                    <td className="px-4 py-2">{a.meritRank ?? '—'}</td>
                    <td className="px-4 py-2">
                      <Link href={`/applications/${a.id}`} className="font-medium text-brand hover:underline">
                        {fullName(a)}
                      </Link>
                      <div className="font-mono text-xs text-muted">
                        {a.applicationNo}
                        {a.source === 'public' ? ' · online' : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2">{a.categoryId ? (categoryCode.get(a.categoryId) ?? '—') : 'General'}</td>
                    <td className="px-4 py-2">{a.meritScore ?? '—'}</td>
                    <td className="px-4 py-2">{a.allottedPool === 'open' ? 'Open' : a.allottedPool === 'reserved' ? 'Reserved' : '—'}</td>
                    <td className="px-4 py-2">
                      <ApplicationBadge status={a.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <FormDialog
        open={dialog === 'edit'}
        title="Edit admission cycle"
        fields={[
          { name: 'name', label: 'Name', required: true },
          { name: 'batchId', label: 'Batch to enrol into', type: 'select', options: batches },
          { name: 'opensOn', label: 'Applications open', type: 'date', required: true },
          { name: 'closesOn', label: 'Applications close', type: 'date', required: true },
          { name: 'noticeVersion', label: 'Privacy notice version', required: true },
          { name: 'acceptsPublic', label: 'Accept applications from the public form', type: 'checkbox' },
          { name: 'admissionFee', label: 'Admission fee (₹)', type: 'number', hint: 'Invoiced when the applicant is enrolled. 0 charges nothing.' },
          { name: 'feeHeadId', label: 'Fee head for the admission fee', type: 'select', options: heads, when: (v) => Number(v.admissionFee) > 0 },
          { name: 'feeDueDays', label: 'Days to pay', type: 'number', when: (v) => Number(v.admissionFee) > 0 },
        ]}
        initial={{
          name: cy.name, batchId: cy.batchId ?? '', opensOn: cy.opensOn, closesOn: cy.closesOn, noticeVersion: cy.noticeVersion,
          acceptsPublic: String(cy.acceptsPublic), admissionFee: String(cy.admissionFee), feeHeadId: cy.feeHeadId ?? '', feeDueDays: String(cy.feeDueDays),
        }}
        submit={(v) =>
          api('PATCH', `/admission-cycles/${id}`, {
            ifMatch: cy.version,
            body: {
              name: v.name.trim(), batchId: v.batchId || null, opensOn: v.opensOn, closesOn: v.closesOn, noticeVersion: v.noticeVersion.trim(),
              acceptsPublic: v.acceptsPublic === 'true',
              admissionFee: Number(v.admissionFee || 0),
              feeHeadId: Number(v.admissionFee) > 0 ? v.feeHeadId || null : null,
              feeDueDays: Number(v.feeDueDays || 15),
            },
          })
        }
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <FormDialog
        open={dialog === 'rules'}
        title="Edit rules"
        wide
        fields={[{ name: 'rules', label: 'Rules (JSON)', type: 'textarea', required: true }]}
        initial={{ rules: JSON.stringify(cy.rules, null, 2) }}
        submit={async (v) => {
          let rules: unknown;
          try {
            rules = JSON.parse(v.rules);
          } catch {
            throw new Error('The rules are not valid JSON.');
          }
          return api('PATCH', `/admission-cycles/${id}`, { ifMatch: cy.version, body: { rules } });
        }}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <FormDialog
        open={dialog === 'apply'}
        title="New application"
        wide
        intro={<p className="text-sm text-muted">For an application received at the office. Scores are checked against the cycle&apos;s rules.</p>}
        fields={applicantFields(cy.rules, categories)}
        initial={{ consentGivenBy: 'self' }}
        submitLabel="Submit application"
        submit={(v) => post('/applications', { cycleId: id, ...applicantBody(cy.rules, v) })}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
    </div>
  );
}
