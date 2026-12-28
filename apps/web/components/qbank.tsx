'use client';

import { useEffect, useState } from 'react';
import { api, post, upload } from '@/lib/api';
import { errorText, useResource } from './academics';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from './ui';

export const TYPE_LABELS: Record<string, string> = {
  mcq: 'Multiple choice (one answer)',
  msq: 'Multiple choice (several answers)',
  tf: 'True or false',
  fib: 'Fill in the blank',
  numerical: 'Numerical',
  short: 'Short answer',
  long: 'Long answer',
  descriptive: 'Descriptive',
  case: 'Case study',
  practical: 'Practical',
};
export const OBJECTIVE = new Set(['mcq', 'msq', 'tf', 'fib', 'numerical']);
export const DIFFICULTY_LABELS: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
export const BLOOM_LABELS: Record<string, string> = {
  remember: 'Remember', understand: 'Understand', apply: 'Apply', analyse: 'Analyse', evaluate: 'Evaluate', create: 'Create',
};

export interface Question {
  id: string;
  version: number;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  unitId: string | null;
  unitNo: number | null;
  unitTitle: string | null;
  topicId: string | null;
  type: string;
  body: string;
  options: { key: string; text: string }[];
  answer: unknown;
  marks: number;
  negativeMarks: number;
  difficulty: string;
  bloomLevel: string | null;
  coIds: string[];
  coCodes: string[];
  explanation: string | null;
  imageId: string | null;
  imageAlt: string | null;
  status: string;
  approvedBy: string | null;
  approvedAt: string | null;
  rootId: string;
  versionNo: number;
  supersedesId: string | null;
  createdBy: string | null;
  used: boolean;
  versions?: { id: string; versionNo: number; status: string }[];
  canManage?: boolean;
  canApprove?: boolean;
}

export function QuestionStatus({ status }: { status: string }) {
  const tone = status === 'approved' ? 'good' : status === 'draft' ? 'warn' : 'neutral';
  return <Badge tone={tone}>{status === 'approved' ? 'Approved' : status === 'draft' ? 'Waiting for approval' : 'Retired'}</Badge>;
}

/** The correct answer, in words. */
export function answerText(q: { type: string; answer: unknown; options?: { key: string; text: string }[] }): string {
  const a = q.answer;
  const opt = (k: string) => `${k}. ${q.options?.find((o) => o.key === k)?.text ?? ''}`;
  if (a === null || a === undefined) return 'Marked by a teacher';
  if (q.type === 'mcq') return opt(String(a));
  if (q.type === 'msq') return (a as string[]).map(opt).join('; ');
  if (q.type === 'tf') return a ? 'True' : 'False';
  if (q.type === 'fib') return (a as string[]).join(' or ');
  if (q.type === 'numerical') {
    const n = a as { value: number; tolerance: number };
    return n.tolerance ? `${n.value} ± ${n.tolerance}` : String(n.value);
  }
  return JSON.stringify(a);
}

interface FormOptions {
  units: { id: string; seqNo: number; title: string; topics: { id: string; seqNo: number; title: string }[] }[];
  outcomes: { id: string; code: string; statement: string; programmeLabel: string }[];
}

const KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** New question, edit, or new version (of a used question). */
/** A question's picture, sized to fit a phone; the description is read out by screen readers. */
export function QuestionPicture({ src, alt }: { src: string; alt: string | null }) {
  return (
    <img
      src={src}
      alt={alt || 'Picture for this question'}
      className="max-h-96 max-w-full rounded border border-line bg-white object-contain"
    />
  );
}

const PICTURE_TYPES = ['image/png', 'image/jpeg'];
const PICTURE_MAX = 2 * 1024 * 1024;

type Similar = { id: string; body: string; type: string; status: string; versionNo: number; similarity: number };

/** Questions already in the bank that read nearly the same as the one being written; a warning only. */
function SimilarQuestions({ subjectId, body, excludeId }: { subjectId: string; body: string; excludeId?: string }) {
  const [found, setFound] = useState<{ key: string; data: Similar[] } | null>(null);
  const text = body.trim();
  const key = `${subjectId}|${excludeId ?? ''}|${text}`;
  useEffect(() => {
    if (!subjectId || text.length < 12) return;
    let live = true;
    const t = setTimeout(() => {
      post<{ data: Similar[] }>('/questions/similar', { subjectId, body: text, ...(excludeId ? { excludeId } : {}) })
        .then((r) => live && setFound({ key, data: r.data }))
        .catch(() => undefined);
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [subjectId, text, excludeId, key]);
  const list = text.length >= 12 && found?.key === key ? found.data : [];
  if (!list.length) return null;
  return (
    <Alert tone="warning">
      <p className="font-medium">Similar questions already in the bank</p>
      <p className="text-muted">Check this is not a repeat. You can still save it.</p>
      <ul className="mt-2 space-y-1">
        {list.map((q) => (
          <li key={q.id}>
            <span className="font-medium">{Math.round(q.similarity * 100)}% alike</span> ({TYPE_LABELS[q.type] ?? q.type}, {q.status}): {q.body}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

export function QuestionDialog({
  open,
  subjectId,
  existing,
  mode = existing ? 'edit' : 'new',
  onClose,
  onDone,
}: {
  open: boolean;
  subjectId: string;
  existing?: Question;
  mode?: 'new' | 'edit' | 'version';
  onClose: () => void;
  onDone: (q: Question) => void;
}) {
  const meta = useResource<FormOptions>(open && subjectId ? `/questions/subjects/${subjectId}` : null);
  const [v, setV] = useState<Record<string, unknown>>({});
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picture, setPicture] = useState<File | null>(null);
  const [dropPicture, setDropPicture] = useState(false);
  // A question saved whose picture then failed: a retry sends only the picture.
  const [saved, setSaved] = useState<Question | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setPicture(null);
      setDropPicture(false);
      setSaved(null);
      const e = existing;
      const ans = e?.answer;
      setV({
        type: e?.type ?? 'mcq',
        body: e?.body ?? '',
        options: e?.options?.length ? e.options.map((o) => o.text) : ['', '', '', ''],
        single: e?.type === 'mcq' ? String(ans) : 'A',
        multi: e?.type === 'msq' ? (ans as string[]) : [],
        tf: e?.type === 'tf' ? String(ans) : 'true',
        fib: e?.type === 'fib' ? (ans as string[]).join(' | ') : '',
        value: e?.type === 'numerical' ? String((ans as { value: number }).value) : '',
        tolerance: e?.type === 'numerical' ? String((ans as { tolerance: number }).tolerance) : '0',
        marks: String(e?.marks ?? 1),
        negativeMarks: String(e?.negativeMarks ?? 0),
        difficulty: e?.difficulty ?? 'medium',
        bloomLevel: e?.bloomLevel ?? '',
        unitId: e?.unitId ?? '',
        topicId: e?.topicId ?? '',
        coIds: e?.coIds ?? [],
        explanation: e?.explanation ?? '',
        imageAlt: e?.imageAlt ?? '',
      });
    }
  }
  const set = (k: string, x: unknown) => setV((o) => ({ ...o, [k]: x }));
  const s = (k: string) => String(v[k] ?? '');
  const type = s('type');
  const choice = type === 'mcq' || type === 'msq';
  const options = (v.options as string[] | undefined) ?? [];
  const unit = meta.data?.units.find((u) => u.id === s('unitId'));
  const current = existing?.imageId && !dropPicture ? existing : null;
  const keepsPicture = !!picture || !!current;

  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    const opts = choice ? options.map((text, i) => ({ key: KEYS[i], text: text.trim() })).filter((o) => o.text) : [];
    let answer: unknown = null;
    if (type === 'mcq') answer = s('single');
    if (type === 'msq') answer = [...(v.multi as string[])].sort();
    if (type === 'tf') answer = s('tf') === 'true';
    if (type === 'fib') answer = s('fib').split('|').map((x) => x.trim()).filter(Boolean);
    if (type === 'numerical') answer = { value: Number(s('value')), tolerance: Number(s('tolerance') || 0) };
    const body = {
      type,
      body: s('body'),
      options: opts,
      answer,
      marks: Number(s('marks')),
      negativeMarks: OBJECTIVE.has(type) ? Number(s('negativeMarks') || 0) : 0,
      difficulty: s('difficulty'),
      bloomLevel: s('bloomLevel') || null,
      unitId: s('unitId') || null,
      topicId: s('topicId') || null,
      coIds: v.coIds as string[],
      explanation: s('explanation').trim() || null,
      ...(keepsPicture ? { imageAlt: s('imageAlt').trim() || null } : {}),
    };
    if (picture && (!PICTURE_TYPES.includes(picture.type) || picture.size > PICTURE_MAX)) {
      setError('The picture must be a PNG or JPEG file of at most 2 MB.');
      setBusy(false);
      return;
    }
    let out = saved;
    try {
      if (!out) {
        out =
          mode === 'new'
            ? await post<Question>('/questions', { ...body, subjectId })
            : mode === 'edit'
              ? await api<Question>('PATCH', `/questions/${existing!.id}`, { body, ifMatch: existing!.version })
              : await api<Question>('POST', `/questions/${existing!.id}/versions`, { body, ifMatch: existing!.version });
      }
      if (picture) {
        out = await upload<Question>(`/questions/${out.id}/image`, picture, out.version, { 'X-Image-Alt': encodeURIComponent(s('imageAlt').trim()) });
      } else if (dropPicture && out.imageId) {
        out = await api<Question>('DELETE', `/questions/${out.id}/image`, { ifMatch: out.version });
      }
      onDone(out);
    } catch (err) {
      if (out) {
        setSaved(out);
        setError(`The question is saved, but its picture is not: ${errorText(err)}`);
      } else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={mode === 'new' ? 'New question' : mode === 'edit' ? 'Edit question' : 'New version of this question'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {mode === 'version' ? <Alert tone="info">Students have already seen this question, so your change is saved as a new version and this one is retired.</Alert> : null}
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Type" required>
            {(id) => (
              <Select id={id} value={type} onChange={(e) => set('type', e.target.value)}>
                {Object.entries(TYPE_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Marks" required>
            {(id) => <Input id={id} type="number" min={0.01} step={0.01} required value={s('marks')} onChange={(e) => set('marks', e.target.value)} />}
          </Field>
          {OBJECTIVE.has(type) ? (
            <Field label="Negative marks" hint="Taken off for a wrong answer.">
              {(id) => <Input id={id} type="number" min={0} step={0.01} value={s('negativeMarks')} onChange={(e) => set('negativeMarks', e.target.value)} />}
            </Field>
          ) : null}
        </div>
        <Field label="Question" required>
          {(id) => <Textarea id={id} rows={4} required maxLength={5000} value={s('body')} onChange={(e) => set('body', e.target.value)} />}
        </Field>
        <SimilarQuestions subjectId={subjectId} body={open ? s('body') : ''} excludeId={existing?.id} />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Picture</legend>
          {current && !picture ? <QuestionPicture src={`/api/v1/questions/${current.id}/image?v=${current.imageId}`} alt={current.imageAlt} /> : null}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <input
              type="file"
              accept="image/png,image/jpeg"
              aria-label={current ? 'Replace the picture' : 'Add a picture'}
              onChange={(e) => setPicture(e.target.files?.[0] ?? null)}
            />
            {current ? (
              <Button type="button" variant="secondary" onClick={() => setDropPicture(true)}>
                Remove picture
              </Button>
            ) : existing?.imageId && dropPicture && !picture ? (
              <span className="text-muted">The picture will be removed when you save.</span>
            ) : null}
          </div>
          {keepsPicture ? (
            <Field label="What the picture shows" hint="Read out to students who use a screen reader.">
              {(id) => <Input id={id} maxLength={500} value={s('imageAlt')} onChange={(e) => set('imageAlt', e.target.value)} />}
            </Field>
          ) : (
            <p className="text-sm text-muted">A diagram, graph or table as a PNG or JPEG of up to 2 MB.</p>
          )}
        </fieldset>
        {choice ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Options and the correct {type === 'mcq' ? 'answer' : 'answers'}</legend>
            {options.map((o, i) => (
              <div key={KEYS[i]} className="flex items-center gap-2">
                <input
                  type={type === 'mcq' ? 'radio' : 'checkbox'}
                  name="correct"
                  aria-label={`Option ${KEYS[i]} is correct`}
                  checked={type === 'mcq' ? s('single') === KEYS[i] : (v.multi as string[]).includes(KEYS[i])}
                  onChange={(e) =>
                    type === 'mcq'
                      ? set('single', KEYS[i])
                      : set('multi', e.target.checked ? [...(v.multi as string[]), KEYS[i]] : (v.multi as string[]).filter((k) => k !== KEYS[i]))
                  }
                />
                <span className="w-5 text-sm font-medium">{KEYS[i]}</span>
                <Input aria-label={`Option ${KEYS[i]}`} value={o} maxLength={1000} onChange={(e) => set('options', options.map((x, j) => (j === i ? e.target.value : x)))} />
              </div>
            ))}
            <div className="flex gap-2">
              {options.length < 6 ? (
                <Button type="button" variant="secondary" onClick={() => set('options', [...options, ''])}>
                  Add option
                </Button>
              ) : null}
              {options.length > 2 ? (
                <Button type="button" variant="secondary" onClick={() => set('options', options.slice(0, -1))}>
                  Remove last option
                </Button>
              ) : null}
            </div>
          </fieldset>
        ) : null}
        {type === 'tf' ? (
          <Field label="Correct answer">
            {(id) => (
              <Select id={id} value={s('tf')} onChange={(e) => set('tf', e.target.value)}>
                <option value="true">True</option>
                <option value="false">False</option>
              </Select>
            )}
          </Field>
        ) : null}
        {type === 'fib' ? (
          <Field label="Accepted answers" hint="Separate answers with |. Case and extra spaces are ignored.">
            {(id) => <Input id={id} value={s('fib')} onChange={(e) => set('fib', e.target.value)} />}
          </Field>
        ) : null}
        {type === 'numerical' ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Correct value">
              {(id) => <Input id={id} type="number" step="any" value={s('value')} onChange={(e) => set('value', e.target.value)} />}
            </Field>
            <Field label="Tolerance (±)">
              {(id) => <Input id={id} type="number" min={0} step="any" value={s('tolerance')} onChange={(e) => set('tolerance', e.target.value)} />}
            </Field>
          </div>
        ) : null}
        {!OBJECTIVE.has(type) ? <p className="text-sm text-muted">A teacher marks answers to this type.</p> : null}
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Difficulty" required>
            {(id) => (
              <Select id={id} value={s('difficulty')} onChange={(e) => set('difficulty', e.target.value)}>
                {Object.entries(DIFFICULTY_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Bloom level">
            {(id) => (
              <Select id={id} value={s('bloomLevel')} onChange={(e) => set('bloomLevel', e.target.value)}>
                <option value="">—</option>
                {Object.entries(BLOOM_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Unit">
            {(id) => (
              <Select id={id} value={s('unitId')} onChange={(e) => setV((o) => ({ ...o, unitId: e.target.value, topicId: '' }))}>
                <option value="">—</option>
                {meta.data?.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.seqNo}. {u.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Topic">
            {(id) => (
              <Select id={id} value={s('topicId')} disabled={!unit?.topics.length} onChange={(e) => set('topicId', e.target.value)}>
                <option value="">—</option>
                {unit?.topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.seqNo}. {t.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {meta.data?.outcomes.length ? (
          <div role="group" aria-label="Course outcomes" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <span className="font-medium">Course outcomes:</span>
            {meta.data.outcomes.map((o) => (
              <label key={o.id} className="flex items-center gap-1" title={o.statement}>
                <input
                  type="checkbox"
                  checked={(v.coIds as string[]).includes(o.id)}
                  onChange={(e) => set('coIds', e.target.checked ? [...(v.coIds as string[]), o.id] : (v.coIds as string[]).filter((x) => x !== o.id))}
                />
                {o.code} <span className="text-muted">({o.programmeLabel})</span>
              </label>
            ))}
          </div>
        ) : null}
        <Field label="Explanation" hint="Shown to students after results, if the exam allows it.">
          {(id) => <Textarea id={id} rows={2} maxLength={5000} value={s('explanation')} onChange={(e) => set('explanation', e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {mode === 'version' ? 'Save new version' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
