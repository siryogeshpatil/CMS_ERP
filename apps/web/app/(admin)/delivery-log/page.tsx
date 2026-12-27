'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CHANNEL, type Channel, languageName } from '@/components/notify';
import { Alert, Badge, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, post, query } from '@/lib/api';

interface Delivery {
  id: string;
  kindLabel: string | null;
  kind: string;
  channel: Channel;
  language: string | null;
  status: 'queued' | 'sent' | 'failed' | 'skipped';
  skipReason: string | null;
  to: string;
  recipient: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
}
type Log = Page<Delivery> & { lastSevenDays: Record<string, number>; canManage: boolean };

const STATUS = { queued: 'Queued', sent: 'Sent', failed: 'Failed', skipped: 'Skipped' } as const;
const TONE = { queued: 'warn', sent: 'good', failed: 'bad', skipped: 'neutral' } as const;
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');

export default function DeliveryLogPage() {
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const insts = institutions.data?.data ?? [];
  const [f, setF] = useState({ institutionId: '', status: '', channel: '', from: '', to: '' });
  const institutionId = f.institutionId || (insts.length === 1 ? insts[0].id : '');
  const [cursor, setCursor] = useState<string | null>(null);
  const log = useResource<Log>(
    institutionId ? `/notification-deliveries${query({ institutionId, status: f.status, channel: f.channel, from: f.from, to: f.to, cursor, limit: 50 })}` : null,
  );
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => {
    setF({ ...f, ...patch });
    setCursor(null);
  };

  const sendNow = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await post<{ sent: number; failed: number }>('/notification-deliveries/send-now');
      setMsg({ tone: 'success', text: `Sent ${r.sent}${r.failed ? `; ${r.failed} could not be sent and will be tried again` : ''}.` });
      log.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const retry = async (id: string) => {
    setMsg(null);
    try {
      await post(`/notification-deliveries/${id}/retry`);
      setMsg({ tone: 'success', text: 'Queued to be sent again.' });
      log.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    }
  };

  const d = log.data;
  return (
    <div>
      <PageHeader
        title="Message log"
        description="Every email, SMS and WhatsApp message queued, sent, failed or skipped, with the reason. Addresses are masked and message text is not kept."
        actions={
          d?.canManage ? (
            <Button onClick={sendNow} busy={busy}>
              Send queued now
            </Button>
          ) : null
        }
      />
      <div className="mb-4 grid gap-4 md:grid-cols-5">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => set({ institutionId: e.target.value })}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Status">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="">All</option>
              {Object.entries(STATUS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Channel">
          {(id) => (
            <Select id={id} value={f.channel} onChange={(e) => set({ channel: e.target.value })}>
              <option value="">All</option>
              <option value="email">Email</option>
              <option value="sms">SMS</option>
              <option value="whatsapp">WhatsApp</option>
            </Select>
          )}
        </Field>
        <Field label="From">{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} />}</Field>
        <Field label="To">{(id) => <Input id={id} type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} />}</Field>
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {log.error ? <Alert>{errorText(log.error)}</Alert> : null}
      {!institutionId ? <p className="text-sm text-muted">Choose an institution.</p> : null}
      {d ? (
        <>
          <p className="mb-2 text-sm text-muted" aria-label="Last seven days">
            Last 7 days: {(['sent', 'queued', 'failed', 'skipped'] as const).map((s) => `${d.lastSevenDays[s] ?? 0} ${STATUS[s].toLowerCase()}`).join(', ')}.
          </p>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Deliveries" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['When', 'News', 'Channel', 'To', 'Status', 'Tries', ''].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.data.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2 whitespace-nowrap">{when(r.sentAt ?? r.createdAt)}</td>
                    <td className="px-3 py-2">{r.kindLabel ?? r.kind}</td>
                    <td className="px-3 py-2">
                      {CHANNEL[r.channel]}
                      {r.language ? <span className="block text-xs text-muted">{languageName(r.language)}</span> : null}
                    </td>
                    <td className="px-3 py-2">
                      {r.recipient}
                      <span className="block text-xs text-muted">{r.to}</span>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={TONE[r.status]}>{STATUS[r.status]}</Badge>
                      {r.skipReason ? <span className="block text-xs text-muted">{r.skipReason}</span> : null}
                      {r.lastError && r.status !== 'sent' ? <span className="block text-xs text-red-700">{r.lastError}</span> : null}
                      {r.status === 'queued' && r.attempts > 0 && r.nextAttemptAt ? (
                        <span className="block text-xs text-muted">Next try {when(r.nextAttemptAt)}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{r.attempts}</td>
                    <td className="px-3 py-2">
                      {r.status === 'failed' && d.canManage && !r.kind.startsWith('account.') ? (
                        <button type="button" className="text-brand underline" onClick={() => void retry(r.id)}>
                          Send again
                        </button>
                      ) : r.status === 'failed' && r.kind.startsWith('account.') ? (
                        <span className="text-xs text-muted">Send a new invite or reset link</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!d.data.length ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-4 text-muted">
                      Nothing yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {d.nextCursor ? (
            <button type="button" className="mt-3 text-sm text-brand underline" onClick={() => setCursor(d.nextCursor)}>
              Older
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
