'use client';

import { useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Field, Select } from './ui';

export interface ScopeValue {
  scopeType: string;
  scopeId: string;
}

type Row = { id: string; name: string };

const scopeTypes = [
  { value: 'group', label: 'Whole group', path: '/groups' },
  { value: 'institution', label: 'Institution', path: '/institutions' },
  { value: 'campus', label: 'Campus', path: '/campuses' },
  { value: 'department', label: 'Department', path: '/departments' },
];

/** Picks where a role applies. Lists only org units the signed-in user can see. */
export function ScopePicker({ value, onChange, errors }: { value: ScopeValue; onChange: (v: ScopeValue) => void; errors?: Record<string, string> }) {
  const { me } = useSession();
  const isPlatform = me.assignments.some((a) => a.scopeType === 'platform');
  const types = isPlatform ? [{ value: 'platform', label: 'Whole platform', path: '' }, ...scopeTypes] : scopeTypes;
  const current = types.find((t) => t.value === value.scopeType);
  const [units, setUnits] = useState<Row[] | null>(null);

  useEffect(() => {
    if (!current?.path) return setUnits([]);
    setUnits(null);
    get<Page<Row>>(`${current.path}?limit=200&status=active`)
      .then((p) => setUnits(p.data))
      .catch(() => setUnits([]));
  }, [current?.path]);

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Applies to" required error={errors?.scopeType}>
        {(id) => (
          <Select id={id} value={value.scopeType} onChange={(e) => onChange({ scopeType: e.target.value, scopeId: '' })}>
            {types.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {current?.path ? (
        <Field label={current.label} required error={errors?.scopeId}>
          {(id) => (
            <Select id={id} value={value.scopeId} onChange={(e) => onChange({ ...value, scopeId: e.target.value })} aria-invalid={!!errors?.scopeId}>
              <option value="">{units === null ? 'Loading…' : 'Select…'}</option>
              {units?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </div>
  );
}

export function useRoles() {
  const [roles, setRoles] = useState<{ id: string; code: string; name: string }[] | null>(null);
  useEffect(() => {
    get<Page<{ id: string; code: string; name: string }>>('/iam/roles?limit=200')
      .then((p) => setRoles(p.data))
      .catch(() => setRoles([]));
  }, []);
  return roles;
}
