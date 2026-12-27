'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { MATERIAL, useInstitutionChoice } from '@/components/library';
import { ImportButton } from '@/components/imports';
import { LabelsDialog } from '@/components/library-labels';
import { TitleDialog, type TitleRow } from '@/components/library-title';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';
import { useSession } from '@/lib/session';


export default function LibraryCataloguePage() {
  const { can } = useSession();
  const [f, setF] = useState({ q: '', material: '' });
  const list = useResource<{ data: TitleRow[] }>(`/library-titles${query({ q: f.q.trim() || undefined, material: f.material || undefined })}`);
  const [adding, setAdding] = useState(false);
  const [labels, setLabels] = useState(false);
  const inst = useInstitutionChoice();
  return (
    <div>
      <PageHeader
        title="Library catalogue"
        description="Books, journals and other items with their copies, and digital resources with their links."
        actions={
          can('lib.catalogue.manage') ? (
            <div className="flex gap-2">
              {inst.institutionId ? (
                <ImportButton template="LB-v1" context={{ institutionId: inst.institutionId }} title="Import the catalogue from Excel" label="Import from Excel" onDone={list.reload} />
              ) : null}
              <Button variant="secondary" onClick={() => setLabels(true)}>
                Print labels
              </Button>
              <Button onClick={() => setAdding(true)}>New title</Button>
            </div>
          ) : null
        }
      />
      {can('lib.catalogue.manage') ? inst.picker : null}
      <div className="mb-4 grid max-w-2xl grid-cols-2 gap-3">
        <Field label="Search" hint="Title, author, subject, ISBN or accession no.">
          {(id) => <Input id={id} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />}
        </Field>
        <Field label="Type">
          {(id) => (
            <Select id={id} value={f.material} onChange={(e) => setF({ ...f, material: e.target.value })}>
              <option value="">All</option>
              {Object.entries(MATERIAL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="Nothing found" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Title</th>
                <th className="px-4 py-2">Type</th>
                <th className="px-4 py-2">Call no.</th>
                <th className="px-4 py-2">Copies</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((t) => (
                <tr key={t.id} aria-label={t.title}>
                  <td className="px-4 py-2">
                    <Link href={`/library-catalogue/${t.id}`} className="font-medium text-brand underline">
                      {t.title}
                    </Link>{' '}
                    {!t.active ? <Badge>Withdrawn</Badge> : null}
                    <p className="text-muted">{[t.authors.join(', '), t.publisher, t.year].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-4 py-2">{MATERIAL[t.material]}</td>
                  <td className="px-4 py-2">{t.callNumber ?? '—'}</td>
                  <td className="px-4 py-2">
                    {t.digital ? (
                      <Badge tone="good">Online</Badge>
                    ) : (
                      <>
                        {t.available} of {t.inCirculation} on the shelf
                        {t.waiting ? <p className="text-muted">{t.waiting} waiting</p> : null}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TitleDialog open={adding} existing={null} onClose={() => setAdding(false)} />
      <LabelsDialog open={labels} onClose={() => setLabels(false)} institutionId={inst.institutionId} />
    </div>
  );
}

