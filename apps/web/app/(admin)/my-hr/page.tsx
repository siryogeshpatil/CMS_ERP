'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import {
  APPRAISAL_STATUS, type Balance, BalancesTable, CATEGORY, type Criterion, type Facts, FactsLine, type HrRecord, LEAVE_STATUS, LeaveDialog, leaveDates,
  FileLink, type LeaveRow, type RecordKind, RecordDialog, type Records, RecordsView, ScoreTable, Status, UploadButton,
} from '@/components/hr';
import { MyTax } from '@/components/income-tax';
import { Alert, Button, Dialog, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api, post, upload } from '@/lib/api';
import { type AttendanceCell, type AttendanceDay, type AttendanceTotals, cellText, thisMonth, TotalsText } from '@/components/staff-attendance';

interface Appraisal {
  id: string;
  version: number;
  status: string;
  selfScores: Record<string, number>;
  selfNote: string;
  reviewScores: Record<string, number> | null;
  reviewNote: string | null;
  reviewedBy: string | null;
  staffComment: string | null;
}
interface Mine extends Records {
  id: string;
  version: number;
  institutionName: string;
  name: string;
  employeeCode: string;
  designation: string;
  departmentName: string | null;
  category: string;
  joinedOn: string;
  status: string;
  specialisation: string | null;
  bio: string;
  orcid: string | null;
  scholarUrl: string | null;
  leaveYear: number;
  balances: Balance[];
  leave: LeaveRow[];
  appraisals: { cycle: { id: string; title: string; periodFrom: string; periodTo: string; criteria: Criterion[]; selfDue: string | null; status: string }; appraisal: Appraisal | null; facts: Facts }[];
}

/** A staff member's own HR: profile, qualifications, research, programmes, leave and appraisals. */
export default function MyHrPage() {
  const r = useResource<{ data: Mine[] }>('/me/hr');
  return (
    <div>
      <PageHeader title="My HR" description="Your staff profile, leave, appraisals and the qualifications, research and programmes HR keeps on record." />
      {r.error ? (
        <Alert>{errorText(r.error)}</Alert>
      ) : !r.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !r.data.data.length ? (
        <p className="text-sm text-muted">HR has not set up a staff profile for you yet.</p>
      ) : (
        <div className="space-y-10">
          {r.data.data.map((s) => (
            <Profile key={s.id} s={s} reload={r.reload} />
          ))}
          <MyAttendance />
          <MyPayslips />
          <MyTax />
        </div>
      )}
    </div>
  );
}

function Profile({ s, reload }: { s: Mine; reload: () => void }) {
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [record, setRecord] = useState<{ kind: RecordKind; existing: HrRecord | null } | null>(null);
  const [applying, setApplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const active = s.status === 'active';
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setNotice(null);
    try {
      await fn();
      setNotice({ tone: 'success', text: ok });
      reload();
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  };
  return (
    <div className="space-y-4">
      <section aria-label="Profile" className="rounded-lg border border-line bg-white p-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-navy">
              {s.designation}
              {s.departmentName ? `, ${s.departmentName}` : ''}
            </h2>
            <p className="text-muted">
              {s.institutionName} · {s.employeeCode} · {CATEGORY[s.category]} staff · joined {s.joinedOn}
              {active ? '' : ' · relieved'}
            </p>
            {s.specialisation ? <p className="mt-1">Specialisation: {s.specialisation}</p> : null}
            {s.orcid ? <p>ORCID {s.orcid}</p> : null}
            {s.bio ? <p className="mt-1 whitespace-pre-line">{s.bio}</p> : null}
            {active ? (
              <a className="mt-2 inline-block font-medium text-brand hover:underline" href={`/api/v1/me/hr/${s.id}/identity-card`} download>
                My identity card
              </a>
            ) : null}
            <a className="mt-2 ml-4 inline-block font-medium text-brand hover:underline" href={`/api/v1/me/service-book/${s.id}?format=pdf`} download>
              My service book
            </a>
            <Link className="mt-2 ml-4 inline-block font-medium text-brand hover:underline" href={`/my-hr/privacy?staff=${s.id}`}>
              My privacy
            </Link>
            <Link className="mt-2 ml-4 inline-block font-medium text-brand hover:underline" href={`/my-hr/grievances?staff=${s.id}`}>
              My grievances
            </Link>
          </div>
          {active ? (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Edit my profile
            </Button>
          ) : null}
        </div>
      </section>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}

      {active ? (
        <section aria-label="Leave" className="rounded-lg border border-line bg-white p-4 text-sm">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">Leave</h2>
            <Button onClick={() => setApplying(true)} disabled={!s.balances.some((b) => b.active)}>
              Apply for leave
            </Button>
          </div>
          {s.balances.length ? <BalancesTable balances={s.balances} year={s.leaveYear} /> : <p className="text-muted">HR has not set up leave types yet.</p>}
          {s.leave.length ? (
            <ul className="mt-3 divide-y divide-line">
              {s.leave.map((l) => (
                <li key={l.id} aria-label={`${l.typeName} ${l.fromDate}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <p>
                      {l.typeName}: {leaveDates(l)} ({l.days} {l.days === 1 ? 'day' : 'days'}) <Status map={LEAVE_STATUS} status={l.status} />
                      {l.status === 'pending' && l.workflowStatus === 'in_progress' ? (
                        <Link href={`/requests/${l.workflowRequestId}`} className="ml-2 text-brand hover:underline">
                          With {l.workflowStep}
                        </Link>
                      ) : null}
                    </p>
                    <p className="text-muted">
                      {l.reason}
                      {l.decisionNote ? ` · ${l.decidedBy}: ${l.decisionNote}` : ''}
                      {l.cancelReason ? ` · ${l.cancelReason}` : ''}
                    </p>
                    {l.file ? <FileLink href={`/api/v1/me/hr/leave/${l.id}/file`} file={l.file} /> : null}
                    {l.documentNeeded && !l.file && ['pending', 'approved'].includes(l.status) ? <p className="text-amber-800">This leave needs a supporting document, such as a medical certificate.</p> : null}
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                  {['pending', 'approved'].includes(l.status) ? (
                    <UploadButton
                      label={`${l.file ? 'Replace' : 'Attach'} document for ${l.typeName} ${l.fromDate}`}
                      text={l.file ? 'Replace document' : 'Attach document'}
                      onFile={async (f) => {
                        await upload(`/me/hr/leave/${l.id}/file`, f);
                        setNotice({ tone: 'success', text: 'Document attached.' });
                        reload();
                      }}
                    />
                  ) : null}
                  {l.status === 'pending' || (l.status === 'approved' && l.fromDate > new Date().toISOString().slice(0, 10)) ? (
                    <Button variant="secondary" onClick={() => void act(() => post(`/me/hr/leave/${l.id}/withdraw`), l.status === 'pending' ? 'Request withdrawn.' : 'Leave cancelled.')}>
                      {l.status === 'pending' ? 'Withdraw' : 'Cancel leave'}
                    </Button>
                  ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {s.appraisals.map((a) => (
        <AppraisalCard key={a.cycle.id} staffId={s.id} a={a} onDone={(text) => { setNotice({ tone: 'success', text }); reload(); }} />
      ))}

      <RecordsView
        records={s}
        onAdd={active ? (kind) => setRecord({ kind, existing: null }) : undefined}
        onEdit={active ? (kind, existing) => setRecord({ kind, existing }) : undefined}
        onDelete={active ? (kind, rec) => void act(() => api('DELETE', `/me/hr/records/${kind}/${rec.id}`, { ifMatch: rec.version }), 'Removed.') : undefined}
        canChange={() => true}
        fileHref={(kind, rec) => `/api/v1/me/hr/records/${kind}/${rec.id}/file`}
        onUpload={
          active
            ? async (kind, rec, f) => {
                await upload(`/me/hr/records/${kind}/${rec.id}/file`, f, rec.version);
                setNotice({ tone: 'success', text: rec.verifiedAt ? 'File attached. HR will verify the entry again.' : 'File attached. HR will verify it.' });
                reload();
              }
            : undefined
        }
      />
      <RecordDialog
        kind={record?.kind ?? null}
        existing={record?.existing ?? null}
        onClose={() => setRecord(null)}
        save={async (kind, body) => {
          if (record?.existing) await api('PATCH', `/me/hr/records/${kind}/${record.existing.id}`, { body, ifMatch: record.existing.version });
          else await post(`/me/hr/${s.id}/records/${kind}`, body);
          setRecord(null);
          setNotice({ tone: 'success', text: 'Saved. HR will verify it.' });
          reload();
        }}
      />
      <LeaveDialog
        open={applying}
        types={s.balances}
        onClose={() => setApplying(false)}
        save={async (body) => {
          const l = await post<LeaveRow>(`/me/hr/${s.id}/leave`, body);
          setApplying(false);
          setNotice({ tone: 'success', text: `Applied for ${l.days} ${l.days === 1 ? 'day' : 'days'} of ${l.typeName}. You will be told when it is decided.` });
          reload();
        }}
      />
      <ProfileDialog s={s} open={editing} onClose={() => setEditing(false)} onDone={() => { setEditing(false); reload(); }} />
    </div>
  );
}

function AppraisalCard({ staffId, a, onDone }: { staffId: string; a: Mine['appraisals'][number]; onDone: (text: string) => void }) {
  const ap = a.appraisal;
  const editable = a.cycle.status === 'open' && (!ap || ap.status === 'draft');
  const [scores, setScores] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(ap?.selfScores ?? {}).map(([k, v]) => [k, String(v)])));
  const [note, setNote] = useState(ap?.selfNote ?? '');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      onDone(ok);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const numeric = Object.fromEntries(Object.entries(scores).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
  const save = (submit: boolean) =>
    run(submit ? 'submit' : 'save', () => api('PUT', `/me/hr/${staffId}/appraisals/${a.cycle.id}`, { body: { scores: numeric, note: note.trim(), submit } }),
      submit ? 'Self-appraisal submitted.' : 'Draft saved.');
  return (
    <section aria-label={`Appraisal ${a.cycle.title}`} className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">
          {a.cycle.title} <span className="font-normal text-muted">({a.cycle.periodFrom} to {a.cycle.periodTo})</span>
        </h2>
        <Status map={APPRAISAL_STATUS} status={ap?.status ?? 'not_started'} />
      </div>
      {error ? <Alert>{error}</Alert> : null}
      <FactsLine f={a.facts} />
      {editable ? (
        <>
          {a.cycle.selfDue ? <p>Submit by {a.cycle.selfDue}.</p> : null}
          <ScoreTable criteria={a.cycle.criteria} self={numeric} editing="self" onChange={(k, v) => setScores({ ...scores, [k]: v })} />
          <Field label="What you did in this period">
            {(id) => <Textarea id={id} rows={3} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex gap-2">
            <Button variant="secondary" busy={busy === 'save'} onClick={() => void save(false)}>
              Save draft
            </Button>
            <Button busy={busy === 'submit'} onClick={() => void save(true)}>
              Submit for review
            </Button>
          </div>
        </>
      ) : ap ? (
        <>
          <ScoreTable criteria={a.cycle.criteria} self={ap.selfScores} review={ap.reviewScores} />
          {ap.selfNote ? <p className="whitespace-pre-line">{ap.selfNote}</p> : null}
          {ap.reviewNote ? (
            <p>
              <span className="font-medium">Review by {ap.reviewedBy}:</span> {ap.reviewNote}
            </p>
          ) : null}
          {ap.staffComment ? <p className="text-muted">Your comment: {ap.staffComment}</p> : null}
          {ap.status === 'reviewed' ? (
            <div className="space-y-2">
              <Field label="Your comment (optional)">
                {(id) => <Input id={id} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />}
              </Field>
              <Button busy={busy === 'ack'} onClick={() => void run('ack', () => post(`/me/hr/appraisals/${ap.id}/acknowledge`, { comment: comment.trim() }), 'Review acknowledged.')}>
                Acknowledge review
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-muted">This cycle is closed.</p>
      )}
    </section>
  );
}

function ProfileDialog({ s, open, onClose, onDone }: { s: Mine; open: boolean; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ specialisation: '', bio: '', orcid: '', scholarUrl: '' });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV({ specialisation: s.specialisation ?? '', bio: s.bio, orcid: s.orcid ?? '', scholarUrl: s.scholarUrl ?? '' });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/me/hr/${s.id}/profile`, {
        body: { specialisation: v.specialisation.trim() || null, bio: v.bio.trim(), orcid: v.orcid.trim() || null, scholarUrl: v.scholarUrl.trim() || null },
        ifMatch: s.version,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Edit my profile" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Specialisation">{(id) => <Input id={id} maxLength={200} value={v.specialisation} onChange={(e) => setV({ ...v, specialisation: e.target.value })} />}</Field>
        <Field label="About you" hint="Teaching and research interests, shown to colleagues">
          {(id) => <Textarea id={id} rows={4} maxLength={2000} value={v.bio} onChange={(e) => setV({ ...v, bio: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="ORCID iD">{(id) => <Input id={id} placeholder="0000-0000-0000-0000" value={v.orcid} onChange={(e) => setV({ ...v, orcid: e.target.value })} />}</Field>
          <Field label="Google Scholar or profile link">{(id) => <Input id={id} type="url" value={v.scholarUrl} onChange={(e) => setV({ ...v, scholarUrl: e.target.value })} />}</Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface MyMonth {
  id: string;
  institutionName: string;
  days: AttendanceDay[];
  cells: Record<string, AttendanceCell>;
  totals: AttendanceTotals;
}

function MyAttendance() {
  const [month, setMonth] = useState(thisMonth);
  const r = useResource<{ data: MyMonth[] }>(month ? `/me/staff-attendance?month=${month}` : null);
  return (
    <section aria-label="My attendance" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-base font-semibold text-navy">My attendance</h2>
        <div className="w-44">
          <Field label="Month">{(id) => <Input id={id} type="month" max={thisMonth()} value={month} onChange={(e) => setMonth(e.target.value)} />}</Field>
        </div>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data?.data.map((m) => {
        const notable = m.days.filter((d) => m.cells[d.date] && m.cells[d.date].status !== 'present');
        return (
          <div key={m.id} className="space-y-1">
            {r.data!.data.length > 1 ? <p className="font-medium">{m.institutionName}</p> : null}
            <p>
              <TotalsText t={m.totals} />
            </p>
            {notable.length ? (
              <ul className="list-disc pl-5 text-muted">
                {notable.map((d) => (
                  <li key={d.date}>
                    {d.date}: {cellText(d, m.cells[d.date]).title}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function MyPayslips() {
  const r = useResource<{ data: { id: string; institutionName: string; month: string; gross: number; deductions: number; net: number }[] }>('/me/payslips');
  const inr = (n: number) => `${n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  return (
    <section aria-label="My payslips" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-2 text-base font-semibold text-navy">My payslips</h2>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data && !r.data.data.length ? <p className="text-muted">No payslips yet.</p> : null}
      <ul className="divide-y divide-line">
        {r.data?.data.map((p) => (
          <li key={p.id} aria-label={`Payslip ${p.month}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>
              {p.month}
              {r.data!.data.some((x) => x.institutionName !== p.institutionName) ? ` · ${p.institutionName}` : ''} · net {inr(p.net)}
            </span>
            <a className="font-medium text-brand underline" href={`/api/v1/me/payslips/${p.id}/pdf`}>
              Download
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
