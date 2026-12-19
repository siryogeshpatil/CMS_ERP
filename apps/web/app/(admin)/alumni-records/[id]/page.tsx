'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import {
  type Alumnus, type Contribution, CONTRIBUTION_KIND, CONTRIBUTION_STATUS, ContributionDialog, EVENT_STATUS, OCCUPATION, REG_STATUS,
} from '@/components/alumni';
import { rupees } from '@/components/fees';
import { fmtDateTime, StatusBadge } from '@/components/placements';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

type Detail = Alumnus & {
  events: { id: string; title: string; startsAt: string; eventStatus: string; status: string; guests: number }[];
  contributions: Contribution[];
};

export default function AlumnusPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<Detail>(`/alumni/${id}`);
  const [editing, setEditing] = useState(false);
  const [giving, setGiving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const a = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!a) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('alu.alumni.manage');
  return (
    <div className="space-y-6">
      <PageHeader
        title={a.name}
        description={`${a.programmeName} (${a.programmeLabel}) · ${a.enrolmentNo} · Class of ${a.graduationYear}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {manage ? (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
            {manage && !a.portalAccess ? (
              <ConfirmAction
                label="Give alumni portal access"
                title="Give alumni portal access"
                message="The alumnus can sign in to keep their own record up to date, register for events and pledge contributions. Someone without an account gets an invitation by email."
                run={async () => {
                  await api('POST', `/alumni/${id}/access`);
                  setNotice('Alumni portal access given.');
                }}
                onDone={r.reload}
              />
            ) : null}
            {manage && a.portalAccess ? (
              <ConfirmAction
                label="Remove portal access"
                danger
                title="Remove alumni portal access"
                message="The alumnus can no longer sign in to the alumni portal. Give a reason of at least 5 characters."
                run={(reason) => api('POST', `/alumni/${id}/access/revoke`, { body: { reason } })}
                onDone={r.reload}
              />
            ) : null}
            {can('alu.contribution.manage') ? <Button onClick={() => setGiving(true)}>Record contribution</Button> : null}
          </div>
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <section aria-label="Record" className="grid gap-4 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-2">
        <dl className="space-y-2">
          <Row k="Doing now" v={a.occupation ? OCCUPATION[a.occupation] : 'Not known'} />
          <Row k="Organisation" v={[a.designation, a.organisation].filter(Boolean).join(', ') || '—'} />
          <Row k="Lives in" v={[a.city, a.country].filter(Boolean).join(', ') || '—'} />
          <Row k="LinkedIn" v={a.linkedinUrl ?? '—'} />
          <Row k="Achievements" v={a.achievements ?? '—'} />
        </dl>
        <dl className="space-y-2">
          <Row k="Email" v={manage ? (a.email ?? '—') : 'Shown to alumni managers only'} />
          <Row k="Mobile" v={manage ? (a.mobile ?? '—') : 'Shown to alumni managers only'} />
          <Row k="May be contacted" v={a.contactConsent ? 'Yes' : 'No'} />
          <Row k="Listed in the alumni directory" v={a.directoryConsent ? 'Yes' : 'No'} />
          <Row k="Alumni portal" v={a.portalAccess ? 'Has access' : 'No access'} />
          <Row k="Last updated by the alumnus" v={a.selfUpdatedAt ? fmtDateTime(a.selfUpdatedAt) : 'Never'} />
        </dl>
      </section>
      <section aria-label="Events">
        <h2 className="mb-2 text-lg font-semibold text-navy">Events</h2>
        {!a.events.length ? (
          <p className="text-sm text-muted">Not registered for any event.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {a.events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span>
                  {e.title} <span className="text-muted">· {fmtDateTime(e.startsAt)}</span> <StatusBadge map={EVENT_STATUS} status={e.eventStatus} />
                </span>
                <StatusBadge map={REG_STATUS} status={e.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Contributions">
        <h2 className="mb-2 text-lg font-semibold text-navy">Contributions</h2>
        {!a.contributions.length ? (
          <p className="text-sm text-muted">No contributions recorded.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {a.contributions.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span>
                  {c.purpose} · {CONTRIBUTION_KIND[c.kind]} {c.amount !== null ? rupees(c.amount) : c.description}
                  {c.receiptNo ? <span className="text-muted"> · Receipt {c.receiptNo}</span> : null}
                </span>
                <StatusBadge map={CONTRIBUTION_STATUS} status={c.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {manage ? <EditDialog a={a} open={editing} onClose={() => setEditing(false)} onDone={() => (setEditing(false), r.reload())} /> : null}
      <ContributionDialog
        alumniId={a.id}
        alumniName={a.name}
        open={giving}
        onClose={() => setGiving(false)}
        onDone={(c) => {
          setGiving(false);
          setNotice(c.receiptNo ? `Contribution received. Receipt ${c.receiptNo}.` : 'Pledge recorded.');
          r.reload();
        }}
      />
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted">{k}</dt>
      <dd className="whitespace-pre-line break-words">{v}</dd>
    </div>
  );
}

function EditDialog({ a, open, onClose, onDone }: { a: Detail; open: boolean; onClose: () => void; onDone: () => void }) {
  const init = () => ({
    graduationYear: String(a.graduationYear), email: a.email ?? '', mobile: a.mobile ?? '', city: a.city ?? '', country: a.country ?? '',
    occupation: a.occupation ?? '', organisation: a.organisation ?? '', designation: a.designation ?? '', linkedinUrl: a.linkedinUrl ?? '',
    achievements: a.achievements ?? '', withdrawContact: false, withdrawDirectory: false,
  });
  const [v, setV] = useState(init);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(init());
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const o = (s: string) => s.trim() || null;
    try {
      await api('PATCH', `/alumni/${a.id}`, {
        body: {
          graduationYear: Number(v.graduationYear), email: o(v.email), mobile: o(v.mobile), city: o(v.city), country: o(v.country),
          occupation: v.occupation || null, organisation: o(v.organisation), designation: o(v.designation), linkedinUrl: o(v.linkedinUrl),
          achievements: o(v.achievements), ...(v.withdrawContact ? { contactConsent: false } : {}), ...(v.withdrawDirectory ? { directoryConsent: false } : {}),
        },
        ifMatch: a.version,
      });
      onDone();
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
    <Dialog open={open} title={`Edit ${a.name}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          {input('graduationYear', 'Graduation year', { type: 'number', min: 1950, max: 2200, required: true })}
          <Field label="Doing now">
            {(id) => (
              <Select id={id} value={v.occupation} onChange={(e) => setV({ ...v, occupation: e.target.value })}>
                <option value="">Not known</option>
                {Object.entries(OCCUPATION).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {input('email', 'Email', { type: 'email', maxLength: 200 })}
          {input('mobile', 'Mobile', { maxLength: 16 })}
          {input('organisation', 'Organisation', { maxLength: 200 })}
          {input('designation', 'Designation', { maxLength: 200 })}
          {input('city', 'City', { maxLength: 100 })}
          {input('country', 'Country', { maxLength: 100 })}
        </div>
        {input('linkedinUrl', 'LinkedIn profile', { type: 'url', maxLength: 500 })}
        <Field label="Achievements">
          {(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.achievements} onChange={(e) => setV({ ...v, achievements: e.target.value })} />}
        </Field>
        {a.contactConsent || a.directoryConsent ? (
          <fieldset className="space-y-1 text-sm">
            <legend className="mb-1 font-medium">Consent (only the alumnus can give it; you can withdraw it at their request)</legend>
            {a.contactConsent ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={v.withdrawContact} onChange={(e) => setV({ ...v, withdrawContact: e.target.checked })} />
                Withdraw consent to be contacted
              </label>
            ) : null}
            {a.directoryConsent ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={v.withdrawDirectory} onChange={(e) => setV({ ...v, withdrawDirectory: e.target.checked })} />
                Remove from the alumni directory
              </label>
            ) : null}
          </fieldset>
        ) : (
          <p className="text-sm text-muted">
            <Badge>No consent given</Badge> Only the alumnus can agree to be contacted or listed, from the alumni portal.
          </p>
        )}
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
