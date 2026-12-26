'use client';

import { useState } from 'react';
import { errorText } from '@/components/academics';
import { APP_STATUS, type Drive, OFFER_STATUS, pay, StatusBadge } from '@/components/placements';
import { Alert, Button, Dialog, EmptyState, Field, Input, Select, Textarea } from '@/components/ui';
import { api, get, post, upload } from '@/lib/api';
import { useSession } from '@/lib/session';

export interface Applicant {
  id: string;
  version: number;
  enrolmentId: string;
  enrolmentNo: string;
  studentName: string;
  email: string | null;
  mobile: string | null;
  programme: string;
  batchCode: string;
  status: string;
  clearedRounds: number;
  cgpa: number | null;
  backlogs: number | null;
  secondaryPct: number | null;
  higherSecondaryPct: number | null;
  appliedAt: string;
  offerId: string | null;
  offerStatus: string | null;
  offerPay: number | null;
  offerVersion: number | null;
  /** The resume the student applied with, if any. */
  resume?: { label: string; name: string; kind: string } | null;
  /** The current offer letter, if one is attached. */
  offerLetter?: { name: string; uploadedAt: string } | null;
}

interface EligibleRow {
  enrolmentId: string;
  enrolmentNo: string;
  studentName: string;
  batchCode: string;
  eligible: boolean;
  reasons: string[];
}

/** Who in the drive's batches meets its rules, and why the others don't. */
export function EligiblePanel({ driveId }: { driveId: string }) {
  const [rows, setRows] = useState<{ eligible: number; total: number; data: EligibleRow[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      setRows(await get(`/placement-drives/${driveId}/eligible`));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Eligibility" className="rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Eligibility</h2>
        <Button variant="secondary" busy={busy} onClick={load}>
          {rows ? 'Check again' : 'Check eligibility'}
        </Button>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      {rows ? (
        <>
          <p className="mt-2">
            {rows.eligible} of {rows.total} students in these batches are eligible.
          </p>
          <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto">
            {rows.data.map((r) => (
              <li key={r.enrolmentId} className="py-1">
                {r.studentName} <span className="text-muted">({r.enrolmentNo}, {r.batchCode})</span>{' '}
                {r.eligible ? <span className="text-green-700">eligible</span> : <span className="text-muted">— {r.reasons.join('; ')}</span>}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

const waitingFor = (a: Applicant) => (a.status === 'applied' || a.status === 'in_process' ? a.clearedRounds + 1 : null);

export function ApplicantsPanel({ drive, rows, error, onChanged }: { drive: Drive; rows: Applicant[] | null; error: unknown; onChanged: (rows?: Applicant[]) => void }) {
  const { can } = useSession();
  const select = can('plc.selection.manage');
  const [offerFor, setOfferFor] = useState<Applicant | null>(null);
  const [deciding, setDeciding] = useState<Applicant | null>(null);
  const [letterError, setLetterError] = useState<string | null>(null);
  const [sending, setSending] = useState('');
  const attach = async (a: Applicant, file: File | undefined) => {
    if (!file || !a.offerId) return;
    setSending(a.id);
    setLetterError(null);
    try {
      onChanged((await upload<{ applicants: Applicant[] }>(`/placement-offers/${a.offerId}/letter`, file)).applicants);
    } catch (err) {
      setLetterError(errorText(err));
    } finally {
      setSending('');
    }
  };
  const rounds = drive.funnel?.filter((f) => f.waiting > 0).map((f) => f.round) ?? [];
  return (
    <section aria-label="Applicants" className="space-y-3">
      {letterError ? <Alert>{letterError}</Alert> : null}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Applicants</h2>
        {rows?.length ? (
          <a className="text-sm text-brand underline" href={`/api/v1/placement-drives/${drive.id}/applicants.csv`} download>
            Download for the employer (CSV)
          </a>
        ) : null}
      </div>
      {error ? (
        <Alert>{errorText(error)}</Alert>
      ) : !rows ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !rows.length ? (
        <EmptyState title="No applications yet" />
      ) : (
        <>
          {select && drive.status === 'closed' && rounds.length ? <RoundForm drive={drive} rows={rows} rounds={rounds} onDone={onChanged} /> : null}
          {select && drive.status === 'open' && rows.some((a) => waitingFor(a)) ? (
            <p className="text-sm text-muted">Close applications to record round results.</p>
          ) : null}
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Student</th>
                  <th className="px-4 py-2">CGPA</th>
                  <th className="px-4 py-2">Class 10 / 12</th>
                  <th className="px-4 py-2">Progress</th>
                  <th className="px-4 py-2">Offer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((a) => (
                  <tr key={a.id} aria-label={a.studentName}>
                    <td className="px-4 py-2">
                      <p className="font-medium">{a.studentName}</p>
                      <p className="text-muted">
                        {a.enrolmentNo} · {a.batchCode}
                      </p>
                      {a.resume ? (
                        <a className="text-brand underline" href={`/api/v1/placement-applications/${a.id}/resume`} download>
                          Resume ({a.resume.label})
                        </a>
                      ) : null}
                    </td>
                    <td className="px-4 py-2">
                      {a.cgpa ?? '—'}
                      {a.backlogs ? <p className="text-muted">{a.backlogs} backlogs</p> : null}
                    </td>
                    <td className="px-4 py-2">
                      {a.secondaryPct ?? '—'} / {a.higherSecondaryPct ?? '—'}
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge map={APP_STATUS} status={a.status} />
                      <p className="text-muted">
                        {a.clearedRounds ? `Cleared ${drive.rounds.slice(0, a.clearedRounds).join(', ')}` : waitingFor(a) ? `Waiting for ${drive.rounds[0]}` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-2">
                      {a.offerId ? (
                        <>
                          <StatusBadge map={OFFER_STATUS} status={a.offerStatus ?? ''} /> <span className="text-muted">{pay(drive.kind, a.offerPay)}</span>
                          {a.offerLetter ? (
                            <a className="block text-brand underline" href={`/api/v1/placement-offers/${a.offerId}/letter`} download>
                              Offer letter
                            </a>
                          ) : null}
                          {select && (a.offerStatus === 'offered' || a.offerStatus === 'accepted') ? (
                            <label className="mt-1 block text-muted">
                              {sending === a.id ? 'Uploading…' : a.offerLetter ? 'Replace offer letter' : 'Attach offer letter'}
                              <input
                                type="file"
                                className="mt-1 block w-full text-xs"
                                aria-label={`Offer letter for ${a.studentName}`}
                                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                                disabled={sending === a.id}
                                onChange={(e) => {
                                  void attach(a, e.target.files?.[0]);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          ) : null}
                          {select && (a.offerStatus === 'offered' || a.offerStatus === 'accepted') ? (
                            <div className="mt-1">
                              <Button variant="secondary" onClick={() => setDeciding(a)}>
                                {a.offerStatus === 'offered' ? 'Record answer' : 'Revoke'}
                              </Button>
                            </div>
                          ) : null}
                        </>
                      ) : a.status === 'selected' && select && drive.status !== 'cancelled' ? (
                        <Button onClick={() => setOfferFor(a)}>Make offer</Button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <OfferDialog drive={drive} applicant={offerFor} onClose={() => setOfferFor(null)} onDone={(r) => { setOfferFor(null); onChanged(r); }} />
      <DecideDialog applicant={deciding} onClose={() => setDeciding(null)} onDone={(r) => { setDeciding(null); onChanged(r); }} />
    </section>
  );
}

function RoundForm({ drive, rows, rounds, onDone }: { drive: Drive; rows: Applicant[]; rounds: number[]; onDone: (rows: Applicant[]) => void }) {
  const [round, setRound] = useState(rounds[0]);
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const r = rounds.includes(round) ? round : rounds[0];
  const waiting = rows.filter((a) => waitingFor(a) === r);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const results = waiting.filter((a) => outcomes[a.id]).map((a) => ({ applicationId: a.id, outcome: outcomes[a.id] }));
    if (!results.length) {
      setMsg({ tone: 'error', text: 'Choose a result for at least one student' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await post<{ recorded: number; applicants: Applicant[] }>(`/placement-drives/${drive.id}/rounds/${r}`, { results });
      setOutcomes({});
      setMsg({ tone: 'success', text: `Recorded ${res.recorded} ${res.recorded === 1 ? 'result' : 'results'} for ${drive.rounds[r - 1]}. Students have been told.` });
      onDone(res.applicants);
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Round results" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <h3 className="font-semibold text-navy">Record results</h3>
        <Select aria-label="Round" className="w-auto" value={r} onChange={(e) => setRound(Number(e.target.value))}>
          {rounds.map((n) => (
            <option key={n} value={n}>
              {n}. {drive.rounds[n - 1]}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setOutcomes(Object.fromEntries(waiting.map((a) => [a.id, 'cleared'])))}
        >
          Mark all cleared
        </Button>
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <ul className="divide-y divide-line">
        {waiting.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-3 py-2">
            <span>
              {a.studentName} <span className="text-muted">({a.enrolmentNo})</span>
            </span>
            <Select aria-label={`Result for ${a.studentName}`} className="w-auto" value={outcomes[a.id] ?? ''} onChange={(e) => setOutcomes({ ...outcomes, [a.id]: e.target.value })}>
              <option value="">Not yet</option>
              <option value="cleared">Cleared</option>
              <option value="not_cleared">Not cleared</option>
              <option value="absent">Absent</option>
            </Select>
          </li>
        ))}
      </ul>
      <p className="text-muted">{r === drive.rounds.length ? 'Students who clear this last round are selected.' : 'Students who clear this round move to the next one.'} Results cannot be changed once saved.</p>
      <Button type="submit" busy={busy}>
        Save results
      </Button>
    </form>
  );
}

function OfferDialog({ drive, applicant, onClose, onDone }: { drive: Drive; applicant: Applicant | null; onClose: () => void; onDone: (rows: Applicant[]) => void }) {
  const blank = { role: '', pay: '', location: '', joiningDate: '', endDate: '', offerRef: '', respondBy: '' };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if ((applicant?.id ?? null) !== last) {
    setLast(applicant?.id ?? null);
    setError(null);
    setV({ ...blank, role: drive.title, pay: drive.payMin === null ? '' : String(drive.payMin), location: drive.location ?? '' });
  }
  const internship = drive.kind === 'internship';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applicant) return;
    setBusy(true);
    setError(null);
    const o = (s: string) => s.trim() || null;
    try {
      const r = await post<{ applicants: Applicant[] }>(`/placement-applications/${applicant.id}/offer`, {
        role: v.role.trim(), pay: Number(v.pay), location: o(v.location), joiningDate: o(v.joiningDate), endDate: o(v.endDate), offerRef: o(v.offerRef), respondBy: o(v.respondBy),
      });
      onDone(r.applicants);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={!!applicant} title={`Offer for ${applicant?.studentName ?? ''}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {input('role', 'Role', { required: true, minLength: 2, maxLength: 200 })}
        <div className="grid grid-cols-2 gap-3">
          {input('pay', internship ? 'Stipend (₹ a month)' : 'CTC (₹ a year)', { type: 'number', min: 0, step: '0.01', required: true })}
          {input('location', 'Location', { maxLength: 200 })}
          {input('joiningDate', internship ? 'Starts on' : 'Joining date', { type: 'date', required: internship })}
          {internship ? input('endDate', 'Ends on', { type: 'date', required: true }) : null}
          {input('offerRef', 'Offer letter reference', { maxLength: 100 })}
          {input('respondBy', 'Student to answer by', { type: 'date' })}
        </div>
        <p className="text-sm text-muted">The student is told and can accept or decline in their portal.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Make offer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DecideDialog({ applicant, onClose, onDone }: { applicant: Applicant | null; onClose: () => void; onDone: (rows: Applicant[]) => void }) {
  const [status, setStatus] = useState('accepted');
  const [note, setNote] = useState('');
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if ((applicant?.id ?? null) !== last) {
    setLast(applicant?.id ?? null);
    setError(null);
    setNote('');
    setStatus(applicant?.offerStatus === 'accepted' ? 'revoked' : 'accepted');
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applicant?.offerId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ applicants: Applicant[] }>('POST', `/placement-offers/${applicant.offerId}/decide`, { body: { status, note: note.trim() }, ifMatch: applicant.offerVersion ?? 0 });
      onDone(r.applicants);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!applicant} title={`Offer for ${applicant?.studentName ?? ''}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Outcome">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              {applicant?.offerStatus === 'offered' ? (
                <>
                  <option value="accepted">The student accepted</option>
                  <option value="declined">The student declined</option>
                </>
              ) : null}
              <option value="revoked">The employer revoked the offer</option>
            </Select>
          )}
        </Field>
        <Field label="Note" required hint="How the answer was received, or why the offer was revoked">
          {(id) => <Textarea id={id} rows={2} required minLength={5} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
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
