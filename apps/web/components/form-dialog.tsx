'use client';

import { useState } from 'react';
import { errorText } from './academics';
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from './ui';

export interface FormField {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'textarea';
  required?: boolean;
  hint?: string;
  options?: { value: string; label: string }[];
  /** Shown only when this returns true for the current values. */
  when?: (values: Record<string, string>) => boolean;
}

/** A small dialog form. Values are strings; `submit` converts them and calls the API. */
export function FormDialog({
  open,
  title,
  fields,
  initial = {},
  submitLabel = 'Save',
  wide,
  intro,
  submit,
  onClose,
  onDone,
}: {
  open: boolean;
  title: string;
  fields: FormField[];
  initial?: Record<string, string>;
  submitLabel?: string;
  wide?: boolean;
  intro?: React.ReactNode;
  submit: (values: Record<string, string>) => Promise<unknown>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setValues({ ...initial });
      setError(null);
    }
  }
  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await submit(values);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));
  return (
    <Dialog open={open} title={title} onClose={onClose} wide={wide}>
      <form onSubmit={run} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {intro}
        <FormFields fields={fields} values={values} set={set} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The inputs of a FormField list, for forms that are not in a dialog. */
export function FormFields({ fields, values, set }: { fields: FormField[]; values: Record<string, string>; set: (k: string, v: string) => void }) {
  return (
    <>
      {fields
      .filter((f) => !f.when || f.when(values))
      .map((f) =>
        f.type === 'checkbox' ? (
          <label key={f.name} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={values[f.name] === 'true'} onChange={(e) => set(f.name, String(e.target.checked))} />
            {f.label}
          </label>
        ) : (
          <Field key={f.name} label={f.label} required={f.required} hint={f.hint}>
            {(id) =>
              f.type === 'select' ? (
                <Select id={id} required={f.required} value={values[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="">{f.required ? 'Select…' : 'Not set'}</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : f.type === 'textarea' ? (
                <Textarea
                  id={id}
                  rows={14}
                  spellCheck={false}
                  className="font-mono text-xs"
                  required={f.required}
                  value={values[f.name] ?? ''}
                  onChange={(e) => set(f.name, e.target.value)}
                />
              ) : (
                <Input
                  id={id}
                  type={f.type ?? 'text'}
                  step={f.type === 'number' ? 'any' : undefined}
                  required={f.required}
                  value={values[f.name] ?? ''}
                  onChange={(e) => set(f.name, e.target.value)}
                />
              )
            }
          </Field>
        ),
      )}
    </>
  );
}

/** "" → null, otherwise trimmed. */
export const orNull = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
export const numOrNull = (v: string | undefined) => (v && v.trim() ? Number(v) : null);
