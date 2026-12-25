'use client';

import type { FormField } from './form-dialog';
import { genderOptions } from './students';
import { Badge } from './ui';

export interface RuleInput {
  key: string;
  label: string;
  max: number;
  required?: boolean;
}
export interface AdmissionRules {
  version: 1;
  inputs: RuleInput[];
  eligibility: { minimums: { input: string; min: number; relaxed?: Record<string, number> }[]; minAge?: number; maxAge?: number; ageOn?: string };
  merit: { components: { input: string; weight: number }[]; tieBreakers: ({ input: string } | 'date_of_birth_older_first')[] };
  documents?: { code: string; label: string; required?: boolean; categories?: string[] }[];
}

export const applicationStatusLabels: Record<string, string> = {
  submitted: 'Submitted',
  verified: 'Verified',
  eligible: 'Eligible',
  ineligible: 'Not eligible',
  waitlisted: 'Waitlisted',
  offered: 'Seat offered',
  accepted: 'Offer accepted',
  declined: 'Declined',
  enrolled: 'Enrolled',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

export function ApplicationBadge({ status }: { status: string }) {
  const tone =
    status === 'enrolled' || status === 'accepted' || status === 'offered' || status === 'eligible'
      ? 'good'
      : status === 'waitlisted' || status === 'submitted' || status === 'verified'
        ? 'warn'
        : 'bad';
  return <Badge tone={tone}>{applicationStatusLabels[status] ?? status}</Badge>;
}

export function CycleBadge({ status }: { status: string }) {
  return <Badge tone={status === 'open' ? 'good' : status === 'draft' ? 'warn' : 'neutral'}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
}

/** Plain-language summary of the rules, for people who do not read JSON. */
export function RulesSummary({ rules }: { rules: AdmissionRules }) {
  const label = new Map(rules.inputs.map((i) => [i.key, i.label]));
  return (
    <div className="grid gap-4 text-sm md:grid-cols-2 lg:grid-cols-4">
      <div>
        <h3 className="mb-1 font-medium">Applicants give</h3>
        <ul className="list-disc pl-5">
          {rules.inputs.map((i) => (
            <li key={i.key}>
              {i.label} (out of {i.max}){i.required === false ? ', optional' : ''}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="mb-1 font-medium">Eligible if</h3>
        <ul className="list-disc pl-5">
          {rules.eligibility.minimums.map((m) => (
            <li key={m.input}>
              {label.get(m.input)} at least {m.min}
              {m.relaxed && Object.keys(m.relaxed).length
                ? ` (${Object.entries(m.relaxed).map(([c, v]) => `${c}: ${v}`).join(', ')})`
                : ''}
            </li>
          ))}
          {rules.eligibility.minAge !== undefined ? <li>At least {rules.eligibility.minAge} years old</li> : null}
          {rules.eligibility.maxAge !== undefined ? <li>At most {rules.eligibility.maxAge} years old</li> : null}
          {!rules.eligibility.minimums.length && rules.eligibility.minAge === undefined ? <li>No minimums</li> : null}
        </ul>
      </div>
      <div>
        <h3 className="mb-1 font-medium">Merit score (out of 100)</h3>
        <p>{rules.merit.components.map((c) => `${c.weight}% ${label.get(c.input)}`).join(' + ')}</p>
        <p className="mt-1 text-muted">
          Ties: {rules.merit.tieBreakers.map((t) => (t === 'date_of_birth_older_first' ? 'older first' : `higher ${label.get(t.input)}`)).join(', then ')}
        </p>
      </div>
      <div>
        <h3 className="mb-1 font-medium">Documents</h3>
        {rules.documents?.length ? (
          <ul className="list-disc pl-5">
            {rules.documents.map((d) => (
              <li key={d.code}>
                {d.label}
                {d.required === false ? ', optional' : ''}
                {d.categories?.length ? ` (${d.categories.join(', ')} only)` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">None asked for</p>
        )}
      </div>
    </div>
  );
}

/** Form fields for an application: the person, the rule's score inputs, and DPDP consent. */
export function applicantFields(rules: AdmissionRules, categories: { value: string; label: string }[]): FormField[] {
  return [
    { name: 'firstName', label: 'First name', required: true },
    { name: 'middleName', label: 'Middle name' },
    { name: 'lastName', label: 'Last name' },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
    { name: 'gender', label: 'Gender', type: 'select', required: true, options: genderOptions },
    { name: 'categoryId', label: 'Category', type: 'select', options: categories, hint: 'Leave unset for general' },
    { name: 'mobile', label: 'Mobile' },
    { name: 'email', label: 'Email' },
    { name: 'aadhaar', label: 'Aadhaar number', hint: 'Optional. Stored encrypted; only the last 4 digits are shown' },
    ...rules.inputs.map<FormField>((i) => ({
      name: `input:${i.key}`,
      label: `${i.label} (out of ${i.max})`,
      type: 'number',
      required: i.required !== false,
    })),
    {
      name: 'consentGivenBy',
      label: 'Consent to process this data for admission given by',
      type: 'select',
      required: true,
      options: [
        { value: 'self', label: 'The applicant (18 or older)' },
        { value: 'guardian', label: 'A parent or guardian' },
      ],
    },
    { name: 'consentGuardianName', label: 'Name of the parent or guardian', required: true, when: (v) => v.consentGivenBy === 'guardian' },
  ];
}

export function applicantBody(rules: AdmissionRules, v: Record<string, string>) {
  const opt = (x?: string) => (x && x.trim() ? x.trim() : null);
  const inputs: Record<string, number> = {};
  for (const i of rules.inputs) {
    const raw = v[`input:${i.key}`];
    if (raw && raw.trim()) inputs[i.key] = Number(raw);
  }
  return {
    firstName: (v.firstName ?? '').trim(),
    middleName: opt(v.middleName),
    lastName: opt(v.lastName),
    dateOfBirth: v.dateOfBirth,
    gender: v.gender,
    categoryId: v.categoryId || null,
    mobile: opt(v.mobile),
    email: opt(v.email),
    ...(opt(v.aadhaar) ? { aadhaar: opt(v.aadhaar) } : {}),
    inputs,
    consentGivenBy: v.consentGivenBy,
    ...(v.consentGivenBy === 'guardian' ? { consentGuardianName: opt(v.consentGuardianName) } : {}),
  };
}
