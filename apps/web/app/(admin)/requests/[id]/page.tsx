'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { RequestDetail } from '@/components/requests';

export default function RequestPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="max-w-3xl space-y-4">
      <Link href="/requests" className="text-sm text-brand underline">
        ← Requests
      </Link>
      <RequestDetail id={id} />
    </div>
  );
}
