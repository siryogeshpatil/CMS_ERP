'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CHANNEL, type Channel, type Kind, LANGUAGES, type Template, TemplateDialog } from '@/components/notify';
import { Alert, Badge, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

export default function NotificationTemplatesPage() {
  const institutions = useResource<Page<{ id: string; name: string; defaultLanguage?: string }>>('/institutions?limit=200');
  const kinds = useResource<{ data: Kind[]; placeholders: string[]; channels: Channel[] }>('/notification-kinds');
  const [picked, setPicked] = useState('');
  const insts = institutions.data?.data ?? [];
  const institutionId = picked || (insts.length === 1 ? insts[0].id : '');
  const templates = useResource<{ data: Template[] }>(institutionId ? `/notification-templates?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<{ kind: Kind; channel: Channel; current: Template | null } | null>(null);
  const channels = kinds.data?.channels ?? ['email', 'sms', 'whatsapp'];
  const collegeLanguage = insts.find((i) => i.id === institutionId)?.defaultLanguage ?? 'en';
  const [pickedLanguage, setPickedLanguage] = useState('');
  const language = pickedLanguage || collegeLanguage;
  const all = templates.data?.data ?? [];
  const written = (kind: string, channel: Channel) => all.filter((x) => x.kind === kind && x.channel === channel).map((x) => x.language);

  return (
    <div>
      <PageHeader
        title="Message templates"
        description="Everything reaches people's in-app inbox. Write a template to also send a kind of news by email, SMS or WhatsApp; with no template, nothing goes out on that channel. Write one per language: each person gets their own language if it is written, otherwise the college's usual language."
      />
      <div className="mb-4 grid max-w-2xl gap-4 md:grid-cols-2">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Language" hint={`The college's usual language is ${LANGUAGES.find((l) => l.code === collegeLanguage)?.name ?? collegeLanguage}`}>
          {(id, h) => (
            <Select id={id} aria-describedby={h} value={language} onChange={(e) => setPickedLanguage(e.target.value)}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {institutionId ? <WaitingReminders key={institutionId} institutionId={institutionId} /> : null}
      {!channels.includes('whatsapp') ? <Alert tone="info">WhatsApp is not set up on this server, so WhatsApp templates are kept but not sent.</Alert> : null}
      {!channels.includes('sms') ? <Alert tone="info">SMS is not set up on this server, so SMS templates are kept but not sent.</Alert> : null}
      {templates.error ? <Alert>{errorText(templates.error)}</Alert> : null}
      {institutionId && kinds.data && templates.data ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Templates" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-3 py-2">News</th>
                <th className="px-3 py-2">Goes to</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">SMS</th>
                <th className="px-3 py-2">WhatsApp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {kinds.data.data.map((k) => (
                <tr key={k.kind}>
                  <td className="px-3 py-2 font-medium">{k.label}</td>
                  <td className="px-3 py-2 text-muted">{k.recipients}</td>
                  {(['email', 'sms', 'whatsapp'] as const).map((c) => {
                    const cur = all.find((x) => x.kind === k.kind && x.channel === c && x.language === language) ?? null;
                    const others = written(k.kind, c).filter((l) => l !== language);
                    return (
                      <td key={c} className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          {cur ? <Badge tone={cur.active ? 'good' : 'neutral'}>{cur.active ? 'Sending' : 'Paused'}</Badge> : <span className="text-muted">Not sent</span>}
                          <button
                            type="button"
                            className="text-brand underline"
                            aria-label={`${cur ? 'Edit' : 'Write'} ${CHANNEL[c]} for ${k.label}`}
                            onClick={() => setEdit({ kind: k, channel: c, current: cur })}
                          >
                            {cur ? 'Edit' : 'Write'}
                          </button>
                        </div>
                        {others.length ? <p className="mt-1 text-xs text-muted">Also in: {others.map((l) => LANGUAGES.find((x) => x.code === l)?.name ?? l).join(', ')}</p> : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : !institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : null}
      <TemplateDialog
        open={!!edit}
        institutionId={institutionId}
        kind={edit?.kind ?? null}
        channel={edit?.channel ?? 'email'}
        language={language}
        current={edit?.current ?? null}
        placeholders={kinds.data?.placeholders ?? []}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          templates.reload();
        }}
      />
    </div>
  );
}

interface ReminderView {
  settings: { version: number; active: boolean; afterDays: number; repeatDays: number } | null;
  waiting: { leave: number; marks: number; fees: number; people: number };
}

/** Reminders to approvers about leave, marks and fee relief left waiting; off until the college turns them on. */
function WaitingReminders({ institutionId }: { institutionId: string }) {
  const r = useResource<ReminderView>(`/notification-reminders?institutionId=${institutionId}`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return null;
  return <ReminderForm institutionId={institutionId} view={r.data} reload={r.reload} />;
}

function ReminderForm({ institutionId, view, reload }: { institutionId: string; view: ReminderView; reload: () => void }) {
  const s = view.settings;
  const [version, setVersion] = useState(s?.version ?? 0);
  const [active, setActive] = useState(s?.active ?? false);
  const [after, setAfter] = useState(String(s?.afterDays ?? ''));
  const [repeat, setRepeat] = useState(String(s?.repeatDays ?? ''));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const w = view.waiting;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ version: number }>('PUT', '/notification-reminders', { body: { institutionId, active, afterDays: Number(after), repeatDays: Number(repeat) }, ifMatch: version });
      setVersion(res.version);
      setMsg({ tone: 'success', text: 'Saved' });
      reload();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await post<{ sent: number }>('/notification-reminders/run', { institutionId });
      setMsg({ tone: 'success', text: res.sent ? `Sent ${res.sent} ${res.sent === 1 ? 'reminder' : 'reminders'}.` : 'Nothing to send: everyone due a reminder this period has had one.' });
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const parts = [
    w.leave ? `${w.leave} leave ${w.leave === 1 ? 'request' : 'requests'}` : null,
    w.marks ? `${w.marks} mark ${w.marks === 1 ? 'sheet' : 'sheets'}` : null,
    w.fees ? `${w.fees} fee relief ${w.fees === 1 ? 'request' : 'requests'}` : null,
  ].filter(Boolean);
  return (
    <form onSubmit={save} aria-label="Reminders for work left waiting" className="mb-4 max-w-3xl space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="text-base font-semibold text-navy">Reminders for work left waiting</h2>
      <p className="text-muted">
        Approvers are told when leave, marks or fee relief arrive. Turn this on to remind them, in one message each, about what is still waiting after some days. Requests that go through an approval workflow follow the workflow&apos;s own escalation.
      </p>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Send reminders
      </label>
      <div className="grid max-w-md grid-cols-2 gap-3">
        <Field label="Remind after (days)" required>
          {(id) => <Input id={id} type="number" min={1} max={30} required value={after} onChange={(e) => setAfter(e.target.value)} />}
        </Field>
        <Field label="Repeat every (days)" required>
          {(id) => <Input id={id} type="number" min={1} max={30} required value={repeat} onChange={(e) => setRepeat(e.target.value)} />}
        </Field>
      </div>
      {s ? (
        <p>
          {parts.length
            ? `Waiting more than ${s.afterDays} ${s.afterDays === 1 ? 'day' : 'days'} now: ${parts.join(', ')}, for ${w.people} ${w.people === 1 ? 'person' : 'people'}.`
            : `Nothing has waited more than ${s.afterDays} ${s.afterDays === 1 ? 'day' : 'days'}.`}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Save
        </Button>
        {s?.active ? (
          <Button type="button" variant="secondary" busy={busy} onClick={run}>
            Send due reminders now
          </Button>
        ) : null}
      </div>
    </form>
  );
}
