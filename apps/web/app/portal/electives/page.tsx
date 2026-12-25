'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge, Button } from '@/components/ui';
import { get, post } from '@/lib/api';

interface Subject {
  subjectId: string;
  code: string;
  name: string;
  credits: number;
  group: string;
  seatsLeft: number | null;
  missingPrerequisites: string[];
  registrationId: string | null;
}
interface Window {
  id: string;
  periodSeq: number;
  periodLabel: string;
  opensOn: string;
  closesOn: string;
  open: boolean;
  choicesPerGroup: number;
  subjects: Subject[];
}

const date = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });

/** The student chooses electives for a period while the window is open. */
export default function PortalElectives() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/electives`;
  const [windows, setWindows] = useState<Window[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    get<{ data: Window[] }>(base)
      .then((r) => setWindows(r.data))
      .catch((x) => setError(errorText(x)));
  }, [base]);

  const act = async (key: string, fn: () => Promise<{ data: Window[] }>) => {
    setBusy(key);
    setError(null);
    try {
      setWindows((await fn()).data);
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(null);
    }
  };

  if (!windows) return error ? <Alert>{error}</Alert> : <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Electives</h1>
      {error ? <Alert>{error}</Alert> : null}
      {!windows.length ? <p className="text-sm text-muted">Elective registration has not opened for your class yet.</p> : null}
      {windows.map((w) => {
        const groups = [...new Set(w.subjects.map((s) => s.group))];
        return (
          <section key={w.id} aria-label={`${w.periodLabel} electives`} className="space-y-3 rounded-lg border border-line bg-white p-4">
            <div>
              <h2 className="font-semibold text-navy">{w.periodLabel}</h2>
              <p className="text-sm text-muted">
                {w.open ? `Open until ${date(w.closesOn)}` : `Closed on ${date(w.closesOn)}; ask the office to change your choices`}. Choose {w.choicesPerGroup}{' '}
                {w.choicesPerGroup === 1 ? 'subject' : 'subjects'} from each group.
              </p>
            </div>
            {groups.map((g) => {
              const subjects = w.subjects.filter((s) => s.group === g);
              const chosen = subjects.filter((s) => s.registrationId).length;
              return (
                <div key={g || 'other'}>
                  <h3 className="mb-1 text-sm font-medium">
                    {g ? `Group ${g}` : 'Electives'} · {chosen} of {w.choicesPerGroup} chosen
                  </h3>
                  <ul className="divide-y divide-line">
                    {subjects.map((s) => {
                      const full = s.seatsLeft === 0 && !s.registrationId;
                      const blocked = s.missingPrerequisites.length > 0 && !s.registrationId;
                      return (
                        <li key={s.subjectId} aria-label={`${s.code} ${s.name}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                          <div>
                            <p className="font-medium">
                              {s.code} · {s.name}
                            </p>
                            <p className="text-muted">
                              {s.credits} credits{s.seatsLeft !== null ? ` · ${s.seatsLeft} ${s.seatsLeft === 1 ? 'seat' : 'seats'} left` : ''}
                              {blocked ? ` · pass ${s.missingPrerequisites.join(', ')} first` : ''}
                            </p>
                          </div>
                          {s.registrationId ? (
                            <div className="flex items-center gap-2">
                              <Badge tone="good">Registered</Badge>
                              {w.open ? (
                                <Button variant="secondary" busy={busy === `d:${s.subjectId}`} onClick={() => act(`d:${s.subjectId}`, () => post(`${base}/${s.registrationId}/drop`))}>
                                  Drop
                                </Button>
                              ) : null}
                            </div>
                          ) : w.open ? (
                            <Button
                              disabled={full || blocked || chosen >= w.choicesPerGroup}
                              busy={busy === `r:${s.subjectId}`}
                              onClick={() => act(`r:${s.subjectId}`, () => post(base, { windowId: w.id, subjectId: s.subjectId }))}
                            >
                              {full ? 'Full' : 'Choose'}
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
