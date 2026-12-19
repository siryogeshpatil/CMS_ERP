'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Batch, type Issue, IssueTable, STATUS_LABELS, statusTone } from '@/components/imports';
import { Alert, Badge, Button, Dialog, EmptyState, PageHeader, Select } from '@/components/ui';
import { api, query } from '@/lib/api';

type Detail = Batch & { issues: Issue[]; canConfirm: boolean };
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');

export default function ImportHistoryPage() {
  const [f, setF] = useState({ status: '', template: '', mine: '' });
  const list = useResource<{ items: (Batch & { templateTitle: string })[]; canSeeAll: boolean }>(`/imports${query(f)}`);
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useResource<Detail>(openId ? `/imports/${openId}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = list.data?.items ?? [];
  const templates = [...new Map(items.map((b) => [b.template, b.templateTitle])).entries()];

  const act = async (action: 'confirm' | 'discard') => {
    if (!detail.data) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/imports/${detail.data.id}/${action}`, { ifMatch: detail.data.version });
      detail.reload();
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const d = detail.data;
  const errors = d?.issues.filter((i) => i.level === 'error').length ?? 0;

  return (
    <div>
      <PageHeader
        title="Excel imports"
        description={`Every spreadsheet uploaded to import marks, questions, students, staff, curricula, feedback questions or attendance: who uploaded it, when, the rows, the problems found and what was imported. The original file is kept. ${
          list.data?.canSeeAll ? 'You see every import in your institutions.' : 'You see your own imports.'
        } Import from a mark sheet, the question bank or a batch.`}
      />
      <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-3">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Status</span>
          <Select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">Any</option>
            {Object.entries(STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Template</span>
          <Select aria-label="Template" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
            <option value="">Any</option>
            {templates.map(([code, title]) => (
              <option key={code} value={code}>
                {title} ({code})
              </option>
            ))}
          </Select>
        </label>
        {list.data?.canSeeAll ? (
          <label className="text-sm">
            <span className="mb-1 block font-medium">Uploaded by</span>
            <Select aria-label="Uploaded by" value={f.mine} onChange={(e) => setF({ ...f, mine: e.target.value })}>
              <option value="">Anyone</option>
              <option value="true">Me</option>
            </Select>
          </label>
        ) : null}
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !items.length ? (
        <EmptyState title="No imports yet">Use “Import from Excel” on a mark sheet, in the question bank or on a batch.</EmptyState>
      ) : null}
      {items.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Uploaded</th>
                <th className="px-4 py-2 font-medium">What</th>
                <th className="px-4 py-2 font-medium">File</th>
                <th className="px-4 py-2 font-medium">By</th>
                <th className="px-4 py-2 font-medium">Rows</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.id} className="border-t border-line">
                  <td className="whitespace-nowrap px-4 py-2">{when(b.createdAt)}</td>
                  <td className="px-4 py-2">{b.templateTitle}</td>
                  <td className="px-4 py-2">
                    <a className="text-brand hover:underline" href={`/api/v1/imports/${b.id}/file`}>
                      {b.fileName}
                    </a>
                  </td>
                  <td className="px-4 py-2">{b.createdByName}</td>
                  <td className="px-4 py-2">
                    {b.rowsTotal}
                    {b.rowsError ? <span className="text-danger"> · {b.rowsError} with errors</span> : null}
                    {b.status === 'imported' ? <span className="text-muted"> · {b.rowsValid} imported</span> : null}
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={statusTone(b.status)}>{STATUS_LABELS[b.status]}</Badge>
                  </td>
                  <td className="px-4 py-2 text-right">
                    <Button variant="secondary" onClick={() => setOpenId(b.id)} aria-label={`Details of ${b.fileName}`}>
                      Details
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <Dialog
        open={!!openId}
        title={d ? `${d.templateTitle} · ${d.fileName}` : 'Import'}
        onClose={() => {
          setOpenId(null);
          setError(null);
        }}
        wide
      >
        {error ? (
          <div className="mb-3">
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
            </Alert>
          </div>
        ) : null}
        {!d ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 md:grid-cols-3">
              <div>
                <dt className="text-muted">Status</dt>
                <dd>
                  <Badge tone={statusTone(d.status)}>{STATUS_LABELS[d.status]}</Badge>
                </dd>
              </div>
              <div>
                <dt className="text-muted">Uploaded</dt>
                <dd>
                  {when(d.createdAt)} by {d.createdByName}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Institution</dt>
                <dd>{d.institutionName}</dd>
              </div>
              <div>
                <dt className="text-muted">Rows</dt>
                <dd>
                  {d.rowsTotal} · {d.rowsError} with errors
                </dd>
              </div>
              <div>
                <dt className="text-muted">Imported</dt>
                <dd>{d.importedAt ? `${when(d.importedAt)} · ${d.rowsValid} rows` : '—'}</dd>
              </div>
              <div>
                <dt className="text-muted">Files</dt>
                <dd className="space-x-3">
                  <a className="text-brand hover:underline" href={`/api/v1/imports/${d.id}/file`}>
                    Original
                  </a>
                  {d.issues.length ? (
                    <a className="text-brand hover:underline" href={`/api/v1/imports/${d.id}/errors`}>
                      Error report
                    </a>
                  ) : null}
                </dd>
              </div>
            </dl>
            {d.issues.length ? (
              <section aria-label="Problems" className="max-h-72 overflow-auto rounded border border-line">
                <IssueTable issues={d.issues} />
              </section>
            ) : (
              <p className="text-muted">No problems were found in this file.</p>
            )}
            {d.canConfirm ? (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => act('discard')} disabled={busy}>
                  Discard
                </Button>
                {!errors ? (
                  <Button onClick={() => act('confirm')} busy={busy}>
                    Import {d.rowsValid} {d.rowsValid === 1 ? 'row' : 'rows'}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </Dialog>
    </div>
  );
}
