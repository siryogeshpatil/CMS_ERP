'use client';

import { errorText, useResource } from '@/components/academics';
import { OCCUPATION } from '@/components/alumni';
import { rupees } from '@/components/fees';
import { useInstitutionChoice } from '@/components/library';
import { Alert, PageHeader } from '@/components/ui';

interface Report {
  institutionId: string;
  totals: { alumni: number; contactConsent: number; directoryConsent: number; selfUpdated: number; outcomeKnown: number };
  byYear: { graduationYear: number; alumni: number; working: number; higherStudies: number; unknown: number }[];
  byOccupation: { occupation: string; alumni: number }[];
  events: { held: number; completed: number; registrations: number; attended: number };
  contributions: { year: number; received: number; amount: number; nonMonetary: number; contributors: number }[];
  pledged: { pledges: number; amount: number };
}

const pct = (n: number, of: number) => (of ? `${Math.round((n * 100) / of)}%` : '—');

export default function AlumniReportPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<Report>(institutionId ? `/alumni/report?institutionId=${institutionId}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  return (
    <div>
      <PageHeader
        title="Alumni report"
        description="Where graduates are now, how many stay in touch, and what they give back. Useful for NAAC criterion 5.4 (alumni engagement)."
      />
      <div className="print:hidden">{picker}</div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-6">
          <section aria-label="Summary" className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ['Alumni', d.totals.alumni],
              ['Outcome known', `${d.totals.outcomeKnown} (${pct(d.totals.outcomeKnown, d.totals.alumni)})`],
              ['May be contacted', `${d.totals.contactConsent} (${pct(d.totals.contactConsent, d.totals.alumni)})`],
              ['In the directory', d.totals.directoryConsent],
              ['Updated their record', d.totals.selfUpdated],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-lg font-semibold">{v}</p>
              </div>
            ))}
          </section>
          <section aria-label="By graduation year">
            <h2 className="mb-2 text-lg font-semibold text-navy">By graduation year</h2>
            <table className="w-full rounded-lg border border-line bg-white text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Year</th>
                  <th className="px-4 py-2">Alumni</th>
                  <th className="px-4 py-2">Working</th>
                  <th className="px-4 py-2">Higher studies</th>
                  <th className="px-4 py-2">Not known</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.byYear.map((y) => (
                  <tr key={y.graduationYear} aria-label={`Class of ${y.graduationYear}`}>
                    <td className="px-4 py-2">{y.graduationYear}</td>
                    <td className="px-4 py-2">{y.alumni}</td>
                    <td className="px-4 py-2">{y.working}</td>
                    <td className="px-4 py-2">{y.higherStudies}</td>
                    <td className="px-4 py-2">{y.unknown}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section aria-label="Doing now">
            <h2 className="mb-2 text-lg font-semibold text-navy">Doing now</h2>
            <ul className="flex flex-wrap gap-3 text-sm">
              {d.byOccupation.map((o) => (
                <li key={o.occupation} className="rounded-lg border border-line bg-white px-3 py-2">
                  {OCCUPATION[o.occupation] ?? 'Not known'}: <span className="font-semibold">{o.alumni}</span>
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="Events" className="text-sm">
            <h2 className="mb-2 text-lg font-semibold text-navy">Events</h2>
            <p>
              {d.events.held} published or held ({d.events.completed} held) · {d.events.registrations} registrations · {d.events.attended} attended
            </p>
          </section>
          <section aria-label="Contributions">
            <h2 className="mb-2 text-lg font-semibold text-navy">Contributions received</h2>
            {!d.contributions.length ? (
              <p className="text-sm text-muted">None yet.</p>
            ) : (
              <table className="w-full rounded-lg border border-line bg-white text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2">Year</th>
                    <th className="px-4 py-2">Contributions</th>
                    <th className="px-4 py-2">Money</th>
                    <th className="px-4 py-2">In kind or time</th>
                    <th className="px-4 py-2">Alumni who gave</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.contributions.map((c) => (
                    <tr key={c.year} aria-label={`Received in ${c.year}`}>
                      <td className="px-4 py-2">{c.year}</td>
                      <td className="px-4 py-2">{c.received}</td>
                      <td className="px-4 py-2">{rupees(c.amount)}</td>
                      <td className="px-4 py-2">{c.nonMonetary}</td>
                      <td className="px-4 py-2">{c.contributors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-sm text-muted">
              Pledged and not yet received: {d.pledged.pledges} ({rupees(d.pledged.amount)} in money)
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
