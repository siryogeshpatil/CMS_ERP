'use client';

import { useState } from 'react';
import { errorText, useResource } from './academics';
import { FormDialog, type FormField } from './form-dialog';
import { Alert, Badge, Button } from './ui';
import { api, post } from '@/lib/api';

export interface SavedReport {
  id: string;
  version: number;
  reportKey: string;
  name: string;
  filters: Record<string, string | number>;
  dateRange: string;
  format: 'xlsx' | 'csv' | 'pdf';
  frequency: 'none' | 'daily' | 'weekly' | 'monthly';
  weekday: number | null;
  monthDay: number | null;
  sendHour: number;
  timezone: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: 'sent' | 'failed' | null;
  lastError: string | null;
  lastRows: number | null;
  recipients: { email: string; displayName: string }[];
}

interface ReceivedReport {
  id: string;
  name: string;
  reportKey: string;
  ownerName: string;
  frequency: SavedReport['frequency'];
  weekday: number | null;
  monthDay: number | null;
  sendHour: number;
  format: SavedReport['format'];
  nextRunAt: string | null;
}

export const RANGES: Record<string, string> = {
  fixed: 'The dates chosen above',
  last_7_days: 'The last 7 days, up to yesterday',
  last_30_days: 'The last 30 days, up to yesterday',
  this_month: 'This month so far',
  last_month: 'Last month',
  this_year: 'This calendar year so far',
};
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const FORMATS = { xlsx: 'Excel', csv: 'CSV', pdf: 'PDF' };
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
const when = (s: Pick<SavedReport, 'frequency' | 'sendHour' | 'weekday' | 'monthDay'>) =>
  s.frequency === 'daily'
    ? `Every day at ${hour(s.sendHour)}`
    : s.frequency === 'weekly'
      ? `Every ${DAYS[(s.weekday ?? 1) - 1]} at ${hour(s.sendHour)}`
      : s.frequency === 'monthly'
        ? `On day ${s.monthDay} of every month at ${hour(s.sendHour)}`
        : 'Not scheduled';
const stamp = (t: string) => new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function fields(hasDate: boolean, includeName: boolean): FormField[] {
  return [
    ...(includeName ? [{ name: 'name', label: 'Name', required: true }] : []),
    ...(hasDate ? [{ name: 'dateRange', label: 'Dates', type: 'select' as const, required: true, options: Object.entries(RANGES).map(([value, label]) => ({ value, label })) }] : []),
    { name: 'format', label: 'File', type: 'select', required: true, options: Object.entries(FORMATS).map(([value, label]) => ({ value, label })) },
    {
      name: 'frequency', label: 'Email it to me', type: 'select', required: true,
      options: [
        { value: 'none', label: 'No, just save it' },
        { value: 'daily', label: 'Every day' },
        { value: 'weekly', label: 'Every week' },
        { value: 'monthly', label: 'Every month' },
      ],
    },
    { name: 'weekday', label: 'Day of the week', type: 'select', required: true, options: DAYS.map((d, i) => ({ value: String(i + 1), label: d })), when: (v) => v.frequency === 'weekly' },
    { name: 'monthDay', label: 'Day of the month', type: 'number', required: true, hint: '1 to 28', when: (v) => v.frequency === 'monthly' },
    {
      name: 'sendHour', label: 'At', type: 'select', required: true, options: Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hour(h) })),
      hint: 'India time', when: (v) => v.frequency !== 'none',
    },
    {
      name: 'recipients', label: 'Also send it to', type: 'textarea', when: (v) => v.frequency !== 'none',
      hint: 'Colleagues’ email addresses, one per line, up to 20. Each gets it run with their own access, and must be allowed to run this report.',
    },
  ];
}
const body = (v: Record<string, string>, hasDate: boolean) => ({
  dateRange: hasDate ? v.dateRange : 'fixed',
  format: v.format,
  frequency: v.frequency,
  weekday: v.frequency === 'weekly' ? Number(v.weekday) : null,
  monthDay: v.frequency === 'monthly' ? Number(v.monthDay) : null,
  sendHour: Number(v.sendHour || 7),
  recipients: v.frequency === 'none' ? [] : (v.recipients ?? '').split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean),
});

/** Saves the report on screen, with its filters, and optionally a schedule. */
export function SaveReportDialog({
  open, reportKey, title, hasDate, filters, onClose, onDone,
}: {
  open: boolean; reportKey: string; title: string; hasDate: boolean; filters: Record<string, string>; onClose: () => void; onDone: () => void;
}) {
  return (
    <FormDialog
      open={open}
      title={`Save ${title}`}
      intro={<p className="text-sm text-muted">Saved with the filters you chose. A scheduled report is emailed to you, and to any colleagues you add; each copy holds only what that person can see when it runs.</p>}
      fields={fields(hasDate, true)}
      initial={{ name: title, dateRange: 'fixed', format: 'xlsx', frequency: 'none', sendHour: '7', weekday: '1', monthDay: '1' }}
      submit={(v) => {
        const b = body(v, hasDate);
        const f: Record<string, string | number> = { ...filters };
        if (b.dateRange !== 'fixed') {
          delete f.from;
          delete f.to;
        }
        if (f.period) f.period = Number(f.period);
        return post('/saved-reports', { reportKey, name: v.name.trim(), filters: f, ...b });
      }}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/** The user's saved reports: open, download, send now, change the schedule, delete. */
export function SavedReports({
  version, titles, hasDate, onOpen,
}: {
  version: number; titles: Record<string, string>; hasDate: (key: string) => boolean; onOpen: (s: SavedReport) => void;
}) {
  const list = useResource<{ data: SavedReport[] }>(`/saved-reports?v=${version}`);
  const [editing, setEditing] = useState<SavedReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = list.data?.data ?? [];
  if (!items.length) return null;

  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="My saved reports" className="mb-6 rounded-lg border border-line bg-white">
      <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">My saved reports</h2>
      {notice ? <div className="px-4 pt-3"><Alert tone="success">{notice}</Alert></div> : null}
      {error ? <div className="px-4 pt-3"><Alert>{error}</Alert></div> : null}
      <ul className="divide-y divide-line">
        {items.map((s) => (
          <li key={s.id} aria-label={s.name} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div>
              <p className="font-medium">
                {s.name} <span className="font-normal text-muted">· {titles[s.reportKey] ?? s.reportKey}</span>
              </p>
              <p className="text-muted">
                {s.dateRange !== 'fixed' ? `${RANGES[s.dateRange]} · ` : ''}
                {FORMATS[s.format]} · {when(s)}
                {s.nextRunAt ? ` · next ${stamp(s.nextRunAt)}` : ''}
              </p>
              {s.recipients?.length && s.frequency !== 'none' ? <p className="text-muted">Also to {s.recipients.map((r) => r.displayName).join(', ')}</p> : null}
              {s.lastRunAt ? (
                <p className={s.lastStatus === 'failed' ? 'text-danger' : 'text-muted'}>
                  Last sent {stamp(s.lastRunAt)}: {s.lastStatus === 'sent' ? `${s.lastRows ?? 0} rows${s.lastError ? `. ${s.lastError}` : ''}` : `not sent, ${s.lastError}`}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {s.frequency !== 'none' ? <Badge tone="good">Scheduled</Badge> : null}
              <Button variant="secondary" onClick={() => onOpen(s)}>Open</Button>
              <a className="rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-navy hover:bg-surface" href={`/api/v1/saved-reports/${s.id}/run?format=${s.format}`} download>
                Download
              </a>
              <Button variant="secondary" busy={busy === `s:${s.id}`} onClick={() => void act(`s:${s.id}`, () => post(`/saved-reports/${s.id}/send`), `${s.name} is on its way to your email.`)}>
                Email me now
              </Button>
              <Button variant="secondary" onClick={() => setEditing(s)}>Schedule</Button>
              <Button variant="ghost" aria-label={`Delete ${s.name}`} busy={busy === `d:${s.id}`} onClick={() => void act(`d:${s.id}`, () => api('DELETE', `/saved-reports/${s.id}`, { ifMatch: s.version }), `${s.name} is deleted.`)}>
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <FormDialog
          open
          title={`Schedule ${editing.name}`}
          fields={fields(hasDate(editing.reportKey), false)}
          initial={{
            dateRange: editing.dateRange, format: editing.format, frequency: editing.frequency, sendHour: String(editing.sendHour),
            weekday: String(editing.weekday ?? 1), monthDay: String(editing.monthDay ?? 1),
            recipients: (editing.recipients ?? []).map((r) => r.email).join('\n'),
          }}
          submit={(v) => {
            const b = body(v, hasDate(editing.reportKey));
            const f = { ...editing.filters };
            if (b.dateRange !== 'fixed') {
              delete f.from;
              delete f.to;
            }
            return api('PATCH', `/saved-reports/${editing.id}`, { body: { ...b, filters: f }, ifMatch: editing.version });
          }}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** Saved reports colleagues have sent to the user, each of which they can stop. */
export function ReceivedReports({ titles }: { titles: Record<string, string> }) {
  const list = useResource<{ data: ReceivedReport[] }>('/saved-reports/received');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = list.data?.data ?? [];
  if (!items.length && !notice) return null;

  const leave = async (r: ReceivedReport) => {
    setBusy(r.id);
    setError(null);
    setNotice(null);
    try {
      await post(`/saved-reports/${r.id}/leave`);
      setNotice(`You will no longer get ${r.name}.`);
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Sent to you" className="mb-6 rounded-lg border border-line bg-white">
      <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Sent to you</h2>
      {notice ? <div className="px-4 pt-3"><Alert tone="success">{notice}</Alert></div> : null}
      {error ? <div className="px-4 pt-3"><Alert>{error}</Alert></div> : null}
      <ul className="divide-y divide-line">
        {items.map((r) => (
          <li key={r.id} aria-label={r.name} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div>
              <p className="font-medium">
                {r.name} <span className="font-normal text-muted">· {titles[r.reportKey] ?? r.reportKey}</span>
              </p>
              <p className="text-muted">
                From {r.ownerName} · {FORMATS[r.format]} · {when(r)}
                {r.nextRunAt ? ` · next ${stamp(r.nextRunAt)}` : ''}
              </p>
            </div>
            <Button variant="secondary" busy={busy === r.id} onClick={() => void leave(r)}>
              Stop sending to me
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
