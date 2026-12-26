'use client';

import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { MentorshipBadge } from '@/components/mentoring';
import { fmtDateTime } from '@/components/placements';
import { Alert, EmptyState, PageHeader } from '@/components/ui';

interface Row {
  id: string;
  status: string;
  requestedAt: string;
  mentor: string;
  graduationYear: number;
  student: string;
  enrolmentNo: string;
  batchCode: string;
}

export default function AlumniMentoringPage() {
  const choice = useInstitutionChoice();
  const list = useResource<{ activeOffers: number; data: Row[] }>(choice.institutionId ? `/alumni-mentorships?institutionId=${choice.institutionId}` : null);
  return (
    <div>
      <PageHeader
        title="Alumni mentoring"
        description="Which alumni mentor which students. Alumni offer and answer from the alumni portal, and students ask from the student portal. What they write to each other stays between them."
      />
      {choice.picker}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !choice.institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <p className="mb-3 text-sm">
            {list.data.activeOffers} {list.data.activeOffers === 1 ? 'alumnus is' : 'alumni are'} offering to mentor.
          </p>
          {!list.data.data.length ? (
            <EmptyState title="No requests yet" />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table aria-label="Mentorships" className="w-full text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2">Mentor</th>
                    <th className="px-4 py-2">Student</th>
                    <th className="px-4 py-2">Asked</th>
                    <th className="px-4 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.data.data.map((m) => (
                    <tr key={m.id} aria-label={`${m.mentor} and ${m.student}`}>
                      <td className="px-4 py-2">
                        {m.mentor} <span className="text-muted">({m.graduationYear})</span>
                      </td>
                      <td className="px-4 py-2">
                        {m.student} <span className="text-muted">{m.enrolmentNo} · {m.batchCode}</span>
                      </td>
                      <td className="px-4 py-2">{fmtDateTime(m.requestedAt)}</td>
                      <td className="px-4 py-2">
                        <MentorshipBadge status={m.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
