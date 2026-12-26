/**
 * RPT-01: the reports. Each is a query whose output columns are the report's columns, plus hidden
 * columns (named with a leading underscore) that the standard filters and the scope rules use:
 *
 *   _group, _inst     the record's group and institution (always present)
 *   _dept, _campus    the department (and its campus) it belongs to, where it has one
 *   _programme, _batch, _year, _period, _date
 *
 * A report lists the filters it supports; each maps to one hidden column. Nothing about an
 * institution's data is fixed here: every value comes from the database.
 */
export type FilterKey = 'date' | 'institutionId' | 'campusId' | 'departmentId' | 'programmeId' | 'academicYearId' | 'period' | 'batchId';
export type ColumnType = 'text' | 'number' | 'money' | 'percent' | 'date';

export interface Column {
  key: string;
  label: string;
  type: ColumnType;
}

export interface ReportDef {
  key: string;
  title: string;
  area: string;
  description: string;
  /** Any one of these, at a scope covering the row. */
  permissions: string[];
  filters: FilterKey[];
  /** What the date filter applies to. */
  dateLabel?: string;
  columns: Column[];
  /** Default order, using output column keys. */
  orderBy: string;
  sql: string;
  /** Charts drawn from every row of the run, not only the rows on screen. */
  charts?: ChartDef[];
}

/**
 * A bar chart: rows grouped by one column, or by bands of a number column, with a count of rows
 * or the sum or average of a number column. At most 12 bars; the rest are summed into "Other".
 */
export interface ChartDef {
  key: string;
  title: string;
  by: string;
  /** Lower bounds of bands of the "by" column, ascending, for number columns. */
  bands?: number[];
  /** Word after a band, such as "days". */
  bandUnit?: string;
  /** Group a date column by month. */
  byMonth?: boolean;
  measure: 'count' | 'sum' | 'avg';
  of?: string;
  /** Text for the measure, such as "students" or "₹ collected". */
  unit: string;
  /** Order of the bars: by size (largest first), or by label (bands keep their order). */
  order?: 'size' | 'label';
}

const STUDENT = `concat_ws(' ', s.first_name, s.middle_name, s.last_name)`;
const CLASS = `join acad.batches b on b.id = e.batch_id
  join acad.programme_versions pv on pv.id = e.programme_version_id
  join acad.programmes p on p.id = pv.programme_id
  left join org.departments d on d.id = p.department_id`;
const HIDDEN = `e.group_id as _group, e.institution_id as _inst, p.department_id as _dept, d.campus_id as _campus,
  p.id as _programme, e.batch_id as _batch`;

export const REPORTS: ReportDef[] = [
  {
    key: 'students',
    title: 'Student register',
    area: 'Students',
    description: 'Every enrolment with its programme, batch, division, category and status.',
    permissions: ['stu.student.view', 'stu.student.manage'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'batchId', 'period'],
    dateLabel: 'Admitted on',
    columns: [
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'gender', label: 'Gender', type: 'text' },
      { key: 'category', label: 'Category', type: 'text' },
      { key: 'programme', label: 'Programme', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'division', label: 'Division', type: 'text' },
      { key: 'period', label: 'Period', type: 'number' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'admittedOn', label: 'Admitted on', type: 'date' },
    ],
    orderBy: '"enrolmentNo"',
    charts: [
      { key: 'by-programme', title: 'Students by programme', by: 'programme', measure: 'count', unit: 'students' },
      { key: 'by-category', title: 'Students by category', by: 'category', measure: 'count', unit: 'students' },
      { key: 'by-status', title: 'Students by status', by: 'status', measure: 'count', unit: 'students' },
    ],
    sql: `select e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, s.gender::text as gender, rc.code::text as category,
                 p.code || ' ' || pv.version_label as programme, b.code::text as batch, dv.code::text as division,
                 e.current_period_seq as period, e.status::text as status, e.admitted_on as "admittedOn",
                 ${HIDDEN}, null::uuid as _year, e.current_period_seq as _period, e.admitted_on as _date
            from stu.enrolments e join stu.students s on s.id = e.student_id ${CLASS}
            left join acad.divisions dv on dv.id = e.division_id
            left join stu.reservation_categories rc on rc.id = coalesce(e.category_id, s.category_id)`,
  },
  {
    key: 'attendance',
    title: 'Attendance by student',
    area: 'Attendance',
    description: 'Lectures held, attended and excused for each student, with the percentage, over the chosen dates or term.',
    permissions: ['att.report.view'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'academicYearId', 'period', 'batchId'],
    dateLabel: 'Lecture date',
    columns: [
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'held', label: 'Lectures', type: 'number' },
      { key: 'present', label: 'Present', type: 'number' },
      { key: 'excused', label: 'Excused', type: 'number' },
      { key: 'percent', label: 'Attendance', type: 'percent' },
    ],
    orderBy: '"enrolmentNo"',
    // One row per student and lecture, grouped by the engine's filters below (see groupBy).
    charts: [
      { key: 'bands', title: 'Students by attendance', by: 'percent', bands: [0, 50, 65, 75, 90], measure: 'count', unit: 'students' },
      { key: 'by-batch', title: 'Average attendance by batch', by: 'batch', measure: 'avg', of: 'percent', unit: '% attendance' },
    ],
    sql: `select e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, b.code::text as batch,
                 sc.kind::text as _kind, ${HIDDEN}, t.academic_year_id as _year, t.period_seq as _period, l.lecture_date as _date
            from att.marks m join tt.lectures l on l.id = m.lecture_id and l.status <> 'cancelled'
            join acad.academic_terms t on t.id = l.term_id join att.status_codes sc on sc.id = m.status_code_id
            join stu.enrolments e on e.id = m.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}`,
  },
  {
    key: 'fee-collection',
    title: 'Fee collection',
    area: 'Fees',
    description: 'Every receipt recorded, with the student, invoice, mode and amount.',
    permissions: ['fin.report.view'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'academicYearId', 'batchId'],
    dateLabel: 'Paid on',
    columns: [
      { key: 'receiptNo', label: 'Receipt no.', type: 'text' },
      { key: 'paidOn', label: 'Paid on', type: 'date' },
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'invoiceNo', label: 'Invoice', type: 'text' },
      { key: 'mode', label: 'Mode', type: 'text' },
      { key: 'reference', label: 'Reference', type: 'text' },
      { key: 'amount', label: 'Amount', type: 'money' },
    ],
    orderBy: '"paidOn", "receiptNo"',
    charts: [
      { key: 'by-mode', title: 'Collected by mode', by: 'mode', measure: 'sum', of: 'amount', unit: 'rupees collected' },
      { key: 'by-month', title: 'Collected by month', by: 'paidOn', byMonth: true, measure: 'sum', of: 'amount', unit: 'rupees collected', order: 'label' },
    ],
    sql: `select x.receipt_no as "receiptNo", x.paid_on as "paidOn", e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name,
                 i.number as "invoiceNo", x.mode::text as mode, x.reference, x.amount,
                 ${HIDDEN}, coalesce(fs.academic_year_id, i.academic_year_id) as _year, null::int as _period, x.paid_on as _date
            from fin.payments x join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
            join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}
           where x.status = 'recorded'`,
  },
  {
    key: 'fee-dues',
    title: 'Fees outstanding',
    area: 'Fees',
    description: 'Invoices with a balance still to pay, with how many days they are overdue.',
    permissions: ['fin.report.view'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'academicYearId', 'batchId'],
    dateLabel: 'Due date',
    columns: [
      { key: 'invoiceNo', label: 'Invoice', type: 'text' },
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'dueDate', label: 'Due date', type: 'date' },
      { key: 'daysOverdue', label: 'Days overdue', type: 'number' },
      { key: 'total', label: 'Total', type: 'money' },
      { key: 'paid', label: 'Paid', type: 'money' },
      { key: 'balance', label: 'Balance', type: 'money' },
    ],
    orderBy: '"dueDate", "invoiceNo"',
    charts: [
      { key: 'by-batch', title: 'Outstanding by batch', by: 'batch', measure: 'sum', of: 'balance', unit: 'rupees outstanding' },
      { key: 'by-age', title: 'Outstanding by days overdue', by: 'daysOverdue', bands: [0, 1, 31, 61, 91], bandUnit: 'days', measure: 'sum', of: 'balance', unit: 'rupees outstanding' },
    ],
    sql: `select i.number as "invoiceNo", e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, b.code::text as batch, i.due_date as "dueDate",
                 greatest(app.today(i.institution_id) - coalesce((select d.since from fin.overdue(i.id, app.today(i.institution_id)) d), app.today(i.institution_id)), 0) as "daysOverdue", i.total - i.concession as total, i.paid - i.refunded as paid,
                 i.total - i.concession - i.paid + i.refunded as balance,
                 ${HIDDEN}, coalesce(fs.academic_year_id, i.academic_year_id) as _year, null::int as _period, i.due_date as _date
            from fin.invoices i left join fin.fee_structures fs on fs.id = i.structure_id
            join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}
           where i.status = 'issued' and i.total - i.concession - i.paid + i.refunded > 0`,
  },
  {
    key: 'fee-reimbursements',
    title: 'Government reimbursements',
    area: 'Fees',
    description: 'Government freeships and scholarships given to students, and whether each has been claimed back, sanctioned or turned down, and any shortfall being recovered from the student.',
    permissions: ['fin.report.view', 'fin.claim.manage'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'academicYearId', 'batchId'],
    dateLabel: 'Concession approved on',
    columns: [
      { key: 'scheme', label: 'Scheme', type: 'text' },
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'invoiceNo', label: 'Invoice', type: 'text' },
      { key: 'amount', label: 'Concession', type: 'money' },
      { key: 'claimNo', label: 'Claim', type: 'text' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'sanctioned', label: 'Sanctioned', type: 'money' },
      { key: 'recoveryInvoice', label: 'Recovered on invoice', type: 'text' },
      { key: 'recovered', label: 'Recovered', type: 'money' },
    ],
    orderBy: 'scheme, batch, "enrolmentNo"',
    charts: [
      { key: 'by-status', title: 'Concession amount by claim status', by: 'status', measure: 'sum', of: 'amount', unit: 'rupees' },
      { key: 'by-scheme', title: 'Concession amount by scheme', by: 'scheme', measure: 'sum', of: 'amount', unit: 'rupees' },
    ],
    sql: `select sc.code || ' ' || sc.name as scheme, e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, b.code::text as batch, i.number as "invoiceNo",
                 x.amount, cl.claim_no as "claimNo",
                 case when l.id is null then 'Not claimed' when l.decision = 'pending' and cl.status = 'draft' then 'In a draft claim'
                      when l.decision = 'pending' then 'Claimed, awaiting sanction' when l.decision = 'sanctioned' then 'Sanctioned' else 'Turned down' end as status,
                 l.sanctioned, ri.number as "recoveryInvoice", ri.total as recovered,
                 ${HIDDEN}, coalesce(fs.academic_year_id, i.academic_year_id) as _year, null::int as _period, x.decided_at::date as _date
            from fin.concessions x join fin.schemes sc on sc.id = x.scheme_id
            join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
            join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}
            left join lateral (select l.* from fin.claim_lines l where l.concession_id = x.id order by (l.decision <> 'rejected') desc, l.created_at desc limit 1) l on true
            left join fin.claims cl on cl.id = l.claim_id
            left join fin.invoices ri on ri.id = l.recovery_invoice_id and ri.status = 'issued'
           where x.status = 'approved' and x.funded_by = 'government' and i.status = 'issued'`,
  },
  {
    key: 'results',
    title: 'Published results',
    area: 'Exams',
    description: 'Each student’s result in the latest published run for the period: SGPA, CGPA, credits and backlogs.',
    permissions: ['exm.result.view', 'exm.result.publish'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'academicYearId', 'period', 'batchId'],
    dateLabel: 'Published on',
    columns: [
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'period', label: 'Period', type: 'number' },
      { key: 'status', label: 'Result', type: 'text' },
      { key: 'sgpa', label: 'SGPA', type: 'number' },
      { key: 'cgpa', label: 'CGPA', type: 'number' },
      { key: 'creditsEarned', label: 'Credits earned', type: 'number' },
      { key: 'backlogs', label: 'Backlogs', type: 'number' },
    ],
    orderBy: '"enrolmentNo", period',
    charts: [
      { key: 'by-result', title: 'Students by result', by: 'status', measure: 'count', unit: 'students' },
      { key: 'sgpa-by-batch', title: 'Average SGPA by batch', by: 'batch', measure: 'avg', of: 'sgpa', unit: 'SGPA' },
    ],
    sql: `select e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, b.code::text as batch, run.period_seq as period, x.status::text as status,
                 x.sgpa, x.cgpa, x.credits_earned as "creditsEarned", x.backlogs,
                 ${HIDDEN}, run.academic_year_id as _year, run.period_seq as _period, run.published_at::date as _date
            from exm.results x join exm.result_runs run on run.id = x.run_id and run.status = 'published'
            join stu.enrolments e on e.id = x.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}`,
  },
  {
    key: 'early-warning',
    title: 'Early-warning flags',
    area: 'Students',
    description: 'Flags raised by the early-warning rules, with severity, status, mentor and interventions.',
    permissions: ['ews.flag.view', 'ews.flag.manage'],
    filters: ['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'batchId'],
    dateLabel: 'Raised on',
    columns: [
      { key: 'raisedOn', label: 'Raised on', type: 'date' },
      { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
      { key: 'name', label: 'Student', type: 'text' },
      { key: 'rule', label: 'Rule', type: 'text' },
      { key: 'severity', label: 'Severity', type: 'text' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'mentor', label: 'Mentor', type: 'text' },
      { key: 'interventions', label: 'Interventions', type: 'number' },
      { key: 'detail', label: 'Detail', type: 'text' },
    ],
    orderBy: '"raisedOn" desc',
    charts: [
      { key: 'by-rule', title: 'Flags by rule', by: 'rule', measure: 'count', unit: 'flags' },
      { key: 'by-severity', title: 'Flags by severity', by: 'severity', measure: 'count', unit: 'flags' },
    ],
    sql: `select f.raised_at::date as "raisedOn", e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, r.name as rule, f.severity::text as severity,
                 replace(f.status::text, '_', ' ') as status, mu.display_name as mentor,
                 (select count(*)::int from ews.interventions i where i.flag_id = f.id) as interventions, f.detail,
                 ${HIDDEN}, null::uuid as _year, null::int as _period, f.raised_at::date as _date
            from ews.flags f join ews.rules r on r.id = f.rule_id
            join stu.enrolments e on e.id = f.enrolment_id join stu.students s on s.id = e.student_id ${CLASS}
            left join ews.mentors m on m.enrolment_id = e.id left join iam.users mu on mu.id = m.mentor_user_id`,
  },
  {
    key: 'library-overdue',
    title: 'Overdue library books',
    area: 'Library',
    description: 'Books on loan past their due date, with the borrower and days overdue.',
    permissions: ['lib.report.view', 'lib.circulation.manage'],
    filters: ['date', 'institutionId'],
    dateLabel: 'Due on',
    columns: [
      { key: 'accessionNo', label: 'Accession no.', type: 'text' },
      { key: 'title', label: 'Title', type: 'text' },
      { key: 'borrower', label: 'Borrower', type: 'text' },
      { key: 'borrowerKind', label: 'Borrower is', type: 'text' },
      { key: 'issuedOn', label: 'Issued on', type: 'date' },
      { key: 'dueOn', label: 'Due on', type: 'date' },
      { key: 'daysOverdue', label: 'Days overdue', type: 'number' },
    ],
    orderBy: '"dueOn", "accessionNo"',
    charts: [
      { key: 'by-age', title: 'Overdue books by days overdue', by: 'daysOverdue', bands: [1, 8, 31, 91], bandUnit: 'days', measure: 'count', unit: 'books' },
      { key: 'by-borrower', title: 'Overdue books by borrower type', by: 'borrowerKind', measure: 'count', unit: 'books' },
    ],
    sql: `select c.accession_no as "accessionNo", t.title, coalesce(${STUDENT}, u.display_name) as borrower, l.borrower_kind::text as "borrowerKind",
                 l.issued_at::date as "issuedOn", l.due_on as "dueOn", app.today(l.institution_id) - l.due_on as "daysOverdue",
                 l.group_id as _group, l.institution_id as _inst, null::uuid as _dept, null::uuid as _campus, null::uuid as _programme,
                 null::uuid as _batch, null::uuid as _year, null::int as _period, l.due_on as _date
            from lib.loans l join lib.copies c on c.id = l.copy_id join lib.titles t on t.id = l.title_id
            left join stu.enrolments e on e.id = l.enrolment_id left join stu.students s on s.id = e.student_id
            left join iam.users u on u.id = l.user_id
           where l.status = 'on_loan' and l.due_on < app.today(l.institution_id)`,
  },
];

/** Reports whose rows are summed per student (the query returns one row per mark). */
export const GROUPED: Record<string, { by: string[]; select: string }> = {
  attendance: {
    by: ['"enrolmentNo"', 'name', 'batch', '_group', '_inst', '_dept', '_campus', '_programme', '_batch'],
    select: `count(*)::int as held, count(*) filter (where _kind = 'present')::int as present,
             count(*) filter (where _kind = 'excused')::int as excused,
             round(100.0 * count(*) filter (where _kind = 'present') / count(*), 2) as percent`,
  },
};
