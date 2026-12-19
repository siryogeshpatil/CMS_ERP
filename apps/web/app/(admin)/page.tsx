'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { DashboardCards } from '@/components/dashboard-cards';
import { Alert, Badge, PageHeader } from '@/components/ui';
import { get, type Page } from '@/lib/api';
import { useSession } from '@/lib/session';

type Row = { id: string; [k: string]: unknown };

interface Tile {
  label: string;
  href: string;
  path: string;
  permission: string;
}

const tiles: Tile[] = [
  { label: 'Institutions', href: '/institutions', path: '/institutions?status=active&limit=200', permission: 'org.institution.view' },
  { label: 'Campuses', href: '/campuses', path: '/campuses?status=active&limit=200', permission: 'org.campus.view' },
  { label: 'Departments', href: '/departments', path: '/departments?status=active&limit=200', permission: 'org.department.view' },
  { label: 'Active affiliations', href: '/affiliations', path: '/affiliations?status=active&limit=200', permission: 'org.affiliation.view' },
];

/** Counts come from live API data in the user's scope; nothing here is hard-coded. */
function useCount(path: string, enabled: boolean) {
  const [count, setCount] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    get<Page<Row>>(path)
      .then((p) => setCount(p.nextCursor ? `${p.data.length}+` : String(p.data.length)))
      .catch(() => setCount('—'));
  }, [path, enabled]);
  return count;
}

function CountTile({ tile }: { tile: Tile }) {
  const { can } = useSession();
  const count = useCount(tile.path, can(tile.permission));
  if (!can(tile.permission)) return null;
  return (
    <Link href={tile.href} className="rounded-lg border border-line bg-white p-5 hover:border-brand">
      <p className="text-sm text-muted">{tile.label}</p>
      <p className="mt-2 text-3xl font-semibold text-navy" aria-busy={count === null}>
        {count ?? <span className="inline-block h-8 w-12 animate-pulse rounded bg-line" />}
      </p>
    </Link>
  );
}

function Expiring() {
  const { can } = useSession();
  const [rows, setRows] = useState<Row[] | null>(null);
  const allowed = can('org.affiliation.view');
  useEffect(() => {
    if (allowed) get<Page<Row>>('/affiliations?expiringWithinDays=90&limit=50').then((p) => setRows(p.data)).catch(() => setRows([]));
  }, [allowed]);
  if (!allowed) return null;
  return (
    <section className="rounded-lg border border-line bg-white p-5">
      <h2 className="font-semibold text-navy">Affiliations expiring within 90 days</h2>
      {rows === null ? (
        <div className="mt-4 h-4 animate-pulse rounded bg-line" />
      ) : rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted">None. All active affiliations are valid for at least 90 more days.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex justify-between py-2">
              <span>{String(r.affiliationNo)}</span>
              <Badge tone="warn">valid to {String(r.validTo)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Dashboard() {
  const { me } = useSession();
  return (
    <div>
      <PageHeader title={`Welcome, ${me.user.displayName}`} description="Live figures for the organisation units you can access." />
      {me.assignments.length === 0 ? (
        <Alert tone="info">You have no roles yet. Ask your administrator to assign one.</Alert>
      ) : (
        <>
          <DashboardCards />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {tiles.map((t) => (
              <CountTile key={t.href} tile={t} />
            ))}
          </div>
          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <Expiring />
            <section className="rounded-lg border border-line bg-white p-5">
              <h2 className="font-semibold text-navy">Your roles</h2>
              <ul className="mt-3 space-y-2 text-sm">
                {me.assignments.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    <Badge>{a.role.replaceAll('_', ' ')}</Badge>
                    <span className="text-muted">{a.scopeType} scope</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
