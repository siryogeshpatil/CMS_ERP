'use client';

import { useCallback, useEffect, useState } from 'react';
import { ScopePicker, type ScopeValue, useRoles } from '@/components/scope-picker';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { ApiError, api, get, type Page, post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface User {
  id: string;
  version: number;
  email: string;
  displayName: string;
  mobile: string | null;
  status: 'active' | 'disabled';
  mfaEnabled: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
}

interface UserDetail extends User {
  assignments: {
    id: string;
    role: string;
    scopeType: string;
    scopeId: string | null;
    groupId: string | null;
    institutionId: string | null;
    revokedAt: string | null;
  }[];
}

function errorsOf(err: unknown): { message: string; fields: Record<string, string> } {
  if (!(err instanceof ApiError)) return { message: 'Something went wrong', fields: {} };
  const fields: Record<string, string> = {};
  for (const e of err.errors) fields[e.path.replace(/^assignment\./, '')] = e.message;
  const message =
    err.slug === 'mfa-required'
      ? 'This action needs two-step verification. Set it up under Account security, then sign in again.'
      : (err.detail ?? err.title);
  return { message, fields };
}

function InviteDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (email: string) => void }) {
  const roles = useRoles();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [roleId, setRoleId] = useState('');
  const [scope, setScope] = useState<ScopeValue>({ scopeType: 'institution', scopeId: '' });
  const [err, setErr] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setEmail('');
      setName('');
      setMobile('');
      setRoleId('');
      setScope({ scopeType: 'institution', scopeId: '' });
      setErr(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await post('/iam/users', {
        email,
        displayName: name,
        mobile: mobile || undefined,
        assignment: { roleId, scopeType: scope.scopeType, scopeId: scope.scopeId || undefined },
      });
      onDone(email);
    } catch (error) {
      setErr(errorsOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title="Invite a user" onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {err ? <Alert>{err.message}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" required error={err?.fields.displayName}>
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Email" required error={err?.fields.email}>
            {(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label="Mobile" error={err?.fields.mobile} hint="Optional, with country code, e.g. +919812345678">
            {(id, d) => <Input id={id} aria-describedby={d} value={mobile} onChange={(e) => setMobile(e.target.value)} />}
          </Field>
          <Field label="Role" required error={err?.fields.roleId}>
            {(id) => (
              <Select id={id} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                <option value="">{roles === null ? 'Loading…' : 'Select a role…'}</option>
                {roles?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <ScopePicker value={scope} onChange={setScope} errors={err?.fields} />
        <p className="text-sm text-muted">The user receives an email link, valid for 72 hours, to set their own password.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Send invitation
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function UserDialog({ userId, onClose, onChanged }: { userId: string | null; onClose: () => void; onChanged: () => void }) {
  const { can, me } = useSession();
  const roles = useRoles();
  const [user, setUser] = useState<UserDetail | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [roleId, setRoleId] = useState('');
  const [scope, setScope] = useState<ScopeValue>({ scopeType: 'institution', scopeId: '' });
  const [busy, setBusy] = useState(false);
  const manage = can('iam.user.manage');

  const load = useCallback(async () => {
    if (!userId) return;
    setUser(null);
    try {
      setUser(await get<UserDetail>(`/iam/users/${userId}`));
    } catch (e) {
      setMsg({ tone: 'error', text: errorsOf(e).message });
    }
  }, [userId]);

  useEffect(() => {
    setMsg(null);
    setAdding(false);
    void load();
  }, [load]);

  async function act(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'success', text: success });
      await load();
      onChanged();
    } catch (e) {
      setMsg({ tone: 'error', text: errorsOf(e).message });
    } finally {
      setBusy(false);
    }
  }

  const locked = user?.lockedUntil && new Date(user.lockedUntil) > new Date();

  return (
    <Dialog open={!!userId} title={user ? user.displayName : 'User'} onClose={onClose} wide>
      {msg ? (
        <div className="mb-4">
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      ) : null}
      {!user ? (
        <div className="h-4 animate-pulse rounded bg-line" />
      ) : (
        <div className="space-y-6 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            <dt className="text-muted">Email</dt>
            <dd>{user.email}</dd>
            <dt className="text-muted">Status</dt>
            <dd>
              <Badge tone={user.status === 'active' ? 'good' : 'bad'}>{user.status}</Badge> {locked ? <Badge tone="warn">locked</Badge> : null}
            </dd>
            <dt className="text-muted">Two-step verification</dt>
            <dd>{user.mfaEnabled ? 'On' : 'Off'}</dd>
            <dt className="text-muted">Last sign-in</dt>
            <dd>{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString('en-IN') : 'Never'}</dd>
          </dl>

          {manage && user.id !== me.user.id ? (
            <div className="flex flex-wrap gap-2">
              {locked ? (
                <Button variant="secondary" busy={busy} onClick={() => act(() => post(`/iam/users/${user.id}/unlock`), 'Account unlocked')}>
                  Unlock
                </Button>
              ) : null}
              <Button
                variant={user.status === 'active' ? 'danger' : 'secondary'}
                busy={busy}
                onClick={() => {
                  const next = user.status === 'active' ? 'disabled' : 'active';
                  if (next === 'disabled' && !window.confirm(`Disable ${user.displayName}? They are signed out everywhere.`)) return;
                  void act(
                    () => api('PATCH', `/iam/users/${user.id}`, { body: { status: next }, ifMatch: user.version }),
                    next === 'disabled' ? 'Account disabled' : 'Account enabled',
                  );
                }}
              >
                {user.status === 'active' ? 'Disable account' : 'Enable account'}
              </Button>
            </div>
          ) : null}

          <section>
            <h3 className="mb-2 font-semibold text-navy">Roles</h3>
            {user.assignments.length === 0 ? <p className="text-muted">No roles.</p> : null}
            <ul className="divide-y divide-line rounded-md border border-line">
              {user.assignments.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <Badge tone={a.revokedAt ? 'bad' : 'neutral'}>{a.role.replaceAll('_', ' ')}</Badge>{' '}
                    <span className="text-muted">
                      {a.scopeType} scope{a.revokedAt ? `, revoked ${new Date(a.revokedAt).toLocaleDateString('en-IN')}` : ''}
                    </span>
                  </span>
                  {!a.revokedAt && can('iam.assignment.manage') && user.id !== me.user.id ? (
                    <Button
                      variant="ghost"
                      busy={busy}
                      onClick={() => {
                        if (window.confirm(`Revoke the ${a.role.replaceAll('_', ' ')} role?`)) void act(() => post(`/iam/assignments/${a.id}/revoke`), 'Role revoked');
                      }}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {can('iam.assignment.manage') && user.id !== me.user.id ? (
              adding ? (
                <form
                  className="mt-4 space-y-4 rounded-md border border-line p-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(
                      () => post('/iam/assignments', { userId: user.id, roleId, scopeType: scope.scopeType, scopeId: scope.scopeId || undefined }),
                      'Role granted',
                    ).then(() => setAdding(false));
                  }}
                >
                  <Field label="Role" required>
                    {(id) => (
                      <Select id={id} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                        <option value="">Select a role…</option>
                        {roles?.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <ScopePicker value={scope} onChange={setScope} />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" busy={busy}>
                      Grant role
                    </Button>
                  </div>
                </form>
              ) : (
                <Button variant="secondary" className="mt-3" onClick={() => setAdding(true)}>
                  Add a role
                </Button>
              )
            ) : null}
          </section>
        </div>
      )}
    </Dialog>
  );
}

export default function UsersPage() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<User[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await get<Page<User>>(`/iam/users${query({ q, status, limit: 25, cursor: after })}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.nextCursor);
      } catch (e) {
        setError(errorsOf(e).message);
      } finally {
        setLoading(false);
      }
    },
    [q, status],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Users"
        description="People with a role in the organisation units you manage."
        actions={can('iam.user.manage') ? <Button onClick={() => setInviting(true)}>Invite user</Button> : undefined}
      />
      <div className="mb-4 flex flex-wrap gap-3" role="search">
        <Input type="search" aria-label="Search by name or email" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} className="w-72" />
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-48">
          <option value="">Status: all</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
        </Select>
      </div>
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {!loading && !error && rows.length === 0 ? (
        <EmptyState title="No users found" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Name</th>
                <th scope="col" className="px-4 py-3 font-medium">Email</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                <th scope="col" className="px-4 py-3 font-medium">Two-step</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody aria-busy={loading}>
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3">{u.displayName}</td>
                  <td className="px-4 py-3">{u.email}</td>
                  <td className="px-4 py-3">
                    <Badge tone={u.status === 'active' ? 'good' : 'bad'}>{u.status}</Badge>
                  </td>
                  <td className="px-4 py-3">{u.mfaEnabled ? 'On' : 'Off'}</td>
                  <td className="px-4 py-3 text-right">
                    <Button variant="ghost" onClick={() => setSelected(u.id)} aria-label={`Open ${u.displayName}`}>
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-3">
                    <div className="h-4 animate-pulse rounded bg-line" />
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
      {cursor && !loading ? (
        <div className="mt-4 text-center">
          <Button variant="secondary" onClick={() => void load(cursor)}>
            Load more
          </Button>
        </div>
      ) : null}
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onDone={(email) => {
          setInviting(false);
          setNotice(`Invitation sent to ${email}`);
          void load();
        }}
      />
      <UserDialog userId={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />
    </div>
  );
}
