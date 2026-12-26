import { assemble, fit, pdfString, widthOf, winAnsi } from '../rpt/export';
import { qrOps, verifyUrl } from '../wfl/letter-pdf';

/** One student's published result for a period, as exm.grade_cards returns it. */
export interface GradeCard {
  resultId: string;
  institution: string;
  programme: string;
  versionLabel: string;
  batch: string;
  periodSeq: number;
  periodLabel: string;
  revision: number;
  publishedAt: string;
  enrolmentNo: string;
  name: string;
  status: 'pass' | 'atkt' | 'fail' | 'withheld';
  sgpa: number | null;
  cgpa: number | null;
  creditsAttempted: number;
  creditsEarned: number;
  backlogs: number;
  /** Printed with a QR code so anyone holding the card can check it online. */
  verifyCode?: string;
  subjects: {
    code: string;
    name: string;
    credits: number;
    taken?: boolean;
    withheld?: boolean;
    total?: number | null;
    max?: number | null;
    grace?: number;
    grade?: string | null;
    points?: number | null;
    passed?: boolean;
  }[];
}

const STATUS = { pass: 'Pass', atkt: 'Allowed to keep terms (ATKT)', fail: 'Fail', withheld: 'Withheld' } as const;
const num = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? '-' : Number(v).toFixed(digits).replace(/\.?0+$/, '') || '0');
const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });

/** Draws one A4 portrait page for a grade card. */
function page(c: GradeCard, verifyBase?: string): string {
  const W = 595;
  const H = 842;
  const M = 48;
  const usable = W - 2 * M;
  const ops: string[] = [];
  let y = H - M;
  const textAt = (x: number, s: string, size: number, bold = false) =>
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${(y - size).toFixed(2)} Td ${pdfString(s)} Tj ET`);
  const centre = (s: string, size: number, bold = false) => {
    const t = fit(winAnsi(s), usable, size, bold);
    textAt(M + (usable - widthOf(t, size, bold)) / 2, t, size, bold);
  };
  const rule = (w = 0.5) => ops.push(`${w} w ${M} ${y.toFixed(2)} m ${W - M} ${y.toFixed(2)} l S`);

  centre(c.institution, 15, true);
  y -= 22;
  centre(c.revision > 1 ? `Grade card (revised, revision ${c.revision})` : 'Grade card', 12, true);
  y -= 18;
  centre(`${c.programme} (${c.versionLabel}) · ${c.periodLabel}`, 10);
  y -= 22;
  rule(1);
  y -= 10;

  const verify = verifyBase && c.verifyCode ? verifyUrl(verifyBase, c.resultId, c.verifyCode) : null;
  const QR = 64;
  if (verify) ops.push(qrOps(verify, W - M - QR, y - QR + 4, QR));
  const valueWidth = usable - 90 - (verify ? QR + 12 : 0);
  const pairs: [string, string][] = [
    ['Name', c.name],
    ['Enrolment no.', c.enrolmentNo],
    ['Batch', c.batch],
    ['Published on', date(c.publishedAt)],
  ];
  for (const [k, v] of pairs) {
    textAt(M, winAnsi(k), 9, true);
    textAt(M + 90, fit(winAnsi(v), valueWidth, 10), 10);
    y -= 15;
  }
  y -= 6;

  const withheld = c.status === 'withheld';
  // Code, subject, credits, marks, grade, points, result.
  const cols = [
    { label: 'Code', w: 62, right: false },
    { label: 'Subject', w: usable - 62 - 48 - 70 - 44 - 50 - 52, right: false },
    { label: 'Credits', w: 48, right: true },
    { label: 'Marks', w: 70, right: true },
    { label: 'Grade', w: 44, right: true },
    { label: 'Points', w: 50, right: true },
    { label: 'Result', w: 52, right: true },
  ];
  const row = (cells: string[], bold = false, size = 9) => {
    let x = M;
    cells.forEach((cell, i) => {
      const s = fit(winAnsi(cell), cols[i].w - 6, size, bold);
      const tx = cols[i].right ? x + cols[i].w - 3 - widthOf(s, size, bold) : x + 3;
      ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${tx.toFixed(2)} ${(y - size).toFixed(2)} Td ${pdfString(s)} Tj ET`);
      x += cols[i].w;
    });
    y -= 16;
  };
  ops.push(`0.95 0.96 0.98 rg ${M} ${(y - 14).toFixed(2)} ${usable} 18 re f 0 g`);
  y -= 2;
  row(cols.map((x) => x.label), true);
  y += 2;
  rule();
  y -= 4;
  for (const s of c.subjects.filter((x) => x.taken !== false)) {
    if (y < M + 140) break;
    const held = withheld || s.withheld;
    row([
      s.code,
      s.name,
      num(s.credits),
      held ? '-' : s.max ? `${num(s.total)}${s.grace ? ` (+${num(s.grace)})` : ''} / ${num(s.max)}` : '-',
      held ? '-' : (s.grade ?? '-'),
      held ? '-' : num(s.points),
      held ? 'Withheld' : s.passed ? 'Pass' : 'Fail',
    ]);
  }
  rule();
  y -= 14;

  const summary: [string, string][] = withheld
    ? [['Result', STATUS.withheld]]
    : [
        ['Result', STATUS[c.status]],
        ['Credits', `${num(c.creditsEarned)} earned of ${num(c.creditsAttempted)}`],
        ['SGPA', num(c.sgpa)],
        ['CGPA', num(c.cgpa)],
        ...(c.backlogs ? ([['Subjects to clear', String(c.backlogs)]] as [string, string][]) : []),
      ];
  for (const [k, v] of summary) {
    textAt(M, winAnsi(k), 10, true);
    textAt(M + 110, winAnsi(v), 10);
    y -= 16;
  }

  y = M + 40;
  rule();
  y -= 8;
  textAt(M, fit(winAnsi(`Printed from the published result. Reference ${c.resultId}.`), usable, 7.5), 7.5);
  y -= 11;
  textAt(
    M,
    fit(
      winAnsi(
        verify
          ? `Check it is genuine: scan the code, or open ${verify.split('?')[0]} and enter the reference above with check code ${c.verifyCode}.`
          : "The college's records prevail; ask the examination office to verify this grade card.",
      ),
      usable,
      7.5,
    ),
    7.5,
  );
  return ops.join('\n');
}

/** A PDF with one grade card per page. */
export function gradeCardsPdf(cards: GradeCard[], verifyBase?: string): Buffer {
  return assemble(
    cards.map((c) => page(c, verifyBase)),
    595,
    842,
  );
}
