'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, api, get, type Page, query } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from './ui';

export type Row = { id: string; version: number; [k: string]: unknown };

export interface Option {
  value: string;
  label: string;
}

export interface FieldDef {
  name: string;
  label: string;
  /** 'boolean' is a Yes / No choice sent as true or false. */
  type: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'ref' | 'boolean';
  required?: boolean;
  hint?: string;
  options?: Option[];
  /** For type 'ref': list endpoint, and optional field whose value filters it. */
  ref?: { path: string; dependsOn?: { field: string; param: string } };
  createOnly?: boolean;
  editOnly?: boolean;
  /** Nested object fields, written as "address.city". */
  placeholder?: string;
}

export interface ColumnDef {
  key: string;
  label: string;
  render?: (row: Row, lookups: Lookups) => React.ReactNode;
}

export interface FilterDef {
  name: string;
  label: string;
  type: 'search' | 'select' | 'ref';
  options?: Option[];
  ref?: { path: string };
}

export interface ResourceConfig {
  title: string;
  singular: string;
  description: string;
  path: string;
  permissions: { create?: string; update?: string };
  columns: ColumnDef[];
  fields: FieldDef[];
  filters?: FilterDef[];
  /** Reference lists loaded once to show names instead of ids in the table. */
  lookups?: Record<string, string>;
  rowActions?: (row: Row, lookups: Lookups) => React.ReactNode;
  emptyHint?: string;
}

export type Lookups = Record<string, Map<string, string>>;

export const statusOptions: Option[] = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

export function StatusBadge({ value }: { value: unknown }) {
  const v = String(value ?? '');
  const tone = v === 'active' ? 'good' : v === 'inactive' || v === 'expired' || v === 'cancelled' || v === 'withdrawn' ? 'bad' : 'neutral';
  return <Badge tone={tone}>{v.charAt(0).toUpperCase() + v.slice(1)}</Badge>;
}

/** Loads a reference list once and keeps id → name. */
function useOptions(path: string | undefined, params: Record<string, string | undefined> = {}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const key = path ? `${path}${query({ ...params, limit: 200 })}` : '';
  useEffect(() => {
    if (!path) return;
    const ctl = new AbortController();
    setOptions(null);
    get<Page<Row>>(key, ctl.signal)
      .then((p) => setOptions(p.data.map((r) => ({ value: r.id, label: String(r.name ?? r.displayName ?? r.code ?? r.id) }))))
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') setOptions([]);
      });
    return () => ctl.abort();
  }, [key, path]);
  return options;
}

function useLookups(defs: Record<string, string> | undefined): Lookups {
  const [lookups, setLookups] = useState<Lookups>({});
  const serial = JSON.stringify(defs ?? {});
  useEffect(() => {
    const entries = Object.entries(JSON.parse(serial) as Record<string, string>);
    const ctl = new AbortController();
    Promise.all(
      entries.map(async ([name, path]) => {
        const page = await get<Page<Row>>(`${path}?limit=200`, ctl.signal).catch(() => ({ data: [] as Row[] }));
        return [name, new Map(page.data.map((r) => [r.id, String(r.name ?? r.code ?? r.id)]))] as const;
      }),
    ).then((pairs) => {
      if (!ctl.signal.aborted) setLookups(Object.fromEntries(pairs));
    });
    return () => ctl.abort();
  }, [serial]);
  return lookups;
}

export function ResourcePage({ config }: { config: ResourceConfig }) {
  const { can } = useSession();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lookups = useLookups(config.lookups);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await get<Page<Row>>(`${config.path}${query({ ...filters, limit: 25, cursor: after })}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.nextCursor);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load');
      } finally {
        setLoading(false);
      }
    },
    [config.path, filters],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250); // debounce typing in search
    return () => clearTimeout(t);
  }, [load]);

  const canCreate = !!config.permissions.create && can(config.permissions.create);
  const canUpdate = !!config.permissions.update && can(config.permissions.update);

  return (
    <div>
      <PageHeader
        title={config.title}
        description={config.description}
        actions={canCreate ? <Button onClick={() => setEditing('new')}>New {config.singular.toLowerCase()}</Button> : undefined}
      />

      {config.filters?.length ? (
        <div className="mb-4 flex flex-wrap gap-3" role="search">
          {config.filters.map((f) => (
            <FilterControl key={f.name} def={f} value={filters[f.name] ?? ''} onChange={(v) => setFilters((s) => ({ ...s, [f.name]: v }))} />
          ))}
        </div>
      ) : null}

      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {error ? (
        <div className="mb-4">
          <Alert>
            {error}{' '}
            <button className="underline" onClick={() => void load()}>
              Retry
            </button>
          </Alert>
        </div>
      ) : null}

      {!loading && !error && rows.length === 0 ? (
        <EmptyState title={`No ${config.title.toLowerCase()} found`}>
          {Object.values(filters).some(Boolean) ? 'Try clearing the filters.' : config.emptyHint}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs uppercase tracking-wide text-muted">
              <tr>
                {config.columns.map((c) => (
                  <th key={c.key} scope="col" className="px-4 py-3 font-medium">
                    {c.label}
                  </th>
                ))}
                {canUpdate || config.rowActions ? (
                  <th scope="col" className="px-4 py-3">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody aria-busy={loading}>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0 hover:bg-surface/60">
                  {config.columns.map((c) => (
                    <td key={c.key} className="px-4 py-3">
                      {c.render ? c.render(r, lookups) : String(r[c.key] ?? '—')}
                    </td>
                  ))}
                  {canUpdate || config.rowActions ? (
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {config.rowActions?.(r, lookups)}
                      {canUpdate ? (
                        <Button variant="ghost" onClick={() => setEditing(r)} aria-label={`Edit ${String(r.name ?? r.code ?? '')}`}>
                          Edit
                        </Button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
              {loading
                ? Array.from({ length: rows.length ? 1 : 4 }, (_, i) => (
                    <tr key={`sk-${i}`}>
                      <td colSpan={config.columns.length + 1} className="px-4 py-3">
                        <div className="h-4 animate-pulse rounded bg-line" />
                      </td>
                    </tr>
                  ))
                : null}
            </tbody>
          </table>
        </div>
      )}

      {cursor && !loading ? (
        <div className="mt-4 text-center">
          <Button variant="secondary" onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      ) : null}

      <ResourceForm
        config={config}
        row={editing}
        onClose={() => setEditing(null)}
        onSaved={(saved, created) => {
          setEditing(null);
          setNotice(`${config.singular} ${created ? 'created' : 'saved'}: ${String(saved.name ?? saved.code ?? saved.affiliationNo ?? '')}`);
          void load();
        }}
      />
    </div>
  );
}

function FilterControl({ def, value, onChange }: { def: FilterDef; value: string; onChange: (v: string) => void }) {
  const options = useOptions(def.type === 'ref' ? def.ref?.path : undefined);
  if (def.type === 'search') {
    return (
      <Input
        type="search"
        aria-label={def.label}
        placeholder={def.label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-64"
      />
    );
  }
  const opts = def.type === 'ref' ? (options ?? []) : (def.options ?? []);
  return (
    <Select aria-label={def.label} value={value} onChange={(e) => onChange(e.target.value)} className="w-56">
      <option value="">{def.label}: all</option>
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

function getPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = (o[k] ??= {}) as Record<string, unknown>;
  o[keys.at(-1)!] = value;
}

function ResourceForm({
  config,
  row,
  onClose,
  onSaved,
}: {
  config: ResourceConfig;
  row: Row | 'new' | null;
  onClose: () => void;
  onSaved: (row: Row, created: boolean) => void;
}) {
  const isNew = row === 'new';
  const fields = useMemo(
    () => config.fields.filter((f) => (isNew ? !f.editOnly : !f.createOnly)),
    [config.fields, isNew],
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!row) return;
    const init: Record<string, string> = {};
    for (const f of config.fields) {
      const v = row === 'new' ? (f.type === 'select' && f.required ? f.options?.[0]?.value : f.type === 'boolean' ? 'false' : undefined) : getPath(row, f.name);
      init[f.name] = v === undefined || v === null ? '' : String(v);
    }
    setValues(init);
    setErrors({});
    setFormError(null);
    setReason('');
    setConfirmDeactivate(false);
  }, [row, config.fields]);

  if (!row) return null;

  const original = row === 'new' ? null : row;
  const deactivating =
    !!original && ['inactive', 'cancelled', 'withdrawn'].includes(values.status) && values.status !== original.status;

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (deactivating && !confirmDeactivate) {
      setConfirmDeactivate(true);
      return;
    }
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      const raw = values[f.name] ?? '';
      const before = original ? getPath(original, f.name) : undefined;
      let v: unknown = raw.trim() === '' ? undefined : f.type === 'number' ? Number(raw) : f.type === 'boolean' ? raw === 'true' : raw.trim();
      if (original) {
        if (String(before ?? '') === raw) continue; // send only changes
        if (v === undefined) v = null;
      }
      if (v !== undefined) setPath(body, f.name, v);
    }
    // Nested objects (such as address) are replaced whole, so send every part of a changed one.
    for (const prefix of new Set(fields.filter((f) => f.name.includes('.')).map((f) => f.name.split('.')[0]))) {
      if (!(prefix in body)) continue;
      const whole: Record<string, unknown> = {};
      for (const f of fields.filter((x) => x.name.startsWith(`${prefix}.`))) {
        const raw = (values[f.name] ?? '').trim();
        if (raw) whole[f.name.slice(prefix.length + 1)] = raw;
      }
      body[prefix] = whole;
    }
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const saved = isNew
        ? await api<Row>('POST', config.path, { body })
        : await api<Row>('PATCH', `${config.path}/${original!.id}`, { body, ifMatch: original!.version, reason: reason || undefined });
      onSaved(saved, isNew);
    } catch (err) {
      setConfirmDeactivate(false);
      if (err instanceof ApiError) {
        const fieldErrors: Record<string, string> = {};
        for (const fe of err.errors) fieldErrors[fe.path] = fe.message;
        setErrors(fieldErrors);
        setFormError(
          err.status === 412
            ? 'Someone else changed this record while you were editing. Close and reopen it to see the latest version.'
            : err.slug === 'mfa-required'
              ? 'This action needs two-step verification. Set it up under Account security, then sign in again.'
              : (err.detail ?? err.title),
        );
      } else setFormError('Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open title={isNew ? `New ${config.singular.toLowerCase()}` : `Edit ${config.singular.toLowerCase()}`} onClose={onClose} wide={fields.length > 6}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {formError ? <Alert>{formError}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.name} className={f.type === 'textarea' ? 'sm:col-span-2' : undefined}>
              <FieldControl
                def={f}
                value={values[f.name] ?? ''}
                values={values}
                error={errors[f.name]}
                onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))}
              />
            </div>
          ))}
        </div>
        {confirmDeactivate ? (
          <Alert tone="warning">
            <p className="font-medium">Change the status to {values.status}?</p>
            <p className="mt-1">The record is kept with its history, but it can no longer be used for new work.</p>
            <div className="mt-3">
              <Field label="Reason (saved in the audit log)">
                {(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />}
              </Field>
            </div>
          </Alert>
        ) : null}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} variant={confirmDeactivate ? 'danger' : 'primary'}>
            {confirmDeactivate ? 'Confirm change' : isNew ? 'Create' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FieldControl({
  def,
  value,
  values,
  error,
  onChange,
}: {
  def: FieldDef;
  value: string;
  values: Record<string, string>;
  error?: string;
  onChange: (v: string) => void;
}) {
  const depends = def.ref?.dependsOn;
  const options = useOptions(
    def.type === 'ref' && (!depends || values[depends.field]) ? def.ref?.path : undefined,
    depends ? { [depends.param]: values[depends.field] } : {},
  );
  return (
    <Field label={def.label} error={error} hint={def.hint} required={def.required}>
      {(id, describedBy) => {
        const common = { id, 'aria-describedby': describedBy, 'aria-invalid': !!error, required: def.required };
        switch (def.type) {
          case 'textarea':
            return <Textarea {...common} rows={3} value={value} onChange={(e) => onChange(e.target.value)} />;
          case 'select':
            return (
              <Select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
                {!def.required ? <option value="">—</option> : null}
                {def.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            );
          case 'boolean':
            return (
              <Select {...common} value={value || 'false'} onChange={(e) => onChange(e.target.value)}>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            );
          case 'ref':
            return (
              <Select {...common} value={value} onChange={(e) => onChange(e.target.value)} disabled={!!depends && !values[depends.field]}>
                <option value="">{options === null ? (depends && !values[depends.field] ? 'Choose the parent first' : 'Loading…') : 'Select…'}</option>
                {options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            );
          default:
            return (
              <Input
                {...common}
                type={def.type}
                value={value}
                placeholder={def.placeholder}
                onChange={(e) => onChange(e.target.value)}
              />
            );
        }
      }}
    </Field>
  );
}
