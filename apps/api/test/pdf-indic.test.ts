import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Column } from '../src/rpt/catalogue';
import { toPdf } from '../src/rpt/export';
import { gradeCardsPdf } from '../src/exm/grade-card';
import { hallTicketPdf } from '../src/exm/hall-ticket-pdf';
import { copyLabelsPdf } from '../src/library/label-pdf';
import { payslipPdf } from '../src/pay/payslip-pdf';
import { loadIndicFonts, PdfText } from '../src/rpt/pdf-text';
import { identityCardsPdf, studentCard } from '../src/stu/identity-card-pdf';
import { letterPdf } from '../src/wfl/letter-pdf';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

const hex = (s: string) => Buffer.from(s, 'utf16le').swap16().toString('hex');
const cols = [
  { key: 'n', label: 'Student', type: 'text' },
  { key: 'c', label: 'Category', type: 'text' },
] as Column[];

describe('Devanagari in PDFs', () => {
  beforeAll(() => loadIndicFonts());

  it('shapes conjuncts and matras, and cuts text only between whole characters', () => {
    const pt = new PdfText();
    const runs = pt.runs('Rohan क्षितिज 12', false);
    expect(runs.map((r) => [r.kind, r.text])).toEqual([
      ['latin', 'Rohan '],
      ['indic', 'क्षितिज 12'],
    ]);
    const glyphs = runs[1].kind === 'indic' ? runs[1].glyphs : [];
    // क्ष is one conjunct glyph, and the i-matra is drawn before त although typed after it.
    expect(glyphs.length).toBeLessThan('क्षितिज 12'.length);
    expect(glyphs[0].text).toBe('क्षि');
    expect(pt.width('क्षितिज', 8)).toBeGreaterThan(10);

    const cut = pt.fit('क्षितिज कुलकर्णी', 40, 8);
    expect(cut).toBe('क्षितिज कु...');
    expect(pt.width(cut, 8)).toBeLessThanOrEqual(40);
  });

  it('embeds the font only when the document has Devanagari, with the text copyable', () => {
    const latin = toPdf({ title: 'Students', subtitle: [], columns: cols, rows: [{ n: 'Asha Patil', c: 'Open' }] }).toString('latin1');
    expect(latin).not.toContain('NotoSansDevanagari');

    const pdf = toPdf({
      title: 'विद्यार्थी नोंदवही',
      subtitle: ['संस्था: श्री शिवाजी महाविद्यालय'],
      columns: cols,
      rows: [{ n: 'क्षितिज कुलकर्णी', c: 'Open' }],
      charts: [{ key: 'k', title: 'By category', unit: 'students', valueType: 'number', bars: [{ label: 'अनुसूचित जाती', value: 2, rows: 2 }] }],
    }).toString('latin1');
    expect(pdf).toContain('/Subtype /CIDFontType2 /BaseFont /NotoSansDevanagari-Regular');
    expect(pdf).toContain('/BaseFont /NotoSansDevanagari-Bold'); // the bold title
    expect(pdf).toContain('/F3 ');
    expect(pdf).toContain(`/ActualText <feff${hex('क्षितिज कुलकर्णी')}>`);
    expect(pdf).toContain(`/ActualText <feff${hex('अनुसूचित जाती')}>`);
    expect(pdf).toContain('/ToUnicode');
    // The embedded font is the whole TrueType file, compressed.
    const m = /\/Length (\d+) \/Length1 (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(pdf)!;
    const at = pdf.indexOf(m[0]) + m[0].length;
    expect(inflateSync(Buffer.from(pdf.slice(at, at + Number(m[1])), 'latin1')).length).toBe(Number(m[2]));
  });

  it('prints Devanagari on letters, certificates, grade cards, hall tickets, identity cards, payslips and labels', () => {
    const inst = 'श्री शिवाजी महाविद्यालय';
    const name = 'क्षितिज कुलकर्णी';
    const files: Record<string, Buffer> = {
      letter: letterPdf({ number: 'L1', title: 'चारित्र्य प्रमाणपत्र', body: `${name} हा विद्यार्थी आहे.`, signatory: 'प्राचार्य', institutionName: inst, issuedOn: '2026-12-27' }),
      gradeCard: gradeCardsPdf([
        { resultId: 'r', institution: inst, programme: 'B.Com.', versionLabel: '2024', batch: 'B', periodSeq: 1, periodLabel: 'Semester 1', revision: 1, publishedAt: '2026-12-01',
          enrolmentNo: 'E1', name, status: 'pass', sgpa: 8, cgpa: 8, creditsAttempted: 4, creditsEarned: 4, backlogs: 0,
          subjects: [{ code: 'M1', name: 'मराठी साहित्य', credits: 4, total: 70, max: 100, grade: 'A', points: 9, passed: true }] } as never,
      ]),
      hallTicket: hallTicketPdf({ institutionName: inst, sessionName: 'Winter 2026', number: 'H1', name, enrolmentNo: 'E1', programme: 'B.Com.', batch: 'B', instructions: 'वेळेवर या.', papers: [] }),
      identityCard: identityCardsPdf([studentCard({ institution: inst, name, enrolmentNo: 'E1', programme: 'B.Com.', batch: 'B', dateOfBirth: '2006-05-01', verifyCode: 'V' }, null)], 'https://x.test'),
      payslip: payslipPdf({ institutionName: inst, monthName: 'December 2026', status: 'finalised', name, employeeCode: 'S1', designation: 'प्राध्यापक', departmentName: 'मराठी',
        daysInMonth: 31, payableDays: 31, lopDays: 0, gross: 100, deductions: 0, net: 100, lines: [{ name: 'मूळ वेतन', kind: 'earning', amount: 100 }] }),
      labels: copyLabelsPdf([{ institution: inst, callNumber: '891.46', title: 'श्यामची आई', accessionNo: 'A1' } as never]),
    };
    for (const [kind, f] of Object.entries(files)) {
      const pdf = f.toString('latin1');
      expect(pdf, kind).toContain('/BaseFont /NotoSansDevanagari');
      expect(pdf, kind).toContain(`/ActualText <feff${hex(inst)}>`);
    }
    expect(files.letter.toString('latin1')).toContain(`/ActualText <feff${hex(`${name} हा विद्यार्थी आहे.`)}>`);
    expect(files.labels.toString('latin1')).toContain(`/ActualText <feff${hex('श्यामची आई')}>`);
  });

  it('prints each Indian script in its own font, and keeps shared marks with the script around them', () => {
    const names: [string, string][] = [
      ['NotoSansBengali', 'সৌমিত্র চট্টোপাধ্যায়'],
      ['NotoSansGurmukhi', 'ਗੁਰਪ੍ਰੀਤ ਸਿੰਘ'],
      ['NotoSansGujarati', 'હર્ષ ત્રિવેદી'],
      ['NotoSansOriya', 'ପ୍ରଜ୍ଞା ମହାପାତ୍ର'],
      ['NotoSansTamil', 'ஸ்ரீநிவாசன்'],
      ['NotoSansTelugu', 'శ్రీనివాస్ రెడ్డి'],
      ['NotoSansKannada', 'ಕೃಷ್ಣಮೂರ್ತಿ'],
      ['NotoSansMalayalam', 'ശ്രീക്കുട്ടി നായർ'],
    ];
    const pdf = toPdf({ title: 'Names', subtitle: [], columns: cols, rows: names.map(([, n]) => ({ n, c: 'Open' })) }).toString('latin1');
    for (const [font, n] of names) {
      expect(pdf, font).toContain(`/Subtype /CIDFontType2 /BaseFont /${font}-Regular`);
      expect(pdf, font).toContain(`/ActualText <feff${hex(n)}>`);
    }
    expect(pdf).not.toContain('NotoSansDevanagari');

    const pt = new PdfText();
    // A Bengali sentence ends with the danda, which stays in the Bengali run; Devanagari after it starts its own.
    expect(pt.runs('রবি। रवि', false).map((r) => (r.kind === 'indic' ? r.face.name : 'latin'))).toEqual(['NotoSansBengali-Regular', 'NotoSansDevanagari-Regular']);
  });

  it('still writes the rupee sign as Rs in Latin text', () => {
    const pdf = toPdf({ title: 'Rs ₹', subtitle: [], columns: cols, rows: [] }).toString('latin1');
    expect(pdf).toContain('(Rs Rs ) Tj');
  });
});

describe('report PDFs with Marathi names', () => {
  let t: TestApp;
  let w: World;
  let instA: Client;
  beforeAll(async () => {
    t = await startApp();
    w = await seedWorld();
    instA = await Client.signIn(t, w.users.instAdminA);
    await seedClass(t, w);
  });
  afterAll(() => t.close());

  it('prints a student entered in Marathi in the student register', async () => {
    await owner((c) =>
      c.query(
        `update stu.students set first_name = 'क्षितिज', middle_name = null, last_name = 'कुलकर्णी'
          where id = (select s.id from stu.students s join stu.enrolments e on e.student_id = s.id where e.institution_id = $1 order by s.id limit 1)`,
        [w.institutions.a],
      ),
    );
    const res = await instA.agent
      .get(`/api/v1/reports/students?institutionId=${w.institutions.a}&format=pdf`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (x: Buffer) => chunks.push(x));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    const pdf = Buffer.from(res.body).toString('latin1');
    expect(pdf).toContain('/BaseFont /NotoSansDevanagari-Regular');
    expect(pdf).toContain(`/ActualText <feff${hex('क्षितिज कुलकर्णी')}>`);
  });
});
