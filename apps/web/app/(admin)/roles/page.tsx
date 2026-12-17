'use client';

import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select } from '@/components/ui';
import { ApiError, get, type Page, post, api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Role {
  id: string;
  code: string;
  name: string;
  description: string | null;
  groupId: string | null;
  isSystem: boolean;
}
interface Permission {
  code: string;
  module: string;
  description: string;
  requiresMfa: boolean;
}

function PermissionPicker({ all, selected, onToggle, readOnly }: { all: Permission[]; selected: Set<string>; onToggle?: (c: string) => void; readOnly?: boolean }) {
  const modules = useMemo(() => [...new Set(all.map((p) => p.module))], [all]);
  return (
    <div className="max-h-96 space-y-4 overflow-y-auto pr-2">
      {modules.map((m) => (
        <fieldset key={m}>
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{m}</legend>
          {all
            .filter((p) => p.module === m)
            .map((p) => (
              <label key={p.code} className="flex items-start gap-2 py-1 text-sm">
                <input type="checkbox" className="mt-1" checked={selected.has(p.code)} disabled={readOnly} onChange={() => onToggle?.(p.code)} />
                <span>
                  {p.description} {p.requiresMfa ? <Badge tone="warn">needs two-step</Badge> : null}
                  <span className="block text-xs text-muted">{p.code}</span>
                </span>
              </label>
            ))}
        </fieldset>
      ))}
    </div>
  );
}

export default function RolesPage() {
  const { can, me } = useSession();
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<(Role & { permissions: string[] }) | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ groupId: '', code: '', name: '', description: '' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    get<Page<Role>>('/iam/roles?limit=200')
      .then((p) => setRoles(p.data))
      .catch((e) => setError(e.message));

  useEffect(() => {
    void load();
    get<{ data: Permission[] }>('/iam/permissions').then((r) => setPerms(r.data)).catch(() => {});
    if (can('org.group.view')) get<Page<{ id: string; name: string }>>('/groups?limit=200').then((p) => setGroups(p.data)).catch(() => {});
  }, [can]);

  const open = async (r: Role) => {
    const full = await get<Role & { permissions: string[] }>(`/iam/roles/${r.id}`);
    setViewing(full);
    setSelected(new Set(full.permissions));
  };

  const toggle = (c: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return n;
    });

  // Only offer permissions the current user holds; the API enforces the same rule.
  const grantable = perms.filter((p) => me.permissions.includes(p.code));

  async function save(fn: () => Promise<unknown>) {
    setBusy(true);
    setFormError(null);
    try {
      await fn();
      setCreating(false);
      setViewing(null);
      await load();
    } catch (e) {
      setFormError(e instanceof ApiError ? (e.detail ?? e.title) : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Roles"
        description="System roles come with UCMAQS. Groups can add their own roles from permissions they hold."
        actions={
          can('iam.role.manage') && groups.length ? (
            <Button
              onClick={() => {
                setDraft({ groupId: groups[0]?.id ?? '', code: '', name: '', description: '' });
                setSelected(new Set());
                setFormError(null);
                setCreating(true);
              }}
            >
              New custom role
            </Button>
          ) : undefined
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-surface text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">Role</th>
              <th scope="col" className="px-4 py-3 font-medium">Description</th>
              <th scope="col" className="px-4 py-3 font-medium">Type</th>
              <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody aria-busy={roles === null}>
            {roles?.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0">
                <td className="px-4 py-3 font-medium">{r.name}</td>
                <td className="px-4 py-3 text-muted">{r.description ?? '—'}</td>
                <td className="px-4 py-3">{r.isSystem ? <Badge>System</Badge> : <Badge tone="good">Custom</Badge>}</td>
                <td className="px-4 py-3 text-right">
                  <Button variant="ghost" onClick={() => void open(r)}>
                    {r.isSystem || !can('iam.role.manage') ? 'View' : 'Edit'}
                  </Button>
                </td>
              </tr>
            ))}
            {roles === null ? (
              <tr>
                <td colSpan={4} className="px-4 py-3">
                  <div className="h-4 animate-pulse rounded bg-line" />
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Dialog open={!!viewing} title={viewing?.name ?? ''} onClose={() => setViewing(null)} wide>
        {viewing ? (
          <div className="space-y-4">
            {formError ? <Alert>{formError}</Alert> : null}
            {viewing.isSystem ? <Alert tone="info">System roles cannot be edited. Create a custom role to change permissions.</Alert> : null}
            <PermissionPicker
              all={viewing.isSystem || !can('iam.role.manage') ? perms.filter((p) => viewing.permissions.includes(p.code)) : grantable}
              selected={selected}
              onToggle={toggle}
              readOnly={viewing.isSystem || !can('iam.role.manage')}
            />
            {!viewing.isSystem && can('iam.role.manage') ? (
              <div className="flex justify-end">
                <Button busy={busy} onClick={() => save(() => api('PUT', `/iam/roles/${viewing.id}/permissions`, { body: { permissions: [...selected] } }))}>
                  Save permissions
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog open={creating} title="New custom role" onClose={() => setCreating(false)} wide>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(() => post('/iam/roles', { ...draft, description: draft.description || undefined, permissions: [...selected] }));
          }}
        >
          {formError ? <Alert>{formError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Group" required>
              {(id) => (
                <Select id={id} value={draft.groupId} onChange={(e) => setDraft({ ...draft, groupId: e.target.value })}>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Code" required hint="Letters, digits, _ or -">
              {(id, d) => <Input id={id} aria-describedby={d} value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} />}
            </Field>
            <Field label="Name" required>
              {(id) => <Input id={id} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
            </Field>
            <Field label="Description">
              {(id) => <Input id={id} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}
            </Field>
          </div>
          <PermissionPicker all={grantable} selected={selected} onToggle={toggle} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Create role
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
