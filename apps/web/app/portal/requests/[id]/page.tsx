'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { RequestDetail } from '@/components/requests';

export default function PortalRequest() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="space-y-4">
      <Link href="/portal/requests" className="text-sm text-brand underline">
        ← Requests
      </Link>
      <RequestDetail id={id} />
    </div>
  );
}
