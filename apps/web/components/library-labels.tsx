'use client';

import { useState } from 'react';
import { Dialog, Field, Input } from '@/components/ui';
import { query } from '@/lib/api';

/**
 * Prints barcode labels on an A4 sheet of 24 (63.5 x 33.9 mm). With a title, its copies on the shelf;
 * otherwise the copies added on a chosen day. Labels already used on the sheet are skipped.
 */
export function LabelsDialog({ open, onClose, institutionId, titleId, picker }: { open: boolean; onClose: () => void; institutionId: string; titleId?: string; picker?: React.ReactNode }) {
  const [addedOn, setAddedOn] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [skip, setSkip] = useState('0');
  const used = Math.min(23, Math.max(0, Number.parseInt(skip, 10) || 0));
  const href = `/api/v1/library-copies/labels${query({ institutionId, titleId, addedOn: titleId ? undefined : addedOn, skip: used })}`;
  return (
    <Dialog open={open} title="Print barcode labels" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-muted">
          For A4 sheets of 24 labels (63.5 x 33.9 mm, 3 across and 8 down). Each label has the call number, title, a barcode of the accession number for the circulation desk, and the
          number itself. {titleId ? 'Copies lost or withdrawn are left out.' : ''}
        </p>
        {picker}
        {!titleId ? (
          <Field label="Copies added on">{(id) => <Input id={id} type="date" value={addedOn} onChange={(e) => setAddedOn(e.target.value)} />}</Field>
        ) : null}
        <Field label="Labels already used on the first sheet" hint="0 to 23; printing starts after them.">
          {(id, d) => <Input id={id} aria-describedby={d} type="number" min={0} max={23} value={skip} onChange={(e) => setSkip(e.target.value)} />}
        </Field>
        {institutionId ? (
          <a className="inline-block rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90" href={href} download>
            Download labels
          </a>
        ) : (
          <p className="text-sm text-muted">Choose the institution first.</p>
        )}
      </div>
    </Dialog>
  );
}
