'use client';

import { cn } from '@/lib/cn';
import { Badge, Button, Input, Select, Textarea } from './ui';


export const KIND_LABELS: Record<string, string> = {
  lecture: 'Lecture',
  subject: 'Subject (end of term)',
  faculty: 'Teacher',
  course: 'Course',
  institutional: 'Institution',
};
export const TYPE_LABELS: Record<string, string> = {
  rating: 'Rating',
  single: 'One choice',
  multi: 'Several choices',
  yesno: 'Yes or no',
  short: 'Short text',
  long: 'Long text',
};
export const SCALES: Record<string, { label: string; points: { value: number; label: string }[] }> = {
  quality5: {
    label: 'Excellent to Poor (5)',
    points: [
      { value: 5, label: 'Excellent' },
      { value: 4, label: 'Very good' },
      { value: 3, label: 'Good' },
      { value: 2, label: 'Satisfactory' },
      { value: 1, label: 'Poor' },
    ],
  },
  agree5: {
    label: 'Strongly agree to Strongly disagree (5)',
    points: [
      { value: 5, label: 'Strongly agree' },
      { value: 4, label: 'Agree' },
      { value: 3, label: 'Neutral' },
      { value: 2, label: 'Disagree' },
      { value: 1, label: 'Strongly disagree' },
    ],
  },
  agree3: {
    label: 'Agree, Neutral, Disagree (3)',
    points: [
      { value: 3, label: 'Agree' },
      { value: 2, label: 'Neutral' },
      { value: 1, label: 'Disagree' },
    ],
  },
};

export interface FbQuestion {
  code: string;
  text: string;
  type: string;
  mandatory: boolean;
  help?: string;
  options?: string[];
  scale?: { value: number; label: string }[];
  /** The course outcome a rating question asks about, such as CO1, for indirect CO attainment. */
  outcome?: string;
  /** Shown only when an earlier question was answered with one of these. */
  showIf?: { code: string; answers: (string | number)[] };
}

/** The answers a question can be shown on: an earlier choice, yes/no or rating question's own. */
export function conditionAnswers(q: FbQuestion): { value: string | number; label: string }[] | null {
  if (q.type === 'single' || q.type === 'multi') return (q.options ?? []).map((o) => o.trim()).filter(Boolean).map((o) => ({ value: o, label: o }));
  if (q.type === 'yesno') return [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
  if (q.type === 'rating') return (q.scale ?? []).map((p) => ({ value: p.value, label: p.label }));
  return null;
}

/** The questions a student sees for their answers so far, as the server decides it: a question hidden by its condition hides those that depend on it. */
export function visibleQuestions(questions: FbQuestion[], answers: Record<string, unknown>): FbQuestion[] {
  const given: Record<string, unknown> = {};
  const out: FbQuestion[] = [];
  for (const q of questions) {
    if (q.showIf) {
      const g = given[q.showIf.code];
      const shown = Array.isArray(g) ? g.some((x) => q.showIf!.answers.includes(x as string)) : g !== undefined && g !== null && g !== '' && q.showIf.answers.includes(g as string | number);
      if (!shown) continue;
    }
    out.push(q);
    if (answers[q.code] !== undefined) given[q.code] = answers[q.code];
  }
  return out;
}

export interface FormVersion {
  id: string;
  version: number;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  questions: FbQuestion[];
  publishedAt: string | null;
  publishedBy: string | null;
  sent: number;
}

export interface FbForm {
  id: string;
  version: number;
  institutionId: string;
  institutionName: string;
  code: string;
  name: string;
  kind: string;
  confidential: boolean;
  minResponses: number;
  minSharePct: number;
  publishedVersion: number | null;
  draftVersionId: string | null;
  canManage: boolean;
  versions?: FormVersion[];
}

export interface Summary {
  eligible: number;
  received: number;
  needed: number | null;
  shown: boolean;
  questions: (FbQuestion & { n: number; mean: number | null; counts: Record<string, number> })[];
  comments: { questionCode: string; text: string }[];
}

export function VersionBadge({ status }: { status: string }) {
  const [label, tone] = ({ draft: ['Draft', 'warn'], published: ['Published', 'good'], retired: ['Retired', 'neutral'] } as const)[status as 'draft'] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

const scaleKey = (s?: { value: number; label: string }[]) =>
  Object.entries(SCALES).find(([, v]) => JSON.stringify(v.points) === JSON.stringify(s))?.[0] ?? 'quality5';

/** Edits a draft's questions. */
export function QuestionsEditor({ value, onChange }: { value: FbQuestion[]; onChange: (q: FbQuestion[]) => void }) {
  const set = (i: number, patch: Partial<FbQuestion>) => onChange(value.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, by: number) => {
    const next = [...value];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  const nextCode = () => {
    for (let n = value.length + 1; ; n++) {
      const c = `Q${String(n).padStart(2, '0')}`;
      if (!value.some((q) => q.code.toLowerCase() === c.toLowerCase())) return c;
    }
  };
  return (
    <div className="space-y-3">
      {value.map((q, i) => (
        <fieldset key={i} aria-label={`Question ${i + 1}`} className="space-y-2 rounded-lg border border-line bg-white p-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-24">
              <span className="block text-muted">Code</span>
              <Input value={q.code} maxLength={20} onChange={(e) => set(i, { code: e.target.value })} />
            </label>
            <label className="min-w-0 flex-1">
              <span className="block text-muted">Question {i + 1}</span>
              <Input aria-label={`Question ${i + 1} text`} value={q.text} maxLength={1000} onChange={(e) => set(i, { text: e.target.value })} />
            </label>
            <label>
              <span className="block text-muted">Type</span>
              <Select
                value={q.type}
                onChange={(e) => {
                  const type = e.target.value;
                  set(i, {
                    type,
                    options: type === 'single' || type === 'multi' ? (q.options ?? ['', '']) : undefined,
                    scale: type === 'rating' ? (q.scale ?? SCALES.quality5.points) : undefined,
                    outcome: type === 'rating' ? q.outcome : undefined,
                  });
                }}
              >
                {Object.entries(TYPE_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex items-center gap-1 pb-2">
              <input type="checkbox" checked={q.mandatory} onChange={(e) => set(i, { mandatory: e.target.checked })} />
              Required
            </label>
          </div>
          {q.type === 'rating' ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block">
                <span className="block text-muted">Scale</span>
                <Select value={scaleKey(q.scale)} onChange={(e) => set(i, { scale: SCALES[e.target.value].points })}>
                  {Object.entries(SCALES).map(([k, s]) => (
                    <option key={k} value={k}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="w-40">
                <span className="block text-muted">Course outcome</span>
                <Input
                  aria-label={`Question ${i + 1} course outcome`}
                  placeholder="e.g. CO1"
                  maxLength={16}
                  value={q.outcome ?? ''}
                  onChange={(e) => set(i, { outcome: e.target.value.trim() || undefined })}
                />
              </label>
            </div>
          ) : null}
          {q.type === 'single' || q.type === 'multi' ? (
            <label className="block">
              <span className="block text-muted">Options, one per line</span>
              <Textarea
                rows={3}
                value={(q.options ?? []).join('\n')}
                onChange={(e) => set(i, { options: e.target.value.split('\n') })}
              />
            </label>
          ) : null}
          {i > 0 ? <ConditionEditor q={q} earlier={value.slice(0, i)} onChange={(showIf) => set(i, { showIf })} /> : null}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move question ${i + 1} up`}>
              ↑
            </Button>
            <Button type="button" variant="secondary" disabled={i === value.length - 1} onClick={() => move(i, 1)} aria-label={`Move question ${i + 1} down`}>
              ↓
            </Button>
            <Button type="button" variant="secondary" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="secondary"
        onClick={() => onChange([...value, { code: nextCode(), text: '', type: 'rating', mandatory: true, scale: SCALES.quality5.points }])}
      >
        Add question
      </Button>
    </div>
  );
}

/** Which earlier answer shows a question: none for always. */
function ConditionEditor({ q, earlier, onChange }: { q: FbQuestion; earlier: FbQuestion[]; onChange: (s: FbQuestion['showIf']) => void }) {
  const choices = earlier.filter((x) => conditionAnswers(x) && x.code.trim());
  const on = q.showIf ? earlier.find((x) => x.code === q.showIf!.code) : undefined;
  const answers = on ? (conditionAnswers(on) ?? []) : [];
  const chosen = q.showIf?.answers ?? [];
  if (!choices.length && !q.showIf) return null;
  return (
    <div className="space-y-1">
      <label className="block">
        <span className="block text-muted">Show</span>
        <Select
          value={q.showIf?.code ?? ''}
          onChange={(e) => onChange(e.target.value ? { code: e.target.value, answers: [] } : undefined)}
        >
          <option value="">Always</option>
          {choices.map((x) => (
            <option key={x.code} value={x.code}>
              Only if {x.code} ({x.text.slice(0, 50) || 'untitled'}) is answered…
            </option>
          ))}
        </Select>
      </label>
      {on ? (
        <fieldset aria-label={`Answers to ${on.code} that show question`} className="flex flex-wrap gap-x-4 gap-y-1">
          {answers.map((a) => (
            <label key={String(a.value)} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={chosen.includes(a.value)}
                onChange={(e) => onChange({ code: on.code, answers: e.target.checked ? [...chosen, a.value] : chosen.filter((x) => x !== a.value) })}
              />
              {a.label}
            </label>
          ))}
          {!chosen.length ? <span className="text-xs text-danger">Tick at least one answer</span> : null}
        </fieldset>
      ) : null}
    </div>
  );
}

/** Cleans what the editor holds into what the API accepts. */
export function cleanQuestions(qs: FbQuestion[]): FbQuestion[] {
  return qs.map((q, i) => {
    const out: FbQuestion = { code: q.code.trim(), text: q.text.trim(), type: q.type, mandatory: q.mandatory };
    if (q.help?.trim()) out.help = q.help.trim();
    if (q.type === 'single' || q.type === 'multi') out.options = (q.options ?? []).map((o) => o.trim()).filter(Boolean);
    if (q.type === 'rating') out.scale = q.scale ?? SCALES.quality5.points;
    // A condition stays only while it points at an earlier question that still offers its answers.
    if (q.showIf) {
      const on = qs.slice(0, i).find((x) => x.code.trim() === q.showIf!.code);
      const allowed = on ? (conditionAnswers(on) ?? []).map((a) => a.value) : [];
      const answers = q.showIf.answers.filter((a) => allowed.includes(a));
      if (on && answers.length) out.showIf = { code: on.code.trim(), answers };
    }
    return out;
  });
}

export type Answers = Record<string, number | string | string[] | null>;

/** The form as a student fills it in (also used as a preview). */
export function FeedbackFields({ questions, value, onChange, disabled }: { questions: FbQuestion[]; value: Answers; onChange: (a: Answers) => void; disabled?: boolean }) {
  const set = (code: string, v: Answers[string]) => onChange({ ...value, [code]: v });
  return (
    <div className="space-y-4">
      {visibleQuestions(questions, value).map((q, i) => {
        const v = value[q.code];
        const label = (
          <legend className="mb-2 font-medium">
            {i + 1}. {q.text}
            {q.mandatory ? <span className="text-danger"> *</span> : <span className="font-normal text-muted"> (optional)</span>}
          </legend>
        );
        if (q.type === 'rating') {
          return (
            <fieldset key={q.code} className="rounded-lg border border-line bg-white p-3 text-sm">
              {label}
              <div className="flex flex-wrap gap-2">
                {(q.scale ?? []).map((p) => (
                  <label
                    key={p.value}
                    className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2', v === p.value ? 'border-brand bg-brand/5' : 'border-line')}
                  >
                    <input type="radio" name={q.code} disabled={disabled} checked={v === p.value} onChange={() => set(q.code, p.value)} />
                    {p.label}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        }
        if (q.type === 'single' || q.type === 'yesno' || q.type === 'multi') {
          const opts = q.type === 'yesno' ? [['yes', 'Yes'], ['no', 'No']] : (q.options ?? []).map((o) => [o, o]);
          const multi = q.type === 'multi';
          const chosen = multi ? ((v as string[] | null) ?? []) : [v as string];
          return (
            <fieldset key={q.code} className="rounded-lg border border-line bg-white p-3 text-sm">
              {label}
              <div className="flex flex-wrap gap-2">
                {opts.map(([k, l]) => (
                  <label key={k} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2', chosen.includes(k) ? 'border-brand bg-brand/5' : 'border-line')}>
                    <input
                      type={multi ? 'checkbox' : 'radio'}
                      name={q.code}
                      disabled={disabled}
                      checked={chosen.includes(k)}
                      onChange={(e) => set(q.code, multi ? (e.target.checked ? [...chosen, k] : chosen.filter((x) => x !== k)) : k)}
                    />
                    {l}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        }
        return (
          <fieldset key={q.code} className="rounded-lg border border-line bg-white p-3 text-sm">
            {label}
            {q.type === 'short' ? (
              <Input aria-label={q.text} disabled={disabled} maxLength={500} value={(v as string) ?? ''} onChange={(e) => set(q.code, e.target.value)} />
            ) : (
              <Textarea aria-label={q.text} disabled={disabled} rows={4} maxLength={5000} value={(v as string) ?? ''} onChange={(e) => set(q.code, e.target.value)} />
            )}
          </fieldset>
        );
      })}
    </div>
  );
}

/** Aggregated results, or why they are hidden. */
export function SummaryView({ s }: { s: Summary }) {
  if (!s.shown) {
    return (
      <p className="rounded-lg border border-line bg-white p-4 text-sm text-muted">
        {s.received} of {s.eligible} students have answered. Results appear once at least {s.needed ?? '—'} have, so that nobody can be identified.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        {s.received} of {s.eligible} students answered ({s.eligible ? Math.round((100 * s.received) / s.eligible) : 0}%).
      </p>
      <ol className="space-y-3">
        {s.questions
          .filter((q) => q.type !== 'short' && q.type !== 'long')
          .map((q) => {
            const points =
              q.type === 'rating'
                ? (q.scale ?? []).map((p) => [String(p.value), p.label])
                : q.type === 'yesno'
                  ? [['yes', 'Yes'], ['no', 'No']]
                  : (q.options ?? []).map((o) => [o, o]);
            const max = Math.max(1, ...Object.values(q.counts));
            return (
              <li key={q.code} aria-label={q.text} className="rounded-lg border border-line bg-white p-4 text-sm">
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <p className="font-medium">{q.text}</p>
                  {q.mean !== null ? (
                    <p className="shrink-0 tabular-nums">
                      Average <span className="font-semibold">{q.mean}</span>
                    </p>
                  ) : null}
                </div>
                <ul className="space-y-1">
                  {points.map(([k, l]) => (
                    <li key={k} className="grid grid-cols-[8rem_1fr_2.5rem] items-center gap-2">
                      <span className="truncate text-muted">{l}</span>
                      <span className="h-3 rounded bg-surface">
                        <span className="block h-3 rounded bg-brand" style={{ width: `${(100 * (q.counts[k] ?? 0)) / max}%` }} />
                      </span>
                      <span className="text-right tabular-nums">{q.counts[k] ?? 0}</span>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
      </ol>
      <section aria-label="Comments" className="rounded-lg border border-line bg-white p-4 text-sm">
        <h3 className="mb-2 font-semibold">Comments</h3>
        {s.comments.length ? (
          <ul className="list-disc space-y-1 pl-5">
            {s.comments.map((c, i) => (
              <li key={i}>{c.text}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No comments to show. Comments appear here after they are moderated.</p>
        )}
      </section>
    </div>
  );
}

export interface Instance {
  id: string;
  version: number;
  formId: string;
  formName: string;
  kind: string;
  confidential: boolean;
  versionNo: number;
  title: string;
  lectureId: string | null;
  lectureNo: string | null;
  batchCode: string;
  divisionCode: string | null;
  subjectId: string | null;
  subjectCode: string | null;
  subjectName: string | null;
  facultyUserId: string | null;
  facultyName: string | null;
  opensAt: string;
  closesAt: string;
  /** Hours before closing for the automatic reminder; null for none. */
  remindHours: number | null;
  eligible: number;
  received: number;
  canReport: boolean;
}

export function WindowBadge({ i }: { i: { opensAt: string; closesAt: string } }) {
  const now = Date.now();
  if (now < Date.parse(i.opensAt)) return <Badge>Not open yet</Badge>;
  if (now < Date.parse(i.closesAt)) return <Badge tone="good">Open</Badge>;
  return <Badge>Closed</Badge>;
}


export interface TermComparison {
  periods: { label: string; from: string | null; to: string | null; sends: number; eligible: number; received: number; needed: number | null; shown: boolean }[];
  questions: { code: string; text: string; type: string; values: (number | null)[] }[];
}

/** A form's ratings and yes shares term by term, with the change from the term before. */
export function TermsTable({ data }: { data: TermComparison }) {
  if (!data.periods.length) return <p className="text-sm text-muted">No results yet.</p>;
  const unit = (type: string) => (type === 'yesno' ? '% yes' : 'average');
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white">
      <table className="w-full text-sm" aria-label="Results by term">
        <thead className="text-left text-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Question</th>
            {data.periods.map((p) => (
              <th key={p.label} className="px-4 py-2 text-right font-medium">
                <span className="block text-ink">{p.label}</span>
                <span className="block font-normal">
                  {p.received} of {p.eligible} answered
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.questions.map((q) => (
            <tr key={q.code} className="border-t border-line">
              <th scope="row" className="px-4 py-2 text-left font-normal">
                {q.text}
                <span className="block text-muted">
                  {q.code} · {unit(q.type)}
                </span>
              </th>
              {q.values.map((v, i) => {
                // The change from the last earlier term with a number to compare.
                const before = q.values.slice(0, i).reverse().find((x) => x !== null && x !== undefined);
                const change = v !== null && before !== undefined && before !== null ? Math.round((v - before) * 100) / 100 : null;
                return (
                  <td key={i} className="px-4 py-2 text-right tabular-nums">
                    {v === null ? (
                      <span className="text-muted">{data.periods[i].shown ? '—' : 'Too few answers'}</span>
                    ) : (
                      <>
                        {v}
                        {q.type === 'yesno' ? '%' : ''}
                        {change ? (
                          <span className="block text-xs text-muted">
                            {change > 0 ? '▲' : '▼'} {Math.abs(change)}
                            {q.type === 'yesno' ? ' points' : ''} {change > 0 ? 'up' : 'down'}
                          </span>
                        ) : null}
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
