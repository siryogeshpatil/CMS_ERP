import type { FormField } from '@/components/form-dialog';

export interface Term {
  id: string;
  institutionId: string;
  label: string;
  startDate: string;
  endDate: string;
}
export interface ExamSession {
  id: string;
  version: number;
  institutionId: string;
  termId: string;
  termLabel: string;
  code: string;
  name: string;
  instructions: string;
  withholdForAttendance: boolean;
  withholdForDues: boolean;
  status: 'draft' | 'published';
  paperCount: number;
  issued: number;
  withheld: number;
  reexamRoundId: string | null;
  reexamRoundName: string | null;
}
export interface Round {
  id: string;
  name: string;
}

export const SessionFields = (terms: Term[], rounds: Round[] = []): FormField[] => [
  { name: 'name', label: 'Name', required: true, hint: 'For example December 2026 end-semester.' },
  { name: 'code', label: 'Code', required: true, hint: 'Starts every hall ticket number, for example DEC26.' },
  { name: 'termId', label: 'Term', type: 'select', required: true, options: terms.map((t) => ({ value: t.id, label: `${t.label} (${t.startDate} to ${t.endDate})` })) },
  {
    name: 'reexamRoundId', label: 'Re-exam round', type: 'select', options: [{ value: '', label: 'None: a regular session' }, ...rounds.map((r) => ({ value: r.id, label: r.name }))],
    hint: 'For a re-exam round, only students registered in it get hall tickets and write its papers, which may be from earlier periods. Tickets are withheld while their fees are unpaid.',
  },
  { name: 'instructions', label: 'Instructions on the hall ticket', type: 'textarea' },
  { name: 'withholdForAttendance', label: 'Withhold hall tickets when attendance is short', type: 'checkbox' },
  { name: 'withholdForDues', label: 'Withhold hall tickets while fees are overdue', type: 'checkbox' },
];

export const sessionBody = (x: Record<string, string>) => ({
  name: x.name,
  code: x.code,
  termId: x.termId,
  instructions: x.instructions ?? '',
  withholdForAttendance: x.withholdForAttendance === 'true',
  withholdForDues: x.withholdForDues === 'true',
  reexamRoundId: x.reexamRoundId || null,
});
