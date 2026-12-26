'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { fmtDateTime } from '@/components/placements';
import { Alert, Badge, Button } from '@/components/ui';
import { post } from '@/lib/api';

export const SESSION_KIND: Record<string, string> = { talk: 'Pre-placement talk', training: 'Training' };

interface MySession {
  id: string;
  kind: string;
  title: string;
  description: string;
  employer: string | null;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  onlineUrl: string | null;
  status: string;
  cancelReason: string | null;
  placesLeft: number | null;
  canRegister: boolean;
  registered: boolean;
  attended: boolean | null;
}

/** The student's pre-placement talks and training sessions, with registration. */
export function MySessions({ enrolmentId }: { enrolmentId: string }) {
  const base = `/me/enrolments/${enrolmentId}/placement-sessions`;
  const list = useResource<{ data: MySession[] }>(base);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const act = async (s: MySession, what: 'register' | 'cancel') => {
    setBusy(s.id);
    setMessage(null);
    try {
      list.setData(await post<{ data: MySession[] }>(`${base}/${s.id}/${what}`));
      setMessage({ tone: 'success', text: what === 'register' ? `You are registered for ${s.title}.` : `Your registration for ${s.title} is cancelled.` });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  if (list.error) return <Alert>{errorText(list.error)}</Alert>;
  if (!list.data) return null;
  return (
    <section aria-label="Talks and training" className="space-y-3">
      <h2 className="font-semibold text-navy">Talks and training</h2>
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {!list.data.data.length ? <p className="text-sm text-muted">No pre-placement talks or training sessions are scheduled for your batch.</p> : null}
      {list.data.data.map((s) => (
        <article key={s.id} aria-label={s.title} className="rounded-lg border border-line bg-white p-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-medium">{s.title}</p>
              <p className="text-muted">
                {SESSION_KIND[s.kind]}
                {s.employer ? ` · ${s.employer}` : ''}
              </p>
            </div>
            {s.status === 'cancelled' ? (
              <Badge tone="bad">Cancelled</Badge>
            ) : s.attended === true ? (
              <Badge tone="good">Attended</Badge>
            ) : s.attended === false ? (
              <Badge tone="warn">Absent</Badge>
            ) : s.registered ? (
              <Badge tone="good">Registered</Badge>
            ) : null}
          </div>
          <p className="mt-1">
            {fmtDateTime(s.startsAt)} to {fmtDateTime(s.endsAt)}
            {s.venue ? ` · ${s.venue}` : ''}
          </p>
          {s.onlineUrl ? (
            <p>
              <a className="text-navy underline" href={s.onlineUrl} target="_blank" rel="noopener noreferrer">
                Online link
              </a>
            </p>
          ) : null}
          {s.description ? <p className="mt-1 whitespace-pre-line">{s.description}</p> : null}
          {s.status === 'cancelled' && s.cancelReason ? <p className="mt-1 text-muted">Cancelled: {s.cancelReason}</p> : null}
          {s.canRegister ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {s.registered ? (
                <Button variant="secondary" busy={busy === s.id} onClick={() => act(s, 'cancel')}>
                  Cancel my registration
                </Button>
              ) : (
                <Button busy={busy === s.id} disabled={s.placesLeft === 0} onClick={() => act(s, 'register')}>
                  Register
                </Button>
              )}
              {s.placesLeft !== null ? <span className="text-muted">{s.placesLeft ? `${s.placesLeft} places left` : 'Full'}</span> : null}
            </div>
          ) : null}
        </article>
      ))}
    </section>
  );
}
