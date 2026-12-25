'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { Alert, Button, Field, PageHeader, Select } from '@/components/ui';
import { api, get, type Page } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ExamFeesForm } from '@/components/exam-fees';

export default function ExamSettingsPage() {
  const { can } = useSession();
  const [institutions, setInstitutions] = useState<{ id: string; name: string }[]>([]);
  const [inst, setInst] = useState('');
  const [review, setReview] = useState('true');
  const [qApproval, setQApproval] = useState('true');
  // The current setting must load before it can be changed, or the load would overwrite the change.
  const [loaded, setLoaded] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    get<Page<{ id: string; name: string }>>('/institutions?limit=200')
      .then((r) => {
        setInstitutions(r.data);
        if (r.data.length === 1) setInst(r.data[0].id);
      })
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => {
    setNotice(null);
    setLoaded('');
    if (!inst) return;
    get<{ reviewRequired: boolean; questionApprovalRequired: boolean }>(`/exam-settings/${inst}`)
      .then((s) => {
        setReview(String(s.reviewRequired));
        setQApproval(String(s.questionApprovalRequired));
        setLoaded(inst);
      })
      .catch((e) => setError(errorText(e)));
  }, [inst]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/exam-settings/${inst}`, { body: { reviewRequired: review === 'true', questionApprovalRequired: qApproval === 'true' } });
      setNotice('Saved.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Exam settings"
        description="How marks and question-bank questions are approved. Whoever enters marks can never approve them; with review on, a second person (usually the head of department) checks them first."
      />
      <form onSubmit={save} className="max-w-xl space-y-4 rounded-lg border border-line bg-white p-6">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        <Field label="Institution" required>
          {(id) => (
            <Select id={id} required value={inst} onChange={(e) => setInst(e.target.value)}>
              <option value="">Select…</option>
              {institutions.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Approval chain" required>
          {(id) => (
            <Select id={id} value={review} onChange={(e) => setReview(e.target.value)} disabled={!inst || loaded !== inst || !can('exm.config.manage')}>
              <option value="true">Teacher submits, reviewer checks, examination office approves</option>
              <option value="false">Teacher submits, examination office approves</option>
            </Select>
          )}
        </Field>
        <Field label="New questions in the question bank" required>
          {(id) => (
            <Select id={id} value={qApproval} onChange={(e) => setQApproval(e.target.value)} disabled={!inst || loaded !== inst || !can('exm.config.manage')}>
              <option value="true">Need approval (head of department or examination office) before use in exams</option>
              <option value="false">Can be used as soon as they are written</option>
            </Select>
          )}
        </Field>
        {can('exm.config.manage') ? (
          <Button type="submit" busy={busy} disabled={!inst || loaded !== inst}>
            Save
          </Button>
        ) : null}
      </form>
      {inst ? <ExamFeesForm institutionId={inst} canEdit={can('exm.config.manage')} /> : null}
    </div>
  );
}
