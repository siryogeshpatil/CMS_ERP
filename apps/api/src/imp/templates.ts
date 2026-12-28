import type { AccessContext } from '../auth/access';
import type { Tx } from '../common/db.service';
import { forbidden, Problem } from '../common/problem';
import type { ExamsService, ImportedResult } from '../exm/exams.service';
import * as Q from '../qbk/questions.schemas';
import type { QuestionsService } from '../qbk/questions.service';
import type { HrService, ImportedStaff } from '../hr/hr.service';
import type { CurriculumService, ImportedCurriculum } from '../acad/curriculum.service';
import * as FB from '../fbk/feedback.schemas';
import type { AlumniService, ImportedAlumnus } from '../alumni/alumni.service';
import type { FeesService, ImportedStructure } from '../fin/fees.service';
import { isbnOk, type ImportedTitle, type LibraryService } from '../library/library.service';
import type { AttendanceService, ImportedMark } from '../att/attendance.service';
import { type FeedbackService, LIKERT_5 } from '../fbk/feedback.service';
import * as ST from '../stu/students.schemas';
import { normalise, SIMILAR_AT, similarity, trigrams } from '../qbk/similarity';
import { normaliseAadhaar } from '../stu/identity';
import type { StudentsService } from '../stu/students.service';
import type { Cell, SheetSpec } from './xlsx';

/** A filled row of the main sheet: its number in the spreadsheet (from 2) and its cells by header. */
export interface SheetRow {
  row: number;
  cells: Record<string, Cell>;
}
export interface RowError {
  row: number;
  column: string;
  message: string;
}
export interface Checked {
  payload: unknown[];
  errors: RowError[];
  warnings: RowError[];
  rowsTotal: number;
}
/** What a template needs from the rest of the API. */
export interface Deps {
  exams: ExamsService;
  questions: QuestionsService;
  students: StudentsService;
  hr: HrService;
  curriculum: CurriculumService;
  feedback: FeedbackService;
  attendance: AttendanceService;
  fees: FeesService;
  alumni: AlumniService;
  library: LibraryService;
  /** A read in the caller's own transaction (row-level security applies). */
  read: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}
export interface Built {
  institutionId: string;
  groupId: string;
  fileName: string;
  sheets: SheetSpec[];
}
export interface TemplateDef {
  code: string;
  title: string;
  /** The sheet that holds the rows. */
  sheet: string;
  /** Any of these lets a user use the template; the template's own checks decide where. */
  permissions: string[];
  /** The context the template is made for: names of the ids it carries. */
  contextKeys: string[];
  /** The main sheet's headers; required ones end up in `required`. */
  headers: string[];
  required: string[];
  /** Columns holding personal identifiers: masked in previews and error reports. */
  sensitive?: string[];
  build(access: AccessContext, ctx: Record<string, string>, deps: Deps): Promise<Built>;
  /** Where a batch belongs, checked against the user's access. */
  owner(access: AccessContext, ctx: Record<string, string>, deps: Deps): Promise<{ institutionId: string; groupId: string }>;
  check(access: AccessContext, ctx: Record<string, string>, rows: SheetRow[], deps: Deps): Promise<Checked>;
  write(access: AccessContext, ctx: Record<string, string>, payload: unknown[], deps: Deps, note: string, after: (tx: Tx, ids: string[]) => Promise<void>): Promise<void>;
}

const str = (v: Cell) => (v === null || v === undefined ? '' : String(v).trim());
const safeName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'import';
/** A number with at most two decimal places, from a cell that may hold text. */
function decimal(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
  const s = str(v);
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}
const twoDp = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

// ------------------------------------------------------------------ MK-v1: offline marks

const ATT: Record<string, 'present' | 'absent' | 'exempt'> = { P: 'present', PRESENT: 'present', AB: 'absent', ABSENT: 'absent', EX: 'exempt', EXEMPT: 'exempt', EXEMPTED: 'exempt' };

type Sheet = Awaited<ReturnType<ExamsService['getSheet']>>;

async function markSheet(access: AccessContext, ctx: Record<string, string>, deps: Deps): Promise<Sheet> {
  const sheet = await deps.exams.getSheet(access, ctx.sheetId);
  if (!sheet.canEnter) throw forbidden('You do not teach or evaluate this subject for this batch');
  return sheet;
}

export const MARKS: TemplateDef = {
  code: 'MK-v1',
  title: 'Offline marks',
  sheet: 'Marks',
  permissions: ['exm.marks.enter_own', 'exm.marks.enter_any'],
  contextKeys: ['sheetId'],
  headers: ['Enrolment No', 'Student Name', 'Division', 'Subject Code', 'Assessment', 'Max Marks', 'Attendance', 'Total Marks', 'Remarks'],
  required: ['Enrolment No', 'Attendance', 'Total Marks', 'Remarks'],

  async owner(access, ctx, deps) {
    const s = await markSheet(access, ctx, deps);
    return { institutionId: s.institutionId, groupId: s.groupId };
  },

  async build(access, ctx, deps) {
    const s = await markSheet(access, ctx, deps);
    const c = s.component as { subjectCode: string; name: string; maxMarks: number };
    const back: Record<string, string> = { present: 'P', absent: 'AB', exempt: 'EX' };
    const roster = s.roster as { enrolmentNo: string; name: string; divisionCode: string | null; attendance: string | null; marks: number | null }[];
    return {
      institutionId: s.institutionId,
      groupId: s.groupId,
      fileName: `marks-${safeName(c.subjectCode)}-${safeName(c.name)}-${safeName(String(s.batchCode))}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          widths: [16, 28, 10, 14, 22, 11, 12, 12, 30],
          maxRow: roster.length + 1,
          lists: [{ col: 6, values: ['P', 'AB', 'EX'] }],
          rows: [
            this.headers,
            ...roster.map((r) => [
              r.enrolmentNo,
              r.name,
              r.divisionCode ?? '',
              c.subjectCode,
              c.name,
              c.maxMarks,
              r.attendance ? back[r.attendance] : '',
              r.marks ?? null,
              '',
            ]),
          ],
        },
        {
          name: 'How to fill',
          widths: [100],
          rows: [
            ['Fill Attendance (P present, AB absent, EX exempted) and Total Marks for every student. Do not add or remove students.'],
            [`Total Marks: 0 to ${c.maxMarks}, at most two decimal places, for present students only.`],
            ['Remarks are required for AB and EX.'],
            ['Upload the file on the mark sheet page; you will see every error before anything is saved.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const s = await markSheet(access, ctx, deps);
    if (s.status !== 'open') throw new Problem(409, 'conflict', 'Conflict', `The marks are ${s.status}; they must be sent back before they can change`);
    const max = Number((s.component as { maxMarks: number }).maxMarks);
    const roster = new Map((s.roster as { enrolmentId: string; enrolmentNo: string }[]).map((r) => [r.enrolmentNo.toUpperCase(), r.enrolmentId]));
    const errors: RowError[] = [];
    const seen = new Map<string, number>();
    const payload: { enrolmentId: string; attendance: string; marks: number | null; remarks: string }[] = [];
    rows.forEach(({ row, cells: r }) => {
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const no = str(r['Enrolment No']).toUpperCase();
      const id = roster.get(no);
      if (!no) return err('Enrolment No', 'Missing');
      if (!id) return err('Enrolment No', `${no} is not on this mark sheet`);
      if (seen.has(no)) return err('Enrolment No', `${no} appears again (row ${seen.get(no)})`);
      seen.set(no, row);
      const att = ATT[str(r.Attendance).toUpperCase()];
      if (!att) return err('Attendance', 'Use P, AB or EX');
      const remarks = str(r.Remarks);
      const raw = r['Total Marks'];
      const blank = str(raw) === '';
      let marks: number | null = null;
      if (att === 'present') {
        if (blank) return err('Total Marks', 'Give marks for a present student');
        marks = decimal(raw);
        if (marks === null) return err('Total Marks', 'Must be a number');
        if (marks < 0 || marks > max) return err('Total Marks', `Must be from 0 to ${max}`);
        if (!twoDp(marks)) return err('Total Marks', 'At most two decimal places');
      } else {
        if (!blank) return err('Total Marks', `Leave empty for ${att === 'absent' ? 'an absent' : 'an exempted'} student`);
        if (!remarks) return err('Remarks', 'Required for AB and EX');
      }
      payload.push({ enrolmentId: id, attendance: att, marks, remarks });
    });
    for (const [no] of roster) if (!seen.has(no)) errors.push({ row: 0, column: 'Enrolment No', message: `${no} is missing from the file` });
    return { payload, errors, warnings: [], rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, note, after) {
    const marks = (payload as { enrolmentId: string; attendance: 'present' | 'absent' | 'exempt'; marks: number | null }[]).map((m) => ({
      enrolmentId: m.enrolmentId,
      attendance: m.attendance,
      marks: m.marks,
    }));
    await deps.exams.putMarks(access, ctx.sheetId, { marks }, note, (tx) => after(tx, []));
  },
};

// ------------------------------------------------------------------ QB-v1: question bank

const TYPES: Record<string, (typeof Q.QUESTION_TYPES)[number]> = {
  MCQ: 'mcq',
  MSQ: 'msq',
  TF: 'tf',
  FIB: 'fib',
  NUMERICAL: 'numerical',
  SHORT: 'short',
  LONG: 'long',
  DESCRIPTIVE: 'descriptive',
  CASE: 'case',
  PRACTICAL: 'practical',
};
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const QB_HEADERS = [
  'Unit No',
  'Topic',
  'Question Text',
  'Question Type',
  ...LETTERS.map((l) => `Option ${l}`),
  'Correct Answer',
  'Maximum Marks',
  'Negative Marks',
  'Difficulty Level',
  'Bloom Level',
  'Course Outcomes',
  'Explanation',
];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Lower case, spaces collapsed, punctuation dropped: the duplicate rule's form of a question. */
export { normalise };
const clip = (t: string) => (t.length > 80 ? `${t.slice(0, 77)}...` : t);

async function subjectOptions(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  const o = (await deps.questions.formOptions(access, ctx.subjectId)) as {
    canManage: boolean;
    units: { id: string; seqNo: number; title: string; topics: { id: string; seqNo: number; title: string }[] }[];
    outcomes: { id: string; code: string; statement: string; programmeLabel: string }[];
  };
  if (!o.canManage) throw forbidden('You can write questions only for subjects you teach');
  const subject = await deps.read(
    async (tx) =>
      (await tx.query('select code::text as code, name, group_id as "groupId", institution_id as "institutionId" from acad.subjects where id = $1', [ctx.subjectId]))
        .rows[0] as { code: string; name: string; groupId: string; institutionId: string },
  );
  return { ...o, subject };
}

function parseAnswer(type: string, s: string): { ok: true; value: unknown } | { ok: false; message: string } {
  const v = s.trim();
  switch (type) {
    case 'mcq':
      return /^[A-F]$/i.test(v) ? { ok: true, value: v.toUpperCase() } : { ok: false, message: 'One letter, A to F' };
    case 'msq': {
      const keys = v.split(/[,\s]+/).filter(Boolean).map((x) => x.toUpperCase());
      return keys.length && keys.every((k) => /^[A-F]$/.test(k)) ? { ok: true, value: [...new Set(keys)] } : { ok: false, message: 'Letters separated by commas, such as A, C' };
    }
    case 'tf':
      return /^(true|false)$/i.test(v) ? { ok: true, value: v.toLowerCase() === 'true' } : { ok: false, message: 'TRUE or FALSE' };
    case 'fib': {
      const list = v.split('|').map((x) => x.trim()).filter(Boolean);
      return list.length ? { ok: true, value: list } : { ok: false, message: 'Accepted answers separated by |' };
    }
    case 'numerical': {
      const m = /^(-?\d+(?:\.\d+)?)\s*(?:(?:±|\+-|\+\/-)\s*(\d+(?:\.\d+)?))?$/.exec(v);
      return m ? { ok: true, value: { value: Number(m[1]), tolerance: Number(m[2] ?? 0) } } : { ok: false, message: 'A value and tolerance, such as 12.5±0.1' };
    }
    default:
      return v ? { ok: false, message: 'Leave empty: a teacher marks this type' } : { ok: true, value: null };
  }
}

const FIELD_COLUMN: Record<string, string> = {
  body: 'Question Text',
  type: 'Question Type',
  options: 'Option A',
  answer: 'Correct Answer',
  marks: 'Maximum Marks',
  negativeMarks: 'Negative Marks',
  difficulty: 'Difficulty Level',
  bloomLevel: 'Bloom Level',
  coIds: 'Course Outcomes',
  explanation: 'Explanation',
};

export const QUESTIONS: TemplateDef = {
  code: 'QB-v1',
  title: 'Question bank',
  sheet: 'Questions',
  permissions: ['qbk.question.manage_own', 'qbk.question.manage_any'],
  contextKeys: ['subjectId'],
  headers: QB_HEADERS,
  required: ['Unit No', 'Question Text', 'Question Type', 'Maximum Marks', 'Difficulty Level'],

  async owner(access, ctx, deps) {
    const { subject } = await subjectOptions(access, ctx, deps);
    return { institutionId: subject.institutionId, groupId: subject.groupId };
  },

  async build(access, ctx, deps) {
    const o = await subjectOptions(access, ctx, deps);
    const guide: Cell[][] = [['Unit No', 'Unit', 'Topics']];
    for (const u of o.units) guide.push([u.seqNo, u.title, u.topics.map((t) => t.title).join(' | ')]);
    guide.push([], ['Course outcome', 'Statement', 'Programme']);
    for (const c of o.outcomes) guide.push([c.code, c.statement, c.programmeLabel]);
    guide.push(
      [],
      ['Question Type', 'Options and Correct Answer'],
      ['MCQ', 'Two to six options; the answer is one letter'],
      ['MSQ', 'Two to six options; the answer is letters separated by commas, such as A, C'],
      ['TF', 'No options; TRUE or FALSE'],
      ['FIB', 'No options; accepted answers separated by |'],
      ['NUMERICAL', 'No options; a value and tolerance, such as 12.5±0.1'],
      ['SHORT, LONG, DESCRIPTIVE, CASE, PRACTICAL', 'No options or answer; a teacher marks them'],
    );
    return {
      institutionId: o.subject.institutionId,
      groupId: o.subject.groupId,
      fileName: `questions-${safeName(o.subject.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 2001,
          widths: [8, 20, 60, 12, 18, 18, 18, 18, 18, 18, 14, 10, 10, 12, 12, 16, 40],
          lists: [
            { col: 3, values: Object.keys(TYPES) },
            { col: 14, values: Q.DIFFICULTY.map(cap) },
            { col: 15, values: Q.BLOOM.map(cap) },
          ],
          rows: [QB_HEADERS],
        },
        { name: 'Allowed values', widths: [16, 60, 40], rows: guide },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const o = await subjectOptions(access, ctx, deps);
    const units = new Map(o.units.map((u) => [u.seqNo, u]));
    const cos = new Map<string, string[]>();
    for (const c of o.outcomes) cos.set(c.code.toUpperCase(), [...(cos.get(c.code.toUpperCase()) ?? []), c.id]);
    const existing = await deps.read(
      async (tx) => (await tx.query(`select body, type::text as type from qbk.questions where subject_id = $1 and status <> 'retired'`, [ctx.subjectId])).rows,
    );
    const known = new Set(existing.map((q) => `${q.type}|${normalise(q.body)}`));
    const inFile = new Map<string, number>();
    // Near-duplicates are only warned about: the bank's questions, and the rows before.
    const bank = existing.map((q) => ({ body: q.body as string, grams: trigrams(q.body) }));
    const earlier: { row: number; grams: Map<string, number> }[] = [];
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: Q.QuestionContent[] = [];
    rows.forEach(({ row, cells: r }) => {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const unitNo = decimal(r['Unit No']);
      const unit = unitNo === null ? undefined : units.get(unitNo);
      if (!unit) err('Unit No', unitNo === null ? 'Give the unit number' : `Unit ${unitNo} is not in this subject's syllabus`);
      const topicText = str(r.Topic);
      let topicId: string | null = null;
      if (topicText && unit) {
        const t = unit.topics.find((x) => x.title.toLowerCase() === topicText.toLowerCase() || String(x.seqNo) === topicText);
        if (t) topicId = t.id;
        else warnings.push({ row, column: 'Topic', message: `"${topicText}" is not a topic of unit ${unit.seqNo}; the question is saved without a topic` });
      }
      const type = TYPES[str(r['Question Type']).toUpperCase()];
      if (!type) err('Question Type', `Use one of ${Object.keys(TYPES).join(', ')}`);
      const options = LETTERS.map((key) => ({ key, text: str(r[`Option ${key}`]) })).filter((x) => x.text);
      let answer: unknown = null;
      if (type) {
        const a = parseAnswer(type, str(r['Correct Answer']));
        if (a.ok) answer = a.value;
        else err('Correct Answer', a.message);
      }
      const marks = decimal(r['Maximum Marks']);
      if (marks === null) err('Maximum Marks', 'Must be a number');
      const negText = str(r['Negative Marks']);
      const neg = negText ? decimal(r['Negative Marks']) : 0;
      if (neg === null) err('Negative Marks', 'Must be a number');
      const diffText = str(r['Difficulty Level']).toLowerCase();
      if (!(Q.DIFFICULTY as readonly string[]).includes(diffText)) err('Difficulty Level', 'Easy, Medium or Hard');
      const bloomText = str(r['Bloom Level']).toLowerCase().replace('analyze', 'analyse');
      if (bloomText && !(Q.BLOOM as readonly string[]).includes(bloomText)) err('Bloom Level', `One of ${Q.BLOOM.map(cap).join(', ')}`);
      const coIds: string[] = [];
      for (const code of str(r['Course Outcomes']).split(/[,;\s]+/).filter(Boolean)) {
        const ids = cos.get(code.toUpperCase());
        if (ids) coIds.push(...ids);
        else err('Course Outcomes', `${code} is not a course outcome of this subject`);
      }
      if (errors.length > before) return;
      const candidate = {
        unitId: unit?.id ?? null,
        topicId,
        type,
        body: str(r['Question Text']),
        options,
        answer,
        marks,
        negativeMarks: neg,
        difficulty: diffText,
        bloomLevel: bloomText || null,
        coIds: [...new Set(coIds)],
        explanation: str(r.Explanation) || null,
      };
      const parsed = Q.questionContent.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) err(FIELD_COLUMN[String(issue.path[0])] ?? 'Question Text', cap(issue.message));
        return;
      }
      const key = `${parsed.data.type}|${normalise(parsed.data.body)}`;
      if (known.has(key)) return err('Question Text', 'The same question is already in the bank');
      if (inFile.has(key)) return err('Question Text', `The same question appears in row ${inFile.get(key)}`);
      inFile.set(key, row);
      const grams = trigrams(parsed.data.body);
      const inBank = bank.find((q) => similarity(grams, q.grams) >= SIMILAR_AT);
      const above = earlier.find((q) => similarity(grams, q.grams) >= SIMILAR_AT);
      if (inBank) warnings.push({ row, column: 'Question Text', message: `Nearly the same as a question already in the bank: "${clip(inBank.body)}"` });
      else if (above) warnings.push({ row, column: 'Question Text', message: `Nearly the same as the question in row ${above.row}` });
      earlier.push({ row, grams });
      payload.push(parsed.data);
    });
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.questions.createMany(access, ctx.subjectId, payload as Q.QuestionContent[], after);
  },
};

// ------------------------------------------------------------------ ST-v1: students into a batch

const GENDERS: Record<string, 'female' | 'male' | 'transgender' | 'undisclosed'> = {
  FEMALE: 'female', F: 'female', MALE: 'male', M: 'male', TRANSGENDER: 'transgender', T: 'transgender', UNDISCLOSED: 'undisclosed', 'PREFER NOT TO SAY': 'undisclosed',
};
const LEVELS: Record<string, string> = {
  SECONDARY: 'secondary', SSC: 'secondary', '10TH': 'secondary', 'HIGHER SECONDARY': 'higher_secondary', HSC: 'higher_secondary', '12TH': 'higher_secondary',
  DIPLOMA: 'diploma', UNDERGRADUATE: 'undergraduate', UG: 'undergraduate', POSTGRADUATE: 'postgraduate', PG: 'postgraduate', DOCTORATE: 'doctorate', OTHER: 'other',
};
const ST_HEADERS = [
  'First Name', 'Middle Name', 'Last Name', 'Date of Birth', 'Gender', 'Category', 'Email', 'Mobile', 'Aadhaar', 'ABC ID',
  'Division', 'Admission Date', 'Enrolment No', 'PRN',
  'Guardian Relation', 'Guardian Name', 'Guardian Mobile', 'Guardian Email',
  'Previous Level', 'Previous Qualification', 'Previous Board or University', 'Previous Institution', 'Previous Year of Passing', 'Previous Marks Obtained', 'Previous Marks Max',
  'Consent Given By', 'Consent Notice Version',
];
/** A date typed as text (YYYY-MM-DD or DD-MM-YYYY, with - / or .) or stored by Excel as a day number. */
export function isoDate(v: Cell): string | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 1 || v > 2958465) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10);
  }
  const t = str(v);
  let y: number, m: number, d: number;
  let x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (x) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t))) [y, m, d] = [+x[3], +x[2], +x[1]];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}
const text = (v: Cell) => str(v);
const RECORD_NO = /^[A-Za-z0-9/_-]{2,40}$/;
const issueColumn: Record<string, string> = {
  firstName: 'First Name', middleName: 'Middle Name', lastName: 'Last Name', dateOfBirth: 'Date of Birth', email: 'Email', mobile: 'Mobile', abcId: 'ABC ID',
  relation: 'Guardian Relation', name: 'Guardian Name', qualification: 'Previous Qualification', boardOrUniversity: 'Previous Board or University',
  institutionName: 'Previous Institution', yearOfPassing: 'Previous Year of Passing', marksObtained: 'Previous Marks Obtained', marksMax: 'Previous Marks Max',
  noticeVersion: 'Consent Notice Version', givenBy: 'Consent Given By', guardianName: 'Guardian Name',
};

async function batchContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.students.importContext(tx, access, ctx.batchId));
}

export const STUDENTS: TemplateDef = {
  code: 'ST-v1',
  title: 'Students',
  sheet: 'Students',
  permissions: ['stu.student.manage'],
  contextKeys: ['batchId'],
  headers: ST_HEADERS,
  required: ['First Name', 'Date of Birth', 'Gender', 'Admission Date', 'Consent Given By', 'Consent Notice Version'],
  sensitive: ['Aadhaar'],

  async owner(access, ctx, deps) {
    const c = await batchContext(access, ctx, deps);
    return { institutionId: c.target.institutionId as string, groupId: c.target.groupId as string };
  },

  async build(access, ctx, deps) {
    const c = await batchContext(access, ctx, deps);
    const col = (h: string) => ST_HEADERS.indexOf(h);
    return {
      institutionId: c.target.institutionId as string,
      groupId: c.target.groupId as string,
      fileName: `students-${safeName(String(c.batch.code))}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 5001,
          widths: ST_HEADERS.map((h) => (h.startsWith('Previous') || h.includes('Name') ? 20 : 14)),
          lists: [
            { col: col('Gender'), values: ['Female', 'Male', 'Transgender', 'Undisclosed'] },
            ...(c.categories.length ? [{ col: col('Category'), values: c.categories.map((x) => x.code) }] : []),
            ...(c.divisions.length ? [{ col: col('Division'), values: c.divisions.map((x) => x.code) }] : []),
            { col: col('Previous Level'), values: ['Secondary', 'Higher secondary', 'Diploma', 'Undergraduate', 'Postgraduate', 'Doctorate', 'Other'] },
            { col: col('Consent Given By'), values: ['Self', 'Guardian'] },
          ],
          rows: [ST_HEADERS],
        },
        {
          name: 'How to fill',
          widths: [28, 90],
          rows: [
            ['Batch', `${c.batch.code} · ${c.batch.name} (${c.programme})`],
            ['One row', 'One new student, enrolled in this batch. Students who already have a record in your group are enrolled from their record, not imported.'],
            ['Dates', 'Date of Birth and Admission Date as dates, or typed as YYYY-MM-DD or DD-MM-YYYY.'],
            ['Gender', 'Female, Male, Transgender or Undisclosed.'],
            ['Category', c.categories.length ? `One of: ${c.categories.map((x) => `${x.code} (${x.name})`).join(', ')}` : 'No categories are set up; leave empty.'],
            ['Division', c.divisions.length ? `One of: ${c.divisions.map((x) => x.code).join(', ')}` : 'This batch has no divisions; leave empty.'],
            ['Enrolment No', 'Leave empty to number students automatically.'],
            ['Aadhaar', 'Optional, 12 digits. Used to find a person who already has a record; stored encrypted.'],
            ['Guardian', 'Relation and name together; the guardian becomes the primary contact.'],
            ['Previous education', 'Level, qualification, board or university and year together; marks obtained and maximum together.'],
            ['Consent', 'Who agreed to the privacy notice (Self, or Guardian with the guardian’s name) and the notice version shown to them. Required by the DPDP Act.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await batchContext(access, ctx, deps);
    const groupId = c.target.groupId as string;
    const institutionId = c.target.institutionId as string;
    const divisions = new Map(c.divisions.map((d) => [d.code.toUpperCase(), d.id]));
    const categories = new Map(c.categories.map((d) => [d.code.toUpperCase(), d.id]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ST.ImportedStudent[] = [];
    const seenNo = new Map<string, number>();
    const seenAadhaar = new Map<string, number>();
    const seenPerson = new Map<string, number>();
    const wantedNos = rows.map((r) => text(r.cells['Enrolment No'])).filter(Boolean);
    const takenNos = new Set(
      await deps.read(async (tx) =>
        (await tx.query('select upper(enrolment_no) as n from stu.enrolments where institution_id = $1 and upper(enrolment_no) = any($2::text[])', [institutionId, wantedNos.map((n) => n.toUpperCase())])).rows.map((x) => x.n as string),
      ),
    );
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const dob = isoDate(r['Date of Birth']);
      if (!dob) err('Date of Birth', 'A date such as 2007-08-15 or 15-08-2007');
      else if (dob > c.today) err('Date of Birth', 'Cannot be in the future');
      const admittedOn = isoDate(r['Admission Date']);
      if (!admittedOn) err('Admission Date', 'A date such as 2026-07-01 or 01-07-2026');
      const gender = GENDERS[str(r.Gender).toUpperCase()];
      if (!gender) err('Gender', 'Female, Male, Transgender or Undisclosed');
      const catText = str(r.Category).toUpperCase();
      const categoryId = catText ? categories.get(catText) : null;
      if (catText && !categoryId) err('Category', `"${str(r.Category)}" is not a category of your group`);
      const divText = str(r.Division).toUpperCase();
      const divisionId = divText ? divisions.get(divText) : null;
      if (divText && !divisionId) err('Division', `"${str(r.Division)}" is not a division of this batch`);
      const enrolmentNo = text(r['Enrolment No']);
      if (enrolmentNo && !RECORD_NO.test(enrolmentNo)) err('Enrolment No', 'Letters, digits, / _ or -, 2 to 40 characters');
      else if (enrolmentNo) {
        const key = enrolmentNo.toUpperCase();
        if (takenNos.has(key)) err('Enrolment No', `${enrolmentNo} is already used in this institution`);
        else if (seenNo.has(key)) err('Enrolment No', `${enrolmentNo} appears again (row ${seenNo.get(key)})`);
        seenNo.set(key, row);
      }
      let aadhaarSealed: string | undefined;
      const aadhaarText = text(r.Aadhaar);
      if (aadhaarText) {
        const a = normaliseAadhaar(aadhaarText);
        if (!a) err('Aadhaar', 'Not a valid Aadhaar number (12 digits with a valid check digit)');
        else if (seenAadhaar.has(a)) err('Aadhaar', `The same Aadhaar number is in row ${seenAadhaar.get(a)}`);
        else {
          seenAadhaar.set(a, row);
          const existing = await deps.read((tx) => deps.students.aadhaarTaken(tx, groupId, a));
          if (existing) err('Aadhaar', `Student ${existing} in your group has this Aadhaar number; enrol that record instead`);
          else aadhaarSealed = deps.students.sealAadhaar(a);
        }
      }
      const prn = text(r.PRN);
      if (prn && !RECORD_NO.test(prn)) err('PRN', 'Letters, digits, / _ or -, 2 to 40 characters');
      const givenByText = str(r['Consent Given By']).toLowerCase();
      const givenBy = givenByText === 'self' || givenByText === 'guardian' ? givenByText : null;
      if (!givenBy) err('Consent Given By', 'Self or Guardian');
      else if (givenBy === 'self' && dob) {
        const today = c.today;
        const adult = `${Number(dob.slice(0, 4)) + 18}${dob.slice(4)}`;
        if (adult > today) err('Consent Given By', 'Under 18: consent must come from a guardian (DPDP Act)');
      }
      const guardianName = str(r['Guardian Name']);
      const student = ST.studentCreate.omit({ institutionId: true, aadhaar: true }).safeParse({
        firstName: str(r['First Name']),
        middleName: str(r['Middle Name']) || null,
        lastName: str(r['Last Name']) || null,
        dateOfBirth: dob ?? '',
        gender: gender ?? 'undisclosed',
        categoryId: categoryId ?? null,
        email: str(r.Email) || null,
        mobile: text(r.Mobile) || null,
        abcId: text(r['ABC ID']) || null,
        consent: { noticeVersion: text(r['Consent Notice Version']), givenBy: givenBy ?? 'self', ...(givenBy === 'guardian' && guardianName ? { guardianName } : {}) },
      });
      if (!student.success) {
        for (const i of student.error.issues) {
          const key = String(i.path.at(-1));
          if (key === 'dateOfBirth' || key === 'gender') continue;
          err(issueColumn[key] ?? 'First Name', cap(i.message));
        }
      }
      let guardian: ST.ImportedStudent['guardian'];
      const relation = str(r['Guardian Relation']);
      if (relation || guardianName || text(r['Guardian Mobile']) || str(r['Guardian Email'])) {
        const g = ST.guardianCreate.safeParse({ relation, name: guardianName, mobile: text(r['Guardian Mobile']) || null, email: str(r['Guardian Email']) || null, isPrimary: true });
        if (g.success) guardian = g.data;
        else for (const i of g.error.issues) err(i.path[0] === 'mobile' ? 'Guardian Mobile' : i.path[0] === 'email' ? 'Guardian Email' : (issueColumn[String(i.path[0])] ?? 'Guardian Name'), cap(i.message));
      }
      let education: ST.ImportedStudent['education'];
      const prev = ['Previous Level', 'Previous Qualification', 'Previous Board or University', 'Previous Institution', 'Previous Year of Passing', 'Previous Marks Obtained', 'Previous Marks Max'];
      if (prev.some((h) => str(r[h]))) {
        const level = LEVELS[str(r['Previous Level']).toUpperCase()];
        if (!level) err('Previous Level', 'Secondary, Higher secondary, Diploma, Undergraduate, Postgraduate, Doctorate or Other');
        const num = (h: string) => (str(r[h]) ? decimal(r[h]) : null);
        const required = ['Previous Qualification', 'Previous Board or University'].filter((h) => str(r[h]).length < 2);
        for (const h of required) err(h, 'Required with previous education, at least 2 characters');
        const year = num('Previous Year of Passing');
        if (year === null || !Number.isInteger(year) || year < 1950 || year > 2200) err('Previous Year of Passing', 'A year such as 2025');
        const e = ST.educationCreate.safeParse({
          level: level ?? 'other',
          qualification: str(r['Previous Qualification']),
          boardOrUniversity: str(r['Previous Board or University']),
          institutionName: str(r['Previous Institution']) || null,
          yearOfPassing: num('Previous Year of Passing') ?? 0,
          marksObtained: num('Previous Marks Obtained'),
          marksMax: num('Previous Marks Max'),
        });
        if (e.success) education = e.data;
        else for (const i of e.error.issues.filter((x) => !['qualification', 'boardOrUniversity', 'yearOfPassing', 'level'].includes(String(x.path[0])))) err(issueColumn[String(i.path[0])] ?? 'Previous Qualification', cap(i.message));
      }
      if (errors.length > before || !student.success) continue;
      const person = `${student.data.firstName.toLowerCase()}|${(student.data.lastName ?? '').toLowerCase()}|${dob}`;
      if (seenPerson.has(person)) warnings.push({ row, column: 'First Name', message: `Same name and date of birth as row ${seenPerson.get(person)}` });
      seenPerson.set(person, row);
      const same = await deps.read(
        async (tx) =>
          (
            await tx.query(
              `select student_no from stu.students where group_id = $1 and lower(first_name) = lower($2) and lower(coalesce(last_name, '')) = lower($3) and date_of_birth = $4
                  and ($5::text is null or mobile = $5) limit 1`,
              [groupId, student.data.firstName, student.data.lastName ?? '', dob, student.data.mobile ?? null],
            )
          ).rows[0]?.student_no as string | undefined,
      );
      if (same) warnings.push({ row, column: 'First Name', message: `Student ${same} has the same name and date of birth${student.data.mobile ? ' and mobile' : ''}; check this is a different person` });
      payload.push({
        student: { ...student.data, ...(aadhaarSealed ? { aadhaarSealed } : {}) },
        guardian,
        education,
        enrolment: { divisionId: divisionId ?? null, admittedOn: admittedOn!, ...(enrolmentNo ? { enrolmentNo } : {}), prn: prn || null },
      });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.students.importStudents(access, ctx.batchId, payload as ST.ImportedStudent[], after);
  },
};

// ------------------------------------------------------------------ EM-v1: faculty and staff

const EM_HEADERS = [
  'Employee Code', 'Full Name', 'Email', 'Mobile', 'Category', 'Employment Type', 'Designation', 'Department', 'Joining Date', 'Approval Ref',
  'Weekly Hours', 'Prior Experience Months', 'Role',
  'Qualification Level', 'Qualification', 'Qualification Subject', 'Awarded By', 'Qualification Year', 'Qualification Grade',
];
const CATEGORIES: Record<string, 'teaching' | 'non_teaching'> = { TEACHING: 'teaching', 'NON-TEACHING': 'non_teaching', 'NON TEACHING': 'non_teaching', NONTEACHING: 'non_teaching' };
const EMPLOYMENT: Record<string, 'permanent' | 'probation' | 'contract' | 'visiting' | 'adhoc'> = {
  PERMANENT: 'permanent', PROBATION: 'probation', CONTRACT: 'contract', CONTRACTUAL: 'contract', VISITING: 'visiting', ADHOC: 'adhoc', 'AD HOC': 'adhoc', 'AD-HOC': 'adhoc',
};
const QUAL_LEVELS: Record<string, string> = {
  DOCTORATE: 'doctorate', PHD: 'doctorate', 'PH.D.': 'doctorate', MPHIL: 'mphil', 'M.PHIL.': 'mphil', POSTGRADUATE: 'postgraduate', PG: 'postgraduate',
  GRADUATE: 'graduate', UG: 'graduate', DIPLOMA: 'diploma', 'ELIGIBILITY TEST': 'eligibility_test', NET: 'eligibility_test', SET: 'eligibility_test', OTHER: 'other',
};
const EMPLOYEE_CODE = /^[A-Za-z0-9/_-]{1,32}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MOBILE = /^\+?[0-9]{10,15}$/;

async function staffContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.hr.importContext(tx, access, ctx.institutionId));
}

export const STAFF: TemplateDef = {
  code: 'EM-v1',
  title: 'Faculty and staff',
  sheet: 'Staff',
  permissions: ['hrm.staff.manage'],
  contextKeys: ['institutionId'],
  headers: EM_HEADERS,
  required: ['Employee Code', 'Full Name', 'Email', 'Category', 'Employment Type', 'Designation', 'Joining Date'],

  async owner(access, ctx, deps) {
    const c = await staffContext(access, ctx, deps);
    return c.target;
  },

  async build(access, ctx, deps) {
    const c = await staffContext(access, ctx, deps);
    const col = (h: string) => EM_HEADERS.indexOf(h);
    return {
      ...c.target,
      fileName: `staff-${safeName(c.institution.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 3001,
          widths: EM_HEADERS.map((h) => (['Full Name', 'Email', 'Designation', 'Qualification', 'Awarded By'].includes(h) ? 24 : 14)),
          lists: [
            { col: col('Category'), values: ['Teaching', 'Non-teaching'] },
            { col: col('Employment Type'), values: ['Permanent', 'Probation', 'Contract', 'Visiting', 'Adhoc'] },
            ...(c.departments.length ? [{ col: col('Department'), values: c.departments.map((d) => d.code) }] : []),
            ...(c.roles.length ? [{ col: col('Role'), values: c.roles.map((r) => r.code) }] : []),
            { col: col('Qualification Level'), values: ['Doctorate', 'MPhil', 'Postgraduate', 'Graduate', 'Diploma', 'Eligibility test', 'Other'] },
          ],
          rows: [EM_HEADERS],
        },
        {
          name: 'How to fill',
          widths: [26, 100],
          rows: [
            ['Institution', `${c.institution.code} · ${c.institution.name}`],
            ['One row', 'One staff member who has no staff profile in this institution yet.'],
            ['Email', 'Their sign-in. A person who already has an account is linked to it; anyone else gets a new account and an email to set a password.'],
            ['Role', `What they can do in the system: in their department when one is given, otherwise across this institution. Required for a new account; for an existing account it is added if they do not have it. One of: ${c.roles.map((r) => `${r.code} (${r.name})`).join(', ') || 'no roles are set up'}`],
            ['Category', 'Teaching or Non-teaching.'],
            ['Employment Type', 'Permanent, Probation, Contract, Visiting or Adhoc.'],
            ['Department', c.departments.length ? `Optional. One of: ${c.departments.map((d) => `${d.code} (${d.name})`).join(', ')}` : 'No departments are set up; leave empty.'],
            ['Joining Date', 'A date, or typed as YYYY-MM-DD or DD-MM-YYYY.'],
            ['Weekly Hours', 'Optional: expected teaching hours a week, 0 to 60, in half hours.'],
            ['Prior Experience Months', 'Optional: experience before joining, in months.'],
            ['Qualification', 'Optional: the highest qualification. Level, Qualification (the degree), Awarded By and Year together. HR verifies it later.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await staffContext(access, ctx, deps);
    const institutionId = c.target.institutionId;
    const departments = new Map(c.departments.map((d) => [d.code.toUpperCase(), d.id]));
    const roles = new Map(c.roles.map((r) => [r.code.toUpperCase(), r]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedStaff[] = [];
    const codes = rows.map((r) => str(r.cells['Employee Code']).toUpperCase()).filter(Boolean);
    const takenCodes = new Set(
      await deps.read(async (tx) =>
        (await tx.query('select upper(employee_code) as c from hrm.staff where institution_id = $1 and upper(employee_code) = any($2::text[])', [institutionId, codes])).rows.map((x) => x.c as string),
      ),
    );
    const emails = rows.map((r) => str(r.cells.Email).toLowerCase()).filter(Boolean);
    const accounts = await deps.read((tx) => deps.hr.importAccounts(tx, institutionId, emails));
    const grant = new Map<string, string | null>();
    const grantProblem = async (roleId: string, departmentId: string | null, newAccount: boolean) => {
      const key = `${roleId}|${departmentId}|${newAccount}`;
      const target = { ...c.target, ...(departmentId ? { departmentId } : {}) };
      if (!grant.has(key)) grant.set(key, await deps.read((tx) => deps.hr.roleGrantProblem(tx, access, roleId, target, newAccount)));
      return grant.get(key)!;
    };
    const seenCode = new Map<string, number>();
    const seenEmail = new Map<string, number>();
    const today = c.today;
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const code = str(r['Employee Code']);
      if (!EMPLOYEE_CODE.test(code)) err('Employee Code', 'Letters, digits, / _ or -, up to 32 characters');
      else if (takenCodes.has(code.toUpperCase())) err('Employee Code', `${code} is already used in this institution`);
      else if (seenCode.has(code.toUpperCase())) err('Employee Code', `${code} appears again (row ${seenCode.get(code.toUpperCase())})`);
      if (code) seenCode.set(code.toUpperCase(), seenCode.get(code.toUpperCase()) ?? row);
      const name = str(r['Full Name']);
      if (name.length < 2 || name.length > 200) err('Full Name', '2 to 200 characters');
      const email = str(r.Email).toLowerCase();
      const account = accounts.get(email);
      if (!EMAIL.test(email) || email.length > 254) err('Email', 'Not an email address');
      else if (seenEmail.has(email)) err('Email', `${email} appears again (row ${seenEmail.get(email)})`);
      else if (account?.staffCode) err('Email', `This person already has a staff profile here (${account.staffCode})`);
      else if (account?.studentOnly) err('Email', 'This account belongs to a student');
      if (email) seenEmail.set(email, seenEmail.get(email) ?? row);
      const mobile = str(r.Mobile).replace(/[\s-]/g, '');
      if (mobile && !MOBILE.test(mobile)) err('Mobile', '10 to 15 digits, optionally starting with +');
      const category = CATEGORIES[str(r.Category).toUpperCase()];
      if (!category) err('Category', 'Teaching or Non-teaching');
      const employment = EMPLOYMENT[str(r['Employment Type']).toUpperCase()];
      if (!employment) err('Employment Type', 'Permanent, Probation, Contract, Visiting or Adhoc');
      const designation = str(r.Designation);
      if (designation.length < 2 || designation.length > 100) err('Designation', '2 to 100 characters');
      const deptText = str(r.Department).toUpperCase();
      const departmentId = deptText ? departments.get(deptText) : null;
      if (deptText && !departmentId) err('Department', `"${str(r.Department)}" is not a department of this institution`);
      const joinedOn = isoDate(r['Joining Date']);
      if (!joinedOn) err('Joining Date', 'A date such as 2026-07-01 or 01-07-2026');
      else if (joinedOn < '1950-01-01') err('Joining Date', 'Too far in the past');
      else if (joinedOn > today) warnings.push({ row, column: 'Joining Date', message: 'In the future: the profile is created now' });
      const approvalRef = str(r['Approval Ref']);
      if (approvalRef && (approvalRef.length < 2 || approvalRef.length > 100)) err('Approval Ref', '2 to 100 characters');
      const hoursText = str(r['Weekly Hours']);
      const hours = hoursText ? decimal(r['Weekly Hours']) : null;
      if (hoursText && (hours === null || hours < 0 || hours > 60 || !Number.isInteger(hours * 2))) err('Weekly Hours', 'From 0 to 60, in half hours');
      const priorText = str(r['Prior Experience Months']);
      const prior = priorText ? decimal(r['Prior Experience Months']) : 0;
      if (prior === null || !Number.isInteger(prior) || prior < 0 || prior > 600) err('Prior Experience Months', 'Whole months, 0 to 600');
      const roleText = str(r.Role).toUpperCase();
      const role = roleText ? roles.get(roleText) : undefined;
      if (roleText && !role) err('Role', `"${str(r.Role)}" is not a role you can give here`);
      else if (!role && !account && EMAIL.test(email)) err('Role', 'Required: this email has no account yet, and a new account needs a role');
      else if (role) {
        const already = account?.roleKeys.includes(`${role.id}:${departmentId ?? institutionId}`);
        const problem = already || departmentId === undefined ? null : await grantProblem(role.id, departmentId ?? null, !account);
        if (problem) err('Role', problem);
        else if (already) warnings.push({ row, column: 'Role', message: `Already has ${role.name} ${departmentId ? 'in this department' : 'here'}` });
      }
      let qualification: ImportedStaff['qualification'];
      const qualCols = ['Qualification Level', 'Qualification', 'Qualification Subject', 'Awarded By', 'Qualification Year', 'Qualification Grade'];
      if (qualCols.some((h) => str(r[h]))) {
        const level = QUAL_LEVELS[str(r['Qualification Level']).toUpperCase()];
        if (!level) err('Qualification Level', 'Doctorate, MPhil, Postgraduate, Graduate, Diploma, Eligibility test or Other');
        const degree = str(r.Qualification);
        if (degree.length < 2 || degree.length > 120) err('Qualification', 'Required with a qualification, 2 to 120 characters');
        const awardedBy = str(r['Awarded By']);
        if (awardedBy.length < 2 || awardedBy.length > 200) err('Awarded By', 'Required with a qualification: the university or body, 2 to 200 characters');
        const year = decimal(r['Qualification Year']);
        if (year === null || !Number.isInteger(year) || year < 1950 || year > Number(today.slice(0, 4))) err('Qualification Year', 'A year such as 2015, not in the future');
        const subject = str(r['Qualification Subject']);
        if (subject.length > 120) err('Qualification Subject', 'At most 120 characters');
        const grade = str(r['Qualification Grade']);
        if (grade.length > 40) err('Qualification Grade', 'At most 40 characters');
        if (level && year !== null) qualification = { level, degree, subject: subject || null, awardedBy, year, grade: grade || null };
      }
      if (errors.length > before) continue;
      if (account && account.name.trim().toLowerCase() !== name.toLowerCase()) {
        warnings.push({ row, column: 'Email', message: `This email's account is named "${account.name}"; the profile is linked to that account and the name is not changed` });
      }
      payload.push({
        email,
        name,
        mobile: mobile || null,
        roleId: role && !account?.roleKeys.includes(`${role.id}:${departmentId ?? institutionId}`) ? role.id : null,
        staff: {
          employeeCode: code,
          departmentId: departmentId ?? null,
          category: category!,
          employment: employment!,
          designation,
          joinedOn: joinedOn!,
          approvalRef: approvalRef || null,
          expectedWeeklyHours: hours,
          priorExperienceMonths: prior!,
        },
        ...(qualification ? { qualification } : {}),
      });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.hr.importStaff(access, ctx.institutionId, payload as ImportedStaff[], after);
  },
};

// ------------------------------------------------------------------ SB-v1: subjects and curriculum

const SB_HEADERS = [
  'Period No', 'Subject Code', 'Subject Name', 'Subject Type', 'Credits', 'Lecture Hours', 'Tutorial Hours', 'Practical Hours', 'Department',
  'Elective', 'Elective Group', 'Credits Override', 'Units', 'Course Outcomes',
];
const SUBJECT_TYPES: Record<string, string> = {
  THEORY: 'theory', PRACTICAL: 'practical', 'THEORY AND PRACTICAL': 'theory_practical', 'THEORY + PRACTICAL': 'theory_practical', 'THEORY_PRACTICAL': 'theory_practical',
  PROJECT: 'project', INTERNSHIP: 'internship', SEMINAR: 'seminar', FIELDWORK: 'fieldwork', 'FIELD WORK': 'fieldwork', OTHER: 'other',
};
const SUBJECT_TYPE_LIST = 'Theory, Practical, Theory and practical, Project, Internship, Seminar, Fieldwork or Other';
const YES_NO: Record<string, boolean> = { YES: true, Y: true, TRUE: true, NO: false, N: false, FALSE: false };
const SUBJECT_CODE = /^[A-Za-z0-9_.-]{2,40}$/;
const OUTCOME_CODE = /^[A-Za-z0-9_.-]{1,16}$/;
const ELECTIVE_GROUP = /^[A-Za-z0-9 _-]{1,40}$/;
const BLOOMS = ['remember', 'understand', 'apply', 'analyse', 'evaluate', 'create'];
/** Items separated by | or new lines, with any "1." or "1)" numbering in front taken off. */
const items = (v: Cell) =>
  str(v)
    .split(/\r?\n|\|/)
    .map((x) => x.trim().replace(/^\d{1,2}\s*[.)]\s*/, ''))
    .filter(Boolean);

/** "Journal entries (10)" or "Journal entries (10 h)": a unit with its planned hours. */
export function parseUnit(s: string): { title: string; plannedHours: number | null } | string {
  const m = /^(.*?)\s*\((\d+(?:\.\d)?)\s*(?:h|hrs?|hours?)?\)$/i.exec(s);
  const title = (m ? m[1] : s).trim();
  if (title.length < 2 || title.length > 300) return `"${s.slice(0, 40)}": a unit title is 2 to 300 characters`;
  const hours = m ? Number(m[2]) : null;
  if (hours !== null && hours > 500) return `"${title.slice(0, 40)}": at most 500 hours`;
  return { title, plannedHours: hours };
}

/** "CO1: Records transactions [Apply]": a course outcome with an optional Bloom level. */
export function parseOutcome(s: string): { code: string; statement: string; bloomLevel: string | null } | string {
  const m = /^([A-Za-z0-9_.-]{1,16})\s*[:–-]\s*(.+)$/.exec(s);
  if (!m) return `"${s.slice(0, 40)}": write it as CO1: statement`;
  let statement = m[2].trim();
  let bloomLevel: string | null = null;
  const b = /\s*\[([A-Za-z]+)\]$/.exec(statement);
  if (b) {
    bloomLevel = b[1].toLowerCase().replace('analyze', 'analyse');
    if (!BLOOMS.includes(bloomLevel)) return `${m[1]}: [${b[1]}] is not a Bloom level (${BLOOMS.map(cap).join(', ')})`;
    statement = statement.slice(0, b.index).trim();
  }
  if (statement.length < 5 || statement.length > 2000) return `${m[1]}: the statement is 5 to 2000 characters`;
  return { code: m[1], statement, bloomLevel };
}

async function curriculumContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.curriculum.importContext(tx, access, ctx.programmeVersionId));
}

export const CURRICULUM: TemplateDef = {
  code: 'SB-v1',
  title: 'Subjects and curriculum',
  sheet: 'Curriculum',
  permissions: ['acad.programme.manage'],
  contextKeys: ['programmeVersionId'],
  headers: SB_HEADERS,
  required: ['Period No', 'Subject Code'],

  async owner(access, ctx, deps) {
    const c = await curriculumContext(access, ctx, deps);
    return { groupId: c.target.groupId, institutionId: c.target.institutionId };
  },

  async build(access, ctx, deps) {
    const c = await curriculumContext(access, ctx, deps);
    const col = (h: string) => SB_HEADERS.indexOf(h);
    return {
      groupId: c.target.groupId,
      institutionId: c.target.institutionId,
      fileName: `curriculum-${safeName(c.programme.code)}-${safeName(c.version.label)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 1001,
          widths: SB_HEADERS.map((h) => (h === 'Units' || h === 'Course Outcomes' ? 60 : h === 'Subject Name' ? 30 : 12)),
          lists: [
            { col: col('Subject Type'), values: ['Theory', 'Practical', 'Theory and practical', 'Project', 'Internship', 'Seminar', 'Fieldwork', 'Other'] },
            { col: col('Elective'), values: ['No', 'Yes'] },
            ...(c.departments.length ? [{ col: col('Department'), values: c.departments.map((d) => d.code) }] : []),
          ],
          rows: [SB_HEADERS],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Programme', `${c.programme.code} · ${c.programme.name}, version ${c.version.label} (${c.version.periodCount} ${c.version.periodWord.toLowerCase()}s)`],
            ['One row', 'One subject in one period. The same subject may appear in more than one period.'],
            ['Period No', `1 to ${c.version.periodCount}. A period with no entry yet is added as "${c.version.periodWord} N".`],
            ['Subject Code', 'A subject already set up in the institution is used as it is (its name, type, credits and hours are not changed). A new code makes a new subject: then give Subject Name and Subject Type.'],
            ['Subject Type', SUBJECT_TYPE_LIST],
            ['Hours', 'Lecture, tutorial and practical hours a week, 0 to 40.'],
            ['Department', c.departments.length ? `Optional, for a new subject. One of: ${c.departments.map((d) => `${d.code} (${d.name})`).join(', ')}` : 'No departments are set up; leave empty.'],
            ['Elective', 'Yes or No. Only electives have an Elective Group (students choose one subject from each group).'],
            ['Credits Override', 'Optional: credits for this programme when they differ from the subject’s own.'],
            ['Units', 'Optional, for a subject with no syllabus yet: units in order, separated by | or on new lines in the cell, each with its planned hours in brackets, such as: Basics of accounting (12) | Final accounts (15)'],
            ['Course Outcomes', 'Optional: separated by | or new lines, each as CO1: statement, with a Bloom level in square brackets if you like, such as: CO1: Records business transactions in the journal [Apply]'],
            ['Draft only', 'The programme version must be a draft. Once published, its curriculum is fixed.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await curriculumContext(access, ctx, deps);
    if (c.version.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', `The programme version is ${c.version.status}; only a draft can change`);
    const existing = new Map(c.subjects.map((x) => [x.code.toUpperCase(), x]));
    const departments = new Map(c.departments.map((d) => [d.code.toUpperCase(), d.id]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedCurriculum[] = [];
    const placed = new Map<string, number>();
    const created = new Map<string, number>();
    const withUnits = new Map<string, number>();
    const outcomes = new Map<string, number>();
    const canManage = new Map<string, boolean>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const periodNo = decimal(r['Period No']);
      if (periodNo === null || !Number.isInteger(periodNo) || periodNo < 1 || periodNo > c.version.periodCount) err('Period No', `A whole number from 1 to ${c.version.periodCount}`);
      const code = str(r['Subject Code']);
      const key = code.toUpperCase();
      if (!SUBJECT_CODE.test(code)) err('Subject Code', 'Letters, digits, _ . or -, 2 to 40 characters');
      const subject = existing.get(key);
      const name = str(r['Subject Name']);
      const typeText = str(r['Subject Type']);
      const type = typeText ? SUBJECT_TYPES[typeText.toUpperCase()] : undefined;
      if (typeText && !type) err('Subject Type', SUBJECT_TYPE_LIST);
      const num = (h: string, max: number, message: string) => {
        if (!str(r[h])) return null;
        const n = decimal(r[h]);
        if (n === null || n < 0 || n > max || !twoDp(n)) {
          err(h, message);
          return null;
        }
        return n;
      };
      const credits = num('Credits', 60, 'From 0 to 60');
      const ltp: Record<string, number> = {};
      for (const [h, k] of [['Lecture Hours', 'lecture'], ['Tutorial Hours', 'tutorial'], ['Practical Hours', 'practical']] as const) {
        const n = num(h, 40, 'From 0 to 40 hours a week');
        if (n !== null) ltp[k] = n;
      }
      const deptText = str(r.Department).toUpperCase();
      const departmentId = deptText ? departments.get(deptText) : null;
      if (deptText && !departmentId) err('Department', `"${str(r.Department)}" is not a department of this institution`);
      let newSubject: ImportedCurriculum['newSubject'];
      if (subject) {
        if (subject.status !== 'active') err('Subject Code', `${subject.code} is inactive; make it active first`);
        const differs = (name && name !== subject.name) || (type && type !== subject.subjectType) || (credits !== null && credits !== subject.credits);
        if (differs) warnings.push({ row, column: 'Subject Code', message: `${subject.code} already exists as "${subject.name}"; it is used as it is, without changing its name, type or credits` });
      } else if (SUBJECT_CODE.test(code) && !created.has(key)) {
        if (name.length < 2 || name.length > 300) err('Subject Name', 'Required for a new subject, 2 to 300 characters');
        if (!type) err('Subject Type', `Required for a new subject: ${SUBJECT_TYPE_LIST}`);
        const dept = departmentId ?? null;
        const k = String(dept);
        if (!canManage.has(k)) canManage.set(k, access.has('acad.subject.manage', { groupId: c.target.groupId, institutionId: c.target.institutionId, departmentId: dept }));
        if (!canManage.get(k)) err('Subject Code', `${code} is a new subject, and you cannot add subjects${dept ? ' in this department' : ' here'}`);
        if (type) newSubject = { name, subjectType: type, credits: credits ?? 0, ltpHours: ltp, departmentId: dept };
      }
      const electiveText = str(r.Elective).toUpperCase();
      const isElective = electiveText ? YES_NO[electiveText] : false;
      if (isElective === undefined) err('Elective', 'Yes or No');
      const group = str(r['Elective Group']);
      if (group && !isElective) err('Elective Group', 'Only for electives');
      else if (group && !ELECTIVE_GROUP.test(group)) err('Elective Group', 'Letters, digits, spaces, _ or -, up to 40 characters');
      const creditsOverride = num('Credits Override', 60, 'From 0 to 60');
      const units: ImportedCurriculum['units'] = [];
      const unitItems = items(r.Units);
      if (unitItems.length > 50) err('Units', 'At most 50 units');
      for (const u of unitItems.slice(0, 50)) {
        const p = parseUnit(u);
        if (typeof p === 'string') err('Units', p);
        else units.push(p);
      }
      let addUnits = units.length > 0;
      if (addUnits && subject?.hasUnits) {
        warnings.push({ row, column: 'Units', message: `${subject.code} already has a syllabus; these units are not added` });
        addUnits = false;
      } else if (addUnits && withUnits.has(key)) {
        warnings.push({ row, column: 'Units', message: `Units for ${code} are taken from row ${withUnits.get(key)}; these are not added` });
        addUnits = false;
      }
      const cos: ImportedCurriculum['outcomes'] = [];
      for (const o of items(r['Course Outcomes'])) {
        const p = parseOutcome(o);
        if (typeof p === 'string') {
          err('Course Outcomes', p);
          continue;
        }
        if (!OUTCOME_CODE.test(p.code)) err('Course Outcomes', `${p.code}: up to 16 letters, digits, _ . or -`);
        const k = `${key}|${p.code.toUpperCase()}`;
        if ((subject && c.outcomes.has(`${subject.id}|${p.code.toUpperCase()}`)) || outcomes.has(k)) {
          err('Course Outcomes', `${p.code} is already an outcome of ${code} in this version${outcomes.has(k) ? ` (row ${outcomes.get(k)})` : ''}`);
          continue;
        }
        outcomes.set(k, row);
        cos.push(p);
      }
      if (errors.length > before) continue;
      const placeKey = `${periodNo}|${key}`;
      if ((subject && c.placed.has(`${periodNo}|${subject.id}`)) || placed.has(placeKey)) {
        err('Subject Code', `${code} is already in period ${periodNo}${placed.has(placeKey) ? ` (row ${placed.get(placeKey)})` : ''}`);
        continue;
      }
      placed.set(placeKey, row);
      if (newSubject) created.set(key, row);
      if (addUnits) withUnits.set(key, row);
      payload.push({
        periodNo: periodNo!,
        subjectCode: subject?.code ?? code,
        ...(newSubject ? { newSubject } : {}),
        isElective: !!isElective,
        electiveGroup: group || null,
        creditsOverride,
        units: addUnits ? units : [],
        outcomes: cos,
      });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.curriculum.importCurriculum(access, ctx.programmeVersionId, payload as ImportedCurriculum[], after);
  },
};

// ------------------------------------------------------------------ FB-v1: feedback questions

const FB_HEADERS = ['Form Code', 'Form Name', 'Form Kind', 'Question Code', 'Question Text', 'Question Type', 'Mandatory', 'Rating Scale', 'Options', 'Help Text'];
const FORM_KINDS: Record<string, string> = { LECTURE: 'lecture', SUBJECT: 'subject', FACULTY: 'faculty', COURSE: 'course', INSTITUTIONAL: 'institutional' };
const Q_TYPES: Record<string, FB.Question['type']> = {
  RATING: 'rating', MCQ: 'single', SINGLE: 'single', MULTI: 'multi', MSQ: 'multi', YESNO: 'yesno', 'YES/NO': 'yesno', TEXT: 'long', LONG: 'long', SHORT: 'short',
};
const FORM_CODE = /^[A-Za-z0-9_-]{2,20}$/;
const QUESTION_CODE = /^[A-Za-z0-9_-]{1,20}$/;

/** Blank or "Likert-5" for the standard five-point scale, or points such as "5=Excellent | 4=Good | 3=Fair". */
export function parseScale(v: Cell): FB.Question['scale'] | string {
  const t = str(v);
  if (!t || /^likert[- ]?5$/i.test(t)) return LIKERT_5;
  const points: { value: number; label: string }[] = [];
  for (const item of t.split(/\r?\n|\|/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(-?\d{1,2})\s*[=:]\s*(.{1,60})$/.exec(item);
    if (!m || Math.abs(Number(m[1])) > 10) return `"${item.slice(0, 30)}": write points as 5=Excellent | 4=Good, values from -10 to 10`;
    points.push({ value: Number(m[1]), label: m[2].trim() });
  }
  if (points.length < 2 || points.length > 11) return 'A scale has 2 to 11 points';
  if (new Set(points.map((p) => p.value)).size !== points.length) return 'Each point needs its own value';
  return points;
}

interface ImportedQuestionRow {
  formCode: string;
  formName: string;
  kind: string | null;
  question: FB.Question;
}

async function feedbackContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.feedback.importContext(tx, access, ctx.institutionId));
}

export const FEEDBACK: TemplateDef = {
  code: 'FB-v1',
  title: 'Feedback questions',
  sheet: 'Questions',
  permissions: ['fbk.form.manage'],
  contextKeys: ['institutionId'],
  headers: FB_HEADERS,
  required: ['Form Code', 'Form Name', 'Question Code', 'Question Text', 'Question Type', 'Mandatory'],

  async owner(access, ctx, deps) {
    return (await feedbackContext(access, ctx, deps)).target;
  },

  async build(access, ctx, deps) {
    const c = await feedbackContext(access, ctx, deps);
    const col = (h: string) => FB_HEADERS.indexOf(h);
    return {
      ...c.target,
      fileName: `feedback-questions-${safeName(c.institution.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 2001,
          widths: [12, 28, 14, 12, 60, 12, 10, 30, 40, 40],
          lists: [
            { col: col('Form Kind'), values: ['Lecture', 'Subject', 'Faculty', 'Course', 'Institutional'] },
            { col: col('Question Type'), values: ['RATING', 'MCQ', 'MULTI', 'YESNO', 'TEXT', 'SHORT'] },
            { col: col('Mandatory'), values: ['Yes', 'No'] },
          ],
          rows: [FB_HEADERS],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Institution', `${c.institution.code} · ${c.institution.name}`],
            ['One row', 'One question. Rows with the same Form Code make one form, in the order of the rows; give every question the form should have.'],
            ['Form Code', 'A new code makes a new form (give its Form Kind). An existing code changes that form: its draft takes these questions, or, if it has no draft, a new draft version starts with them. Published versions never change.'],
            ['Existing forms', c.forms.length ? c.forms.map((f) => `${f.code} (${f.name})`).join(', ') : 'None yet.'],
            ['Form Kind', 'Lecture, Subject, Faculty, Course or Institutional. Needed for a new form only.'],
            ['Question Type', 'RATING (a scale), MCQ (one choice), MULTI (several choices), YESNO, TEXT (a long answer) or SHORT (a short answer).'],
            ['Rating Scale', 'For RATING only. Empty or Likert-5 for Excellent (5) to Poor (1), or your own points such as 5=Strongly agree | 4=Agree | 3=Neutral | 2=Disagree | 1=Strongly disagree'],
            ['Options', 'For MCQ and MULTI only: 2 to 20 options separated by |'],
            ['After importing', 'Forms stay drafts: preview them and publish from the feedback forms page.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await feedbackContext(access, ctx, deps);
    const existing = new Map(c.forms.map((f) => [f.code.toUpperCase(), f]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedQuestionRow[] = [];
    const forms = new Map<string, { row: number; name: string; kind: string | null; codes: Map<string, number>; count: number }>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const formCode = str(r['Form Code']);
      const key = formCode.toUpperCase();
      const formName = str(r['Form Name']);
      const kindText = str(r['Form Kind']);
      const kind = kindText ? FORM_KINDS[kindText.toUpperCase()] : null;
      if (!FORM_CODE.test(formCode)) err('Form Code', 'Letters, digits, _ or -, 2 to 20 characters');
      if (formName.length < 2 || formName.length > 200) err('Form Name', '2 to 200 characters');
      if (kindText && !kind) err('Form Kind', 'Lecture, Subject, Faculty, Course or Institutional');
      const known = existing.get(key);
      let form = forms.get(key);
      if (FORM_CODE.test(formCode) && !form) {
        if (!known && !kindText) err('Form Kind', `Required: ${formCode} is a new form`);
        if (known && kind && kind !== known.kind) err('Form Kind', `${known.code} is a ${known.kind} form; its kind cannot change`);
        if (known && errors.length === before) {
          warnings.push({
            row,
            column: 'Form Code',
            message: known.draftId
              ? `${known.code} has a draft: its questions are replaced by the questions in this file`
              : `${known.code} is published: version ${known.lastNo + 1} starts as a draft with the questions in this file`,
          });
          if (formName && formName !== known.name) warnings.push({ row, column: 'Form Name', message: `${known.code} is named "${known.name}"; the name is not changed` });
        }
        if (errors.length === before) {
          form = { row, name: formName, kind: kind ?? null, codes: new Map(), count: 0 };
          forms.set(key, form);
        }
      } else if (form) {
        if (formName && formName !== form.name) err('Form Name', `Row ${form.row} names ${formCode} "${form.name}"`);
        if (kind && form.kind && kind !== form.kind) err('Form Kind', `Row ${form.row} gives ${formCode} another kind`);
      }
      const qCode = str(r['Question Code']);
      if (!QUESTION_CODE.test(qCode)) err('Question Code', 'Letters, digits, _ or -, up to 20 characters');
      else if (form?.codes.has(qCode.toUpperCase())) err('Question Code', `${qCode} appears again in ${formCode} (row ${form.codes.get(qCode.toUpperCase())})`);
      const text = str(r['Question Text']);
      if (text.length < 1 || text.length > 1000) err('Question Text', '1 to 1,000 characters');
      const type = Q_TYPES[str(r['Question Type']).toUpperCase()];
      if (!type) err('Question Type', 'RATING, MCQ, MULTI, YESNO, TEXT or SHORT');
      const mandatory = YES_NO[str(r.Mandatory).toUpperCase()];
      if (mandatory === undefined) err('Mandatory', 'Yes or No');
      const scaleText = str(r['Rating Scale']);
      let scale: FB.Question['scale'];
      if (type === 'rating') {
        const p = parseScale(r['Rating Scale']);
        if (typeof p === 'string') err('Rating Scale', p);
        else scale = p;
      } else if (scaleText && type) err('Rating Scale', 'Only for RATING questions');
      const options = str(r.Options).split('|').map((x) => x.trim()).filter(Boolean);
      const choice = type === 'single' || type === 'multi';
      if (choice) {
        if (options.length < 2 || options.length > 20) err('Options', '2 to 20 options separated by |');
        else if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) err('Options', 'Each option once');
        else if (options.some((o) => o.length > 200)) err('Options', 'At most 200 characters each');
      } else if (options.length && type) err('Options', 'Only for MCQ and MULTI questions');
      const help = str(r['Help Text']);
      if (help.length > 500) err('Help Text', 'At most 500 characters');
      if (errors.length > before || !form) continue;
      form.codes.set(qCode.toUpperCase(), row);
      form.count += 1;
      if (form.count === 101) err('Question Code', `${formCode} has more than 100 questions`);
      payload.push({
        formCode: known?.code ?? formCode,
        formName: form.name,
        kind: form.kind,
        question: { code: qCode, text, type: type!, mandatory: mandatory!, ...(help ? { help } : {}), ...(choice ? { options } : {}), ...(scale ? { scale } : {}) },
      });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    const forms = new Map<string, { code: string; name: string; kind: string | null; questions: FB.Question[] }>();
    for (const r of payload as ImportedQuestionRow[]) {
      const key = r.formCode.toUpperCase();
      const f = forms.get(key) ?? { code: r.formCode, name: r.formName, kind: r.kind, questions: [] };
      f.questions.push(r.question);
      forms.set(key, f);
    }
    await deps.feedback.importForms(access, ctx.institutionId, [...forms.values()], after);
  },
};

// ------------------------------------------------------------------ AT-v1: attendance back-entry

const AT_HEADERS = ['Lecture ID', 'Enrolment No', 'Status', 'Reason', 'Topic Covered'];

async function attendanceContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.attendance.importContext(tx, access, ctx.batchId));
}

export const ATTENDANCE: TemplateDef = {
  code: 'AT-v1',
  title: 'Attendance back-entry',
  sheet: 'Attendance',
  permissions: ['att.mark.own', 'att.mark.any'],
  contextKeys: ['batchId'],
  headers: AT_HEADERS,
  required: ['Lecture ID', 'Enrolment No', 'Status'],

  async owner(access, ctx, deps) {
    const c = await attendanceContext(access, ctx, deps);
    return { groupId: c.target.groupId, institutionId: c.target.institutionId };
  },

  async build(access, ctx, deps) {
    const c = await attendanceContext(access, ctx, deps);
    const how = (l: (typeof c.lectures)[number]) =>
      l.status === 'completed' ? (l.windowOpen ? 'Marked; window open' : 'Marked; window closed (correction request)') : l.windowOpen ? 'Not marked yet; window open' : 'Not marked; window closed';
    return {
      groupId: c.target.groupId,
      institutionId: c.target.institutionId,
      fileName: `attendance-${safeName(c.batch.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 20001,
          widths: [16, 18, 10, 40, 40],
          lists: c.codes.length ? [{ col: 2, values: c.codes.map((x) => x.code) }] : [],
          rows: [AT_HEADERS],
        },
        {
          name: 'Lectures',
          header: true,
          widths: [16, 12, 8, 14, 10, 40],
          rows: [['Lecture ID', 'Date', 'Start', 'Subject', 'Division', 'Marking'], ...c.lectures.slice(0, 3000).map((l) => [l.lectureNo, l.lectureDate, l.startTime, l.subjectCode, l.divisionCode ?? '', how(l)])],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Batch', `${c.batch.code} · ${c.batch.name}`],
            ['One row', 'One student in one lecture. The Lectures sheet lists the lectures of this batch you can mark that have already started.'],
            ['Status', c.codes.length ? c.codes.map((x) => `${x.code} (${x.label})`).join(', ') : 'No attendance status codes are set up yet.'],
            ['Window open', 'Marks go straight onto the register. A lecture not marked yet needs every student of its class in the file, and Topic Covered in at least one of its rows; importing completes it.'],
            ['Window closed', 'Each changed mark becomes a correction request, which needs a Reason (5 to 500 characters) and someone else’s approval. Marks that are already the same are skipped.'],
            ['Not marked, window closed', 'Such a lecture cannot be back-entered: it was never completed.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await attendanceContext(access, ctx, deps);
    const lectures = new Map(c.lectures.map((l) => [l.lectureNo.toUpperCase(), l]));
    const roster = new Map(c.roster.map((e) => [e.enrolmentNo.toUpperCase(), e]));
    const codes = new Map(c.codes.map((x) => [x.code.toUpperCase(), x.id]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedMark[] = [];
    const seen = new Map<string, number>();
    const completing = new Map<string, { row: number; given: Set<string>; topic: boolean }>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const no = str(r['Lecture ID']);
      const l = lectures.get(no.toUpperCase());
      if (!l) err('Lecture ID', no ? `${no} is not a lecture of this batch that you can mark and that has started` : 'Missing');
      const eno = str(r['Enrolment No']);
      const e = roster.get(eno.toUpperCase());
      if (!e) err('Enrolment No', eno ? `${eno} is not enrolled in this batch` : 'Missing');
      else if (l?.divisionId && e.divisionId !== l.divisionId) err('Enrolment No', `${e.enrolmentNo} is not in division ${l.divisionCode}`);
      const statusText = str(r.Status);
      const statusId = codes.get(statusText.toUpperCase());
      if (!statusId) err('Status', c.codes.length ? `Use one of ${c.codes.map((x) => x.code).join(', ')}` : 'No status codes are set up');
      const reason = str(r.Reason);
      const topic = str(r['Topic Covered']);
      if (!l || !e || errors.length > before) continue;
      const key = `${l.id}|${e.id}`;
      if (seen.has(key)) {
        err('Enrolment No', `${e.enrolmentNo} appears again for ${l.lectureNo} (row ${seen.get(key)})`);
        continue;
      }
      seen.set(key, row);
      const current = c.marks.get(key);
      if (!e.live && !current) {
        err('Enrolment No', `${e.enrolmentNo} is no longer studying and had no mark for this lecture`);
        continue;
      }
      let mode: ImportedMark['mode'];
      if (l.status === 'completed' && l.windowOpen) mode = 'mark';
      else if (l.status === 'completed') {
        mode = 'correction';
        if (current === statusId) {
          warnings.push({ row, column: 'Status', message: `Already marked ${statusText.toUpperCase()}; skipped` });
          continue;
        }
        if (!c.canRequest) err('Lecture ID', `The marking window for ${l.lectureNo} has closed, and you cannot request corrections`);
        else if (c.pending.has(key)) err('Enrolment No', `A correction for ${e.enrolmentNo} in ${l.lectureNo} is already waiting for a decision`);
        else if (reason.length < 5 || reason.length > 500) err('Reason', `The marking window for ${l.lectureNo} has closed: give a reason for the correction, 5 to 500 characters`);
      } else if (l.windowOpen) {
        mode = 'complete';
        const k = completing.get(l.id) ?? { row, given: new Set<string>(), topic: false };
        k.given.add(e.id);
        if (topic) {
          if (topic.length < 2 || topic.length > 500) err('Topic Covered', '2 to 500 characters');
          else k.topic = true;
        }
        completing.set(l.id, k);
      } else {
        err('Lecture ID', `${l.lectureNo} was never marked and its marking window has closed; it cannot be back-entered`);
        continue;
      }
      if (errors.length > before) continue;
      payload.push({ lectureId: l.id, enrolmentId: e.id, statusCodeId: statusId!, mode, reason: mode === 'correction' ? reason : null, topicCovered: mode === 'complete' && topic ? topic : null });
    }
    for (const [lectureId, k] of completing) {
      const l = c.lectures.find((x) => x.id === lectureId)!;
      const missing = c.roster.filter((e) => e.live && (!l.divisionId || e.divisionId === l.divisionId) && !k.given.has(e.id));
      if (missing.length) {
        errors.push({ row: k.row, column: 'Enrolment No', message: `${l.lectureNo} is not marked yet: every student needs a row (missing ${missing.slice(0, 5).map((m) => m.enrolmentNo).join(', ')}${missing.length > 5 ? ', …' : ''})` });
      }
      if (!k.topic) errors.push({ row: k.row, column: 'Topic Covered', message: `${l.lectureNo} is not marked yet: give the topic covered in one of its rows` });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.attendance.importMarks(access, ctx.batchId, payload as ImportedMark[], after);
  },
};

// ------------------------------------------------------------------ AR-v1: historical results

const AR_HEADERS = [
  'Enrolment No', 'Period No', 'Academic Year', 'Subject Code', 'Subject Name', 'Credits', 'Marks Obtained', 'Marks Max', 'Grade', 'Grade Points', 'Passed',
  'Period Result', 'SGPA', 'CGPA',
];
const PERIOD_RESULTS: Record<string, ImportedResult['status']> = { PASS: 'pass', P: 'pass', ATKT: 'atkt', 'A.T.K.T.': 'atkt', FAIL: 'fail', F: 'fail', WITHHELD: 'withheld', WH: 'withheld' };
const GRADE = /^[A-Za-z0-9+\-]{1,4}$/;

async function resultsContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.exams.importContext(tx, access, ctx.batchId));
}
/** A decimal within bounds with at most `dp` places, or an error message; empty is null. */
function bounded(v: Cell, min: number, max: number, dp: number): number | null | string {
  if (str(v) === '') return null;
  const n = decimal(v);
  if (n === null || n < min || n > max) return `A number from ${min} to ${max}`;
  if (Math.abs(Math.round(n * 10 ** dp) - n * 10 ** dp) > 1e-6) return `At most ${dp} decimal places`;
  return n;
}

export const RESULTS: TemplateDef = {
  code: 'AR-v1',
  title: 'Historical results',
  sheet: 'Results',
  permissions: ['exm.result.compute'],
  contextKeys: ['batchId'],
  headers: AR_HEADERS,
  required: ['Enrolment No', 'Period No', 'Academic Year', 'Subject Code', 'Grade', 'Grade Points', 'Passed', 'Period Result'],

  async owner(access, ctx, deps) {
    const c = await resultsContext(access, ctx, deps);
    return { groupId: c.target.groupId, institutionId: c.target.institutionId };
  },

  async build(access, ctx, deps) {
    const c = await resultsContext(access, ctx, deps);
    const what = (seq: number) => {
      const a = c.action(seq);
      return a.kind === 'new' ? 'No results yet: a new imported draft' : a.kind === 'replace' ? 'Imported draft: the file replaces it' : a.kind === 'revise' ? `Published imported results: the file becomes revision ${a.revision}` : a.message;
    };
    return {
      groupId: c.target.groupId,
      institutionId: c.target.institutionId,
      fileName: `results-${safeName(c.batch.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 50001,
          widths: [18, 10, 14, 16, 36, 9, 14, 11, 8, 12, 8, 14, 8, 8],
          lists: [
            ...(c.years.length ? [{ col: 2, values: c.years.map((y) => y.label) }] : []),
            { col: 10, values: ['Yes', 'No'] },
            { col: 11, values: ['Pass', 'ATKT', 'Fail', 'Withheld'] },
          ],
          rows: [AR_HEADERS],
        },
        {
          name: 'Periods',
          header: true,
          widths: [10, 24, 70],
          rows: [['Period No', 'Period', 'What an import does'], ...c.periods.map((p) => [p.seqNo, p.label, what(p.seqNo)])],
        },
        {
          name: 'Subjects',
          header: true,
          widths: [10, 16, 50, 9],
          rows: [['Period No', 'Subject Code', 'Subject Name', 'Credits'], ...c.curriculum.map((x) => [x.periodSeq, x.code, x.name, x.credits])],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Batch', `${c.batch.code} · ${c.batch.name}`],
            ['Purpose', 'Results declared by an earlier system, loaded as they were declared. They are marked as imported and are never recomputed from marks.'],
            ['One row', 'One subject of one student in one period. Period Result, SGPA and CGPA repeat on every row of that student and period, and must agree.'],
            ['Subjects', 'A code from the Subjects sheet takes its name and credits from the curriculum when those cells are empty. Another code is kept as written, with a warning, and needs a name and credits.'],
            ['Credits earned', 'Worked out from the subjects marked Passed; backlogs are the subjects not passed.'],
            ['After import', 'Each period becomes a draft result. Check it on the Results page and publish it there; publishing needs its own permission.'],
            ['Corrections', 'Import a corrected file. A draft is replaced; a published imported result gets a new revision that supersedes it when published.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await resultsContext(access, ctx, deps);
    const roster = new Map(c.enrolments.map((e) => [e.enrolmentNo.toUpperCase(), e]));
    const periods = new Set(c.periods.map((p) => p.seqNo));
    const years = new Map(c.years.map((y) => [y.label.toUpperCase(), y]));
    const curriculum = new Map(c.curriculum.map((x) => [`${x.periodSeq}|${x.code.toUpperCase()}`, x]));
    const subjects = new Map(c.subjects.map((x) => [x.code.toUpperCase(), x]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedResult[] = [];
    const periodYear = new Map<number, { id: string; label: string; row: number }>();
    const periodFirst = new Map<number, number>();
    const studentPeriod = new Map<string, { row: number; status: string; sgpa: number | null; cgpa: number | null; failed: boolean }>();
    const seen = new Map<string, number>();
    /** Codes outside the curriculum, warned about once per period. */
    const strangers = new Set<string>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const eno = str(r['Enrolment No']);
      const e = roster.get(eno.toUpperCase());
      if (!e) err('Enrolment No', eno ? `${eno} is not enrolled in this batch` : 'Missing');
      const pText = str(r['Period No']);
      const period = /^\d{1,2}$/.test(pText) ? Number(pText) : NaN;
      if (!periods.has(period)) err('Period No', pText ? `${pText} is not a period of this programme (see the Periods sheet)` : 'Missing');
      const yText = str(r['Academic Year']);
      const year = years.get(yText.toUpperCase());
      if (!year) err('Academic Year', yText ? `${yText} is not an academic year of this institution` : 'Missing');
      const code = str(r['Subject Code']);
      if (!SUBJECT_CODE.test(code)) err('Subject Code', code ? '2 to 40 letters, digits, dot, dash or underscore' : 'Missing');
      const known = curriculum.get(`${period}|${code.toUpperCase()}`);
      const other = known ? undefined : subjects.get(code.toUpperCase());
      const name = str(r['Subject Name']) || known?.name || other?.name || '';
      if (name.length < 2 || name.length > 300) err('Subject Name', name ? '2 to 300 characters' : 'Needed for a subject that is not in this period’s curriculum');
      const creditsCell = bounded(r.Credits, 0, 60, 2);
      if (typeof creditsCell === 'string') err('Credits', creditsCell);
      const credits = typeof creditsCell === 'number' ? creditsCell : creditsCell === null ? (known?.credits ?? other?.credits ?? null) : null;
      if (creditsCell === null && credits === null) err('Credits', 'Needed for a subject that is not in this period’s curriculum');
      const obtained = bounded(r['Marks Obtained'], 0, 10000, 2);
      const max = bounded(r['Marks Max'], 0.01, 10000, 2);
      if (typeof obtained === 'string') err('Marks Obtained', obtained);
      if (typeof max === 'string') err('Marks Max', max);
      if (typeof obtained === 'number' && typeof max === 'number' && obtained > max) err('Marks Obtained', `More than the maximum, ${max}`);
      if ((obtained === null) !== (max === null) && typeof obtained !== 'string' && typeof max !== 'string') err(obtained === null ? 'Marks Obtained' : 'Marks Max', 'Give both marks obtained and the maximum, or neither');
      const grade = str(r.Grade);
      if (!GRADE.test(grade)) err('Grade', grade ? '1 to 4 letters, digits, + or -' : 'Missing');
      const points = bounded(r['Grade Points'], 0, 100, 2);
      if (points === null) err('Grade Points', 'Missing');
      else if (typeof points === 'string') err('Grade Points', points);
      const passed = YES_NO[str(r.Passed).toUpperCase()];
      if (passed === undefined) err('Passed', 'Yes or No');
      const status = PERIOD_RESULTS[str(r['Period Result']).toUpperCase()];
      if (!status) err('Period Result', 'Pass, ATKT, Fail or Withheld');
      const sgpa = bounded(r.SGPA, 0, 99.999, 3);
      const cgpa = bounded(r.CGPA, 0, 99.999, 3);
      if (typeof sgpa === 'string') err('SGPA', sgpa);
      if (typeof cgpa === 'string') err('CGPA', cgpa);
      if (errors.length > before) continue;

      const action = c.action(period);
      if (action.kind === 'blocked') {
        err('Period No', action.message);
        continue;
      }
      const py = periodYear.get(period);
      if (py && py.id !== year!.id) {
        err('Academic Year', `Period ${period} is given as ${py.label} in row ${py.row}; one period, one academic year`);
        continue;
      }
      if (action.kind === 'replace' && action.academicYearId !== year!.id) {
        err('Academic Year', `Period ${period} already has imported results in draft for another academic year`);
        continue;
      }
      periodYear.set(period, { id: year!.id, label: year!.label, row });
      const key = `${e!.id}|${period}`;
      const subjectKey = `${key}|${code.toUpperCase()}`;
      if (seen.has(subjectKey)) {
        err('Subject Code', `${code} appears again for ${e!.enrolmentNo} in period ${period} (row ${seen.get(subjectKey)})`);
        continue;
      }
      const sp = studentPeriod.get(key);
      if (sp) {
        const differs = sp.status !== status ? 'Period Result' : sp.sgpa !== sgpa ? 'SGPA' : sp.cgpa !== cgpa ? 'CGPA' : null;
        if (differs) {
          err(differs, `Differs from row ${sp.row} for ${e!.enrolmentNo} in period ${period}`);
          continue;
        }
      } else studentPeriod.set(key, { row, status, sgpa: sgpa as number | null, cgpa: cgpa as number | null, failed: false });
      seen.set(subjectKey, row);
      if (!periodFirst.has(period)) periodFirst.set(period, row);
      if (!known && !strangers.has(`${period}|${code.toUpperCase()}`)) {
        strangers.add(`${period}|${code.toUpperCase()}`);
        warnings.push({ row, column: 'Subject Code', message: `${code} is not in period ${period} of this programme’s curriculum; kept as written` });
      }
      if (!passed) studentPeriod.get(key)!.failed = true;
      payload.push({
        periodSeq: period, academicYearId: year!.id, enrolmentId: e!.id, status, sgpa: sgpa as number | null, cgpa: cgpa as number | null,
        subject: {
          subjectId: known?.id ?? other?.id ?? null, code: known?.code ?? other?.code ?? code, name, credits: credits!, obtained: obtained as number | null,
          max: max as number | null, grade: grade.toUpperCase(), points: points as number, passed,
        },
      });
    }
    for (const [key, sp] of studentPeriod) {
      if (sp.status === 'pass' && sp.failed) warnings.push({ row: sp.row, column: 'Period Result', message: `Pass, though a subject of this student in period ${key.split('|')[1]} is not passed` });
    }
    for (const [period, row] of periodFirst) {
      const a = c.action(period);
      if (a.kind !== 'revise' && a.kind !== 'replace') continue;
      const given = new Set(payload.filter((p) => p.periodSeq === period).map((p) => p.enrolmentId));
      const left = a.enrolmentIds.filter((id) => !given.has(id)).length;
      const verb = a.kind === 'replace' ? 'the imported draft' : 'the published result';
      if (left) warnings.push({ row, column: 'Enrolment No', message: `${left} student(s) in ${verb} for period ${period} are not in this file and will not be in ${a.kind === 'replace' ? 'the replaced draft' : `revision ${a.revision}`}` });
      else if (a.kind === 'revise') warnings.push({ row, column: 'Period No', message: `Period ${period} is published; this file becomes revision ${a.revision}, a draft until it is published` });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, note, after) {
    await deps.exams.importResults(access, ctx.batchId, payload as ImportedResult[], note, after);
  },
};

// ------------------------------------------------------------------ FS-v1: fee structures

const FS_HEADERS = ['Structure Code', 'Structure Name', 'Batch', 'Academic Year', 'Due Date', 'Fee Head Code', 'Fee Head Name', 'Refundable', 'Category', 'Amount'];
const FEE_CODE = (max: number) => new RegExp(`^[A-Z0-9_-]{1,${max}}$`);

async function feesContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.fees.importContext(tx, access, ctx.institutionId));
}

export const FEE_STRUCTURES: TemplateDef = {
  code: 'FS-v1',
  title: 'Fee structures',
  sheet: 'Fee structures',
  permissions: ['fin.config.manage'],
  contextKeys: ['institutionId'],
  headers: FS_HEADERS,
  required: ['Structure Code', 'Fee Head Code', 'Amount'],

  async owner(access, ctx, deps) {
    return (await feesContext(access, ctx, deps)).target;
  },

  async build(access, ctx, deps) {
    const c = await feesContext(access, ctx, deps);
    const batches = c.batches.filter((b) => b.status === 'active');
    return {
      ...c.target,
      fileName: `fee-structures-${safeName(c.institution.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 5001,
          widths: [18, 30, 16, 14, 12, 16, 28, 11, 12, 12],
          lists: [
            ...(batches.length ? [{ col: 2, values: batches.map((b) => b.code) }] : []),
            ...(c.years.length ? [{ col: 3, values: c.years.map((y) => y.label) }] : []),
            { col: 7, values: ['Yes', 'No'] },
            ...(c.categories.length ? [{ col: 8, values: c.categories.map((x) => x.code) }] : []),
          ],
          rows: [FS_HEADERS],
        },
        {
          name: 'Fee heads',
          header: true,
          widths: [16, 36, 11, 10],
          rows: [['Fee Head Code', 'Fee Head Name', 'Refundable', 'Active'], ...c.heads.map((h) => [h.code, h.name, h.refundable ? 'Yes' : 'No', h.active ? 'Yes' : 'No'])],
        },
        {
          name: 'Structures',
          header: true,
          widths: [18, 36, 12, 60],
          rows: [
            ['Structure Code', 'Structure Name', 'Status', 'What an import does'],
            ...c.structures.map((x) => [x.code, x.name, x.status, x.status === 'draft' ? 'Replaces its details and all its lines' : 'Refused: a published or archived structure is frozen; use a new code']),
          ],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Institution', `${c.institution.code} · ${c.institution.name}`],
            ['One row', 'One fee head of one fee structure. Rows with the same Structure Code make one structure.'],
            ['Structure details', 'Structure Name, Batch, Academic Year and Due Date are needed on at least one row of a new structure and must agree where repeated. For a draft that exists, blank keeps what it has.'],
            ['Category', 'Blank: the amount for every student. A category code: the amount for students of that category instead. Every structure needs a line for every student before it can be published.'],
            ['Fee heads', `A code from the Fee heads sheet uses that head. A new code needs a Fee Head Name and is created, refundable unless Refundable is No.${c.categories.length ? '' : ' No categories are set up yet.'}`],
            ['After import', 'Structures stay drafts: check each one on the Fee structures page, then publish it and raise invoices there.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await feesContext(access, ctx, deps);
    const batches = new Map(c.batches.map((b) => [b.code.toUpperCase(), b]));
    const years = new Map(c.years.map((y) => [y.label.toUpperCase(), y]));
    const heads = new Map(c.heads.map((h) => [h.code, h]));
    const categories = new Map(c.categories.map((x) => [x.code.toUpperCase(), x]));
    const existing = new Map(c.structures.map((x) => [x.code, x]));
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: (Omit<ImportedStructure, 'lines'> & { line: ImportedStructure['lines'][number] })[] = [];
    type Detail = { value: string; row: number };
    const details = new Map<string, { firstRow: number; name?: Detail; batch?: Detail; year?: Detail; due?: Detail; everyone: boolean; rows: number[] }>();
    const newHeads = new Map<string, { name: string; refundable: boolean; row: number }>();
    const seen = new Map<string, number>();
    const warnedHeads = new Set<string>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const code = str(r['Structure Code']).toUpperCase();
      if (!FEE_CODE(30).test(code)) err('Structure Code', code ? 'Letters, digits, _ or -, up to 30' : 'Missing');
      const ex = existing.get(code);
      if (ex && ex.status !== 'draft') err('Structure Code', `${code} is ${ex.status}, and frozen; use a new code for a new structure`);
      const name = str(r['Structure Name']);
      if (name && (name.length < 2 || name.length > 200)) err('Structure Name', '2 to 200 characters');
      const bText = str(r.Batch);
      const batch = bText ? batches.get(bText.toUpperCase()) : undefined;
      if (bText && !batch) err('Batch', `${bText} is not a batch of this institution`);
      else if (batch && batch.status !== 'active') err('Batch', `${batch.code} is ${batch.status}`);
      const yText = str(r['Academic Year']);
      const year = yText ? years.get(yText.toUpperCase()) : undefined;
      if (yText && !year) err('Academic Year', `${yText} is not an academic year of this institution`);
      const dText = str(r['Due Date']);
      const due = dText ? isoDate(r['Due Date']) : null;
      if (dText && !due) err('Due Date', 'A date, such as 2026-07-31 or 31/07/2026');
      const hCode = str(r['Fee Head Code']).toUpperCase();
      const hName = str(r['Fee Head Name']);
      const refText = str(r.Refundable).toUpperCase();
      const refundable = refText ? YES_NO[refText] : true;
      if (refundable === undefined) err('Refundable', 'Yes or No');
      let head: ImportedStructure['lines'][number]['head'] | null = null;
      if (!FEE_CODE(20).test(hCode)) err('Fee Head Code', hCode ? 'Letters, digits, _ or -, up to 20' : 'Missing');
      else {
        const h = heads.get(hCode);
        if (h && !h.active) err('Fee Head Code', `${hCode} is inactive; make it active on the fee heads page first`);
        else if (h) {
          head = { id: h.id, code: h.code, name: h.name, refundable: h.refundable };
          if (((hName && hName !== h.name) || (refText && refundable !== h.refundable)) && !warnedHeads.has(hCode)) {
            warnedHeads.add(hCode);
            warnings.push({ row, column: 'Fee Head Name', message: `${hCode} exists as ${h.name}${h.refundable ? '' : ' (not refundable)'}; it is used as it is` });
          }
        } else if (hName.length < 2 || hName.length > 120) err('Fee Head Name', hName ? '2 to 120 characters' : `${hCode} is a new fee head: give its name`);
        else {
          const prev = newHeads.get(hCode);
          if (prev && (prev.name !== hName || prev.refundable !== refundable)) err('Fee Head Name', `${hCode} is described differently in row ${prev.row}`);
          else if (!prev && refundable !== undefined) {
            newHeads.set(hCode, { name: hName, refundable, row });
            warnings.push({ row, column: 'Fee Head Code', message: `${hCode} (${hName}) is a new fee head and will be created${refundable ? '' : ', not refundable'}` });
          }
          head = { id: null, code: hCode, name: hName, refundable: refundable ?? true };
        }
      }
      const cText = str(r.Category);
      const category = cText ? categories.get(cText.toUpperCase()) : undefined;
      if (cText && !category) err('Category', c.categories.length ? `Use one of ${c.categories.map((x) => x.code).join(', ')}, or leave it blank for every student` : 'No categories are set up; leave it blank');
      const amount = decimal(r.Amount);
      if (str(r.Amount) === '') err('Amount', 'Missing');
      else if (amount === null || amount < 0 || amount > 100_000_000) err('Amount', 'Rupees, from 0 to 10,00,00,000');
      else if (!twoDp(amount)) err('Amount', 'At most two decimal places');
      if (errors.length > before) continue;

      const d = details.get(code) ?? { firstRow: row, everyone: false, rows: [] };
      details.set(code, d);
      const agree = (key: 'name' | 'batch' | 'year' | 'due', column: string, value: string | undefined) => {
        if (!value) return;
        const prev = d[key];
        if (prev && prev.value !== value) err(column, `${code} has a different ${column.toLowerCase()} in row ${prev.row}`);
        else if (!prev) d[key] = { value, row };
      };
      agree('name', 'Structure Name', name || undefined);
      agree('batch', 'Batch', batch?.id);
      agree('year', 'Academic Year', year?.id);
      agree('due', 'Due Date', due ?? undefined);
      if (errors.length > before) continue;
      const key = `${code}|${head!.code}|${category?.id ?? ''}`;
      if (seen.has(key)) {
        err(category ? 'Category' : 'Fee Head Code', `${head!.code}${category ? ` for ${category.code}` : ''} appears again in ${code} (row ${seen.get(key)})`);
        continue;
      }
      seen.set(key, row);
      if (!category) d.everyone = true;
      d.rows.push(payload.length);
      payload.push({
        code, structureId: ex?.id ?? null, name: '', batchId: '', academicYearId: '', dueDate: '',
        line: { head: head!, categoryId: category?.id ?? null, amount: amount! },
      });
    }
    for (const [code, d] of details) {
      const ex = existing.get(code);
      const missing = [
        !d.name && !ex ? 'Structure Name' : null, !d.batch && !ex ? 'Batch' : null, !d.year && !ex ? 'Academic Year' : null, !d.due && !ex ? 'Due Date' : null,
      ].filter((x): x is string => !!x);
      for (const column of missing) errors.push({ row: d.firstRow, column, message: `${code} is a new fee structure: give its ${column.toLowerCase()} in one of its rows` });
      if (ex) warnings.push({ row: d.firstRow, column: 'Structure Code', message: `${code} is a draft: the file replaces its ${ex.lines} line(s)` });
      if (!d.everyone) warnings.push({ row: d.firstRow, column: 'Category', message: `${code} has no amount for every student (a row with Category blank); it cannot be published until it does` });
      if (missing.length) continue;
      for (const i of d.rows) {
        Object.assign(payload[i], {
          name: d.name?.value ?? ex!.name, batchId: d.batch?.value ?? ex!.batchId, academicYearId: d.year?.value ?? ex!.academicYearId, dueDate: d.due?.value ?? ex!.dueDate,
        });
      }
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    const by = new Map<string, ImportedStructure>();
    for (const p of payload as (Omit<ImportedStructure, 'lines'> & { line: ImportedStructure['lines'][number] })[]) {
      const { line, ...st } = p;
      const s = by.get(st.code) ?? { ...st, lines: [] };
      s.lines.push(line);
      by.set(st.code, s);
    }
    await deps.fees.importStructures(access, ctx.institutionId, [...by.values()], after);
  },
};

// ------------------------------------------------------------------ AL-v1: alumni

const AL_HEADERS = [
  'Enrolment No', 'Graduation Year', 'First Name', 'Middle Name', 'Last Name', 'Date of Birth', 'Gender', 'Admission Date', 'Consent Notice Version',
  'Email', 'Mobile', 'City', 'Country', 'Occupation', 'Organisation', 'Designation', 'LinkedIn URL',
];
const OCCUPATIONS: Record<string, ImportedAlumnus['profile']['occupation']> = {
  EMPLOYED: 'employed', 'SELF-EMPLOYED': 'self_employed', 'SELF EMPLOYED': 'self_employed', 'HIGHER STUDIES': 'higher_studies', PREPARING: 'preparing',
  'NOT WORKING': 'not_working', OTHER: 'other',
};
const PERSON_NAME = (s: string) => s.length >= 1 && s.length <= 100;

async function alumniContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.alumni.importContext(tx, access, ctx.batchId));
}

export const ALUMNI: TemplateDef = {
  code: 'AL-v1',
  title: 'Alumni',
  sheet: 'Alumni',
  permissions: ['alu.alumni.manage'],
  contextKeys: ['batchId'],
  headers: AL_HEADERS,
  required: ['Enrolment No', 'Graduation Year'],
  sensitive: ['Date of Birth', 'Email', 'Mobile'],

  async owner(access, ctx, deps) {
    return (await alumniContext(access, ctx, deps)).target;
  },

  async build(access, ctx, deps) {
    const c = await alumniContext(access, ctx, deps);
    const how = (status: string, alumni: boolean) =>
      alumni ? 'Alumnus: the file updates the details it gives' : status === 'completed' ? 'Completed: becomes an alumnus' : `${cap(status)}: refused until completed`;
    return {
      ...c.target,
      fileName: `alumni-${safeName(c.batch.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 10001,
          widths: [18, 10, 16, 16, 16, 13, 12, 13, 14, 28, 15, 16, 14, 15, 28, 24, 36],
          lists: [
            { col: 6, values: ['Female', 'Male', 'Transgender', 'Undisclosed'] },
            { col: 13, values: ['Employed', 'Self-employed', 'Higher studies', 'Preparing', 'Not working', 'Other'] },
          ],
          rows: [AL_HEADERS],
        },
        {
          name: 'Enrolments',
          header: true,
          widths: [18, 30, 12, 50],
          rows: [
            ['Enrolment No', 'Name', 'Status', 'What an import does'],
            ...c.enrolments.map((e) => [e.enrolmentNo, [e.firstName, e.lastName].filter(Boolean).join(' '), e.status, how(e.status, !!e.alumniId)]),
          ],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Batch', `${c.batch.code} · ${c.batch.name} (admitted ${c.batch.admissionYear})`],
            ['One row', 'One graduate of this batch. Enrolment No and Graduation Year are always needed.'],
            ['On record', 'An enrolment listed on the Enrolments sheet: a completed one becomes an alumnus, and an alumnus gets the details the row gives (blank keeps what is there). Name columns are not used.'],
            [
              'Not on record',
              c.cannotCreate
                ? `A graduate who is not on the Enrolments sheet cannot be added here: ${c.cannotCreate}.`
                : 'A graduate who studied before this system: give First Name, Date of Birth, Gender, Admission Date and the version of the privacy notice they were given. A student record and a completed enrolment are made, then the alumni record.',
            ],
            ['Occupation', 'Employed, Self-employed, Higher studies, Preparing, Not working or Other.'],
            ['Consent', 'Whether the institution may contact them, and whether other alumni may find them, is decided only by the alumnus, from the alumni portal.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await alumniContext(access, ctx, deps);
    const byNo = new Map(c.enrolments.map((e) => [e.enrolmentNo.toUpperCase(), e]));
    const elsewhere = await deps.read((tx) =>
      deps.alumni.enrolmentNosElsewhere(tx, c.target.institutionId, c.batch.id, rows.map((r) => str(r.cells['Enrolment No'])).filter(Boolean)),
    );
    const thisYear = new Date().getFullYear();
    const today = c.today;
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const payload: ImportedAlumnus[] = [];
    const seen = new Map<string, number>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const no = str(r['Enrolment No']);
      if (!RECORD_NO.test(no)) err('Enrolment No', no ? 'Letters, digits, / _ or -, 2 to 40 characters' : 'Missing');
      else if (seen.has(no.toUpperCase())) err('Enrolment No', `${no} appears again (row ${seen.get(no.toUpperCase())})`);
      else if (elsewhere.has(no.toUpperCase())) err('Enrolment No', `${no} belongs to another batch of this institution`);
      seen.set(no.toUpperCase(), row);
      const yText = str(r['Graduation Year']);
      const year = /^\d{4}$/.test(yText) ? Number(yText) : NaN;
      if (!(year >= c.batch.admissionYear && year <= thisYear)) err('Graduation Year', yText ? `A year from ${c.batch.admissionYear} (admission) to ${thisYear}` : 'Missing');

      const email = str(r.Email);
      if (email && (!EMAIL.test(email) || email.length > 200)) err('Email', 'Not an email address');
      const mobile = str(r.Mobile).replace(/[\s-]/g, '');
      if (mobile && !MOBILE.test(mobile)) err('Mobile', '10 to 15 digits, optional +');
      const opt = (column: string, min: number, max: number) => {
        const v = str(r[column]);
        if (v && (v.length < min || v.length > max)) err(column, `${min} to ${max} characters`);
        return v || null;
      };
      const city = opt('City', 2, 100);
      const country = opt('Country', 2, 100);
      const organisation = opt('Organisation', 2, 200);
      const designation = opt('Designation', 2, 200);
      const occText = str(r.Occupation);
      const occupation = occText ? OCCUPATIONS[occText.toUpperCase()] : null;
      if (occText && !occupation) err('Occupation', 'Employed, Self-employed, Higher studies, Preparing, Not working or Other');
      const linkedin = str(r['LinkedIn URL']);
      if (linkedin && (!/^https:\/\/[^\s]+$/.test(linkedin) || linkedin.length > 500)) err('LinkedIn URL', 'A link starting with https://');
      const profile = { email: email || null, mobile: mobile || null, city, country, occupation: occupation ?? null, organisation, designation, linkedinUrl: linkedin || null };

      const e = byNo.get(no.toUpperCase());
      let mode: ImportedAlumnus['mode'] = 'create';
      let person: ImportedAlumnus['person'] = null;
      if (e?.alumniId) mode = 'update';
      else if (e?.status === 'completed') mode = 'convert';
      else if (e) err('Enrolment No', `${e.enrolmentNo} is ${e.status}; only a completed enrolment becomes an alumnus`);
      else if (RECORD_NO.test(no)) {
        if (c.cannotCreate) err('Enrolment No', `${no} is not in this batch, and a new graduate cannot be added here: ${c.cannotCreate}`);
        else {
          const first = str(r['First Name']);
          const middle = str(r['Middle Name']);
          const last = str(r['Last Name']);
          if (!PERSON_NAME(first)) err('First Name', first ? '1 to 100 characters' : `${no} is not on record: give the first name`);
          if (middle && !PERSON_NAME(middle)) err('Middle Name', '1 to 100 characters');
          if (last && !PERSON_NAME(last)) err('Last Name', '1 to 100 characters');
          const dob = isoDate(r['Date of Birth']);
          if (!dob) err('Date of Birth', str(r['Date of Birth']) ? 'A date, such as 2001-07-31 or 31/07/2001' : `${no} is not on record: give the date of birth`);
          else if (`${Number(dob.slice(0, 4)) + 18}${dob.slice(4)}` > today) err('Date of Birth', 'A graduate under 18 cannot be added this way');
          const gender = GENDERS[str(r.Gender).toUpperCase()];
          if (!gender) err('Gender', str(r.Gender) ? 'Female, Male, Transgender or Undisclosed' : `${no} is not on record: give the gender`);
          const admitted = isoDate(r['Admission Date']);
          if (!admitted) err('Admission Date', str(r['Admission Date']) ? 'A date, such as 2019-07-01 or 01/07/2019' : `${no} is not on record: give the admission date`);
          else if (admitted > today) err('Admission Date', 'Cannot be in the future');
          const notice = str(r['Consent Notice Version']);
          if (notice.length < 1 || notice.length > 40) err('Consent Notice Version', notice ? 'Up to 40 characters' : `${no} is not on record: give the version of the privacy notice they were given (DPDP Act)`);
          if (errors.length === before) {
            person = { firstName: first, middleName: middle || null, lastName: last || null, dateOfBirth: dob!, gender: gender!, admittedOn: admitted!, noticeVersion: notice };
            warnings.push({ row, column: 'Enrolment No', message: `${no} is not on record: a student record, a completed enrolment and an alumni record will be created` });
          }
        }
      }
      if (errors.length > before) continue;
      payload.push({ mode, enrolmentId: e?.id ?? null, enrolmentNo: e?.enrolmentNo ?? no, graduationYear: year, profile, person });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, note, after) {
    await deps.alumni.importAlumni(access, ctx.batchId, payload as ImportedAlumnus[], note, after);
  },
};

// ------------------------------------------------------------------ LB-v1: library catalogue

const LB_HEADERS = [
  'Accession No', 'Title', 'Subtitle', 'Authors', 'Publisher', 'Edition', 'Year', 'ISBN', 'Call Number', 'Subjects', 'Language', 'Material',
  'Shelf', 'Acquired On', 'Source', 'Price',
];
const LB_MATERIALS: Record<string, string> = {
  BOOK: 'book', JOURNAL: 'journal', MAGAZINE: 'magazine', THESIS: 'thesis', REPORT: 'report', 'CD OR DVD': 'cd_dvd', CD: 'cd_dvd', DVD: 'cd_dvd', 'CD/DVD': 'cd_dvd', MAP: 'map', OTHER: 'other',
};
const LB_DIGITAL = new Set(['E-BOOK', 'EBOOK', 'E-JOURNAL', 'EJOURNAL', 'ONLINE DATABASE', 'DATABASE']);
const ACCESSION = /^[A-Za-z0-9/_-]{1,30}$/;
/** A list typed in one cell, separated by semicolons (or new lines). */
const listOf = (v: Cell) => str(v).split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
/** How two rows, or a row and a catalogued title, are taken to be the same title: the ISBN, or else title, edition and authors. */
const titleKey = (t: { isbn: string | null; title: string; edition: string | null; authors: string[] }) =>
  t.isbn ? `isbn:${t.isbn}` : `t:${t.title.toLowerCase().replace(/\s+/g, ' ')}|${(t.edition ?? '').toLowerCase()}|${t.authors.map((a) => a.toLowerCase()).join(';')}`;

async function libraryContext(access: AccessContext, ctx: Record<string, string>, deps: Deps) {
  return deps.read((tx) => deps.library.importContext(tx, access, ctx.institutionId));
}

export const LIBRARY_CATALOGUE: TemplateDef = {
  code: 'LB-v1',
  title: 'Library catalogue',
  sheet: 'Catalogue',
  permissions: ['lib.catalogue.manage'],
  contextKeys: ['institutionId'],
  headers: LB_HEADERS,
  required: ['Title'],

  async owner(access, ctx, deps) {
    return (await libraryContext(access, ctx, deps)).target;
  },

  async build(access, ctx, deps) {
    const c = await libraryContext(access, ctx, deps);
    return {
      ...c.target,
      fileName: `library-catalogue-${safeName(c.institution.code)}.xlsx`,
      sheets: [
        {
          name: this.sheet,
          header: true,
          maxRow: 10001,
          widths: [14, 36, 24, 30, 22, 10, 7, 16, 14, 26, 12, 12, 10, 12, 16, 9],
          lists: [{ col: 11, values: ['Book', 'Journal', 'Magazine', 'Thesis', 'Report', 'CD or DVD', 'Map', 'Other'] }],
          rows: [LB_HEADERS],
        },
        {
          name: 'How to fill',
          widths: [22, 100],
          rows: [
            ['Institution', `${c.institution.code} · ${c.institution.name}`],
            ['One row', 'One copy of a printed item. Several copies of the same title take one row each.'],
            ['Same title', 'Rows with the same ISBN, or without an ISBN the same Title, Edition and Authors, are one title; its details come from its first row. A title already in the catalogue (same ISBN, or same title, edition and authors) gets the copies added, and its details are left as they are.'],
            ['Accession No', 'Letters, digits, /, _ or -, up to 30. Blank: the next number from the library settings is given. A number already used is refused.'],
            ['Authors, Subjects', 'Several separated by semicolons, for example "A. P. J. Abdul Kalam; Arun Tiwari".'],
            ['ISBN', 'ISBN-10 or ISBN-13; hyphens and spaces are fine, and the check digit is checked.'],
            ['Material', 'Book (when blank), Journal, Magazine, Thesis, Report, CD or DVD, Map or Other. Add e-books and online databases on the catalogue page, with their link.'],
            ['Acquired On, Price', 'A date such as 2024-07-01 or 01/07/2024, and the price in rupees with up to two decimals.'],
          ],
        },
      ],
    };
  },

  async check(access, ctx, rows, deps) {
    const c = await libraryContext(access, ctx, deps);
    const given = rows.map((r) => str(r.cells['Accession No'])).filter((n) => ACCESSION.test(n));
    const taken = await deps.read((tx) => deps.library.accessionsTaken(tx, c.target.institutionId, given));
    const existing = new Map(c.titles.map((t) => [titleKey(t), t]));
    const thisYear = new Date().getFullYear();
    const errors: RowError[] = [];
    const warnings: RowError[] = [];
    const groups = new Map<string, ImportedTitle>();
    const payload: ImportedTitle[] = [];
    const seenAcc = new Map<string, number>();
    for (const { row, cells: r } of rows) {
      const before = errors.length;
      const err = (column: string, message: string) => errors.push({ row, column, message });
      const opt = (column: string, max: number) => {
        const v = str(r[column]);
        if (v.length > max) err(column, `Up to ${max} characters`);
        return v || null;
      };
      const acc = str(r['Accession No']);
      if (acc) {
        if (!ACCESSION.test(acc)) err('Accession No', 'Letters, digits, /, _ or -, up to 30 characters');
        else if (taken.has(acc.toUpperCase())) err('Accession No', `${acc} is already used by a copy in the catalogue`);
        else if (seenAcc.has(acc.toUpperCase())) err('Accession No', `${acc} appears again (row ${seenAcc.get(acc.toUpperCase())})`);
        seenAcc.set(acc.toUpperCase(), row);
      }
      const title = str(r.Title);
      if (!title) err('Title', 'Missing');
      else if (title.length > 500) err('Title', 'Up to 500 characters');
      const subtitle = opt('Subtitle', 500);
      const authors = listOf(r.Authors);
      if (authors.length > 20 || authors.some((a) => a.length > 200)) err('Authors', 'Up to 20 authors of up to 200 characters, separated by ;');
      const publisher = opt('Publisher', 200);
      const edition = opt('Edition', 50);
      const yText = str(r.Year);
      const year = yText ? Number(yText) : null;
      if (yText && !(Number.isInteger(year) && year! >= 1000 && year! <= thisYear + 1)) err('Year', `A year up to ${thisYear + 1}`);
      const isbnText = str(r.ISBN).replace(/[\s-]/g, '').toUpperCase();
      if (isbnText && !isbnOk(isbnText)) err('ISBN', 'Not a valid ISBN-10 or ISBN-13');
      const callNumber = opt('Call Number', 50);
      const subjects = listOf(r.Subjects);
      if (subjects.length > 20 || subjects.some((x) => x.length > 100)) err('Subjects', 'Up to 20 subjects of up to 100 characters, separated by ;');
      const language = opt('Language', 40);
      const mText = str(r.Material).toUpperCase();
      const material = mText ? LB_MATERIALS[mText] : 'book';
      if (!material) err('Material', LB_DIGITAL.has(mText) ? 'Add e-books, e-journals and online databases on the catalogue page, with their link' : 'Book, Journal, Magazine, Thesis, Report, CD or DVD, Map or Other');
      const shelf = opt('Shelf', 50);
      const acquiredOn = str(r['Acquired On']) ? isoDate(r['Acquired On']) : null;
      if (str(r['Acquired On']) && !acquiredOn) err('Acquired On', 'A date, such as 2024-07-01 or 01/07/2024');
      else if (acquiredOn && acquiredOn > new Date().toISOString().slice(0, 10)) err('Acquired On', 'Cannot be in the future');
      const source = opt('Source', 100);
      const pText = str(r.Price);
      const price = pText ? decimal(r.Price) : null;
      if (pText && (price === null || price < 0 || price > 10_000_000 || !twoDp(price))) err('Price', 'Rupees, 0 or more, up to two decimals');
      if (errors.length > before) continue;

      const t = { isbn: isbnText || null, title, edition, authors };
      const key = titleKey(t);
      const copy = { accessionNo: acc || null, shelf, acquiredOn, source, price };
      let group = groups.get(key);
      if (!group) {
        const found = existing.get(key);
        if (found?.digital) {
          err(found.isbn ? 'ISBN' : 'Title', `"${found.title}" is a digital resource in the catalogue and has no copies`);
          continue;
        }
        if (found) warnings.push({ row, column: 'Title', message: `"${found.title}" is already in the catalogue: the copies are added to it` });
        group = { key, titleId: found?.id ?? null, material, title, subtitle, authors, publisher, edition, year, isbn: t.isbn, callNumber, subjects, language, copies: [] };
        groups.set(key, group);
      }
      // One entry per row (a copy), carrying its title's details from the title's first row.
      payload.push({ ...group, copies: [copy] });
    }
    return { payload, errors, warnings, rowsTotal: rows.length };
  },

  async write(access, ctx, payload, deps, _note, after) {
    await deps.library.importCatalogue(access, ctx.institutionId, payload as ImportedTitle[], after);
  },
};

export const TEMPLATES: Record<string, TemplateDef> = {
  [MARKS.code]: MARKS,
  [QUESTIONS.code]: QUESTIONS,
  [STUDENTS.code]: STUDENTS,
  [STAFF.code]: STAFF,
  [CURRICULUM.code]: CURRICULUM,
  [FEEDBACK.code]: FEEDBACK,
  [ATTENDANCE.code]: ATTENDANCE,
  [RESULTS.code]: RESULTS,
  [FEE_STRUCTURES.code]: FEE_STRUCTURES,
  [ALUMNI.code]: ALUMNI,
  [LIBRARY_CATALOGUE.code]: LIBRARY_CATALOGUE,
};
