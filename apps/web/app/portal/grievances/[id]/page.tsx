'use client';

import { useParams } from 'next/navigation';
import { MyGrievanceDetail } from '@/components/my-grievances';
import { useEnrolment } from '@/components/portal';

export default function PortalGrievance() {
  const { id } = useParams<{ id: string }>();
  const e = useEnrolment()!;
  return <MyGrievanceDetail url={`/me/enrolments/${e.enrolmentId}/grievances/${id}`} backHref="/portal/grievances" files />;
}
