import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';
import { ExamsService } from '../exm/exams.service';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import { QuestionsService } from '../qbk/questions.service';
import { StudentsService } from '../stu/students.service';
import { HrService } from '../hr/hr.service';
import { CurriculumService } from '../acad/curriculum.service';
import { FeedbackService } from '../fbk/feedback.service';
import { FeesService } from '../fin/fees.service';
import { LibraryService } from '../library/library.service';
import { AlumniService } from '../alumni/alumni.service';
import { AttendanceService } from '../att/attendance.service';
import { type Deps, type RowError, type SheetRow, type TemplateDef, TEMPLATES } from './templates';
import { readCsv, writeCsv } from './csv';
import { type Cell, readXlsx, SpreadsheetError, type Workbook, writeWorkbook } from './xlsx';

/** Imports are spreadsheets of at most a few thousand rows; anything larger is refused before it is opened. */
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
const META = '_meta';
const PREVIEW_ROWS = 200;
const MAX_ISSUES = 5000;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV = 'text/csv; charset=utf-8';

/** Everyone who can use some template, for the route guards; the service checks the template itself. */
export const IMPORTERS = [...new Set(Object.values(TEMPLATES).flatMap((t) => t.permissions))];
const HISTORY = 'imp.history.view';

export const listQuery = z.object({
  institutionId: uuid.optional(),
  template: z.string().regex(/^[A-Z]{2}-v\d{1,3}$/).optional(),
  status: z.enum(['checked', 'imported', 'discarded']).optional(),
  mine: z.enum(['true', 'false']).optional(),
});

interface Issue extends RowError {
  level: 'error' | 'warning';
}

const BATCH = `
  select b.id, b.version, b.template, b.context, b.institution_id as "institutionId", i.name as "institutionName",
         b.file_name as "fileName", b.file_sha256 as "sha256", b.file_size as "sizeBytes", b.status,
         b.rows_total as "rowsTotal", b.rows_valid as "rowsValid", b.rows_error as "rowsError",
         b.created_at as "createdAt", b.created_by as "createdBy", u.display_name as "createdByName",
         b.imported_at as "importedAt", cardinality(b.created_ids) as "createdCount"
    from imp.batches b join org.institutions i on i.id = b.institution_id join iam.users u on u.id = b.created_by`;

type BatchRow = Record<string, unknown> & { id: string; version: number; template: string; status: string; createdBy: string; institutionId: string };

@Injectable()
export class ImportService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
    private readonly exams: ExamsService,
    private readonly questions: QuestionsService,
    private readonly students: StudentsService,
    private readonly hr: HrService,
    private readonly curriculum: CurriculumService,
    private readonly feedback: FeedbackService,
    private readonly attendance: AttendanceService,
    private readonly fees: FeesService,
    private readonly alumni: AlumniService,
    private readonly library: LibraryService,
  ) {}

  templates(access: AccessContext) {
    return Object.values(TEMPLATES)
      .filter((t) => t.permissions.some((p) => access.has(p)))
      .map((t) => ({ code: t.code, title: t.title, contextKeys: t.contextKeys, headers: t.headers, required: t.required }));
  }

  /**
   * The template, filled with what the user may import into, and a hidden sheet naming the template and its context.
   * With ?format=csv, only the main sheet as CSV.
   */
  async template(access: AccessContext, code: string, query: Record<string, unknown>) {
    const { def, ctx } = this.resolve(access, code, query);
    const built = await def.build(access, ctx, this.deps(access));
    if (query.format === 'csv') {
      const main = built.sheets.find((s) => s.name === def.sheet);
      return { name: built.fileName.replace(/\.xlsx$/i, '') + '.csv', mediaType: CSV, content: writeCsv(main?.rows ?? [def.headers]) };
    }
    const meta: Cell[][] = [['template', def.code], ...def.contextKeys.map((k) => [k, ctx[k]] as Cell[])];
    return {
      name: built.fileName,
      mediaType: XLSX,
      content: writeWorkbook([...built.sheets, { name: META, hidden: true, rows: meta }]),
    };
  }

  /**
   * Reads and checks an upload without changing anything but the import history: the file is kept,
   * every row is checked through the module's rules, and the result waits to be confirmed or discarded.
   */
  async check(access: AccessContext, code: string, query: Record<string, unknown>, content: unknown, rawName: string | undefined) {
    const { def, ctx } = this.resolve(access, code, query);
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    if (content.length > IMPORT_MAX_BYTES) throw unprocessable('File too large', [{ path: 'file', message: `at most ${IMPORT_MAX_BYTES / 1024 / 1024} MB` }]);
    // An .xlsx carries a hidden sheet naming its page; a CSV (plain text) is only the main sheet, checked against this page.
    const kind = detect(content)?.kind;
    if (kind !== 'xlsx' && kind !== 'txt') throw unprocessable('Not an Excel workbook or a CSV file', [{ path: 'file', message: 'upload the .xlsx template, filled in, or its main sheet saved as CSV UTF-8' }]);
    const csv = kind === 'txt';
    let wb: Workbook;
    try {
      wb = csv ? readCsv(content, def.sheet) : readXlsx(content);
    } catch (e) {
      if (e instanceof SpreadsheetError) throw unprocessable('The file cannot be read', [{ path: 'file', message: e.message }]);
      throw e;
    }
    if (!csv) this.checkMeta(def, ctx, wb);
    const { headers, rows } = this.rowsOf(def, wb);
    const deps = this.deps(access);
    const owner = await def.owner(access, ctx, deps);
    const result = await def.check(access, ctx, rows, deps);
    const issues: Issue[] = [
      ...(rows.length === 0 ? [{ row: 0, column: '', message: 'The file has no filled rows', level: 'error' as const }] : []),
      ...result.errors.map((e) => ({ ...e, level: 'error' as const })),
      ...result.warnings.map((e) => ({ ...e, level: 'warning' as const })),
    ]
      .sort((a, b) => a.row - b.row)
      .slice(0, MAX_ISSUES);
    const errorRows = new Set(issues.filter((i) => i.level === 'error').map((i) => i.row));
    const hasErrors = issues.some((i) => i.level === 'error');

    let name = cleanName(rawName, csv ? 'csv' : 'xlsx');
    if (csv && !/\.csv$/i.test(name)) name = `${name.replace(/\.xlsx$/i, '')}.csv`;
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    let batch: BatchRow;
    try {
      batch = await this.db.tx(access, async (tx) => {
        const id = (
          await tx.query(
            `insert into imp.batches (group_id, institution_id, template, context, file_name, file_key, file_sha256, file_size,
                                      rows_total, rows_valid, rows_error, errors, payload, created_by, updated_by)
             values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $14) returning id`,
            [
              owner.groupId, owner.institutionId, def.code, JSON.stringify(ctx), name, key, sha, content.length,
              rows.length, hasErrors ? 0 : result.payload.length, [...errorRows].filter((r) => r > 0).length,
              JSON.stringify(issues), JSON.stringify(hasErrors ? [] : result.payload), access.user.id,
            ],
          )
        ).rows[0].id as string;
        await tx.query(`select ops.log_event('imp.checked', 'imp.batches', $1, $2::jsonb)`, [
          id,
          JSON.stringify({ groupId: owner.groupId, institutionId: owner.institutionId, template: def.code, fileName: name, sha256: sha, rows: rows.length, errors: issues.filter((i) => i.level === 'error').length }),
        ]);
        return this.one(tx, id);
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
    const issuesByRow = new Map<number, Issue[]>();
    for (const i of issues) issuesByRow.set(i.row, [...(issuesByRow.get(i.row) ?? []), i]);
    return {
      ...batch,
      issues,
      columns: headers,
      preview: rows.slice(0, PREVIEW_ROWS).map((r) => ({
        row: r.row,
        values: headers.map((h) => (def.sensitive?.includes(h) ? mask(r.cells[h] ?? null) : (r.cells[h] ?? null))),
        issues: issuesByRow.get(r.row) ?? [],
      })),
    };
  }

  /** Writes a checked batch through the module's own rules, in one transaction with the batch's own update. */
  async confirm(access: AccessContext, id: string, version: number) {
    const b = await this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select id, version, template, context, status, created_by as "createdBy", file_name as "fileName", payload,
                group_id as "groupId", institution_id as "institutionId",
                jsonb_path_exists(errors, '$[*] ? (@.level == "error")') as "hasErrors"
           from imp.batches where id = $1`,
        [id],
      );
      return rows[0] as
        | { id: string; version: number; groupId: string; institutionId: string; template: string; context: Record<string, string>; status: string; createdBy: string; fileName: string; payload: unknown[]; hasErrors: boolean }
        | undefined;
    });
    if (!b) throw notFound('Import');
    if (b.createdBy !== access.user.id) {
      if (!access.has(HISTORY, { groupId: b.groupId, institutionId: b.institutionId })) throw notFound('Import');
      throw forbidden('Only the person who uploaded the file can confirm it');
    }
    if (b.version !== version) throw precondition();
    if (b.status !== 'checked') throw new Problem(409, 'conflict', 'Conflict', `This import is already ${b.status}`);
    if (b.hasErrors) throw new Problem(409, 'conflict', 'Conflict', 'Fix the errors in the file and upload it again');
    const def = TEMPLATES[b.template];
    if (!def) throw notFound('Template');
    const note = `Imported from ${b.fileName}`.slice(0, 500);
    let out: BatchRow | undefined;
    await def.write(access, b.context, b.payload, this.deps(access), note, async (tx, ids) => {
      const done = await tx.query(
        `update imp.batches set status = 'imported', imported_at = now(), created_ids = $3::uuid[], payload = '[]', updated_by = $4
          where id = $1 and version = $2 and status = 'checked'`,
        [id, version, ids, access.user.id],
      );
      if (done.rowCount !== 1) throw precondition();
      await tx.query(`select ops.log_event('imp.imported', 'imp.batches', $1, $2::jsonb)`, [id, JSON.stringify({ groupId: b.groupId, institutionId: b.institutionId, template: b.template, rows: b.payload.length, created: ids.length })]);
      out = await this.one(tx, id);
    });
    return out!;
  }

  discard(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const b = await this.visible(tx, access, id);
      if (b.createdBy !== access.user.id) throw forbidden('Only the person who uploaded the file can discard it');
      const groupId = (await tx.query('select group_id from imp.batches where id = $1', [id])).rows[0].group_id as string;
      if (b.version !== version) throw precondition();
      if (b.status !== 'checked') throw new Problem(409, 'conflict', 'Conflict', `This import is already ${b.status}`);
      await tx.query(`update imp.batches set status = 'discarded', payload = '[]', updated_by = $2 where id = $1`, [id, access.user.id]);
      await tx.query(`select ops.log_event('imp.discarded', 'imp.batches', $1, $2::jsonb)`, [id, JSON.stringify({ groupId, institutionId: b.institutionId, template: b.template })]);
      return this.one(tx, id);
    });
  }

  /** The user's own imports, and every import in scope for holders of imp.history.view. */
  list(access: AccessContext, q: z.infer<typeof listQuery>) {
    const s = access.scopeOf(HISTORY);
    const mine = q.mine === 'true';
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${BATCH}
          where (b.created_by = $1 or (not $2 and ($3 or b.group_id = any($4::uuid[]) or b.institution_id = any($5::uuid[]))))
            and ($6::uuid is null or b.institution_id = $6) and ($7::text is null or b.template = $7) and ($8::text is null or b.status::text = $8)
          order by b.created_at desc limit 500`,
        [access.user.id, mine, s.all, s.groupIds, s.institutionIds, q.institutionId ?? null, q.template ?? null, q.status ?? null],
      );
      return { items: rows.map((r) => ({ ...r, templateTitle: TEMPLATES[r.template as string]?.title ?? r.template })), canSeeAll: access.has(HISTORY) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const b = await this.visible(tx, access, id);
      const errors = (await tx.query('select errors from imp.batches where id = $1', [id])).rows[0].errors as Issue[];
      return { ...b, templateTitle: TEMPLATES[b.template]?.title ?? b.template, issues: errors, canConfirm: b.createdBy === access.user.id && b.status === 'checked' };
    });
  }

  /** The file as it was uploaded. */
  async file(access: AccessContext, id: string) {
    const f = await this.db.tx(access, async (tx) => {
      const b = await this.visible(tx, access, id);
      const def = TEMPLATES[b.template];
      if (def?.sensitive?.length && b.createdBy !== access.user.id) {
        const groupId = (await tx.query('select group_id from imp.batches where id = $1', [id])).rows[0].group_id as string;
        // The original holds personal identifiers: only people who could have imported it themselves may download it.
        if (!def.permissions.some((p) => access.has(p, { groupId, institutionId: b.institutionId }))) {
          throw forbidden('This file holds personal identifiers; only the uploader and people who manage these records can download it');
        }
      }
      return (await tx.query('select file_key as key, file_name as name from imp.batches where id = $1', [id])).rows[0] as { key: string; name: string };
    });
    const content = await this.store.read(f.key);
    return { name: f.name, mediaType: detect(content)?.kind === 'txt' ? CSV : XLSX, content };
  }

  /** The uploaded rows with an Errors column, and file-wide problems on a sheet of their own. */
  async errorReport(access: AccessContext, id: string) {
    const f = await this.db.tx(access, async (tx) => {
      const b = await this.visible(tx, access, id);
      const { rows } = await tx.query('select file_key as key, file_name as name, errors from imp.batches where id = $1', [id]);
      return { ...rows[0], template: b.template } as { key: string; name: string; errors: Issue[]; template: string };
    });
    const def = TEMPLATES[f.template];
    if (!def) throw notFound('Template');
    const original = await this.store.read(f.key);
    const wb = detect(original)?.kind === 'txt' ? readCsv(original, def.sheet) : readXlsx(original);
    const sheet = wb.sheets.find((s) => s.name === def.sheet)?.rows ?? [];
    const byRow = new Map<number, string[]>();
    for (const e of f.errors) {
      const text = `${e.level === 'warning' ? 'Warning: ' : ''}${e.column ? `${e.column}: ` : ''}${e.message}`;
      byRow.set(e.row, [...(byRow.get(e.row) ?? []), text]);
    }
    const hidden = new Set((sheet[0] ?? []).flatMap((h, i) => (def.sensitive?.includes(String(h ?? '').trim()) ? [i] : [])));
    const width = Math.max(def.headers.length, ...sheet.map((r) => r.length));
    const pad = (r: Cell[]) => [...r, ...Array<Cell>(Math.max(0, width - r.length)).fill(null)].map((c, i) => (hidden.has(i) ? mask(c) : c));
    const rows: Cell[][] = sheet.map((r, i) => (i === 0 ? [...r, ...Array<Cell>(Math.max(0, width - r.length)).fill(null), 'Errors'] : [...pad(r), (byRow.get(i + 1) ?? []).join('; ')]));
    const general = byRow.get(0) ?? [];
    const base = f.name.replace(/\.(xlsx|csv)$/i, '');
    return {
      name: `${base}-errors.xlsx`,
      mediaType: XLSX,
      content: writeWorkbook([
        { name: def.sheet, header: true, rows },
        ...(general.length ? [{ name: 'File errors', header: true, widths: [100], rows: [['Problem'], ...general.map((g) => [g] as Cell[])] }] : []),
      ]),
    };
  }

  // ------------------------------------------------------------ helpers

  private resolve(access: AccessContext, code: string, query: Record<string, unknown>) {
    const def = TEMPLATES[code];
    if (!def) throw notFound('Template');
    if (!def.permissions.some((p) => access.has(p))) throw forbidden(`You cannot use the ${def.title} template`);
    const ctx: Record<string, string> = {};
    for (const k of def.contextKeys) {
      const v = uuid.safeParse(query[k]);
      if (!v.success) throw unprocessable('Validation failed', [{ path: k, message: 'required, an id' }]);
      ctx[k] = v.data;
    }
    return { def, ctx };
  }

  private deps(access: AccessContext): Deps {
    return { exams: this.exams, questions: this.questions, students: this.students, hr: this.hr, curriculum: this.curriculum, feedback: this.feedback, attendance: this.attendance, fees: this.fees, alumni: this.alumni, library: this.library, read: (fn) => this.db.tx(access, fn) };
  }

  /** The hidden sheet must name this template and the same context, so a file goes back where it came from. */
  private checkMeta(def: TemplateDef, ctx: Record<string, string>, wb: Workbook) {
    const meta = wb.sheets.find((s) => s.name === META);
    if (!meta) throw unprocessable('Not a UCMAQS template', [{ path: 'file', message: 'download the template from this page, fill it in and upload it' }]);
    const m = new Map(meta.rows.map((r) => [String(r[0] ?? ''), String(r[1] ?? '')]));
    if (m.get('template') !== def.code) {
      throw unprocessable('Wrong template', [{ path: 'file', message: `this file is the ${m.get('template') || 'unknown'} template; this page takes ${def.code}` }]);
    }
    for (const k of def.contextKeys) {
      if (m.get(k) !== ctx[k]) throw unprocessable('Wrong template', [{ path: 'file', message: 'this file was downloaded for another mark sheet, subject, batch, institution or programme version; download the template from this page' }]);
    }
  }

  private rowsOf(def: TemplateDef, wb: Workbook): { headers: string[]; rows: SheetRow[] } {
    const sheet = wb.sheets.find((s) => s.name === def.sheet);
    if (!sheet) throw unprocessable('Sheet missing', [{ path: 'file', message: `the workbook has no "${def.sheet}" sheet` }]);
    const headers = (sheet.rows[0] ?? []).map((h) => String(h ?? '').trim());
    while (headers.length && !headers[headers.length - 1]) headers.pop();
    const problems: { path: string; message: string }[] = [];
    const seen = new Set<string>();
    headers.forEach((h, i) => {
      if (!h) problems.push({ path: 'header', message: `column ${i + 1} has no header` });
      else if (!def.headers.includes(h)) problems.push({ path: 'header', message: `"${h}" is not a column of this template` });
      else if (seen.has(h)) problems.push({ path: 'header', message: `"${h}" appears twice` });
      seen.add(h);
    });
    for (const r of def.required) if (!seen.has(r)) problems.push({ path: 'header', message: `the "${r}" column is missing` });
    if (problems.length) throw unprocessable('The columns do not match the template', problems);
    const rows: SheetRow[] = [];
    sheet.rows.slice(1).forEach((r, i) => {
      if (!r.some((c) => c !== null && String(c).trim() !== '')) return;
      const cells: Record<string, Cell> = {};
      headers.forEach((h, j) => (cells[h] = r[j] ?? null));
      rows.push({ row: i + 2, cells });
    });
    return { headers, rows };
  }

  private async one(tx: Tx, id: string) {
    return (await tx.query(`${BATCH} where b.id = $1`, [id])).rows[0] as BatchRow;
  }

  private async visible(tx: Tx, access: AccessContext, id: string) {
    const b = await this.one(tx, id);
    if (!b) throw notFound('Import');
    const groupId = (await tx.query('select group_id from imp.batches where id = $1', [id])).rows[0].group_id as string;
    if (b.createdBy !== access.user.id && !access.has(HISTORY, { groupId, institutionId: b.institutionId })) throw notFound('Import');
    return b;
  }
}

/** Shows only the last four characters of an identifier. */
const mask = (v: Cell): Cell => {
  const t = v === null ? '' : String(v).replace(/\s+/g, '');
  return t ? `${'X'.repeat(Math.max(0, t.length - 4))}${t.slice(-4)}` : null;
};

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
