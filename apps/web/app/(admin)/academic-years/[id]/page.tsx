'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { StatusBadge } from '@/components/resource';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Year {
  id: string;
  version: number;
  institutionId: string;
  label: string;
  startDate: string;
  endDate: string;
  status: string;
}
interface Term {
  id: string;
  version: number;
  programmeVersionId: string | null;
  periodSeq: number | null;
  label: string;
  startDate: string;
  endDate: string;
  status: string;
}
interface CalEvent {
  id: string;
  version: number;
  programmeVersionId: string | null;
  eventType: string;
  title: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  status: string;
}
interface VersionOption {
  id: string;
  label: string;
  periodCount: number;
}

const eventTypes = [
  { value: 'teaching', label: 'Teaching' },
  { value: 'holiday', label: 'Holiday' },
  { value: 'vacation', label: 'Vacation' },
  { value: 'exam_window', label: 'Exam window' },
  { value: 'ia_window', label: 'Internal assessment window' },
  { value: 'registration', label: 'Registration' },
  { value: 'result_date', label: 'Result date' },
  { value: 'other', label: 'Other' },
];
const eventLabel = new Map(eventTypes.map((t) => [t.value, t.label]));
const termTone = (s: string) => (s === 'active' ? 'good' : s === 'closed' ? 'bad' : 'neutral');
const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const span = (a: string, b: string) => (a === b ? fmt(a) : `${fmt(a)} – ${fmt(b)}`);

/** One academic year: its terms (optionally per programme period) and its calendar of events. */
export default function AcademicYearPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const year = useResource<Year>(`/academic-years/${id}`);
  const terms = useResource<Page<Term>>(`/academic-terms?academicYearId=${id}&limit=200`);
  const events = useResource<Page<CalEvent>>(`/calendar-events?academicYearId=${id}&limit=200`);
  const [versions, setVersions] = useState<VersionOption[]>([]);
  const [dialog, setDialog] = useState<'term' | 'event' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const institutionId = year.data?.institutionId;
  const canViewProgrammes = can('acad.programme.view');

  // Programme versions of this institution, to scope a term or event to one programme. Optional:
  // a user who cannot view programmes still sees the whole calendar.
  useEffect(() => {
    if (!institutionId || !canViewProgrammes) return;
    Promise.all([
      get<Page<{ id: string; code: string }>>(`/programmes?institutionId=${institutionId}&limit=200`),
      get<Page<{ id: string; programmeId: string; versionLabel: string; periodCount: number; status: string }>>(`/programme-versions?limit=200`),
    ])
      .then(([p, v]) => {
        const code = new Map(p.data.map((x) => [x.id, x.code]));
        setVersions(
          v.data
            .filter((x) => code.has(x.programmeId) && x.status !== 'retired')
            .map((x) => ({ id: x.id, label: `${code.get(x.programmeId)} ${x.versionLabel}`, periodCount: x.periodCount })),
        );
      })
      .catch(() => setVersions([]));
  }, [institutionId, canViewProgrammes]);

  const err = year.error ?? terms.error ?? events.error;
  if (err) return <Alert>{err.status === 404 ? 'This academic year does not exist or is outside your access.' : errorText(err)}</Alert>;
  if (!year.data || !terms.data || !events.data) return <p className="text-sm text-muted">Loading…</p>;
  const y = year.data;
  const canEdit = can('acad.calendar.manage');
  const versionLabel = new Map(versions.map((v) => [v.id, v.label]));
  const scope = (pv: string | null, seq?: number | null) =>
    pv ? `${versionLabel.get(pv) ?? 'One programme'}${seq ? ` · period ${seq}` : ''}` : 'Whole institution';
  const sortedEvents = [...events.data.data].sort((a, b) => a.startDate.localeCompare(b.startDate));

  const cancelEvent = async (ev: CalEvent) => {
    setError(null);
    try {
      await api('PATCH', `/calendar-events/${ev.id}`, { ifMatch: ev.version, body: { status: 'inactive' } });
      events.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/academic-years" className="text-brand hover:underline">
          Academic years
        </Link>
      </p>
      <PageHeader
        title={`Academic year ${y.label}`}
        description={span(y.startDate, y.endDate)}
        actions={<StatusBadge value={y.status} />}
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}

      <section aria-label="Terms" className="mb-6 rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold text-navy">Terms</h2>
          {canEdit ? <Button variant="secondary" onClick={() => setDialog('term')}>Add term</Button> : null}
        </div>
        {terms.data.data.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">No terms yet.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {terms.data.data.map((t) => (
                <tr key={t.id} className="border-t border-line first:border-0">
                  <td className="px-4 py-2 font-medium">{t.label}</td>
                  <td className="px-4 py-2">{span(t.startDate, t.endDate)}</td>
                  <td className="px-4 py-2 text-muted">{scope(t.programmeVersionId, t.periodSeq)}</td>
                  <td className="w-28 px-4 py-2">
                    <Badge tone={termTone(t.status)}>{t.status.charAt(0).toUpperCase() + t.status.slice(1)}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="Calendar" className="rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold text-navy">Calendar</h2>
          {canEdit ? <Button variant="secondary" onClick={() => setDialog('event')}>Add event</Button> : null}
        </div>
        {sortedEvents.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">No events yet.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {sortedEvents.map((ev) => (
                <tr key={ev.id} className={`border-t border-line first:border-0 ${ev.status !== 'active' ? 'text-muted line-through' : ''}`}>
                  <td className="w-56 px-4 py-2">{span(ev.startDate, ev.endDate)}</td>
                  <td className="px-4 py-2 font-medium">{ev.title}</td>
                  <td className="px-4 py-2">{eventLabel.get(ev.eventType) ?? ev.eventType}</td>
                  <td className="px-4 py-2 text-muted">{scope(ev.programmeVersionId)}</td>
                  <td className="w-24 px-4 py-2 text-right">
                    {canEdit && ev.status === 'active' ? (
                      <Button variant="ghost" aria-label={`Cancel ${ev.title}`} onClick={() => void cancelEvent(ev)}>
                        Cancel
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <CalendarDialog
        kind={dialog}
        year={y}
        versions={versions}
        onClose={() => setDialog(null)}
        onSaved={() => {
          const k = dialog;
          setDialog(null);
          if (k === 'term') terms.reload();
          else events.reload();
        }}
      />
    </div>
  );
}

function CalendarDialog({
  kind,
  year,
  versions,
  onClose,
  onSaved,
}: {
  kind: 'term' | 'event' | null;
  year: Year;
  versions: VersionOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const blank = { label: '', eventType: 'holiday', startDate: '', endDate: '', programmeVersionId: '', periodSeq: '', notes: '' };
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<typeof kind>(null);
  if (kind !== last) {
    setLast(kind);
    setForm(blank);
    setError(null);
  }
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });
  const pv = versions.find((v) => v.id === form.programmeVersionId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const scoped = form.programmeVersionId ? { programmeVersionId: form.programmeVersionId } : {};
    try {
      if (kind === 'term') {
        await post('/academic-terms', {
          academicYearId: year.id,
          label: form.label,
          startDate: form.startDate,
          endDate: form.endDate,
          ...scoped,
          ...(form.programmeVersionId ? { periodSeq: Number(form.periodSeq) } : {}),
        });
      } else {
        await post('/calendar-events', {
          academicYearId: year.id,
          eventType: form.eventType,
          title: form.label,
          startDate: form.startDate,
          endDate: form.endDate || form.startDate,
          ...scoped,
          ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={kind !== null} title={kind === 'term' ? 'Add a term' : 'Add an event'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {kind === 'event' ? (
          <Field label="Type" required>
            {(fid) => (
              <Select id={fid} value={form.eventType} onChange={set('eventType')}>
                {eventTypes.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={kind === 'term' ? 'Name' : 'Title'} required hint={kind === 'term' ? 'e.g. Odd semester, Semester 1' : undefined}>
          {(fid) => <Input id={fid} required value={form.label} onChange={set('label')} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start date" required>
            {(fid) => <Input id={fid} type="date" required min={year.startDate} max={year.endDate} value={form.startDate} onChange={set('startDate')} />}
          </Field>
          <Field label="End date" required={kind === 'term'} hint={kind === 'event' ? 'Leave empty for one day' : undefined}>
            {(fid) => (
              <Input id={fid} type="date" required={kind === 'term'} min={form.startDate || year.startDate} max={year.endDate} value={form.endDate} onChange={set('endDate')} />
            )}
          </Field>
        </div>
        <Field label="Programme" hint="Leave empty if it applies to the whole institution">
          {(fid) => (
            <Select id={fid} value={form.programmeVersionId} onChange={set('programmeVersionId')}>
              <option value="">Whole institution</option>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {kind === 'term' && pv ? (
          <Field label="Period" required>
            {(fid) => (
              <Select id={fid} required value={form.periodSeq} onChange={set('periodSeq')}>
                <option value="">Select…</option>
                {Array.from({ length: pv.periodCount }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {kind === 'event' ? (
          <Field label="Notes">
            {(fid) => <Textarea id={fid} rows={2} value={form.notes} onChange={set('notes')} maxLength={1000} />}
          </Field>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
