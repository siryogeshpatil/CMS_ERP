'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { get, type Page, api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AttendanceSettingsPage() {
  const { can } = useSession();
  const [institutions, setInstitutions] = useState<{ id: string; name: string }[]>([]);
  const [inst, setInst] = useState('');
  const [hours, setHours] = useState('');
  const [margin, setMargin] = useState('');
  const [workflow, setWorkflow] = useState('');
  const [workflowName, setWorkflowName] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<{ id: string; name: string; active: boolean }[]>([]);
  // Workflows are listed to those who manage them; others see the chosen one by name and keep it.
  const chooses = can('wfl.workflow.manage');
  // The current settings must load before they can be changed, or the load would overwrite the change.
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
    get<{ markingWindowHours: number | null; warningMarginPercent: number | null; correctionWorkflowId: string | null; correctionWorkflowName: string | null }>(
      `/attendance-settings/${inst}`,
    )
      .then((s) => {
        setHours(s.markingWindowHours === null ? '' : String(s.markingWindowHours));
        setMargin(s.warningMarginPercent === null ? '' : String(s.warningMarginPercent));
        setWorkflow(s.correctionWorkflowId ?? '');
        setWorkflowName(s.correctionWorkflowName);
        setLoaded(inst);
      })
      .catch((e) => setError(errorText(e)));
    if (chooses) {
      get<{ data: { id: string; name: string; active: boolean }[] }>(`/workflows?institutionId=${inst}`)
        .then((r) => setWorkflows(r.data))
        .catch((e) => setError(errorText(e)));
    }
  }, [inst, chooses]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/attendance-settings/${inst}`, { body: {
          markingWindowHours: Number(hours),
          warningMarginPercent: Number(margin),
          ...(chooses ? { correctionWorkflowId: workflow || null } : {}),
        },
      });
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
        title="Attendance settings"
        description="How long teachers have to mark attendance after a lecture ends, and when shortage alerts go out. Minimum attendance itself comes from each regulation."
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
        <Field label="Marking window (hours after the lecture ends)" required hint="0 to 720. After this, changes need an approved correction request">
          {(id) => <Input id={id} type="number" min={0} max={720} required value={hours} onChange={(e) => setHours(e.target.value)} disabled={loaded !== inst} />}
        </Field>
        <Field label="Alert margin (percentage points above the minimum)" required hint="Students below the regulation minimum plus this margin get a shortage alert">
          {(id) => <Input id={id} type="number" min={0} max={50} step="any" required value={margin} onChange={(e) => setMargin(e.target.value)} disabled={loaded !== inst} />}
        </Field>
        {chooses ? (
          <Field label="Approval workflow for corrections" hint="Each correction request then goes through the workflow's steps in Approvals. With none, approvers decide them under Attendance corrections">
            {(id) => (
              <Select id={id} value={workflow} onChange={(e) => setWorkflow(e.target.value)} disabled={loaded !== inst}>
                <option value="">None: decide corrections directly</option>
                {workflows
                  .filter((x) => x.active || x.id === workflow)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        ) : loaded && loaded === inst ? (
          <p className="text-sm">Approval workflow for corrections: {workflowName ?? 'none; approvers decide them directly'}.</p>
        ) : null}
        {can('att.settings.manage') ? (
          <Button type="submit" busy={busy} disabled={loaded !== inst}>
            Save
          </Button>
        ) : null}
      </form>
    </div>
  );
}
