'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { fmtDateTime } from '@/components/placements';
import { Alert, Badge, Button, Field, Input, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

export const MENTORSHIP_STATUS: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' }> = {
  requested: { label: 'Waiting for an answer', tone: 'warn' },
  accepted: { label: 'Mentoring', tone: 'good' },
  declined: { label: 'Declined', tone: 'bad' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
};

export function MentorshipBadge({ status }: { status: string }) {
  const s = MENTORSHIP_STATUS[status] ?? { label: status, tone: 'neutral' as const };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

interface Offer {
  areas: string;
  about: string;
  capacity: number;
  active: boolean;
  taken: number;
}
interface Request {
  id: string;
  status: string;
  note: string;
  reply: string | null;
  requestedAt: string;
  student: string;
  programme: string;
  batch: string;
  email: string | null;
}
interface AlumniSide {
  offer: Offer | null;
  requests: Request[];
}

/** The alumnus's side: offer to mentor, and answer students who ask. */
export function AlumniMentoring({ alumniId }: { alumniId: string }) {
  const base = `/me/alumni/${alumniId}/mentoring`;
  const r = useResource<AlumniSide>(base);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const act = async (key: string, call: () => Promise<AlumniSide>, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      r.setData(await call());
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy('');
    }
  };
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return null;
  const { offer, requests } = r.data;
  return (
    <section aria-label="Mentoring" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-1 font-semibold text-navy">Mentor students</h2>
      <p className="mb-3 text-muted">
        Current students of your college can ask you for guidance. They see your name, class, programme, workplace and what you write here. Your email is shared
        with a student only after you accept them, and theirs with you.
      </p>
      {message ? (
        <div className="mb-3">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      ) : null}
      <OfferForm
        key={offer ? `${offer.areas}-${offer.capacity}-${offer.active}` : 'new'}
        offer={offer}
        busy={busy === 'offer'}
        onSave={(body) =>
          void act('offer', () => api<AlumniSide>('PUT', `${base}/offer`, { body }), body.active ? 'Students can now ask you to mentor them.' : 'You are no longer taking new students.')
        }
      />
      {requests.length ? (
        <ul aria-label="Mentoring requests" className="mt-4 space-y-3">
          {requests.map((m) => (
            <li key={m.id} aria-label={m.student} className="rounded border border-line p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{m.student}</p>
                  <p className="text-muted">
                    {m.programme} · {m.batch} · asked {fmtDateTime(m.requestedAt)}
                  </p>
                </div>
                <MentorshipBadge status={m.status} />
              </div>
              <p className="mt-2 whitespace-pre-line">{m.note}</p>
              {m.reply ? <p className="mt-1 text-muted">Your reply: {m.reply}</p> : null}
              {m.email ? (
                <p className="mt-1">
                  Email: <a className="text-teal underline" href={`mailto:${m.email}`}>{m.email}</a>
                </p>
              ) : null}
              {m.status === 'requested' ? (
                <div className="mt-2 space-y-2">
                  <Field label="Reply (optional)">
                    {(id) => <Textarea id={id} rows={2} maxLength={1000} value={replies[m.id] ?? ''} onChange={(e) => setReplies({ ...replies, [m.id]: e.target.value })} />}
                  </Field>
                  <div className="flex gap-2">
                    <Button busy={busy === `${m.id}-yes`} onClick={() => void act(`${m.id}-yes`, () => post<AlumniSide>(`${base}/${m.id}/answer`, { accept: true, reply: replies[m.id] ?? '' }), `You are now mentoring ${m.student}.`)}>
                      Accept
                    </Button>
                    <Button variant="secondary" busy={busy === `${m.id}-no`} onClick={() => void act(`${m.id}-no`, () => post<AlumniSide>(`${base}/${m.id}/answer`, { accept: false, reply: replies[m.id] ?? '' }), 'Request declined.')}>
                      Decline
                    </Button>
                  </div>
                </div>
              ) : m.status === 'accepted' ? (
                <Button className="mt-2" variant="secondary" busy={busy === m.id} onClick={() => void act(m.id, () => post<AlumniSide>(`${base}/${m.id}/end`, {}), 'Mentorship ended.')}>
                  End mentorship
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function OfferForm({ offer, busy, onSave }: { offer: Offer | null; busy: boolean; onSave: (b: { areas: string; about: string; capacity: number; active: boolean }) => void }) {
  const [areas, setAreas] = useState(offer?.areas ?? '');
  const [about, setAbout] = useState(offer?.about ?? '');
  const [capacity, setCapacity] = useState(String(offer?.capacity ?? 2));
  return (
    <form
      aria-label="Mentoring offer"
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ areas, about, capacity: Number(capacity), active: true });
      }}
    >
      {offer ? (
        <p>
          {offer.active ? <Badge tone="good">Open to students</Badge> : <Badge>Not taking students</Badge>} Mentoring {offer.taken} of {offer.capacity}
        </p>
      ) : null}
      <Field label="What you can help with">{(id) => <Input id={id} required minLength={2} maxLength={300} value={areas} onChange={(e) => setAreas(e.target.value)} />}</Field>
      <Field label="About you (optional)">{(id) => <Textarea id={id} rows={2} maxLength={1000} value={about} onChange={(e) => setAbout(e.target.value)} />}</Field>
      <Field label="Students at a time">{(id) => <Input id={id} type="number" min={1} max={20} required value={capacity} onChange={(e) => setCapacity(e.target.value)} />}</Field>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          {offer?.active ? 'Save' : 'Offer to mentor'}
        </Button>
        {offer?.active ? (
          <Button type="button" variant="secondary" busy={busy} onClick={() => onSave({ areas, about, capacity: Number(capacity), active: false })}>
            Stop taking students
          </Button>
        ) : null}
      </div>
    </form>
  );
}

interface Mentor {
  offerId: string;
  name: string;
  graduationYear: number;
  programme: string;
  organisation: string | null;
  designation: string | null;
  city: string | null;
  areas: string;
  about: string;
  full: boolean;
  asked: boolean;
}
interface MyMentorship {
  id: string;
  status: string;
  note: string;
  reply: string | null;
  requestedAt: string;
  mentor: string;
  organisation: string | null;
  email: string | null;
}
interface StudentSide {
  mentors: Mentor[];
  mine: MyMentorship[];
}

/** The student's side: find an alumni mentor and ask them. */
export function StudentMentoring({ enrolmentId }: { enrolmentId: string }) {
  const base = `/me/enrolments/${enrolmentId}/mentoring`;
  const r = useResource<StudentSide>(base);
  const [asking, setAsking] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const act = async (key: string, call: () => Promise<StudentSide>, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      r.setData(await call());
      setMessage({ tone: 'success', text: ok });
      setAsking(null);
      setNote('');
      setConsent(false);
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy('');
    }
  };
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const { mentors, mine } = r.data;
  return (
    <div className="space-y-4 text-sm">
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {mine.length ? (
        <section aria-label="My mentors" className="space-y-2">
          <h2 className="font-semibold text-navy">Your requests</h2>
          <ul className="space-y-2">
            {mine.map((m) => (
              <li key={m.id} aria-label={m.mentor} className="rounded-lg border border-line bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-medium">
                    {m.mentor}
                    {m.organisation ? <span className="font-normal text-muted"> · {m.organisation}</span> : null}
                  </p>
                  <MentorshipBadge status={m.status} />
                </div>
                {m.reply ? <p className="mt-1">“{m.reply}”</p> : null}
                {m.email ? (
                  <p className="mt-1">
                    Email: <a className="text-teal underline" href={`mailto:${m.email}`}>{m.email}</a>
                  </p>
                ) : null}
                {m.status === 'requested' || m.status === 'accepted' ? (
                  <Button className="mt-2" variant="secondary" busy={busy === m.id} onClick={() => void act(m.id, () => post<StudentSide>(`${base}/${m.id}/leave`, {}), m.status === 'requested' ? 'Request withdrawn.' : 'Mentorship ended.')}>
                    {m.status === 'requested' ? 'Withdraw' : 'End mentorship'}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Alumni mentors" className="space-y-2">
        <h2 className="font-semibold text-navy">Alumni who mentor</h2>
        {!mentors.length ? <p className="text-muted">No alumni of your college are offering to mentor right now.</p> : null}
        <ul className="space-y-2">
          {mentors.map((v) => (
            <li key={v.offerId} aria-label={v.name} className="rounded-lg border border-line bg-white p-3">
              <p className="font-medium">
                {v.name} <span className="font-normal text-muted">· {v.programme}, class of {v.graduationYear}</span>
              </p>
              {v.designation || v.organisation || v.city ? <p className="text-muted">{[v.designation, v.organisation, v.city].filter(Boolean).join(' · ')}</p> : null}
              <p className="mt-1">Can help with: {v.areas}</p>
              {v.about ? <p className="mt-1 whitespace-pre-line text-muted">{v.about}</p> : null}
              {v.asked ? (
                <p className="mt-2 text-muted">You have asked {v.name}.</p>
              ) : v.full ? (
                <p className="mt-2 text-muted">Not taking more students right now.</p>
              ) : asking === v.offerId ? (
                <form
                  className="mt-2 space-y-2"
                  aria-label={`Ask ${v.name}`}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(v.offerId, () => post<StudentSide>(base, { offerId: v.offerId, note, consent }), `Your request has gone to ${v.name}.`);
                  }}
                >
                  <Field label="What would you like help with?">
                    {(id) => <Textarea id={id} rows={3} required minLength={10} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
                  </Field>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" required checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                    <span>I agree that my name, programme, batch and email may be shared with {v.name} if they agree to mentor me.</span>
                  </label>
                  <div className="flex gap-2">
                    <Button type="submit" busy={busy === v.offerId}>
                      Send request
                    </Button>
                    <Button type="button" variant="secondary" onClick={() => setAsking(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <Button className="mt-2" onClick={() => { setAsking(v.offerId); setNote(''); setConsent(false); }}>
                  Ask to mentor me
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
