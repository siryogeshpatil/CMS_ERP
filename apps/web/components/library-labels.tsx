'use client';

import { useEffect, useState } from 'react';
import { useResource } from '@/components/academics';
import { Dialog, Field, Input, Select } from '@/components/ui';
import { query } from '@/lib/api';

interface SheetOption {
  key: string;
  name: string;
  perSheet: number;
}
const CUSTOM_FIELDS = [
  { name: 'columns', label: 'Labels across', step: '1' },
  { name: 'rows', label: 'Labels down', step: '1' },
  { name: 'labelWidth', label: 'Label width (mm)', step: '0.1' },
  { name: 'labelHeight', label: 'Label height (mm)', step: '0.1' },
  { name: 'top', label: 'Top margin (mm)', step: '0.1' },
  { name: 'left', label: 'Left margin (mm)', step: '0.1' },
  { name: 'gapX', label: 'Gap between columns (mm)', step: '0.1' },
  { name: 'gapY', label: 'Gap between rows (mm)', step: '0.1' },
] as const;
type Custom = Record<(typeof CUSTOM_FIELDS)[number]['name'] | 'page', string>;
const STORE = 'ucmaqs.labelSheet';
const blankCustom: Custom = { page: 'a4', columns: '', rows: '', labelWidth: '', labelHeight: '', top: '', left: '', gapX: '0', gapY: '0' };

/**
 * Prints barcode labels on a ready-made sheet (A4 sheets of 21, 24, 40 or 65, or US Letter sheets of 30) or on a sheet
 * given by its measurements. With a title, its copies on the shelf; otherwise the copies added on a chosen day. Labels
 * already used on the sheet are skipped. The last sheet chosen is remembered on this device.
 */
export function LabelsDialog({ open, onClose, institutionId, titleId }: { open: boolean; onClose: () => void; institutionId: string; titleId?: string }) {
  const sheets = useResource<{ data: SheetOption[] }>(open ? '/library-copies/label-sheets' : null);
  const [addedOn, setAddedOn] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [skip, setSkip] = useState('0');
  const [sheet, setSheet] = useState('a4-24');
  const [custom, setCustom] = useState<Custom>(blankCustom);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { sheet: string; custom: Custom } | null;
      if (saved) {
        setSheet(saved.sheet);
        setCustom({ ...blankCustom, ...saved.custom });
      }
    } catch {
      // Nothing saved, or something unreadable: keep the defaults.
    }
  }, []);
  const choose = (s: string, c: Custom) => {
    setSheet(s);
    setCustom(c);
    localStorage.setItem(STORE, JSON.stringify({ sheet: s, custom: c }));
  };
  const perSheet = sheet === 'custom' ? (Number(custom.columns) || 0) * (Number(custom.rows) || 0) : (sheets.data?.data.find((x) => x.key === sheet)?.perSheet ?? 24);
  const used = Math.min(Math.max(perSheet - 1, 0), Math.max(0, Number.parseInt(skip, 10) || 0));
  const customReady = CUSTOM_FIELDS.every((f) => custom[f.name].trim() !== '');
  const n = (k: keyof Custom) => Number(custom[k]) || 0;
  const page = custom.page === 'letter' ? { width: 215.9, height: 279.4 } : { width: 210, height: 297 };
  const misfit =
    sheet !== 'custom' || !customReady
      ? null
      : n('left') + n('columns') * n('labelWidth') + (n('columns') - 1) * n('gapX') > page.width + 0.01
        ? 'These labels are wider than the page.'
        : n('top') + n('rows') * n('labelHeight') + (n('rows') - 1) * n('gapY') > page.height + 0.01
          ? 'These labels are taller than the page.'
          : null;
  const href = `/api/v1/library-copies/labels${query({
    institutionId,
    titleId,
    addedOn: titleId ? undefined : addedOn,
    skip: used,
    sheet,
    ...(sheet === 'custom' ? custom : {}),
  })}`;
  return (
    <Dialog open={open} title="Print barcode labels" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-muted">
          Each label has the call number, title, a barcode of the accession number for the circulation desk, and the number itself; labels under 30 mm high leave out the
          institution&apos;s name. {titleId ? 'Copies lost or withdrawn are left out.' : ''}
        </p>
        <Field label="Label sheet">
          {(id) => (
            <Select id={id} value={sheet} onChange={(e) => choose(e.target.value, custom)}>
              {(sheets.data?.data ?? [{ key: 'a4-24', name: 'A4, 24 labels (63.5 x 33.9 mm, 3 x 8)', perSheet: 24 }]).map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
              <option value="custom">Another sheet: enter its measurements</option>
            </Select>
          )}
        </Field>
        {sheet === 'custom' ? (
          <fieldset aria-label="Sheet measurements" className="grid grid-cols-2 gap-2">
            <div className="col-span-2">
              <Field label="Page">
                {(id) => (
                  <Select id={id} value={custom.page} onChange={(e) => choose(sheet, { ...custom, page: e.target.value })}>
                    <option value="a4">A4</option>
                    <option value="letter">US Letter</option>
                  </Select>
                )}
              </Field>
            </div>
            {CUSTOM_FIELDS.map((f) => (
              <Field key={f.name} label={f.label}>
                {(id) => <Input id={id} type="number" min={0} step={f.step} value={custom[f.name]} onChange={(e) => choose(sheet, { ...custom, [f.name]: e.target.value })} />}
              </Field>
            ))}
            <p className="col-span-2 text-xs text-muted">Measure from the sheet&apos;s top and left edges to the first label; the labels must fit on the page.</p>
          </fieldset>
        ) : null}
        {!titleId ? (
          <Field label="Copies added on">{(id) => <Input id={id} type="date" value={addedOn} onChange={(e) => setAddedOn(e.target.value)} />}</Field>
        ) : null}
        <Field label="Labels already used on the first sheet" hint={perSheet ? `0 to ${perSheet - 1}; printing starts after them.` : 'Printing starts after them.'}>
          {(id, d) => <Input id={id} aria-describedby={d} type="number" min={0} max={Math.max(perSheet - 1, 0)} value={skip} onChange={(e) => setSkip(e.target.value)} />}
        </Field>
        {!institutionId ? (
          <p className="text-sm text-muted">Choose the institution on the catalogue page first.</p>
        ) : sheet === 'custom' && !customReady ? (
          <p className="text-sm text-muted">Enter the sheet&apos;s measurements to download its labels.</p>
        ) : misfit ? (
          <p role="alert" className="text-sm text-danger">
            {misfit} Check the measurements.
          </p>
        ) : (
          <a className="inline-block rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90" href={href} download>
            Download labels
          </a>
        )}
      </div>
    </Dialog>
  );
}
