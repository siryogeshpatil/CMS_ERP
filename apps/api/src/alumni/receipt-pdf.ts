import { letterPdf, longDate, verifyUrl } from '../wfl/letter-pdf';

export interface ReceiptData {
  receiptNo: string;
  /** Printed with a QR code so anyone shown the receipt can check it online. */
  verifyCode?: string;
  receivedOn: string;
  kind: 'monetary' | 'in_kind' | 'service';
  purpose: string;
  amount: number | null;
  description: string | null;
  paymentMode: string | null;
  paymentRef: string | null;
  donor: string;
  graduationYear: number;
  enrolmentNo: string;
  institutionName: string;
  legalName: string;
  address: string | null;
  pan: string | null;
  registrationNo: string | null;
  registrationFrom: string | null;
  registrationUntil: string | null;
  signatory: string;
  note: string;
  qualifies: boolean;
}

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
  'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? `-${ONES[r % 10]}` : ''}`;
  return [h ? `${ONES[h]} hundred` : '', rest].filter(Boolean).join(' ');
}

/** A whole number of rupees in words, the Indian way: crore, lakh, thousand. */
export function inWords(n: number): string {
  if (n === 0) return 'zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${crore >= 1000 ? inWords(crore) : below1000(crore)} crore`);
  if (lakh) parts.push(`${below1000(lakh)} lakh`);
  if (thousand) parts.push(`${below1000(thousand)} thousand`);
  if (rest) parts.push(below1000(rest));
  return parts.join(' ');
}

/** Rupees and paise in words, for example "Rupees twenty-five thousand and fifty paise only". */
export function rupeesInWords(amount: number): string {
  const rupees = Math.floor(amount + 1e-9);
  const paise = Math.round((amount - rupees) * 100);
  const words = `Rupees ${inWords(rupees)}${paise ? ` and ${inWords(paise)} paise` : ''} only`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The receipt for a received alumni contribution, as an A4 PDF. */
export function receiptPdf(r: ReceiptData, verifyBase?: string): Buffer {
  const lines: string[] = [];
  const who = `${r.donor} (class of ${r.graduationYear}, enrolment ${r.enrolmentNo})`;
  if (r.kind === 'monetary' && r.amount !== null) {
    const how = [r.paymentMode, r.paymentRef ? `reference ${r.paymentRef}` : null].filter(Boolean).join(', ');
    lines.push(
      `Received with thanks from ${who} the sum of Rs ${inr(r.amount)} (${rupeesInWords(r.amount)})${how ? ` by ${how}` : ''} on ${longDate(r.receivedOn)}, as a donation towards ${r.purpose}.`,
    );
  } else {
    lines.push(
      `Received with thanks from ${who} on ${longDate(r.receivedOn)} a contribution ${r.kind === 'service' ? 'of time or service' : 'in kind'} towards ${r.purpose}: ${r.description ?? ''}`,
    );
  }
  lines.push('');
  lines.push(`Received by: ${r.legalName}`);
  if (r.address) lines.push(`Address: ${r.address}`);
  if (r.pan) lines.push(`PAN: ${r.pan}`);
  if (r.registrationNo) {
    const valid = [r.registrationFrom ? `from ${longDate(r.registrationFrom)}` : '', r.registrationUntil ? `until ${longDate(r.registrationUntil)}` : '']
      .filter(Boolean)
      .join(' ');
    lines.push(`Registration for tax-deductible donations (section 80G): ${r.registrationNo}${valid ? `, valid ${valid}` : ''}`);
  }
  lines.push('');
  if (r.qualifies) {
    lines.push('This donation was received while the registration above was valid. The certificate of donation for your income tax return is issued from the income tax portal after we file our statement of donations for the year.');
  } else if (r.kind !== 'monetary') {
    lines.push('A contribution in kind or of service carries no amount for income tax purposes.');
  } else {
    lines.push('This receipt does not by itself support a claim for a tax deduction.');
  }
  if (r.note) {
    lines.push('');
    lines.push(r.note);
  }
  return letterPdf({
    number: r.receiptNo,
    title: r.kind === 'monetary' ? 'Donation receipt' : 'Acknowledgement of a contribution',
    body: lines.join('\n'),
    signatory: r.signatory,
    institutionName: r.legalName,
    issuedOn: r.receivedOn,
    verify: verifyBase && r.verifyCode ? { url: verifyUrl(verifyBase, r.receiptNo, r.verifyCode), code: r.verifyCode } : undefined,
  });
}
