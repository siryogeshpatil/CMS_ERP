'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CONTRIBUTION_KIND, CONTRIBUTION_STATUS, EVENT_KIND, OCCUPATION, REG_STATUS } from '@/components/alumni';
import { rupees } from '@/components/fees';
import { AlumniMentoring } from '@/components/mentoring';
import { fmtDateTime, StatusBadge } from '@/components/placements';
import { Alert, Badge, Button, Field, Input, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

interface MyEvent {
  id: string;
  title: string;
  description: string;
  kind: string;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  onlineUrl: string | null;
  registerUntil: string;
  maxGuests: number;
  status: string;
  cancelReason: string | null;
  placesLeft: number | null;
  canRegister: boolean;
  registration: { status: string; guests: number; registeredAt: string } | null;
  chapter: string | null;
}
interface MyChapter {
  id: string;
  name: string;
  city: string;
  description: string;
  active: boolean;
  members: number;
  joined: boolean;
  fellows: { name: string; graduationYear: number; organisation: string | null; designation: string | null }[] | null;
}
interface MyRecord {
  id: string;
  version: number;
  institutionName: string;
  programmeLabel: string;
  programmeName: string;
  enrolmentNo: string;
  graduationYear: number;
  name: string;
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
  events: MyEvent[];
  chapters: MyChapter[];
  contributions: { id: string; kind: string; purpose: string; amount: number | null; description: string | null; status: string; receiptNo: string | null; receivedOn: string | null; startedOnline: boolean }[];
}

/** The alumnus's own record: profile and consent, events, contributions and the alumni directory. */
export function MyAlumni() {
  const r = useResource<{ data: MyRecord[] }>('/me/alumni');
  const [chosen, setChosen] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const data = r.data?.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!data) return <p className="text-sm text-muted">Loading…</p>;
  if (!data.length) return <Alert tone="info">No alumni record is linked to your account yet. Please contact your college office.</Alert>;
  const a = data.find((x) => x.id === chosen) ?? data[0];
  const apply = (next: { data: MyRecord[] }, message: string) => {
    r.setData(next);
    setNotice(message);
  };
  return (
    <div className="space-y-6">
      {data.length > 1 ? (
        <Field label="Alumni record">
          {(id) => (
            <Select id={id} value={a.id} onChange={(e) => setChosen(e.target.value)}>
              {data.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.programmeLabel} · {x.institutionName} · {x.graduationYear}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      <section aria-label="My alumni record" className="rounded-lg border border-line bg-white p-4">
        <h1 className="text-lg font-semibold text-navy">{a.name}</h1>
        <p className="text-sm text-muted">
          {a.programmeName} · {a.institutionName} · Class of {a.graduationYear} · {a.enrolmentNo}
        </p>
      </section>
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <Profile key={`${a.id}-${a.version}`} a={a} onSaved={(next) => apply(next, 'Your details are saved.')} />
      <Chapters a={a} onChange={apply} />
      <AlumniMentoring key={a.id} alumniId={a.id} />
      <Events a={a} onChange={apply} />
      <Contributions a={a} onChange={apply} />
      <Directory a={a} />
    </div>
  );
}

function Profile({ a, onSaved }: { a: MyRecord; onSaved: (next: { data: MyRecord[] }) => void }) {
  const [v, setV] = useState({
    email: a.email ?? '', mobile: a.mobile ?? '', city: a.city ?? '', country: a.country ?? '', occupation: a.occupation ?? '', organisation: a.organisation ?? '',
    designation: a.designation ?? '', linkedinUrl: a.linkedinUrl ?? '', achievements: a.achievements ?? '', contactConsent: a.contactConsent,
    directoryConsent: a.directoryConsent,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const o = (s: string) => s.trim() || null;
    try {
      const next = await api<{ data: MyRecord[] }>('PUT', `/me/alumni/${a.id}`, {
        body: {
          email: o(v.email), mobile: o(v.mobile), city: o(v.city), country: o(v.country), occupation: v.occupation || null, organisation: o(v.organisation),
          designation: o(v.designation), linkedinUrl: o(v.linkedinUrl), achievements: o(v.achievements), contactConsent: v.contactConsent,
          directoryConsent: v.directoryConsent,
        },
        ifMatch: a.version,
      });
      onSaved(next);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  const input = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label}>
      {(id) => <Input id={id} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <section aria-label="My details" className="rounded-lg border border-line bg-white p-4">
      <h2 className="mb-3 font-semibold text-navy">My details</h2>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Doing now">
            {(id) => (
              <Select id={id} value={v.occupation} onChange={(e) => setV({ ...v, occupation: e.target.value })}>
                <option value="">Prefer not to say</option>
                {Object.entries(OCCUPATION).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {input('organisation', 'Organisation or university', { maxLength: 200 })}
          {input('designation', 'Designation or course', { maxLength: 200 })}
          {input('city', 'City', { maxLength: 100 })}
          {input('country', 'Country', { maxLength: 100 })}
          {input('email', 'Email', { type: 'email', maxLength: 200 })}
          {input('mobile', 'Mobile', { maxLength: 16 })}
          {input('linkedinUrl', 'LinkedIn profile', { type: 'url', maxLength: 500 })}
        </div>
        <Field label="Achievements">
          {(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.achievements} onChange={(e) => setV({ ...v, achievements: e.target.value })} />}
        </Field>
        <fieldset className="space-y-2 rounded-md bg-surface p-3 text-sm">
          <legend className="font-medium">Your choices (you can change them at any time)</legend>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={v.contactConsent} onChange={(e) => setV({ ...v, contactConsent: e.target.checked })} />
            <span>The college may contact me by email, phone and notifications about alumni events and contributions.</span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={v.directoryConsent} onChange={(e) => setV({ ...v, directoryConsent: e.target.checked })} />
            <span>
              List me in the alumni directory, so fellow alumni of the college can see my name, programme, year, what I do, organisation, city and LinkedIn
              profile. My email and mobile are never shown.
            </span>
          </label>
        </fieldset>
        <div className="flex justify-end">
          <Button type="submit" busy={busy}>
            Save my details
          </Button>
        </div>
      </form>
    </section>
  );
}

function Chapters({ a, onChange }: { a: MyRecord; onChange: (next: { data: MyRecord[] }, message: string) => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = async (c: MyChapter, join: boolean) => {
    setBusy(c.id);
    setError(null);
    try {
      onChange(await post<{ data: MyRecord[] }>(`/me/alumni/${a.id}/chapters/${c.id}/${join ? 'join' : 'leave'}`, {}), join ? `You joined the ${c.name}.` : `You left the ${c.name}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };
  if (!a.chapters?.length) return null;
  return (
    <section aria-label="Chapters">
      <h2 className="mb-1 font-semibold text-navy">Chapters</h2>
      <p className="mb-2 text-sm text-muted">
        Join the chapter where you live to hear of its meet-ups. Members see each other&apos;s names only if they are listed in the alumni directory.
      </p>
      {error ? (
        <div className="mb-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      <ul className="space-y-3">
        {a.chapters.map((c) => (
          <li key={c.id} aria-label={c.name} className="rounded-lg border border-line bg-white p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-medium">
                  {c.name} {c.joined ? <Badge tone="good">Member</Badge> : null}
                </p>
                <p className="text-muted">
                  {c.city} · {c.members} {c.members === 1 ? 'member' : 'members'}
                  {c.active ? '' : ' · No longer active'}
                </p>
              </div>
              {c.joined ? (
                <Button variant="secondary" busy={busy === c.id} onClick={() => void act(c, false)}>
                  Leave
                </Button>
              ) : c.active ? (
                <Button busy={busy === c.id} onClick={() => void act(c, true)}>
                  Join
                </Button>
              ) : null}
            </div>
            {c.description ? <p className="mt-2 whitespace-pre-line">{c.description}</p> : null}
            {c.fellows?.length ? (
              <ul aria-label="Fellow members" className="mt-2 list-inside list-disc">
                {c.fellows.map((f, i) => (
                  <li key={i}>
                    {f.name}, class of {f.graduationYear}
                    {f.designation || f.organisation ? ` · ${[f.designation, f.organisation].filter(Boolean).join(', ')}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Events({ a, onChange }: { a: MyRecord; onChange: (next: { data: MyRecord[] }, message: string) => void }) {
  const [guests, setGuests] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const act = async (path: string, body: object, message: string) => {
    setError(null);
    try {
      onChange(await post<{ data: MyRecord[] }>(`/me/alumni/${a.id}/events/${path}`, body), message);
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label="Events">
      <h2 className="mb-2 font-semibold text-navy">Events</h2>
      {error ? (
        <div className="mb-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {!a.events.length ? (
        <p className="text-sm text-muted">No events open to you right now.</p>
      ) : (
        <ul className="space-y-3">
          {a.events.map((e) => {
            const reg = e.registration && e.registration.status !== 'cancelled' ? e.registration : null;
            return (
              <li key={e.id} aria-label={e.title} className="rounded-lg border border-line bg-white p-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {e.title}
                      {e.chapter ? <span className="ml-2 font-normal text-muted">For the {e.chapter}</span> : null}
                    </p>
                    <p className="text-muted">
                      {EVENT_KIND[e.kind]} · {fmtDateTime(e.startsAt)} · {[e.venue, e.onlineUrl].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {e.status === 'cancelled' ? <Badge tone="bad">Cancelled</Badge> : reg ? <StatusBadge map={REG_STATUS} status={reg.status} /> : null}
                </div>
                {e.description ? <p className="mt-2 whitespace-pre-line">{e.description}</p> : null}
                {e.status === 'cancelled' ? <p className="mt-2 text-muted">Reason: {e.cancelReason}</p> : null}
                {e.canRegister ? (
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    {e.maxGuests > 0 ? (
                      <Field label="Guests">
                        {(id) => (
                          <Select id={id} value={guests[e.id] ?? String(reg?.guests ?? 0)} onChange={(ev) => setGuests({ ...guests, [e.id]: ev.target.value })}>
                            {Array.from({ length: e.maxGuests + 1 }, (_, i) => (
                              <option key={i} value={i}>
                                {i}
                              </option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                    <Button onClick={() => act(`${e.id}/register`, { guests: Number(guests[e.id] ?? reg?.guests ?? 0) }, reg ? 'Registration updated.' : `You are registered for ${e.title}.`)}>
                      {reg ? 'Update registration' : 'Register'}
                    </Button>
                    {reg && Date.parse(e.startsAt) > Date.now() ? (
                      <Button variant="secondary" onClick={() => act(`${e.id}/cancel`, {}, 'Registration cancelled.')}>
                        Cancel registration
                      </Button>
                    ) : null}
                    <span className="text-muted">
                      Register by {fmtDateTime(e.registerUntil)}
                      {e.placesLeft !== null ? ` · ${e.placesLeft} places left` : ''}
                    </span>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Contributions({ a, onChange }: { a: MyRecord; onChange: (next: { data: MyRecord[] }, message: string) => void }) {
  const blank = { kind: 'monetary', purpose: '', amount: '', description: '' };
  const [v, setV] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pledge = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await post<{ data: MyRecord[] }>(`/me/alumni/${a.id}/contributions`, {
        kind: v.kind, purpose: v.purpose.trim(), amount: v.kind === 'monetary' ? Number(v.amount) : null, description: v.description.trim() || null,
      });
      setV(blank);
      onChange(next, 'Thank you. Your pledge is recorded; the college will be in touch.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const online = useResource<{ enabled: boolean; data: { contributionId: string; status: string }[] }>(`/me/alumni/${a.id}/online-payments`);
  const [paying, setPaying] = useState('');
  const payOnline = async (id: string) => {
    setPaying(id);
    setError(null);
    try {
      window.location.assign((await post<{ payUrl: string }>(`/me/alumni/${a.id}/contributions/${id}/pay`, {})).payUrl);
    } catch (err) {
      setError(errorText(err));
      setPaying('');
    }
  };
  const giveOnline = async () => {
    if (!v.purpose.trim() || !(Number(v.amount) >= 1)) {
      setError('Give a purpose and an amount of at least ₹1');
      return;
    }
    setPaying('new');
    setError(null);
    try {
      window.location.assign((await post<{ payUrl: string }>(`/me/alumni/${a.id}/give`, { purpose: v.purpose.trim(), amount: Number(v.amount) })).payUrl);
    } catch (err) {
      setError(errorText(err));
      setPaying('');
    }
  };
  const withdraw = async (id: string) => {
    setError(null);
    try {
      onChange(await post<{ data: MyRecord[] }>(`/me/alumni/${a.id}/contributions/${id}/withdraw`), 'Pledge withdrawn.');
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label="Give back" className="rounded-lg border border-line bg-white p-4">
      <h2 className="mb-2 font-semibold text-navy">Give back</h2>
      {error ? (
        <div className="mb-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {a.contributions.length ? (
        <ul className="mb-4 divide-y divide-line text-sm">
          {a.contributions.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {c.purpose} · {CONTRIBUTION_KIND[c.kind]} {c.amount !== null ? rupees(c.amount) : c.description}
                {c.receiptNo ? <span className="text-muted"> · Receipt {c.receiptNo} on {c.receivedOn}</span> : null}
                {c.status === 'received' ? (
                  <a className="ml-2 text-brand underline" href={`/api/v1/me/alumni/${a.id}/contributions/${c.id}/receipt`} download>
                    Download receipt
                  </a>
                ) : null}
              </span>
              <span className="flex items-center gap-2">
                {c.status === 'pledged' && c.startedOnline ? <Badge tone="warn">Waiting for payment</Badge> : <StatusBadge map={CONTRIBUTION_STATUS} status={c.status} />}
                {c.status === 'pledged' && c.kind === 'monetary' && online.data?.enabled ? (
                  <Button busy={paying === c.id} onClick={() => void payOnline(c.id)}>
                    Pay online
                  </Button>
                ) : null}
                {c.status === 'pledged' ? (
                  <Button variant="secondary" onClick={() => withdraw(c.id)}>
                    {c.startedOnline ? 'Cancel' : 'Withdraw'}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <form onSubmit={pledge} className="space-y-3">
        <p className="text-sm text-muted">
          Pledge money, things such as books or equipment, or your time as a mentor or speaker. The college confirms and issues a receipt.
          {online.data?.enabled ? ' You can also give money online now and get the receipt straight away.' : ''}
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Kind">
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
          <Field label="Purpose" required>
            {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.purpose} onChange={(e) => setV({ ...v, purpose: e.target.value })} />}
          </Field>
          {v.kind === 'monetary' ? (
            <Field label="Amount (₹)" required>
              {(id) => <Input id={id} type="number" min={1} step="0.01" required value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />}
            </Field>
          ) : null}
        </div>
        {v.kind !== 'monetary' ? (
          <Field label="What you would like to give" required>
            {(id) => <Textarea id={id} rows={2} required maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
          </Field>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {v.kind === 'monetary' && online.data?.enabled ? (
            <Button type="button" busy={paying === 'new'} onClick={() => void giveOnline()}>
              Give online now
            </Button>
          ) : null}
          <Button type="submit" variant={v.kind === 'monetary' && online.data?.enabled ? 'secondary' : 'primary'} busy={busy}>
            Pledge
          </Button>
        </div>
      </form>
    </section>
  );
}

function Directory({ a }: { a: MyRecord }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<{ name: string; programme: string; graduationYear: number; occupation: string | null; organisation: string | null; designation: string | null; city: string | null; linkedinUrl: string | null }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setRows((await api<{ data: NonNullable<typeof rows> }>('GET', `/me/alumni/${a.id}/directory?q=${encodeURIComponent(q.trim())}`)).data);
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label="Alumni directory" className="rounded-lg border border-line bg-white p-4">
      <h2 className="mb-2 font-semibold text-navy">Alumni directory</h2>
      {!a.directoryConsent ? (
        <p className="text-sm text-muted">List yourself in the directory (under My details) to find fellow alumni who have done the same.</p>
      ) : (
        <>
          <form onSubmit={search} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="Find alumni">
                {(id) => <Input id={id} value={q} placeholder="Name, organisation, city, programme or year" onChange={(e) => setQ(e.target.value)} />}
              </Field>
            </div>
            <Button type="submit">Search</Button>
          </form>
          {error ? (
            <div className="mt-2">
              <Alert>{error}</Alert>
            </div>
          ) : null}
          {rows ? (
            rows.length ? (
              <ul className="mt-3 divide-y divide-line text-sm">
                {rows.map((x, i) => (
                  <li key={i} className="py-2">
                    <p className="font-medium">{x.name}</p>
                    <p className="text-muted">
                      {x.programme} · {x.graduationYear}
                      {x.occupation ? ` · ${OCCUPATION[x.occupation]}` : ''}
                      {[x.designation, x.organisation, x.city].filter(Boolean).length ? ` · ${[x.designation, x.organisation, x.city].filter(Boolean).join(', ')}` : ''}
                    </p>
                    {x.linkedinUrl ? (
                      <a className="text-brand underline" href={x.linkedinUrl} target="_blank" rel="noopener noreferrer">
                        LinkedIn
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-muted">No one found.</p>
            )
          ) : null}
        </>
      )}
    </section>
  );
}
