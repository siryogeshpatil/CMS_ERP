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
}

export const SessionFields = (terms: Term[]): FormField[] => [
  { name: 'name', label: 'Name', required: true, hint: 'For example December 2026 end-semester.' },
  { name: 'code', label: 'Code', required: true, hint: 'Starts every hall ticket number, for example DEC26.' },
  { name: 'termId', label: 'Term', type: 'select', required: true, options: terms.map((t) => ({ value: t.id, label: `${t.label} (${t.startDate} to ${t.endDate})` })) },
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
});
