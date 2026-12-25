import type { Tx } from './db.service';
import { notFound, Problem } from './problem';
import { type Page, toPage } from './pagination';

/** Maps API field names (camelCase) to columns (snake_case) for one table. */
export interface TableDef {
  table: string;
  /** Output and writable fields. `id`, `version`, timestamps are always returned. */
  fields: Record<string, string>;
  jsonFields?: string[];
  /** Money and other numeric columns, returned as numbers rather than strings. */
  numberFields?: string[];
}

const systemColumns = `id, version, created_at as "createdAt", updated_at as "updatedAt"`;

export function selectList(def: TableDef): string {
  const cols = Object.entries(def.fields).map(([api, col]) => `${col}${def.numberFields?.includes(api) ? '::float8' : ''} as "${api}"`);
  return `${systemColumns}, ${cols.join(', ')}`;
}

export interface Filter {
  where: string[];
  params: unknown[];
}

export function filter(): Filter & { add(clause: (p: string) => string, value: unknown): void } {
  const f = {
    where: [] as string[],
    params: [] as unknown[],
    add(clause: (p: string) => string, value: unknown) {
      if (value === undefined || value === null || value === '') return;
      f.params.push(value);
      f.where.push(clause(`$${f.params.length}`));
    },
  };
  return f;
}

export async function listRows<T extends { id: string }>(
  tx: Tx,
  def: TableDef,
  f: Filter,
  page: { limit: number; cursor?: string },
): Promise<Page<T>> {
  const params = [...f.params];
  const where = [...f.where];
  if (page.cursor) {
    params.push(page.cursor);
    where.push(`id > $${params.length}`);
  }
  params.push(page.limit + 1);
  const sql = `select ${selectList(def)} from ${def.table}
    ${where.length ? `where ${where.join(' and ')}` : ''} order by id limit $${params.length}`;
  const { rows } = await tx.query(sql, params);
  return toPage(rows as T[], page.limit);
}

export async function getRow<T>(tx: Tx, def: TableDef, id: string, what: string, lock = false): Promise<T> {
  const { rows } = await tx.query(
    `select ${selectList(def)} from ${def.table} where id = $1 ${lock ? 'for update' : ''}`,
    [id],
  );
  if (!rows[0]) throw notFound(what);
  return rows[0] as T;
}

export async function insertRow<T>(tx: Tx, def: TableDef, values: Record<string, unknown>, actorId: string): Promise<T> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const cols = entries.map(([k]) => column(def, k));
  const params = entries.map(([k, v]) => encode(def, k, v));
  const sql = `insert into ${def.table} (${[...cols, 'created_by', 'updated_by'].join(', ')})
    values (${[...params, actorId, actorId].map((_, i) => `$${i + 1}`).join(', ')})
    returning ${selectList(def)}`;
  const { rows } = await tx.query(sql, [...params, actorId, actorId]);
  return rows[0] as T;
}

/** Optimistic-locked update: fails with 412 if the row changed since it was read. */
export async function updateRow<T>(
  tx: Tx,
  def: TableDef,
  id: string,
  expectedVersion: number,
  values: Record<string, unknown>,
  what: string,
): Promise<T> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (!entries.length) return getRow<T>(tx, def, id, what);
  const sets = entries.map(([k], i) => `${column(def, k)} = $${i + 3}`);
  const { rows } = await tx.query(
    `update ${def.table} set ${sets.join(', ')} where id = $1 and version = $2 returning ${selectList(def)}`,
    [id, expectedVersion, ...entries.map(([k, v]) => encode(def, k, v))],
  );
  if (rows[0]) return rows[0] as T;
  await getRow(tx, def, id, what); // 404 if not visible
  throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
}

function column(def: TableDef, field: string): string {
  const col = def.fields[field];
  if (!col) throw new Error(`Unknown field ${field} for ${def.table}`);
  return col;
}

function encode(def: TableDef, field: string, value: unknown): unknown {
  return def.jsonFields?.includes(field) && value !== null ? JSON.stringify(value) : value;
}
