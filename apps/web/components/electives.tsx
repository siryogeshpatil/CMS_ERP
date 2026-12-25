'use client';

import { useEffect, useState } from 'react';
import { errorText, useResource } from './academics';
import { Alert, Button, Field, Select } from './ui';
import { api, get, type Page } from '@/lib/api';

type SubjectRef = { id: string; code: string; name: string };

/** The subjects a student must have passed before registering for this one. */
export function PrerequisitesPanel({ subjectId, canEdit }: { subjectId: string; canEdit: boolean }) {
  const pre = useResource<{ data: SubjectRef[] }>(`/subjects/${subjectId}/prerequisites`);
  const [all, setAll] = useState<SubjectRef[]>([]);
  const [pick, setPick] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canEdit) return;
    get<{ institutionId: string }>(`/subjects/${subjectId}`)
      .then((s) => get<Page<SubjectRef>>(`/subjects?institutionId=${s.institutionId}&status=active&limit=200`))
      .then((r) => setAll(r.data.filter((x) => x.id !== subjectId)))
      .catch(() => setAll([]));
  }, [subjectId, canEdit]);

  const save = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/subjects/${subjectId}/prerequisites`, { body: { requires: ids } });
      setPick('');
      pre.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const now = pre.data?.data ?? [];
  const choices = all.filter((s) => !now.some((n) => n.id === s.id));
  return (
    <section aria-label="Prerequisites" className="mb-6 rounded-lg border border-line bg-white p-4">
      <h2 className="mb-1 font-semibold text-navy">Prerequisites</h2>
      <p className="mb-3 text-sm text-muted">A student must have passed these subjects before choosing this one as an elective. The office can waive this with a reason.</p>
      {error ? (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {now.length ? (
        <ul className="mb-3 space-y-1 text-sm">
          {now.map((s) => (
            <li key={s.id} className="flex items-center gap-3">
              <span>
                {s.code} · {s.name}
              </span>
              {canEdit ? (
                <Button variant="ghost" disabled={busy} onClick={() => save(now.filter((x) => x.id !== s.id).map((x) => x.id))}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-muted">None.</p>
      )}
      {canEdit ? (
        <div className="flex items-end gap-2">
          <div className="w-80">
            <Field label="Add a prerequisite">
              {(id) => (
                <Select id={id} value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">Select…</option>
                  {choices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button disabled={!pick} busy={busy} onClick={() => save([...now.map((x) => x.id), pick])}>
            Add
          </Button>
        </div>
      ) : null}
    </section>
  );
}
