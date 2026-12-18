'use client';

import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import type { FbForm } from '@/components/feedback';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, get, type Page } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Settings {
  lectureFormId: string | null;
  windowHours: number;
  eligibility: 'present' | 'all';
}

export default function FeedbackSettingsPage() {
  const { can } = useSession();
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const [inst, setInst] = useState('');
  const forms = useResource<{ data: FbForm[] }>(inst ? `/feedback/forms?institutionId=${inst}&kind=lecture` : null);
  const [v, setV] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const list = institutions.data?.data;
  useEffect(() => {
    if (list?.length === 1) setInst(list[0].id);
  }, [list]);
  useEffect(() => {
    setV(null);
    setNotice(null);
    if (!inst) return;
    get<Settings>(`/feedback/settings/${inst}`)
      .then(setV)
      .catch((e) => setError(errorText(e)));
  }, [inst]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!v) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/feedback/settings/${inst}`, { body: { lectureFormId: v.lectureFormId, windowHours: v.windowHours, eligibility: v.eligibility } });
      setNotice('Saved.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const manage = can('fbk.form.manage');
  return (
    <div>
      <PageHeader
        title="Feedback settings"
        description="Lecture feedback: which form opens when a teacher completes a lecture, for how long, and for which students. Submitting feedback never marks attendance."
      />
      <form onSubmit={save} className="max-w-xl space-y-4 rounded-lg border border-line bg-white p-6">
        {error ? <Alert>{error}</Alert> : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        <Field label="Institution" required>
          {(id) => (
            <Select id={id} required value={inst} onChange={(e) => setInst(e.target.value)}>
              <option value="">Select…</option>
              {list?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Lecture feedback form" hint="Only lecture forms are listed. Publish the form before it can open.">
          {(id) => (
            <Select
              id={id}
              disabled={!v || !manage}
              value={v?.lectureFormId ?? ''}
              onChange={(e) => v && setV({ ...v, lectureFormId: e.target.value || null })}
            >
              <option value="">None: no lecture feedback</option>
              {forms.data?.data.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.code}){f.publishedVersion ? '' : ' · not published'}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Open for (hours)" required>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={720}
              required
              disabled={!v || !manage}
              value={v?.windowHours ?? ''}
              onChange={(e) => v && setV({ ...v, windowHours: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label="Who is asked" required>
          {(id) => (
            <Select id={id} disabled={!v || !manage} value={v?.eligibility ?? 'present'} onChange={(e) => v && setV({ ...v, eligibility: e.target.value as Settings['eligibility'] })}>
              <option value="present">Students not marked absent in that lecture</option>
              <option value="all">Everyone on the class list</option>
            </Select>
          )}
        </Field>
        {manage ? (
          <Button type="submit" busy={busy} disabled={!v}>
            Save
          </Button>
        ) : null}
      </form>
    </div>
  );
}
