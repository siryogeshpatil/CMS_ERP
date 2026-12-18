'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { type AdmissionRules, applicantBody, applicantFields, type RuleInput } from '@/components/admissions';
import { FormFields } from '@/components/form-dialog';
import { Alert, Button } from '@/components/ui';
import { get, post } from '@/lib/api';

interface PublicCycle {
  id: string;
  code: string;
  name: string;
  institutionName: string;
  programme: string;
  opensOn: string;
  closesOn: string;
  noticeVersion: string;
  inputs: RuleInput[];
  categories: { id: string; code: string; name: string }[];
}

/** The public admission form (ADM-04). No sign-in: the applicant gets a number and a private tracking link. */
export default function ApplyPage() {
  const [cycles, setCycles] = useState<PublicCycle[] | null>(null);
  const [chosen, setChosen] = useState<PublicCycle | null>(null);
  const [values, setValues] = useState<Record<string, string>>({ consentGivenBy: 'self' });
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ applicationNo: string; trackingToken: string } | null>(null);

  useEffect(() => {
    get<{ data: PublicCycle[] }>('/public/admission-cycles')
      .then((r) => setCycles(r.data))
      .catch((e) => setError(errorText(e)));
  }, []);

  const rules = chosen ? ({ inputs: chosen.inputs } as AdmissionRules) : null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen || !rules) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await post(`/public/admission-cycles/${chosen.id}/applications`, applicantBody(rules, values)));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const statusLink = done ? `/apply/status?no=${encodeURIComponent(done.applicationNo)}&token=${encodeURIComponent(done.trackingToken)}` : '';

  return (
    <main className="min-h-screen bg-surface">
      <header className="bg-navy px-6 py-4 text-white">
        <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
        <h1 className="text-xl font-semibold">Apply for admission</h1>
      </header>
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}

        {done ? (
          <section aria-label="Application received" className="space-y-3 rounded-lg border border-line bg-white p-6">
            <Alert tone="success">Your application has been received.</Alert>
            <p>
              Your application number is <strong className="font-mono">{done.applicationNo}</strong>.
            </p>
            <p className="text-sm">
              Keep this private link to check your status. Anyone with it can see your application status, and it will not be shown again. If you gave an email
              address, we have also sent it there.
            </p>
            <p>
              <Link href={statusLink} className="break-all font-medium text-brand hover:underline">
                Check my application status
              </Link>
            </p>
          </section>
        ) : null}

        {!done && !chosen ? (
          <section aria-label="Open admissions" className="space-y-3">
            {cycles === null && !error ? <p className="text-sm text-muted">Loading…</p> : null}
            {cycles?.length === 0 ? <p className="text-sm text-muted">No admissions are open for online applications right now.</p> : null}
            {cycles?.map((c) => (
              <article key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white p-4">
                <div>
                  <h2 className="font-semibold text-navy">{c.name}</h2>
                  <p className="text-sm">
                    {c.programme} · {c.institutionName}
                  </p>
                  <p className="text-sm text-muted">Applications close on {c.closesOn}</p>
                </div>
                <Button
                  onClick={() => {
                    setChosen(c);
                    setValues({ consentGivenBy: 'self' });
                    setAgreed(false);
                  }}
                >
                  Apply
                </Button>
              </article>
            ))}
          </section>
        ) : null}

        {!done && chosen && rules ? (
          <form onSubmit={submit} aria-label="Application form" className="space-y-4 rounded-lg border border-line bg-white p-6">
            <div>
              <h2 className="font-semibold text-navy">{chosen.name}</h2>
              <p className="text-sm text-muted">
                {chosen.programme} · {chosen.institutionName}
              </p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <FormFields
                fields={applicantFields(
                  rules,
                  chosen.categories.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` })),
                )}
                values={values}
                set={(k, v) => setValues((x) => ({ ...x, [k]: v }))}
              />
            </div>
            <div className="rounded-md bg-surface p-3 text-sm">
              <p className="mb-2">
                Privacy notice (version {chosen.noticeVersion}): {chosen.institutionName} will use the details on this form only to process your admission and,
                if you are admitted, to keep your academic records. Your Aadhaar number, if you give it, is stored encrypted and is used only to avoid duplicate
                records. You can ask the institution to see, correct or delete your data.
              </p>
              <label className="flex items-start gap-2">
                <input type="checkbox" required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1" />
                <span>I have read the privacy notice and consent to this use of my data (a parent or guardian consents for applicants under 18).</span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setChosen(null)}>
                Back
              </Button>
              <Button type="submit" busy={busy} disabled={!agreed}>
                Submit application
              </Button>
            </div>
          </form>
        ) : null}

        <p className="text-center text-sm">
          <Link href="/apply/status" className="text-brand hover:underline">
            Already applied? Check your status
          </Link>
        </p>
      </div>
    </main>
  );
}
