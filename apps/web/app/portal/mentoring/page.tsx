'use client';

import { StudentMentoring } from '@/components/mentoring';
import { useEnrolment } from '@/components/portal';

export default function PortalMentoring() {
  const e = useEnrolment()!;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Mentoring</h1>
      <p className="text-sm text-muted">Ask an alumnus of your college for guidance on careers, higher studies or anything they offer to help with.</p>
      <StudentMentoring key={e.enrolmentId} enrolmentId={e.enrolmentId} />
    </div>
  );
}
