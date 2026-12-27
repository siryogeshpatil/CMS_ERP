'use client';

import { useSearchParams } from 'next/navigation';
import { useResource } from '@/components/academics';

/** The signed-in person's staff record: the one named in ?staff=, otherwise their current one. */
export function useMyStaffId(): { staffId: string | null; loading: boolean; error: unknown } {
  const asked = useSearchParams().get('staff');
  const own = useResource<{ data: { id: string; status: string }[] }>(asked ? null : '/me/hr');
  if (asked) return { staffId: asked, loading: false, error: null };
  const pick = own.data?.data.find((x) => x.status === 'active') ?? own.data?.data[0];
  return { staffId: pick?.id ?? null, loading: !own.data && !own.error, error: own.error };
}
