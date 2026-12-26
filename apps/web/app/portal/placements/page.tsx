'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { MySessions } from '@/components/placement-sessions';
import { useEnrolment } from '@/components/portal';
import { APP_STATUS, fmtDateTime, INTERNSHIP_STATUS, OFFER_STATUS, pay, rulesText, StatusBadge } from '@/components/placements';
import { type MyResumes, Resumes } from '@/components/resumes';
import { Alert, Badge, Button, Select } from '@/components/ui';
import { api, post } from '@/lib/api';

interface MyDrive {
  id: string;
  kind: string;
  title: string;
  employer: string;
  sector: string | null;
  website: string | null;
  description: string;
  location: string | null;
  payMin: number | null;
  payMax: number | null;
  applyFrom: string;
  applyUntil: string;
  rounds: string[];
  status: string;
  canApply: boolean;
  rules: { minCgpa: number | null; maxBacklogs: number | null; minSecondaryPct: number | null; minHigherSecondaryPct: number | null; openToPlaced: boolean };
  eligibility: { eligible: boolean; reasons: string[] };
  application: {
    id: string;
    status: string;
    clearedRounds: number;
    appliedAt: string;
    results: { round: string; outcome: string }[];
    interviews: { round: string; startsAt: string; minutes: number; venue: string; note: string | null }[];
    offer: { id: string; role: string; pay: number; location: string | null; joiningDate: string | null; endDate: string | null; status: string; respondBy: string | null; offerRef: string | null } | null;
  } | null;
}
interface Mine {
  academics: { cgpa: number | null; backlogs: number | null; secondaryPct: number | null; higherSecondaryPct: number | null } | null;
  drives: MyDrive[];
  internships: { id: string; organisation: string; role: string; startDate: string; endDate: string; stipend: number; mentorName: string | null; status: string }[];
}

const OUTCOME: Record<string, string> = { cleared: 'Cleared', not_cleared: 'Not cleared', absent: 'Absent' };

export default function PortalPlacements() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/placements`;
  const mine = useResource<Mine>(base);
  const resumes = useResource<MyResumes>(`${base}/resumes`);
  const letters = useResource<{ data: Record<string, { name: string; uploadedAt: string }> }>(`${base}/offer-letters`);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const changeResume = async (applicationId: string, resumeId: string) => {
    setBusy(`r${applicationId}`);
    setMessage(null);
    try {
      resumes.setData(await api<MyResumes>('PUT', `${base}/applications/${applicationId}/resume`, { body: { resumeId: resumeId || null, consent: !!resumeId } }));
      setMessage({ tone: 'success', text: resumeId ? 'Resume changed for this application.' : 'Resume taken off this application.' });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [consent, setConsent] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const run = async (key: string, path: string, body: unknown, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      mine.setData(await post<Mine>(`${base}/${path}`, body));
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  const d = mine.data;
  const a = d?.academics;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Placements</h1>
      {message ? (
        <div>
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      ) : null}
      {mine.error ? (
        <Alert>{errorText(mine.error)}</Alert>
      ) : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <section aria-label="My record" className="rounded-lg border border-line bg-white p-4 text-sm">
            <h2 className="mb-1 font-semibold text-navy">What employers see</h2>
            <p>
              CGPA {a?.cgpa ?? 'not yet published'} · Backlogs {a?.backlogs ?? '—'} · Class 10 {a?.secondaryPct ?? '—'}% · Class 12 {a?.higherSecondaryPct ?? '—'}%
            </p>
            <p className="mt-1 text-muted">From your latest published result and your admission record. If something is wrong, tell the placement office.</p>
          </section>
          {resumes.data ? <Resumes base={base} data={resumes.data} onChange={resumes.setData} /> : null}
          <MySessions enrolmentId={e.enrolmentId} />
          <section aria-label="Drives" className="space-y-3">
            <h2 className="font-semibold text-navy">Drives</h2>
            {!d.drives.length ? <p className="text-sm text-muted">No drives are open for your batch right now.</p> : null}
            {d.drives.map((v) => {
              const app = v.application;
              const offer = app?.offer;
              return (
                <article key={v.id} aria-label={v.title} className="rounded-lg border border-line bg-white p-4 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-medium">{v.title}</p>
                      <p className="text-muted">
                        {v.employer}
                        {v.sector ? ` · ${v.sector}` : ''}
                        {v.location ? ` · ${v.location}` : ''}
                      </p>
                    </div>
                    {v.kind === 'internship' ? <Badge>Internship</Badge> : null}
                  </div>
                  {pay(v.kind, v.payMin, v.payMax) ? <p className="mt-1">{pay(v.kind, v.payMin, v.payMax)}</p> : null}
                  {v.description ? <p className="mt-1 whitespace-pre-line">{v.description}</p> : null}
                  <p className="mt-1 text-muted">
                    Rounds: {v.rounds.join(' → ')} · Apply by {fmtDateTime(v.applyUntil)}
                  </p>
                  <p className="text-muted">Who can apply: {rulesText(v.rules, v.kind)}</p>
                  {v.status === 'cancelled' ? <Alert tone="warning">This drive was cancelled.</Alert> : null}
                  {app ? (
                    <div className="mt-3 space-y-2">
                      <p>
                        Your application: <StatusBadge map={APP_STATUS} status={app.status} />
                      </p>
                      {app.results.length ? (
                        <ol className="list-inside list-decimal">
                          {app.results.map((r) => (
                            <li key={r.round}>
                              {r.round}: {OUTCOME[r.outcome] ?? r.outcome}
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      {resumes.data && (resumes.data.applications[app.id] || resumes.data.resumes.length) ? (
                        (app.status === 'applied' || app.status === 'in_process') && v.status !== 'cancelled' ? (
                          <label className="flex flex-wrap items-center gap-2">
                            <span>Resume sent:</span>
                            <Select
                              className="w-auto"
                              aria-label={`Resume for ${v.title}`}
                              disabled={busy === `r${app.id}`}
                              value={resumes.data.applications[app.id]?.resumeId ?? ''}
                              onChange={(ev) => void changeResume(app.id, ev.target.value)}
                            >
                              <option value="">None</option>
                              {resumes.data.applications[app.id] && !resumes.data.resumes.some((r) => r.id === resumes.data!.applications[app.id].resumeId) ? (
                                <option value={resumes.data.applications[app.id].resumeId}>{resumes.data.applications[app.id].label} (removed)</option>
                              ) : null}
                              {resumes.data.resumes.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.label}
                                </option>
                              ))}
                            </Select>
                          </label>
                        ) : resumes.data.applications[app.id] ? (
                          <p>Resume sent: {resumes.data.applications[app.id].label}</p>
                        ) : null
                      ) : null}
                      {app.interviews?.length ? (
                        <ul aria-label="Your interviews" className="space-y-1">
                          {app.interviews.map((i) => (
                            <li key={i.round} className="rounded bg-surface px-2 py-1">
                              {i.round}: {fmtDateTime(i.startsAt)} at {i.venue}, {i.minutes} minutes
                              {i.note ? <span className="block text-muted">{i.note}</span> : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {(app.status === 'applied' || app.status === 'in_process') && app.clearedRounds === 0 && !app.results.length && v.status !== 'cancelled' ? (
                        <Button variant="secondary" busy={busy === app.id} onClick={() => void run(app.id, `applications/${app.id}/withdraw`, {}, 'Application withdrawn.')}>
                          Withdraw
                        </Button>
                      ) : null}
                      {offer ? (
                        <div aria-label="Offer" className="rounded border border-line p-3">
                          <p className="font-medium">
                            Offer: {offer.role} <StatusBadge map={OFFER_STATUS} status={offer.status} />
                          </p>
                          <p>
                            {pay(v.kind, offer.pay)}
                            {offer.location ? ` · ${offer.location}` : ''}
                            {offer.joiningDate ? ` · from ${offer.joiningDate}` : ''}
                            {offer.endDate ? ` to ${offer.endDate}` : ''}
                          </p>
                          {letters.data?.data[offer.id] ? (
                            <a className="text-brand underline" href={`/api/v1${base}/offers/${offer.id}/letter`} download>
                              Download offer letter
                            </a>
                          ) : null}
                          {offer.status === 'offered' ? (
                            <>
                              {offer.respondBy ? <p className="text-muted">Answer by {offer.respondBy}</p> : null}
                              <div className="mt-2 flex gap-2">
                                <Button busy={busy === `${offer.id}y`} onClick={() => void run(`${offer.id}y`, `offers/${offer.id}/respond`, { accept: true }, 'Offer accepted. Congratulations!')}>
                                  Accept offer
                                </Button>
                                <Button variant="secondary" busy={busy === `${offer.id}n`} onClick={() => void run(`${offer.id}n`, `offers/${offer.id}/respond`, { accept: false }, 'Offer declined.')}>
                                  Decline
                                </Button>
                              </div>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : v.canApply ? (
                    v.eligibility.eligible ? (
                      <div className="mt-3 space-y-2">
                        {resumes.data?.resumes.length ? (
                          <label className="flex flex-wrap items-center gap-2">
                            <span>Send this resume:</span>
                            <Select className="w-auto" aria-label={`Resume for ${v.title}`} value={chosen[v.id] ?? ''} onChange={(ev) => setChosen({ ...chosen, [v.id]: ev.target.value })}>
                              <option value="">No resume</option>
                              {resumes.data.resumes.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.label}
                                </option>
                              ))}
                            </Select>
                          </label>
                        ) : null}
                        <label className="flex items-start gap-2">
                          <input type="checkbox" className="mt-1" checked={!!consent[v.id]} onChange={(ev) => setConsent({ ...consent, [v.id]: ev.target.checked })} />
                          <span>
                            I agree that the placement office may share my name, enrolment number, programme, email, mobile, CGPA, backlogs and Class 10 and 12 percentages
                            {chosen[v.id] ? ' and my resume' : ''} with {v.employer} for this drive.
                          </span>
                        </label>
                        <Button disabled={!consent[v.id]} busy={busy === v.id} onClick={() =>
                            void run(v.id, `drives/${v.id}/apply`, { consent: true, resumeId: chosen[v.id] || null }, `Applied to ${v.title}.`).then(() => resumes.reload())
                          }>
                          Apply
                        </Button>
                      </div>
                    ) : (
                      <p className="mt-3">
                        <Badge tone="bad">Not eligible</Badge> {v.eligibility.reasons.join('; ')}
                      </p>
                    )
                  ) : (
                    <p className="mt-3 text-muted">{new Date(v.applyFrom) > new Date() ? `Applications open ${fmtDateTime(v.applyFrom)}` : 'Applications are closed.'}</p>
                  )}
                </article>
              );
            })}
          </section>
          {d.internships.length ? (
            <section aria-label="Internships" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Internships</h2>
              <ul className="divide-y divide-line">
                {d.internships.map((i) => (
                  <li key={i.id} className="py-2">
                    <p className="font-medium">
                      {i.role} at {i.organisation} <StatusBadge map={INTERNSHIP_STATUS} status={i.status} />
                    </p>
                    <p className="text-muted">
                      {i.startDate} to {i.endDate}
                      {i.stipend ? ` · ${pay('internship', i.stipend)}` : ''}
                      {i.mentorName ? ` · mentor ${i.mentorName}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
