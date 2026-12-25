'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type AdmissionDocument, DocumentList } from '@/components/admission-documents';
import { type AdmissionRules, ApplicationBadge, applicationStatusLabels } from '@/components/admissions';
import { FormDialog, orNull } from '@/components/form-dialog';
import { fullName, genderOptions } from '@/components/students';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api, get, type Page, upload } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Application {
  id: string;
  version: number;
  applicationNo: string;
  source: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  dateOfBirth: string;
  gender: string;
  categoryId: string | null;
  email: string | null;
  mobile: string | null;
  aadhaarMasked: string | null;
  inputs: Record<string, number>;
  consentGivenBy: string;
  consentGuardianName: string | null;
  consentNoticeVersion: string;
  status: string;
  statusNote: string | null;
  meritScore: number | null;
  meritRank: number | null;
  allottedPool: string | null;
  allottedCategoryId: string | null;
  studentId: string | null;
  cycle: { id: string; code: string; name: string; status: string; rules: AdmissionRules; batchId: string | null; programmeVersionId: string };
  history: { fromStatus: string | null; toStatus: string; reason: string | null; changedAt: string; changedBy: string | null }[];
}
type Option = { value: string; label: string };

const genderLabel = new Map(genderOptions.map((g) => [g.value, g.label]));
const when = (ts: string) => new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const today = () => new Date().toISOString().slice(0, 10);

/** Actions the office can take from each status, with whether they need a reason. */
const actions: Record<string, { action: string; label: string; danger?: boolean; message: string }[]> = {
  submitted: [
    { action: 'verify', label: 'Verify', message: 'Confirms the documents and scores were checked. Eligibility is then worked out from the cycle rules.' },
    { action: 'reject', label: 'Reject', danger: true, message: 'Rejects the application. Give the reason; the applicant can see the status.' },
  ],
  offered: [
    { action: 'accept', label: 'Record acceptance', message: 'Records that the applicant accepted the offered seat.' },
    { action: 'decline', label: 'Record decline', danger: true, message: 'Frees the seat for the next applicant on the waitlist when seats are allotted again.' },
  ],
};
/** While these, documents can still be added or replaced. */
const uploadable = new Set(['submitted', 'verified', 'eligible', 'waitlisted', 'offered']);
const withdrawable = new Set(['submitted', 'verified', 'eligible', 'waitlisted', 'offered', 'accepted']);

export default function ApplicationPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const a = useResource<Application>(`/applications/${id}`);
  const docs = useResource<{ data: AdmissionDocument[]; versions: Record<string, number> }>(`/applications/${id}/documents`);
  const [categories, setCategories] = useState<Option[]>([]);
  const [batches, setBatches] = useState<Option[]>([]);
  const [divisions, setDivisions] = useState<Option[]>([]);
  const [dialog, setDialog] = useState<null | 'edit' | 'enrol'>(null);
  const [enrolled, setEnrolled] = useState<string | null>(null);

  useEffect(() => {
    get<Page<{ id: string; code: string; name: string }>>('/reservation-categories?limit=200')
      .then((r) => setCategories(r.data.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))))
      .catch(() => setCategories([]));
  }, []);
  const pv = a.data?.cycle.programmeVersionId;
  const enrolling = dialog === 'enrol';
  useEffect(() => {
    if (!pv || !enrolling) return;
    get<Page<{ id: string; code: string; name: string }>>(`/batches?programmeVersionId=${pv}&status=active&limit=200`)
      .then(async (r) => {
        setBatches(r.data.map((b) => ({ value: b.id, label: `${b.code} · ${b.name}` })));
        const all = await Promise.all(
          r.data.map((b) =>
            get<{ divisions: { id: string; code: string; status: string }[] }>(`/batches/${b.id}`).then((d) =>
              d.divisions.filter((x) => x.status === 'active').map((x) => ({ value: x.id, label: `${b.code} · Division ${x.code}` })),
            ),
          ),
        );
        setDivisions(all.flat());
      })
      .catch(() => setBatches([]));
  }, [pv, enrolling]);

  if (a.error) return <Alert>{a.error.status === 404 ? 'This application does not exist or is outside your access.' : errorText(a.error)}</Alert>;
  if (!a.data) return <p className="text-sm text-muted">Loading…</p>;
  const ap = a.data;
  const rules = ap.cycle.rules;
  const manage = can('adm.application.manage');
  const category = (cid: string | null) => (cid ? (categories.find((c) => c.value === cid)?.label ?? '—') : 'General');
  const act = (action: string) => (reason: string) =>
    api('POST', `/applications/${id}/actions`, { body: { action }, ifMatch: ap.version, reason: reason || undefined });

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href={`/admission-cycles/${ap.cycle.id}`} className="text-brand hover:underline">
          {ap.cycle.name}
        </Link>
      </p>
      <PageHeader
        title={fullName(ap)}
        description={`Application ${ap.applicationNo}${ap.source === 'public' ? ' · submitted online' : ' · entered at the office'}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ApplicationBadge status={ap.status} />
            {manage && ap.status === 'submitted' ? (
              <Button variant="secondary" onClick={() => setDialog('edit')}>
                Edit
              </Button>
            ) : null}
            {manage
              ? (actions[ap.status] ?? []).map((x) => (
                  <ConfirmAction key={x.action} label={x.label} title={x.label} danger={x.danger} message={x.message} run={act(x.action)} onDone={a.reload} />
                ))
              : null}
            {can('adm.application.enrol') && ap.status === 'accepted' ? <Button onClick={() => setDialog('enrol')}>Enrol as student</Button> : null}
            {manage && withdrawable.has(ap.status) ? (
              <ConfirmAction
                label="Withdraw"
                title="Withdraw application"
                danger
                message="Use this when the applicant withdraws. Any seat they hold is freed."
                run={act('withdraw')}
                onDone={a.reload}
              />
            ) : null}
          </div>
        }
      />
      {enrolled ? (
        <div className="mb-4">
          <Alert tone="success">{enrolled}</Alert>
        </div>
      ) : null}
      {ap.statusNote ? (
        <div className="mb-4">
          <Alert tone={ap.status === 'ineligible' || ap.status === 'rejected' ? 'warning' : 'info'}>{ap.statusNote}</Alert>
        </div>
      ) : null}
      {ap.studentId ? (
        <p className="mb-4 text-sm">
          <Link href={`/students/${ap.studentId}`} className="font-medium text-brand hover:underline">
            Open the student record
          </Link>
        </p>
      ) : null}

      <section aria-label="Applicant" className="mb-6 rounded-lg border border-line bg-white p-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
          {[
            ['Date of birth', ap.dateOfBirth],
            ['Gender', genderLabel.get(ap.gender) ?? ap.gender],
            ['Category', category(ap.categoryId)],
            ['Mobile', ap.mobile ?? '—'],
            ['Email', ap.email ?? '—'],
            ['Aadhaar', ap.aadhaarMasked ?? 'Not given'],
            ['Consent', ap.consentGivenBy === 'guardian' ? `By guardian ${ap.consentGuardianName}` : 'By the applicant'],
            ['Privacy notice', `Version ${ap.consentNoticeVersion}`],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-muted">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-label="Scores and merit" className="mb-6 rounded-lg border border-line bg-white p-4">
        <h2 className="mb-2 font-semibold text-navy">Scores and merit</h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-4">
          {[
            ...rules.inputs.map((i) => [i.label, ap.inputs[i.key] !== undefined ? `${ap.inputs[i.key]} / ${i.max}` : 'Not given']),
            ['Merit score', ap.meritScore ?? 'Not ranked yet'],
            ['Merit rank', ap.meritRank ?? '—'],
            ['Seat', ap.allottedPool === 'open' ? 'Open' : ap.allottedPool === 'reserved' ? `Reserved (${category(ap.allottedCategoryId)})` : '—'],
          ].map(([k, v]) => (
            <div key={String(k)}>
              <dt className="text-muted">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-label="Documents" className="mb-6 rounded-lg border border-line bg-white p-4">
        <h2 className="mb-2 font-semibold text-navy">Documents</h2>
        {docs.data ? (
          <DocumentList
            docs={docs.data.data}
            canUpload={manage && uploadable.has(ap.status)}
            upload={(code, file) => upload(`/applications/${id}/documents?code=${encodeURIComponent(code)}`, file).then(docs.reload)}
            href={(fid) => `/api/v1/applications/${id}/documents/${fid}/file`}
            review={
              manage
                ? {
                    accept: (fid) => api('POST', `/applications/${id}/documents/${fid}/accept`, { ifMatch: docs.data!.versions[fid] }).then(docs.reload),
                    reject: (fid, note) => api('POST', `/applications/${id}/documents/${fid}/reject`, { ifMatch: docs.data!.versions[fid], body: { note } }).then(docs.reload),
                  }
                : undefined
            }
          />
        ) : docs.error ? (
          <Alert>{errorText(docs.error)}</Alert>
        ) : (
          <p className="text-sm text-muted">Loading…</p>
        )}
      </section>

      <section aria-label="History" className="mb-6">
        <h2 className="mb-2 font-semibold text-navy">History</h2>
        <ol className="space-y-1 text-sm">
          {ap.history.map((h, i) => (
            <li key={i}>
              <span className="text-muted">{when(h.changedAt)}:</span> {h.fromStatus ? `${applicationStatusLabels[h.fromStatus]} → ` : ''}
              {applicationStatusLabels[h.toStatus]}
              {h.reason ? ` (${h.reason})` : ''}
              {h.changedBy ? ` by ${h.changedBy}` : ''}
            </li>
          ))}
        </ol>
      </section>

      <FormDialog
        open={dialog === 'edit'}
        title="Edit application"
        intro={<p className="text-sm text-muted">Scores, category and date of birth can only change before the application is verified.</p>}
        fields={[
          { name: 'firstName', label: 'First name', required: true },
          { name: 'middleName', label: 'Middle name' },
          { name: 'lastName', label: 'Last name' },
          { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
          { name: 'categoryId', label: 'Category', type: 'select', options: categories },
          { name: 'mobile', label: 'Mobile' },
          { name: 'email', label: 'Email' },
          ...rules.inputs.map((i) => ({ name: `input:${i.key}`, label: `${i.label} (out of ${i.max})`, type: 'number' as const, required: i.required !== false })),
        ]}
        initial={{
          firstName: ap.firstName, middleName: ap.middleName ?? '', lastName: ap.lastName ?? '', dateOfBirth: ap.dateOfBirth,
          categoryId: ap.categoryId ?? '', mobile: ap.mobile ?? '', email: ap.email ?? '',
          ...Object.fromEntries(rules.inputs.map((i) => [`input:${i.key}`, ap.inputs[i.key] === undefined ? '' : String(ap.inputs[i.key])])),
        }}
        submit={(v) => {
          const inputs: Record<string, number> = {};
          for (const i of rules.inputs) if (v[`input:${i.key}`]?.trim()) inputs[i.key] = Number(v[`input:${i.key}`]);
          return api('PATCH', `/applications/${id}`, {
            ifMatch: ap.version,
            body: {
              firstName: v.firstName.trim(), middleName: orNull(v.middleName), lastName: orNull(v.lastName), dateOfBirth: v.dateOfBirth,
              categoryId: v.categoryId || null, mobile: orNull(v.mobile), email: orNull(v.email), inputs,
            },
          });
        }}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          a.reload();
        }}
      />
      <FormDialog
        open={dialog === 'enrol'}
        title="Enrol as student"
        intro={
          <p className="text-sm text-muted">
            Creates the student record (or links the existing one if this Aadhaar number is already on file in the group) and enrols them on the programme.
          </p>
        }
        fields={[
          { name: 'batchId', label: 'Batch', type: 'select', required: true, options: batches },
          { name: 'divisionId', label: 'Division', type: 'select', options: divisions },
          { name: 'admittedOn', label: 'Admitted on', type: 'date', required: true },
          { name: 'prn', label: 'University PRN', hint: 'If the university has issued one' },
        ]}
        initial={{ batchId: ap.cycle.batchId ?? '', admittedOn: today() }}
        submitLabel="Enrol"
        submit={async (v) => {
          const r = await api<{ enrolmentNo: string; linkedExistingStudent: boolean }>('POST', `/applications/${id}/enrol`, {
            ifMatch: ap.version,
            body: { batchId: v.batchId, divisionId: v.divisionId || null, admittedOn: v.admittedOn, prn: orNull(v.prn) },
          });
          setEnrolled(
            `Enrolled with enrolment number ${r.enrolmentNo}.${r.linkedExistingStudent ? ' The existing student record was linked rather than duplicated.' : ''}`,
          );
        }}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          a.reload();
        }}
      />
    </div>
  );
}
