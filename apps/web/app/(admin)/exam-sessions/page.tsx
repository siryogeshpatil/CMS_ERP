'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { post } from '@/lib/api';
import { SessionFields, sessionBody, type ExamSession, type Round, type Term } from './shared';

/** EXM-07: exam sessions, each with its papers, hall tickets, seating and invigilators. */
export default function ExamSessionsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const list = useResource<{ data: ExamSession[] }>(institutionId ? `/exam-sessions?institutionId=${institutionId}` : null);
  const terms = useResource<{ data: Term[] }>(institutionId ? '/academic-terms?limit=200' : null);
  const rounds = useResource<{ data: Round[] }>(institutionId ? `/reexam-rounds?institutionId=${institutionId}` : null);
  const [adding, setAdding] = useState(false);
  const mine = (terms.data?.data ?? []).filter((t) => t.institutionId === institutionId);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Exam sessions"
        description="Schedule papers for an exam session, make hall tickets (withheld where attendance or fees fall short), seat candidates and put invigilators on duty."
        actions={institutionId ? <Button onClick={() => setAdding(true)}>New exam session</Button> : null}
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !list.data.data.length ? <EmptyState title="No exam sessions yet" /> : null}
      {list.data?.data.length ? (
        <ul aria-label="Exam sessions" className="divide-y divide-line rounded-lg border border-line bg-white">
          {list.data.data.map((s) => (
            <li key={s.id} aria-label={s.name} className="flex flex-wrap items-center justify-between gap-2 p-4">
              <div>
                <Link href={`/exam-sessions/${s.id}`} className="font-medium text-brand underline">
                  {s.name}
                </Link>
                <p className="text-sm text-muted">
                  {s.code} · {s.termLabel}
                  {s.reexamRoundName ? ` · re-exams: ${s.reexamRoundName}` : ''} · {s.paperCount} papers · {s.issued} hall tickets issued, {s.withheld} withheld
                </p>
              </div>
              {s.status === 'published' ? <Badge tone="good">Published</Badge> : <Badge>Draft</Badge>}
            </li>
          ))}
        </ul>
      ) : null}
      <FormDialog
        open={adding}
        title="New exam session"
        initial={{ withholdForAttendance: 'true', withholdForDues: 'false' }}
        fields={SessionFields(mine, rounds.data?.data ?? [])}
        submit={(x) => post('/exam-sessions', { institutionId, ...sessionBody(x) })}
        onClose={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          list.reload();
        }}
      />
    </div>
  );
}
