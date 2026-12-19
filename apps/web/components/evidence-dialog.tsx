'use client';

import { useState } from 'react';
import { errorText } from './academics';
import type { Metric } from './accreditation';
import { Alert, Button, Dialog, Field, Input, Textarea } from './ui';
import { api, upload } from '@/lib/api';

/**
 * Adds a piece of evidence for an institution and academic year: an uploaded file (its type is
 * checked on the server from its bytes) or a link, tied to the metrics it supports.
 */
export function EvidenceDialog({
  open,
  institutionId,
  academicYearId,
  programmeId,
  metrics,
  initialMetricIds,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  academicYearId: string;
  programmeId: string | null;
  metrics: Metric[];
  initialMetricIds: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ title: '', description: '', url: '', source: 'file' as 'file' | 'link' });
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setV({ title: '', description: '', url: '', source: 'file' });
      setFile(null);
      setChosen(initialMetricIds);
      setError(null);
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let fileId: string | null = null;
      if (v.source === 'file') {
        if (!file) throw new Error('Choose the file to upload.');
        fileId = (await upload<{ id: string }>(`/accreditation/files?institutionId=${institutionId}`, file)).id;
      }
      await api('POST', '/accreditation/evidence', {
        body: {
          institutionId,
          academicYearId,
          programmeId,
          title: v.title.trim(),
          description: v.description.trim(),
          fileId,
          url: v.source === 'link' ? v.url.trim() : null,
          metricIds: chosen,
        },
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Add evidence" onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <fieldset className="space-y-2 text-sm">
          <legend className="font-medium">Evidence</legend>
          <label className="mr-4 inline-flex items-center gap-2">
            <input type="radio" name="source" checked={v.source === 'file'} onChange={() => setV({ ...v, source: 'file' })} /> Upload a file
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="radio" name="source" checked={v.source === 'link'} onChange={() => setV({ ...v, source: 'link' })} /> A link
          </label>
        </fieldset>
        {v.source === 'file' ? (
          <Field label="File" hint="PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip.">
            {(id) => <input id={id} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" />}
          </Field>
        ) : (
          <Field label="Link" required hint="Starts with https://">
            {(id) => <Input id={id} type="url" required pattern="https://.+" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} />}
          </Field>
        )}
        <fieldset className="text-sm">
          <legend className="mb-1 font-medium">Supports these metrics</legend>
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line p-2">
            {metrics.map((m) => (
              <label key={m.id} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={chosen.includes(m.id)}
                  onChange={(e) => setChosen((x) => (e.target.checked ? [...x, m.id] : x.filter((y) => y !== m.id)))}
                />
                <span>
                  <span className="font-medium">{m.code}</span> {m.title}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add evidence
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
