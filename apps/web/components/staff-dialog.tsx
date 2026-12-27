'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CATEGORY, EMPLOYMENT } from '@/components/hr';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Dialog, Field, Input, Select } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

export interface Staff {
  id: string;
  version: number;
  institutionId: string;
  institutionName: string;
  name: string;
  email: string;
  employeeCode: string;
  departmentId: string | null;
  departmentName: string | null;
  category: string;
  employment: string;
  designation: string;
  joinedOn: string;
  approvalRef: string | null;
  expectedWeeklyHours: number | null;
  priorExperienceMonths: number;
  specialisation: string | null;
  bio: string;
  orcid: string | null;
  scholarUrl: string | null;
  status: string;
  relievedOn: string | null;
  relieveReason: string | null;
  /** When HR last set the photo printed on the identity card. */
  photoUploadedAt: string | null;
}

/** Add a staff profile for an existing user account, or edit one. */
export function StaffDialog({ existing, open, onClose, onDone }: { existing: Staff | null; open: boolean; onClose: () => void; onDone: (s: Staff) => void }) {
  const choice = useInstitutionChoice();
  const institutionId = existing?.institutionId ?? choice.institutionId;
  const depts = useResource<Page<{ id: string; name: string }>>(open && institutionId ? `/departments?institutionId=${institutionId}&status=active&limit=200` : null);
  const blank = {
    email: '', employeeCode: '', departmentId: '', category: 'teaching', employment: 'permanent', designation: '', joinedOn: '', approvalRef: '',
    expectedWeeklyHours: '', priorExperienceMonths: '0',
  };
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
              email: existing.email, employeeCode: existing.employeeCode, departmentId: existing.departmentId ?? '', category: existing.category, employment: existing.employment,
              designation: existing.designation, joinedOn: existing.joinedOn, approvalRef: existing.approvalRef ?? '',
              expectedWeeklyHours: existing.expectedWeeklyHours === null ? '' : String(existing.expectedWeeklyHours), priorExperienceMonths: String(existing.priorExperienceMonths),
            }
          : blank,
      );
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      employeeCode: v.employeeCode.trim(), departmentId: v.departmentId || null, category: v.category, employment: v.employment, designation: v.designation.trim(),
      joinedOn: v.joinedOn, approvalRef: v.approvalRef.trim() || null, expectedWeeklyHours: v.expectedWeeklyHours === '' ? null : Number(v.expectedWeeklyHours),
      priorExperienceMonths: Number(v.priorExperienceMonths || 0),
    };
    try {
      const s = existing
        ? await api<Staff>('PATCH', `/staff/${existing.id}`, { body, ifMatch: existing.version })
        : await post<Staff>('/staff', { institutionId, email: v.email.trim(), ...body });
      onDone(s);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} required={props.required} hint={hint}>
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  const pick = (k: keyof typeof v, label: string, options: Record<string, string>) => (
    <Field label={label}>
      {(id) => (
        <Select id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })}>
          {Object.entries(options).map(([val, l]) => (
            <option key={val} value={val}>
              {l}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New staff profile'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? choice.picker : null}
        {!existing ? text('email', 'Email of their user account', { type: 'email', required: true }, 'Invite them under Users first if they have no account') : null}
        <div className="grid grid-cols-2 gap-3">
          {text('employeeCode', 'Employee code', { required: true, maxLength: 32 })}
          {text('designation', 'Designation', { required: true, minLength: 2, maxLength: 100 })}
          <Field label="Department">
            {(id) => (
              <Select id={id} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                <option value="">None (office)</option>
                {(depts.data?.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {pick('category', 'Category', CATEGORY)}
          {pick('employment', 'Employment', EMPLOYMENT)}
          {text('joinedOn', 'Joined on', { type: 'date', required: true })}
          {text('approvalRef', 'University approval no.', { maxLength: 100 })}
          {text('expectedWeeklyHours', 'Teaching hours a week', { type: 'number', min: 0, max: 60, step: '0.5' }, 'The expected load, for the workload report')}
          {text('priorExperienceMonths', 'Experience before joining (months)', { type: 'number', min: 0, max: 600 })}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
