'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, EmptyState, Input, PageHeader } from '@/components/ui';
import { get, type Page, query } from '@/lib/api';

interface Entry {
  id: string;
  at: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

function changes(e: Entry): string {
  if (e.action === 'insert') return 'created';
  if (e.action === 'delete') return 'deleted';
  if (!e.before || !e.after) return e.after ? JSON.stringify(e.after) : '';
  const keys = Object.keys(e.after).filter(
    (k) => !['updated_at', 'updated_by', 'version'].includes(k) && JSON.stringify(e.before?.[k]) !== JSON.stringify(e.after?.[k]),
  );
  return keys.map((k) => `${k}: ${JSON.stringify(e.before?.[k])} → ${JSON.stringify(e.after?.[k])}`).join('; ');
}

export default function AuditPage() {
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [rows, setRows] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await get<Page<Entry>>(`/audit-logs${query({ entityType, action, limit: 50, cursor: after })}`);
        setRows((prev) => (after ? [...prev, ...page.data] : page.data));
        setCursor(page.nextCursor);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [entityType, action],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 300);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div>
      <PageHeader title="Audit log" description="Every change and sign-in event in your scope, newest first. Entries cannot be edited or deleted." />
      <div className="mb-4 flex flex-wrap gap-3" role="search">
        <Input aria-label="Record type" placeholder="Record type, e.g. org.departments" value={entityType} onChange={(e) => setEntityType(e.target.value)} className="w-72" />
        <Input aria-label="Action" placeholder="Action, e.g. update or auth.login" value={action} onChange={(e) => setAction(e.target.value)} className="w-64" />
      </div>
      {error ? <Alert>{error}</Alert> : null}
      {!loading && !error && rows.length === 0 ? (
        <EmptyState title="No audit entries match" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">When</th>
                <th scope="col" className="px-4 py-3 font-medium">Action</th>
                <th scope="col" className="px-4 py-3 font-medium">Record</th>
                <th scope="col" className="px-4 py-3 font-medium">Change</th>
                <th scope="col" className="px-4 py-3 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody aria-busy={loading}>
              {rows.map((e) => (
                <tr key={e.id} className="border-b border-line align-top last:border-0">
                  <td className="whitespace-nowrap px-4 py-3">{new Date(e.at).toLocaleString('en-IN')}</td>
                  <td className="px-4 py-3">{e.action}</td>
                  <td className="px-4 py-3">{e.entityType}</td>
                  <td className="max-w-md break-words px-4 py-3 text-muted">{changes(e)}</td>
                  <td className="px-4 py-3">{e.reason ?? '—'}</td>
                </tr>
              ))}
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
    </div>
  );
}
