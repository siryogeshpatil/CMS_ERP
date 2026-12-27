'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import { errorText } from '@/components/academics';
import { MyGrievanceList } from '@/components/my-grievances';
import { useMyStaffId } from '@/components/my-staff';
import { Alert } from '@/components/ui';

export default function Page() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const { staffId, loading, error } = useMyStaffId();
  if (error) return <Alert>{errorText(error as Error)}</Alert>;
  if (loading) return <p className="text-sm text-muted">Loading…</p>;
  if (!staffId)
    return (
      <Alert>
        You have no staff record here. See{' '}
        <Link href="/my-hr" className="underline">
          My HR
        </Link>
        .
      </Alert>
    );
  return (
<MyGrievanceList base={`/me/hr/${staffId}/grievances`} linkPrefix="/my-hr/grievances" who="staff" />
  );
}
