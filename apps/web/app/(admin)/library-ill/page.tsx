'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, get, query } from '@/lib/api';

interface Request {
  id: string;
  version: number;
  direction: 'borrowing' | 'lending';
  partner: string;
  partnerRef: string | null;
  itemTitle: string;
  itemDetails: string;
  readerName: string | null;
  status: 'requested' | 'in_hand' | 'returned' | 'cancelled';
  requestedOn: string;
  inHandOn: string | null;
  dueBackOn: string | null;
  returnedOn: string | null;
  charges: number;
  cancelReason: string | null;
  overdue: boolean;
}
interface Found {
  kind: 'student' | 'staff';
  enrolmentId: string | null;
  userId: string | null;
  name: string;
  code: string;
  detail: string;
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function statusText(r: Request) {
  if (r.status === 'requested') return 'Requested';
  if (r.status === 'cancelled') return `Cancelled: ${r.cancelReason}`;
  if (r.status === 'returned') return `Returned ${r.returnedOn}`;
  return `${r.direction === 'borrowing' ? 'Here' : 'Lent'} since ${r.inHandOn}, due back ${r.dueBackOn}`;
}

export default function LibraryIllPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const [filter, setFilter] = useState({ direction: '', status: '' });
  const list = useResource<{ data: Request[]; canManage: boolean }>(
    institutionId ? `/library-ill${query({ institutionId, direction: filter.direction || undefined, status: filter.status || undefined })}` : null,
  );
  const [creating, setCreating] = useState<'borrowing' | 'lending' | null>(null);
  const [inHand, setInHand] = useState<Request | null>(null);
  const [cancelling, setCancelling] = useState<Request | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState({ from: `${today().slice(0, 4)}-01-01`, to: today() });
  const rows = list.data?.data ?? [];
  const manage = list.data?.canManage ?? false;
  const returned = async (r: Request) => {
    setError(null);
    try {
      await api('POST', `/library-ill/${r.id}/return`, { ifMatch: r.version, body: {} });
      list.reload();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div>
      <PageHeader
        title="Inter-library loans"
        description="Items borrowed from other libraries for your readers, and copies lent to other libraries, from the request until they are back."
        actions={
          manage ? (
            <div className="flex gap-2">
              <Button onClick={() => setCreating('borrowing')}>Borrow from a library</Button>
              <Button variant="secondary" onClick={() => setCreating('lending')}>
                Lend to a library
              </Button>
            </div>
          ) : null
        }
      />
      {picker}
      {institutionId ? (
        <div className="mb-4 flex flex-wrap gap-3">
          <Field label="Kind">
            {(id) => (
              <Select id={id} value={filter.direction} onChange={(e) => setFilter({ ...filter, direction: e.target.value })}>
                <option value="">Borrowed and lent</option>
                <option value="borrowing">Borrowed from other libraries</option>
                <option value="lending">Lent to other libraries</option>
              </Select>
            )}
          </Field>
          <Field label="Status">
            {(id) => (
              <Select id={id} value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
                <option value="">All</option>
                <option value="requested">Requested</option>
                <option value="in_hand">Out</option>
                <option value="overdue">Overdue</option>
                <option value="returned">Returned</option>
                <option value="cancelled">Cancelled</option>
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No inter-library loans" /> : null}
      {rows.length ? (
        <div className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Item</th>
                <th className="px-4 py-2">Library</th>
                <th className="px-4 py-2">Requested</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} aria-label={r.itemTitle}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{r.itemTitle}</span>
                    {r.itemDetails ? <span className="text-muted">, {r.itemDetails}</span> : null}
                    <p className="text-muted">{r.direction === 'borrowing' ? `Borrowed for ${r.readerName}` : 'Lent'}</p>
                  </td>
                  <td className="px-4 py-2">
                    {r.partner}
                    {r.partnerRef ? <p className="text-muted">{r.partnerRef}</p> : null}
                  </td>
                  <td className="px-4 py-2">{r.requestedOn}</td>
                  <td className="px-4 py-2">
                    {r.overdue ? <Badge tone="bad">Overdue</Badge> : null} {statusText(r)}
                    {r.charges ? <p className="text-muted">Charges ₹{r.charges}</p> : null}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {manage && r.status === 'requested' ? (
                      <>
                        <Button variant="secondary" onClick={() => setInHand(r)}>
                          {r.direction === 'borrowing' ? 'Received' : 'Sent'}
                        </Button>
                        <Button variant="ghost" onClick={() => setCancelling(r)}>
                          Cancel
                        </Button>
                      </>
                    ) : null}
                    {manage && r.status === 'in_hand' ? (
                      <Button variant="secondary" onClick={() => returned(r)}>
                        {r.direction === 'borrowing' ? 'Sent back' : 'Came back'}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {institutionId ? (
        <section aria-label="Register" className="max-w-2xl rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-1 text-lg font-semibold text-navy">Register</h2>
          <p className="mb-2 text-muted">Every inter-library loan requested in a period.</p>
          <div className="mb-2 flex gap-3">
            <Field label="From">{(id) => <Input id={id} type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />}</Field>
            <Field label="To">{(id) => <Input id={id} type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />}</Field>
          </div>
          <div className="flex gap-3">
            {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
              <a key={f} className="font-medium text-brand underline" href={`/api/v1/library-ill/register${query({ institutionId, from: period.from, to: period.to, format: f })}`}>
                Download {f.toUpperCase()}
              </a>
            ))}
          </div>
        </section>
      ) : null}
      <NewDialog direction={creating} institutionId={institutionId} onClose={() => setCreating(null)} onDone={() => (setCreating(null), list.reload())} />
      <InHandDialog request={inHand} onClose={() => setInHand(null)} onDone={() => (setInHand(null), list.reload())} />
      <CancelDialog request={cancelling} onClose={() => setCancelling(null)} onDone={() => (setCancelling(null), list.reload())} />
    </div>
  );
}

function useOpenReset<T>(key: unknown, initial: () => T) {
  const [v, setV] = useState<T>(initial);
  const [was, setWas] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (key !== was) {
    setWas(key);
    if (key) {
      setV(initial());
      setError(null);
    }
  }
  const submit = (save: () => Promise<unknown>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { v, setV, error, setError, busy, submit };
}

function Buttons({ onClose, busy, label }: { onClose: () => void; busy: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onClose}>
        Cancel
      </Button>
      <Button type="submit" busy={busy}>
        {label}
      </Button>
    </div>
  );
}

function NewDialog({ direction, institutionId, onClose, onDone }: { direction: 'borrowing' | 'lending' | null; institutionId: string; onClose: () => void; onDone: () => void }) {
  const f = useOpenReset(direction, () => ({ partner: '', partnerRef: '', itemTitle: '', itemDetails: '', accessionNo: '', note: '', search: '' }));
  const [found, setFound] = useState<Found[]>([]);
  const [reader, setReader] = useState<Found | null>(null);
  const { v, setV } = f;
  const search = async () => {
    f.setError(null);
    try {
      setFound((await get<{ data: Found[] }>(`/library/borrowers${query({ institutionId, q: v.search.trim() })}`)).data);
    } catch (err) {
      f.setError(errorText(err));
    }
  };
  const save = async () => {
    const common = { institutionId, direction, partner: v.partner.trim(), partnerRef: v.partnerRef.trim() || null, note: v.note };
    if (direction === 'borrowing') {
      if (!reader) throw new Error('Find and choose the reader it is for.');
      await api('POST', '/library-ill', {
        body: { ...common, itemTitle: v.itemTitle.trim(), itemDetails: v.itemDetails.trim(), borrower: reader.kind === 'student' ? { kind: 'student', enrolmentId: reader.enrolmentId } : { kind: 'staff', userId: reader.userId } },
      });
    } else {
      await api('POST', '/library-ill', { body: { ...common, accessionNo: v.accessionNo.trim() } });
    }
    setReader(null);
    setFound([]);
    onDone();
  };
  return (
    <Dialog open={direction !== null} title={direction === 'lending' ? 'Lend a copy to another library' : 'Borrow from another library'} onClose={onClose}>
      <form onSubmit={f.submit(save)} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Library" required>
            {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.partner} onChange={(e) => setV({ ...v, partner: e.target.value })} />}
          </Field>
          <Field label="Their reference">{(id) => <Input id={id} maxLength={100} value={v.partnerRef} onChange={(e) => setV({ ...v, partnerRef: e.target.value })} />}</Field>
        </div>
        {direction === 'lending' ? (
          <Field label="Accession no." required>
            {(id) => <Input id={id} required maxLength={30} value={v.accessionNo} onChange={(e) => setV({ ...v, accessionNo: e.target.value })} />}
          </Field>
        ) : (
          <>
            <Field label="Item" required>
              {(id) => <Input id={id} required maxLength={500} value={v.itemTitle} onChange={(e) => setV({ ...v, itemTitle: e.target.value })} />}
            </Field>
            <Field label="Author, edition or other details">
              {(id) => <Input id={id} maxLength={1000} value={v.itemDetails} onChange={(e) => setV({ ...v, itemDetails: e.target.value })} />}
            </Field>
            {reader ? (
              <p className="text-sm">
                For <span className="font-medium">{reader.name}</span> ({reader.code}){' '}
                <button type="button" className="text-brand underline" onClick={() => setReader(null)}>
                  change
                </button>
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <Field label="Reader" hint="Enrolment number, name or staff email.">
                      {(id) => <Input id={id} value={v.search} onChange={(e) => setV({ ...v, search: e.target.value })} />}
                    </Field>
                  </div>
                  <Button type="button" variant="secondary" disabled={v.search.trim().length < 2} onClick={search}>
                    Find
                  </Button>
                </div>
                {found.map((b) => (
                  <button key={`${b.enrolmentId ?? b.userId}`} type="button" className="block text-left text-sm text-brand underline" onClick={() => setReader(b)}>
                    {b.name} ({b.code}) · {b.detail}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <Field label="Note">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}

function InHandDialog({ request, onClose, onDone }: { request: Request | null; onClose: () => void; onDone: () => void }) {
  const f = useOpenReset(request?.id ?? null, () => ({ on: today(), dueBackOn: '', charges: '' }));
  const { v, setV } = f;
  const borrowing = request?.direction === 'borrowing';
  return (
    <Dialog open={request !== null} title={borrowing ? 'The item has arrived' : 'The copy has been sent'} onClose={onClose}>
      <form
        onSubmit={f.submit(async () => {
          await api('POST', `/library-ill/${request!.id}/in-hand`, { ifMatch: request!.version, body: { on: v.on, dueBackOn: v.dueBackOn, charges: v.charges ? Number(v.charges) : undefined } });
          onDone();
        })}
        className="space-y-4"
      >
        {f.error ? <Alert>{f.error}</Alert> : null}
        <div className="grid grid-cols-3 gap-3">
          <Field label={borrowing ? 'Received on' : 'Sent on'} required>
            {(id) => <Input id={id} type="date" required max={today()} value={v.on} onChange={(e) => setV({ ...v, on: e.target.value })} />}
          </Field>
          <Field label="Due back" required>
            {(id) => <Input id={id} type="date" required min={v.on} value={v.dueBackOn} onChange={(e) => setV({ ...v, dueBackOn: e.target.value })} />}
          </Field>
          <Field label="Charges (₹)">{(id) => <Input id={id} type="number" min={0} step="0.01" value={v.charges} onChange={(e) => setV({ ...v, charges: e.target.value })} />}</Field>
        </div>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}

function CancelDialog({ request, onClose, onDone }: { request: Request | null; onClose: () => void; onDone: () => void }) {
  const f = useOpenReset(request?.id ?? null, () => '');
  return (
    <Dialog open={request !== null} title="Cancel the request" onClose={onClose}>
      <form
        onSubmit={f.submit(async () => {
          await api('POST', `/library-ill/${request!.id}/cancel`, { ifMatch: request!.version, body: { reason: f.v.trim() } });
          onDone();
        })}
        className="space-y-4"
      >
        {f.error ? <Alert>{f.error}</Alert> : null}
        <Field label="Why" required>
          {(id) => <Textarea id={id} rows={3} required minLength={3} maxLength={500} value={f.v} onChange={(e) => f.setV(e.target.value)} />}
        </Field>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}
