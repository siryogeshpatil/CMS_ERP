'use client';

import { useState } from 'react';
import { api, type Page, post } from '@/lib/api';
import { errorText, useResource } from './academics';
import { DIFFICULTY_LABELS, type Question, TYPE_LABELS } from './qbank';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from './ui';

export type PaperItem = ({ questionId: string } | { draw: { count: number; marks: number; difficulty?: string | null; unitId?: string | null } }) & { section?: number };

export interface ExamSection {
  title: string;
  instructions: string;
  answerAny: number | null;
}

/** "Answer any 2 of 3", or "Answer all 4". */
export function sectionRule(s: Pick<ExamSection, 'answerAny'>, questions: number): string {
  return s.answerAny ? `Answer any ${s.answerAny} of ${questions}; the best ${s.answerAny} count` : `Answer all ${questions}`;
}

/** Edits a paper's sections; the paper's items move with the sections they are in. */
export function SectionsDialog({
  open,
  sections,
  paper,
  onClose,
  onSave,
}: {
  open: boolean;
  sections: ExamSection[];
  paper: PaperItem[];
  onClose: () => void;
  onSave: (sections: ExamSection[], paper: PaperItem[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<(ExamSection & { from: number | null; any: string })[]>([]);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) setRows(sections.map((s, i) => ({ ...s, from: i + 1, any: s.answerAny ? String(s.answerAny) : '' })));
  }
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    const next = rows.map((r) => ({ title: r.title.trim(), instructions: r.instructions.trim(), answerAny: r.any ? Number(r.any) : null }));
    // Where each old section's items go: the same section, or the first when theirs was removed.
    const moved = new Map(rows.flatMap((r, i) => (r.from ? [[r.from, i + 1] as const] : [])));
    const items = paper.map(({ section, ...it }) => (next.length ? { ...it, section: (section && moved.get(section)) || 1 } : it)) as PaperItem[];
    try {
      await onSave(next, items);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Sections of the paper" onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4 text-sm">
        <p className="text-muted">
          Students see the sections in this order, and questions are shuffled only within a section. In a section where students answer any few,
          only their best answers count, so its questions must carry equal marks.
        </p>
        {rows.map((r, i) => (
          <fieldset key={i} className="space-y-2 rounded-md border border-line p-3">
            <legend className="px-1 font-medium">Section {i + 1}</legend>
            <div className="grid gap-3 md:grid-cols-[1fr_12rem]">
              <Field label={`Title of section ${i + 1}`} required>
                {(id) => <Input id={id} required maxLength={200} value={r.title} onChange={(e) => set(i, { title: e.target.value })} />}
              </Field>
              <Field label={`Students answer any (section ${i + 1})`} hint="Leave empty to answer all.">
                {(id) => <Input id={id} type="number" min={1} max={200} value={r.any} onChange={(e) => set(i, { any: e.target.value })} />}
              </Field>
            </div>
            <Field label={`Instructions for section ${i + 1}`}>
              {(id) => <Textarea id={id} rows={2} maxLength={2000} value={r.instructions} onChange={(e) => set(i, { instructions: e.target.value })} />}
            </Field>
            <Button type="button" variant="secondary" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
              Remove section {i + 1}
            </Button>
          </fieldset>
        ))}
        {!rows.length ? <p className="text-muted">No sections: the paper is one list of questions.</p> : null}
        <Button
          type="button"
          variant="secondary"
          onClick={() => setRows((x) => [...x, { title: `Section ${String.fromCharCode(65 + x.length)}`, instructions: '', answerAny: null, from: null, any: '' }])}
        >
          Add a section
        </Button>
        {rows.length && rows.length < sections.length ? <p className="text-muted">Questions of a removed section move to the first section.</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save sections
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export interface OnlineExam {
  id: string;
  version: number;
  componentId: string;
  componentName: string;
  batchId: string;
  batchCode: string;
  title: string;
  instructions: string;
  opensAt: string;
  closesAt: string;
  durationMinutes: number;
  attemptsAllowed: number;
  scorePolicy: string;
  lateGraceMinutes: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  showAnswers: boolean;
  resumeCodeRequired: boolean;
  paper: PaperItem[];
  sections: ExamSection[];
  status: string;
  resultsReleasedAt: string | null;
  maxMarks: number;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  questionCount: number;
  canManage?: boolean;
  paperDetail?: {
    totalMarks: number;
    sections: (ExamSection & { questions: number; marks: number })[];
    items: ({ kind: 'fixed'; section: number | null; question: Pick<Question, 'id' | 'type' | 'body' | 'marks' | 'negativeMarks' | 'difficulty' | 'status'> | null } | {
      kind: 'draw'; section: number | null; count: number; marks: number; difficulty?: string | null; unitId?: string | null; available: number;
    })[];
  };
}

export function ExamStatus({ status, released }: { status: string | null; released?: boolean }) {
  if (!status) return <Badge>Not set</Badge>;
  if (released) return <Badge tone="good">Results released</Badge>;
  const [label, tone] = ({ draft: ['Draft', 'warn'], published: ['Published', 'good'], closed: ['Closed', 'neutral'] } as const)[status as 'draft'] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

const toLocal = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** New exam for a component, or edit its settings. */
export function ExamDialog({
  open,
  existing,
  create,
  onClose,
  onDone,
}: {
  open: boolean;
  existing?: OnlineExam;
  create?: { componentId: string; batchId: string; title: string };
  onClose: () => void;
  onDone: (e: OnlineExam) => void;
}) {
  const [v, setV] = useState<Record<string, string | boolean>>({});
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = !!existing && existing.status !== 'draft';
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      const e = existing;
      setV({
        title: e?.title ?? create?.title ?? '',
        instructions: e?.instructions ?? '',
        opensAt: toLocal(e?.opensAt ?? null),
        closesAt: toLocal(e?.closesAt ?? null),
        durationMinutes: String(e?.durationMinutes ?? 30),
        attemptsAllowed: String(e?.attemptsAllowed ?? 1),
        scorePolicy: e?.scorePolicy ?? 'best',
        lateGraceMinutes: String(e?.lateGraceMinutes ?? 1),
        shuffleQuestions: e?.shuffleQuestions ?? true,
        shuffleOptions: e?.shuffleOptions ?? true,
        showAnswers: e?.showAnswers ?? false,
        resumeCodeRequired: e?.resumeCodeRequired ?? false,
      });
    }
  }
  const s = (k: string) => String(v[k] ?? '');
  const set = (k: string, x: string | boolean) => setV((o) => ({ ...o, [k]: x }));
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      title: s('title'),
      instructions: s('instructions'),
      closesAt: new Date(s('closesAt')).toISOString(),
      lateGraceMinutes: Number(s('lateGraceMinutes')),
      showAnswers: !!v.showAnswers,
      resumeCodeRequired: !!v.resumeCodeRequired,
    };
    if (!locked) {
      Object.assign(body, {
        opensAt: new Date(s('opensAt')).toISOString(),
        durationMinutes: Number(s('durationMinutes')),
        attemptsAllowed: Number(s('attemptsAllowed')),
        scorePolicy: s('scorePolicy'),
        shuffleQuestions: !!v.shuffleQuestions,
        shuffleOptions: !!v.shuffleOptions,
      });
    }
    try {
      const out = existing
        ? await api<OnlineExam>('PATCH', `/online-exams/${existing.id}`, { body, ifMatch: existing.version })
        : await post<OnlineExam>('/online-exams', { ...body, componentId: create!.componentId, batchId: create!.batchId });
      onDone(out);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={existing ? 'Exam settings' : 'New online exam'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {locked ? <Alert tone="info">The exam is published: the opening time, duration, attempts and paper stay as they are.</Alert> : null}
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={s('title')} onChange={(e) => set('title', e.target.value)} />}
        </Field>
        <Field label="Instructions">
          {(id) => <Textarea id={id} rows={3} maxLength={10000} value={s('instructions')} onChange={(e) => set('instructions', e.target.value)} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Opens at" required>
            {(id) => <Input id={id} type="datetime-local" required disabled={locked} value={s('opensAt')} onChange={(e) => set('opensAt', e.target.value)} />}
          </Field>
          <Field label="Closes at" required>
            {(id) => <Input id={id} type="datetime-local" required value={s('closesAt')} onChange={(e) => set('closesAt', e.target.value)} />}
          </Field>
          <Field label="Duration (minutes)" required>
            {(id) => <Input id={id} type="number" min={1} max={600} required disabled={locked} value={s('durationMinutes')} onChange={(e) => set('durationMinutes', e.target.value)} />}
          </Field>
          <Field label="Attempts allowed">
            {(id) => <Input id={id} type="number" min={1} max={5} disabled={locked} value={s('attemptsAllowed')} onChange={(e) => set('attemptsAllowed', e.target.value)} />}
          </Field>
          <Field label="Score that counts">
            {(id) => (
              <Select id={id} disabled={locked} value={s('scorePolicy')} onChange={(e) => set('scorePolicy', e.target.value)}>
                <option value="best">Best attempt</option>
                <option value="last">Last attempt</option>
              </Select>
            )}
          </Field>
          <Field label="Grace after time is up (minutes)" hint="For slow networks; answers saved in it are marked late.">
            {(id) => <Input id={id} type="number" min={0} max={30} value={s('lateGraceMinutes')} onChange={(e) => set('lateGraceMinutes', e.target.value)} />}
          </Field>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {[
            ['shuffleQuestions', 'Shuffle questions', locked],
            ['shuffleOptions', 'Shuffle options', locked],
            ['showAnswers', 'Show correct answers with results', false],
            ['resumeCodeRequired', 'Continuing on another device needs a code from the invigilator', false],
          ].map(([k, label, dis]) => (
            <label key={k as string} className="flex items-center gap-2">
              <input type="checkbox" disabled={dis as boolean} checked={!!v[k as string]} onChange={(e) => set(k as string, e.target.checked)} />
              {label as string}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {existing ? 'Save' : 'Create draft'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Pick approved questions of the subject for the paper. */
export function PickQuestions({
  open,
  subjectId,
  taken,
  onClose,
  onPick,
}: {
  open: boolean;
  subjectId: string;
  taken: string[];
  onClose: () => void;
  onPick: (ids: string[]) => void;
}) {
  const list = useResource<Page<Question>>(open ? `/questions?subjectId=${subjectId}&status=approved&limit=200` : null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) setChosen([]);
  }
  const rows = (list.data?.data ?? []).filter((q) => !taken.includes(q.id));
  return (
    <Dialog open={open} title="Add questions" onClose={onClose} wide>
      <div className="space-y-4">
        {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
        {!list.data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : !rows.length ? (
          <p className="text-sm text-muted">No more approved questions for this subject.</p>
        ) : (
          <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {rows.map((q) => (
              <li key={q.id} className="flex items-start gap-3 p-3 text-sm">
                <input
                  type="checkbox"
                  aria-label={`Add: ${q.body}`}
                  checked={chosen.includes(q.id)}
                  onChange={(e) => setChosen((c) => (e.target.checked ? [...c, q.id] : c.filter((x) => x !== q.id)))}
                />
                <div className="min-w-0">
                  <p>{q.body}</p>
                  <p className="text-muted">
                    {TYPE_LABELS[q.type]} · {q.marks} mark{q.marks === 1 ? '' : 's'} · {DIFFICULTY_LABELS[q.difficulty]}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!chosen.length} onClick={() => onPick(chosen)}>
            Add {chosen.length || ''} to the paper
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** A random draw: so many questions of so many marks, optionally of one difficulty or unit. */
export function DrawDialog({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (d: { count: number; marks: number; difficulty: string | null }) => void }) {
  const [count, setCount] = useState('5');
  const [marks, setMarks] = useState('1');
  const [difficulty, setDifficulty] = useState('');
  return (
    <Dialog open={open} title="Add a random draw" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onAdd({ count: Number(count), marks: Number(marks), difficulty: difficulty || null });
        }}
      >
        <p className="text-sm text-muted">Each student gets their own random pick of approved questions with these marks.</p>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="How many questions" required>
            {(id) => <Input id={id} type="number" min={1} max={200} required value={count} onChange={(e) => setCount(e.target.value)} />}
          </Field>
          <Field label="Marks each" required>
            {(id) => <Input id={id} type="number" min={0.01} step={0.01} required value={marks} onChange={(e) => setMarks(e.target.value)} />}
          </Field>
          <Field label="Difficulty">
            {(id) => (
              <Select id={id} value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                <option value="">Any</option>
                {Object.entries(DIFFICULTY_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Add draw</Button>
        </div>
      </form>
    </Dialog>
  );
}
