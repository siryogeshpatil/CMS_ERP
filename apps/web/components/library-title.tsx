'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText } from '@/components/academics';
import { DIGITAL, MATERIAL, useInstitutionChoice } from '@/components/library';
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

export interface TitleRow {
  id: string;
  version: number;
  institutionId: string;
  material: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  publisher: string | null;
  edition: string | null;
  year: number | null;
  isbn: string | null;
  issn: string | null;
  callNumber: string | null;
  subjects: string[];
  language: string | null;
  description: string;
  url: string | null;
  accessNote: string | null;
  active: boolean;
  digital: boolean;
  inCirculation: number;
  available: number;
  waiting: number;
}

const lines = (s: string) =>
  s
    .split(/[\n;]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** New or edit title. Authors and subjects are entered one per line. */
export function TitleDialog({ open, existing, onClose, onSaved }: { open: boolean; existing: TitleRow | null; onClose: () => void; onSaved?: () => void }) {
  const router = useRouter();
  const { institutionId, picker } = useInstitutionChoice();
  const blank = { material: 'book', title: '', subtitle: '', authors: '', publisher: '', edition: '', year: '', isbn: '', issn: '', callNumber: '', subjects: '', language: '', description: '', url: '', accessNote: '', active: true };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(
        existing
          ? {
              material: existing.material, title: existing.title, subtitle: existing.subtitle ?? '', authors: existing.authors.join('\n'), publisher: existing.publisher ?? '',
              edition: existing.edition ?? '', year: existing.year ? String(existing.year) : '', isbn: existing.isbn ?? '', issn: existing.issn ?? '',
              callNumber: existing.callNumber ?? '', subjects: existing.subjects.join('\n'), language: existing.language ?? '', description: existing.description,
              url: existing.url ?? '', accessNote: existing.accessNote ?? '', active: existing.active,
            }
          : blank,
      );
    }
  }
  const digital = DIGITAL.has(v.material);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const opt = (s: string) => s.trim() || null;
    const body = {
      material: v.material, title: v.title.trim(), subtitle: opt(v.subtitle), authors: lines(v.authors), publisher: opt(v.publisher), edition: opt(v.edition),
      year: v.year ? Number(v.year) : null, isbn: opt(v.isbn), issn: opt(v.issn), callNumber: opt(v.callNumber), subjects: lines(v.subjects),
      language: opt(v.language), description: v.description.trim(), url: digital ? opt(v.url) : null, accessNote: digital ? opt(v.accessNote) : null,
    };
    try {
      if (existing) {
        await api('PATCH', `/library-titles/${existing.id}`, { body: { ...body, active: v.active }, ifMatch: existing.version });
        onSaved?.();
        onClose();
      } else {
        const t = await post<{ id: string }>('/library-titles', { institutionId, ...body });
        router.push(`/library-catalogue/${t.id}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.title}` : 'New title'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? picker : null}
        <Field label="Type" required>
          {(id) => (
            <Select id={id} value={v.material} onChange={(e) => setV({ ...v, material: e.target.value })}>
              {Object.entries(MATERIAL)
                .filter(([k]) => !existing || DIGITAL.has(k) === DIGITAL.has(existing.material))
                .map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        {text('title', 'Title', { required: true, maxLength: 500 })}
        {text('subtitle', 'Subtitle', { maxLength: 500 })}
        <Field label="Authors" hint="One per line">
          {(id) => <Textarea id={id} rows={2} value={v.authors} onChange={(e) => setV({ ...v, authors: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {text('publisher', 'Publisher', { maxLength: 200 })}
          {text('edition', 'Edition', { maxLength: 50 })}
          {text('year', 'Year', { type: 'number', min: 1000, max: 2200 })}
          {text('language', 'Language', { maxLength: 40 })}
          {text('isbn', 'ISBN', { maxLength: 17 })}
          {text('issn', 'ISSN', { maxLength: 9 })}
          {text('callNumber', 'Call number', { maxLength: 50 })}
        </div>
        <Field label="Subjects" hint="One per line">
          {(id) => <Textarea id={id} rows={2} value={v.subjects} onChange={(e) => setV({ ...v, subjects: e.target.value })} />}
        </Field>
        {digital ? (
          <>
            {text('url', 'Link (https)', { required: true, type: 'url', maxLength: 2000 })}
            {text('accessNote', 'How to get in', { maxLength: 500, placeholder: 'For example: on the campus network' })}
          </>
        ) : null}
        <Field label="Description">
          {(id) => <Textarea id={id} rows={2} maxLength={4000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        {existing ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            In use (untick to withdraw the title from lending and the student catalogue)
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!existing && !institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
