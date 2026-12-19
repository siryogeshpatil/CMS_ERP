import type { AccessContext } from '../auth/access';
import type { Tx } from '../common/db.service';
import { forbidden, Problem } from '../common/problem';
import type { ExamsService } from '../exm/exams.service';
import * as Q from '../qbk/questions.schemas';
import type { QuestionsService } from '../qbk/questions.service';
import * as ST from '../stu/students.schemas';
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
export const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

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
      else if (dob > new Date().toISOString().slice(0, 10)) err('Date of Birth', 'Cannot be in the future');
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
        const today = new Date().toISOString().slice(0, 10);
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

export const TEMPLATES: Record<string, TemplateDef> = { [MARKS.code]: MARKS, [QUESTIONS.code]: QUESTIONS, [STUDENTS.code]: STUDENTS };
