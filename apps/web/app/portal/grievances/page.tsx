'use client';

import { MyGrievanceList } from '@/components/my-grievances';
import { useEnrolment } from '@/components/portal';

export default function PortalGrievances() {
  const e = useEnrolment()!;
  return <MyGrievanceList base={`/me/enrolments/${e.enrolmentId}/grievances`} linkPrefix="/portal/grievances" who="student" />;
}
