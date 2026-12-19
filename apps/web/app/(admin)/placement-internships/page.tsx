'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { useInstitutionChoice } from '@/components/library';
import { INTERNSHIP_STATUS, StatusBadge } from '@/components/placements';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Internship {
  id: string;
  version: number;
  enrolmentNo: string;
  studentName: string;
  batchCode: string;
  offerId: string | null;
  organisation: string;
  role: string;
  startDate: string;
  endDate: string;
  stipend: number;
  mentorName: string | null;
  status: string;
  outcomeNote: string | null;
}

export default function PlacementInternshipsPage() {
  const { can } = useSession();
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState<Internship | null>(null);
  const list = useResource<{ data: Internship[] }>(`/placement-internships${query({ status: status || undefined })}`);
  return (
    <div>
      <PageHeader
        title="Internships"
        description="Internships students are doing or have done. Accepting an internship offer adds it here; ones found by students themselves can be added by hand."
        actions={can('plc.selection.manage') ? <Button onClick={() => setAdding(true)}>Add internship</Button> : null}
      />
      <div className="mb-4 max-w-xs">
        <Field label="Show">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(INTERNSHIP_STATUS).map(([k, [, label]]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No internships to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Student</th>
                <th className="px-4 py-2">Internship</th>
                <th className="px-4 py-2">Dates</th>
                <th className="px-4 py-2">Stipend</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((i) => (
                <tr key={i.id} aria-label={`${i.studentName} ${i.organisation}`}>
                  <td className="px-4 py-2">
                    <p className="font-medium">{i.studentName}</p>
                    <p className="text-muted">
                      {i.enrolmentNo} · {i.batchCode}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {i.role}
                    <p className="text-muted">
                      {i.organisation}
                      {i.mentorName ? ` · mentor ${i.mentorName}` : ''}
                      {i.offerId ? ' · through a campus drive' : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {i.startDate} to {i.endDate}
                  </td>
                  <td className="px-4 py-2">{i.stipend ? `${rupees(i.stipend)} a month` : 'Unpaid'}</td>
                  <td className="px-4 py-2">
                    <StatusBadge map={INTERNSHIP_STATUS} status={i.status} />
                    {i.outcomeNote ? <p className="text-muted">{i.outcomeNote}</p> : null}
                    {i.status === 'ongoing' && can('plc.selection.manage') ? (
                      <div className="mt-1">
                        <Button variant="secondary" onClick={() => setClosing(i)}>
                          Record outcome
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddDialog open={adding} onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />
      <OutcomeDialog internship={closing} onClose={() => setClosing(null)} onDone={() => { setClosing(null); list.reload(); }} />
    </div>
  );
}

function AddDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { institutionId, picker } = useInstitutionChoice();
  const blank = { enrolmentNo: '', organisation: '', role: '', startDate: '', endDate: '', stipend: '0', mentorName: '' };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(blank);
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/placement-internships', {
        institutionId, enrolmentNo: v.enrolmentNo.trim(), organisation: v.organisation.trim(), role: v.role.trim(), startDate: v.startDate, endDate: v.endDate,
        stipend: Number(v.stipend || 0), mentorName: v.mentorName.trim() || null,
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
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title="Add internship" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {picker}
        {input('enrolmentNo', 'Enrolment no.', { required: true, minLength: 2, maxLength: 40 })}
        <div className="grid grid-cols-2 gap-3">
          {input('organisation', 'Organisation', { required: true, minLength: 2, maxLength: 200 })}
          {input('role', 'Role', { required: true, minLength: 2, maxLength: 200 })}
          {input('startDate', 'Starts on', { type: 'date', required: true })}
          {input('endDate', 'Ends on', { type: 'date', required: true })}
          {input('stipend', 'Stipend (₹ a month)', { type: 'number', min: 0, step: '0.01' })}
          {input('mentorName', 'Mentor', { maxLength: 120 })}
        </div>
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

function OutcomeDialog({ internship, onClose, onDone }: { internship: Internship | null; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState('completed');
  const [note, setNote] = useState('');
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if ((internship?.id ?? null) !== last) {
    setLast(internship?.id ?? null);
    setStatus('completed');
    setNote('');
    setError(null);
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!internship) return;
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/placement-internships/${internship.id}`, { body: { status, outcomeNote: note.trim() || null }, ifMatch: internship.version });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!internship} title={`Outcome for ${internship?.studentName ?? ''}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Outcome">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="completed">Completed</option>
              <option value="dropped">Dropped</option>
            </Select>
          )}
        </Field>
        <Field label="Note" hint="For example, certificate received or the reason it was dropped">
          {(id) => <Textarea id={id} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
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
