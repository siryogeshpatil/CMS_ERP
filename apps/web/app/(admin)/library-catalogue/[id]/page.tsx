'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { CopyBadge, MATERIAL } from '@/components/library';
import { TitleDialog, type TitleRow } from '@/components/library-title';
import { LabelsDialog } from '@/components/library-labels';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Copy {
  id: string;
  version: number;
  accessionNo: string;
  status: string;
  shelf: string | null;
  price: number | null;
  note: string | null;
  acquiredOn: string | null;
  borrowerName: string | null;
  dueOn: string | null;
  heldFor: string | null;
  holdUntil: string | null;
}
interface QueueEntry {
  id: string;
  borrowerName: string;
  borrowerKind: string;
  status: string;
  position: number | null;
  holdUntil: string | null;
}
type Title = TitleRow & { copies: Copy[]; queue: QueueEntry[] };

export default function LibraryTitlePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<Title>(`/library-titles/${id}`);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [labels, setLabels] = useState(false);
  const [statusOf, setStatusOf] = useState<Copy | null>(null);
  const t = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!t) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('lib.catalogue.manage');
  return (
    <div className="space-y-6">
      <PageHeader
        title={t.title}
        description={[t.subtitle, t.authors.join(', ')].filter(Boolean).join(' · ')}
        actions={
          manage ? (
            <div className="flex gap-2">
              {!t.digital ? <Button onClick={() => setAdding(true)}>Add copies</Button> : null}
              {!t.digital && t.copies.length ? (
                <Button variant="secondary" onClick={() => setLabels(true)}>
                  Print labels
                </Button>
              ) : null}
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            </div>
          ) : null
        }
      />
      <dl className="grid max-w-3xl grid-cols-2 gap-x-6 gap-y-2 rounded-lg border border-line bg-white p-4 text-sm sm:grid-cols-4">
        {[
          ['Type', MATERIAL[t.material]],
          ['Publisher', t.publisher],
          ['Edition', t.edition],
          ['Year', t.year],
          ['ISBN', t.isbn],
          ['ISSN', t.issn],
          ['Call number', t.callNumber],
          ['Language', t.language],
          ['Subjects', t.subjects.join(', ')],
        ]
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k as string}>
              <dt className="text-muted">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {!t.active ? <Alert tone="warning">This title is withdrawn: it is not lent and students do not see it.</Alert> : null}
      {t.digital ? (
        <section className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-1 font-semibold text-navy">Online access</h2>
          <a href={t.url ?? '#'} target="_blank" rel="noopener noreferrer" className="text-brand underline">
            {t.url}
          </a>
          {t.accessNote ? <p className="text-muted">{t.accessNote}</p> : null}
        </section>
      ) : (
        <section aria-label="Copies" className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Accession no.</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Shelf</th>
                <th className="px-4 py-2">Price</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {!t.copies.length ? (
                <tr>
                  <td colSpan={5} className="px-4 py-3 text-muted">
                    No copies yet.
                  </td>
                </tr>
              ) : (
                t.copies.map((c) => (
                  <tr key={c.id} aria-label={c.accessionNo}>
                    <td className="px-4 py-2 font-medium">{c.accessionNo}</td>
                    <td className="px-4 py-2">
                      <CopyBadge status={c.status} />
                      {c.borrowerName ? <p className="text-muted">{`${c.borrowerName}, due ${c.dueOn}`}</p> : null}
                      {c.heldFor ? <p className="text-muted">{`For ${c.heldFor} until ${c.holdUntil}`}</p> : null}
                      {c.note ? <p className="text-muted">{c.note}</p> : null}
                    </td>
                    <td className="px-4 py-2">{c.shelf ?? '—'}</td>
                    <td className="px-4 py-2">{c.price === null ? '—' : rupees(c.price)}</td>
                    <td className="px-4 py-2 text-right">
                      {manage && !['on_loan', 'on_hold', 'inter_library'].includes(c.status) ? (
                        <Button variant="secondary" onClick={() => setStatusOf(c)}>
                          Change status
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      )}
      {t.queue.length ? (
        <section aria-label="Reservation queue" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Reservation queue</h2>
          <ol className="list-inside list-decimal">
            {t.queue.map((q) => (
              <li key={q.id}>
                {q.borrowerName} ({q.borrowerKind}) {q.status === 'ready' ? <Badge tone="good">{`Ready until ${q.holdUntil}`}</Badge> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <TitleDialog open={editing} existing={t} onClose={() => setEditing(false)} onSaved={r.reload} />
      <LabelsDialog open={labels} onClose={() => setLabels(false)} institutionId={t.institutionId} titleId={t.id} />
      <AddCopies open={adding} titleId={t.id} onClose={() => setAdding(false)} onDone={r.reload} />
      <CopyStatus copy={statusOf} onClose={() => setStatusOf(null)} onDone={r.reload} />
    </div>
  );
}

function AddCopies({ open, titleId, onClose, onDone }: { open: boolean; titleId: string; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ count: '1', accessionNo: '', shelf: '', price: '', acquiredOn: '', source: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/library-titles/${titleId}/copies`, {
        count: v.accessionNo ? 1 : Number(v.count), accessionNo: v.accessionNo.trim() || undefined, shelf: v.shelf.trim() || null,
        price: v.price ? Number(v.price) : null, acquiredOn: v.acquiredOn || null, source: v.source.trim() || null,
      });
      setV({ count: '1', accessionNo: '', shelf: '', price: '', acquiredOn: '', source: '' });
      onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Add copies" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Accession no." hint="Leave empty to number them automatically">
            {(id) => <Input id={id} maxLength={30} value={v.accessionNo} onChange={(e) => setV({ ...v, accessionNo: e.target.value })} />}
          </Field>
          <Field label="How many">
            {(id) => <Input id={id} type="number" min={1} max={50} disabled={!!v.accessionNo} value={v.accessionNo ? '1' : v.count} onChange={(e) => setV({ ...v, count: e.target.value })} />}
          </Field>
          <Field label="Shelf">
            {(id) => <Input id={id} maxLength={50} value={v.shelf} onChange={(e) => setV({ ...v, shelf: e.target.value })} />}
          </Field>
          <Field label="Price (₹)" hint="Charged if lost">
            {(id) => <Input id={id} type="number" min="0" step="0.01" value={v.price} onChange={(e) => setV({ ...v, price: e.target.value })} />}
          </Field>
          <Field label="Acquired on">
            {(id) => <Input id={id} type="date" value={v.acquiredOn} onChange={(e) => setV({ ...v, acquiredOn: e.target.value })} />}
          </Field>
          <Field label="Source" hint="Purchase, donation…">
            {(id) => <Input id={id} maxLength={100} value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })} />}
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function CopyStatus({ copy, onClose, onDone }: { copy: Copy | null; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState('withdrawn');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!copy) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/library-copies/${copy.id}/status`, { body: { status, note: note || undefined }, ifMatch: copy.version });
      setNote('');
      onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!copy} title={`Copy ${copy?.accessionNo ?? ''}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="New status" required>
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="available">Back on the shelf</option>
              <option value="damaged">Damaged</option>
              <option value="lost">Missing (stock-taking)</option>
              <option value="withdrawn">Withdrawn</option>
            </Select>
          )}
        </Field>
        <Field label="Note">
          {(id) => <Input id={id} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <p className="text-sm text-muted">A copy back on the shelf goes to the first reader waiting for this title, if any.</p>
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
