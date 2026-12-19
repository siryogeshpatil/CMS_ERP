'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText } from '@/components/academics';
import { rupees } from '@/components/fees';
import { FINE_KIND, FineBadge, type MyLibraryData, useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Field, Input, PageHeader } from '@/components/ui';
import { get, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Found {
  kind: 'student' | 'staff';
  enrolmentId: string | null;
  userId: string | null;
  name: string;
  code: string;
  detail: string;
  openLoans: number;
  unpaid: number;
}
type Borrower = MyLibraryData & { kind: 'student' | 'staff'; enrolmentId: string | null; userId: string | null; name: string; code: string; current: boolean };

/** The circulation desk: find a borrower, issue and return by accession number, renew, record losses. */
export default function LibraryDeskPage() {
  const { can } = useSession();
  const { institutionId, picker } = useInstitutionChoice();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [who, setWho] = useState<Borrower | null>(null);
  const [issueAcc, setIssueAcc] = useState('');
  const [returnAcc, setReturnAcc] = useState('');
  const [damage, setDamage] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async (b: { kind: string; enrolmentId: string | null; userId: string | null }) => {
    setWho(await get<Borrower>(`/library/borrower${query({ institutionId, kind: b.kind, enrolmentId: b.enrolmentId, userId: b.userId })}`));
  };
  const act = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ tone: 'success', text });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const search = (e: React.FormEvent) => {
    e.preventDefault();
    void act('search', async () => {
      setWho(null);
      setFound((await get<{ data: Found[] }>(`/library/borrowers${query({ institutionId, q })}`)).data);
    });
  };
  const issue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!who) return;
    void act('issue', async () => {
      const l = await post<{ title: string; dueOn: string }>('/library/issue', {
        institutionId, accessionNo: issueAcc.trim(), borrower: { kind: who.kind, enrolmentId: who.enrolmentId ?? undefined, userId: who.userId ?? undefined },
      });
      setIssueAcc('');
      await load(who);
      return `Issued ${l.title} to ${who.name}, due ${l.dueOn}.`;
    });
  };
  const giveBack = (e: React.FormEvent) => {
    e.preventDefault();
    void act('return', async () => {
      const r = await post<{ fine: number; daysLate: number; damageFineId: string | null; heldForReservation: string | null; loan: { title: string; borrowerName: string }; copy: { heldFor: string | null } }>(
        '/library/return',
        { institutionId, accessionNo: returnAcc.trim(), damageCharge: damage ? Number(damage) : undefined, note: note || undefined },
      );
      setReturnAcc('');
      setDamage('');
      setNote('');
      if (who) await load(who);
      const parts = [`Returned ${r.loan.title} from ${r.loan.borrowerName}.`];
      if (r.daysLate > 0) parts.push(`${r.daysLate} days late${r.fine > 0 ? `: fine ${rupees(r.fine)}` : ', within the grace period'}.`);
      if (r.damageFineId) parts.push('Damage charged; the copy is set aside as damaged.');
      if (r.copy.heldFor) parts.push(`Put it on the hold shelf for ${r.copy.heldFor}.`);
      return parts.join(' ');
    });
  };

  return (
    <div>
      <PageHeader title="Circulation desk" description="Issue and return items by accession number, renew loans and record lost items." />
      {picker}
      {message ? (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      ) : null}
      {!institutionId ? null : (
        <div className="grid gap-6 lg:grid-cols-2">
          <section aria-label="Borrower" className="space-y-4 rounded-lg border border-line bg-white p-4">
            <h2 className="font-semibold text-navy">Borrower</h2>
            <form onSubmit={search} className="flex items-end gap-2">
              <div className="flex-1">
                <Field label="Find a borrower" hint="Enrolment number, name or staff email">
                  {(id) => <Input id={id} required minLength={2} value={q} onChange={(e) => setQ(e.target.value)} />}
                </Field>
              </div>
              <Button type="submit" busy={busy === 'search'}>
                Find
              </Button>
            </form>
            {found && !who ? (
              !found.length ? (
                <p className="text-sm text-muted">No current student or staff member matches.</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {found.map((f) => (
                    <li key={f.enrolmentId ?? f.userId} className="flex items-center justify-between gap-2 py-2">
                      <div>
                        <p className="font-medium">{f.name}</p>
                        <p className="text-muted">
                          {f.code} · {f.detail} · {f.openLoans} on loan{f.unpaid > 0 ? ` · owes ${rupees(f.unpaid)}` : ''}
                        </p>
                      </div>
                      <Button variant="secondary" onClick={() => void act('pick', () => load(f))}>
                        Select
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
            {who ? <BorrowerPanel who={who} busy={busy} act={act} reload={() => load(who)} canFines={can('lib.fine.collect')} onClear={() => setWho(null)} /> : null}
            {who ? (
              <form onSubmit={issue} className="flex items-end gap-2 border-t border-line pt-4">
                <div className="flex-1">
                  <Field label="Issue accession no." required>
                    {(id) => <Input id={id} required value={issueAcc} onChange={(e) => setIssueAcc(e.target.value)} autoComplete="off" />}
                  </Field>
                </div>
                <Button type="submit" busy={busy === 'issue'}>
                  Issue
                </Button>
              </form>
            ) : null}
          </section>
          <section aria-label="Return" className="space-y-3 rounded-lg border border-line bg-white p-4">
            <h2 className="font-semibold text-navy">Return</h2>
            <form onSubmit={giveBack} className="space-y-3">
              <Field label="Return accession no." required>
                {(id) => <Input id={id} required value={returnAcc} onChange={(e) => setReturnAcc(e.target.value)} autoComplete="off" />}
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Damage charge (₹)" hint="Only if returned damaged">
                  {(id) => <Input id={id} type="number" min="0" step="0.01" value={damage} onChange={(e) => setDamage(e.target.value)} />}
                </Field>
                <Field label="Note">
                  {(id) => <Input id={id} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
                </Field>
              </div>
              <Button type="submit" busy={busy === 'return'}>
                Return
              </Button>
            </form>
            <p className="text-sm text-muted">
              Overdue fines are worked out from the lending rules when an item comes back. <Link className="underline" href="/library-loans?status=overdue">See what is overdue</Link>.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}

function BorrowerPanel({
  who,
  busy,
  act,
  reload,
  canFines,
  onClear,
}: {
  who: Borrower;
  busy: string | null;
  act: (key: string, fn: () => Promise<string | void>) => Promise<void>;
  reload: () => Promise<void>;
  canFines: boolean;
  onClear: () => void;
}) {
  const owed = who.fines.filter((f) => f.status === 'due').reduce((t, f) => t + f.amount, 0);
  return (
    <div aria-label={`Borrower ${who.name}`} className="space-y-3 text-sm">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-base font-semibold">{who.name}</p>
          <p className="text-muted">
            {who.kind === 'student' ? 'Student' : 'Staff'} · {who.code} {!who.current ? <Badge tone="bad">Not current</Badge> : null}
          </p>
        </div>
        <button type="button" className="text-brand underline" onClick={onClear}>
          Change
        </button>
      </div>
      {owed > 0 ? (
        <p>
          Owes <span className="font-semibold">{rupees(owed)}</span> in fines.{' '}
          {canFines ? (
            <Link className="text-brand underline" href="/library-fines">
              Collect
            </Link>
          ) : null}
        </p>
      ) : null}
      <h3 className="font-medium">On loan ({who.loans.length})</h3>
      {!who.loans.length ? (
        <p className="text-muted">Nothing on loan.</p>
      ) : (
        <ul className="divide-y divide-line">
          {who.loans.map((l) => (
            <li key={l.id} aria-label={l.title} className="flex items-center justify-between gap-2 py-2">
              <div>
                <p className="font-medium">{l.title}</p>
                <p className="text-muted">
                  {l.accessionNo} · due {l.dueOn} {l.overdue ? <Badge tone="bad">Overdue</Badge> : null}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  busy={busy === `renew${l.id}`}
                  onClick={() =>
                    void act(`renew${l.id}`, async () => {
                      const r = await post<{ dueOn: string }>(`/library-loans/${l.id}/renew`);
                      await reload();
                      return `Renewed ${l.title}; now due ${r.dueOn}.`;
                    })
                  }
                >
                  Renew
                </Button>
                <Button
                  variant="secondary"
                  busy={busy === `lost${l.id}`}
                  onClick={() =>
                    void act(`lost${l.id}`, async () => {
                      if (!window.confirm(`Record ${l.title} as lost? The borrower is charged its price and the processing fee.`)) return;
                      const r = await post<{ lostCharge: number; overdueFine: number }>(`/library-loans/${l.id}/lost`, {});
                      await reload();
                      return `Recorded as lost; charged ${rupees(r.lostCharge)}${r.overdueFine ? ` and an overdue fine of ${rupees(r.overdueFine)}` : ''}.`;
                    })
                  }
                >
                  Lost
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {who.reservations.length ? (
        <>
          <h3 className="font-medium">Reservations</h3>
          <ul className="list-inside list-disc">
            {who.reservations.map((r) => (
              <li key={r.id}>
                {r.title}: {r.status === 'ready' ? `ready, hold until ${r.holdUntil}` : `waiting (number ${r.position})`}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {who.fines.some((f) => f.status === 'due') ? (
        <>
          <h3 className="font-medium">Unpaid fines</h3>
          <ul className="divide-y divide-line">
            {who.fines
              .filter((f) => f.status === 'due')
              .map((f) => (
                <li key={f.id} className="flex justify-between py-1">
                  <span>
                    {FINE_KIND[f.kind]}
                    {f.title ? `: ${f.title}` : ''}
                  </span>
                  <span>
                    {rupees(f.amount)} <FineBadge status={f.status} />
                  </span>
                </li>
              ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
