'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { localInput } from '@/components/placements';
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export const OCCUPATION: Record<string, string> = {
  employed: 'Employed', self_employed: 'Self-employed or business', higher_studies: 'Higher studies', preparing: 'Preparing for exams',
  not_working: 'Not working', other: 'Other',
};
export const EVENT_KIND: Record<string, string> = {
  reunion: 'Reunion', talk: 'Talk', networking: 'Networking', mentoring: 'Mentoring', fundraiser: 'Fundraiser', other: 'Other',
};
export const EVENT_STATUS: Record<string, [Tone, string]> = {
  draft: ['neutral', 'Draft'], published: ['good', 'Published'], cancelled: ['bad', 'Cancelled'], completed: ['neutral', 'Held'],
};
export const REG_STATUS: Record<string, [Tone, string]> = {
  registered: ['good', 'Registered'], cancelled: ['neutral', 'Cancelled'], attended: ['good', 'Attended'],
};
export const CONTRIBUTION_KIND: Record<string, string> = { monetary: 'Money', in_kind: 'In kind', service: 'Time or service' };
export const CONTRIBUTION_STATUS: Record<string, [Tone, string]> = {
  pledged: ['warn', 'Pledged'], received: ['good', 'Received'], cancelled: ['neutral', 'Cancelled'],
};

export interface Alumnus {
  id: string;
  version: number;
  institutionId: string;
  enrolmentNo: string;
  studentNo: string;
  name: string;
  programmeLabel: string;
  programmeName: string;
  batchCode: string;
  graduationYear: number;
  email: string | null;
  mobile: string | null;
  city: string | null;
  country: string | null;
  occupation: string | null;
  organisation: string | null;
  designation: string | null;
  linkedinUrl: string | null;
  achievements: string | null;
  contactConsent: boolean;
  directoryConsent: boolean;
  consentUpdatedAt: string | null;
  selfUpdatedAt: string | null;
  convertedAt: string;
  portalAccess: boolean;
}

export interface AlumniEvent {
  id: string;
  version: number;
  institutionId: string;
  title: string;
  description: string;
  kind: string;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  onlineUrl: string | null;
  capacity: number | null;
  maxGuests: number;
  registerUntil: string;
  yearFrom: number | null;
  yearTo: number | null;
  chapterId: string | null;
  chapterName: string | null;
  status: string;
  cancelReason: string | null;
  registered: number;
  headcount: number;
  attended: number;
  registrations?: {
    alumniId: string;
    name: string;
    graduationYear: number;
    programmeCode: string;
    status: string;
    guests: number;
    email: string | null;
    mobile: string | null;
  }[];
}

export interface Contribution {
  id: string;
  version: number;
  alumniId: string;
  alumniName: string;
  graduationYear: number;
  kind: string;
  purpose: string;
  amount: number | null;
  description: string | null;
  status: string;
  pledgedBySelf: boolean;
  /** Given online in one step rather than pledged first. */
  startedOnline: boolean;
  receivedOn: string | null;
  paymentMode: string | null;
  paymentRef: string | null;
  receiptNo: string | null;
  cancelReason: string | null;
  /** The latest online payment for it, if the alumnus paid or tried to pay online. */
  online?: { status: string; note: string | null; paidAt: string | null; gatewayPaymentId: string | null } | null;
  createdAt: string;
}

export const yearsText = (from: number | null, to: number | null) =>
  from === null && to === null ? 'All alumni' : from === to ? `Class of ${from}` : from === null ? `Graduated up to ${to}` : to === null ? `Graduated ${from} onwards` : `Graduated ${from} to ${to}`;

const num = (s: string) => (s.trim() === '' ? null : Number(s));
const str = (n: number | null) => (n === null ? '' : String(n));

/** Create an alumni event, or edit one. Once published, who it is open to and the guest limit are fixed. */
export function EventDialog({ existing, open, onClose, onDone }: { existing: AlumniEvent | null; open: boolean; onClose: () => void; onDone: (e: AlumniEvent) => void }) {
  const choice = useInstitutionChoice();
  const institutionId = existing?.institutionId ?? choice.institutionId;
  const blank = () => {
    const d = new Date(Date.now() + 14 * 86400000);
    d.setHours(17, 0, 0, 0);
    return {
      title: '', description: '', kind: 'reunion', startsAt: localInput(d), endsAt: localInput(new Date(d.getTime() + 3 * 3600000)),
      registerUntil: localInput(new Date(d.getTime() - 86400000)), venue: '', onlineUrl: '', capacity: '', maxGuests: '0', yearFrom: '', yearTo: '',
      chapterId: '',
    };
  };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chapters = useResource<{ data: { id: string; name: string; active: boolean }[] }>(open && institutionId ? `/alumni-chapters?institutionId=${institutionId}` : null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(
        existing
          ? {
              title: existing.title, description: existing.description, kind: existing.kind, startsAt: localInput(new Date(existing.startsAt)),
              endsAt: localInput(new Date(existing.endsAt)), registerUntil: localInput(new Date(existing.registerUntil)), venue: existing.venue ?? '',
              onlineUrl: existing.onlineUrl ?? '', capacity: str(existing.capacity), maxGuests: String(existing.maxGuests), yearFrom: str(existing.yearFrom),
              yearTo: str(existing.yearTo), chapterId: existing.chapterId ?? '',
            }
          : blank(),
      );
    }
  }
  const fixed = !!existing && existing.status !== 'draft';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      title: v.title.trim(), description: v.description.trim(), startsAt: new Date(v.startsAt).toISOString(), endsAt: new Date(v.endsAt).toISOString(),
      registerUntil: new Date(v.registerUntil).toISOString(), venue: v.venue.trim() || null, onlineUrl: v.onlineUrl.trim() || null, capacity: num(v.capacity),
    };
    if (!fixed) Object.assign(body, { kind: v.kind, maxGuests: Number(v.maxGuests), yearFrom: num(v.yearFrom), yearTo: num(v.yearTo), chapterId: v.chapterId || null });
    try {
      const ev = existing
        ? await api<AlumniEvent>('PATCH', `/alumni-events/${existing.id}`, { body, ifMatch: existing.version })
        : await post<AlumniEvent>('/alumni-events', { institutionId, ...body });
      onDone(ev);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} required={props.required} hint={hint}>
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.title}` : 'New alumni event'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        {!existing ? choice.picker : null}
        {fixed ? <Alert tone="info">This event is published, so its kind, who it is open to and the guest limit can no longer change.</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          {input('title', 'Title', { required: true, minLength: 2, maxLength: 200 })}
          <Field label="Kind" required>
            {(id) => (
              <Select id={id} disabled={fixed} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                {Object.entries(EVENT_KIND).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={3} maxLength={5000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          {input('startsAt', 'Starts', { type: 'datetime-local', required: true })}
          {input('endsAt', 'Ends', { type: 'datetime-local', required: true })}
          {input('registerUntil', 'Registration closes', { type: 'datetime-local', required: true })}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {input('venue', 'Venue', { maxLength: 300 })}
          {input('onlineUrl', 'Online link', { type: 'url', maxLength: 500 }, 'Give a venue, a link, or both')}
          {input('capacity', 'Places (people in all)', { type: 'number', min: 1, max: 100000 }, 'Empty for no limit')}
          {input('maxGuests', 'Guests each alumnus may bring', { type: 'number', min: 0, max: 10, required: true, disabled: fixed })}
          {input('yearFrom', 'Open from graduation year', { type: 'number', min: 1950, max: 2200, disabled: fixed }, 'Empty for no limit')}
          {input('yearTo', 'Open up to graduation year', { type: 'number', min: 1950, max: 2200, disabled: fixed })}
        </div>
        {chapters.data?.data.length ? (
          <Field label="For chapter" hint="Only the chapter's members are told, see it and can register">
            {(id, desc) => (
              <Select id={id} aria-describedby={desc} disabled={fixed} value={v.chapterId} onChange={(e) => setV({ ...v, chapterId: e.target.value })}>
                <option value="">All alumni it is open to</option>
                {chapters.data!.data
                  .filter((c) => c.active || c.id === v.chapterId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Record a contribution for an alumnus: a pledge, or one received now (which issues a receipt). */
export function ContributionDialog({ alumniId, alumniName, open, onClose, onDone }: { alumniId: string; alumniName: string; open: boolean; onClose: () => void; onDone: (c: Contribution) => void }) {
  const today = () => new Date().toLocaleDateString('en-CA');
  const blank = () => ({ kind: 'monetary', purpose: '', amount: '', description: '', receivedNow: true, receivedOn: today(), paymentMode: '', paymentRef: '' });
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(blank());
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const c = await post<Contribution>('/alumni-contributions', {
        alumniId, kind: v.kind, purpose: v.purpose.trim(), amount: v.kind === 'monetary' ? num(v.amount) : null, description: v.description.trim() || null,
        ...(v.receivedNow ? { received: { receivedOn: v.receivedOn, paymentMode: v.paymentMode.trim() || null, paymentRef: v.paymentRef.trim() || null } } : {}),
      });
      onDone(c);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={`Contribution from ${alumniName}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind" required>
            {(id) => (
              <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                {Object.entries(CONTRIBUTION_KIND).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {input('purpose', 'Purpose', { required: true, minLength: 2, maxLength: 200 })}
          {v.kind === 'monetary' ? input('amount', 'Amount (₹)', { type: 'number', min: 1, step: '0.01', required: true }) : null}
        </div>
        <Field label={v.kind === 'monetary' ? 'Note' : 'What is given'} required={v.kind !== 'monetary'}>
          {(id) => (
            <Textarea id={id} rows={2} maxLength={2000} required={v.kind !== 'monetary'} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
          )}
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.receivedNow} onChange={(e) => setV({ ...v, receivedNow: e.target.checked })} />
          Already received (issues a receipt number)
        </label>
        {v.receivedNow ? (
          <div className="grid grid-cols-3 gap-3">
            {input('receivedOn', 'Received on', { type: 'date', required: true })}
            {input('paymentMode', 'Mode', { maxLength: 40, placeholder: 'UPI, cheque…' })}
            {input('paymentRef', 'Reference', { maxLength: 100 })}
          </div>
        ) : null}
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

/** Mark a pledge received: date, mode and reference. */
export function ReceiveDialog({ c, open, onClose, onDone }: { c: Contribution | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ receivedOn: '', paymentMode: '', paymentRef: '' });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV({ receivedOn: new Date().toLocaleDateString('en-CA'), paymentMode: '', paymentRef: '' });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!c) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/alumni-contributions/${c.id}/receive`, {
        body: { receivedOn: v.receivedOn, paymentMode: v.paymentMode.trim() || null, paymentRef: v.paymentRef.trim() || null },
        ifMatch: c.version,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={c ? `Receive: ${c.purpose}` : 'Receive'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Received on" required>
            {(id) => <Input id={id} type="date" required value={v.receivedOn} onChange={(e) => setV({ ...v, receivedOn: e.target.value })} />}
          </Field>
          <Field label="Mode">
            {(id) => <Input id={id} maxLength={40} value={v.paymentMode} onChange={(e) => setV({ ...v, paymentMode: e.target.value })} />}
          </Field>
          <Field label="Reference">
            {(id) => <Input id={id} maxLength={100} value={v.paymentRef} onChange={(e) => setV({ ...v, paymentRef: e.target.value })} />}
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Mark received
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
