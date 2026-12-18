'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, useResource, VersionBadge } from '@/components/academics';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Regulation {
  id: string;
  groupId: string;
  code: string;
  name: string;
  description: string | null;
}

interface Rules {
  structure: { allowed: string[] };
  gradeScale: { bands: { min: number; grade: string; points: number }[]; special: string[] };
  passing: { perHead: Record<string, number>; aggregate: number };
  gpa: { method: string; cgpa: string };
  attendance: { minimumPercent: number; condonationPercent: number; basis: string };
  grace: { maxPerSubject: number; maxPerPeriod: number; onlyToPass: boolean };
  progression: { atkt: { maxBacklogs: number; mustClearBeforePeriod: number | null } | null };
  revaluation: { windowDays: number; rule: string };
  improvement: { rule: string; maxAttempts: number };
  completion: { minCredits: number; maxDurationFactor: number };
  [k: string]: unknown;
}

interface RegVersion {
  id: string;
  version: number;
  versionNo: number;
  effectiveFrom: string;
  status: 'draft' | 'published' | 'retired';
  rules: Rules;
  ordinanceRef: string | null;
  notes: string | null;
  publishedAt: string | null;
}

const words = (s: string) => s.replaceAll('_', ' ');

export default function RegulationPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const reg = useResource<Regulation>(`/regulations/${id}`);
  const versions = useResource<Page<RegVersion>>(`/regulation-versions?regulationId=${id}&limit=100`);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const list = versions.data?.data ?? [];
  useEffect(() => {
    if (!selected && list.length) setSelected(list[list.length - 1].id);
  }, [list, selected]);

  if (reg.error) return <Alert>{reg.error.status === 404 ? 'This regulation does not exist or is outside your access.' : errorText(reg.error)}</Alert>;
  if (!reg.data) return <p className="text-sm text-muted">Loading…</p>;

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/regulations" className="text-brand hover:underline">
          Regulations
        </Link>
      </p>
      <PageHeader
        title={`${reg.data.name}`}
        description={`${reg.data.code}${reg.data.description ? ` · ${reg.data.description}` : ''}`}
        actions={can('acad.regulation.manage') ? <Button onClick={() => setCreating(true)}>New version</Button> : undefined}
      />
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <section aria-label="Versions" className="rounded-lg border border-line bg-white">
          <h2 className="border-b border-line px-4 py-3 text-sm font-semibold text-navy">Versions</h2>
          {list.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">No versions yet.</p>
          ) : (
            <ul>
              {list.map((v) => (
                <li key={v.id}>
                  <button
                    onClick={() => setSelected(v.id)}
                    aria-current={selected === v.id}
                    className="flex w-full items-center justify-between gap-2 border-b border-line px-4 py-3 text-left text-sm last:border-0 hover:bg-surface aria-[current=true]:bg-brand/5"
                  >
                    <span>
                      <span className="font-medium">Version {v.versionNo}</span>
                      <span className="block text-xs text-muted">from {v.effectiveFrom}</span>
                    </span>
                    <VersionBadge status={v.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {selected ? <VersionPanel key={selected} id={selected} onChanged={versions.reload} /> : null}
      </div>
      <NewVersionDialog
        open={creating}
        regulationId={id}
        versions={list}
        onClose={() => setCreating(false)}
        onCreated={(v) => {
          setCreating(false);
          versions.reload();
          setSelected(v);
        }}
      />
    </div>
  );
}

function NewVersionDialog({
  open,
  regulationId,
  versions,
  onClose,
  onCreated,
}: {
  open: boolean;
  regulationId: string;
  versions: RegVersion[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setCopyFrom(versions.length ? versions[versions.length - 1].id : '');
  }, [open, versions]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const v = await post<RegVersion>('/regulation-versions', { regulationId, effectiveFrom, copyFromVersionId: copyFrom || undefined });
      onCreated(v.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New regulation version" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <Field label="Effective from" required>
          {(fid) => <Input id={fid} type="date" required value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />}
        </Field>
        <Field label="Start from" hint="The new version starts as an editable draft">
          {(fid) => (
            <Select id={fid} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
              <option value="">The standard template (10-point scale)</option>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  A copy of version {v.versionNo}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function VersionPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { can } = useSession();
  const v = useResource<RegVersion>(`/regulation-versions/${id}`);
  const [editing, setEditing] = useState(false);

  if (v.error) return <Alert>{errorText(v.error)}</Alert>;
  if (!v.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = v.data;
  const etag = d._etag ?? d.version;
  const refresh = () => {
    v.reload();
    onChanged();
  };

  return (
    <section aria-label={`Version ${d.versionNo}`} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white p-4">
        <div>
          <h2 className="text-lg font-semibold text-navy">
            Version {d.versionNo} <VersionBadge status={d.status} />
          </h2>
          <p className="text-sm text-muted">
            Effective from {d.effectiveFrom}
            {d.ordinanceRef ? ` · ${d.ordinanceRef}` : ''}
            {d.publishedAt ? ` · published ${new Date(d.publishedAt).toLocaleDateString('en-IN')}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {d.status === 'draft' && can('acad.regulation.manage') ? (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Edit rules
            </Button>
          ) : null}
          {d.status === 'draft' && can('acad.regulation.publish') ? (
            <ConfirmAction
              label="Publish"
              title={`Publish version ${d.versionNo}?`}
              message="Once published, these rules can never be changed. Programmes can then use this version. To change anything later, create a new version."
              run={(reason) => api('POST', `/regulation-versions/${id}/publish`, { ifMatch: etag, reason, body: {} })}
              onDone={refresh}
            />
          ) : null}
          {d.status === 'published' && can('acad.regulation.publish') ? (
            <ConfirmAction
              label="Retire"
              danger
              title={`Retire version ${d.versionNo}?`}
              message="New programme versions will no longer be able to use it. Programmes and students already on it are not affected."
              run={(reason) => api('POST', `/regulation-versions/${id}/retire`, { ifMatch: etag, reason, body: {} })}
              onDone={refresh}
            />
          ) : null}
        </div>
      </div>
      {d.status === 'draft' ? (
        <Alert tone="info">This is a draft. Check it with the preview below, then publish it so programmes can use it.</Alert>
      ) : null}
      <RulesSummary rules={d.rules} />
      <Preview id={id} rules={d.rules} />
      <RulesEditor open={editing} version={d} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }} />
    </section>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <h3 className="mb-3 text-sm font-semibold text-navy">{title}</h3>
      {children}
    </div>
  );
}

function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {items.map(([k, val]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd>{val}</dd>
        </div>
      ))}
    </dl>
  );
}

function RulesSummary({ rules }: { rules: Rules }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Grade scale">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1 font-medium">From %</th>
              <th className="py-1 font-medium">Grade</th>
              <th className="py-1 font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {rules.gradeScale.bands.map((b) => (
              <tr key={b.grade} className="border-t border-line">
                <td className="py-1">{b.min}</td>
                <td className="py-1 font-medium">{b.grade}</td>
                <td className="py-1">{b.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rules.gradeScale.special.length ? <p className="mt-2 text-xs text-muted">Special grades: {rules.gradeScale.special.join(', ')}</p> : null}
      </Card>
      <div className="space-y-4">
        <Card title="Passing">
          <Facts
            items={[
              ...Object.entries(rules.passing.perHead).map(([h, p]) => [`${words(h)} minimum`, `${p}%`] as [string, string]),
              ['Aggregate minimum', `${rules.passing.aggregate}%`],
              ['GPA', `${words(rules.gpa.method)}; CGPA ${words(rules.gpa.cgpa)}`],
            ]}
          />
        </Card>
        <Card title="Attendance and grace">
          <Facts
            items={[
              ['Minimum attendance', `${rules.attendance.minimumPercent}% (${words(rules.attendance.basis)})`],
              ['Condonation up to', `${rules.attendance.condonationPercent}%`],
              ['Grace marks', `${rules.grace.maxPerSubject} per subject, ${rules.grace.maxPerPeriod} per period${rules.grace.onlyToPass ? ', only to pass' : ''}`],
            ]}
          />
        </Card>
        <Card title="Progression and completion">
          <Facts
            items={[
              ['Structures allowed', rules.structure.allowed.map(words).join(', ')],
              ['ATKT', rules.progression.atkt ? `up to ${rules.progression.atkt.maxBacklogs} backlogs${rules.progression.atkt.mustClearBeforePeriod ? `, clear before period ${rules.progression.atkt.mustClearBeforePeriod}` : ''}` : 'not allowed'],
              ['Revaluation', `${words(rules.revaluation.rule)}, within ${rules.revaluation.windowDays} days`],
              ['Improvement', `${words(rules.improvement.rule)}, ${rules.improvement.maxAttempts} attempt(s)`],
              ['Completion', `${rules.completion.minCredits} credits, within ${rules.completion.maxDurationFactor}× the duration`],
            ]}
          />
        </Card>
      </div>
    </div>
  );
}

function RulesEditor({ open, version, onClose, onSaved }: { open: boolean; version: RegVersion; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setText(JSON.stringify(version.rules, null, 2));
      setError(null);
    }
  }, [open, version]);
  const save = async () => {
    let rules: unknown;
    try {
      rules = JSON.parse(text);
    } catch {
      setError('The rules are not valid JSON. Check for a missing comma or quote.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/regulation-versions/${version.id}`, { body: { rules }, ifMatch: (version as RegVersion & { _etag?: number })._etag ?? version.version });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={`Edit rules of version ${version.versionNo}`} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Every rule from the ordinance is here as data. The server checks the whole document when you save and lists anything it cannot accept.
        </p>
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <Field label="Rules (JSON)">
          {(fid) => <Textarea id={fid} rows={22} spellCheck={false} className="font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} onClick={save}>
            Save draft
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

interface PreviewResult {
  label: string;
  heads: { head: string; percent: number; minimum: number | null; passed: boolean }[];
  aggregatePercent: number;
  passed: boolean;
  grade: string;
  points: number;
  attendance: { percent: number; status: string } | null;
  warnings: string[];
}

function Preview({ id, rules }: { id: string; rules: Rules }) {
  const heads = Object.keys(rules.passing.perHead);
  const [marks, setMarks] = useState<Record<string, { obtained: string; max: string }>>(() =>
    Object.fromEntries(heads.map((h) => [h, { obtained: '', max: h === 'internal' ? '40' : h === 'external' ? '60' : '100' }])),
  );
  const [attendance, setAttendance] = useState('');
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const sample = {
        label: 'Sample',
        heads: Object.fromEntries(heads.map((h) => [h, { obtained: Number(marks[h].obtained), max: Number(marks[h].max) }])),
        attendancePercent: attendance === '' ? undefined : Number(attendance),
      };
      const r = await post<{ data: PreviewResult[] }>(`/regulation-versions/${id}/preview`, { samples: [sample] });
      setResult(r.data[0]);
    } catch (err) {
      setError(errorText(err));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Try the rules on a sample student">
      <form onSubmit={run} className="space-y-3">
        <div className="flex flex-wrap items-end gap-4">
          {heads.map((h) => (
            <fieldset key={h} className="flex items-end gap-2">
              <legend className="mb-1 text-sm font-medium capitalize">{words(h)}</legend>
              <Input aria-label={`${words(h)} marks obtained`} inputMode="decimal" className="w-20" required value={marks[h].obtained}
                onChange={(e) => setMarks({ ...marks, [h]: { ...marks[h], obtained: e.target.value } })} />
              <span className="pb-2 text-sm text-muted">out of</span>
              <Input aria-label={`${words(h)} maximum marks`} inputMode="decimal" className="w-20" required value={marks[h].max}
                onChange={(e) => setMarks({ ...marks, [h]: { ...marks[h], max: e.target.value } })} />
            </fieldset>
          ))}
          <Field label="Attendance %">
            {(fid) => <Input id={fid} inputMode="decimal" className="w-24" value={attendance} onChange={(e) => setAttendance(e.target.value)} />}
          </Field>
          <Button type="submit" variant="secondary" busy={busy}>
            Check
          </Button>
        </div>
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        {result ? (
          <div role="status" className="rounded-md bg-surface p-3 text-sm">
            <p className="font-medium">
              {result.passed ? 'Pass' : 'Fail'} · grade {result.grade} ({result.points} points) · aggregate {result.aggregatePercent}%
            </p>
            <ul className="mt-1 text-muted">
              {result.heads.map((h) => (
                <li key={h.head}>
                  {words(h.head)}: {h.percent}% {h.minimum !== null ? `(needs ${h.minimum}%) ${h.passed ? '✓' : '✗'}` : ''}
                </li>
              ))}
              {result.attendance ? <li>Attendance: {words(result.attendance.status)}</li> : null}
              {result.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </form>
    </Card>
  );
}
